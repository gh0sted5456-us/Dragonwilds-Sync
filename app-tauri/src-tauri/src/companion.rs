use crate::{game_detect, models::GameInstallation, AppError, AppResult, AppState};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};

const RELOAD_KEY: &str = "companion_pending_session";
const ROOT_KEY: &str = "companion_root";
const ENABLED_PREF_KEY: &str = "companion_integration_enabled";
const KEY_PREF_KEY: &str = "companion_hotkey";

pub(crate) const BUNDLED_VERSION: &str = "3.0.0";
const SYNC_REPO: &str = "gh0sted5456-us/Dragonwilds-Sync";
const INTEGRATION_MANIFEST_URL: &str =
    "https://raw.githubusercontent.com/gh0sted5456-us/Dragonwilds-Sync/main/app-tauri/companion/integration-manifest.json";
const MAX_INTEGRATION_FILE_BYTES: u64 = 16 * 1024 * 1024;

const DLL: &[u8] = include_bytes!("../../companion/RSDWSync/dlls/main.dll");
const MENU: &[u8] = include_bytes!("../../companion/RSDWSync/modmenu.json");
const SETTINGS_MENU: &[u8] = include_bytes!("../../companion/RSDWSync/sm.json");
const NOTICE: &[u8] = include_bytes!("../../companion/RSDWSync/license-jonesing4space.txt");
const ID: &[u8] = include_bytes!("../../companion/RSDWSync/ID.txt");

