use crate::db::Database;
use crate::deployer::quick_sha256;
use crate::error::{AppError, AppResult};
use crate::models::{EndorseStatus, GamePlatform, ModLane, ModRecord, ProfileRecord};
use crate::network::{allowed, eligible};
use crate::server_install::guard;
use axum::body::Body;
use axum::extract::{Path as AxumPath, Query, State as AxumState};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Json};
use axum::routing::get;
use axum::Router;
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::sync::oneshot;
use uuid::Uuid;
use walkdir::WalkDir;

pub const SYNC_PROTOCOL: &str = "dragonwilds-world-sync";
pub const SYNC_PROTOCOL_VERSION: u32 = 2;
pub const LAN_DISCOVERY_PORT: u16 = 27051;
pub const LAN_DISCOVERY_MAGIC: &str = "dragonwilds-sync-discovery-v2";

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicWorldListing {
    #[serde(default)]
    pub card: crate::host_rules::Placard,
    pub world_id: String,
    pub name: String,
    pub game_port: u16,
    pub sync_port: u16,
    pub password_required: bool,
    pub mod_count: usize,
    pub revision: String,
    pub queried_ip: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestFile {
    pub target: String,
    pub size: u64,
    pub sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestUnit {
    pub key: String,
    pub name: String,
    #[serde(rename = "type")]
    pub unit_type: String, // "ue4ss" | "runeschema" | "pak"
    pub mod_id: String,
    pub version: String,
    pub content_hash: String,
    pub file_count: usize,
    pub bytes: u64,
    pub files: Vec<ManifestFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldManifest {
    pub protocol: String,
    pub protocol_version: u32,
    pub world_id: String,
    pub world_name: String,
    pub game_port: u16,
    pub revision: String,
    pub generated_at: String,
    pub client_platform: String,
    pub units: Vec<ManifestUnit>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncHostStatus {
    pub running: bool,
    pub sync_port: u16,
    pub lan_broadcasting: bool,
    pub published_worlds: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncProgressEvent {
    pub approval: Option<String>,
    pub stage: String, // "authenticate" | "compare" | "transfer" | "verify" | "activate" | "ready"
    pub world_name: String,
    pub current_file: String,
    pub completed_files: usize,
    pub total_files: usize,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub reused_files: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub profile: ProfileRecord,
    pub revision: String,
    pub downloaded_files: usize,
    pub reused_files: usize,
    pub total_bytes: u64,
    pub units_synced: usize,
}

type ManifestCache = Arc<Mutex<HashMap<(String, String), (std::time::Instant, WorldManifest, HashMap<String, PathBuf>)>>>;

#[derive(Clone)]
struct SyncServerContext {
    db: Arc<Database>,
    signing_secret: String,
    default_stage: PathBuf,
    sync_port: u16,
    manifest_cache: ManifestCache,
}

fn ct_eq(a: &str, b: &str) -> bool {
    use subtle::ConstantTimeEq;
    a.as_bytes().ct_eq(b.as_bytes()).into()
}

async fn cached_manifest(
    ctx: &SyncServerContext,
    world_id: String,
    platform: GamePlatform,
    base_url: Option<String>,
    force_refresh: bool,
) -> AppResult<(WorldManifest, HashMap<String, PathBuf>)> {
    if base_url.is_none() && !force_refresh {
        let key = (world_id.clone(), platform.as_str().to_string());
        if let Some((at, mf, map)) = ctx
            .manifest_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&key)
            .cloned()
        {
            if at.elapsed() < Duration::from_secs(5) {
                return Ok((mf, map));
            }
        }
    }
    let db = Arc::clone(&ctx.db);
    let secret = ctx.signing_secret.clone();
    let wid = world_id.clone();
    let base_clone = base_url.clone();
    let built = tokio::task::spawn_blocking(move || {
        build_manifest_and_file_map(&db, &wid, platform, &secret, base_clone.as_deref())
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;
    let key = (world_id, platform.as_str().to_string());
    let mut cache = ctx.manifest_cache.lock().unwrap_or_else(|e| e.into_inner());
    cache.retain(|_, (at, _, _)| at.elapsed() < Duration::from_secs(10));
    cache.insert(key, (std::time::Instant::now(), built.0.clone(), built.1.clone()));
    Ok(built)
}

#[derive(Default)]
struct Discovery {
    files: Option<u16>,
    panel: Option<u16>,
    listening: bool,
}
impl Discovery {
    fn response(&self, manual: &str) -> Option<String> {
        if self.files.is_none() && self.panel.is_none() {
            return None;
        }
        let mut reply = serde_json::json!({"magic":LAN_DISCOVERY_MAGIC,"action":"directory"});
        if let Some(port) = self.files {
            reply["syncPort"] = port.into();
        }
        if let Some(port) = self.panel {
            reply["settingsMenu"] = format!("http:{port}/").into();
        } else if self.files.is_some() && !manual.is_empty() {
            reply["settingsMenu"] = manual.into();
        }
        Some(reply.to_string())
    }
}

pub struct SyncService {
    http_shutdown: Mutex<Option<oneshot::Sender<()>>>,
    discovery: Arc<Mutex<Discovery>>,
    running_port: Mutex<Option<u16>>,
    signing_secret: String,
}

impl SyncService {
    pub fn new() -> Self {
        Self {
            http_shutdown: Mutex::new(None),
            discovery: Arc::default(),
            running_port: Mutex::new(None),
            signing_secret: Uuid::new_v4().to_string(),
        }
    }

    #[cfg(windows)]
    pub fn is_hosting(&self) -> bool {
        self.running_port.lock().is_ok_and(|port| port.is_some())
    }

    pub fn status(&self, db: &Database, default_port: u16) -> SyncHostStatus {
        let port = self.running_port.lock().ok().and_then(|g| *g);
        let lan = self
            .discovery
            .lock()
            .is_ok_and(|s| s.listening && s.files.is_some());
        let published = db
            .list_server_worlds()
            .map(|w| w.into_iter().filter(|x| x.sync_enabled).count())
            .unwrap_or(0);
        SyncHostStatus {
            running: port.is_some(),
            sync_port: port.unwrap_or(default_port),
            lan_broadcasting: lan,
            published_worlds: published,
        }
    }

    pub async fn start_host(
        &self,
        db: Arc<Database>,
        sync_port: u16,
        enable_lan: bool,
        default_stage: PathBuf,
    ) -> AppResult<SyncHostStatus> {
        self.stop_host();

        let ctx = SyncServerContext {
            db: Arc::clone(&db),
            signing_secret: self.signing_secret.clone(),
            default_stage,
            sync_port,
            manifest_cache: Arc::new(Mutex::new(HashMap::new())),
        };

        let app = Router::new()
            .route("/api/sync/public", get(http_public_directory))
            .route(
                "/api/sync/worlds/:world_id/manifest",
                get(http_world_manifest),
            )
            .route("/api/sync/worlds/:world_id/file", get(http_world_file))
            .route(
                "/api/sync/worlds/:world_id/mod",
                axum::routing::put(http_upload),
            )
            .with_state(ctx);

        let addr = SocketAddr::from(([0, 0, 0, 0], sync_port));
        let listener = tokio::net::TcpListener::bind(addr).await.map_err(|e| {
            AppError::Other(format!("Could not bind Sync HTTP port {sync_port}: {e}"))
        })?;
        let actual_port = listener.local_addr()?.port();

        let (tx, rx) = oneshot::channel::<()>();
        if let Ok(mut guard) = self.http_shutdown.lock() {
            *guard = Some(tx);
        }
        if let Ok(mut guard) = self.running_port.lock() {
            *guard = Some(actual_port);
        }

        tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async {
                let _ = rx.await;
            })
            .await;
        });

        if enable_lan {
            self.discovery
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .files = Some(actual_port);
            if let Err(e) = self.start_lan_responder(Arc::clone(&db)) {
                self.stop_host();
                return Err(e);
            }
        }

        Ok(self.status(&db, actual_port))
    }

    pub fn stop_host(&self) {
        if let Ok(mut guard) = self.http_shutdown.lock() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(());
            }
        }
        if let Ok(mut guard) = self.running_port.lock() {
            *guard = None;
        }
        self.discovery.lock().unwrap().files = None;
    }

    pub(crate) fn panel_active(&self, port: u16) -> bool {
        self.discovery
            .lock()
            .is_ok_and(|d| d.listening && d.panel == Some(port))
    }
    pub(crate) fn panel_port(&self, port: Option<u16>, db: Arc<Database>) -> AppResult<()> {
        self.discovery.lock().unwrap().panel = port;
        if port.is_some() {
            self.start_lan_responder(db)?;
        }
        Ok(())
    }
    fn start_lan_responder(&self, db: Arc<Database>) -> AppResult<()> {
        let shared = self.discovery.clone();
        let mut state = self.discovery.lock().unwrap();
        if state.listening {
            return Ok(());
        }
        let sock = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, LAN_DISCOVERY_PORT)).map_err(|_| {
            AppError::Config(format!(
                "Could not start LAN discovery on UDP {LAN_DISCOVERY_PORT}."
            ))
        })?;
        sock.set_read_timeout(Some(Duration::from_millis(500)))?;
        state.listening = true;
        std::thread::spawn(move || {
            let mut buf = [0u8; 512];
            loop {
                {
                    let mut state = shared.lock().unwrap();
                    if state.files.is_none() && state.panel.is_none() {
                        drop(sock);
                        state.listening = false;
                        return;
                    }
                }
                let Ok((len, remote)) = sock.recv_from(&mut buf) else {
                    continue;
                };
                let std::net::IpAddr::V4(ip) = remote.ip() else {
                    continue;
                };
                if !ip.is_private() && !ip.is_loopback() {
                    continue;
                }
                let Ok(v) = serde_json::from_slice::<serde_json::Value>(&buf[..len]) else {
                    continue;
                };
                if v["magic"] != LAN_DISCOVERY_MAGIC || v["action"] != "probe" {
                    continue;
                }
                let probe_meta = crate::server_security::IncomingClientMeta {
                    ip: ip.to_string(),
                    region: v["region"].as_str().unwrap_or("").to_string(),
                    computer_name: v["machine"].as_str().unwrap_or("").to_string(),
                    mac_hash: v["mac"].as_str().unwrap_or("").to_string(),
                    profile_id: v["profile"].as_str().unwrap_or("").to_string(),
                    fingerprint_hash: v["fp"].as_str().unwrap_or("").to_string(),
                };
                if crate::server_security::check_client_access(&db, &probe_meta, true).is_err() {
                    continue;
                }
                let route = db
                    .get_setting("lan_settings_menu")
                    .ok()
                    .flatten()
                    .unwrap_or_default();
                if let Some(packet) = shared.lock().unwrap().response(&route) {
                    let _ = sock.send_to(packet.as_bytes(), remote);
                }
            }
        });
        Ok(())
    }
}

