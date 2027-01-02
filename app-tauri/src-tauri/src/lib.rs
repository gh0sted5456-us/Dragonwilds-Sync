pub mod archive;
mod companion;
mod captures;
pub mod backups;
mod save_actions;
pub mod crash_parser;
mod crash_activity;
mod crash_assistant;
mod crash_bundle;
pub mod curseforge;
mod browser_privacy;
mod curseforge_browser;
pub mod db;
pub mod deployer;
mod runtime;
mod loader_config;
mod live_logs;
mod launcher_update;
mod github_mods;
mod local_console;
mod loader_setup;
mod discord_presence;
mod game_presence;
mod sync_profile;
mod server_security;
mod server_roles;
mod server_storage;
pub mod error;
pub mod fomod;
pub mod game_config;
pub mod game_detect;
pub mod home_feed;
pub mod importer;
pub mod install_manifest;
pub mod mod_archives;
pub mod models;
pub mod mod_identity;
mod mod_thumbnails;
mod mod_updates;
mod mod_lifecycle;
pub mod nexus;
mod clean_save;
mod rsdw_archive;
mod record_icons;
mod save_manifest;
pub mod sync_manifest;
pub mod server_host;
mod settings_menu;
mod power;
mod follow;
pub mod shortcut;
pub mod sync_service;
pub mod world_manager;
mod world_cleanup;
mod mod_author;
mod author_publish;
mod author_automation;
mod author_youtube;
mod mobile_companion;
mod rssaves;
mod sync_mcp;
mod ai_images;
mod mod_audit;
mod mod_packager;
mod profile_scan;
mod profile_links;
mod quick_server;
mod host_world;
mod installed;
mod host_rules;
mod server_install;
mod server_mods;
mod migration;
mod collection;
mod fingerprint;
mod builder;
mod builder_updates;
mod studio;
mod staging;
mod network;

use archive::{ArchiveInspection, InstallModRequest};
use backups::VanillaEstimate;
use crash_parser::{CrashItemSummary, CrashReport};
use db::Database;
use deployer::{DeploySummary, PakConflict};
use error::{AppError, AppResult};
use home_feed::HomeDashboardData;
use importer::{GameImportPreview, GameImportResult, ImportGameRequest};
use models::{
    AppSettings, DeploymentManifest, EndorseStatus, GameInstallation, GamePlatform, ModLane,
    ModLogSourceRecord, ModRecord, NexusDownloadRecord, ProfileModEntry, ProfileRecord,
    SaveBackupRecord, ServerWorldRecord, VanillaBackupRecord,
};
use nexus::{
    NexusCategory, NexusContentPreview, NexusModCard, NexusModDetail, NexusModFile, NxmLink,
};
use server_host::{ServerManager, ServerRuntimeStatus};
use sync_service::{PublicWorldListing, SyncHostStatus, SyncResult, SyncService};
use world_manager::{
    DedicatedServerIniConfig, DiscoveredSaveFile, SaveConversionResult, SavePlayTypeInfo,
};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSwitchProgressEvent {
    pub profile_id: String,
    pub stage: String,
    pub percent: u8,
    pub detail: String,
}

pub struct AppState {
    pub db: Arc<Database>,
    pub data_dir: PathBuf,
    pub servers: Arc<ServerManager>,
    pub sync_service: Arc<SyncService>,
    pub mcp: Arc<sync_mcp::McpServerManager>,
    pub mobile: Arc<mobile_companion::MobileCompanionManager>,
    deployment: Arc<Mutex<()>>,
    pub pending_launch_profile: Mutex<Option<String>>,
    discord_presence: Mutex<Option<discord_presence::Presence>>,
}

impl AppState {
    fn staging_root(&self) -> AppResult<String> {
        Ok(self.db.get_setting("staging_dir")?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| self.data_dir.join("staging").to_string_lossy().to_string()))
    }
    fn active_platform(&self) -> AppResult<GamePlatform> {
        Ok(self.db.get_setting("active_platform")?
            .map(|s| GamePlatform::from_str_lossy(&s))
            .unwrap_or(GamePlatform::Steam))
    }

    pub fn get_settings(&self) -> AppResult<AppSettings> {
        let active_platform = self.active_platform()?;
        let steam_root_override = self
            .db
            .get_setting("steam_root_override")?
            .filter(|s| !s.trim().is_empty());
        let epic_root_override = self
            .db
            .get_setting("epic_root_override")?
            .filter(|s| !s.trim().is_empty());
        let gamepass_root_override = self
            .db
            .get_setting("gamepass_root_override")?
            .filter(|s| !s.trim().is_empty());
        let staging_dir = self.staging_root()?;
        let backups_dir = self
            .db
            .get_setting("backups_dir")?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| self.data_dir.join("backups").to_string_lossy().to_string());
        let auto_backup_saves_on_switch = self
            .db
            .get_setting("auto_backup_saves_on_switch")?
            .map(|v| v != "false")
            .unwrap_or(true);
        let nexus_api_key_configured = nexus::get_api_key().is_some();
        let curseforge_api_key_configured = curseforge::get_curseforge_api_key().is_some();
        let nxm_registered = is_nxm_protocol_registered();
        let curseforge_handler_registered = is_curseforge_protocol_registered();
        let sync_port = self
            .db
            .get_setting("sync_port")?
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(4318);
        let lan_discovery_enabled = self
            .db
            .get_setting("lan_discovery_enabled")?
            .map(|v| v == "true")
            .unwrap_or(true);

        Ok(AppSettings {
            setup_pending: self.db.get_setting("setup_starters")?.is_some(),
            active_platform,
            steam_root_override,
            epic_root_override,
            gamepass_root_override,
            staging_dir,
            backups_dir,
            auto_backup_saves_on_switch,
            nexus_api_key_configured,
            curseforge_api_key_configured,
            nxm_registered,
            curseforge_handler_registered,
            sync_port,
            lan_discovery_enabled,
        })
    }

    pub fn active_installation(&self) -> AppResult<GameInstallation> {
        game_detect::active_installation(&self.get_settings()?)
    }
}

fn is_protocol_registered(scheme: &str, desktop_file: &str) -> bool {
    #[cfg(windows)]
    {
        let _ = desktop_file;
        use winreg::enums::*;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let Ok(key) = hkcu.open_subkey(format!("Software\\Classes\\{scheme}\\shell\\open\\command")) else {
            return false;
        };
        let Ok(cmd): Result<String, _> = key.get_value("") else {
            return false;
        };
        if let Ok(exe) = std::env::current_exe() {
            let exe_lower = exe.to_string_lossy().to_ascii_lowercase();
            cmd.to_ascii_lowercase().contains(&exe_lower)
        } else {
            !cmd.trim().is_empty()
        }
    }
    #[cfg(target_os = "linux")]
    {
        let _ = scheme;
        dirs::data_local_dir()
            .map(|d| d.join("applications").join(desktop_file).is_file())
            .unwrap_or(false)
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = (scheme, desktop_file);
        false
    }
}

fn register_protocol_hkcu(scheme: &str, label: &str, desktop_file: &str) -> AppResult<()> {
    #[cfg(windows)]
    {
        let _ = desktop_file;
        use winreg::enums::*;
        use winreg::RegKey;
        let exe = std::env::current_exe()?;
        let exe_str = exe.to_string_lossy();
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (proto_key, _) = hkcu.create_subkey(format!("Software\\Classes\\{scheme}"))?;
        proto_key.set_value("", &label)?;
        proto_key.set_value("URL Protocol", &"")?;
        let (cmd_key, _) = hkcu.create_subkey(format!("Software\\Classes\\{scheme}\\shell\\open\\command"))?;
        cmd_key.set_value("", &format!("\"{exe_str}\" \"%1\""))?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        let apps_dir = dirs::data_local_dir()
            .ok_or_else(|| AppError::Config("Could not locate ~/.local/share".into()))?
            .join("applications");
        std::fs::create_dir_all(&apps_dir)?;
        let target_exec = std::env::var("APPIMAGE")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                std::env::current_exe()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_else(|_| "Dragonwilds Sync".into())
            });
        let path = apps_dir.join(desktop_file);
        let content = format!(
            "[Desktop Entry]\nType=Application\nName=Dragonwilds: Sync ({scheme} handler)\nExec=\"{target_exec}\" %u\nTerminal=false\nNoDisplay=true\nMimeType=x-scheme-handler/{scheme};\n"
        );
        std::fs::write(&path, content)?;
        let _ = std::process::Command::new("xdg-mime")
            .args(["default", desktop_file, &format!("x-scheme-handler/{scheme}")])
            .status();
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = (label, desktop_file);
        Err(AppError::Config(format!(
            "{scheme}:// handler registration is supported on Windows and Linux / Steam Deck."
        )))
    }
}

pub fn is_nxm_protocol_registered() -> bool {
    is_protocol_registered("nxm", "rsdw-sync-nxm.desktop")
}

pub fn register_nxm_protocol_hkcu() -> AppResult<()> {
    register_protocol_hkcu("nxm", "URL:Nexus Mod Manager Protocol", "rsdw-sync-nxm.desktop")
}

pub fn is_curseforge_protocol_registered() -> bool {
    is_protocol_registered("curseforge", "rsdw-sync-curseforge.desktop")
}

pub fn register_curseforge_protocol_hkcu() -> AppResult<()> {
    register_protocol_hkcu("curseforge", "URL:CurseForge Protocol", "rsdw-sync-curseforge.desktop")
}

// ---- Settings & Game Detection ----

// Read the same local setting as NSIS. No network lookup or persistence.
#[tauri::command]
fn privacy_region() -> Option<String> {
    #[cfg(windows)]
    {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let region: String = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(r"Control Panel\International\Geo").ok()?
            .get_value("Name").ok()?;
        return (region.len() == 2 && region.bytes().all(|b| b.is_ascii_alphabetic()))
            .then(|| region.to_ascii_uppercase());
    }
    #[cfg(not(windows))]
    None
}

#[tauri::command]
async fn get_settings(state: State<'_, AppState>) -> AppResult<AppSettings> {
    state.get_settings()
}

#[tauri::command]
fn read_mod_legal_docs(folder_path: String) -> AppResult<Vec<mod_identity::ModLegalDoc>> {
    let path = PathBuf::from(folder_path.trim());
    if !path.is_dir() {
        return Ok(Vec::new());
    }
    Ok(mod_identity::read_legal_docs(&path))
}

#[tauri::command]
fn set_window_theme_effect(window: tauri::WebviewWindow, theme: String) -> AppResult<()> {
    #[cfg(target_os = "windows")]
    {
        use tauri::window::{Color, Effect, EffectsBuilder};
        if theme == "glass" {
            let effects = EffectsBuilder::new()
                .effect(Effect::Acrylic)
                .color(Color(10, 14, 24, 90))
                .build();
            let _ = window.set_effects(Some(effects));
        } else {
            let _ = window.set_effects(None);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, theme);
    }
    Ok(())
}

#[tauri::command]
async fn get_home_dashboard(force_refresh: Option<bool>) -> AppResult<HomeDashboardData> {
    home_feed::get_home_dashboard(force_refresh.unwrap_or(false)).await
}

#[tauri::command]
async fn get_community_notes(
    state: State<'_, AppState>,
) -> AppResult<Vec<home_feed::CommunityNoteItem>> {
    Ok(home_feed::fetch_community_notes(&state).await)
}

#[tauri::command]
fn list_community_note_feeds(
    state: State<'_, AppState>,
) -> AppResult<Vec<home_feed::CommunityNoteFeed>> {
    home_feed::load_community_note_feeds(&state)
}

#[tauri::command]
fn save_community_note_feeds(
    state: State<'_, AppState>,
    feeds: Vec<home_feed::CommunityNoteFeed>,
) -> AppResult<Vec<home_feed::CommunityNoteFeed>> {
    home_feed::store_community_note_feeds(&state, feeds)
}

#[tauri::command]
fn save_settings(state: State<'_, AppState>, mut settings: AppSettings) -> AppResult<AppSettings> {
    let current = state.get_settings()?;
    if settings.staging_dir != current.staging_dir || settings.backups_dir != current.backups_dir {
        let installs = game_detect::detect_installations(settings.steam_root_override.as_deref(),
            settings.epic_root_override.as_deref(), settings.gamepass_root_override.as_deref());
        let games: Vec<_> = installs.iter().map(|inst| inst.root_path.as_str()).collect();
        settings.staging_dir = staging::prepare(&state.db, &state.data_dir, &current.staging_dir,
            &settings.staging_dir, &settings.backups_dir, &games)?;
        std::fs::create_dir_all(&settings.backups_dir)?;
    }
    state
        .db
        .set_setting("active_platform", settings.active_platform.as_str())?;
    state.db.set_setting(
        "steam_root_override",
        settings.steam_root_override.as_deref().unwrap_or(""),
    )?;
    state.db.set_setting(
        "epic_root_override",
        settings.epic_root_override.as_deref().unwrap_or(""),
    )?;
    state.db.set_setting(
        "gamepass_root_override",
        settings.gamepass_root_override.as_deref().unwrap_or(""),
    )?;
    state.db.set_setting("staging_dir", &settings.staging_dir)?;
    state.db.set_setting("backups_dir", &settings.backups_dir)?;
    state.db.set_setting(
        "auto_backup_saves_on_switch",
        if settings.auto_backup_saves_on_switch {
            "true"
        } else {
            "false"
        },
    )?;
    state
        .db
        .set_setting("sync_port", &settings.sync_port.to_string())?;
    state.db.set_setting(
        "lan_discovery_enabled",
        if settings.lan_discovery_enabled {
            "true"
        } else {
            "false"
        },
    )?;
    state.get_settings()
}