const PAYLOAD_FILES: &[&str] = &[
    "dlls/main.dll",
    "ID.txt",
    "modmenu.json",
    "sm.json",
    "license-jonesing4space.txt",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub(crate) enabled: bool,
    pub(crate) preference_enabled: bool,
    pub(crate) needs_update: bool,
    pub(crate) legacy_lua: bool,
    pub(crate) version: Option<String>,
    pub(crate) cached_version: String,
    pub(crate) cached_source: String,
    pub(crate) cache_folder: String,
    pub(crate) github_repo: String,
    pub(crate) reload_pending: bool,
    pub(crate) connected: bool,
    key: String,
    pub(crate) folder: Option<String>,
    pub(crate) target_folder: Option<String>,
    pub(crate) staging_folder: Option<String>,
    pub(crate) staged: bool,
    pub(crate) folder_mismatch: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheMeta {
    version: String,
    source: String,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    updated_at: Option<String>,
}

#[derive(Debug, Clone)]
struct CachedPayload {
    meta: CacheMeta,
    dll: Vec<u8>,
    id: Vec<u8>,
    menu: Vec<u8>,
    settings_menu: Vec<u8>,
    notice: Vec<u8>,
}

impl CachedPayload {
    fn bundled() -> Self {
        Self {
            meta: CacheMeta {
                version: BUNDLED_VERSION.to_string(),
                source: "bundled".to_string(),
                notes: "Bundled zero-tick native C++ UE4SS DLL.".to_string(),
                updated_at: None,
            },
            dll: DLL.to_vec(),
            id: ID.to_vec(),
            menu: MENU.to_vec(),
            settings_menu: SETTINGS_MENU.to_vec(),
            notice: NOTICE.to_vec(),
        }
    }

    fn entries(&self) -> [(&'static str, &[u8]); 5] {
        [
            ("dlls/main.dll", &self.dll),
            ("ID.txt", &self.id),
            ("modmenu.json", &self.menu),
            ("sm.json", &self.settings_menu),
            ("license-jonesing4space.txt", &self.notice),
        ]
    }
}

#[derive(Debug, Clone)]
struct GithubManifestFile {
    url: String,
    sha256: String,
}

#[derive(Debug, Clone)]
struct GithubManifest {
    version: String,
    notes: String,
    files: BTreeMap<String, GithubManifestFile>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubUpdateCheck {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub notes: String,
    pub manifest_url: String,
    pub cached_source: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubUpdateResult {
    pub status: Status,
    pub updated_version: String,
    pub deployed_to_game: bool,
    pub notes: String,
}

pub(crate) fn is_core_companion(folder: &str) -> bool {
    folder.eq_ignore_ascii_case("RSDWSync")
}

pub(crate) fn cache_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("integrations").join("RSDWSync")
}

fn version_tuple(v: &str) -> Vec<u32> {
    v.trim()
        .trim_start_matches(['v', 'V'])
        .split(['.', '-'])
        .map(|part| part.parse::<u32>().unwrap_or(0))
        .collect()
}

fn version_gt(a: &str, b: &str) -> bool {
    let va = version_tuple(a);
    let vb = version_tuple(b);
    let max_len = va.len().max(vb.len());
    for i in 0..max_len {
        let lhs = *va.get(i).unwrap_or(&0);
        let rhs = *vb.get(i).unwrap_or(&0);
        if lhs != rhs {
            return lhs > rhs;
        }
    }
    false
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

fn is_valid_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_allowed_sync_github_url(url: &str) -> bool {
    url.starts_with("https://raw.githubusercontent.com/gh0sted5456-us/Dragonwilds-Sync/")
        || url.starts_with("https://github.com/gh0sted5456-us/Dragonwilds-Sync/")
}

fn parse_github_manifest(doc: &serde_json::Value) -> AppResult<GithubManifest> {
    let err = || AppError::Config("Sync Game Integration GitHub manifest is unavailable or invalid.".into());
    if doc["schemaVersion"].as_u64() != Some(1) {
        return Err(err());
    }
    let version = doc["version"]
        .as_str()
        .map(|s| s.trim().trim_start_matches(['v', 'V']))
        .filter(|v| {
            !v.is_empty()
                && v.chars().all(|c| c.is_ascii_digit() || c == '.')
                && v.split('.').count() >= 3
        })
        .ok_or_else(err)?
        .to_string();
    let notes = doc["notes"]
        .as_str()
        .unwrap_or("Zero-tick native C++ UE4SS DLL for Dragonwilds: Sync.")
        .trim()
        .to_string();
    let files_obj = doc["files"].as_object().ok_or_else(err)?;
    let mut files = BTreeMap::new();
    for rel in PAYLOAD_FILES {
        let entry = files_obj.get(*rel).ok_or_else(err)?;
        let url = entry["url"]
            .as_str()
            .filter(|u| is_allowed_sync_github_url(u))
            .ok_or_else(err)?
            .to_string();
        let sha256 = entry["sha256"]
            .as_str()
            .filter(|h| is_valid_sha256(h))
            .ok_or_else(err)?
            .to_ascii_lowercase();
        files.insert((*rel).to_string(), GithubManifestFile { url, sha256 });
    }
    Ok(GithubManifest {
        version,
        notes,
        files,
    })
}

fn write_atomic_file(root: &Path, rel: &str, bytes: &[u8]) -> AppResult<()> {
    let target = root.join(rel);
    if std::fs::read(&target).is_ok_and(|old| old == bytes) {
        return Ok(());
    }
    let parent = target.parent().unwrap_or(root);
    std::fs::create_dir_all(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    use std::io::Write;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(&target).map_err(|e| AppError::Io(e.error))?;
    Ok(())
}

fn write_payload_to_cache(cache_root: &Path, payload: &CachedPayload) -> AppResult<()> {
    if cache_root.exists() {
        for entry in walkdir::WalkDir::new(cache_root)
            .follow_links(false)
            .follow_root_links(false)
        {
            let entry = entry.map_err(|e| AppError::Config(e.to_string()))?;
            if entry.path_is_symlink() || linked(entry.path())? {
                return Err(AppError::Config(
                    "The AppData integration cache requires a regular folder.".into(),
                ));
            }
        }
    }
    std::fs::create_dir_all(cache_root.join("dlls"))?;
    for (rel, bytes) in payload.entries() {
        write_atomic_file(cache_root, rel, bytes)?;
    }
    let meta_bytes = serde_json::to_vec_pretty(&payload.meta)
        .map_err(|e| AppError::Config(e.to_string()))?;
    write_atomic_file(cache_root, "manifest.json", &meta_bytes)?;
    Ok(())
}

fn read_cache_if_complete(cache_root: &Path) -> Option<CachedPayload> {
    let meta_raw = std::fs::read_to_string(cache_root.join("manifest.json")).ok()?;
    let meta: CacheMeta = serde_json::from_str(&meta_raw).ok()?;
    if meta.version.trim().is_empty() {
        return None;
    }
    let dll = std::fs::read(cache_root.join("dlls/main.dll")).ok()?;
    let id = std::fs::read(cache_root.join("ID.txt")).ok()?;
    let menu = std::fs::read(cache_root.join("modmenu.json")).ok()?;
    let settings_menu = std::fs::read(cache_root.join("sm.json")).ok()?;
    let notice = std::fs::read(cache_root.join("license-jonesing4space.txt")).ok()?;
    if dll.is_empty() || id.is_empty() || menu.is_empty() || settings_menu.is_empty() || notice.is_empty() {
        return None;
    }
    Some(CachedPayload {
        meta,
        dll,
        id,
        menu,
        settings_menu,
        notice,
    })
}

/// Ensures `<data_dir>/integrations/RSDWSync` contains a valid payload.
/// - Seeds from the embedded bundle on first run.
/// - Preserves any newer GitHub-downloaded version already cached in AppData.
/// - Refreshes from the embedded bundle if the app ships a newer version or if a cached bundled file changed.
fn ensure_cache_seeded(data_dir: &Path) -> AppResult<CachedPayload> {
    let root = cache_dir(data_dir);
    let bundled = CachedPayload::bundled();
    if let Some(existing) = read_cache_if_complete(&root) {
        if version_gt(&existing.meta.version, &bundled.meta.version) {
            return Ok(existing);
        }
        if existing.meta.source == "github"
            && !version_gt(&bundled.meta.version, &existing.meta.version)
        {
            return Ok(existing);
        }
        // Same bundled version: verify bytes match current binary in case assets were rebuilt.
        if !version_gt(&bundled.meta.version, &existing.meta.version)
            && existing.dll == bundled.dll
            && existing.id == bundled.id
            && existing.menu == bundled.menu
            && existing.settings_menu == bundled.settings_menu
            && existing.notice == bundled.notice
        {
            return Ok(existing);
        }
    }
    write_payload_to_cache(&root, &bundled)?;
    Ok(bundled)
}

fn normalize_path_key(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('/', "\\");
    let trimmed = raw.trim_end_matches('\\');
    #[cfg(windows)]
    {
        trimmed.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

fn same_path(a: &Path, b: &Path) -> bool {
    normalize_path_key(a) == normalize_path_key(b)
}

fn is_valid_hotkey(key: &str) -> bool {
    matches!(
        key,
        "F3" | "F4" | "F5" | "F6" | "F7" | "F8" | "F9" | "F10" | "F11"
    )
}

const COMPANION_KNOWN_REL_PATHS: &[&str] = &[
    "enabled.txt",
    "hotkey.txt",
    "heartbeat",
    "launcher.request",
    "console.request",
    "console.reply",
    "id.txt",
    "manifest.json",
    "modmenu.json",
    "sm.json",
    "sm.status.json",
    "sm.ask.json",
    "sm.answer.json",
    "license-jonesing4space.txt",
    "dlls/main.dll",
    "scripts/main.lua",
    "presence/current.txt",
    ".sync-thumb.url",
    ".sync-thumb.webp",
    ".sync-thumb.png",
    ".sync-thumb.jpg",
    ".sync-manifest.json",
];

pub(crate) fn managed(root: &Path) -> bool {
    if !root
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("RSDWSync"))
    {
        return false;
    }
    if let Ok(id) = std::fs::read_to_string(root.join("ID.txt")) {
        let mut has_mod_id = false;
        let mut is_rsdw_sync = false;
        for line in id.lines() {
            let trimmed = line.trim().trim_start_matches('\u{feff}');
            if let Some((k, v)) = trimmed.split_once(':') {
                let key = k.trim().to_ascii_lowercase();
                let val = v.trim();
                if key == "modid" || key == "mod_id" || key == "id" {
                    has_mod_id = true;
                    if val.eq_ignore_ascii_case("RSDWSync") {
                        is_rsdw_sync = true;
                    }
                } else if key == "name" && val.to_ascii_lowercase().contains("dragonwilds: sync") {
                    is_rsdw_sync = true;
                }
            }
        }
        if is_rsdw_sync {
            return true;
        }
        if has_mod_id {
            return false;
        }
    }
    for meta_file in ["sm.json", "modmenu.json"] {
        if let Ok(raw) = std::fs::read_to_string(root.join(meta_file)) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if val
                    .get("id")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| s.eq_ignore_ascii_case("RSDWSync"))
                {
                    return true;
                }
            }
        }
    }
    if root.is_dir() {
        let mut all_known = true;
        for entry in walkdir::WalkDir::new(root)
            .follow_links(false)
            .follow_root_links(false)
        {
            let Ok(entry) = entry else {
                return false;
            };
            if entry.file_type().is_dir() {
                continue;
            }
            let Ok(rel) = entry.path().strip_prefix(root) else {
                return false;
            };
            let rel_norm = rel.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
            if !COMPANION_KNOWN_REL_PATHS.contains(&rel_norm.as_str()) {
                all_known = false;
                break;
            }
        }
        if all_known {
            return true;
        }
    }
    false
}

fn needs_update(root: &Path, payload: &CachedPayload) -> bool {
    root.join("Scripts/main.lua").exists()
        || payload.entries().iter().any(|(file, expected)| {
            !std::fs::read(root.join(file)).is_ok_and(|bytes| bytes == *expected)
        })
}

pub(crate) fn status(state: &AppState) -> AppResult<Status> {
    let settings = state.get_settings().ok();
    let target_root = settings
        .as_ref()
        .and_then(|s| game_detect::active_installation(s).ok())
        .filter(|inst| inst.is_valid && !inst.ue4ss_mods_dir.trim().is_empty())
        .map(|inst| PathBuf::from(&inst.ue4ss_mods_dir).join("RSDWSync"));
    status_with_paths(&state.db, &state.data_dir, target_root.as_deref())
}

fn status_with_paths(
    db: &crate::db::Database,
    data_dir: &Path,
    target_root: Option<&Path>,
) -> AppResult<Status> {
    let payload = ensure_cache_seeded(data_dir).unwrap_or_else(|_| CachedPayload::bundled());
    let cache_root = cache_dir(data_dir);
    let cache_folder_str = cache_root.to_string_lossy().to_string();

    let stored_folder = db.get_setting(ROOT_KEY)?.filter(|s| !s.is_empty());
    let stored_path = stored_folder.as_deref().map(Path::new);
    let stored_enabled =
        stored_path.is_some_and(|p| managed(p) && p.join("enabled.txt").is_file());
    let target_enabled =
        target_root.is_some_and(|p| managed(p) && p.join("enabled.txt").is_file());

    let (enabled, active_root_buf): (bool, Option<PathBuf>) = if target_enabled {
        (true, target_root.map(Path::to_path_buf))
    } else if stored_enabled {
        (true, stored_path.map(Path::to_path_buf))
    } else {
        (false, None)
    };
    let root = active_root_buf.as_deref();
    let folder = active_root_buf
        .as_ref()
        .map(|p| p.to_string_lossy().to_string());

    let pref_raw = db.get_setting(ENABLED_PREF_KEY)?;
    let preference_enabled = match pref_raw.as_deref() {
        Some("1") => true,
        Some("0") => false,
        _ => enabled,
    };

    let staged = cache_root.join("dlls/main.dll").is_file();
    let key = root
        .and_then(|p| std::fs::read_to_string(p.join("hotkey.txt")).ok())
        .or_else(|| db.get_setting(KEY_PREF_KEY).ok().flatten())
        .or_else(|| std::fs::read_to_string(cache_root.join("hotkey.txt")).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| is_valid_hotkey(s))
        .unwrap_or_else(|| "F8".into());

    let connected = enabled && root.is_some_and(|path| crate::local_console::session(path).is_some());
    let legacy_lua = root.is_some_and(|path| path.join("Scripts/main.lua").exists());
    let version = root.and_then(|path| {
        crate::mod_identity::read(path)
            .and_then(|id| id.version)
            .map(|v| v.trim().trim_start_matches(['v', 'V']).to_string())
            .filter(|v| !v.is_empty())
    });

    let mut reload_pending = false;
    if let Some(old) = db.get_setting(RELOAD_KEY)?.filter(|s| enabled && !s.is_empty()) {
        let session = root.and_then(crate::local_console::session);
        reload_pending = session
            .as_ref()
            .map_or_else(game_detect::is_game_running, |s| s == &old);
        if !reload_pending {
            db.set_setting(RELOAD_KEY, "")?;
        }
    }

    let folder_mismatch = match (enabled, root, target_root) {
        (true, Some(cur), Some(tgt)) => !same_path(cur, tgt),
        _ => false,
    };

    Ok(Status {
        reload_pending,
        enabled,
        preference_enabled,
        needs_update: enabled && root.is_some_and(|r| needs_update(r, &payload)),
        legacy_lua,
        version,
        cached_version: payload.meta.version,
        cached_source: payload.meta.source,
        cache_folder: cache_folder_str.clone(),
        github_repo: SYNC_REPO.to_string(),
        connected,
        key,
        folder,
        target_folder: target_root.map(|p| p.to_string_lossy().to_string()),
        staging_folder: Some(cache_folder_str),
        staged,
        folder_mismatch,
    })
}

#[tauri::command]
pub fn companion_status(state: State<'_, AppState>) -> AppResult<Status> {
    status(&state)
}

fn write_companion_files(
    root: &Path,
    payload: &CachedPayload,
    key: &str,
    enable: bool,
    live: bool,
) -> AppResult<()> {
    if !is_valid_hotkey(key) {
        return Err(AppError::Config("Choose an available function key.".into()));
    }
    if root.try_exists()? && !managed(root) {
        return Err(AppError::Config(format!(
            "A different mod already uses the RSDWSync folder ({}).",
            root.display()
        )));
    }
    if root.exists() {
        for entry in walkdir::WalkDir::new(root)
            .follow_links(false)
            .follow_root_links(false)
        {
            let entry = entry.map_err(|e| AppError::Config(e.to_string()))?;
            if entry.path_is_symlink() || linked(entry.path())? {
                return Err(AppError::Config(
                    "The companion requires a regular folder.".into(),
                ));
            }
        }
    }
    std::fs::create_dir_all(root.join("dlls"))?;
    if enable {
        std::fs::create_dir_all(root.join("Presence"))?;
    }
    for (rel, bytes) in payload.entries() {
        write_atomic_file(root, rel, bytes)?;
    }
    write_atomic_file(root, "hotkey.txt", key.as_bytes())?;
    // Retire legacy Lua script if upgrading from an older companion release.
    let legacy_script = root.join("Scripts/main.lua");
    if legacy_script.try_exists()? && !linked(&legacy_script)? {
        let _ = std::fs::remove_file(&legacy_script);
    }
    let legacy_scripts_dir = root.join("Scripts");
    if legacy_scripts_dir.try_exists()?
        && !linked(&legacy_scripts_dir)?
        && std::fs::read_dir(&legacy_scripts_dir)?.next().is_none()
    {
        let _ = std::fs::remove_dir(&legacy_scripts_dir);
    }
    if needs_update(root, payload) {
        return Err(AppError::Config(
            "The companion files could not be verified.".into(),
        ));
    }
    // An already loaded companion instance owns its heartbeat and pending messages.
    if enable && live {
        return Ok(());
    }
    for name in [
        "launcher.request",
        "console.request",
        "console.reply",
        "Presence/current.txt",
        "heartbeat",
    ] {
        let _ = std::fs::remove_file(root.join(name));
    }
    if enable {
        write_atomic_file(root, "enabled.txt", b"")
    } else {
        let _ = std::fs::remove_file(root.join("enabled.txt"));
        let presence = root.join("Presence");
        if presence.try_exists()?
            && !linked(&presence)?
            && std::fs::read_dir(&presence)?.next().is_none()
        {
            let _ = std::fs::remove_dir(&presence);
        }
        Ok(())
    }
}

fn install(root: &Path, payload: &CachedPayload, key: &str, live: bool) -> AppResult<()> {
    write_companion_files(root, payload, key, true, live)
}

fn remove_stale_best_effort(root: &Path) -> AppResult<()> {
    match remove(root) {
        Ok(()) => Ok(()),
        Err(AppError::Io(e))
            if matches!(
                e.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
            ) =>
        {
            Ok(())
        }
        Err(_) if !root.exists() => Ok(()),
        Err(other) => {
            let lower = root.to_string_lossy().to_ascii_lowercase();
            if lower.contains("\\windowsapps\\") {
                Ok(())
            } else {
                Err(other)
            }
        }
    }
}

pub(crate) fn linked(path: &Path) -> std::io::Result<bool> {
    let meta = std::fs::symlink_metadata(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        Ok(meta.file_attributes() & 0x400 != 0)
    }
    #[cfg(not(windows))]
    {
        Ok(meta.is_symlink())
    }
}

fn remove(root: &Path) -> AppResult<()> {
    if !root.try_exists()? {
        return Ok(());
    }
    let mods = root
        .parent()
        .filter(|path| path.ends_with("Mods"))
        .ok_or_else(|| AppError::Config("Unexpected companion location.".into()))?;
    let dlls = root.join("dlls");
    let scripts = root.join("Scripts");
    if !managed(root)
        || linked(root)?
        || linked(mods)?
        || (dlls.try_exists()? && linked(&dlls)?)
        || (scripts.try_exists()? && linked(&scripts)?)
    {
        return Err(AppError::Config(
            "The companion folder has changed. Check its location first.".into(),
        ));
    }
    let presence = root.join("Presence");
    if presence.try_exists()? && linked(&presence)? {
        return Err(AppError::Config("Unexpected presence folder.".into()));
    }
    let files = [
        "enabled.txt",
        "Presence/current.txt",
        "sm.json",
        "sm.status.json",
        "sm.ask.json",
        "sm.answer.json",
        "launcher.request",
        "heartbeat",
        "console.request",
        "console.reply",
        "hotkey.txt",
        "dlls/main.dll",
        "Scripts/main.lua",
        "modmenu.json",
        "license-jonesing4space.txt",
        "ID.txt",
        "manifest.json",
        ".sync-thumb.url",
        ".sync-thumb.webp",
        ".sync-thumb.png",
        ".sync-thumb.jpg",
        ".sync-manifest.json",
    ];
    for file in files {
        let path = root.join(file);
        if path.try_exists()? && linked(&path)? {
            return Err(AppError::Config(
                "The companion contains a linked file.".into(),
            ));
        }
    }
    for name in files {
        match std::fs::remove_file(root.join(name)) {
            Err(err) if err.kind() != std::io::ErrorKind::NotFound => return Err(err.into()),
            _ => {}
        }
    }
    for path in [dlls, scripts, presence, root.to_owned()] {
        if !path.try_exists()? {
            continue;
        }
        if std::fs::read_dir(&path)?.next().is_none() {
            std::fs::remove_dir(path)?;
        }
    }
    // Strip any stray RSDWSync entry from mods.txt so UE4SS never logs a missing mod.
    let mods_txt = mods.join("mods.txt");
    if mods_txt.is_file() && !linked(&mods_txt).unwrap_or(true) {
        if let Ok(raw) = std::fs::read_to_string(&mods_txt) {
            let mut changed = false;
            let mut out = String::with_capacity(raw.len());
            for line in raw.split_inclusive('\n') {
                let trimmed = line.trim_start_matches('\u{feff}').trim();
                let is_sync = trimmed
                    .split_once(':')
                    .is_some_and(|(k, _)| k.trim().eq_ignore_ascii_case("RSDWSync"));
                if is_sync {
                    changed = true;
                } else {
                    out.push_str(line);
                }
            }
            if changed {
                let _ = std::fs::write(&mods_txt, out);
            }
        }
    }
    Ok(())
}

/// Automatically deploys Sync Game Integration alongside UE4SS whenever the user
/// enabled it in Settings -> Integrations.
pub(crate) fn sync_after_ue4ss_install(
    g: &GameInstallation,
    db: &crate::db::Database,
    data_dir: &Path,
) {
    let pref = db
        .get_setting(ENABLED_PREF_KEY)
        .ok()
        .flatten()
        .unwrap_or_default();
    if pref != "1" {
        return;
    }
    if !g.is_valid
        || g.ue4ss_mods_dir.trim().is_empty()
        || !Path::new(&g.ue4ss_dir).join("UE4SS.dll").is_file()
    {
        return;
    }
    let Ok(payload) = ensure_cache_seeded(data_dir) else {
        return;
    };
    let key = db
        .get_setting(KEY_PREF_KEY)
        .ok()
        .flatten()
        .filter(|k| is_valid_hotkey(k))
        .unwrap_or_else(|| "F8".to_string());
    let root = Path::new(&g.ue4ss_mods_dir).join("RSDWSync");
    if install(&root, &payload, &key, false).is_ok() {
        let _ = db.set_setting(ROOT_KEY, &root.to_string_lossy());
    }
}

fn github_client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent("Dragonwilds-Sync")
        .https_only(true)
        .timeout(std::time::Duration::from_secs(45))
        .build()
        .map_err(|_| AppError::Config("Could not initialize GitHub HTTP client.".into()))
}

async fn fetch_github_manifest() -> AppResult<GithubManifest> {
    let doc = github_client()?
        .get(INTEGRATION_MANIFEST_URL)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| {
            AppError::Config(format!(
                "Could not reach GitHub for Sync Game Integration manifest ({e})."
            ))
        })?
        .json::<serde_json::Value>()
        .await
        .map_err(|_| AppError::Config("Invalid Sync Game Integration manifest JSON.".into()))?;
    parse_github_manifest(&doc)
}

#[tauri::command]
pub async fn check_companion_github_update(
    state: State<'_, AppState>,
) -> AppResult<GithubUpdateCheck> {
    let data_dir = state.data_dir.clone();
    let cached = tokio::task::spawn_blocking(move || ensure_cache_seeded(&data_dir))
        .await
        .map_err(|e| AppError::Other(e.to_string()))??;
    let manifest = fetch_github_manifest().await?;

    let mut content_differs = false;
    for (rel, bytes) in cached.entries() {
        if let Some(remote_file) = manifest.files.get(rel) {
            if sha256_hex(bytes) != remote_file.sha256 {
                content_differs = true;
                break;
            }
        }
    }
    let update_available = version_gt(&manifest.version, &cached.meta.version)
        || (manifest.version == cached.meta.version && content_differs);

    Ok(GithubUpdateCheck {
        current_version: cached.meta.version,
        latest_version: manifest.version,
        update_available,
        notes: manifest.notes,
        manifest_url: INTEGRATION_MANIFEST_URL.to_string(),
        cached_source: cached.meta.source,
    })
}

#[tauri::command]
pub async fn update_companion_from_github(
    state: State<'_, AppState>,
) -> AppResult<GithubUpdateResult> {
    let manifest = fetch_github_manifest().await?;
    let client = github_client()?;
    let mut downloaded: BTreeMap<String, Vec<u8>> = BTreeMap::new();

    for (rel, info) in &manifest.files {
        let resp = client
            .get(&info.url)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| AppError::Config(format!("Failed downloading {rel} from GitHub ({e}).")))?;
        if let Some(len) = resp.content_length() {
            if len > MAX_INTEGRATION_FILE_BYTES {
                return Err(AppError::Config(format!("{rel} exceeds maximum allowed size.")));
            }
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| AppError::Config(format!("Failed reading {rel} from GitHub ({e}).")))?
            .to_vec();
        if bytes.len() as u64 > MAX_INTEGRATION_FILE_BYTES || bytes.is_empty() {
            return Err(AppError::Config(format!("Downloaded {rel} has invalid size.")));
        }
        let actual = sha256_hex(&bytes);
        if actual != info.sha256 {
            return Err(AppError::Config(format!(
                "SHA-256 verification failed for {rel} (expected {}, got {actual}).",
                info.sha256
            )));
        }
        downloaded.insert(rel.clone(), bytes);
    }

    let payload = CachedPayload {
        meta: CacheMeta {
            version: manifest.version.clone(),
            source: "github".to_string(),
            notes: manifest.notes.clone(),
            updated_at: Some(chrono::Utc::now().to_rfc3339()),
        },
        dll: downloaded
            .remove("dlls/main.dll")
            .ok_or_else(|| AppError::Config("Missing dlls/main.dll in manifest.".into()))?,
        id: downloaded
            .remove("ID.txt")
            .ok_or_else(|| AppError::Config("Missing ID.txt in manifest.".into()))?,
        menu: downloaded
            .remove("modmenu.json")
            .ok_or_else(|| AppError::Config("Missing modmenu.json in manifest.".into()))?,
        settings_menu: downloaded
            .remove("sm.json")
            .ok_or_else(|| AppError::Config("Missing sm.json in manifest.".into()))?,
        notice: downloaded
            .remove("license-jonesing4space.txt")
            .ok_or_else(|| AppError::Config("Missing license in manifest.".into()))?,
    };

    let deployment = state.deployment.clone();
    let db = state.db.clone();
    let data_dir = state.data_dir.clone();
    let settings = state.get_settings()?;
    let inst = game_detect::active_installation(&settings).ok();
    let target_root = inst
        .as_ref()
        .filter(|i| i.is_valid && !i.ue4ss_mods_dir.trim().is_empty())
        .map(|i| PathBuf::from(&i.ue4ss_mods_dir).join("RSDWSync"));

    tokio::task::spawn_blocking(move || {
        let _guard = deployment
            .try_lock()
            .map_err(|_| AppError::Config("Wait for deployment to finish.".into()))?;
        write_payload_to_cache(&cache_dir(&data_dir), &payload)?;

        let old = status_with_paths(&db, &data_dir, target_root.as_deref())?;
        let mut deployed_to_game = false;
        let should_deploy = old.enabled || old.preference_enabled;
        if should_deploy {
            if let Some(ref game) = inst {
                if game.is_valid && Path::new(&game.ue4ss_dir).join("UE4SS.dll").is_file() {
                    let root = Path::new(&game.ue4ss_mods_dir).join("RSDWSync");
                    let live = game_detect::is_game_running();
                    if live {
                        let previous =
                            crate::local_console::session(&root).unwrap_or_else(|| "legacy".into());
                        let _ = db.set_setting(RELOAD_KEY, &previous);
                    }
                    install(&root, &payload, &old.key, live)?;
                    db.set_setting(ROOT_KEY, &root.to_string_lossy())?;
                    deployed_to_game = true;
                }
            }
        }
        let next = status_with_paths(&db, &data_dir, target_root.as_deref())?;
        Ok(GithubUpdateResult {
            status: next,
            updated_version: payload.meta.version,
            deployed_to_game,
            notes: payload.meta.notes,
        })
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub fn take_integration_opt_in() -> AppResult<bool> {
    let marker = std::env::current_exe()?.with_file_name("rsdw-enable-integration.once");
    if std::fs::read(&marker).is_ok_and(|value| value == b"enable") {
        match std::fs::remove_file(&marker) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {}
            Err(e) => return Err(e.into()),
        }
        return Ok(true);
    }
    Ok(false)
}

#[cfg(not(windows))]
pub fn capture_notice(app: &AppHandle) {
    if !status(&app.state::<AppState>()).is_ok_and(|s| s.connected) {
        return;
    }
    let Ok(hud) = tauri::WebviewWindowBuilder::new(
        app,
        "capture-hud",
        tauri::WebviewUrl::App("capture-hud.html".into()),
    )
    .title("Dragonwilds: Sync · Capture")
    .inner_size(275.0, 58.0)
    .position(28.0, 28.0)
    .always_on_top(true)
    .focused(false)
    .focusable(false)
    .decorations(false)
    .skip_taskbar(true)
    .resizable(false)
    .build() else {
        return;
    };
    let _ = hud.set_ignore_cursor_events(true);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        let _ = hud.destroy();
    });
}