// ---- Server Security Helper ----

fn check_http_access(
    ctx: &SyncServerContext,
    addr: &SocketAddr,
    headers: &HeaderMap,
) -> Result<(), String> {
    let hdr = |name: &str| -> String {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .trim()
            .to_string()
    };
    let meta = crate::server_security::IncomingClientMeta {
        ip: addr.ip().to_string(),
        region: hdr("x-rsdw-region"),
        computer_name: hdr("x-rsdw-machine"),
        mac_hash: hdr("x-rsdw-mac"),
        profile_id: hdr("x-rsdw-profile"),
        fingerprint_hash: hdr("x-rsdw-fp"),
    };
    crate::server_security::check_client_access(&ctx.db, &meta, true)
}

// ---- Manifest Builder & HMAC Signing ----

fn sign_token(secret: &str, world_id: &str, target: &str, sha256: &str, expires: i64) -> String {
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key");
    mac.update(format!("{world_id}\0{target}\0{sha256}\0{expires}").as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

fn build_manifest_and_file_map(
    db: &Database,
    world_id: &str,
    platform: GamePlatform,
    signing_secret: &str,
    base_url: Option<&str>,
) -> AppResult<(WorldManifest, HashMap<String, PathBuf>)> {
    let world = db.get_server_world(world_id)?;
    let entries = db.list_profile_mods(&world.profile_id)?;
    let bin_subdir = platform.binary_subdir();

    let mut units = Vec::new();
    let mut file_map: HashMap<String, PathBuf> = HashMap::new();
    let mut rev_hasher = Sha256::new();
    let expires = Utc::now().timestamp() + 3600;

    for entry in entries.into_iter().filter(|e| e.enabled) {
        let m = &entry.mod_record;
        if !eligible(m.lane, &m.folder_name)
            || !crate::runtime::compatible(m, platform)
            || crate::mod_identity::read(Path::new(&m.staging_path))
                .and_then(|v| v.runtime_role)
                .as_deref()
                == Some("server")
        {
            continue;
        }
        let (unit_type, target_base) = match m.lane {
            ModLane::Ue4ssMod => (
                "ue4ss",
                format!(
                    "RSDragonwilds/Binaries/{bin_subdir}/ue4ss/Mods/{}",
                    m.folder_name
                ),
            ),
            ModLane::RuneschemaMod => (
                "runeschema",
                format!(
                    "RSDragonwilds/Binaries/{bin_subdir}/ue4ss/Mods/RuneSchema/mods/{}",
                    m.folder_name
                ),
            ),
            ModLane::VanillaPak => ("pak", "RSDragonwilds/Content/Paks/~mods".to_string()),
            _ => continue, // Core runtimes & loose configs stay per-platform
        };

        let stage_root = Path::new(&m.staging_path);
        if !stage_root.is_dir() {
            return Err(AppError::Other(
                "A published mod is missing from staging.".into(),
            ));
        }

        let mut unit_files = Vec::new();
        let mut unit_hasher = Sha256::new();
        let mut unit_bytes = 0u64;

        let mut disk_files: Vec<PathBuf> = WalkDir::new(stage_root)
            .into_iter()
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| AppError::Other("Unable to read the published files.".into()))?
            .into_iter()
            .filter(|e| e.file_type().is_file())
            .map(|e| e.path().to_path_buf())
            .collect();
        disk_files.sort();

        for file in disk_files {
            guard(stage_root, &file)?;
            let rel = if m.lane == ModLane::VanillaPak {
                let ext = file
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_lowercase();
                if !matches!(ext.as_str(), "pak" | "utoc" | "ucas" | "sig") {
                    continue;
                }
                file.file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default()
            } else {
                file.strip_prefix(stage_root)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_default()
            };

            if !allowed(&rel, m.lane) {
                continue;
            }
            let target = format!("{target_base}/{rel}");
            let size = std::fs::metadata(&file)?.len();
            let sha256 = cached_digest(&file)?;
            unit_bytes += size;
            unit_hasher.update(format!("{target}\0{size}\0{sha256}\n").as_bytes());
            file_map.insert(target.clone(), file);

            let download_url = base_url.map(|base| {
                let tok = sign_token(signing_secret, world_id, &target, &sha256, expires);
                let encoded_target =
                    url::form_urlencoded::byte_serialize(target.as_bytes()).collect::<String>();
                format!(
                    "{}/api/sync/worlds/{}/file?target={}&platform={}&expires={}&token={}",
                    base.trim_end_matches('/'),
                    world_id,
                    encoded_target,
                    platform.as_str(),
                    expires,
                    tok
                )
            });

            unit_files.push(ManifestFile {
                target,
                size,
                sha256,
                download_url,
            });
        }

        if unit_files.is_empty() {
            continue;
        }
        let content_hash = hex::encode(unit_hasher.finalize());
        rev_hasher.update(format!("{}\0{}\0{content_hash}\n", m.id, m.version).as_bytes());

        units.push(ManifestUnit {
            key: format!("{unit_type}:{}", m.folder_name),
            name: m.name.clone(),
            unit_type: unit_type.into(),
            mod_id: m.folder_name.clone(),
            version: m.version.clone(),
            content_hash,
            file_count: unit_files.len(),
            bytes: unit_bytes,
            files: unit_files,
        });
    }

    let manifest = WorldManifest {
        protocol: SYNC_PROTOCOL.into(),
        protocol_version: SYNC_PROTOCOL_VERSION,
        world_id: world.id,
        world_name: world.name,
        game_port: world.game_port,
        revision: hex::encode(rev_hasher.finalize()),
        generated_at: Utc::now().to_rfc3339(),
        client_platform: platform.as_str().into(),
        units,
    };

    Ok((manifest, file_map))
}

// ---- Axum HTTP Route Handlers ----

async fn http_upload(
    AxumState(ctx): AxumState<SyncServerContext>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<SocketAddr>,
    AxumPath(id): AxumPath<String>,
    headers: HeaderMap,
    body: Body,
) -> StatusCode {
    if check_http_access(&ctx, &addr, &headers).is_err() {
        return StatusCode::FORBIDDEN;
    }
    let status = crate::network::publish::receive(&ctx.db, &ctx.default_stage, &id, headers, body).await;
    if status.is_success() {
        ctx.manifest_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }
    status
}

async fn http_public_directory(
    AxumState(ctx): AxumState<SyncServerContext>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if let Err(reason) = check_http_access(&ctx, &addr, &headers) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "ok": false, "error": reason })),
        )
            .into_response();
    }
    let db = Arc::clone(&ctx.db);
    let worlds = tokio::task::spawn_blocking(move || db.list_server_worlds().unwrap_or_default())
        .await
        .unwrap_or_default();
    let mut public_list = Vec::new();
    for w in worlds.into_iter().filter(|w| w.sync_enabled) {
        if let Ok((mf, _)) = cached_manifest(&ctx, w.id.clone(), GamePlatform::Steam, None, false).await {
            let db_card = Arc::clone(&ctx.db);
            let w_card = w.clone();
            let card = tokio::task::spawn_blocking(move || crate::host_rules::placard(&db_card, &w_card))
                .await
                .unwrap_or_default();
            public_list.push(PublicWorldListing {
                card,
                world_id: w.id,
                name: w.name,
                game_port: w.game_port,
                sync_port: ctx.sync_port,
                password_required: !w.sync_password.trim().is_empty(),
                mod_count: mf.units.len(),
                revision: mf.revision,
                queried_ip: None,
            });
        }
    }
    Json(serde_json::json!({ "ok": true, "worlds": public_list })).into_response()
}