#[tauri::command]
async fn check_game_folder(platform: GamePlatform, folder: String) -> AppResult<GameInstallation> {
    tokio::task::spawn_blocking(move || game_detect::check_game_folder(platform, Path::new(&folder)))
        .await.map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
async fn finish_setup(
    state: State<'_, AppState>, platform: Option<GamePlatform>, folder: Option<String>, staging_dir: Option<String>,
) -> AppResult<AppSettings> {
    // Recheck at commit time in case the game was moved during account setup.
    let root = match (platform, folder) {
        (Some(store), Some(path)) => Some(check_game_folder(store, path).await?.root_path),
        (None, Some(_)) => return Err(AppError::Config("Choose a storefront before saving a folder.".into())),
        (_, None) => None,
    };
    let settings = state.get_settings()?;
    let staging = staging_dir.filter(|p| platform.is_some() && *p != settings.staging_dir)
        .map(|p| staging::prepare(&state.db, &state.data_dir, &settings.staging_dir,
            &p, &settings.backups_dir, &[root.as_deref().unwrap_or_default()])).transpose()?;
    state.db.finish_setup(platform, root.as_deref(), staging.as_deref())?;
    state.get_settings()
}

#[tauri::command]
async fn detect_game_installations(state: State<'_, AppState>) -> AppResult<Vec<GameInstallation>> {
    let steam = state.db.get_setting("steam_root_override")?;
    let epic = state.db.get_setting("epic_root_override")?;
    let gamepass = state.db.get_setting("gamepass_root_override")?;
    tokio::task::spawn_blocking(move || {
        game_detect::detect_installations(
            steam.as_deref().filter(|p| !p.trim().is_empty()),
            epic.as_deref().filter(|p| !p.trim().is_empty()),
            gamepass.as_deref().filter(|p| !p.trim().is_empty()),
        )
    })
    .await
    .map_err(|e| AppError::Other(format!("Background scan failed: {e}")))
}

#[tauri::command]
fn register_nxm_handler() -> AppResult<bool> {
    register_nxm_protocol_hkcu()?;
    Ok(true)
}

#[tauri::command]
fn register_curseforge_handler() -> AppResult<bool> {
    register_curseforge_protocol_hkcu()?;
    Ok(true)
}

#[tauri::command]
async fn fetch_nexus_collection(
    slug_or_url: String,
    revision: Option<i64>,
) -> AppResult<serde_json::Value> {
    nexus::fetch_nexus_collection(&slug_or_url, revision).await
}

#[tauri::command]
async fn check_provider_access(provider: String) -> AppResult<String> {
    match provider.as_str() {
        "nexus" => {
            let key = nexus::get_api_key().ok_or_else(|| AppError::Nexus("No saved Nexus key.".into()))?;
            nexus::verify_personal_key(&key).await
        }
        "curseforge" => {
            let key = curseforge::get_curseforge_api_key().ok_or_else(|| AppError::CurseForge("No saved CurseForge key.".into()))?;
            curseforge::verify_curseforge_connection(&key).await
        }
        _ => Err(AppError::Config("Unknown provider.".into())),
    }
}

#[tauri::command]
async fn save_nexus_api_key(state: State<'_, AppState>, api_key: String) -> AppResult<bool> {
    let key = api_key.trim();
    let mut verified_acct: Option<nexus::VerifiedNexusAccount> = None;
    if !key.is_empty() {
        nexus::verify_personal_key(key).await?;
        verified_acct = nexus::fetch_verified_account(key).await.ok();
    }
    nexus::save_api_key(key)?;
    if let Some(acct) = verified_acct {
        if let Some(name) = acct.username {
            let _ = state.db.set_setting("verified_nexus_username", &name);
        }
        if let Some(uid) = acct.user_id {
            let _ = state.db.set_setting("verified_nexus_user_id", &uid.to_string());
        }
        let _ = state
            .db
            .set_setting("verified_nexus_is_premium", if acct.is_premium { "1" } else { "0" });
        // Clear cached owned-mods so next identity check refreshes aliases for this account
        let _ = state.db.set_setting("verified_nexus_owned_mods_at", "");
    } else if key.is_empty() {
        let _ = state.db.set_setting("verified_nexus_username", "");
        let _ = state.db.set_setting("verified_nexus_user_id", "");
        let _ = state.db.set_setting("verified_nexus_is_premium", "0");
        let _ = state.db.set_setting("verified_nexus_owned_mods", "[]");
        let _ = state.db.set_setting("verified_nexus_author_aliases", "[]");
        let _ = state.db.set_setting("verified_nexus_owned_mods_at", "");
    }
    Ok(!key.is_empty())
}

#[tauri::command]
async fn get_verified_author_identity(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> AppResult<serde_json::Value> {
    let Some(key) = nexus::get_api_key() else {
        let _ = state.db.set_setting("verified_nexus_username", "");
        let _ = state.db.set_setting("verified_nexus_user_id", "");
        let _ = state.db.set_setting("verified_nexus_is_premium", "0");
        let _ = state.db.set_setting("verified_nexus_owned_mods", "[]");
        let _ = state.db.set_setting("verified_nexus_author_aliases", "[]");
        return Ok(serde_json::json!({
            "verified": false,
            "username": serde_json::Value::Null,
            "userId": serde_json::Value::Null,
            "provider": serde_json::Value::Null,
            "isPremium": false,
            "ownedModIds": [],
            "authorAliases": []
        }));
    };
    let force = force_refresh.unwrap_or(false);
    let now_secs = chrono::Utc::now().timestamp();
    let cached_at = state
        .db
        .get_setting("verified_nexus_owned_mods_at")
        .ok()
        .flatten()
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    let owned_fresh = !force && cached_at > 0 && (now_secs - cached_at) < 1800;

    if !force && owned_fresh {
        if let (Ok(Some(cached_user)), Ok(Some(cached_prem))) = (
            state.db.get_setting("verified_nexus_username"),
            state.db.get_setting("verified_nexus_is_premium"),
        ) {
            let trimmed = cached_user.trim();
            if !trimmed.is_empty() && (cached_prem == "0" || cached_prem == "1") {
                let user_id = state
                    .db
                    .get_setting("verified_nexus_user_id")
                    .ok()
                    .flatten()
                    .and_then(|s| s.parse::<i64>().ok());
                let owned_ids: Vec<i64> = state
                    .db
                    .get_setting("verified_nexus_owned_mods")
                    .ok()
                    .flatten()
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default();
                let aliases: Vec<String> = state
                    .db
                    .get_setting("verified_nexus_author_aliases")
                    .ok()
                    .flatten()
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default();
                return Ok(serde_json::json!({
                    "verified": true,
                    "username": trimmed,
                    "userId": user_id,
                    "provider": "nexus",
                    "isPremium": cached_prem == "1",
                    "ownedModIds": owned_ids,
                    "authorAliases": aliases
                }));
            }
        }
    }
    let acct = nexus::fetch_verified_account(&key).await.ok();
    let username = acct
        .as_ref()
        .and_then(|a| a.username.clone())
        .or_else(|| {
            state
                .db
                .get_setting("verified_nexus_username")
                .ok()
                .flatten()
                .filter(|s| !s.trim().is_empty())
        });
    let user_id = acct
        .as_ref()
        .and_then(|a| a.user_id)
        .or_else(|| {
            state
                .db
                .get_setting("verified_nexus_user_id")
                .ok()
                .flatten()
                .and_then(|s| s.parse::<i64>().ok())
        });
    let is_premium = acct.as_ref().is_some_and(|a| a.is_premium);
    if let Some(ref verified) = acct {
        if let Some(ref name) = verified.username {
            let _ = state.db.set_setting("verified_nexus_username", name);
        }
        if let Some(uid) = verified.user_id {
            let _ = state.db.set_setting("verified_nexus_user_id", &uid.to_string());
        }
        let _ = state.db.set_setting(
            "verified_nexus_is_premium",
            if verified.is_premium { "1" } else { "0" },
        );
    }

    let mut owned_ids: Vec<i64> = state
        .db
        .get_setting("verified_nexus_owned_mods")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let mut aliases: Vec<String> = state
        .db
        .get_setting("verified_nexus_author_aliases")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    if let Some(uid) = user_id {
        if let Ok((fresh_ids, fresh_aliases)) = nexus::fetch_owned_mods_and_aliases(&key, uid).await {
            owned_ids = fresh_ids;
            aliases = fresh_aliases;
            let _ = state.db.set_setting(
                "verified_nexus_owned_mods",
                &serde_json::to_string(&owned_ids).unwrap_or_else(|_| "[]".into()),
            );
            let _ = state.db.set_setting(
                "verified_nexus_author_aliases",
                &serde_json::to_string(&aliases).unwrap_or_else(|_| "[]".into()),
            );
            let _ = state
                .db
                .set_setting("verified_nexus_owned_mods_at", &now_secs.to_string());
        }
    }

    Ok(serde_json::json!({
        "verified": username.is_some(),
        "username": username,
        "userId": user_id,
        "provider": username.as_ref().map(|_| "nexus"),
        "isPremium": is_premium,
        "ownedModIds": owned_ids,
        "authorAliases": aliases
    }))
}

#[tauri::command]
async fn match_mod_version(
    state: State<'_, AppState>,
    target: String,
    version: String,
    is_profile_mod: bool,
    source: Option<mod_updates::Source>,
) -> AppResult<serde_json::Value> {
    let clean_ver = version.trim().to_string();
    if clean_ver.is_empty()
        || clean_ver.len() > 64
        || clean_ver.chars().any(|c| c.is_control() || c == '\r' || c == '\n')
    {
        return Err(AppError::Config("Invalid version number.".into()));
    }
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        if is_profile_mod {
            let m = db.get_mod(&target)?;
            let updated_files = mod_identity::write_local_mod_version(Path::new(&m.staging_path), &clean_ver)?;
            db.update_mod_matched_version(&m.id, &clean_ver, source.as_ref())?;
            Ok(serde_json::json!({
                "version": clean_ver,
                "updatedFiles": updated_files
            }))
        } else {
            let path = PathBuf::from(target.trim());
            if !path.exists() {
                return Err(AppError::Config("Mod path no longer exists on disk.".into()));
            }
            let updated_files = if path.is_dir() {
                mod_identity::write_local_mod_version(&path, &clean_ver)?
            } else {
                Vec::new()
            };
            installed::update_receipt_version(&db, &path, &clean_ver, source)?;
            Ok(serde_json::json!({
                "version": clean_ver,
                "updatedFiles": updated_files
            }))
        }
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
async fn save_curseforge_api_key(api_key: String) -> AppResult<String> {
    let key = curseforge::clean_api_key(&api_key);
    if key.is_empty() && !api_key.trim().is_empty() {
        return Err(AppError::CurseForge("Paste your API key without quotes.".into()));
    }
    if key.is_empty() {
        curseforge::save_curseforge_api_key(key)?;
        return Ok("CurseForge API key cleared.".into());
    }
    let status = curseforge::verify_curseforge_connection(key).await?;
    curseforge::save_curseforge_api_key(key)?;
    Ok(status)
}

// ---- Profiles & Mods ----

#[tauri::command]
fn list_profiles(state: State<'_, AppState>) -> AppResult<Vec<ProfileRecord>> {
    state.db.list_profiles()
}

#[tauri::command]
fn create_profile(
    state: State<'_, AppState>,
    name: String,
    description: String,
    exclude_masters: bool,
    clone_from_id: Option<String>,
    store_platform: Option<GamePlatform>,
) -> AppResult<ProfileRecord> {
    let created = state
        .db
        .create_profile(&name, &description, exclude_masters, clone_from_id.as_deref())?;
    let store = store_platform.unwrap_or_else(|| {
        state
            .get_settings()
            .map(|s| s.active_platform)
            .unwrap_or(GamePlatform::Steam)
    });
    state.db.set_profile_store(&created.id, store)?;
    state.db.get_profile(&created.id)
}

#[tauri::command]
fn clone_profile_to_store(
    state: State<'_, AppState>,
    source_profile_id: String,
    new_name: String,
    target_store: GamePlatform,
) -> AppResult<ProfileRecord> {
    state
        .db
        .clone_profile_to_store(&source_profile_id, &new_name, target_store)
}

#[tauri::command]
async fn preview_game_import(
    state: State<'_, AppState>,
    game_dir: String,
    platform: GamePlatform,
) -> AppResult<GameImportPreview> {
    let data_dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        importer::preview_game_import(Path::new(&game_dir), platform, Some(&data_dir))
    })
    .await
    .map_err(|e| AppError::Other(format!("Directory scan failed: {e}")))
}

#[tauri::command]
async fn audit_active_mod_directory(
    state: State<'_, AppState>,
) -> AppResult<Option<GameImportPreview>> {
    let Ok(inst) = state.active_installation() else {
        return Ok(None);
    };
    if !inst.is_valid {
        return Ok(None);
    }
    let data_dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        Some(importer::preview_game_import(
            Path::new(&inst.root_path),
            inst.platform,
            Some(&data_dir),
        ))
    })
    .await
    .map_err(|e| AppError::Other(format!("Directory audit failed: {e}")))
}

