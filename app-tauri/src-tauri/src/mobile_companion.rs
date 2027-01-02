//! Desktop Mobile Companion Bridge (Android APK + Instant Mobile PWA).
//!
//! Security & privacy:
//! - Opt-in bridge bound to `0.0.0.0:<port>` (default 47892) so phones on the same LAN Wi-Fi
//!   or personal Tailscale (`100.64.0.0/10`) network can pair and connect.
//! - Pairing requires a single-use 256-bit token + 6-digit PIN (valid 5 minutes, locked out
//!   after 5 invalid tries, constant-time verified).
//! - Paired devices receive a per-device Bearer token stored strictly as a SHA-256 hash on disk
//!   (`mobile-devices.json`) and can be revoked individually in 1 click.
//! - API key syncing (Nexus, CurseForge, GitHub) is strictly opt-in per pairing session.
//! - Uploaded mod archives (`.zip`, `.7z`, `.rar`, max 1.5 GiB) are streamed safely with
//!   sanitized filenames into `<staging_dir>/mobile_inbox/` and handed to Sync's normal installer.

use crate::{author_publish, curseforge, db::Database, nexus, AppError, AppResult, AppState};
use axum::{
    body::Body,
    extract::{Path as AxumPath, Query, State as AxumState},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tauri::{AppHandle, Emitter, State};
use tokio::{io::AsyncWriteExt, net::TcpListener, sync::Mutex, task::JoinHandle};

const DEFAULT_MOBILE_PORT: u16 = 47892;
const MOBILE_PORT_SETTING: &str = "mobile_companion_port";
const DEVICES_FILE: &str = "mobile-devices.json";
const INBOX_FILE: &str = "mobile-inbox.json";
const EVENTS_FILE: &str = "mobile-events.json";
const MAX_UPLOAD_BYTES: u64 = 1536 * 1024 * 1024; // 1.5 GiB
const PAIRING_TTL_SECS: u64 = 300; // 5 minutes
const MAX_PAIR_ATTEMPTS: u8 = 5;

const PWA_INDEX_HTML: &str = include_str!("../mobile-pwa/index.html");
const PWA_MANIFEST: &str = include_str!("../mobile-pwa/manifest.webmanifest");
const PWA_SW_JS: &str = include_str!("../mobile-pwa/sw.js");
const PWA_ICON_SVG: &str = include_str!("../mobile-pwa/icon.svg");

const KEYRING_SERVICE_AUTHOR: &str = "dragonwilds-sync";
const CF_AUTHOR_KEY_USER: &str = "curseforge_author_token";
const GH_AUTHOR_KEY_USER: &str = "github_author_token";

fn bad(msg: impl Into<String>) -> AppError {
    AppError::Config(msg.into())
}

fn computer_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Dragonwilds PC".into())
}

fn sha256_hex(input: &str) -> String {
    hex::encode(Sha256::digest(input.as_bytes()))
}

fn random_hex(n_bytes: usize) -> String {
    let mut buf = vec![0u8; n_bytes];
    let _ = getrandom::fill(&mut buf);
    hex::encode(buf)
}

fn random_pin() -> String {
    let mut buf = [0u8; 4];
    let _ = getrandom::fill(&mut buf);
    let n = u32::from_le_bytes(buf) % 1_000_000;
    format!("{n:06}")
}

fn ct_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}

fn is_tailscale_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    // CGNAT 100.64.0.0/10 used by Tailscale
    o[0] == 100 && (o[1] & 0xC0) == 64
}

fn is_private_lan_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    o[0] == 192 && o[1] == 168
        || o[0] == 10
        || (o[0] == 172 && (16..=31).contains(&o[1]))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedEndpoint {
    pub kind: String, // "lan" | "tailscale" | "local"
    pub label: String,
    pub ip: String,
    pub url: String,
}