#[derive(Deserialize)]
struct ManifestQuery {
    platform: Option<String>,
}

async fn http_world_manifest(
    AxumState(ctx): AxumState<SyncServerContext>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<SocketAddr>,
    AxumPath(world_id): AxumPath<String>,
    Query(q): Query<ManifestQuery>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if let Err(reason) = check_http_access(&ctx, &addr, &headers) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason })),
        )
            .into_response();
    }
    let db = Arc::clone(&ctx.db);
    let wid = world_id.clone();
    let Ok(Ok(world)) = tokio::task::spawn_blocking(move || db.get_server_world(&wid)).await else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "World not found" })),
        )
            .into_response();
    };
    if !world.sync_enabled {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "Sync disabled for this world" })),
        )
            .into_response();
    }
    if !world.sync_password.trim().is_empty() {
        let supplied = headers
            .get("x-sync-password")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if !ct_eq(supplied, &world.sync_password) {
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({ "error": "Invalid sync password" })),
            )
                .into_response();
        }
    }

    let raw_host = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("127.0.0.1");
    let host = if !raw_host.is_empty()
        && raw_host.len() <= 128
        && raw_host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']'))
    {
        raw_host
    } else {
        "127.0.0.1"
    };
    let base_url = format!("http://{host}");
    let platform = q
        .platform
        .as_deref()
        .map(GamePlatform::from_str_lossy)
        .unwrap_or(GamePlatform::Steam);

    match cached_manifest(&ctx, world_id, platform, Some(base_url), true).await {
        Ok((mf, _)) => Json(mf).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": "Published files are unavailable" })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct FileQuery {
    target: String,
    platform: Option<String>,
    expires: i64,
    token: String,
}