#[tauri::command]
pub async fn set_companion(
    state: State<'_, AppState>,
    enabled: bool,
    key: String,
) -> AppResult<Status> {
    let deployment = state.deployment.clone();
    let db = state.db.clone();
    let data_dir = state.data_dir.clone();
    let settings = state.get_settings()?;
    let legacy_staging_root = if settings.staging_dir.trim().is_empty() {
        None
    } else {
        Some(PathBuf::from(settings.staging_dir.trim()).join("RSDWSync"))
    };
    let inst = game_detect::active_installation(&settings).ok();
    let target_root = inst
        .as_ref()
        .filter(|i| i.is_valid && !i.ue4ss_mods_dir.trim().is_empty())
        .map(|i| PathBuf::from(&i.ue4ss_mods_dir).join("RSDWSync"));

    tokio::task::spawn_blocking(move || {
        let _guard = deployment
            .try_lock()
            .map_err(|_| AppError::Config("Wait for deployment to finish.".into()))?;
        let payload = ensure_cache_seeded(&data_dir)?;
        let old = status_with_paths(&db, &data_dir, target_root.as_deref())?;
        let live = game_detect::is_game_running();
        let migrating_folder = enabled
            && old.enabled
            && old
                .folder
                .as_deref()
                .zip(target_root.as_deref())
                .is_some_and(|(cur, tgt)| !same_path(Path::new(cur), tgt));
        if live && !(enabled && old.enabled && old.needs_update && !migrating_folder) {
            return Err(AppError::GameRunning);
        }

        let effective_key = if is_valid_hotkey(key.trim()) {
            key.trim().to_string()
        } else {
            old.key.clone()
        };
        db.set_setting(KEY_PREF_KEY, &effective_key)?;
        let _ = write_atomic_file(&cache_dir(&data_dir), "hotkey.txt", effective_key.as_bytes());

        if enabled {
            db.set_setting(ENABLED_PREF_KEY, "1")?;

            let ue4ss_ready = inst
                .as_ref()
                .is_some_and(|i| i.is_valid && Path::new(&i.ue4ss_dir).join("UE4SS.dll").is_file());
            if !ue4ss_ready {
                // Keep enabled preference saved and files cleanly cached in AppData so it
                // auto-installs alongside Core Mods the moment UE4SS is installed.
                return status_with_paths(&db, &data_dir, target_root.as_deref());
            }

            let inst = inst.unwrap();
            let mods = Path::new(&inst.ue4ss_mods_dir);
            if linked(Path::new(&inst.ue4ss_dir))? || (mods.exists() && linked(mods)?) {
                return Err(AppError::Config(
                    "Choose an installation with a local UE4SS Mods folder.".into(),
                ));
            }
            let root = mods.join("RSDWSync");

            if let Some(prev_str) = old.folder.as_deref() {
                let prev = Path::new(prev_str);
                if !same_path(prev, &root) {
                    remove_stale_best_effort(prev)?;
                }
            }

            if live {
                let previous =
                    crate::local_console::session(&root).unwrap_or_else(|| "legacy".into());
                db.set_setting(RELOAD_KEY, &previous)?;
            }
            install(&root, &payload, &effective_key, live)?;
            if let Err(err) = db.set_setting(ROOT_KEY, &root.to_string_lossy()) {
                if !old.enabled {
                    let _ = std::fs::remove_file(root.join("enabled.txt"));
                }
                return Err(err);
            }
        } else {
            db.set_setting(ENABLED_PREF_KEY, "0")?;
            // Completely remove RSDWSync from the game's Mods folder.
            // The canonical package stays cleanly cached in AppData (`integrations/RSDWSync`).
            if let Some(prev_str) = old.folder.as_deref() {
                remove_stale_best_effort(Path::new(prev_str))?;
            }
            if let Some(ref tgt) = target_root {
                let already_removed = old
                    .folder
                    .as_deref()
                    .is_some_and(|p| same_path(Path::new(p), tgt));
                if !already_removed && tgt.exists() && managed(tgt) {
                    remove_stale_best_effort(tgt)?;
                }
            }
            // Clean up any legacy duplicate inside user staging_dir now that AppData owns the cache.
            if let Some(ref stg) = legacy_staging_root {
                if stg.exists() && managed(stg) && !linked(stg).unwrap_or(true) {
                    let _ = std::fs::remove_dir_all(stg);
                }
            }
            db.set_setting(RELOAD_KEY, "")?;
            db.set_setting(ROOT_KEY, "")?;
        }
        status_with_paths(&db, &data_dir, target_root.as_deref())
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

fn read_request(root: &Path) -> Option<String> {
    let path = root.join("launcher.request");
    if !path.is_file()
        || linked(&path).unwrap_or(true)
        || !root.join("enabled.txt").is_file()
        || path.metadata().ok()?.len() > 16
    {
        return None;
    }
    if path
        .metadata()
        .ok()?
        .modified()
        .ok()?
        .elapsed()
        .ok()?
        .as_secs()
        > 45
    {
        let _ = std::fs::remove_file(path);
        return None;
    }
    let action = std::fs::read_to_string(&path).ok()?;
    if !matches!(
        action.as_str(),
        "menu" | "profiles" | "nexus" | "captures" | "hud"
    ) {
        return None;
    }
    std::fs::remove_file(path).ok()?;
    Some(action)
}

#[tauri::command]
pub fn companion_ready(app: AppHandle) {
    static START: std::sync::Once = std::sync::Once::new();
    START.call_once(|| listen(app));
}

fn listen(app: AppHandle) {
    let hidden_test = std::env::var_os("RSDW_SYNC_TEST_HIDDEN").is_some()
        && std::env::var_os("RSDW_SYNC_DATA_DIR").is_some();
    tauri::async_runtime::spawn(async move {
        let mut active = None;
        let mut ticks = 0;
        loop {
            if ticks == 0 {
                active = status(&app.state::<AppState>())
                    .ok()
                    .filter(|s| s.enabled)
                    .and_then(|s| s.folder)
                    .map(PathBuf::from);
            }
            ticks = (ticks + 1) % 10;
            if let Some(action) = active.as_deref().and_then(read_request) {
                if action == "hud" {
                    #[cfg(windows)]
                    crate::captures::session::toggle();
                } else if let Some(window) = app.get_window("main") {
                    if !hidden_test {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                    let _ = window.emit("companion-request", action);
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
    });
}

#[test]
fn companion_is_optional_and_accepts_only_menu_actions() {
    let temp = tempfile::tempdir().unwrap();
    let payload = CachedPayload::bundled();
    let root = temp.path().join("Mods/RSDWSync");
    assert!(install(&root, &payload, "unknown", false).is_err());
    install(&root, &payload, "F8", false).unwrap();
    assert_eq!(
        std::fs::read(root.join("license-jonesing4space.txt")).unwrap(),
        include_bytes!("../../license-jonesing4space.txt")
    );
    assert!(!needs_update(&root, &payload));
    assert!(root.join("dlls/main.dll").is_file());
    assert!(!root.join("Scripts/main.lua").exists());

    // Simulate upgrading from legacy 1.4.2 Lua companion (with thumbnail sidecars) to 3.0.0 C++ DLL
    let old = String::from_utf8_lossy(ID)
        .replace("Version: 3.0.0", "Version: 1.4.2")
        .replace("Author: J4S", "Author: Jonesing4Space");
    std::fs::write(root.join("ID.txt"), old).unwrap();
    std::fs::create_dir_all(root.join("Scripts")).unwrap();
    std::fs::write(root.join("Scripts/main.lua"), "-- legacy lua").unwrap();
    std::fs::write(root.join(".sync-thumb.webp"), b"webp").unwrap();
    std::fs::write(root.join(".sync-thumb.url"), "https://example.invalid/thumb").unwrap();
    std::fs::remove_file(root.join("sm.json")).unwrap();
    assert!(managed(&root) && needs_update(&root, &payload));
    let pid = std::process::id();
    std::fs::write(root.join("heartbeat"), format!("ready:12345678:{pid}")).unwrap();
    install(&root, &payload, "F6", true).unwrap();
    assert_eq!(
        crate::local_console::session(&root).as_deref(),
        Some("12345678")
    );
    assert!(!needs_update(&root, &payload));
    assert!(root.join("dlls/main.dll").is_file());
    assert!(!root.join("Scripts/main.lua").exists());
    let menu: serde_json::Value = serde_json::from_slice(SETTINGS_MENU).unwrap();
    assert_eq!(menu["id"], "RSDWSync");
    let keys: Vec<&str> = menu["settings"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s["key"].as_str())
        .collect();
    assert_eq!(
        keys,
        vec!["reportCrashContext", "reportPlayerStats", "reportAchievements"]
    );
    let request = root.join("launcher.request");
    std::fs::write(&request, "nexus").unwrap();
    assert_eq!(read_request(&root).as_deref(), Some("nexus"));
    assert!(read_request(&root).is_none());
    std::fs::write(&request, "hud").unwrap();
    assert_eq!(read_request(&root).as_deref(), Some("hud"));
    std::fs::write(&request, "menu").unwrap();
    std::fs::File::options()
        .write(true)
        .open(&request)
        .unwrap()
        .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(70))
        .unwrap();
    assert!(read_request(&root).is_none() && !request.exists());
    std::fs::write(&request, "delete").unwrap();
    assert!(read_request(&root).is_none());
    std::fs::remove_file(root.join("enabled.txt")).unwrap();
    std::fs::write(&request, "menu").unwrap();
    assert!(read_request(&root).is_none());
    remove(&root).unwrap();
    assert!(!root.exists());

    // Older ID.txt must still be recognized & upgraded.
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(
        root.join("ID.txt"),
        "ModId: RSDWSync\nName: Dragonwilds: Sync Companion\nAuthor: Jonesing4Space\nVersion: 1.5.0\n",
    )
    .unwrap();
    assert!(managed(&root));
    install(&root, &payload, "F8", false).unwrap();
    assert!(!needs_update(&root, &payload));
    remove(&root).unwrap();

    // A genuinely unrelated mod in RSDWSync must still be refused.
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(
        root.join("ID.txt"),
        "ModId: TotallyDifferentMod\nVersion: 1.0.0\n",
    )
    .unwrap();
    std::fs::write(root.join("other.txt"), "foreign").unwrap();
    assert!(!managed(&root));
    assert!(install(&root, &payload, "F8", false).is_err());
}

#[test]
fn companion_appdata_cache_and_github_manifest_verification() {
    let temp = tempfile::tempdir().unwrap();
    let seeded = ensure_cache_seeded(temp.path()).unwrap();
    assert_eq!(seeded.meta.version, BUNDLED_VERSION);
    assert_eq!(seeded.meta.source, "bundled");
    assert!(cache_dir(temp.path()).join("dlls/main.dll").is_file());
    assert!(cache_dir(temp.path()).join("manifest.json").is_file());

    // Newer GitHub-cached version must NOT be overwritten by older bundled version.
    let mut newer = seeded.clone();
    newer.meta.version = "3.1.0".to_string();
    newer.meta.source = "github".to_string();
    write_payload_to_cache(&cache_dir(temp.path()), &newer).unwrap();
    let loaded = ensure_cache_seeded(temp.path()).unwrap();
    assert_eq!(loaded.meta.version, "3.1.0");
    assert_eq!(loaded.meta.source, "github");

    // Verify bundled integration-manifest.json parses cleanly and matches actual bundled bytes.
    let raw_manifest = include_str!("../../companion/integration-manifest.json");
    let doc: serde_json::Value = serde_json::from_str(raw_manifest).unwrap();
    let parsed = parse_github_manifest(&doc).unwrap();
    assert_eq!(parsed.version, BUNDLED_VERSION);
    for (rel, bytes) in CachedPayload::bundled().entries() {
        assert_eq!(parsed.files[rel].sha256, sha256_hex(bytes), "hash mismatch for {rel}");
    }

    // Reject untrusted external URLs.
    let mut evil = doc.clone();
    evil["files"]["dlls/main.dll"]["url"] =
        serde_json::Value::String("https://evil.example/main.dll".into());
    assert!(parse_github_manifest(&evil).is_err());

    assert!(version_gt("3.0.1", "3.0.0"));
    assert!(version_gt("3.1.0", "3.0.9"));
    assert!(!version_gt("3.0.0", "3.0.0"));
    assert!(!version_gt("2.9.9", "3.0.0"));
}