pub fn detect_endpoints(port: u16) -> Vec<DetectedEndpoint> {
    let mut lan = Vec::new();
    let mut ts = Vec::new();
    if let Ok(ifaces) = if_addrs::get_if_addrs() {
        for iface in ifaces {
            if iface.is_loopback() {
                continue;
            }
            if let IpAddr::V4(v4) = iface.ip() {
                let ip = v4.to_string();
                if is_tailscale_ipv4(v4) {
                    ts.push(DetectedEndpoint {
                        kind: "tailscale".into(),
                        label: format!("Tailscale / Remote ({})", iface.name),
                        url: format!("http://{ip}:{port}"),
                        ip,
                    });
                } else if is_private_lan_ipv4(v4) {
                    lan.push(DetectedEndpoint {
                        kind: "lan".into(),
                        label: format!("Wi-Fi / LAN ({})", iface.name),
                        url: format!("http://{ip}:{port}"),
                        ip,
                    });
                }
            }
        }
    }
    let mut out = Vec::new();
    out.extend(lan);
    out.extend(ts);
    if out.is_empty() {
        out.push(DetectedEndpoint {
            kind: "local".into(),
            label: "Localhost".into(),
            ip: "127.0.0.1".into(),
            url: format!("http://127.0.0.1:{port}"),
        });
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedMobileDevice {
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub token_hash: String,
    pub paired_at: String,
    pub last_seen_at: String,
    pub keys_synced: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedMobileDeviceView {
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub paired_at: String,
    pub last_seen_at: String,
    pub keys_synced: bool,
}

impl From<&PairedMobileDevice> for PairedMobileDeviceView {
    fn from(d: &PairedMobileDevice) -> Self {
        Self {
            device_id: d.device_id.clone(),
            device_name: d.device_name.clone(),
            platform: d.platform.clone(),
            paired_at: d.paired_at.clone(),
            last_seen_at: d.last_seen_at.clone(),
            keys_synced: d.keys_synced,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileEvent {
    pub seq: u64,
    pub kind: String, // "mod_update" | "game_patch" | "server_push" | "board_activity"
    pub title: String,
    pub detail: String,
    pub target_tab: String, // "pc" | "push" | "replies"
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileInboxItem {
    pub id: String,
    pub kind: String, // "file" | "link"
    pub label: String,
    pub path_or_url: String,
    pub note: Option<String>,
    pub device_name: String,
    pub size_bytes: Option<u64>,
    pub received_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobilePairingSessionView {
    pub pairing_token: String,
    pub pin: String,
    pub pairing_url: String,
    pub host_url: String,
    pub expires_in_secs: u64,
    pub allow_key_sync: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileBridgeStatus {
    pub running: bool,
    pub port: u16,
    pub computer_name: String,
    pub endpoints: Vec<DetectedEndpoint>,
    pub devices: Vec<PairedMobileDeviceView>,
    pub active_pairing: Option<MobilePairingSessionView>,
    pub inbox_count: usize,
}

struct ActivePairing {
    token: String,
    pin: String,
    host_url: String,
    allow_key_sync: bool,
    created_at: Instant,
    failed_attempts: u8,
}

struct RunningBridge {
    port: u16,
    handle: JoinHandle<()>,
}

pub struct MobileCompanionManager {
    running: Mutex<Option<RunningBridge>>,
    pairing: Arc<Mutex<Option<ActivePairing>>>,
}

impl MobileCompanionManager {
    pub fn new() -> Self {
        Self {
            running: Mutex::new(None),
            pairing: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn stop(&self) {
        let mut guard = self.running.lock().await;
        if let Some(r) = guard.take() {
            r.handle.abort();
        }
        *self.pairing.lock().await = None;
    }
}

#[derive(Clone)]
struct BridgeHttpState {
    app: AppHandle,
    db: Arc<Database>,
    data_dir: PathBuf,
    pairing: Arc<Mutex<Option<ActivePairing>>>,
}

fn load_devices(data_dir: &Path) -> Vec<PairedMobileDevice> {
    let p = data_dir.join(DEVICES_FILE);
    fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_devices(data_dir: &Path, devices: &[PairedMobileDevice]) -> AppResult<()> {
    fs::create_dir_all(data_dir)?;
    let bytes = serde_json::to_vec_pretty(devices)?;
    fs::write(data_dir.join(DEVICES_FILE), bytes)?;
    Ok(())
}

fn load_inbox(data_dir: &Path) -> Vec<MobileInboxItem> {
    let p = data_dir.join(INBOX_FILE);
    fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn load_events(data_dir: &Path) -> Vec<MobileEvent> {
    let p = data_dir.join(EVENTS_FILE);
    fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn record_mobile_event(
    data_dir: &Path,
    kind: &str,
    title: &str,
    detail: &str,
    target_tab: &str,
) -> AppResult<MobileEvent> {
    fs::create_dir_all(data_dir)?;
    let mut list = load_events(data_dir);
    // Avoid duplicate consecutive alerts with identical kind + title within the recent list
    if let Some(existing) = list.first() {
        if existing.kind == kind && existing.title == title && existing.detail == detail {
            return Ok(existing.clone());
        }
    }
    let next_seq = list.iter().map(|e| e.seq).max().unwrap_or(0) + 1;
    let ev = MobileEvent {
        seq: next_seq,
        kind: kind.to_string(),
        title: title.chars().take(120).collect(),
        detail: detail.chars().take(280).collect(),
        target_tab: target_tab.to_string(),
        created_at: Utc::now().to_rfc3339(),
    };
    list.insert(0, ev.clone());
    list.truncate(40);
    fs::write(data_dir.join(EVENTS_FILE), serde_json::to_vec_pretty(&list)?)?;
    Ok(ev)
}

fn push_inbox_item(data_dir: &Path, item: MobileInboxItem) -> AppResult<()> {
    fs::create_dir_all(data_dir)?;
    let mut list = load_inbox(data_dir);
    list.insert(0, item);
    list.truncate(50);
    fs::write(data_dir.join(INBOX_FILE), serde_json::to_vec_pretty(&list)?)?;
    Ok(())
}

fn read_author_keyring(user: &str) -> Option<String> {
    keyring::Entry::new(KEYRING_SERVICE_AUTHOR, user)
        .ok()
        .and_then(|e| e.get_password().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn collect_syncable_keys() -> Value {
    json!({
        "nexusApiKey": nexus::get_api_key(),
        "curseforgeApiKey": curseforge::get_curseforge_api_key(),
        "curseforgeAuthorToken": read_author_keyring(CF_AUTHOR_KEY_USER),
        "githubToken": read_author_keyring(GH_AUTHOR_KEY_USER),
    })
}

fn saved_port(db: &Database) -> u16 {
    db.get_setting(MOBILE_PORT_SETTING)
        .ok()
        .flatten()
        .and_then(|s| s.trim().parse::<u16>().ok())
        .filter(|p| *p >= 1024)
        .unwrap_or(DEFAULT_MOBILE_PORT)
}

fn sanitize_archive_name(raw: &str) -> AppResult<String> {
    let decoded = percent_encoding::percent_decode_str(raw)
        .decode_utf8_lossy()
        .to_string();
    let base = Path::new(&decoded)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim();
    if base.is_empty() || base.contains("..") || base.len() > 180 {
        return Err(bad("Invalid mod archive filename."));
    }
    let clean: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ' | '(' | ')') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let lower = clean.to_ascii_lowercase();
    if !lower.ends_with(".zip") && !lower.ends_with(".7z") && !lower.ends_with(".rar") {
        return Err(bad("Only .zip, .7z, and .rar mod archives can be pushed."));
    }
    Ok(clean)
}

fn authenticate_device(headers: &HeaderMap, data_dir: &Path) -> Option<PairedMobileDevice> {
    let auth = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())?;
    let token = auth.strip_prefix("Bearer ")?.trim();
    if token.len() < 24 {
        return None;
    }
    let hash = sha256_hex(token);
    let mut devices = load_devices(data_dir);
    let idx = devices.iter().position(|d| ct_eq(&d.token_hash, &hash))?;
    devices[idx].last_seen_at = Utc::now().to_rfc3339();
    let matched = devices[idx].clone();
    let _ = save_devices(data_dir, &devices);
    Some(matched)
}

fn with_cors(mut resp: Response) -> Response {
    let h = resp.headers_mut();
    h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    h.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Authorization, Content-Type, X-File-Name"),
    );
    h.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    resp
}

fn json_err(status: StatusCode, msg: impl Into<String>) -> Response {
    with_cors((status, Json(json!({ "error": msg.into() }))).into_response())
}

fn json_ok(val: Value) -> Response {
    with_cors((StatusCode::OK, Json(val)).into_response())
}

async fn handle_options() -> Response {
    with_cors(StatusCode::NO_CONTENT.into_response())
}

async fn serve_pwa_index() -> Response {
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        PWA_INDEX_HTML,
    )
        .into_response()
}

async fn serve_pwa_manifest() -> Response {
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/manifest+json; charset=utf-8")],
        PWA_MANIFEST,
    )
        .into_response()
}

async fn serve_pwa_sw() -> Response {
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/javascript; charset=utf-8")],
        PWA_SW_JS,
    )
        .into_response()
}

async fn serve_pwa_icon() -> Response {
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "image/svg+xml")],
        PWA_ICON_SVG,
    )
        .into_response()
}

async fn api_ping(AxumState(st): AxumState<BridgeHttpState>) -> Response {
    let port = saved_port(&st.db);
    json_ok(json!({
        "app": "Dragonwilds: Sync",
        "version": env!("CARGO_PKG_VERSION"),
        "computerName": computer_name(),
        "endpoints": detect_endpoints(port),
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairRequest {
    pairing_token: String,
    pin: String,
    device_name: Option<String>,
    platform: Option<String>,
}

async fn api_pair(
    AxumState(st): AxumState<BridgeHttpState>,
    Json(req): Json<PairRequest>,
) -> Response {
    let mut guard = st.pairing.lock().await;
    let Some(session) = guard.as_mut() else {
        return json_err(
            StatusCode::UNAUTHORIZED,
            "No active pairing session on PC. Generate a new QR code in Dragonwilds: Sync.",
        );
    };
    if session.created_at.elapsed() > Duration::from_secs(PAIRING_TTL_SECS) {
        *guard = None;
        return json_err(
            StatusCode::UNAUTHORIZED,
            "Pairing code expired. Generate a fresh QR code on your PC.",
        );
    }
    if session.failed_attempts >= MAX_PAIR_ATTEMPTS {
        *guard = None;
        return json_err(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many failed pairing attempts. Generate a new QR code on your PC.",
        );
    }
    if !ct_eq(req.pairing_token.trim(), &session.token) || !ct_eq(req.pin.trim(), &session.pin) {
        session.failed_attempts += 1;
        return json_err(StatusCode::UNAUTHORIZED, "Invalid pairing token or 6-digit PIN.");
    }

    let allow_keys = session.allow_key_sync;
    *guard = None; // Single-use pairing token consumed
    drop(guard);

    let bearer = format!("dwsm_{}", random_hex(32));
    let device_name = req
        .device_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Android Phone")
        .chars()
        .take(64)
        .collect::<String>();
    let platform = req
        .platform
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("android")
        .chars()
        .take(32)
        .collect::<String>();
    let now = Utc::now().to_rfc3339();
    let device_id = uuid::Uuid::new_v4().to_string();
    let dev = PairedMobileDevice {
        device_id: device_id.clone(),
        device_name: device_name.clone(),
        platform,
        token_hash: sha256_hex(&bearer),
        paired_at: now.clone(),
        last_seen_at: now,
        keys_synced: allow_keys,
    };

    let mut devices = load_devices(&st.data_dir);
    devices.push(dev);
    if let Err(e) = save_devices(&st.data_dir, &devices) {
        return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    }

    let _ = st.app.emit_to("main", "mobile-bridge-changed", &device_name);
    let _ = st.app.emit_to(
        "main",
        "provider-status",
        format!("Paired phone \"{device_name}\" with Dragonwilds: Sync."),
    );

    let mut payload = json!({
        "deviceId": device_id,
        "bearerToken": bearer,
        "pcName": computer_name(),
        "syncVersion": env!("CARGO_PKG_VERSION"),
    });
    if allow_keys {
        payload["keys"] = collect_syncable_keys();
    }
    json_ok(payload)
}

async fn api_status(AxumState(st): AxumState<BridgeHttpState>, headers: HeaderMap) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    let platform_str = st
        .db
        .get_setting("active_platform")
        .ok()
        .flatten()
        .unwrap_or_else(|| "steam".into());
    let profiles = st.db.list_profiles().unwrap_or_default();
    let active_prof = profiles
        .iter()
        .find(|p| p.store_platform.as_str().eq_ignore_ascii_case(&platform_str))
        .or_else(|| profiles.first());

    let rs_dirs = crate::rssaves::candidate_data_dirs();
    let rssaves_summary = if let Some(d) = rs_dirs.first() {
        let info = crate::rssaves::inspect_rssaves_dir(Some(d), Vec::new(), true, None, true, None);
        format!(
            "{} chars · {} worlds",
            info.character_sidecar_count, info.world_sidecar_count
        )
    } else {
        "Not detected".into()
    };

    json_ok(json!({
        "computerName": computer_name(),
        "syncVersion": env!("CARGO_PKG_VERSION"),
        "activeStorefront": platform_str,
        "activeProfile": active_prof.map(|p| p.name.clone()).unwrap_or_else(|| "As installed".into()),
        "profileCount": profiles.len(),
        "frameworksSummary": "UE4SS · RuneSchema · Settings Menu",
        "rssavesSummary": rssaves_summary,
        "inboxCount": load_inbox(&st.data_dir).len(),
    }))
}

async fn api_mods(AxumState(st): AxumState<BridgeHttpState>, headers: HeaderMap) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    let profiles = st.db.list_profiles().unwrap_or_default();
    let platform_str = st
        .db
        .get_setting("active_platform")
        .ok()
        .flatten()
        .unwrap_or_else(|| "steam".into());
    let active = profiles
        .iter()
        .find(|p| p.store_platform.as_str().eq_ignore_ascii_case(&platform_str))
        .or_else(|| profiles.first());
    let mods: Vec<Value> = if let Some(prof) = active {
        st.db
            .list_profile_mods(&prof.id)
            .unwrap_or_default()
            .into_iter()
            .map(|e| {
                let has_icon = crate::mod_thumbnails::read_raw_thumbnail_bytes(Path::new(
                    &e.mod_record.staging_path,
                ))
                .is_some();
                json!({
                    "id": e.mod_id,
                    "name": e.mod_record.name,
                    "author": e.mod_record.author,
                    "version": e.mod_record.version,
                    "lane": e.mod_record.lane.as_str(),
                    "enabled": e.enabled,
                    "canToggle": true,
                    "hasIcon": has_icon,
                    "iconUrl": if has_icon { Some(format!("/api/v1/mods/icon/{}", e.mod_id)) } else { None },
                    "nexusModId": e.mod_record.nexus_mod_id,
                    "nexusUrl": e.mod_record.nexus_url,
                })
            })
            .collect()
    } else {
        st.db
            .list_all_mods()
            .unwrap_or_default()
            .into_iter()
            .map(|m| {
                let has_icon =
                    crate::mod_thumbnails::read_raw_thumbnail_bytes(Path::new(&m.staging_path))
                        .is_some();
                json!({
                    "id": m.id,
                    "name": m.name,
                    "author": m.author,
                    "version": m.version,
                    "lane": m.lane.as_str(),
                    "enabled": true,
                    "canToggle": false,
                    "hasIcon": has_icon,
                    "iconUrl": if has_icon { Some(format!("/api/v1/mods/icon/{}", m.id)) } else { None },
                    "nexusModId": m.nexus_mod_id,
                    "nexusUrl": m.nexus_url,
                })
            })
            .collect()
    };
    json_ok(Value::Array(mods))
}

async fn api_mod_icon(
    AxumState(st): AxumState<BridgeHttpState>,
    headers: HeaderMap,
    AxumPath(mod_id): AxumPath<String>,
) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    let mods = st.db.list_all_mods().unwrap_or_default();
    let Some(m) = mods.into_iter().find(|x| x.id == mod_id) else {
        return with_cors(StatusCode::NOT_FOUND.into_response());
    };
    let Some((bytes, mime)) =
        crate::mod_thumbnails::read_raw_thumbnail_bytes(Path::new(&m.staging_path))
    else {
        return with_cors(StatusCode::NOT_FOUND.into_response());
    };
    let etag = format!("\"{}\"", hex::encode(Sha256::digest(&bytes))[..16].to_string());
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v == etag)
    {
        return with_cors(StatusCode::NOT_MODIFIED.into_response());
    }
    let mut resp = (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "public, max-age=604800"),
        ],
        bytes,
    )
        .into_response();
    if let Ok(v) = HeaderValue::from_str(&etag) {
        resp.headers_mut().insert(header::ETAG, v);
    }
    with_cors(resp)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToggleModPayload {
    mod_id: String,
    enabled: bool,
}

async fn api_toggle_mod(
    AxumState(st): AxumState<BridgeHttpState>,
    headers: HeaderMap,
    Json(req): Json<ToggleModPayload>,
) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    let profiles = st.db.list_profiles().unwrap_or_default();
    let platform_str = st
        .db
        .get_setting("active_platform")
        .ok()
        .flatten()
        .unwrap_or_else(|| "steam".into());
    let Some(active) = profiles
        .iter()
        .find(|p| p.store_platform.as_str().eq_ignore_ascii_case(&platform_str))
        .or_else(|| profiles.first())
    else {
        return json_err(StatusCode::BAD_REQUEST, "No active profile on PC.");
    };
    if let Err(e) = st
        .db
        .set_profile_mod_enabled(&active.id, &req.mod_id, req.enabled)
    {
        return json_err(StatusCode::BAD_REQUEST, e.to_string());
    }
    let _ = st.app.emit_to("main", "mobile-mods-changed", &active.id);
    json_ok(json!({ "ok": true, "profileId": active.id, "modId": req.mod_id, "enabled": req.enabled }))
}

async fn api_check_updates(
    AxumState(st): AxumState<BridgeHttpState>,
    headers: HeaderMap,
) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    let _ = st.app.emit_to("main", "mobile-check-updates", ());
    json_ok(json!({ "ok": true, "message": "Triggered update check on PC." }))
}

async fn api_events(
    AxumState(st): AxumState<BridgeHttpState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    let since: u64 = q
        .get("since")
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let all = load_events(&st.data_dir);
    let latest_seq = all.iter().map(|e| e.seq).max().unwrap_or(0);
    let filtered: Vec<MobileEvent> = all.into_iter().filter(|e| e.seq > since).collect();
    json_ok(json!({
        "latestSeq": latest_seq,
        "events": filtered,
    }))
}

async fn api_inbox(AxumState(st): AxumState<BridgeHttpState>, headers: HeaderMap) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    let list = load_inbox(&st.data_dir);
    json_ok(serde_json::to_value(list).unwrap_or(json!([])))
}

async fn api_push_file(
    AxumState(st): AxumState<BridgeHttpState>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let Some(device) = authenticate_device(&headers, &st.data_dir) else {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    };
    let raw_name = headers
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("mobile-mod.zip");
    let clean_name = match sanitize_archive_name(raw_name) {
        Ok(n) => n,
        Err(e) => return json_err(StatusCode::BAD_REQUEST, e.to_string()),
    };

    let staging = st
        .db
        .get_setting("staging_dir")
        .ok()
        .flatten()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| st.data_dir.join("staging"));
    let inbox_dir = staging.join("mobile_inbox");
    if let Err(e) = fs::create_dir_all(&inbox_dir) {
        return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    }
    let ts = Utc::now().format("%Y%m%d_%H%M%S");
    let dest = inbox_dir.join(format!("{ts}_{clean_name}"));

    let mut file = match tokio::fs::File::create(&dest).await {
        Ok(f) => f,
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };

    let mut stream = body.into_data_stream();
    let mut written: u64 = 0;
    while let Some(chunk) = stream.next().await {
        let bytes = match chunk {
            Ok(b) => b,
            Err(e) => {
                drop(file);
                let _ = fs::remove_file(&dest);
                return json_err(StatusCode::BAD_REQUEST, format!("Upload stream failed: {e}"));
            }
        };
        written = written.saturating_add(bytes.len() as u64);
        if written > MAX_UPLOAD_BYTES {
            drop(file);
            let _ = fs::remove_file(&dest);
            return json_err(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Archive exceeds 1.5 GiB mobile push limit.",
            );
        }
        if let Err(e) = file.write_all(&bytes).await {
            drop(file);
            let _ = fs::remove_file(&dest);
            return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
        }
    }
    if written == 0 {
        drop(file);
        let _ = fs::remove_file(&dest);
        return json_err(StatusCode::BAD_REQUEST, "Uploaded archive was empty.");
    }
    let _ = file.flush().await;
    drop(file);

    let dest_str = dest.to_string_lossy().to_string();
    let item = MobileInboxItem {
        id: uuid::Uuid::new_v4().to_string(),
        kind: "file".into(),
        label: clean_name.clone(),
        path_or_url: dest_str.clone(),
        note: Some(format!("Pushed from {}", device.device_name)),
        device_name: device.device_name.clone(),
        size_bytes: Some(written),
        received_at: Utc::now().to_rfc3339(),
    };
    let _ = push_inbox_item(&st.data_dir, item.clone());
    // Hand directly to Desktop Sync's normal archive review & install queue!
    let _ = st.app.emit_to("main", "provider-archive", &dest_str);
    let _ = st.app.emit_to(
        "main",
        "provider-status",
        format!("Received \"{clean_name}\" from {} — opening review…", device.device_name),
    );
    let _ = st.app.emit_to("main", "mobile-bridge-changed", "inbox");

    json_ok(json!({ "ok": true, "item": item }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PushLinkRequest {
    url: String,
    note: Option<String>,
}

async fn api_push_link(
    AxumState(st): AxumState<BridgeHttpState>,
    headers: HeaderMap,
    Json(req): Json<PushLinkRequest>,
) -> Response {
    let Some(device) = authenticate_device(&headers, &st.data_dir) else {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    };
    let url = req.url.trim().to_string();
    let lower = url.to_ascii_lowercase();
    let allowed = lower.starts_with("nxm://")
        || lower.starts_with("curseforge://")
        || lower.starts_with("https://www.nexusmods.com/")
        || lower.starts_with("https://nexusmods.com/")
        || lower.starts_with("https://www.curseforge.com/")
        || lower.starts_with("https://github.com/");
    if !allowed {
        return json_err(
            StatusCode::BAD_REQUEST,
            "Only Nexus Mods, CurseForge, GitHub, nxm://, or curseforge:// links are supported.",
        );
    }

    let label = req
        .note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| url.clone());

    let item = MobileInboxItem {
        id: uuid::Uuid::new_v4().to_string(),
        kind: "link".into(),
        label: label.clone(),
        path_or_url: url.clone(),
        note: req.note.clone(),
        device_name: device.device_name.clone(),
        size_bytes: None,
        received_at: Utc::now().to_rfc3339(),
    };
    let _ = push_inbox_item(&st.data_dir, item.clone());

    let msg = if lower.starts_with("nxm://") {
        let _ = st.app.emit_to("main", "nxm-link", &url);
        "Triggered NXM download on PC!"
    } else if lower.starts_with("curseforge://") {
        let _ = st.app.emit_to("main", "curseforge-link", &url);
        "Triggered CurseForge download on PC!"
    } else {
        let _ = st.app.emit_to(
            "main",
            "provider-status",
            format!("Phone pushed link: {label} (open Mobile Companion Inbox on PC)"),
        );
        "Added mod link to PC Mobile Inbox!"
    };
    let _ = st.app.emit_to("main", "mobile-bridge-changed", "inbox");
    json_ok(json!({ "ok": true, "message": msg, "item": item }))
}

async fn api_browse(
    AxumState(st): AxumState<BridgeHttpState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    let query = q.get("q").cloned().unwrap_or_default();
    let sort = q.get("sort").cloned().unwrap_or_else(|| "updated".into());
    match nexus::search_nexus_mods(&query, "all", &sort, 1).await {
        Ok(list) => json_ok(serde_json::to_value(list).unwrap_or(json!([]))),
        Err(e) => json_err(StatusCode::BAD_GATEWAY, e.to_string()),
    }
}

async fn api_author_mods(
    AxumState(st): AxumState<BridgeHttpState>,
    headers: HeaderMap,
) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    match author_publish::author_list_nexus_mods(Some(true), Some(false)).await {
        Ok(list) => json_ok(serde_json::to_value(list).unwrap_or(json!([]))),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e.to_string()),
    }
}

async fn api_author_bugs(
    AxumState(st): AxumState<BridgeHttpState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    let Some(v3_id) = q.get("v3ModId").filter(|s| !s.trim().is_empty()) else {
        return json_err(StatusCode::BAD_REQUEST, "Missing v3ModId.");
    };
    match author_publish::author_list_nexus_mod_bugs(v3_id.clone(), Some("open".into()), None).await {
        Ok(list) => json_ok(serde_json::to_value(list).unwrap_or(json!([]))),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e.to_string()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BugReplyPayload {
    bug_id: String,
    content: String,
}

async fn api_bug_reply(
    AxumState(st): AxumState<BridgeHttpState>,
    headers: HeaderMap,
    Json(req): Json<BugReplyPayload>,
) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    match author_publish::author_reply_nexus_mod_bug(req.bug_id, req.content).await {
        Ok(res) => json_ok(serde_json::to_value(res).unwrap_or(json!({"ok":true}))),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e.to_string()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BugStatusPayload {
    bug_id: String,
    status: String,
    fixed_version: Option<String>,
}

async fn api_bug_status(
    AxumState(st): AxumState<BridgeHttpState>,
    headers: HeaderMap,
    Json(req): Json<BugStatusPayload>,
) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    match author_publish::author_update_nexus_mod_bug(req.bug_id, req.status, req.fixed_version)
        .await
    {
        Ok(res) => json_ok(serde_json::to_value(res).unwrap_or(json!({"ok":true}))),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e.to_string()),
    }
}

async fn api_github_issues(
    AxumState(st): AxumState<BridgeHttpState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    let Some(repo) = q.get("repo").map(|s| s.trim().to_string()) else {
        return json_err(StatusCode::BAD_REQUEST, "Missing repo=owner/name.");
    };
    if !crate::mod_identity::valid_repo(&repo) {
        return json_err(StatusCode::BAD_REQUEST, "Invalid GitHub owner/repo.");
    }
    let Ok(client) = reqwest::Client::builder()
        .user_agent("Dragonwilds-Sync-MobileBridge/1.0")
        .https_only(true)
        .timeout(Duration::from_secs(15))
        .build()
    else {
        return json_err(StatusCode::INTERNAL_SERVER_ERROR, "HTTP client unavailable.");
    };
    let mut req_b = client
        .get(format!(
            "https://api.github.com/repos/{repo}/issues?state=open&sort=updated&per_page=15"
        ))
        .header("Accept", "application/vnd.github+json");
    if let Some(tok) = read_author_keyring(GH_AUTHOR_KEY_USER) {
        req_b = req_b.header("Authorization", format!("Bearer {tok}"));
    }
    match req_b.send().await {
        Ok(resp) if resp.status().is_success() => {
            let arr: Vec<Value> = resp.json().await.unwrap_or_default();
            let mapped: Vec<Value> = arr
                .into_iter()
                .map(|i| {
                    json!({
                        "number": i.get("number").and_then(Value::as_i64).unwrap_or(0),
                        "title": i.get("title").and_then(Value::as_str).unwrap_or("Issue"),
                        "author": i.pointer("/user/login").and_then(Value::as_str).unwrap_or("user"),
                        "comments": i.get("comments").and_then(Value::as_i64).unwrap_or(0),
                        "updatedAt": i.get("updated_at").and_then(Value::as_str).unwrap_or(""),
                        "htmlUrl": i.get("html_url").and_then(Value::as_str).unwrap_or(""),
                    })
                })
                .collect();
            json_ok(Value::Array(mapped))
        }
        Ok(resp) => json_err(
            StatusCode::BAD_GATEWAY,
            format!("GitHub returned HTTP {}", resp.status().as_u16()),
        ),
        Err(e) => json_err(StatusCode::BAD_GATEWAY, e.without_url().to_string()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitHubReplyPayload {
    repo: String,
    issue_number: i64,
    body: String,
}

async fn api_github_reply(
    AxumState(st): AxumState<BridgeHttpState>,
    headers: HeaderMap,
    Json(req): Json<GitHubReplyPayload>,
) -> Response {
    if authenticate_device(&headers, &st.data_dir).is_none() {
        return json_err(StatusCode::UNAUTHORIZED, "Device not paired or token revoked.");
    }
    let repo = req.repo.trim();
    if !crate::mod_identity::valid_repo(repo) || req.issue_number <= 0 || req.body.trim().is_empty()
    {
        return json_err(StatusCode::BAD_REQUEST, "Invalid GitHub issue reply payload.");
    }
    let Some(token) = read_author_keyring(GH_AUTHOR_KEY_USER) else {
        return json_err(
            StatusCode::BAD_REQUEST,
            "Save a GitHub Personal Access Token on your PC in Sync Profile → Connections first.",
        );
    };
    let Ok(client) = reqwest::Client::builder()
        .user_agent("Dragonwilds-Sync-MobileBridge/1.0")
        .https_only(true)
        .timeout(Duration::from_secs(15))
        .build()
    else {
        return json_err(StatusCode::INTERNAL_SERVER_ERROR, "HTTP client unavailable.");
    };
    match client
        .post(format!(
            "https://api.github.com/repos/{repo}/issues/{}/comments",
            req.issue_number
        ))
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .json(&json!({ "body": req.body.trim() }))
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => json_ok(json!({ "ok": true })),
        Ok(resp) => json_err(
            StatusCode::BAD_GATEWAY,
            format!("GitHub rejected reply (HTTP {})", resp.status().as_u16()),
        ),
        Err(e) => json_err(StatusCode::BAD_GATEWAY, e.without_url().to_string()),
    }
}

fn build_router(state: BridgeHttpState) -> Router {
    Router::new()
        .route("/", get(serve_pwa_index))
        .route("/manifest.webmanifest", get(serve_pwa_manifest))
        .route("/sw.js", get(serve_pwa_sw))
        .route("/icon.svg", get(serve_pwa_icon))
        .route("/api/v1/ping", get(api_ping).options(handle_options))
        .route("/api/v1/pair", post(api_pair).options(handle_options))
        .route("/api/v1/status", get(api_status).options(handle_options))
        .route("/api/v1/events", get(api_events).options(handle_options))
        .route("/api/v1/mods", get(api_mods).options(handle_options))
        .route("/api/v1/mods/icon/:mod_id", get(api_mod_icon).options(handle_options))
        .route("/api/v1/mods/toggle", post(api_toggle_mod).options(handle_options))
        .route("/api/v1/mods/check-updates", post(api_check_updates).options(handle_options))
        .route("/api/v1/inbox", get(api_inbox).options(handle_options))
        .route("/api/v1/push/file", post(api_push_file).options(handle_options))
        .route("/api/v1/push/link", post(api_push_link).options(handle_options))
        .route("/api/v1/browse", get(api_browse).options(handle_options))
        .route("/api/v1/author/mods", get(api_author_mods).options(handle_options))
        .route("/api/v1/author/bugs", get(api_author_bugs).options(handle_options))
        .route("/api/v1/author/bugs/reply", post(api_bug_reply).options(handle_options))
        .route("/api/v1/author/bugs/status", post(api_bug_status).options(handle_options))
        .route("/api/v1/github/issues", get(api_github_issues).options(handle_options))
        .route("/api/v1/github/reply", post(api_github_reply).options(handle_options))
        .with_state(state)
}

async fn current_status(state: &AppState) -> MobileBridgeStatus {
    let running_guard = state.mobile.running.lock().await;
    let (running, port) = match running_guard.as_ref() {
        Some(r) => (true, r.port),
        None => (false, saved_port(&state.db)),
    };
    drop(running_guard);

    let mut pairing_guard = state.mobile.pairing.lock().await;
    let active_pairing = pairing_guard.as_ref().and_then(|p| {
        let elapsed = p.created_at.elapsed().as_secs();
        if elapsed >= PAIRING_TTL_SECS {
            None
        } else {
            Some(MobilePairingSessionView {
                pairing_token: p.token.clone(),
                pin: p.pin.clone(),
                pairing_url: format!(
                    "{}/?pair={}&pin={}",
                    p.host_url.trim_end_matches('/'),
                    p.token,
                    p.pin
                ),
                host_url: p.host_url.clone(),
                expires_in_secs: PAIRING_TTL_SECS - elapsed,
                allow_key_sync: p.allow_key_sync,
            })
        }
    });
    if active_pairing.is_none() {
        *pairing_guard = None;
    }
    drop(pairing_guard);

    let devices = load_devices(&state.data_dir)
        .iter()
        .map(PairedMobileDeviceView::from)
        .collect();

    MobileBridgeStatus {
        running,
        port,
        computer_name: computer_name(),
        endpoints: detect_endpoints(port),
        devices,
        active_pairing,
        inbox_count: load_inbox(&state.data_dir).len(),
    }
}

#[tauri::command]
pub async fn mobile_bridge_status(state: State<'_, AppState>) -> AppResult<MobileBridgeStatus> {
    Ok(current_status(&state).await)
}

#[tauri::command]
pub async fn mobile_bridge_start(
    app: AppHandle,
    state: State<'_, AppState>,
    port: Option<u16>,
) -> AppResult<MobileBridgeStatus> {
    let target_port = port.filter(|p| *p >= 1024).unwrap_or_else(|| saved_port(&state.db));
    let _ = state.db.set_setting(MOBILE_PORT_SETTING, &target_port.to_string());

    {
        let mut guard = state.mobile.running.lock().await;
        if let Some(old) = guard.take() {
            old.handle.abort();
        }
        let addr = SocketAddr::from(([0, 0, 0, 0], target_port));
        let listener = TcpListener::bind(addr).await.map_err(|e| {
            bad(format!(
                "Could not start Mobile Companion Bridge on port {target_port}: {e}"
            ))
        })?;
        let http_state = BridgeHttpState {
            app,
            db: state.db.clone(),
            data_dir: state.data_dir.clone(),
            pairing: state.mobile.pairing.clone(),
        };
        let router = build_router(http_state);
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        *guard = Some(RunningBridge {
            port: target_port,
            handle,
        });
    }

    Ok(current_status(&state).await)
}

#[tauri::command]
pub async fn mobile_bridge_stop(state: State<'_, AppState>) -> AppResult<MobileBridgeStatus> {
    state.mobile.stop().await;
    Ok(current_status(&state).await)
}

#[tauri::command]
pub async fn mobile_bridge_create_pairing(
    state: State<'_, AppState>,
    allow_key_sync: bool,
    host_url: Option<String>,
) -> AppResult<MobileBridgeStatus> {
    let running_port = {
        let g = state.mobile.running.lock().await;
        g.as_ref().map(|r| r.port)
    }
    .ok_or_else(|| bad("Start the Mobile Companion Bridge first before generating a QR code."))?;

    let chosen_host = host_url
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .unwrap_or_else(|| {
            detect_endpoints(running_port)
                .into_iter()
                .next()
                .map(|e| e.url)
                .unwrap_or_else(|| format!("http://127.0.0.1:{running_port}"))
        });

    let session = ActivePairing {
        token: random_hex(24),
        pin: random_pin(),
        host_url: chosen_host,
        allow_key_sync,
        created_at: Instant::now(),
        failed_attempts: 0,
    };
    *state.mobile.pairing.lock().await = Some(session);
    Ok(current_status(&state).await)
}

#[tauri::command]
pub async fn mobile_bridge_revoke_device(
    state: State<'_, AppState>,
    device_id: String,
) -> AppResult<MobileBridgeStatus> {
    let mut devices = load_devices(&state.data_dir);
    devices.retain(|d| d.device_id != device_id);
    save_devices(&state.data_dir, &devices)?;
    Ok(current_status(&state).await)
}

#[tauri::command]
pub async fn mobile_bridge_list_inbox(
    state: State<'_, AppState>,
) -> AppResult<Vec<MobileInboxItem>> {
    Ok(load_inbox(&state.data_dir))
}

#[tauri::command]
pub async fn mobile_bridge_clear_inbox(state: State<'_, AppState>) -> AppResult<()> {
    let p = state.data_dir.join(INBOX_FILE);
    if p.is_file() {
        let _ = fs::remove_file(p);
    }
    Ok(())
}

#[tauri::command]
pub fn mobile_bridge_publish_event(
    state: State<'_, AppState>,
    kind: String,
    title: String,
    detail: String,
    target_tab: Option<String>,
) -> AppResult<MobileEvent> {
    let tab = target_tab.unwrap_or_else(|| match kind.as_str() {
        "board_activity" => "replies".into(),
        "server_push" => "pc".into(),
        _ => "pc".into(),
    });
    record_mobile_event(&state.data_dir, &kind, &title, &detail, &tab)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_mobile_archive_names_and_detects_tailscale_ips() {
        assert_eq!(
            sanitize_archive_name("Northrend%20Kit%20v1.zip").unwrap(),
            "Northrend Kit v1.zip"
        );
        assert_eq!(
            sanitize_archive_name("..\\..\\evil/pack.7z").unwrap(),
            "pack.7z"
        );
        assert!(sanitize_archive_name("malware.exe").is_err());
        assert!(sanitize_archive_name("..").is_err());

        assert!(is_tailscale_ipv4(Ipv4Addr::new(100, 88, 12, 4)));
        assert!(!is_tailscale_ipv4(Ipv4Addr::new(100, 20, 12, 4)));
        assert!(is_private_lan_ipv4(Ipv4Addr::new(192, 168, 1, 50)));
        assert!(is_private_lan_ipv4(Ipv4Addr::new(10, 0, 0, 5)));
    }
}