async fn http_world_file(
    AxumState(ctx): AxumState<SyncServerContext>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<SocketAddr>,
    AxumPath(world_id): AxumPath<String>,
    Query(q): Query<FileQuery>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if let Err(reason) = check_http_access(&ctx, &addr, &headers) {
        return (StatusCode::FORBIDDEN, reason).into_response();
    }
    if Utc::now().timestamp() > q.expires {
        return (StatusCode::FORBIDDEN, "Download token expired").into_response();
    }
    let db = Arc::clone(&ctx.db);
    let wid = world_id.clone();
    let enabled = tokio::task::spawn_blocking(move || {
        db.get_server_world(&wid).is_ok_and(|w| w.sync_enabled)
    })
    .await
    .unwrap_or(false);
    if !enabled {
        return (StatusCode::FORBIDDEN, "File Sync disabled").into_response();
    }
    let platform = q
        .platform
        .as_deref()
        .map(GamePlatform::from_str_lossy)
        .unwrap_or(GamePlatform::Steam);

    let (mut mf, mut map) = match cached_manifest(&ctx, world_id.clone(), platform, None, false).await {
        Ok(pair) => pair,
        Err(_) => return (StatusCode::NOT_FOUND, "World manifest unavailable").into_response(),
    };

    let find_and_verify = |mf: &WorldManifest| -> Option<bool> {
        mf.units
            .iter()
            .flat_map(|u| u.files.iter())
            .find(|f| f.target == q.target)
            .map(|file_entry| {
                let expected_tok = sign_token(
                    &ctx.signing_secret,
                    &world_id,
                    &q.target,
                    &file_entry.sha256,
                    q.expires,
                );
                ct_eq(&expected_tok, &q.token)
            })
    };

    let mut verified = find_and_verify(&mf);
    if !matches!(verified, Some(true)) {
        if let Ok(fresh) = cached_manifest(&ctx, world_id.clone(), platform, None, true).await {
            mf = fresh.0;
            map = fresh.1;
            verified = find_and_verify(&mf);
        }
    }
    match verified {
        None => return (StatusCode::NOT_FOUND, "Target file not in manifest").into_response(),
        Some(false) => {
            return (StatusCode::UNAUTHORIZED, "Invalid download signature").into_response()
        }
        Some(true) => {}
    }

    let Some(disk_path) = map.get(&q.target) else {
        return (StatusCode::NOT_FOUND, "File missing on host").into_response();
    };

    match tokio::fs::File::open(disk_path).await {
        Ok(file) => (
            StatusCode::OK,
            Body::from_stream(tokio_util::io::ReaderStream::new(file)),
        )
            .into_response(),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "Failed to read file").into_response(),
    }
}

// ---- Client-Side LAN Scan, Direct Probe & Verified Sync ----

pub async fn probe_direct_host(endpoint: &str) -> AppResult<Vec<PublicWorldListing>> {
    let normalized = normalize_endpoint(endpoint)?;
    let url = format!("{normalized}/api/sync/public");
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(6))
        .build()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("Could not reach host {normalized}: {e}")))?;
    if !resp.status().is_success() {
        return Err(AppError::Other(format!(
            "Host {normalized} returned HTTP {}",
            resp.status()
        )));
    }
    let val: serde_json::Value = bounded_json(resp).await?;

    let ip = Some(normalized.clone());

    let worlds_arr = val
        .get("worlds")
        .and_then(|w| w.as_array())
        .cloned()
        .unwrap_or_default();

    let mut out = Vec::new();
    for item in worlds_arr {
        if let Ok(mut parsed) = serde_json::from_value::<PublicWorldListing>(item.clone()) {
            parsed.queried_ip = ip.clone();
            out.push(parsed);
        } else if let Some(wid) = item.get("worldId").and_then(|v| v.as_str()) {
            // Interoperate with app-next legacy public world format
            out.push(PublicWorldListing {
                card: Default::default(),
                world_id: wid.to_string(),
                name: item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Dragonwilds World")
                    .to_string(),
                game_port: item
                    .get("gamePort")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(7777) as u16,
                sync_port: item
                    .get("syncPort")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(4318) as u16,
                password_required: item
                    .pointer("/rules/passwordRequired")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                mod_count: item.get("modCount").and_then(|v| v.as_u64()).unwrap_or(0) as usize,
                revision: item
                    .get("revision")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                queried_ip: ip.clone(),
            });
        }
    }

    Ok(out)
}

// Discovery is limited to Sync's existing opt-in UDP protocol. The peer's
// address always comes from the datagram, never from a link in the reply.
fn panel_address(peer: std::net::IpAddr, route: &str) -> Option<String> {
    let std::net::IpAddr::V4(ip) = peer else {
        return None;
    };
    if !ip.is_private() || route.len() > 220 {
        return None;
    }
    let (scheme, tail) = route.split_once(':')?;
    if !matches!(scheme, "http" | "https") {
        return None;
    }
    let (port, path) = tail.split_once('/')?;
    let port = port.parse::<u16>().ok()?;
    if port == 0
        || path.contains("..")
        || !path
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"/._-".contains(&c))
    {
        return None;
    }
    Some(format!("{scheme}://{ip}:{port}/{path}"))
}

#[tauri::command]
pub fn advertise_server_panel(
    state: tauri::State<'_, crate::AppState>,
    address: String,
) -> AppResult<()> {
    if address.is_empty() {
        return state.db.set_setting("lan_settings_menu", "");
    }
    let bad = || {
        AppError::Config(
            "Use this PC's LAN IPv4 address and a public panel path without sign-in tokens.".into(),
        )
    };
    let page = if address.contains("://") {
        address
    } else {
        format!("http://{address}")
    };
    let url = url::Url::parse(page.trim()).map_err(|_| bad())?;
    let Some(url::Host::Ipv4(ip)) = url.host() else {
        return Err(bad());
    };
    let route = format!(
        "{}:{}{}",
        url.scheme(),
        url.port_or_known_default().ok_or_else(bad)?,
        url.path()
    );
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || panel_address(ip.into(), &route).is_none()
        || UdpSocket::bind((ip, 0)).is_err()
    {
        return Err(bad());
    }
    state.db.set_setting("lan_settings_menu", &route)
}

#[tauri::command]
pub async fn discover_server_panels(
    state: tauri::State<'_, crate::AppState>,
) -> AppResult<serde_json::Value> {
    let shared = state
        .db
        .get_setting("lan_settings_menu")?
        .unwrap_or_default();
    let (_, panels) = lan_directory().await;
    Ok(serde_json::json!({"panels":panels,"shared":shared}))
}

async fn lan_directory() -> (Vec<String>, Vec<String>) {
    tokio::task::spawn_blocking(|| {
        let mut panels = Vec::new();
        let Ok(sock) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)) else {
            return (Vec::new(), panels);
        };
        let _ = sock.set_broadcast(true);
        let _ = sock.set_read_timeout(Some(Duration::from_millis(900)));

        let probe_msg = serde_json::json!({
            "magic": LAN_DISCOVERY_MAGIC,
            "action": "probe"
        })
        .to_string();
        let _ = sock.send_to(
            probe_msg.as_bytes(),
            ("255.255.255.255", LAN_DISCOVERY_PORT),
        );

        let mut found = Vec::new();
        let mut buf = [0u8; 2048];
        let deadline = std::time::Instant::now() + Duration::from_millis(1800);
        while std::time::Instant::now() < deadline {
            match sock.recv_from(&mut buf) {
                Ok((len, remote)) => {
                    if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&buf[..len]) {
                        let magic_ok = val
                            .get("magic")
                            .and_then(|v| v.as_str())
                            .map(|m| m == LAN_DISCOVERY_MAGIC)
                            .unwrap_or(false);
                        if magic_ok {
                            if val["action"] == "directory" {
                                if let Some(page) = val
                                    .get("settingsMenu")
                                    .and_then(|v| v.as_str())
                                    .and_then(|s| panel_address(remote.ip(), s))
                                {
                                    if !panels.contains(&page) {
                                        panels.push(page);
                                    }
                                }
                            }
                            if let Some(port) = val.get("syncPort").and_then(|v| v.as_u64()) {
                                let private_lan = match remote.ip() {
                                    std::net::IpAddr::V4(v4) => v4.is_private(),
                                    _ => false,
                                };
                                if private_lan && (1..=65535).contains(&port) {
                                    let ep = format!("http://{}:{port}", remote.ip());
                                    if !found.contains(&ep) {
                                        found.push(ep);
                                    }
                                }
                            }
                        }
                    }
                }
                Err(_) => break,
            }
        }
        (found, panels)
    })
    .await
    .unwrap_or_default()
}