#[tauri::command]
async fn import_game_as_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ImportGameRequest,
) -> AppResult<GameImportResult> {
    let settings = state.get_settings()?;
    let db = Arc::clone(&state.db);
    let data_dir = state.data_dir.clone();
    let staging_dir = PathBuf::from(&settings.staging_dir);
    let backups_dir = PathBuf::from(&settings.backups_dir);
    let app_clone = app.clone();

    tokio::task::spawn_blocking(move || {
        let res = importer::import_game_as_profile_with_progress(
            &db,
            &data_dir,
            &staging_dir,
            &backups_dir,
            &request,
            false,
            move |ev| {
                let _ = app_clone.emit("takeover-progress", ev);
            },
        )?;

        // Persist discovered root path for the adopted store if none was overridden yet
        let detected_plat = game_detect::infer_platform_from_path(
            Path::new(&request.game_dir),
            request.platform,
        );
        let (norm_root, _) =
            game_detect::resolve_game_dirs(detected_plat, Path::new(&request.game_dir));
        let setting_key = match detected_plat {
            GamePlatform::Steam => "steam_root_override",
            GamePlatform::Epic => "epic_root_override",
            GamePlatform::GamePass => "gamepass_root_override",
        };
        let existing = db
            .get_setting(setting_key)?
            .filter(|s| !s.trim().is_empty());
        if existing.is_none() {
            let _ = db.set_setting(setting_key, &norm_root.to_string_lossy());
        }
        let _ = db.set_setting("active_platform", detected_plat.as_str());

        Ok(res)
    })
    .await
    .map_err(|e| AppError::Other(format!("Directory takeover task failed: {e}")))?
}

#[tauri::command]
fn update_profile(state: State<'_, AppState>, profile: ProfileRecord) -> AppResult<ProfileRecord> {
    state.db.update_profile(&profile)
}

#[tauri::command]
fn delete_profile(state: State<'_, AppState>, profile_id: String) -> AppResult<()> {
    state.db.delete_profile(&profile_id)
}

#[tauri::command]
fn list_all_mods(state: State<'_, AppState>) -> AppResult<Vec<ModRecord>> {
    state.db.list_all_mods()
}

#[tauri::command]
async fn list_profile_mods(
    state: State<'_, AppState>,
    profile_id: String,
) -> AppResult<Vec<ProfileModEntry>> {
    let profile = state.db.get_profile(&profile_id)?;
    let server = profile.is_server_profile && profile.server_world_id.is_some() && profile.sync_endpoint.is_none();
    let platform = if server { GamePlatform::Steam } else { state.active_platform()? };
    runtime::profile_entries(&state.db, &profile_id, platform, server)
}

#[tauri::command]
fn set_mod_master(state: State<'_, AppState>, mod_id: String, is_master: bool) -> AppResult<()> {
    state.db.set_mod_master(&mod_id, is_master)
}

#[tauri::command]
fn set_mod_tags(state: State<'_, AppState>, mod_id: String, tags: Vec<String>) -> AppResult<()> {
    state.db.set_mod_tags(&mod_id, &tags)
}

#[tauri::command]
fn set_profile_stores(
    state: State<'_, AppState>,
    profile_id: String,
    stores: Vec<GamePlatform>,
) -> AppResult<ProfileRecord> {
    state.db.set_profile_stores(&profile_id, &stores)?;
    state.db.get_profile(&profile_id)
}

#[tauri::command]
async fn set_profile_mod_enabled(
    state: State<'_, AppState>,
    profile_id: String,
    mod_id: String,
    enabled: bool,
) -> AppResult<()> {
    mod_lifecycle::edit(&state,Some(profile_id),mod_id,Some(enabled)).await
}

#[tauri::command]
fn reorder_profile_mods(
    state: State<'_, AppState>,
    profile_id: String,
    ordered_mod_ids: Vec<String>,
) -> AppResult<()> {
    state
        .db
        .reorder_profile_mods(&profile_id, &ordered_mod_ids)
}

#[tauri::command]
async fn delete_mod(state: State<'_, AppState>, mod_id: String) -> AppResult<()> {
    mod_lifecycle::edit(&state,None,mod_id,None).await
}

// ---- Archive Installer & FOMOD ----

#[tauri::command]
async fn inspect_mod_archive(
    app: AppHandle,
    state: State<'_, AppState>,
    archive_path: String,
    nexus_mod_id: Option<i64>,
    nexus_file_id: Option<i64>,
    override_name: Option<String>,
    override_version: Option<String>,
    override_author: Option<String>,
) -> AppResult<ArchiveInspection> {
    let temp_root = PathBuf::from(state.get_settings()?.staging_dir).join("tmp_extract");
    let app_for_extract = app.clone();
    tokio::task::spawn_blocking(move || {
        archive::inspect_archive_with_progress(
            Path::new(&archive_path),
            &temp_root,
            nexus_mod_id,
            nexus_file_id,
            override_name,
            override_version,
            override_author,
            move |ev| {
                let _ = app_for_extract.emit_to("main", "nxm-download-progress", ev);
            },
        )
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
async fn resolve_fomod_selection(state:State<'_,AppState>, report:ArchiveInspection, selection:fomod::FomodSelection) -> AppResult<ArchiveInspection> {
    let staging=PathBuf::from(state.get_settings()?.staging_dir);
    tokio::task::spawn_blocking(move || archive::resolve_selection(&staging,&report,&selection))
        .await.map_err(|e|AppError::Other(e.to_string()))?
}

#[tauri::command]
fn cancel_mod_inspection(state:State<'_,AppState>,temp_extract_dir: String) -> AppResult<()> {
    let p = Path::new(&temp_extract_dir);
    if p.exists() {
        archive::session(Path::new(&state.get_settings()?.staging_dir),p.file_name().and_then(|n|n.to_str()).unwrap_or(""),p)?;
        std::fs::remove_dir_all(p)?;
    }
    Ok(())
}

#[tauri::command]
async fn commit_mod_install(
    app: tauri::AppHandle, scan_saves: Option<bool>,
    state: State<'_, AppState>,
    request: InstallModRequest,
    update: Option<mod_updates::Target>,
    source: Option<mod_updates::Source>,
) -> AppResult<ModRecord> {
    let settings = state.get_settings()?;
    let dir=Path::new(&request.temp_extract_dir);
    archive::session(Path::new(&settings.staging_dir), &request.session_id,dir)?;
    server_install::guard(dir,Path::new(&request.content_root))?;
    let declaration=save_manifest::find(Path::new(&request.content_root),dir)?;
    if let Some(origin) = source { origin.validate(&request)?; }
    if let Some(doc)=&declaration { save_manifest::remember(&state.data_dir,doc)?; }
    let staging = PathBuf::from(&settings.staging_dir);
    let record = if let Some(target) = update {
        let app_clone = app.clone();
        let record = mod_updates::install_with_progress(
            &state,
            &staging,
            &request,
            &target,
            source,
            move |ev| {
                let _ = app_clone.emit_to("main", "nxm-download-progress", ev);
            },
        )?;
        fingerprint::forget(&state.data_dir, &record);
        if !request.keep_extract {
            let _ = std::fs::remove_dir_all(dir);
        }
        record
    } else {
        let req_clone = request.clone();
        let staging_clone = staging.clone();
        let app_clone = app.clone();
        let record = tokio::task::spawn_blocking(move || {
            archive::prepare_install_with_progress(
                &req_clone,
                &staging_clone,
                "Profile",
                move |ev| {
                    let _ = app_clone.emit_to("main", "nxm-download-progress", ev);
                },
            )
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()))??;
        if let Err(error) = state.db.insert_sourced_mod(&record, request.profile_id.as_deref(), source.as_ref()) {
            let _ = std::fs::remove_dir_all(&record.staging_path);
            return Err(error);
        }
        if !request.keep_extract {
            let _ = std::fs::remove_dir_all(dir);
        }
        record
    };
    if let Some(doc)=&declaration {let _=fingerprint::register(&state.data_dir,&record,doc);}
    if scan_saves==Some(true) {
        let m=record.clone();
        let data=state.data_dir.clone();
        // A diagnostics failure cannot invalidate an already committed install.
        let _=tokio::task::spawn_blocking(move||fingerprint::save_trace::run(&app,&data,&m,"Profile",declaration.as_ref())).await;
    }
    if let Some(nexus_id) = record.nexus_mod_id {
        let _ = state.db.record_nexus_download(nexus_id, record.nexus_file_id);
    }
    Ok(record)
}

// ---- Deployment & Profile Switching ----

#[tauri::command]
fn get_deployment_manifest(state: State<'_, AppState>) -> AppResult<Option<DeploymentManifest>> {
    deployer::read_manifest_for_platform(&state.data_dir, state.active_platform()?)
}

#[tauri::command]
fn get_pak_conflicts(
    state: State<'_, AppState>,
    profile_id: String,
) -> AppResult<Vec<PakConflict>> {
    let entries = state.db.list_profile_mods(&profile_id)?;
    let paks: Vec<&ProfileModEntry> = entries
        .iter()
        .filter(|e| e.enabled && e.mod_record.lane == ModLane::VanillaPak)
        .collect();
    Ok(deployer::detect_pak_conflicts(&paks))
}

#[tauri::command]
async fn switch_and_deploy_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    profile_id: String,
    launch: Option<bool>,
) -> AppResult<DeploySummary> {
    let settings = state.get_settings()?;
    let target = state.db.get_profile(&profile_id)?;
    if target.is_server_profile && target.server_world_id.is_some() && target.sync_endpoint.is_none() {
        return Err(AppError::Config("Use Host to start this dedicated server. Its staged mods apply on start.".into()));
    }
    let deployment = state.deployment.clone();
    let db = Arc::clone(&state.db);
    let data_dir = state.data_dir.clone();
    let backups_dir = PathBuf::from(&settings.backups_dir);
    let auto_backup = settings.auto_backup_saves_on_switch;

    tokio::task::spawn_blocking(move || {
        let _lock = deployment.try_lock().map_err(|_| AppError::Config("A deployment is already in progress.".into()))?;
        let emit_prog = |stage: &str, percent: u8, detail: &str| {
            let _ = app.emit(
                "profile-switch-progress",
                ProfileSwitchProgressEvent {
                    profile_id: target.id.clone(),
                    stage: stage.into(),
                    percent,
                    detail: detail.into(),
                },
            );
        };

        emit_prog("checking", 15, "Checking the selected installation…");
        let inst = game_detect::active_installation(&settings)?;
        if !inst.is_valid {
            return Err(AppError::Config("Check the game folder in Settings before deploying.".into()));
        }
        // Refuse before changing saves or configuration. Resolve the launch
        // once, against the same installation that receives the deployment.
        if game_detect::is_game_running() {
            return Err(AppError::GameRunning);
        }
        let plan = launch.unwrap_or(false).then(|| backups::resolve_launch_plan(&inst, &target)).transpose()?;
        let current = db.get_active_profile()?;

        if current.id != target.id {
            emit_prog(
                "saves",
                35,
                "Backing up & swapping isolated profile saves...",
            );
            let _ = backups::swap_profile_saves(
                &db,
                &inst,
                &backups_dir,
                &current.id,
                &target,
                auto_backup,
            )?;
        }

        emit_prog("config", 55, "Applying profile Engine.ini settings...");
        backups::apply_profile_engine_ini(&inst, &target)?;

        emit_prog(
            "linking",
            80,
            "Switching NTFS directory junctions, hardlinks & load order...",
        );
        let mut summary = deployer::deploy_profile(&db, &data_dir, &inst, &target.id, true)?;
        if let Some(plan) = plan {
            emit_prog("launch", 94, "Starting Dragonwilds…");
            summary.launch_message = Some(start_client(&db, &inst, &target, plan)?);
        }
        emit_prog("ready", 100, "Profile loaded and ready to enter!");
        Ok(summary)
    })
    .await
    .map_err(|e| AppError::Other(format!("Deploy task failed: {e}")))?
}

#[tauri::command]
async fn create_profile_desktop_shortcut(
    state: State<'_, AppState>,
    profile_id: String,
) -> AppResult<String> {
    let profile = state.db.get_profile(&profile_id)?;
    let data_dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let path = shortcut::create_profile_desktop_shortcut(&profile, &data_dir)?;
        Ok(path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| AppError::Other(format!("Shortcut creation failed: {e}")))?
}

#[tauri::command]
fn take_pending_launch_profile(state: State<'_, AppState>) -> Option<String> {
    state
        .pending_launch_profile
        .lock()
        .ok()
        .and_then(|mut g| g.take())
}

#[tauri::command]
async fn purge_to_vanilla(state: State<'_, AppState>) -> AppResult<usize> {
    let deployment = state.deployment.clone();
    let settings = state.get_settings()?;
    let data_dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let _lock = deployment.try_lock().map_err(|_| AppError::Config("A deployment is already in progress.".into()))?;
        deployer::purge_deployment_for_platform(&data_dir, settings.active_platform, false)
    })
    .await
    .map_err(|e| AppError::Other(format!("Purge task failed: {e}")))?
}

fn start_client(db: &Database, inst: &GameInstallation, profile: &ProfileRecord, plan: backups::LaunchPlan) -> AppResult<String> {
    let message = backups::launch_game(plan, profile.offline_mode)?;
    // A verified deployment alone is not a play session.
    let _ = db.mark_active_mods_launched(&profile.id);
    let _ = db.record_launch_session(&profile.id, &profile.name, inst.platform);
    Ok(message)
}