pub async fn probe_lan_hosts() -> AppResult<Vec<PublicWorldListing>> {
    let (endpoints, _) = lan_directory().await;

    let mut worlds = Vec::new();
    for ep in endpoints {
        if let Ok(list) = probe_direct_host(&ep).await {
            worlds.extend(list);
        }
    }
    Ok(worlds)
}


async fn fetch_manifest(client:&reqwest::Client,normalized:&str,world_id:&str,password:&str,platform:GamePlatform)->AppResult<WorldManifest>{
    let mf_url = format!(
        "{normalized}/api/sync/worlds/{world_id}/manifest?platform={}",
        platform.as_str()
    );
    let mut req = client.get(&mf_url);
    if !password.is_empty() {
        req = req.header("x-sync-password", password);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| AppError::Other(format!("Could not fetch world manifest: {e}")))?;
    if !resp.status().is_success() {
        let status = resp.status();
        return Err(AppError::Other(format!(
            "Sync rejected by host (HTTP {status}). Check the password and File Sync settings."
        )));
    }

    let manifest: WorldManifest = bounded_json(resp).await?;
    validate_manifest(&manifest, world_id, platform)?;

    Ok(manifest)
}

// Bind review to actual ordered file hashes. Expiring download URLs are deliberately excluded.
fn approval(m:&WorldManifest)->AppResult<String>{
    let mut units=m.units.clone();
    for u in &mut units {for f in &mut u.files{f.download_url=None;}}
    Ok(hex::encode(Sha256::digest(serde_json::to_vec(&(&m.world_id,&m.world_name,&m.client_platform,&m.revision,units))?)))
}

#[tauri::command]
pub async fn preview_world_sync(state:tauri::State<'_,crate::AppState>,endpoint:String,world_id:String,password:String)->AppResult<serde_json::Value>{
    let platform=state.get_settings()?.active_platform;
    preview(&endpoint,&world_id,&password,platform).await
}
async fn preview(endpoint:&str,world_id:&str,password:&str,platform:GamePlatform)->AppResult<serde_json::Value>{
    let normalized=normalize_endpoint(endpoint)?;
    validate_world(world_id)?;
    let client=reqwest::Client::builder().redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(24)).build().map_err(|e|invalid(&e.to_string()))?;
    let m=fetch_manifest(&client,&normalized,world_id,password,platform).await?;
    let units=m.units.iter().map(|u|serde_json::json!({"name":u.name,"version":u.version,"lane":u.unit_type,"bytes":u.bytes,"files":u.file_count,
        "native":u.files.iter().any(|f|f.target.to_ascii_lowercase().ends_with(".dll"))})).collect::<Vec<_>>();
    Ok(serde_json::json!({"name":m.world_name,"platform":m.client_platform,"units":units,"revision":m.revision,"approval":approval(&m)?}))
}