#[tauri::command]
async fn launch_active_profile(state: State<'_, AppState>, profile_id: String) -> AppResult<String> {
    let deployment = state.deployment.clone();
    let db = state.db.clone();
    let settings = state.get_settings()?;
    tokio::task::spawn_blocking(move || {
        let _lock = deployment.try_lock().map_err(|_| AppError::Config("A deployment is already in progress.".into()))?;
        let profile = db.get_active_profile()?;
        if profile.id != profile_id || (profile.is_server_profile && profile.server_world_id.is_some() && profile.sync_endpoint.is_none()) {
            return Err(AppError::Config("The selected profile changed. Prepare it again before launching.".into()));
        }
        if game_detect::is_game_running() {
            return Err(AppError::GameRunning);
        }
        let inst = game_detect::active_installation(&settings)?;
        start_client(&db, &inst, &profile, backups::resolve_launch_plan(&inst, &profile)?)
    }).await.map_err(|e| AppError::Other(format!("Launch task failed: {e}")))?
}

// ---- Saves, Vanilla Backups & Offline Config ----

#[tauri::command]
fn list_save_backups(
    state: State<'_, AppState>,
    profile_id: Option<String>,
) -> AppResult<Vec<SaveBackupRecord>> {
    state.db.list_save_backups(profile_id.as_deref())
}

#[tauri::command]
async fn create_save_backup(
    state: State<'_, AppState>,
    profile_id: String,
    label: String,
    backup_kind: Option<String>,
) -> AppResult<SaveBackupRecord> {
    let settings = state.get_settings()?;
    let inst = state.active_installation()?;
    let db = state.db.clone();
    let backups_dir = PathBuf::from(settings.backups_dir);
    tokio::task::spawn_blocking(move || {
        backups::create_typed_save_backup(
            &db,
            &inst,
            &backups_dir,
            &profile_id,
            &label,
            backup_kind.as_deref().unwrap_or("both"),
        )
    })
    .await
    .map_err(|e| AppError::Other(format!("Save backup failed: {e}")))?
}

// ---- World Manager & Save Converter ----

#[tauri::command]
async fn discover_worlds_and_saves(
    state: State<'_, AppState>,
) -> AppResult<Vec<DiscoveredSaveFile>> {
    let inst = state.active_installation().ok();
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || {
        world_manager::discover_worlds_and_saves(inst.as_ref(), &db)
    })
    .await
    .map_err(|e| AppError::Other(format!("World discovery failed: {e}")))
}

#[tauri::command]
fn read_dedicated_server_ini(server_install_dir: String) -> DedicatedServerIniConfig {
    world_manager::read_dedicated_server_ini(Path::new(&server_install_dir))
}

#[tauri::command]
async fn write_dedicated_server_ini(
    state: State<'_, AppState>,
    config: DedicatedServerIniConfig,
) -> AppResult<()> {
    let db = state.db.clone();
    let servers = state.servers.clone();
    tokio::task::spawn_blocking(move || {
        let _operation = servers.exclusive()?;
        let worlds = db.list_server_worlds()?;
        let requested = PathBuf::from(&config.ini_path);
        let matched = worlds.into_iter().find(|w| {
            let expected = world_manager::dedicated_server_ini_path(Path::new(&w.install_dir));
            expected == requested
                || (expected.exists()
                    && requested.exists()
                    && same_file::is_same_file(&expected, &requested).unwrap_or(false))
        });
        let Some(world) = matched else {
            return Err(AppError::Config(
                "DedicatedServer.ini path does not belong to a registered server profile.".into(),
            ));
        };
        servers.require_stopped(&world)?;
        let expected_path = world_manager::dedicated_server_ini_path(Path::new(&world.install_dir));
        server_install::guard(Path::new(&world.install_dir), &expected_path)?;
        let mut safe_cfg = config;
        safe_cfg.ini_path = expected_path.to_string_lossy().to_string();
        world_manager::write_dedicated_server_ini(&safe_cfg)
    })
    .await
    .map_err(|e| AppError::Other(format!("Failed to write DedicatedServer.ini: {e}")))?
}

#[tauri::command]
async fn convert_wgs_to_sav(
    state: State<'_, AppState>,
    wgs_blob_path: String,
    dest_dir: String,
    world_name: String,
) -> AppResult<SaveConversionResult> {
    let settings = state.get_settings()?;
    let backups_dir = PathBuf::from(&settings.backups_dir);
    tokio::task::spawn_blocking(move || {
        world_manager::convert_wgs_to_sav(
            Path::new(&wgs_blob_path),
            Path::new(&dest_dir),
            &world_name,
            &backups_dir,
        )
    })
    .await
    .map_err(|e| AppError::Other(format!("Save conversion failed: {e}")))?
}

#[tauri::command]
async fn convert_sav_to_wgs(
    state: State<'_, AppState>,
    sav_path: String,
    target: DiscoveredSaveFile,
) -> AppResult<SaveConversionResult> {
    let backups_dir = PathBuf::from(state.get_settings()?.backups_dir);
    let deployment = state.deployment.clone();
    let db = state.db.clone();
    let servers = state.servers.clone();
    tokio::task::spawn_blocking(move || {
        let _lock = deployment.try_lock().map_err(|_| AppError::Config("Wait for the current operation.".into()))?;
        if target.format != "wgs" {
            return Err(AppError::Config("Choose a current Game Pass save.".into()));
        }
        save_actions::validate_conversion(&db, &servers, &target)?;
        world_manager::convert_sav_to_wgs(
            Path::new(&sav_path),
            Path::new(&target.path),
            &backups_dir,
        )
    })
    .await
    .map_err(|e| AppError::Other(format!("Save conversion failed: {e}")))?
}

#[tauri::command]
async fn copy_sav_world(
    state: State<'_, AppState>,
    source_sav: String,
    new_world_name: String,
    server_install_dir_for_ini: Option<String>,
) -> AppResult<SaveConversionResult> {
    let backups_dir = PathBuf::from(state.get_settings()?.backups_dir);
    let deployment = state.deployment.clone();
    let db = state.db.clone();
    let servers = state.servers.clone();
    tokio::task::spawn_blocking(move || {
        let _lock = deployment.try_lock().map_err(|_| AppError::Config("Wait for the current operation.".into()))?;
        let _operation = servers.exclusive()?;
        let server = db.list_server_worlds()?.into_iter().find(|s| Some(&s.install_dir) == server_install_dir_for_ini.as_ref())
            .ok_or_else(|| AppError::Config("Choose a server profile.".into()))?;
        servers.require_stopped(&server)?;
        let dest_dir = world_manager::server_saves_dir(Path::new(&server.install_dir));
        world_manager::copy_sav_world(
            Path::new(&source_sav),
            &dest_dir,
            &new_world_name,
            server_install_dir_for_ini.as_deref().map(Path::new),
            &backups_dir,
        )
    })
    .await
    .map_err(|e| AppError::Other(format!("World copy failed: {e}")))?
}

#[tauri::command]
async fn inspect_save_play_type(save_path: String) -> AppResult<SavePlayTypeInfo> {
    tokio::task::spawn_blocking(move || world_manager::inspect_save_play_type(Path::new(&save_path)))
        .await
        .map_err(|e| AppError::Other(format!("Save inspection failed: {e}")))?
}

#[tauri::command]
async fn convert_save_play_type(
    state: State<'_, AppState>,
    save_path: String,
    target_play_type: String,
    save_as_copy_name: Option<String>,
    selected: Option<DiscoveredSaveFile>,
) -> AppResult<SaveConversionResult> {
    let backups_dir = PathBuf::from(state.get_settings()?.backups_dir);
    let deployment = state.deployment.clone();
    let db = state.db.clone();
    let servers = state.servers.clone();
    tokio::task::spawn_blocking(move || {
        let _lock = deployment.try_lock().map_err(|_| AppError::Config("Wait for the current operation.".into()))?;
        let _operation = if selected.as_ref().is_some_and(|s| s.scope == "server") {
            Some(servers.exclusive()?)
        } else { None };
        if save_as_copy_name.is_none() {
            let save = selected.as_ref().filter(|s| s.path == save_path)
                .ok_or_else(|| AppError::Config("Choose a discovered save or save a new copy.".into()))?;
            save_actions::validate_conversion(&db, &servers, save)?;
        } else if let Some(save) = selected.as_ref().filter(|s| s.scope == "server") {
            save_actions::validate_conversion(&db, &servers, save)?;
        }
        world_manager::convert_save_play_type(
            Path::new(&save_path),
            &target_play_type,
            save_as_copy_name.as_deref(),
            &backups_dir,
        )
    })
    .await
    .map_err(|e| AppError::Other(format!("Play type conversion failed: {e}")))?
}

#[tauri::command]
async fn restore_save_backup(state: State<'_, AppState>, backup_id: String) -> AppResult<()> {
    let settings = state.get_settings()?;
    let db = state.db.clone();
    let servers = state.servers.clone();
    let deployment = state.deployment.clone();
    let backups_dir = PathBuf::from(settings.backups_dir);
    let inst = state.active_installation();
    tokio::task::spawn_blocking(move || {
        let _lock = deployment
            .try_lock()
            .map_err(|_| AppError::Config("Wait for the current operation.".into()))?;
        let rec = db
            .list_save_backups(None)?
            .into_iter()
            .find(|b| b.id == backup_id)
            .ok_or_else(|| AppError::NotFound("Save backup".into()))?;
        if rec.backup_kind.starts_with("file_") || rec.backup_kind.starts_with("wgs_") {
            return save_actions::restore(&db, &servers, &backups_dir, &rec);
        }
        let inst = inst?;
        backups::restore_save_backup(&db, &inst, &backups_dir, &backup_id, false)
    })
    .await
    .map_err(|e| AppError::Other(format!("Save restore failed: {e}")))?
}