pub async fn sync_remote_world_to_profile<F>(
    db: &Database,
    staging_root: &Path,
    endpoint: &str,
    world_id: &str,
    password: &str,
    platform: GamePlatform,
    review: Option<&str>,
    mut on_progress: F,
) -> AppResult<SyncResult>
where
    F: FnMut(SyncProgressEvent),
{
    let normalized = normalize_endpoint(endpoint)?;
    validate_world(world_id)?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(1800))
        .build()
        .map_err(|e| AppError::Other(e.to_string()))?;

    on_progress(SyncProgressEvent {
        approval: review.map(str::to_owned),
        stage: "authenticate".into(),
        world_name: world_id.into(),
        current_file: "Fetching manifest...".into(),
        completed_files: 0,
        total_files: 0,
        downloaded_bytes: 0,
        total_bytes: 0,
        reused_files: 0,
    });

    let manifest=fetch_manifest(&client,&normalized,world_id,password,platform).await?;
    if let Some(expected)=review {
        if approval(&manifest)?!=expected {return Err(invalid("The manifest or storefront changed. Review the mod list again."));}
    }
    let total_files: usize = manifest.units.iter().map(|u| u.files.len()).sum();
    let total_bytes: u64 = manifest.units.iter().map(|u| u.bytes).sum();

    let mut completed_files = 0usize;
    let mut downloaded_files = 0usize;
    let mut reused_files = 0usize;
    let mut downloaded_bytes = 0u64;

    let synced = staging_root.join("synced");
    guard(staging_root, &synced)?;
    std::fs::create_dir_all(&synced)?;
    let previous = db.find_server_profile(&normalized, world_id, platform)?;
    let old = match &previous {
        Some(profile) => db.list_profile_mods(&profile.id)?,
        None => Vec::new(),
    };
    let mut synced_mod_ids = Vec::new();
    let mut pending = Vec::new();
    let mut dirs = Vec::new();
    let mut roots = Vec::with_capacity(manifest.units.len());
    let progress = |stage: &str, completed_files, downloaded_bytes, reused_files| SyncProgressEvent {
        approval: review.map(str::to_owned),
        stage: stage.into(), world_name: manifest.world_name.clone(),
        current_file: if stage == "verify" { "Checking staged files against the server manifest" } else { "Mod staged" }.into(),
        completed_files, total_files, downloaded_bytes, total_bytes, reused_files,
    };
    for unit in &manifest.units {
        let (lane, prefix) = unit_target(unit, platform)?;
        let existing = old.iter().map(|r| &r.mod_record).find(|m| {
            !m.is_master
                && m.lane == lane
                && m.folder_name.eq_ignore_ascii_case(&unit.mod_id)
                && Path::new(&m.staging_path).starts_with(&synced)
        });
        let mut cached = HashMap::new();
        let mut options = Vec::new();
        let mut disk_count = 0;
        if let Some(m) = existing {
            let root = Path::new(&m.staging_path);
            guard(staging_root, root)?;
            if root.is_dir() {
                for file in WalkDir::new(root).min_depth(1) {
                    let file = file.map_err(|_| invalid("Cannot read synced mod."))?;
                    guard(root, file.path())?;
                    if !file.file_type().is_file() {
                        continue;
                    }
                    let rel = file
                        .path()
                        .strip_prefix(root)
                        .unwrap()
                        .to_string_lossy()
                        .replace('\\', "/");
                    if crate::network::preference(
                        &file.file_name().to_string_lossy().to_lowercase(),
                    ) {
                        options.push((file.path().to_owned(), rel));
                    } else {
                        disk_count += 1;
                    }
                }
                for f in &unit.files {
                    let rel = &f.target[prefix.len()..];
                    let path = root.join(rel);
                    guard(root, &path)?;
                    if path.is_file()
                        && std::fs::metadata(&path)?.len() == f.size
                        && (if review.is_some() { quick_sha256(&path)? } else { cached_digest(&path)? }) == f.sha256
                    {
                        cached.insert(rel, path);
                    }
                }
            }
        }
        if let Some(m) = existing.filter(|m| {
            m.version == unit.version
                && m.name == unit.name
                && disk_count == unit.files.len()
                && cached.len() == unit.files.len()
        }) {
            synced_mod_ids.push(m.id.clone());
            reused_files += cached.len();
            completed_files += cached.len();
            downloaded_bytes += unit.bytes;
            roots.push(std::path::PathBuf::from(&m.staging_path));
            on_progress(progress("downloaded", completed_files, downloaded_bytes, reused_files));
            continue;
        }
        // New files remain private until the entire manifest verifies and commits.
        let unit_dir = tempfile::Builder::new()
            .prefix("unit-")
            .tempdir_in(&synced)?;
        for (src, rel) in options {
            let dest = unit_dir.path().join(rel);
            guard(unit_dir.path(), &dest)?;
            std::fs::create_dir_all(dest.parent().unwrap())?;
            std::fs::copy(src, dest)?;
        }
        for file in &unit.files {
            let rel = &file.target[prefix.len()..];
            let path = unit_dir.path().join(rel);
            guard(unit_dir.path(), &path)?;
            std::fs::create_dir_all(path.parent().unwrap())?;
            on_progress(SyncProgressEvent {
                approval: review.map(str::to_owned),
                stage: "transfer".into(),
                world_name: manifest.world_name.clone(),
                current_file: rel.into(),
                completed_files,
                total_files,
                downloaded_bytes,
                total_bytes,
                reused_files,
            });
            if let Some(src) = cached.get(rel) {
                tokio::fs::copy(src, &path).await?;
                if quick_sha256(&path)? != file.sha256 {
                    return Err(invalid("Cached file changed during sync."));
                }
                reused_files += 1;
            } else {
                let supplied = file
                    .download_url
                    .as_deref()
                    .and_then(|s| url::Url::parse(s).ok())
                    .ok_or_else(|| invalid("Missing download signature."))?;
                let query = supplied
                    .query()
                    .ok_or_else(|| invalid("Missing download signature."))?;
                // Always bind downloads to the server the user chose, including its TLS/proxy path.
                let url = format!("{normalized}/api/sync/worlds/{world_id}/file?{query}");
                let mut res = client
                    .get(url)
                    .send()
                    .await
                    .map_err(|_| invalid("File transfer interrupted."))?;
                if !res.status().is_success() {
                    return Err(invalid(
                        "File unavailable. The host may have changed during sync.",
                    ));
                }
                let mut out = tokio::fs::File::create_new(&path).await?;
                let mut digest = Sha256::new();
                let mut left = file.size;
                while let Some(chunk) = res
                    .chunk()
                    .await
                    .map_err(|_| invalid("File transfer interrupted."))?
                {
                    left = left
                        .checked_sub(chunk.len() as u64)
                        .ok_or_else(|| invalid("File exceeds declared size."))?;
                    digest.update(&chunk);
                    out.write_all(&chunk).await?;
                }
                out.flush().await?;
                if left != 0 || hex::encode(digest.finalize()) != file.sha256 {
                    return Err(invalid("File verification failed. Previous profile kept."));
                }
                downloaded_files += 1;
            }
            completed_files += 1;
            downloaded_bytes += file.size;
        }
        let staging_str = unit_dir.path().to_string_lossy().into_owned();
        roots.push(unit_dir.path().to_owned());
        dirs.push(unit_dir);
        on_progress(progress("downloaded", completed_files, downloaded_bytes, reused_files));
        let mod_rec = ModRecord {
            id: Uuid::new_v4().to_string(),
            name: unit.name.clone(),
            folder_name: unit.mod_id.clone(),
            version: unit.version.clone(),
            author: format!("Synced from {}", manifest.world_name),
            lane,
            is_master: false,
            staging_path: staging_str,
            archive_name: None,
            nexus_mod_id: None,
            nexus_file_id: None,
            nexus_url: None,
            endorse_status: EndorseStatus::Unknown,
            launched_with_mod: false,
            fomod_choices_json: None,
            tags: vec!["Synced".into()],
            installed_at: Utc::now().to_rfc3339(),
        };
        synced_mod_ids.push(mod_rec.id.clone());
        pending.push(mod_rec);
    }
    // Manual joins verify the final bytes on disk, including reused files. A host
    // update during the transfer must never turn a stale review green.
    if let Some(expected) = review {
        on_progress(progress("verify", completed_files, downloaded_bytes, reused_files));
        for (unit, root) in manifest.units.iter().zip(roots) {
            let (_, prefix) = unit_target(unit, platform)?;
            for file in &unit.files {
                let path = root.join(&file.target[prefix.len()..]);
                guard(&root, &path)?;
                if std::fs::metadata(&path)?.len() != file.size || quick_sha256(&path)? != file.sha256 {
                    return Err(invalid(&format!("{} failed verification. Review and retry.", unit.name)));
                }
            }
        }
        let latest = fetch_manifest(&client, &normalized, world_id, password, platform).await?;
        if approval(&latest)? != expected {
            return Err(invalid("The server changed during the download. Review the new manifest."));
        }
    }
    let profile =
        db.upsert_earmarked_server_profile(&manifest.world_name, &normalized, world_id, platform)?;
    if profile.sync_revision.as_deref() != Some(&manifest.revision)
        || profile.store_platform != platform
        || !pending.is_empty()
        || !old
            .iter()
            .filter(|e| !e.mod_record.is_master)
            .map(|e| (&e.mod_id, e.enabled))
            .eq(synced_mod_ids.iter().map(|id| (id, true)))
    {
        db.replace_profile_non_master_mods(
            &profile.id,
            &synced_mod_ids,
            &pending,
            &manifest.revision,
            platform,
        )?;
        for dir in dirs {
            let _ = dir.keep();
        }
    }

    on_progress(SyncProgressEvent {
        approval: review.map(str::to_owned),
        stage: "ready".into(),
        world_name: manifest.world_name.clone(),
        current_file: "Verified and ready to deploy".into(),
        completed_files,
        total_files,
        downloaded_bytes,
        total_bytes,
        reused_files,
    });

    Ok(SyncResult {
        profile: db.get_profile(&profile.id)?,
        revision: manifest.revision,
        downloaded_files,
        reused_files,
        total_bytes,
        units_synced: manifest.units.len(),
    })
}

fn invalid(msg: &str) -> AppError {
    AppError::Other(msg.into())
}

// Avoid repeatedly hashing entire pak archives for every manifest and file GET.
fn cached_digest(path: &Path) -> AppResult<String> {
    use std::sync::OnceLock;
    type Cache = HashMap<PathBuf, (u64, std::time::SystemTime, String)>;
    static HASHES: OnceLock<Mutex<Cache>> = OnceLock::new();
    let cache = HASHES.get_or_init(Default::default);
    let meta = std::fs::metadata(path)?;
    let key = (meta.len(), meta.modified()?);
    if let Some((len, time, digest)) = cache.lock().unwrap().get(path) {
        if (*len, *time) == key {
            return Ok(digest.clone());
        }
    }
    let digest = quick_sha256(path)?;
    let mut map = cache.lock().unwrap();
    if map.len() >= 65536 {
        map.clear()
    }
    map.insert(path.to_owned(), (key.0, key.1, digest.clone()));
    Ok(digest)
}

async fn bounded_json<T: serde::de::DeserializeOwned>(mut r: reqwest::Response) -> AppResult<T> {
    let mut data = Vec::new();
    while let Some(chunk) = r
        .chunk()
        .await
        .map_err(|_| invalid("Could not read host response."))?
    {
        if data.len() + chunk.len() > 16 * 1024 * 1024 {
            return Err(invalid("Host response exceeds 16 MiB."));
        }
        data.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&data).map_err(|_| invalid("Unrecognized host response."))
}

pub(crate) fn validate_world(id: &str) -> AppResult<()> {
    if id.is_empty()
        || id.len() > 160
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err(invalid("Invalid server world ID."));
    }
    Ok(())
}
fn unit_target(u: &ManifestUnit, p: GamePlatform) -> AppResult<(ModLane, String)> {
    let bin = p.binary_subdir();
    let folder = &u.mod_id;
    let (lane, base) = match u.unit_type.as_str() {
        "ue4ss" => (
            ModLane::Ue4ssMod,
            format!("RSDragonwilds/Binaries/{bin}/ue4ss/Mods/{folder}/"),
        ),
        "runeschema" => (
            ModLane::RuneschemaMod,
            format!("RSDragonwilds/Binaries/{bin}/ue4ss/Mods/RuneSchema/mods/{folder}/"),
        ),
        "pak" => (
            ModLane::VanillaPak,
            "RSDragonwilds/Content/Paks/~mods/".to_string(),
        ),
        _ => return Err(invalid("Unsupported mod type.")),
    };
    if !eligible(lane, folder) {
        return Err(invalid("Invalid mod folder."));
    }
    Ok((lane, base))
}
fn validate_manifest(m: &WorldManifest, world: &str, p: GamePlatform) -> AppResult<()> {
    if m.protocol != SYNC_PROTOCOL
        || m.protocol_version != SYNC_PROTOCOL_VERSION
        || m.world_id != world
        || m.client_platform != p.as_str()
        || m.units.len() > 1500
        || m.revision.is_empty()
        || m.revision.len() > 128
        || m.world_name.len() > 240
        || m.world_name.chars().any(char::is_control)
    {
        return Err(invalid(
            "Unexpected world, storefront or protocol in server manifest.",
        ));
    }
    let mut units = std::collections::HashSet::new();
    let mut targets = std::collections::HashSet::new();
    let mut total = 0u64;
    for u in &m.units {
        let (lane, prefix) = unit_target(u, p)?;
        if !units.insert((lane.as_str(), u.mod_id.to_lowercase()))
            || u.name.len() > 240
            || u.version.len() > 120
            || u.files.is_empty()
            || u.files.len() != u.file_count
            || u.name.chars().any(char::is_control)
        {
            return Err(invalid("Duplicate or invalid mod entry."));
        }
        let mut bytes = 0;
        for f in &u.files {
            if !f
                .target
                .strip_prefix(&prefix)
                .is_some_and(|rel| allowed(rel, lane))
                || !targets.insert(f.target.to_lowercase())
                || f.size > 8 * 1024 * 1024 * 1024
                || f.sha256.len() != 64
                || !f.sha256.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err(invalid("Invalid or private file in host manifest."));
            }
            bytes += f.size;
        }
        total += bytes;
        if bytes != u.bytes || total > 32 * 1024 * 1024 * 1024 {
            return Err(invalid("Invalid profile size."));
        }
    }
    Ok(())
}

pub(crate) fn private_host(url: &url::Url) -> bool {
    matches!(url.host(),Some(url::Host::Ipv4(a)) if a.is_private() || a.is_loopback())
        || matches!(url.host(),Some(url::Host::Ipv6(a)) if a.is_loopback() || a.is_unique_local())
}