#[tauri::command]
async fn delete_save_backup(state: State<'_, AppState>, backup_id: String) -> AppResult<()> {
    let settings = state.get_settings()?;
    let db = state.db.clone();
    let deployment = state.deployment.clone();
    let backups_root = PathBuf::from(settings.backups_dir);
    tokio::task::spawn_blocking(move || {
        let _lock = deployment
            .try_lock()
            .map_err(|_| AppError::Config("Wait for the current operation.".into()))?;
        if let Some(rec) = db.list_save_backups(None)?.into_iter().find(|b| b.id == backup_id) {
            let p = Path::new(&rec.archive_path);
            if p.try_exists()? {
                let meta = std::fs::symlink_metadata(p)?;
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if meta.file_attributes() & 0x400 != 0 {
                        return Err(AppError::Config("Refusing to delete a linked backup file.".into()));
                    }
                }
                if meta.is_symlink() {
                    return Err(AppError::Config("Refusing to delete a linked backup file.".into()));
                }
                if let (Ok(canon_root), Ok(canon_p)) =
                    (std::fs::canonicalize(&backups_root), std::fs::canonicalize(p))
                {
                    if !canon_p.starts_with(&canon_root) {
                        return Err(AppError::Config("Backup file is outside the configured backups folder.".into()));
                    }
                }
                std::fs::remove_file(p)?;
            }
            db.delete_save_backup(&backup_id)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| AppError::Other(format!("Delete save backup failed: {e}")))?
}

#[tauri::command]
async fn estimate_vanilla_backup(state: State<'_, AppState>) -> AppResult<VanillaEstimate> {
    let inst = state.active_installation()?;
    tokio::task::spawn_blocking(move || backups::estimate_vanilla_backup(&inst))
        .await
        .map_err(|e| AppError::Other(format!("Vanilla estimate failed: {e}")))?
}

#[tauri::command]
fn list_vanilla_backups(state: State<'_, AppState>) -> AppResult<Vec<VanillaBackupRecord>> {
    state.db.list_vanilla_backups()
}

#[tauri::command]
async fn create_vanilla_backup(
    state: State<'_, AppState>,
    label: String,
    include_paks: bool,
) -> AppResult<VanillaBackupRecord> {
    let settings = state.get_settings()?;
    let inst = state.active_installation()?;
    let db = state.db.clone();
    let backups_dir = PathBuf::from(settings.backups_dir);
    tokio::task::spawn_blocking(move || {
        backups::create_vanilla_backup(&db, &inst, &backups_dir, &label, include_paks)
    })
    .await
    .map_err(|e| AppError::Other(format!("Vanilla backup failed: {e}")))?
}

#[tauri::command]
async fn restore_vanilla_backup(state: State<'_, AppState>, backup_id: String) -> AppResult<usize> {
    let inst = state.active_installation()?;
    let db = state.db.clone();
    let deployment = state.deployment.clone();
    tokio::task::spawn_blocking(move || {
        let _lock = deployment
            .try_lock()
            .map_err(|_| AppError::Config("Wait for the current operation.".into()))?;
        backups::restore_vanilla_backup(&db, &inst, &backup_id, false)
    })
    .await
    .map_err(|e| AppError::Other(format!("Vanilla restore failed: {e}")))?
}

#[tauri::command]
async fn delete_vanilla_backup(state: State<'_, AppState>, backup_id: String) -> AppResult<()> {
    let settings = state.get_settings()?;
    let db = state.db.clone();
    let deployment = state.deployment.clone();
    let backups_root = PathBuf::from(settings.backups_dir);
    tokio::task::spawn_blocking(move || {
        let _lock = deployment
            .try_lock()
            .map_err(|_| AppError::Config("Wait for the current operation.".into()))?;
        if let Some(rec) = db.list_vanilla_backups()?.into_iter().find(|b| b.id == backup_id) {
            let p = Path::new(&rec.backup_dir);
            if p.try_exists()? {
                let meta = std::fs::symlink_metadata(p)?;
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if meta.file_attributes() & 0x400 != 0 {
                        return Err(AppError::Config("Refusing to delete a linked backup directory.".into()));
                    }
                }
                if meta.is_symlink() {
                    return Err(AppError::Config("Refusing to delete a linked backup directory.".into()));
                }
                if let (Ok(canon_root), Ok(canon_p)) =
                    (std::fs::canonicalize(&backups_root), std::fs::canonicalize(p))
                {
                    if !canon_p.starts_with(&canon_root) {
                        return Err(AppError::Config("Backup directory is outside the configured backups folder.".into()));
                    }
                }
                std::fs::remove_dir_all(p)?;
            }
            db.delete_vanilla_backup(&backup_id)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| AppError::Other(format!("Delete vanilla backup failed: {e}")))?
}

#[tauri::command]
fn set_steam_update_lock(state: State<'_, AppState>, lock: bool) -> AppResult<bool> {
    let inst = state.active_installation()?;
    backups::set_steam_update_lock(&inst, lock)
}

#[tauri::command]
fn get_offline_ini_preset() -> String {
    backups::default_offline_engine_ini_block().to_string()
}

// ---- Nexus Mods ----

#[tauri::command]
async fn list_nexus_categories() -> AppResult<Vec<NexusCategory>> {
    nexus::list_nexus_categories().await
}

#[tauri::command]
async fn search_nexus_mods(
    state: State<'_, AppState>,
    query: String,
    category: String,
    sort_by: String,
    page: i64,
    source_filter: Option<String>,
) -> AppResult<Vec<NexusModCard>> {
    let src = source_filter.unwrap_or_else(|| "all".into());
    let src_lower = src.to_lowercase();
    if src_lower == "curseforge" {
        return curseforge::search_category(&query, &sort_by, page, &category).await;
    }
    if src_lower == "nexus" {
        return nexus::search_nexus_mods(&query, &category, &sort_by, page).await;
    }
    // Unified mode: query Nexus Mods + CurseForge in parallel and merge/sort duplicates!
    let cat_trimmed = category.trim();
    let cf_allowed = cat_trimmed.is_empty()
        || cat_trimmed.eq_ignore_ascii_case("all")
        || curseforge::catalog::category_id(cat_trimmed).is_some();
    let saved_links = sync_profile::load_cross_store_links_from_disk(&state.data_dir);
    let (nx_res, cf_res) = tokio::join!(
        nexus::search_nexus_mods(&query, &category, &sort_by, page),
        async {
            if cf_allowed {
                curseforge::search_category(&query, &sort_by, page, &category).await
            } else {
                Ok(Vec::new())
            }
        },
    );
    let (nx_cards, cf_cards) = match (nx_res, cf_res) {
        (Ok(nexus), curseforge) => (nexus, curseforge.unwrap_or_default()),
        (Err(_), Ok(curseforge)) if !curseforge.is_empty() => (Vec::new(), curseforge),
        (Err(error), _) => return Err(error),
    };
    let mut merged = curseforge::merge_nexus_and_curseforge_with_links(
        nx_cards,
        cf_cards,
        &src,
        if sort_by == "all" { "updated" } else { &sort_by },
        &saved_links,
    );
    merged.truncate(40);
    Ok(merged)
}

#[tauri::command]
async fn search_mods_by_author(
    state: State<'_, AppState>,
    author: String,
    source_filter: Option<String>,
) -> AppResult<Vec<NexusModCard>> {
    let trimmed = author.trim();
    if trimmed.len() < 2 {
        return Ok(Vec::new());
    }
    let src = source_filter.unwrap_or_else(|| "all".into()).to_lowercase();
    let lower = trimmed.to_lowercase();
    if src == "nexus" {
        return nexus::search_nexus_mods_by_author(trimmed, 1).await;
    }
    if src == "curseforge" {
        let mut cf = curseforge::search_curseforge_mods(trimmed, "updated", 1).await?;
        cf.retain(|c| c.author.to_lowercase().contains(&lower));
        return Ok(cf);
    }
    let saved_links = sync_profile::load_cross_store_links_from_disk(&state.data_dir);
    let (nx_res, cf_res) = tokio::join!(
        nexus::search_nexus_mods_by_author(trimmed, 1),
        curseforge::search_curseforge_mods(trimmed, "updated", 1),
    );
    let nx_cards = nx_res.unwrap_or_default();
    let mut cf_cards = cf_res.unwrap_or_default();
    cf_cards.retain(|c| c.author.to_lowercase().contains(&lower));
    Ok(curseforge::merge_nexus_and_curseforge_with_links(
        nx_cards,
        cf_cards,
        "all",
        "updated",
        &saved_links,
    ))
}

#[tauri::command]
async fn get_nexus_mod_files(mod_id: i64) -> AppResult<Vec<NexusModFile>> {
    if mod_id < 0 {
        return Ok(curseforge::get_curseforge_mod_detail(-mod_id).await?.files);
    }
    nexus::picker_files(mod_id).await
}

#[tauri::command]
async fn get_nexus_mod_detail(mod_id: i64) -> AppResult<NexusModDetail> {
    if mod_id < 0 {
        return curseforge::get_curseforge_mod_detail(-mod_id).await;
    }
    nexus::get_nexus_mod_detail(mod_id).await
}

#[tauri::command]
async fn get_mod_changelogs(
    nexus_mod_id: Option<i64>,
    curseforge_mod_id: Option<i64>,
) -> AppResult<Vec<nexus::ModChangelogVersion>> {
    nexus::get_mod_changelogs(nexus_mod_id, curseforge_mod_id).await
}

#[tauri::command]
async fn preview_nexus_file_contents(
    mod_id: i64,
    file_id: i64,
    file_name: Option<String>,
) -> AppResult<NexusContentPreview> {
    nexus::preview_nexus_file_contents(mod_id, file_id, file_name.as_deref()).await
}

#[tauri::command]
async fn endorse_mod(state: State<'_, AppState>, mod_id: String) -> AppResult<String> {
    let m = state.db.get_mod(&mod_id)?;
    let nexus_id = m
        .nexus_mod_id
        .ok_or_else(|| AppError::Nexus("This mod is not linked to a Nexus Mod ID.".into()))?;
    let msg = nexus::endorse_nexus_mod(nexus_id, &m.version).await?;
    state
        .db
        .update_mod_endorse_status(&mod_id, EndorseStatus::Endorsed)?;
    Ok(msg)
}

#[tauri::command]
async fn endorse_nexus_mod_direct(
    state: State<'_, AppState>,
    nexus_mod_id: i64,
    version: Option<String>,
) -> AppResult<String> {
    let msg = nexus::endorse_nexus_mod(nexus_mod_id, version.as_deref().unwrap_or("")).await?;
    // Also mark any matching local SQLite mod records as endorsed
    if let Ok(mods) = state.db.list_all_mods() {
        for m in mods {
            if m.nexus_mod_id == Some(nexus_mod_id) {
                let _ = state
                    .db
                    .update_mod_endorse_status(&m.id, EndorseStatus::Endorsed);
            }
        }
    }
    Ok(msg)
}

#[tauri::command]
async fn get_nexus_user_endorsements(
    state: State<'_, AppState>,
) -> AppResult<Vec<nexus::NexusUserEndorsement>> {
    let list = nexus::get_nexus_user_endorsements().await?;
    // Sync endorsed state back into SQLite mods table as well
    if let Ok(mods) = state.db.list_all_mods() {
        let endorsed_ids: std::collections::HashSet<i64> = list
            .iter()
            .filter(|e| e.status.eq_ignore_ascii_case("endorsed"))
            .map(|e| e.mod_id)
            .collect();
        for m in mods {
            if let Some(nid) = m.nexus_mod_id {
                if endorsed_ids.contains(&nid) && m.endorse_status != EndorseStatus::Endorsed {
                    let _ = state
                        .db
                        .update_mod_endorse_status(&m.id, EndorseStatus::Endorsed);
                }
            }
        }
    }
    Ok(list)
}

#[tauri::command]
fn set_mod_endorse_status(
    state: State<'_, AppState>,
    mod_id: String,
    status: EndorseStatus,
) -> AppResult<()> {
    state.db.update_mod_endorse_status(&mod_id, status)
}

#[tauri::command]
fn parse_nxm_url(uri: String) -> AppResult<NxmLink> {
    nexus::parse_nxm_uri(&uri)
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadPreflight {
    pub ok: bool,
    pub blockers: Vec<String>,
    pub warnings: Vec<String>,
    pub game_running: bool,
    pub manual_staging_dir: String,
    pub staging_free_bytes: Option<u64>,
}

fn available_disk_bytes(path: &Path) -> Option<u64> {
    let normalized = path
        .canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_lowercase();
    let disks = sysinfo::Disks::new_with_refreshed_list();
    disks
        .list()
        .iter()
        .filter_map(|disk| {
            let mount = disk.mount_point().to_string_lossy().to_lowercase();
            if normalized.starts_with(&mount) {
                Some((mount.len(), disk.available_space()))
            } else {
                None
            }
        })
        .max_by_key(|(len, _)| *len)
        .map(|(_, free)| free)
}

pub(crate) fn run_download_preflight(
    state: &AppState,
    world_id: Option<&str>,
) -> AppResult<DownloadPreflight> {
    let settings = state.get_settings()?;
    let staging = PathBuf::from(&settings.staging_dir);
    let manual_dir = staging.join("downloads").join("manual");
    let mut blockers = Vec::new();
    let mut warnings = Vec::new();

    if settings.staging_dir.trim().is_empty() {
        blockers.push("Staging folder is not configured. Check Settings → Storage & backups.".into());
    } else if let Err(e) = std::fs::create_dir_all(&manual_dir).and_then(|_| {
        let probe = manual_dir.join(format!(".sync-preflight-{}", std::process::id()));
        std::fs::write(&probe, b"ok")?;
        std::fs::remove_file(&probe)
    }) {
        blockers.push(format!(
            "Cannot write to staging/downloads folder ({}): {e}. Check drive availability or Settings → Storage & backups.",
            manual_dir.display()
        ));
    }

    let staging_free_bytes = available_disk_bytes(&staging);
    if let Some(free) = staging_free_bytes {
        const MIN_BLOCK_BYTES: u64 = 50 * 1024 * 1024;
        const WARN_LOW_BYTES: u64 = 500 * 1024 * 1024;
        if free < MIN_BLOCK_BYTES {
            blockers.push(format!(
                "Not enough free disk space on staging drive ({} MB free). Free up space before downloading.",
                free / (1024 * 1024)
            ));
        } else if free < WARN_LOW_BYTES {
            warnings.push(format!(
                "Staging drive is low on space ({} MB free).",
                free / (1024 * 1024)
            ));
        }
    }

    let game_running = game_detect::is_game_running();
    if game_running {
        warnings.push(
            "Dragonwilds is currently running. Close the game before overwriting files in the game folder, or save the download to your Manual folder."
                .into(),
        );
    }

    if let Some(wid) = world_id.map(str::trim).filter(|s| !s.is_empty()) {
        match state.db.get_server_world(wid) {
            Ok(w) => {
                if state.servers.require_stopped(&w).is_err() {
                    blockers.push(format!(
                        "Dedicated server '{}' is currently running. Stop the server first or save this download to the Manual folder.",
                        w.name
                    ));
                }
                if !crate::server_host::server_binary_path(Path::new(&w.install_dir)).is_file() {
                    blockers.push(format!(
                        "Dedicated server '{}' is not installed yet (missing server binary).",
                        w.name
                    ));
                }
            }
            Err(_) => {
                warnings.push("Selected dedicated server profile could not be found.".into());
            }
        }
    } else if game_detect::active_installation(&settings).is_err() {
        warnings.push(
            "No valid game folder detected yet. You can still stage this download into your Manual folder."
                .into(),
        );
    }

    Ok(DownloadPreflight {
        ok: blockers.is_empty(),
        blockers,
        warnings,
        game_running,
        manual_staging_dir: manual_dir.to_string_lossy().into_owned(),
        staging_free_bytes,
    })
}

#[tauri::command]
fn preflight_mod_download(
    state: State<'_, AppState>,
    world_id: Option<String>,
) -> AppResult<DownloadPreflight> {
    run_download_preflight(&state, world_id.as_deref())
}

#[tauri::command]
async fn stage_archive_for_manual(
    state: State<'_, AppState>,
    source_archive_path: Option<String>,
    archive_name: String,
    temp_extract_dir: Option<String>,
    session_id: Option<String>,
    open_folder: Option<bool>,
) -> AppResult<String> {
    let staging = PathBuf::from(state.get_settings()?.staging_dir);
    let staged = tokio::task::spawn_blocking(move || -> AppResult<PathBuf> {
        if let Some(src) = source_archive_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let p = PathBuf::from(src);
            if p.is_file() {
                return archive::stage_file_to_manual_dir(&staging, &p, Some(&archive_name));
            }
        }
        if let (Some(dir), Some(sid)) = (temp_extract_dir.as_deref(), session_id.as_deref()) {
            let folder = PathBuf::from(dir);
            archive::session(&staging, sid, &folder)?;
            return archive::stage_dir_to_manual_zip(&staging, &folder, &archive_name);
        }
        Err(AppError::Archive(
            "Could not locate the downloaded file to stage manually.".into(),
        ))
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;

    if open_folder.unwrap_or(true) {
        #[cfg(windows)]
        {
            let _ = std::process::Command::new("explorer.exe")
                .arg(format!("/select,{}", staged.display()))
                .spawn();
        }
    }
    Ok(staged.to_string_lossy().into_owned())
}

#[tauri::command]
async fn download_and_inspect_nxm(
    app: AppHandle,
    state: State<'_, AppState>,
    uri: String,
) -> AppResult<ArchiveInspection> {
    let nxm = nexus::parse_nxm_uri(&uri)?;
    if nxm.game_domain != nexus::NEXUS_GAME_DOMAIN || nxm.mod_id <= 0 || nxm.file_id <= 0 {
        return Err(AppError::Nexus("Choose a Dragonwilds mod file.".into()));
    }
    let preflight = run_download_preflight(&state, None)?;
    if !preflight.blockers.is_empty() {
        return Err(AppError::Config(preflight.blockers.join(" ")));
    }
    let staging = PathBuf::from(state.get_settings()?.staging_dir);
    let downloads_dir = staging.join("downloads/nexus");
    let app_clone = app.clone();
    let (archive_path, mod_name, mod_version, mod_author) =
        nexus::download_nxm_file(&nxm, &downloads_dir, move |ev| {
            let _ = app_clone.emit_to("main", "nxm-download-progress", ev);
        })
        .await?;

    let temp_root = staging.join("tmp_extract");
    let app_for_extract = app.clone();
    let nxm_mod_id = nxm.mod_id;
    let nxm_file_id = nxm.file_id;
    let inspection = tokio::task::spawn_blocking(move || {
        let inspected = archive::inspect_archive_with_progress(
            &archive_path,
            &temp_root,
            Some(nxm_mod_id),
            Some(nxm_file_id),
            mod_name,
            mod_version,
            mod_author,
            move |mut ev| {
                ev.mod_id = nxm_mod_id;
                ev.file_id = nxm_file_id;
                ev.provider = Some("Nexus Mods".into());
                let _ = app_for_extract.emit_to("main", "nxm-download-progress", ev);
            },
        );
        match inspected {
            Ok(ok) => Ok(ok),
            Err(err) => {
                if let Ok(staged) = archive::stage_file_to_manual_dir(&staging, &archive_path, None)
                {
                    Err(AppError::Archive(format!(
                        "{err} The downloaded file was saved to your Manual folder: {}",
                        staged.display()
                    )))
                } else {
                    Err(err)
                }
            }
        }
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;
    let _ = state.db.record_nexus_download(nxm.mod_id, Some(nxm.file_id));
    Ok(inspection)
}

#[tauri::command]
async fn download_browser_file(
    app: AppHandle,
    state: State<'_, AppState>,
    mod_id: i64,
    file_id: i64,
) -> AppResult<ArchiveInspection> {
    if file_id <= 0 || mod_id == 0 || mod_id == i64::MIN {
        return Err(AppError::Config("Choose a valid mod file.".into()));
    }
    if mod_id > 0 {
        let domain = nexus::NEXUS_GAME_DOMAIN;
        return download_and_inspect_nxm(app, state, format!("nxm://{domain}/mods/{mod_id}/files/{file_id}")).await;
    }
    let preflight = run_download_preflight(&state, None)?;
    if !preflight.blockers.is_empty() {
        return Err(AppError::Config(preflight.blockers.join(" ")));
    }
    let staging = PathBuf::from(state.get_settings()?.staging_dir);
    let app_for_dl = app.clone();
    let (file, detail) = curseforge::download_file(
        -mod_id,
        file_id,
        &staging.join("downloads/curseforge"),
        move |ev| {
            let _ = app_for_dl.emit_to("main", "nxm-download-progress", ev);
        },
    )
    .await?;
    let app_for_extract = app.clone();
    tokio::task::spawn_blocking(move || {
        let inspected = archive::inspect_archive_with_progress(
            &file,
            &staging.join("tmp_extract"),
            None,
            None,
            Some(detail.name),
            detail.files.iter().find(|file| file.file_id == file_id).map(|f| f.version.clone()),
            Some(detail.author),
            move |mut ev| {
                ev.mod_id = mod_id;
                ev.file_id = file_id;
                ev.provider = Some("CurseForge".into());
                let _ = app_for_extract.emit_to("main", "nxm-download-progress", ev);
            },
        );
        match inspected {
            Ok(ok) => Ok(ok),
            Err(err) => {
                if let Ok(staged) = archive::stage_file_to_manual_dir(&staging, &file, None) {
                    Err(AppError::Archive(format!(
                        "{err} The downloaded file was saved to your Manual folder: {}",
                        staged.display()
                    )))
                } else {
                    Err(err)
                }
            }
        }
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
async fn download_and_inspect_curseforge_uri(
    app: AppHandle,
    state: State<'_, AppState>,
    uri: String,
) -> AppResult<ArchiveInspection> {
    let (mod_id, maybe_file_id) = curseforge::parse_curseforge_uri(&uri)?;
    let file_id = match maybe_file_id {
        Some(fid) => fid,
        None => {
            let detail = curseforge::get_curseforge_mod_detail(mod_id).await?;
            detail
                .files
                .iter()
                .find(|f| f.primary)
                .or_else(|| detail.files.first())
                .map(|f| f.file_id)
                .ok_or_else(|| AppError::NotFound("No downloadable files found for this CurseForge mod.".into()))?
        }
    };
    download_browser_file(app, state, -mod_id, file_id).await
}

#[tauri::command]
fn list_nexus_downloads(state: State<'_, AppState>) -> AppResult<Vec<NexusDownloadRecord>> {
    state.db.list_nexus_downloads()
}

#[tauri::command]
async fn open_downloads_folder(state: State<'_, AppState>) -> AppResult<String> {
    let downloads_dir = PathBuf::from(state.get_settings()?.staging_dir).join("downloads");
    std::fs::create_dir_all(&downloads_dir)?;
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("explorer.exe")
            .arg(&downloads_dir)
            .spawn();
    }
    Ok(downloads_dir.to_string_lossy().into_owned())
}

// ---- Crash Analyzer ----

#[tauri::command]
async fn discover_crashes(state: State<'_, AppState>) -> AppResult<Vec<CrashItemSummary>> {
    let settings = state.get_settings()?;
    let db = state.db.clone();
    let data = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let inst = game_detect::active_installation(&settings).ok();
        let mut items = crash_parser::discover_crashes(
            inst.as_ref(), Some(&db), Some(Path::new(&settings.backups_dir)),
        );
        crash_bundle::list(&data, &mut items);
        items
    }).await.map_err(|e| AppError::Other(e.to_string()))
}

#[tauri::command]
async fn analyze_pasted_crash(state:State<'_,AppState>,text:String,profile_id:Option<String>)->AppResult<CrashReport>{
    let inst = state.active_installation().ok();
    let db=state.db.clone();
    let data=state.data_dir.clone();
    tokio::task::spawn_blocking(move||crash_parser::analyze_for_profile_with_context(text,&db,&data,profile_id,inst.as_ref()))
        .await.map_err(|e|AppError::Other(e.to_string()))?
}

#[tauri::command]
async fn inspect_shared_crash(state: State<'_, AppState>, path: String) -> AppResult<CrashReport> {
    let data = state.data_dir.clone();
    tokio::task::spawn_blocking(move || crash_bundle::inspect_shared(&data, Path::new(&path)))
        .await.map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
async fn analyze_crash(state: State<'_, AppState>, path: String) -> AppResult<CrashReport> {
    if path.ends_with(".zip") {
        let data=state.data_dir.clone();
        return tokio::task::spawn_blocking(move||crash_bundle::read_for_viewer(&data, Path::new(&path)))
            .await.map_err(|e|AppError::Other(e.to_string()))?;
    }
    let inst = state.active_installation().ok();
    let db=state.db.clone();
    let data=state.data_dir.clone();
    tokio::task::spawn_blocking(move||crash_parser::analyze_crash_path_with_context(
        Path::new(&path),Some(&db),Some(&data),inst.as_ref(),
    ).map(|r|crash_bundle::viewer::compare(&data,r))).await.map_err(|e|AppError::Other(e.to_string()))?
}

#[tauri::command]
async fn archive_crash_to_profile(
    state: State<'_, AppState>,
    path: String,
    profile_id: Option<String>,
) -> AppResult<String> {
    let settings = state.get_settings()?;
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let dest = crash_parser::archive_crash_to_profile(
            Path::new(&path), &db, Path::new(&settings.backups_dir), profile_id.as_deref(),
        )?;
        Ok(dest.to_string_lossy().to_string())
    }).await.map_err(|e|AppError::Other(e.to_string()))?
}

#[tauri::command]
async fn delete_crash_log(state: State<'_, AppState>, path: String) -> AppResult<()> {
    if path.ends_with(".zip") {
        let data_dir = state.data_dir.clone();
        return tokio::task::spawn_blocking(move || crash_bundle::delete(&data_dir, Path::new(&path)))
            .await
            .map_err(|e| AppError::Other(e.to_string()))?;
    }
    let settings = state.get_settings()?;
    let db = state.db.clone();
    let data_dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let insts = game_detect::detect_installations(
            settings.steam_root_override.as_deref(),
            settings.epic_root_override.as_deref(),
            settings.gamepass_root_override.as_deref(),
        );
        let mut allowed_roots = vec![
            PathBuf::from(&settings.backups_dir).join("profile_crashes"),
            data_dir.join("crash-bundles"),
            data_dir.join("crashes"),
        ];
        if let Some(local) = dirs::data_local_dir() {
            allowed_roots.push(local.join("RSDragonwilds").join("Saved").join("Crashes"));
            allowed_roots.push(local.join("RSDragonwilds").join("Saved").join("Logs"));
        }
        for inst in &insts {
            if !inst.crashes_dir.is_empty() {
                allowed_roots.push(PathBuf::from(&inst.crashes_dir));
            }
            if !inst.logs_dir.is_empty() {
                allowed_roots.push(PathBuf::from(&inst.logs_dir));
            }
            if !inst.ue4ss_dir.is_empty() {
                allowed_roots.push(PathBuf::from(&inst.ue4ss_dir));
            }
        }
        if let Ok(worlds) = db.list_server_worlds() {
            for w in worlds {
                let root = PathBuf::from(&w.install_dir);
                allowed_roots.push(root.join("RSDragonwilds").join("Saved").join("Crashes"));
                allowed_roots.push(root.join("RSDragonwilds").join("Saved").join("Logs"));
                allowed_roots.push(root.join("RSDragonwilds").join("Binaries").join("Win64").join("ue4ss"));
            }
        }
        if let Ok(sources) = db.list_mod_log_sources() {
            for src in sources {
                let p = PathBuf::from(&src.path);
                if p.is_file() {
                    if let Some(parent) = p.parent() {
                        allowed_roots.push(parent.to_path_buf());
                    }
                } else {
                    allowed_roots.push(p);
                }
            }
        }
        crash_parser::delete_crash_log_in_roots(Path::new(&path), &allowed_roots)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
fn list_mod_log_sources(state: State<'_, AppState>) -> AppResult<Vec<ModLogSourceRecord>> {
    state.db.list_mod_log_sources()
}

#[tauri::command]
fn add_mod_log_source(
    state: State<'_, AppState>,
    mod_id: Option<String>,
    mod_name: String,
    label: String,
    path: String,
    notes: String,
) -> AppResult<ModLogSourceRecord> {
    state
        .db
        .add_mod_log_source(mod_id.as_deref(), &mod_name, &label, &path, &notes)
}

#[tauri::command]
fn delete_mod_log_source(state: State<'_, AppState>, source_id: String) -> AppResult<()> {
    state.db.delete_mod_log_source(&source_id)
}

// ---- Dedicated Server Host & Verified Client-Host Sync ----

#[tauri::command]
fn list_server_worlds(state: State<'_, AppState>) -> AppResult<Vec<ServerWorldRecord>> {
    state.db.list_server_worlds()
}

#[tauri::command]
async fn create_quick_server(state: State<'_, AppState>) -> AppResult<ServerWorldRecord> {
    let servers = state.servers.clone();
    let db = state.db.clone();
    let data = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let _guard = servers.exclusive()?;
        quick_server::create(&db, &data)
    }).await.map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
fn create_server_world(
    state: State<'_, AppState>,
    name: String,
    install_dir: String,
    profile_id: Option<String>,
    game_port: u16,
    max_players: u16,
    sync_password: String,
) -> AppResult<ServerWorldRecord> {
    if name.trim().is_empty() || game_port==0 || !(1..=128).contains(&max_players){return Err(AppError::Config("Check server name, port and player limit.".into()))}
    let install_dir=if install_dir.trim().is_empty(){state.data_dir.join("RSDW/Profiles").join(uuid::Uuid::new_v4().to_string()).to_string_lossy().into_owned()}else{install_dir.trim().to_owned()};
    let _guard=state.servers.exclusive()?;
    let folder=Path::new(&install_dir);
    profile_scan::validate_folder(&state.db,folder)?;
    if server_host::server_binary_path(folder).is_file(){
        if profile_id.is_some()||!sync_password.is_empty(){return Err(AppError::Config("Use Link folder for an existing installation. Its mods will stay in place.".into()))}
        let mut linked=profile_scan::profile(folder);
        linked.game_port=game_port;
        linked.max_players=max_players;
        linked.name=name.trim().to_owned();
        if !state.db.link_legacy(&linked)?{return Err(AppError::Config("This installation is already linked.".into()))}
        return state.db.get_server_world(&linked.id)
    }
    state.db.create_server_world(
        &name,
        &install_dir,
        profile_id.as_deref(),
        game_port,
        max_players,
        &sync_password,
    )
}

#[tauri::command]
fn update_server_world(
    state: State<'_, AppState>,
    world: ServerWorldRecord,
) -> AppResult<ServerWorldRecord> {
    let _guard=state.servers.exclusive()?;
    let original=state.db.get_server_world(&world.id)?;
    if state.servers.is_running(&world.id)||world.game_port==0||world.query_port==0||world.rest_api_port==0||!(1..=128).contains(&world.max_players)||world.install_dir!=original.install_dir||world.profile_id!=original.profile_id{
        return Err(AppError::Config("Stop the server and check the profile settings.".into()))
    }
    state.db.update_server_world(&world)
}

#[tauri::command]
fn delete_server_world(state: State<'_, AppState>, world_id: String) -> AppResult<()> {
    let world=state.db.get_server_world(&world_id)?;
    let _guard=state.servers.exclusive()?;
    if state.servers.is_running(&world_id){return Err(AppError::Config("Stop the server before unlinking it.".into()))}
    profile_scan::unlink(&state.db,&world)
}

#[tauri::command]
fn get_server_statuses(state: State<'_, AppState>) -> AppResult<Vec<ServerRuntimeStatus>> {
    let worlds = state.db.list_server_worlds()?;
    Ok(worlds.iter().map(|w| state.servers.status(w)).collect())
}

#[tauri::command]
fn get_server_logs(state: State<'_, AppState>, world_id: String) -> Vec<String> {
    state.servers.get_logs(&world_id)
}

#[tauri::command]
async fn start_server_world(
    app: AppHandle,
    state: State<'_, AppState>,
    world_id: String,
) -> AppResult<ServerRuntimeStatus> {
    let world = state.db.get_server_world(&world_id)?;
    let db=state.db.clone();
    let mgr=state.servers.clone();
    tokio::task::spawn_blocking(move || {
        mgr.start_server(&db, &world, move |ev| {
            let _ = app.emit("server-log", ev);
        })
    }).await.map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
async fn stop_server_world(
    state: State<'_, AppState>,
    world_id: String,
) -> AppResult<ServerRuntimeStatus> {
    let world = state.db.get_server_world(&world_id)?;
    let servers = state.servers.clone();
    tokio::task::spawn_blocking(move || servers.stop_server(&world))
        .await
        .map_err(|e| AppError::Other(format!("Failed to stop dedicated server: {e}")))?
}

#[tauri::command]
async fn install_server_via_steamcmd(
    app: AppHandle,
    state: State<'_, AppState>,
    world_id: String,
) -> AppResult<String> {
    let world = state.db.get_server_world(&world_id)?;
    let _guard=state.servers.exclusive()?;
    let _installing = state.servers.installing(&world.id)?;
    state.servers.require_stopped(&world)?;
    if world.inherited && !server_host::server_binary_path(Path::new(&world.install_dir)).is_file(){return Err(AppError::Config("The linked server folder is unavailable. Reconnect it first.".into()))}
    let app_clone = app.clone();
    let app_events = app.clone();
    let mgr = Arc::clone(&state.servers);
    let mgr_events = Arc::clone(&state.servers);
    let emit_line = move |wid: &str, msg: String| {
        let _ = mgr_events.push_log(wid, &msg);
        let _ = app_events.emit(
            "server-log",
            server_host::ServerLogEvent {
                world_id: wid.to_string(),
                line: msg,
            },
        );
    };
    let gate = state.deployment.clone();
    emit_line(
        &world.id,
        format!(
            "[Sync] Step 1/5: Preparing isolated SteamCMD staging workspace for \"{}\" ({})…",
            world.name, world.install_dir
        ),
    );
    let db = state.db.clone();
    let w = world.clone();
    let staged = tokio::task::spawn_blocking(move || {
        let _lock = gate
            .try_lock()
            .map_err(|_| AppError::Config("Wait for the current mod operation.".into()))?;
        server_storage::prepare(&db, &w)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;
    emit_line(
        &world.id,
        format!(
            "[Sync] Staging directory ready: {}",
            staged.path().display()
        ),
    );
    let result = server_host::install_or_update_server_steamcmd(
        &state.data_dir,
        staged.path(),
        &world.id,
        move |ev| {
            let _ = mgr.push_log(&ev.world_id, &ev.line);
            let _ = app_clone.emit("server-log", ev);
        },
    )
    .await;
    let result = match result {
        Err(e) => Err(e),
        Ok(build_id) => {
            let db = state.db.clone();
            let w = world.clone();
            let servers = state.servers.clone();
            let gate = state.deployment.clone();
            emit_line(
                &world.id,
                format!(
                    "[Sync] Step 5/5: Verified Steam build {build_id}. Applying shared server files to {}…",
                    world.install_dir
                ),
            );
            tokio::task::spawn_blocking(move || {
                servers.require_stopped(&w)?;
                let _lock = gate
                    .try_lock()
                    .map_err(|_| AppError::Config("Wait for the current mod operation.".into()))?;
                server_storage::activate(&db, &w, staged)
            })
            .await
            .map_err(|e| AppError::Other(e.to_string()))?
        }
    };
    let line = match &result {
        Ok(summary) => format!("[Sync] {} is ready. {summary}.", world.name),
        Err(e) => format!("[Sync] Setup stopped. {e} Retry from this profile."),
    };
    state.servers.push_log(&world.id, &line);
    let _ = app.emit("server-log", server_host::ServerLogEvent { world_id, line: line.clone() });
    result.map(|_| line)
}

#[tauri::command]
fn get_sync_host_status(state: State<'_, AppState>) -> AppResult<SyncHostStatus> {
    let settings = state.get_settings()?;
    Ok(state.sync_service.status(&state.db, settings.sync_port))
}

#[tauri::command]
async fn start_sync_host(
    state: State<'_, AppState>,
    sync_port: Option<u16>,
    enable_lan: Option<bool>,
) -> AppResult<SyncHostStatus> {
    let settings = state.get_settings()?;
    let port = sync_port.unwrap_or(settings.sync_port);
    let lan = enable_lan.unwrap_or(settings.lan_discovery_enabled);
    state
        .sync_service
        .start_host(Arc::clone(&state.db), port, lan, state.data_dir.join("staging"))
        .await
}

#[tauri::command]
fn stop_sync_host(state: State<'_, AppState>) -> AppResult<SyncHostStatus> {
    let settings = state.get_settings()?;
    state.sync_service.stop_host();
    Ok(state.sync_service.status(&state.db, settings.sync_port))
}

#[tauri::command]
async fn scan_lan_worlds() -> AppResult<Vec<PublicWorldListing>> {
    sync_service::probe_lan_hosts().await
}

#[tauri::command]
async fn probe_direct_sync_host(endpoint: String) -> AppResult<Vec<PublicWorldListing>> {
    sync_service::probe_direct_host(&endpoint).await
}

#[tauri::command]
async fn sync_world_to_earmarked_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    endpoint: String,
    world_id: String,
    password: String,
    approval: String,
) -> AppResult<SyncResult> {
    let settings = state.get_settings()?;
    let app_clone = app.clone();
    let follow=app.state::<follow::Follow>();
    let _lock=follow.gate.lock().await;
    let result=sync_service::sync_remote_world_to_profile(
        &state.db,
        Path::new(&settings.staging_dir),
        &endpoint,
        &world_id,
        &password,
        settings.active_platform,
        Some(&approval),
        move |ev| {
            let _ = app_clone.emit("sync-progress", ev);
        },
    )
    .await?;
    follow::remember(&state,&follow,&result.profile,settings.active_platform,&password)?;
    Ok(result)
}

fn extract_launch_profile_arg(args: &[String]) -> Option<String> {
    for i in 0..args.len() {
        if args[i] == "--launch-profile" {
            if let Some(pid) = args.get(i + 1) {
                if !pid.trim().is_empty() {
                    return Some(pid.trim().to_string());
                }
            }
        } else if let Some(pid) = args[i].strip_prefix("--launch-profile=") {
            if !pid.trim().is_empty() {
                return Some(pid.trim().to_string());
            }
        }
    }
    None
}

fn forward_cli_args(app: &AppHandle, args: &[String]) {
    studio::forward(app, args);
    for arg in args {
        let lower = arg.to_lowercase();
        if lower.starts_with("nxm://") {
            let _ = app.emit_to("main", "nxm-link", arg.clone());
        } else if lower.starts_with("curseforge://") {
            let _ = app.emit_to("main", "curseforge-link", arg.clone());
        }
    }
    if let Some(pid) = extract_launch_profile_arg(args) {
        let _ = app.emit("launch-profile-request", pid);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    launcher_update::wait_for_exit();
    let mut context = tauri::generate_context!();
    let isolated = std::env::var_os("RSDW_SYNC_DATA_DIR").map(PathBuf::from)
        .filter(|path| path.is_absolute());
    if isolated.is_some() {
        if let Some(main) = context.config_mut().app.windows.iter_mut().find(|window| window.label == "main") {
            main.create = false;
        }
    }
    tauri::Builder::default()
        .manage(live_logs::Reader::default())
        .manage(studio::Studio::default())
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(win) = app.get_window("main") {
                let _ = win.show();
                let _ = win.set_focus();
            }
            forward_cli_args(app, &args);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let data_dir = isolated.clone()
                .unwrap_or_else(|| dirs::data_local_dir().unwrap_or_else(|| PathBuf::from(".")).join("DragonwildsLauncher"));
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("launcher.db");
            let db = Arc::new(Database::open(&db_path)?);
            let servers = Arc::new(ServerManager::new());
            let sync_service = Arc::new(SyncService::new());
            let mcp = Arc::new(sync_mcp::McpServerManager::new());
            let mobile = Arc::new(mobile_companion::MobileCompanionManager::new());
            let cli_args: Vec<String> = std::env::args().collect();
            let pending = extract_launch_profile_arg(&cli_args);
            app.manage(AppState {
                db,
                data_dir,
                servers,
                sync_service,
                mcp,
                mobile,
                deployment: Arc::new(Mutex::new(())),
                pending_launch_profile: Mutex::new(pending),
                discord_presence: Mutex::new(None),
            });

            if let Some(data) = isolated {
                let config = app.config().app.windows.iter().find(|window| window.label == "main")
                    .ok_or("Missing main window configuration")?;
                tauri::WebviewWindowBuilder::from_config(app, config)?
                    .visible(std::env::var_os("RSDW_SYNC_TEST_HIDDEN").is_none())
                    .data_directory(data.join("LauncherWebView")).build()?;
            }
            let _ = app.global_shortcut().on_shortcut("Ctrl+Shift+F2", |app, _, event| {
                if event.state == ShortcutState::Pressed {
                    if let Some(window) = app.get_window("main") {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                        let _ = window.emit("launcher-menu-request", ());
                    }
                }
            });
            app.manage(network::NetworkShare::default());
            network::start(app.handle());
            settings_menu::watch(app.handle().clone());
            power::start(app.handle());
            follow::start(app.handle());
            #[cfg(windows)]
            captures::recorder::start(app.handle());
            #[cfg(windows)]
            captures::session::start(app.handle().clone());
            #[cfg(windows)]
            game_presence::start(app.handle().clone());
            captures::watch(app.handle().clone());
            crash_bundle::watch(app.handle().clone());
            author_automation::start(app.handle().clone());
            sync_mcp::auto_start_if_enabled(app.handle().clone());
            forward_cli_args(app.handle(), &cli_args);
            Ok(())
        })
        .invoke_handler({
            let launcher: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                get_settings,
                privacy_region,
                clean_save::clean_character,
                world_cleanup::world_cleanup,
                save_manifest::import_save_manifest,
                mod_author::build_save_manifest,
                companion::take_integration_opt_in,
                companion::companion_ready,
                companion::companion_status,
                companion::set_companion,
                companion::check_companion_github_update,
                companion::update_companion_from_github,
                #[cfg(windows)]
                captures::session::launch_behavior,
                captures::capture_settings,
                captures::configure_captures,
                captures::list_captures,
                captures::import_captures,
                captures::capture_background,
                captures::save_capture_edit,
                captures::rename_capture,
                captures::remove_capture,
                captures::share_capture,
                read_mod_legal_docs,
                sync_manifest::read_sync_manifest,
                mod_thumbnails::mod_thumbnail_read,
                mod_thumbnails::mod_thumbnail_sync,
                mod_packager::inspect_mod_for_package,
                mod_packager::package_mod_archive,
                author_publish::author_publish_status,
                author_publish::create_github_issue,
                author_publish::author_save_publish_token,
                author_publish::author_list_nexus_mods,
                author_publish::author_list_nexus_mod_files,
                author_publish::author_get_nexus_mod_details,
                author_publish::author_update_nexus_mod_page,
                author_publish::author_list_page_templates,
                author_publish::author_save_page_template,
                author_publish::author_delete_page_template,
                author_publish::author_get_curseforge_mod_details,
                author_publish::author_search_curseforge_mods,
                author_publish::author_list_workspace_links,
                author_publish::author_save_workspace_link,
                author_publish::author_delete_workspace_link,
                author_publish::author_download_gallery_images,
                author_publish::author_list_staged_media,
                author_publish::author_add_staged_media,
                author_publish::author_add_staged_media_bytes,
                author_publish::author_update_staged_media,
                author_publish::author_remove_staged_media,
                author_publish::author_reveal_staged_media_folder,
                author_publish::author_upload_media_to_github,
                author_publish::author_list_nexus_changelogs,
                author_publish::author_add_nexus_changelog,
                author_publish::author_list_nexus_mod_bugs,
                author_publish::author_list_all_nexus_mod_bugs,
                author_publish::author_get_nexus_mod_bug_replies,
                author_publish::author_reply_nexus_mod_bug,
                author_publish::author_update_nexus_mod_bug,
                author_automation::author_get_automations,
                author_automation::author_inspect_github_release,
                author_automation::author_save_github_sync_rule,
                author_automation::author_delete_github_sync_rule,
                author_automation::author_check_github_sync_rule,
                author_automation::author_run_github_sync_rule,
                author_automation::author_save_timed_release,
                author_automation::author_update_timed_release_status,
                author_automation::author_delete_timed_release,
                author_automation::author_run_timed_release_now,
                sync_mcp::mcp_server_status,
                sync_mcp::mcp_server_set_write_mode,
                sync_mcp::mcp_server_set_access_level,
                sync_mcp::mcp_server_set_auto_start,
                sync_mcp::mcp_server_set_tool_enabled,
                sync_mcp::mcp_server_reset_tool_rules,
                sync_mcp::mcp_server_start,
                sync_mcp::mcp_server_stop,
                sync_mcp::mcp_server_rotate_token,
                sync_mcp::sync_ai_gather_context,
                game_config::read_game_settings,
                game_config::save_game_settings,
                game_config::open_game_config_folder,
                game_config::scan_all_keybinds,
                game_config::save_keybind_remap,
                mobile_companion::mobile_bridge_status,
                mobile_companion::mobile_bridge_start,
                mobile_companion::mobile_bridge_stop,
                mobile_companion::mobile_bridge_create_pairing,
                mobile_companion::mobile_bridge_revoke_device,
                mobile_companion::mobile_bridge_list_inbox,
                mobile_companion::mobile_bridge_clear_inbox,
                mobile_companion::mobile_bridge_publish_event,
                author_publish::author_stat_archive_sizes,
                author_publish::author_stage_nexus_upload,
                author_publish::author_publish_nexus,
                author_publish::author_export_nexus_collection,
                author_publish::author_push_nexus_collection,
                author_publish::author_curseforge_game_versions,
                author_publish::author_publish_curseforge,
                author_publish::author_list_github_repos,
                author_publish::author_publish_github,
                author_publish::author_get_youtube_channel,
                author_publish::author_link_youtube_channel,
                author_publish::author_unlink_youtube_channel,
                author_publish::author_poll_mod_boards,
                author_youtube::author_youtube_oauth_status,
                author_youtube::author_youtube_save_oauth_client,
                author_youtube::author_youtube_oauth_connect,
                author_youtube::author_youtube_oauth_disconnect,
                author_youtube::author_youtube_list_my_videos,
                author_youtube::author_youtube_upload_video,
                rssaves::rssaves_status,
                rssaves::rssaves_backup,
                rssaves::rssaves_list_backups,
                rssaves::rssaves_restore_backup,
                rssaves::rssaves_delete_backup,
                rssaves::rssaves_delete_entry,
                rssaves::rssaves_delete_entries,
                set_window_theme_effect,
                get_home_dashboard,
                get_community_notes,
                list_community_note_feeds,
                save_community_note_feeds,
                discord_presence::get_discord_presence,
                discord_presence::save_discord_presence,
                discord_presence::refresh_discord_presence,
                save_settings,
                detect_game_installations,
                check_game_folder,
                finish_setup,
                loader_setup::setup_loaders,
                loader_setup::setup_loader_release,
                loader_setup::check_core_framework_updates,
                loader_setup::install_setup_loader,
                loader_setup::dedicated::server_loaders,
                loader_setup::dedicated::install_server_loader,
                register_nxm_handler,
                register_curseforge_handler,
                download_and_inspect_curseforge_uri,
                check_provider_access,
                save_nexus_api_key,
                save_curseforge_api_key,
                curseforge::catalog::curseforge_categories,
                browser_privacy::browser_privacy,
                browser_privacy::set_provider_session,
                browser_privacy::save_browser_privacy,
                browser_privacy::set_tab_filter,
                browser_privacy::clear_browser_session,
                curseforge_browser::browse_curseforge,
                curseforge_browser::browse_nexus,
                curseforge_browser::browse_kofi,
                curseforge_browser::get_cached_nexus_permissions,
                curseforge_browser::web_downloads,
                curseforge_browser::browse_server_panel,
                curseforge_browser::layout_provider_tab,
                curseforge_browser::provider_tab_action,
                list_profiles,
                create_profile,
                clone_profile_to_store,
                preview_game_import,
                audit_active_mod_directory,
                import_game_as_profile,
                update_profile,
                delete_profile,
                list_all_mods,
                list_profile_mods,
                set_mod_master,
                set_mod_tags,
                set_profile_stores,
                set_profile_mod_enabled,
                mod_lifecycle::remove_profile_mod,
                reorder_profile_mods,
                delete_mod,
                inspect_mod_archive,
                resolve_fomod_selection,
                cancel_mod_inspection,
                commit_mod_install,
                mod_updates::profile_mod_origin,
                curseforge::curseforge_project_for_slug,
                mod_updates::mod_update_info,
                mod_updates::mod_update_files,
                server_install::install_server_mod,
                get_deployment_manifest,
                loader_config::profile_loader_settings,
                get_pak_conflicts,
                switch_and_deploy_profile,
                create_profile_desktop_shortcut,
                shortcut::create_logging_shortcut,
                take_pending_launch_profile,
                purge_to_vanilla,
                launch_active_profile,
                list_save_backups,
                world_manager::save_share::inspect_save_files,
                world_manager::save_share::import_save_pack,
                world_manager::save_share::export_save_pack,
                save_actions::backup_save_file,
                create_save_backup,
                discover_worlds_and_saves,
                read_dedicated_server_ini,
                write_dedicated_server_ini,
                convert_wgs_to_sav,
                convert_sav_to_wgs,
                copy_sav_world,
                inspect_save_play_type,
                convert_save_play_type,
                restore_save_backup,
                delete_save_backup,
                estimate_vanilla_backup,
                list_vanilla_backups,
                create_vanilla_backup,
                restore_vanilla_backup,
                delete_vanilla_backup,
                set_steam_update_lock,
                get_offline_ini_preset,
                list_nexus_categories,
                search_nexus_mods,
                search_mods_by_author,
                get_nexus_mod_files,
                get_nexus_mod_detail,
                get_mod_changelogs,
                preview_nexus_file_contents,
                endorse_mod,
                endorse_nexus_mod_direct,
                get_nexus_user_endorsements,
                author_publish::star_github_repo,
                author_publish::check_github_repo_starred,
                author_publish::search_external_images,
                set_mod_endorse_status,
                parse_nxm_url,
                preflight_mod_download,
                stage_archive_for_manual,
                download_and_inspect_nxm,
                download_browser_file,
                list_nexus_downloads,
                open_downloads_folder,
                discover_crashes,
                live_logs::detect::detect_mod_logs,
                github_mods::search_mod_repos,
                github_mods::github_mod_release,
                github_mods::download_github_mod,
                github_mods::github_tool_identity,
                launcher_update::launcher_update_check,
                launcher_update::launcher_update_install,
                live_logs::open_runtime_log,
                live_logs::read_runtime_log,
                live_logs::runtime_config,
                local_console::local_console_status,
                local_console::local_console_send,
                local_console::show_ue4ss_console,
                crash_bundle::export_crash_bundle,
                crash_bundle::viewer::export_log_report,
            crash_assistant::prepare_review,
            crash_assistant::export_review,
            crash_assistant::review_key,
            crash_assistant::send_review,
            crash_assistant::chat::support_chat,
            crash_assistant::chat::support_chat_ex,
            crash_assistant::chat::read_ai_attachment_file,
            crash_assistant::chat::local_chat_models,
            crash_assistant::chat::provider_chat_models,
            ai_images::ai_image_models,
            ai_images::ai_image_generate,
            ai_images::ai_image_list_history,
            ai_images::ai_image_save_file,
            ai_images::ai_image_read_preview,
            ai_images::ai_image_delete,
            ai_images::ai_image_open_folder,
            crash_assistant::chat::list_ai_shared_files,
            crash_assistant::chat::open_ai_shared_folder,
            crash_assistant::chat::import_ai_shared_files,
            crash_assistant::chat::save_ai_shared_note,
            crash_assistant::chat::delete_ai_shared_file,
            crash_assistant::chat::list_ai_chat_sessions,
            crash_assistant::chat::save_ai_chat_session,
            crash_assistant::chat::delete_ai_chat_session,
                analyze_crash,
                inspect_shared_crash,
                analyze_pasted_crash,
                get_verified_author_identity,
                match_mod_version,
                fingerprint::fingerprint_mod,
                fingerprint::fingerprint_installed_mod,
                fingerprint::save_trace::save_fingerprints,
                archive_crash_to_profile,
                delete_crash_log,
                list_mod_log_sources,
                add_mod_log_source,
                delete_mod_log_source,
                list_server_worlds,
                profile_scan::find_server_profiles,
                profile_scan::server_inventory,
                server_roles::set_server_loader_role,
                server_storage::server_storage,
                server_mods::manage_server_mod,
                server_mods::reorder_server_mods,
                migration::manager_import,
                fetch_nexus_collection,
                builder::fomod_builder,
                builder::cancel_builder_read,
                builder_updates::builder_versions,
                builder_updates::builder_releases,
                builder_updates::builder_download,
                studio::take_builder_project,
                create_server_world,
                create_quick_server,
                clean_save::builder::build_character,
                clean_save::builder::character_records,
                record_icons::record_icon_status,
                record_icons::record_icon,
                record_icons::download_record_icons,
                record_icons::pause_record_icons,
                installed::installed_mods,
                installed::reorder_installed,
                installed::toggle_installed,
                installed::install_direct,
                installed::update_candidates,
                installed::uninstall_installed,
                installed::uninstall_installed_bundle,
                mod_archives::archive_mod_version,
                mod_archives::list_mod_version_archives,
                mod_archives::restore_mod_version_archive,
                mod_archives::delete_mod_version_archive,
                install_manifest::list_trashed_manifests,
                install_manifest::delete_trashed_manifest,
                install_manifest::empty_manifest_trash,
                install_manifest::open_manifest_trash_folder,
                installed::launch_installed,
                host_rules::host_settings,
                host_rules::inspect_host_world,
                host_rules::save_host_settings,
                update_server_world,
                delete_server_world,
                get_server_statuses,
                get_server_logs,
                start_server_world,
                stop_server_world,
                install_server_via_steamcmd,
                network::publish::profile_token,
                network::publish::publish_candidates,
                network::publish::publish_mod,
                network::push_followed_lan,
                network::network_status,
                profile_links::migrate_server_profile,
                network::network_rooms,
                network::verify_room,
                network::join_lan_room,
                network::deploy_network_server,
                network::network_control,
                network::network_invite,
                get_sync_host_status,
                follow::follow_status,
                follow::follow_control,
                power::server_power,
                start_sync_host,
                stop_sync_host,
                scan_lan_worlds,
                settings_menu::installed_panels,
                settings_menu::save_panel_settings,
                settings_menu::open_installed_panel,
                settings_menu::broadcast_panel,
                sync_service::discover_server_panels,
                sync_service::advertise_server_panel,
                probe_direct_sync_host,
                host_rules::world_shelf,
                network::personal::personal_sync,
                game_presence::get_running_game_pid,
                crash_bundle::get_help_environment,
                sync_profile::get_sync_profile,
                sync_profile::save_sync_profile_meta,
                sync_profile::upsert_sync_profile_account,
                sync_profile::remove_sync_profile_account,
                sync_profile::get_cross_store_links,
                sync_profile::save_cross_store_links,
                mod_audit::run_mod_audit,
                mod_audit::inspect_mod_audit_side,
                mod_audit::compare_mod_descriptions,
                mod_audit::export_mod_audit_report,
                rsdw_archive::rsdw_archive_catalog_status,
                rsdw_archive::sync_rsdw_archive_catalog,
                sync_profile::export_sync_profile,
                sync_profile::import_sync_profile,
                sync_profile::list_removable_usb_drives,
                sync_profile::list_backup_locations,
                sync_profile::add_backup_location,
                sync_profile::remove_backup_location,
                sync_profile::write_usb_profile_key,
                sync_profile::write_backup_to_path,
                sync_profile::read_usb_profile_key,
                sync_profile::restore_sync_key_backup,
                server_security::get_server_security,
                server_security::save_server_security_policy,
                server_security::ban_server_client,
                server_security::unban_server_client,
                sync_service::preview_world_sync,
                sync_world_to_earmarked_profile,
            ];
            // Never dispatch launcher commands on behalf of a mod site or a LAN page.
            move |request| request.message.webview().label() == "main" && launcher(request)
        })
        .build(context)
        .expect("error while building Dragonwilds: Sync")
        .run(|app, event| {
            #[cfg(windows)]
            if let tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } = &event {
                // A hidden HUD must never keep the launcher running after the main window closes.
                if label == "main" { app.exit(0); }
            }
            #[cfg(windows)]
            if let tauri::RunEvent::ExitRequested { ref api, .. } = event {
                if captures::recorder::finishing() {
                    api.prevent_exit();
                    let handle = app.clone();
                    std::thread::spawn(move || {
                        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
                        while captures::recorder::finishing()
                            && std::time::Instant::now() < deadline
                        {
                            std::thread::sleep(std::time::Duration::from_millis(100));
                        }
                        handle.exit(0);
                    });
                }
            }
            #[cfg(windows)]
            if matches!(event, tauri::RunEvent::Ready) {
                let state = app.state::<AppState>();
                launcher_update::cleanup(state.db.clone(), state.data_dir.clone());
            }
            if matches!(event, tauri::RunEvent::Exit) {
                let state = app.state::<AppState>();
                state.sync_service.stop_host();
                state.servers.stop_all();
                if let Ok(mut presence) = state.discord_presence.lock() {
                    *presence = None;
                };
            }
        });
}