pub fn normalize_endpoint(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(AppError::Config("Enter a host IP address or URL.".into()));
    }
    let with_scheme = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.contains(':') {
        format!("http://{trimmed}")
    } else {
        format!("http://{trimmed}:4318")
    };
    let parsed = url::Url::parse(&with_scheme)
        .map_err(|e| AppError::Config(format!("Invalid host address '{raw}': {e}")))?;
    if parsed.host().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !(parsed.scheme() == "https" || (parsed.scheme() == "http" && private_host(&parsed)))
    {
        return Err(invalid("Use a private LAN IP or an HTTPS server address without credentials or query parameters."));
    }
    Ok(parsed.as_str().trim_end_matches('/').to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn panel_broadcast_does_not_enable_file_sync_or_relay_admin_urls() {
        let mut state = Discovery::default();
        assert!(state.response("http:5000/").is_none());
        state.panel = Some(27080);
        let packet = state.response("http:5000/?token=private").unwrap();
        let reply: serde_json::Value = serde_json::from_str(&packet).unwrap();
        assert_eq!(reply["settingsMenu"], "http:27080/");
        assert!(reply.get("syncPort").is_none());
        assert!(!packet.contains("private"));
        state.files = Some(27050);
        assert!(state.response("").unwrap().contains("27050"));
        state.panel = None;
        assert!(state
            .response("http:9000/site")
            .unwrap()
            .contains("http:9000/site"));
    }
    #[test]
    fn panel_discovery_never_trusts_an_advertised_host_or_secret() {
        let peer = "192.168.1.4".parse().unwrap();
        assert_eq!(
            panel_address(peer, "http:7779/server.html").unwrap(),
            "http://192.168.1.4:7779/server.html"
        );
        for bad in [
            "http:7779/?token=foo",
            "https://other.site",
            "file:80/local",
            "http:0/",
            "http:80/../",
        ] {
            assert!(panel_address(peer, bad).is_none());
        }
        assert!(panel_address("8.8.8.8".parse().unwrap(), "http:80/").is_none());
    }

    #[test]
    fn rejects_untrusted_connection_addresses() {
        assert_eq!(
            normalize_endpoint("192.168.1.25").unwrap(),
            "http://192.168.1.25:4318"
        );
        assert_eq!(
            normalize_endpoint("https://host.example:4488/launcher/").unwrap(),
            "https://host.example:4488/launcher"
        );
        for ep in [
            "http://8.8.8.8:4318",
            "http://host.example",
            "https://user:pw@example.com",
            "https://example.com/?password=bad",
        ] {
            assert!(normalize_endpoint(ep).is_err());
        }
        for id in ["../mod", "x?foo", "y#file", "a%2fb"] {
            assert!(validate_world(id).is_err())
        }
    }

    #[tokio::test]
    async fn syncs_manifest_and_verifies_files_over_loopback() {
        let tmp = tempdir().unwrap();
        let host_db = Arc::new(Database::open_in_memory().unwrap());
        let world = host_db
            .create_server_world(
                "Friends Realm",
                &tmp.path().to_string_lossy(),
                None,
                7777,
                6,
                "pw123",
            )
            .unwrap();

        let mod_stage = tmp.path().join("host_mod");
        std::fs::create_dir_all(mod_stage.join("Scripts")).unwrap();
        std::fs::write(mod_stage.join("Scripts\\main.lua"), b"print('synced!')").unwrap();

        let host_mod = ModRecord {
            id: "host-m1".into(),
            name: "CoopQoL".into(),
            folder_name: "CoopQoL".into(),
            version: "1.4.0".into(),
            author: "Host".into(),
            lane: ModLane::Ue4ssMod,
            is_master: false,
            staging_path: mod_stage.to_string_lossy().to_string(),
            archive_name: None,
            nexus_mod_id: None,
            nexus_file_id: None,
            nexus_url: None,
            endorse_status: EndorseStatus::Unknown,
            launched_with_mod: false,
            fomod_choices_json: None,
            tags: Vec::new(),
            installed_at: Utc::now().to_rfc3339(),
        };
        host_db
            .insert_mod(&host_mod, Some(&world.profile_id))
            .unwrap();

        let svc = SyncService::new();
        let st = svc
            .start_host(Arc::clone(&host_db), 0, false, tmp.path().to_owned())
            .await
            .unwrap();
        assert!(st.running);

        let ep = format!("http://127.0.0.1:{}", st.sync_port);
        let listing = probe_direct_host(&ep).await.unwrap();
        assert_eq!(listing.len(), 1);
        assert_eq!(listing[0].name, "Friends Realm");
        assert!(listing[0].password_required);

        // Client syncs into its own DB & staging dir
        let client_db = Database::open_in_memory().unwrap();
        let client_staging = tmp.path().join("client_staging");
        let review=preview(&ep,&world.id,"pw123",GamePlatform::Steam).await.unwrap();
        assert_eq!(review["units"].as_array().unwrap().len(),1);
        assert!(!review.to_string().contains("downloadUrl"));
        assert!(preview(&ep,&world.id,"wrong",GamePlatform::Steam).await.is_err());
        assert!(sync_remote_world_to_profile(&client_db,&client_staging,&ep,&world.id,"pw123",GamePlatform::Steam,Some("stale"),|_|{}).await.is_err());
        assert!(!client_staging.exists());
        // Alter the staged payload after transfer. No success signal or profile
        // may escape if the on-disk bytes no longer match the reviewed host.
        let mut corrupted = false;
        let failure = sync_remote_world_to_profile(
            &client_db, &client_staging, &ep, &world.id, "pw123", GamePlatform::Steam,
            review["approval"].as_str(), |ev| {
                assert_ne!(ev.stage, "ready");
                if ev.stage == "verify" {
                    let file = WalkDir::new(&client_staging).into_iter().flatten()
                        .find(|e| e.file_name() == "main.lua").unwrap();
                    std::fs::write(file.path(), b"print('broken!')").unwrap();
                    corrupted = true;
                }
            }
        ).await;
        assert!(corrupted && failure.is_err());
        assert!(client_db.find_server_profile(&ep, &world.id, GamePlatform::Steam).unwrap().is_none());
        let mut stages = Vec::new();
        let res = sync_remote_world_to_profile(
            &client_db,
            &client_staging,
            &ep,
            &world.id,
            "pw123",
            GamePlatform::Steam,
            review["approval"].as_str(),
            |ev| {
                assert_eq!(ev.approval.as_deref(), review["approval"].as_str());
                stages.push(ev.stage);
            },
        )
        .await
        .unwrap();
        assert!(stages.ends_with(&["downloaded".to_string(), "verify".into(), "ready".into()]));
        assert!(res.profile.is_server_profile);
        assert_eq!(res.downloaded_files, 1);
        assert_eq!(res.reused_files, 0);

        // Second sync should reuse verified SHA-256 cache (0 downloads!)
        let res2 = sync_remote_world_to_profile(
            &client_db,
            &client_staging,
            &ep,
            &world.id,
            "pw123",
            GamePlatform::Steam,
            None,
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(res2.downloaded_files, 0);
        assert_eq!(res2.reused_files, 1);
        let gdk = sync_remote_world_to_profile(
            &client_db,
            &client_staging,
            &ep,
            &world.id,
            "pw123",
            GamePlatform::GamePass,
            None,
            |_| {},
        )
        .await
        .unwrap();
        assert_ne!(gdk.profile.id, res.profile.id);
        assert_eq!(gdk.profile.store_platform, GamePlatform::GamePass);
        let first = client_db
            .list_profile_mods(&res.profile.id)
            .unwrap()
            .remove(0)
            .mod_record;
        std::fs::write(mod_stage.join("Scripts/extra.lua"), b"patch").unwrap();
        let next = sync_remote_world_to_profile(
            &client_db,
            &client_staging,
            &ep,
            &world.id,
            "pw123",
            GamePlatform::Steam,
            None,
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!((next.downloaded_files, next.reused_files), (1, 1));
        assert!(!Path::new(&first.staging_path)
            .join("Scripts/extra.lua")
            .exists());
        let mut mf =
            build_manifest_and_file_map(&host_db, &world.id, GamePlatform::Steam, "secret", None)
                .unwrap()
                .0;
        for path in [
            "../outside.lua",
            "scripts/secret.txt",
            "scripts/CON.lua",
            "settings.ini",
            "scripts/x.txt:extra",
        ] {
            mf.units[0].files[0].target =
                format!("RSDragonwilds/Binaries/Win64/ue4ss/Mods/CoopQoL/{path}");
            assert!(validate_manifest(&mf, &world.id, GamePlatform::Steam).is_err());
        }
        assert!(sync_remote_world_to_profile(
            &client_db,
            &client_staging,
            &ep,
            &world.id,
            "wrong",
            GamePlatform::Steam,
            None,
            |_| {}
        )
        .await
        .is_err());
        assert_eq!(
            client_db
                .get_profile(&res.profile.id)
                .unwrap()
                .sync_revision,
            Some(next.revision)
        );

        svc.stop_host();
    }
}
