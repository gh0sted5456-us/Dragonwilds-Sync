//! Author Mod Management & Direct Publishing backend.
//!
//! Supports official author APIs for:
//! - **Nexus Mods v3** (`https://api.nexusmods.com/v3`): list authored/team mods,
//!   list mod file slots, chunked multipart S3 uploads, create new file versions
//!   (`POST /mod-files/{id}/versions`), create new file slots (`POST /mod-files`),
//!   and append changelogs (`POST /mods/{id}/changelogs`).
//! - **CurseForge Author Upload API** (`https://runescape-dragonwilds.curseforge.com/api`):
//!   list Dragonwilds game versions and upload archives (`POST /api/projects/{id}/upload-file`).
//! - **GitHub Releases API** (`https://api.github.com` / `https://uploads.github.com`):
//!   list owned/collaborator repositories, create releases, and upload archive + SHA-256 assets.

use crate::{nexus, AppError, AppResult};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    sync::OnceLock,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex as AsyncMutex;

const NEXUS_V3_BASE: &str = "https://api.nexusmods.com/v3";
const NEXUS_GQL_URL: &str = "https://api.nexusmods.com/v2/graphql";
const CURSEFORGE_UPLOAD_BASE: &str = "https://runescape-dragonwilds.curseforge.com/api";
const GITHUB_API_BASE: &str = "https://api.github.com";
const GITHUB_UPLOAD_BASE: &str = "https://uploads.github.com";

const NEXUS_MIN_GAP_MS: u64 = 380;
const TEAM_MODS_TTL_SECS: u64 = 180;
const MOD_DETAILS_TTL_SECS: u64 = 300;

struct NexusPacerState {
    last_request: Option<Instant>,
    cooldown_until: Option<Instant>,
}

static NEXUS_PACER: OnceLock<AsyncMutex<NexusPacerState>> = OnceLock::new();
static TEAM_MODS_CACHE: OnceLock<AsyncMutex<HashMap<bool, (Instant, Vec<AuthorNexusMod>)>>> =
    OnceLock::new();
static MOD_DETAILS_CACHE: OnceLock<AsyncMutex<HashMap<String, (Instant, AuthorNexusModDetails)>>> =
    OnceLock::new();

async fn nexus_wait_turn() -> AppResult<()> {
    let lock = NEXUS_PACER.get_or_init(|| {
        AsyncMutex::new(NexusPacerState {
            last_request: None,
            cooldown_until: None,
        })
    });
    let mut guard = lock.lock().await;
    let now = Instant::now();
    if let Some(until) = guard.cooldown_until {
        if until > now {
            let secs = (until - now).as_secs().max(1);
            if secs <= 5 {
                tokio::time::sleep(until - now).await;
            } else {
                return Err(AppError::Nexus(format!(
                    "Nexus Mods rate limit cooling down ({secs}s remaining). Please wait a moment and try again."
                )));
            }
        }
        guard.cooldown_until = None;
    }
    if let Some(last) = guard.last_request {
        let gap = Duration::from_millis(NEXUS_MIN_GAP_MS);
        let elapsed = last.elapsed();
        if elapsed < gap {
            tokio::time::sleep(gap - elapsed).await;
        }
    }
    guard.last_request = Some(Instant::now());
    Ok(())
}

async fn nexus_note_rate_limit(retry_after_secs: u64) {
    let lock = NEXUS_PACER.get_or_init(|| {
        AsyncMutex::new(NexusPacerState {
            last_request: None,
            cooldown_until: None,
        })
    });
    let mut guard = lock.lock().await;
    guard.cooldown_until = Some(Instant::now() + Duration::from_secs(retry_after_secs.clamp(3, 60)));
}

async fn nexus_get_paced(
    client: &reqwest::Client,
    url: &str,
    api_key: &str,
    err_prefix: &str,
) -> AppResult<(reqwest::StatusCode, String)> {
    for attempt in 0..2u8 {
        nexus_wait_turn().await?;
        let resp = client
            .get(url)
            .header("apikey", api_key)
            .header("accept", "application/json")
            .send()
            .await
            .map_err(|e| AppError::Nexus(format!("{err_prefix}: {}", e.without_url())))?;
        let status = resp.status();
        let retry_after = resp
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(5);
        let body = resp.text().await.unwrap_or_default();
        if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
            nexus_note_rate_limit(retry_after).await;
            if attempt == 0 && retry_after <= 4 {
                tokio::time::sleep(Duration::from_secs(retry_after.max(1))).await;
                continue;
            }
            return Err(AppError::Nexus(format!(
                "Nexus Mods rate limit reached (HTTP 429). Cooling down for {}s — cached data stays available.",
                retry_after.clamp(3, 60)
            )));
        }
        return Ok((status, body));
    }
    Err(AppError::Nexus("Nexus Mods rate limit reached (HTTP 429).".into()))
}

const KEYRING_SERVICE: &str = "dragonwilds-sync";
const CF_AUTHOR_KEY_USER: &str = "curseforge_author_token";
pub(crate) const GH_AUTHOR_KEY_USER: &str = "github_author_token";
const MAX_NEXUS_DESCRIPTION_LEN: usize = 255;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorPublishProgressEvent {
    pub provider: String,
    pub stage: String,
    pub detail: String,
    pub current: u64,
    pub total: u64,
    #[serde(default)]
    pub file_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorPublishStatus {
    pub nexus_configured: bool,
    pub nexus_username: Option<String>,
    pub curseforge_core_configured: bool,
    pub curseforge_author_configured: bool,
    pub github_configured: bool,
    pub github_username: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorCurseForgeModDetails {
    pub project_id: i64,
    pub slug: String,
    pub name: String,
    pub summary: String,
    pub description_html: String,
    pub author: String,
    pub downloads: i64,
    pub logo_url: Option<String>,
    pub screenshots: Vec<AuthorNexusGalleryImage>,
    pub page_url: String,
    pub console_url: String,
    pub edit_description_url: String,
    pub files_url: String,
    pub images_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorNexusChangelog {
    pub version: String,
    pub entries: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorNexusModBug {
    pub id: String,
    #[serde(default)]
    pub mod_v3_id: String,
    #[serde(default)]
    pub mod_name: String,
    #[serde(default)]
    pub mod_id: Option<i64>,
    pub title: String,
    pub description: String,
    pub status: String,
    pub priority: String,
    pub is_private: bool,
    pub is_locked: bool,
    pub reporter: String,
    #[serde(default)]
    pub downloaded_version: Option<String>,
    pub fixed_version: Option<String>,
    pub reply_count: i64,
    pub created_at: String,
    #[serde(default)]
    pub last_activity_at: String,
    #[serde(default)]
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorNexusModBugReply {
    pub id: String,
    pub author: String,
    pub content: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorWorkspaceLink {
    pub id: String,
    pub display_name: String,
    pub nexus_v3_id: Option<String>,
    pub nexus_mod_id: Option<i64>,
    pub nexus_domain: Option<String>,
    pub curseforge_project_id: Option<i64>,
    pub curseforge_slug: Option<String>,
    pub github_repo: Option<String>,
    pub local_mod_id: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorNexusMod {
    pub v3_id: String,
    pub game_scoped_id: String,
    pub mod_id: i64,
    pub name: String,
    pub game_domain: String,
    pub game_name: String,
    pub thumbnail_url: Option<String>,
    pub status: String,
    pub affiliation: String,
    pub open_bug_count: i64,
    #[serde(default)]
    pub category_name: Option<String>,
    #[serde(default)]
    pub downloads: i64,
    #[serde(default)]
    pub unique_downloads: i64,
    #[serde(default)]
    pub endorsements: i64,
    #[serde(default)]
    pub views: i64,
    #[serde(default)]
    pub comment_count: i64,
    #[serde(default)]
    pub file_count: i64,
    #[serde(default)]
    pub quarantined_file_count: i64,
    #[serde(default)]
    pub pending_media_count: i64,
    #[serde(default)]
    pub updated_at: String,
    pub page_url: String,
    pub edit_url: String,
    pub images_url: String,
    pub files_url: String,
    pub permissions_url: String,
    pub bugs_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorNexusGalleryImage {
    pub id: String,
    pub title: String,
    pub url: String,
    pub thumbnail_url: String,
    pub large_thumbnail_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorStagedMedia {
    pub id: String,
    pub filename: String,
    pub title: String,
    pub mime: String,
    pub size_bytes: u64,
    pub is_gif: bool,
    pub local_path: String,
    pub hosted_url: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorNexusModDetails {
    pub v3_id: String,
    pub game_scoped_id: String,
    pub mod_id: i64,
    pub game_domain: String,
    pub name: String,
    pub summary: String,
    pub description: String,
    pub version: String,
    pub author: String,
    pub status: String,
    pub category_name: Option<String>,
    pub downloads: i64,
    pub unique_downloads: i64,
    pub endorsements: i64,
    pub views: i64,
    pub primary_image: Option<AuthorNexusGalleryImage>,
    pub gallery_images: Vec<AuthorNexusGalleryImage>,
    pub page_url: String,
    pub edit_url: String,
    pub images_url: String,
    pub files_url: String,
    pub permissions_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusPageUpdateRequest {
    pub v3_mod_id: Option<String>,
    pub game_scoped_mod_id: Option<i64>,
    pub game_domain: Option<String>,
    /// Mod title / display name (leave None to keep unchanged).
    #[serde(default)]
    pub name: Option<String>,
    /// Short mod summary shown on tiles & top of page (leave None to keep unchanged).
    pub summary: Option<String>,
    /// Full BBCode mod description (leave None to keep unchanged).
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorPageTemplate {
    pub id: String,
    pub name: String,
    pub category: String,
    /// "bbcode" | "markdown" | "html"
    pub format: String,
    pub summary_template: String,
    pub body_template: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorNexusFileSlot {
    pub id: String,
    pub name: String,
    pub is_active: bool,
    pub last_file_uploaded_at: Option<String>,
    pub versions_count: i64,
    pub archived_count: i64,
    pub removed_count: i64,
    /// Normalized lifecycle state: "active" | "old" | "archived" | "removed"
    #[serde(default = "default_slot_status")]
    pub slot_status: String,
    /// Authoritative Nexus category: "main" | "optional" | "miscellaneous" | "update" | "old" | "archived" | "removed"
    #[serde(default)]
    pub category: Option<String>,
    /// Latest known version string for this slot (from Nexus v1/GraphQL/v3)
    #[serde(default)]
    pub latest_version: Option<String>,
    /// Number of non-archived, non-removed versions currently in this slot
    #[serde(default)]
    pub active_versions_count: i64,
    /// True if this slot's live file is the Primary Mod Manager download on Nexus
    #[serde(default)]
    pub is_primary: bool,
    /// Exact archive filename of the latest file in this slot (e.g. RuneSchema-Core-1.0.7.2-Vortex.zip)
    #[serde(default)]
    pub latest_file_name: Option<String>,
    /// Authoritative numeric Nexus file_id of the live version in this slot
    #[serde(default)]
    pub live_file_id: Option<i64>,
    /// File size in bytes of the latest version in this slot (from Nexus v1/GraphQL/v3)
    #[serde(default)]
    pub size_bytes: Option<u64>,
}

fn default_slot_status() -> String {
    "active".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorCurseForgeVersion {
    pub id: i64,
    pub name: String,
    pub slug: String,
    pub game_version_type_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorGitHubRepo {
    pub full_name: String,
    pub name: String,
    pub private: bool,
    pub html_url: String,
    pub description: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusPublishRequest {
    /// Nexus v3 global mod ID (or leave empty and provide `game_scoped_mod_id` to auto-resolve).
    pub v3_mod_id: Option<String>,
    /// Numeric game-scoped mod ID (e.g. 1100 from nexusmods.com/runescapedragonwilds/mods/1100).
    pub game_scoped_mod_id: Option<i64>,
    /// Target v3 mod file slot ID when updating an existing file (`None` = create brand-new file slot).
    pub file_id: Option<String>,
    pub archive_path: String,
    pub display_name: String,
    pub version: String,
    /// "main" | "optional" | "miscellaneous"
    pub category: String,
    pub description: Option<String>,
    pub changelog: Option<String>,
    #[serde(default)]
    pub archive_existing_version: bool,
    #[serde(default)]
    pub update_mod_version: bool,
    #[serde(default)]
    pub primary_mod_manager_download: bool,
    #[serde(default = "default_true")]
    pub allow_mod_manager_download: bool,
    #[serde(default)]
    pub show_requirements_pop_up: bool,
    /// Optional pre-staged Nexus v3 upload ID from `author_stage_nexus_upload`.
    /// When present and still `available`, skips multipart upload & publishes immediately.
    #[serde(default)]
    pub staged_upload_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorStagedNexusUpload {
    pub upload_id: String,
    pub filename: String,
    pub size_bytes: u64,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurseForgePublishRequest {
    pub project_id: i64,
    pub archive_path: String,
    pub display_name: String,
    pub changelog: String,
    /// "markdown" | "html" | "text"
    pub changelog_type: String,
    /// "release" | "beta" | "alpha"
    pub release_type: String,
    #[serde(default)]
    pub game_versions: Vec<i64>,
    #[serde(default)]
    pub is_marked_for_manual_release: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPublishRequest {
    pub repo: String,
    pub tag_name: String,
    pub release_name: String,
    pub body: String,
    pub archive_path: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub prerelease: bool,
    #[serde(default = "default_true")]
    pub upload_sha256: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorPublishResult {
    pub provider: String,
    pub id: String,
    pub url: String,
    pub message: String,
}

pub(crate) fn build_client(timeout_secs: u64) -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(timeout_secs))
        .user_agent(format!("Dragonwilds-Sync/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| AppError::Other(format!("Failed initializing HTTP client: {e}")))
}

pub(crate) fn read_keyring_secret(user: &str) -> Option<String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, user).ok()?;
    entry
        .get_password()
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn save_keyring_secret(user: &str, value: &str) -> AppResult<()> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, user)
        .map_err(|e| AppError::Other(format!("Keyring error: {e}")))?;
    let trimmed = value.trim();
    if trimmed.is_empty() {
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(AppError::Other(format!("Could not remove token: {e}"))),
        }
    } else {
        entry
            .set_password(trimmed)
            .map_err(|e| AppError::Other(format!("Could not save token: {e}")))
    }
}

fn validate_archive_path(raw: &str) -> AppResult<(std::path::PathBuf, String, u64)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Config("Choose a packaged mod archive (.zip, .7z, or .rar) first.".into()));
    }
    let path = Path::new(trimmed);
    let md = std::fs::symlink_metadata(path).map_err(|_| {
        AppError::NotFound(format!("Archive file not found: {trimmed}"))
    })?;
    if md.file_type().is_symlink() || !md.is_file() {
        return Err(AppError::Config("Choose a regular archive file (symlinks are not allowed).".into()));
    }
    let size = md.len();
    if size == 0 {
        return Err(AppError::Config("Selected archive file is empty.".into()));
    }
    let filename = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| AppError::Config("Invalid archive filename.".into()))?
        .to_string();
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "zip" | "7z" | "rar") {
        return Err(AppError::Config(
            "Only .zip, .7z, or .rar mod archives can be published.".into(),
        ));
    }
    Ok((path.to_path_buf(), filename, size))
}

fn validate_nexus_inputs(req: &NexusPublishRequest) -> AppResult<String> {
    if req.display_name.trim().is_empty() {
        return Err(AppError::Config("Enter a file display name.".into()));
    }
    if req.version.trim().is_empty() {
        return Err(AppError::Config("Enter a version string (e.g. 1.0.0).".into()));
    }
    let category = match req.category.trim().to_ascii_lowercase().as_str() {
        "main" => "main".to_string(),
        "optional" => "optional".to_string(),
        "miscellaneous" | "misc" => "miscellaneous".to_string(),
        other => {
            return Err(AppError::Config(format!(
                "Invalid Nexus v3 category '{other}'. Use main, optional, or miscellaneous."
            )));
        }
    };
    if req.primary_mod_manager_download && category != "main" {
        return Err(AppError::Config(
            "Primary Mod Manager Download can only be enabled for Main files on Nexus Mods.".into(),
        ));
    }
    if let Some(ref desc) = req.description {
        let len = desc.trim().chars().count();
        if len > MAX_NEXUS_DESCRIPTION_LEN {
            return Err(AppError::Config(format!(
                "Nexus file description is {len} characters; Nexus v3 allows at most {MAX_NEXUS_DESCRIPTION_LEN} characters."
            )));
        }
    }
    if req
        .v3_mod_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_none()
        && req.game_scoped_mod_id.filter(|id| *id > 0).is_none()
        && req
            .file_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none()
    {
        return Err(AppError::Config(
            "Select a Nexus mod (or enter a Nexus Mod ID) first.".into(),
        ));
    }
    Ok(category)
}

fn build_complete_multipart_xml(parts: &[(usize, String)]) -> String {
    let mut xml = String::from("<CompleteMultipartUpload>\n");
    for (num, etag) in parts {
        let clean_etag = etag.replace(['"', '<', '>', '&'], "");
        xml.push_str(&format!(
            "  <Part>\n    <PartNumber>{num}</PartNumber>\n    <ETag>{clean_etag}</ETag>\n  </Part>\n"
        ));
    }
    xml.push_str("</CompleteMultipartUpload>");
    xml
}

fn build_curseforge_metadata_json(req: &CurseForgePublishRequest) -> AppResult<serde_json::Value> {
    let changelog_type = match req.changelog_type.trim().to_ascii_lowercase().as_str() {
        "markdown" | "md" => "markdown",
        "html" => "html",
        _ => "text",
    };
    let release_type = match req.release_type.trim().to_ascii_lowercase().as_str() {
        "alpha" => "alpha",
        "beta" => "beta",
        _ => "release",
    };
    if req.project_id <= 0 {
        return Err(AppError::Config("Enter a valid positive CurseForge Project ID.".into()));
    }
    let mut obj = serde_json::Map::new();
    obj.insert("changelog".into(), serde_json::json!(req.changelog.trim()));
    obj.insert("changelogType".into(), serde_json::json!(changelog_type));
    obj.insert("releaseType".into(), serde_json::json!(release_type));
    if !req.display_name.trim().is_empty() {
        obj.insert("displayName".into(), serde_json::json!(req.display_name.trim()));
    }
    if !req.game_versions.is_empty() {
        obj.insert("gameVersions".into(), serde_json::json!(req.game_versions));
    }
    if req.is_marked_for_manual_release {
        obj.insert("isMarkedForManualRelease".into(), serde_json::json!(true));
    }
    Ok(serde_json::Value::Object(obj))
}

fn emit_progress_file(
    app: &AppHandle,
    provider: &str,
    stage: &str,
    detail: impl Into<String>,
    current: u64,
    total: u64,
    file_name: Option<&str>,
) {
    let _ = app.emit_to(
        "main",
        "author-publish-progress",
        AuthorPublishProgressEvent {
            provider: provider.to_string(),
            stage: stage.to_string(),
            detail: detail.into(),
            current,
            total,
            file_name: file_name.map(str::to_string),
        },
    );
}

fn emit_progress(app: &AppHandle, provider: &str, stage: &str, detail: impl Into<String>, current: u64, total: u64) {
    emit_progress_file(app, provider, stage, detail, current, total, None);
}

#[tauri::command]
pub fn author_stat_archive_sizes(paths: Vec<String>) -> Vec<Option<u64>> {
    paths
        .into_iter()
        .map(|p| {
            let trimmed = p.trim();
            if trimmed.is_empty() {
                return None;
            }
            std::fs::metadata(trimmed)
                .ok()
                .filter(|m| m.is_file())
                .map(|m| m.len())
        })
        .collect()
}

fn parse_nexus_error(status: reqwest::StatusCode, body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(detail) = v.get("detail").and_then(|x| x.as_str()) {
            return format!("Nexus Mods (HTTP {status}): {detail}");
        }
        if let Some(title) = v.get("title").and_then(|x| x.as_str()) {
            return format!("Nexus Mods (HTTP {status}): {title}");
        }
        if let Some(msg) = v.get("message").and_then(|x| x.as_str()) {
            return format!("Nexus Mods (HTTP {status}): {msg}");
        }
    }
    let snippet: String = body.trim().chars().take(240).collect();
    if snippet.is_empty() {
        format!("Nexus Mods request failed (HTTP {status}).")
    } else {
        format!("Nexus Mods (HTTP {status}): {snippet}")
    }
}

async fn resolve_nexus_v3_mod_id(
    client: &reqwest::Client,
    api_key: &str,
    game_scoped_id: i64,
) -> AppResult<(String, String)> {
    let url = format!(
        "{NEXUS_V3_BASE}/games/{}/mods/{game_scoped_id}",
        nexus::NEXUS_GAME_DOMAIN
    );
    let resp = client
        .get(&url)
        .header("apikey", api_key)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Could not reach Nexus v3 API: {}", e.without_url())))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::Nexus(parse_nexus_error(status, &body)));
    }
    let val: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| AppError::Nexus("Unreadable Nexus v3 mod lookup response.".into()))?;
    let data = val.get("data").unwrap_or(&val);
    let id = data
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or_else(|| data.get("id").and_then(|v| v.as_i64()).map(|n| n.to_string()))
        .ok_or_else(|| AppError::Nexus("Nexus v3 response did not include a mod ID.".into()))?;
    let name = data
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Nexus Mod")
        .to_string();
    Ok((id, name))
}

#[tauri::command]
pub async fn author_publish_status(
    state: tauri::State<'_, crate::AppState>,
) -> AppResult<AuthorPublishStatus> {
    let nexus_configured = nexus::get_api_key().is_some();
    let nexus_username = state
        .db
        .get_setting("verified_nexus_username")
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let curseforge_core_configured = crate::curseforge::get_curseforge_api_key().is_some();
    let curseforge_author_configured = read_keyring_secret(CF_AUTHOR_KEY_USER).is_some();
    let github_token = read_keyring_secret(GH_AUTHOR_KEY_USER);
    let github_configured = github_token.is_some();
    let github_username = state
        .db
        .get_setting("verified_github_username")
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    Ok(AuthorPublishStatus {
        nexus_configured,
        nexus_username,
        curseforge_core_configured,
        curseforge_author_configured,
        github_configured,
        github_username,
    })
}

fn validate_github_repo_slug(raw: &str) -> AppResult<String> {
    let trimmed = raw
        .trim()
        .trim_start_matches("https://github.com/")
        .trim_start_matches("http://github.com/")
        .trim_end_matches(".git")
        .trim_matches('/');
    let mut parts = trimmed.split('/');
    let owner = parts.next().unwrap_or("");
    let repo = parts.next().unwrap_or("");
    if owner.is_empty()
        || repo.is_empty()
        || parts.next().is_some()
        || !owner
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        || !repo
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(AppError::Config(
            "Invalid GitHub repository slug (expected owner/repo).".into(),
        ));
    }
    Ok(format!("{owner}/{repo}"))
}

#[tauri::command]
pub async fn check_github_repo_starred(repo: String) -> AppResult<bool> {
    let slug = validate_github_repo_slug(&repo)?;
    let Some(token) = read_keyring_secret(GH_AUTHOR_KEY_USER) else {
        return Ok(false);
    };
    let client = reqwest::Client::builder()
        .user_agent("Dragonwilds-Sync")
        .https_only(true)
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let resp = client
        .get(format!("https://api.github.com/user/starred/{slug}"))
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(resp.status().as_u16() == 204)
}

#[tauri::command]
pub async fn star_github_repo(repo: String) -> AppResult<String> {
    let slug = validate_github_repo_slug(&repo)?;
    let token = read_keyring_secret(GH_AUTHOR_KEY_USER).ok_or_else(|| {
        AppError::Config(
            "Connect your GitHub Personal Access Token in Profile & Accounts to star repositories directly from Sync."
                .into(),
        )
    })?;
    let client = reqwest::Client::builder()
        .user_agent("Dragonwilds-Sync")
        .https_only(true)
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let resp = client
        .put(format!("https://api.github.com/user/starred/{slug}"))
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .header("Content-Length", "0")
        .send()
        .await
        .map_err(|e| AppError::Other(e.to_string()))?;
    if resp.status().as_u16() == 204 || resp.status().is_success() {
        Ok(format!("Starred {slug} on GitHub!"))
    } else {
        let code = resp.status();
        let body = resp.text().await.unwrap_or_default();
        Err(AppError::Other(format!(
            "Could not star {slug} (HTTP {code}). Ensure your GitHub token has public_repo or repo scope. {body}"
        )))
    }
}

#[tauri::command]
pub async fn author_save_publish_token(
    state: tauri::State<'_, crate::AppState>,
    provider: String,
    token: String,
) -> AppResult<AuthorPublishStatus> {
    let trimmed = token.trim();
    match provider.trim().to_ascii_lowercase().as_str() {
        "curseforge_author" | "curseforge" => {
            if !trimmed.is_empty() {
                // Verify token works against Dragonwilds CurseForge versions endpoint (best-effort; allow saving if endpoint returns 200)
                let client = build_client(15)?;
                let resp = client
                    .get(format!("{CURSEFORGE_UPLOAD_BASE}/game/versions"))
                    .header("X-Api-Token", trimmed)
                    .send()
                    .await
                    .map_err(|e| {
                        AppError::CurseForge(format!(
                            "Could not verify CurseForge Author token: {}",
                            e.without_url()
                        ))
                    })?;
                if matches!(resp.status().as_u16(), 401 | 403) {
                    return Err(AppError::CurseForge(
                        "CurseForge rejected this Author API token. Generate one under authors.curseforge.com → API Tokens."
                            .into(),
                    ));
                }
            }
            save_keyring_secret(CF_AUTHOR_KEY_USER, trimmed)?;
        }
        "github" => {
            if trimmed.is_empty() {
                save_keyring_secret(GH_AUTHOR_KEY_USER, "")?;
                let _ = state.db.set_setting("verified_github_username", "");
            } else {
                let client = build_client(15)?;
                let resp = client
                    .get(format!("{GITHUB_API_BASE}/user"))
                    .header("Authorization", format!("Bearer {trimmed}"))
                    .header("Accept", "application/vnd.github+json")
                    .header("X-GitHub-Api-Version", "2022-11-28")
                    .send()
                    .await
                    .map_err(|e| {
                        AppError::Other(format!(
                            "Could not verify GitHub token: {}",
                            e.without_url()
                        ))
                    })?;
                if !resp.status().is_success() {
                    return Err(AppError::Config(format!(
                        "GitHub rejected this Personal Access Token (HTTP {}). Ensure it has 'repo' or Contents write permission.",
                        resp.status()
                    )));
                }
                let payload: serde_json::Value = resp.json().await.unwrap_or_default();
                let login = payload
                    .get("login")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                save_keyring_secret(GH_AUTHOR_KEY_USER, trimmed)?;
                if let Some(ref user) = login {
                    let _ = state.db.set_setting("verified_github_username", user);
                }
            }
        }
        other => {
            return Err(AppError::Config(format!("Unknown publish provider: {other}")));
        }
    }
    author_publish_status(state).await
}

#[tauri::command]
pub async fn author_list_nexus_mods(
    only_dragonwilds: Option<bool>,
    force_refresh: Option<bool>,
) -> AppResult<Vec<AuthorNexusMod>> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Settings → Accounts first.".into())
    })?;
    let filter_dw = only_dragonwilds.unwrap_or(true);
    let cache_lock = TEAM_MODS_CACHE.get_or_init(|| AsyncMutex::new(HashMap::new()));
    if !force_refresh.unwrap_or(false) {
        let guard = cache_lock.lock().await;
        if let Some((at, cached)) = guard.get(&filter_dw) {
            if at.elapsed() < Duration::from_secs(TEAM_MODS_TTL_SECS) {
                return Ok(cached.clone());
            }
        }
    }

    let client = build_client(25)?;
    let mut out = Vec::new();

    for page in 1..=6u32 {
        let url = format!("{NEXUS_V3_BASE}/team-mods?page={page}&page_size=50");
        let (status, body) = nexus_get_paced(
            &client,
            &url,
            &api_key,
            "Failed fetching Nexus team mods",
        )
        .await?;
        if !status.is_success() {
            return Err(AppError::Nexus(parse_nexus_error(status, &body)));
        }
        let val: serde_json::Value = serde_json::from_str(&body)
            .map_err(|_| AppError::Nexus("Unreadable Nexus v3 team-mods response.".into()))?;
        let mods_arr = val
            .get("data")
            .and_then(|d| d.get("mods"))
            .and_then(|m| m.as_array())
            .cloned()
            .unwrap_or_default();
        if mods_arr.is_empty() {
            break;
        }
        let batch_len = mods_arr.len();
        for entry in mods_arr {
            let Some(m) = entry.get("mod") else { continue };
            let game_domain = m
                .get("game")
                .and_then(|g| g.get("domain_name"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if filter_dw && !game_domain.eq_ignore_ascii_case(nexus::NEXUS_GAME_DOMAIN) {
                continue;
            }
            let game_name = m
                .get("game")
                .and_then(|g| g.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or(&game_domain)
                .to_string();
            let v3_id = m
                .get("id")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .or_else(|| m.get("id").and_then(|v| v.as_i64()).map(|n| n.to_string()))
                .unwrap_or_default();
            let game_scoped_id = m
                .get("game_scoped_id")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .or_else(|| m.get("game_scoped_id").and_then(|v| v.as_i64()).map(|n| n.to_string()))
                .unwrap_or_default();
            let mod_id = game_scoped_id.parse::<i64>().unwrap_or(0);
            if v3_id.is_empty() {
                continue;
            }
            let name = m
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("Untitled Mod")
                .to_string();
            let thumbnail_url = m
                .get("thumbnail_url")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let mod_status = m
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("published")
                .to_string();
            let affiliation = entry
                .get("affiliation")
                .and_then(|v| v.as_str())
                .unwrap_or("owner")
                .to_string();
            let open_bug_count = entry
                .get("open_bug_count")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let category_name = entry
                .pointer("/category/name")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let downloads = entry.pointer("/stats/downloads").and_then(|v| v.as_i64()).unwrap_or(0);
            let unique_downloads = entry.pointer("/stats/unique_downloads").and_then(|v| v.as_i64()).unwrap_or(0);
            let endorsements = entry.pointer("/stats/endorsements").and_then(|v| v.as_i64()).unwrap_or(0);
            let views = entry.pointer("/stats/views").and_then(|v| v.as_i64()).unwrap_or(0);
            let comment_count = entry.get("comment_count").and_then(|v| v.as_i64()).unwrap_or(0);
            let file_count = entry.get("file_count").and_then(|v| v.as_i64()).unwrap_or(0);
            let quarantined_file_count = entry.get("quarantined_file_count").and_then(|v| v.as_i64()).unwrap_or(0);
            let pending_media_count = entry.get("pending_media_count").and_then(|v| v.as_i64()).unwrap_or(0);
            let updated_at = entry
                .get("updated_at")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let base_page = format!("https://www.nexusmods.com/{game_domain}/mods/{game_scoped_id}");
            out.push(AuthorNexusMod {
                v3_id,
                game_scoped_id: game_scoped_id.clone(),
                mod_id,
                name,
                game_domain: game_domain.clone(),
                game_name,
                thumbnail_url,
                status: mod_status,
                affiliation,
                open_bug_count,
                category_name,
                downloads,
                unique_downloads,
                endorsements,
                views,
                comment_count,
                file_count,
                quarantined_file_count,
                pending_media_count,
                updated_at,
                page_url: base_page.clone(),
                edit_url: format!("https://www.nexusmods.com/{game_domain}/mods/edit/?id={game_scoped_id}&step=details"),
                images_url: format!("https://www.nexusmods.com/{game_domain}/mods/edit/?id={game_scoped_id}&step=images"),
                files_url: format!("https://www.nexusmods.com/{game_domain}/mods/edit/?id={game_scoped_id}&step=files"),
                permissions_url: format!("https://www.nexusmods.com/{game_domain}/mods/edit/?id={game_scoped_id}&step=permissions"),
                bugs_url: format!("{base_page}?tab=bugs"),
            });
        }
        if batch_len < 50 {
            break;
        }
    }

    {
        let mut guard = cache_lock.lock().await;
        guard.insert(filter_dw, (Instant::now(), out.clone()));
    }

    Ok(out)
}

fn normalize_slot_match_key(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn normalize_slot_base_key(name: &str) -> String {
    // Strip embedded version tokens like 1.0.7 or v2.3.1 so "RuneSchema Core 1.0.7"
    // still links to live file "RuneSchema Core" when comparing.
    let mut tokens: Vec<String> = Vec::new();
    for raw in name.split(|c: char| !c.is_ascii_alphanumeric() && c != '.') {
        let trimmed = raw.trim_matches('.');
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        let no_v = lower.strip_prefix('v').unwrap_or(&lower);
        let is_ver = no_v.contains('.')
            && no_v
                .chars()
                .all(|c| c.is_ascii_digit() || c == '.');
        if !is_ver {
            let clean: String = lower.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
            if !clean.is_empty() {
                tokens.push(clean);
            }
        }
    }
    tokens.join("")
}

#[derive(Debug, Clone)]
struct AuthorLiveNexusFile {
    file_id: i64,
    name: String,
    version: String,
    category_name: String,
    file_name: String,
    is_primary: bool,
    uploaded_timestamp: Option<i64>,
    superseded: bool,
    size_bytes: Option<u64>,
}

async fn fetch_live_nexus_files_for_author(
    client: &reqwest::Client,
    api_key: &str,
    scoped_mod_id: i64,
) -> Vec<AuthorLiveNexusFile> {
    // 1. Prefer Nexus REST v1 `/files.json` — authoritative `category_name`, `is_primary`,
    //    `uploaded_timestamp`, `file_name`, AND `file_updates` (superseded `old_file_id`s).
    let v1_url = format!(
        "https://api.nexusmods.com/v1/games/{}/mods/{scoped_mod_id}/files.json",
        nexus::NEXUS_GAME_DOMAIN
    );
    if let Ok((st, body)) = nexus_get_paced(client, &v1_url, api_key, "Nexus v1 files").await {
        if st.is_success() {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&body) {
                let mut superseded_ids = std::collections::HashSet::new();
                if let Some(updates) = json.get("file_updates").and_then(|v| v.as_array()) {
                    for u in updates {
                        if let Some(old_id) = u.get("old_file_id").and_then(|v| v.as_i64()) {
                            superseded_ids.insert(old_id);
                        }
                    }
                }
                if let Some(files) = json.get("files").and_then(|v| v.as_array()) {
                    let parsed: Vec<AuthorLiveNexusFile> = files
                        .iter()
                        .filter_map(|f| {
                            let file_id = f.get("file_id")?.as_i64()?;
                            let category_name = f
                                .get("category_name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("UNKNOWN")
                                .to_string();
                            Some(AuthorLiveNexusFile {
                                file_id,
                                name: f
                                    .get("name")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("File")
                                    .to_string(),
                                version: f
                                    .get("version")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                                category_name,
                                file_name: f
                                    .get("file_name")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                                is_primary: f
                                    .get("is_primary")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false),
                                uploaded_timestamp: f
                                    .get("uploaded_timestamp")
                                    .and_then(|v| v.as_i64()),
                                superseded: superseded_ids.contains(&file_id),
                                size_bytes: f
                                    .get("size_in_bytes")
                                    .and_then(|v| v.as_u64())
                                    .filter(|n| *n > 0)
                                    .or_else(|| {
                                        f.get("size_kb")
                                            .or_else(|| f.get("size"))
                                            .and_then(|v| v.as_u64())
                                            .filter(|n| *n > 0)
                                            .map(|kb| kb.saturating_mul(1024))
                                    }),
                            })
                        })
                        .collect();
                    if !parsed.is_empty() {
                        return parsed;
                    }
                }
            }
        }
    }

    // 2. Fallback to public GraphQL `modFiles` (include_archived = true)
    nexus::files_for_project(scoped_mod_id, true)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|f| AuthorLiveNexusFile {
            file_id: f.file_id,
            name: f.name,
            version: f.version,
            category_name: f.category_name,
            file_name: f.file_name,
            is_primary: f.primary,
            uploaded_timestamp: None,
            superseded: false,
            size_bytes: (f.size_kb > 0).then(|| (f.size_kb as u64).saturating_mul(1024)),
        })
        .collect()
}

fn is_active_nexus_cat(cat: Option<&str>) -> bool {
    matches!(cat, Some("main" | "update" | "optional" | "miscellaneous"))
}

fn normalize_nexus_category_token(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "MAIN" | "MAIN_FILES" => Some("main"),
        "UPDATE" | "UPDATES" => Some("update"),
        "OPTIONAL" | "OPTIONAL_FILES" => Some("optional"),
        "MISCELLANEOUS" | "MISC" => Some("miscellaneous"),
        "OLD_VERSION" | "OLD" | "OLD_FILES" => Some("old"),
        "ARCHIVED" => Some("archived"),
        "REMOVED" | "DELETED" => Some("removed"),
        _ => None,
    }
}

fn category_sort_rank(cat: Option<&str>) -> u8 {
    match cat {
        Some("main") => 0,
        Some("update") => 1,
        Some("optional") => 2,
        Some("miscellaneous") => 3,
        None => 4,
        Some("old") => 5,
        Some("archived") => 6,
        Some("removed") => 7,
        _ => 8,
    }
}

fn slot_status_sort_rank(status: &str) -> u8 {
    match status {
        "active" => 0,
        "old" => 1,
        "archived" => 2,
        "removed" => 3,
        _ => 4,
    }
}

fn pick_best_live_file_for_slot<'a>(
    slot_name: &str,
    slot_last_upload_epoch: Option<i64>,
    live_files: &'a [AuthorLiveNexusFile],
) -> Option<&'a AuthorLiveNexusFile> {
    if live_files.is_empty() {
        return None;
    }
    let norm_exact = normalize_slot_match_key(slot_name);
    let norm_base = normalize_slot_base_key(slot_name);

    let mut best: Option<(i32, i64, &'a AuthorLiveNexusFile)> = None;
    for lf in live_files {
        let lf_exact = normalize_slot_match_key(&lf.name);
        let lf_base = normalize_slot_base_key(&lf.name);
        let cat = normalize_nexus_category_token(&lf.category_name);
        let active_bonus = if is_active_nexus_cat(cat) && !lf.superseded {
            18
        } else {
            0
        };

        let ts_diff = match (slot_last_upload_epoch, lf.uploaded_timestamp) {
            (Some(s), Some(l)) => Some((s - l).abs()),
            _ => None,
        };

        let mut score: i32 = 0;
        if !norm_exact.is_empty() && norm_exact == lf_exact {
            score += 90;
        } else if !norm_base.is_empty() && norm_base.len() >= 3 && norm_base == lf_base {
            score += 65;
        }

        if let Some(diff) = ts_diff {
            if diff <= 15 {
                // Exact second-level upload match between v3 slot and v1 file!
                score += 80;
            } else if diff <= 180 {
                score += 45;
            }
        }

        if score < 60 {
            continue;
        }
        score += active_bonus;
        let recency = lf.uploaded_timestamp.unwrap_or(lf.file_id);
        match best {
            Some((b_score, b_rec, _)) if score < b_score || (score == b_score && recency <= b_rec) => {}
            _ => best = Some((score, recency, lf)),
        }
    }
    best.map(|(_, _, lf)| lf)
}

fn classify_and_sort_nexus_file_slots(
    raw_slots: &[serde_json::Value],
    live_files: &[AuthorLiveNexusFile],
) -> Vec<AuthorNexusFileSlot> {
    let has_live_inventory = !live_files.is_empty();
    let mut slots = Vec::with_capacity(raw_slots.len());
    for f in raw_slots {
        let id = f
            .get("id")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .or_else(|| f.get("id").and_then(|v| v.as_i64()).map(|n| n.to_string()))
            .unwrap_or_default();
        if id.is_empty() {
            continue;
        }
        let name = f
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("File")
            .to_string();
        let raw_is_active = f.get("is_active").and_then(|v| v.as_bool()).unwrap_or(true);
        let last_file_uploaded_at = f
            .get("last_file_uploaded_at")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let slot_last_epoch = last_file_uploaded_at
            .as_deref()
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .map(|dt| dt.timestamp());
        let versions_count = f.get("versions_count").and_then(|v| v.as_i64()).unwrap_or(0);
        let archived_count = f.get("archived_count").and_then(|v| v.as_i64()).unwrap_or(0);
        let removed_count = f.get("removed_count").and_then(|v| v.as_i64()).unwrap_or(0);
        let active_versions_count = (versions_count - archived_count - removed_count).max(0);

        let v3_cat = f
            .get("file_category")
            .or_else(|| f.get("category"))
            .or_else(|| f.pointer("/latest_version/file_category"))
            .and_then(|v| v.as_str())
            .and_then(normalize_nexus_category_token);
        let v3_latest_ver = f
            .get("latest_version")
            .and_then(|v| {
                v.as_str()
                    .or_else(|| v.get("version").and_then(|s| s.as_str()))
            })
            .or_else(|| f.get("version").and_then(|v| v.as_str()))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let matched = pick_best_live_file_for_slot(&name, slot_last_epoch, live_files);
        let best_live_cat = matched.and_then(|m| normalize_nexus_category_token(&m.category_name));
        let best_live_ver = matched
            .map(|m| m.version.trim())
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let is_primary = matched.map(|m| m.is_primary).unwrap_or(false);
        let latest_file_name = matched
            .map(|m| m.file_name.trim())
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let live_file_id = matched.map(|m| m.file_id);
        let live_superseded = matched.map(|m| m.superseded).unwrap_or(false);
        let v3_size_bytes = f
            .get("size_in_bytes")
            .or_else(|| f.get("size_bytes"))
            .or_else(|| f.pointer("/latest_version/size_in_bytes"))
            .or_else(|| f.pointer("/latest_version/size_bytes"))
            .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok())))
            .filter(|n| *n > 0);
        let size_bytes = matched.and_then(|m| m.size_bytes).or(v3_size_bytes);

        let effective_cat = best_live_cat.or(v3_cat);
        let latest_version = best_live_ver.or(v3_latest_ver);

        // Authoritative lifecycle discrimination so overrides NEVER accidentally target old/archived slots:
        let all_removed = versions_count > 0 && removed_count >= versions_count;
        let all_archived_or_removed =
            versions_count > 0 && (archived_count + removed_count) >= versions_count;

        let slot_status = if all_removed || effective_cat == Some("removed") {
            "removed"
        } else if !raw_is_active
            || all_archived_or_removed
            || effective_cat == Some("archived")
        {
            "archived"
        } else if effective_cat == Some("old") || (live_superseded && !is_active_nexus_cat(best_live_cat)) {
            "old"
        } else if has_live_inventory && matched.is_none() && active_versions_count == 0 {
            // Live Nexus files were fetched, and this slot has zero matching live files & zero active versions
            "archived"
        } else {
            "active"
        };

        let is_active = slot_status == "active";
        let final_cat = effective_cat
            .or(match slot_status {
                "old" => Some("old"),
                "archived" => Some("archived"),
                "removed" => Some("removed"),
                _ => None,
            })
            .map(str::to_string);

        slots.push(AuthorNexusFileSlot {
            id,
            name,
            is_active,
            last_file_uploaded_at,
            versions_count,
            archived_count,
            removed_count,
            slot_status: slot_status.to_string(),
            category: final_cat,
            latest_version,
            active_versions_count,
            is_primary: is_active && is_primary,
            latest_file_name,
            live_file_id,
            size_bytes,
        });
    }

    slots.sort_by(|a, b| {
        slot_status_sort_rank(&a.slot_status)
            .cmp(&slot_status_sort_rank(&b.slot_status))
            .then_with(|| b.is_primary.cmp(&a.is_primary))
            .then_with(|| {
                category_sort_rank(a.category.as_deref())
                    .cmp(&category_sort_rank(b.category.as_deref()))
            })
            .then_with(|| {
                b.last_file_uploaded_at
                    .as_deref()
                    .unwrap_or("")
                    .cmp(a.last_file_uploaded_at.as_deref().unwrap_or(""))
            })
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    slots
}

#[tauri::command]
pub async fn author_list_nexus_mod_files(
    v3_mod_id: Option<String>,
    game_scoped_mod_id: Option<i64>,
) -> AppResult<(String, Vec<AuthorNexusFileSlot>)> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Settings → Accounts first.".into())
    })?;
    let client = build_client(25)?;
    let resolved_id = match v3_mod_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => id.to_string(),
        None => {
            let scoped = game_scoped_mod_id
                .filter(|n| *n > 0)
                .ok_or_else(|| AppError::Config("Provide a Nexus Mod ID first.".into()))?;
            resolve_nexus_v3_mod_id(&client, &api_key, scoped).await?.0
        }
    };
    let url = format!("{NEXUS_V3_BASE}/mods/{resolved_id}/files");
    let resp = client
        .get(&url)
        .header("apikey", &api_key)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Failed fetching Nexus mod files: {}", e.without_url())))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::Nexus(parse_nexus_error(status, &body)));
    }
    let val: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| AppError::Nexus("Unreadable Nexus v3 mod files response.".into()))?;
    let arr = val
        .get("data")
        .and_then(|d| d.get("mod_files"))
        .and_then(|f| f.as_array())
        .cloned()
        .unwrap_or_default();

    // Cross-reference Nexus REST v1 `/files.json` (with GraphQL fallback) so every active slot
    // gets its exact category, Primary MM flag, latest archive filename, and superseded status.
    let live_files = match game_scoped_mod_id.filter(|n| *n > 0) {
        Some(scoped_id) => fetch_live_nexus_files_for_author(&client, &api_key, scoped_id).await,
        None => Vec::new(),
    };

    let slots = classify_and_sort_nexus_file_slots(&arr, &live_files);
    Ok((resolved_id, slots))
}

fn parse_nexus_image(val: &serde_json::Value, fallback_id: &str) -> Option<AuthorNexusGalleryImage> {
    let url = val
        .get("url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let thumbnail_url = val
        .get("thumbnail_url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&url)
        .to_string();
    let large_thumbnail_url = val
        .get("large_thumbnail_url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&thumbnail_url)
        .to_string();
    let id = val
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or_else(|| val.get("id").and_then(|v| v.as_i64()).map(|n| n.to_string()))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_id.to_string());
    let title = val
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    Some(AuthorNexusGalleryImage {
        id,
        title,
        url,
        thumbnail_url,
        large_thumbnail_url,
    })
}

fn parse_nexus_mod_details_json(
    val: &serde_json::Value,
    default_domain: &str,
    fallback_summary: Option<String>,
) -> AppResult<AuthorNexusModDetails> {
    let data = val.get("data").unwrap_or(val);
    let v3_id = data
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or_else(|| data.get("id").and_then(|v| v.as_i64()).map(|n| n.to_string()))
        .ok_or_else(|| AppError::Nexus("Nexus v3 mod details response missing id.".into()))?;
    let game_scoped_id = data
        .get("game_scoped_id")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or_else(|| data.get("game_scoped_id").and_then(|v| v.as_i64()).map(|n| n.to_string()))
        .unwrap_or_default();
    let mod_id = game_scoped_id.parse::<i64>().unwrap_or(0);
    let game_domain = data
        .get("game")
        .and_then(|g| g.get("domain_name"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(default_domain)
        .to_string();
    let name = data
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Untitled Mod")
        .to_string();
    let summary = data
        .get("summary")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or(fallback_summary)
        .unwrap_or_default();
    let description = data
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let version = data
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let author = data
        .get("author")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let status = data
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("published")
        .to_string();
    let category_name = data
        .get("category")
        .and_then(|c| c.get("name"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let stats = data.get("stats");
    let downloads = stats.and_then(|s| s.get("downloads")).and_then(|v| v.as_i64()).unwrap_or(0);
    let unique_downloads = stats.and_then(|s| s.get("unique_downloads")).and_then(|v| v.as_i64()).unwrap_or(0);
    let endorsements = stats.and_then(|s| s.get("endorsements")).and_then(|v| v.as_i64()).unwrap_or(0);
    let views = stats.and_then(|s| s.get("views")).and_then(|v| v.as_i64()).unwrap_or(0);

    let primary_image = data
        .get("primary_image")
        .and_then(|img| parse_nexus_image(img, "primary"));
    let gallery_images: Vec<AuthorNexusGalleryImage> = data
        .get("gallery_images")
        .and_then(|arr| arr.as_array())
        .map(|arr| {
            arr.iter()
                .enumerate()
                .filter_map(|(i, item)| parse_nexus_image(item, &format!("gallery-{}", i + 1)))
                .collect()
        })
        .unwrap_or_default();

    let base_page = format!("https://www.nexusmods.com/{game_domain}/mods/{game_scoped_id}");
    Ok(AuthorNexusModDetails {
        v3_id,
        game_scoped_id: game_scoped_id.clone(),
        mod_id,
        game_domain: game_domain.clone(),
        name,
        summary,
        description,
        version,
        author,
        status,
        category_name,
        downloads,
        unique_downloads,
        endorsements,
        views,
        primary_image,
        gallery_images,
        page_url: base_page,
        edit_url: format!("https://www.nexusmods.com/{game_domain}/mods/edit/?id={game_scoped_id}&step=details"),
        images_url: format!("https://www.nexusmods.com/{game_domain}/mods/edit/?id={game_scoped_id}&step=images"),
        files_url: format!("https://www.nexusmods.com/{game_domain}/mods/edit/?id={game_scoped_id}&step=files"),
        permissions_url: format!("https://www.nexusmods.com/{game_domain}/mods/edit/?id={game_scoped_id}&step=permissions"),
    })
}

fn build_edit_mod_payload(req: &NexusPageUpdateRequest) -> AppResult<serde_json::Value> {
    let mut map = serde_json::Map::new();
    if let Some(ref n) = req.name {
        let collapsed: String = n.split_whitespace().collect::<Vec<_>>().join(" ");
        if collapsed.is_empty() {
            return Err(AppError::Config(
                "Mod name cannot be blank when included in a Nexus mod page update.".into(),
            ));
        }
        map.insert("name".into(), serde_json::json!(collapsed));
    }
    if let Some(ref s) = req.summary {
        let collapsed: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
        if collapsed.is_empty() {
            return Err(AppError::Config(
                "Summary cannot be blank when included in a Nexus mod page update.".into(),
            ));
        }
        map.insert("summary".into(), serde_json::json!(collapsed));
    }
    if let Some(ref d) = req.description {
        if d.trim().is_empty() {
            return Err(AppError::Config(
                "Description cannot be blank when updating a Nexus mod page.".into(),
            ));
        }
        map.insert("description".into(), serde_json::json!(d));
    }
    if map.is_empty() {
        return Err(AppError::Config(
            "Provide a name, summary, and/or description to save to Nexus Mods.".into(),
        ));
    }
    Ok(serde_json::Value::Object(map))
}

#[tauri::command]
pub async fn author_get_nexus_mod_details(
    v3_mod_id: Option<String>,
    game_scoped_mod_id: Option<i64>,
    game_domain: Option<String>,
    force_refresh: Option<bool>,
) -> AppResult<AuthorNexusModDetails> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Settings → Accounts first.".into())
    })?;
    let domain = game_domain
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(nexus::NEXUS_GAME_DOMAIN)
        .to_string();
    let cache_key = match v3_mod_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => format!("v3:{id}"),
        None => format!("scoped:{domain}:{}", game_scoped_mod_id.unwrap_or(0)),
    };
    let details_cache = MOD_DETAILS_CACHE.get_or_init(|| AsyncMutex::new(HashMap::new()));
    if !force_refresh.unwrap_or(false) {
        let guard = details_cache.lock().await;
        if let Some((at, cached)) = guard.get(&cache_key) {
            if at.elapsed() < Duration::from_secs(MOD_DETAILS_TTL_SECS) {
                return Ok(cached.clone());
            }
        }
    }

    let client = build_client(25)?;
    let url = match v3_mod_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => format!("{NEXUS_V3_BASE}/mods/{id}"),
        None => {
            let scoped = game_scoped_mod_id
                .filter(|n| *n > 0)
                .ok_or_else(|| AppError::Config("Select a Nexus mod or enter a Nexus Mod ID first.".into()))?;
            format!("{NEXUS_V3_BASE}/games/{domain}/mods/{scoped}")
        }
    };
    let (status, body) = nexus_get_paced(
        &client,
        &url,
        &api_key,
        "Could not fetch Nexus mod details",
    )
    .await?;
    if !status.is_success() {
        return Err(AppError::Nexus(parse_nexus_error(status, &body)));
    }
    let val: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| AppError::Nexus("Unreadable Nexus v3 mod details response.".into()))?;

    // Best-effort v1 lookup for `summary` ONLY on published mods (skips wasted 404 calls on drafts!).
    let mut fallback_summary: Option<String> = None;
    let mod_status_str = val
        .pointer("/data/status")
        .and_then(|v| v.as_str())
        .unwrap_or("published");
    let scoped_from_payload = val
        .pointer("/data/game_scoped_id")
        .and_then(|v| v.as_str().and_then(|s| s.parse::<i64>().ok()).or_else(|| v.as_i64()))
        .or(game_scoped_mod_id);
    if !mod_status_str.eq_ignore_ascii_case("not_published")
        && val.pointer("/data/summary").and_then(|v| v.as_str()).is_none()
    {
        if let Some(scoped) = scoped_from_payload.filter(|n| *n > 0) {
            let v1_url = format!("https://api.nexusmods.com/v1/games/{domain}/mods/{scoped}.json");
            if let Ok((st, v1_body)) = nexus_get_paced(&client, &v1_url, &api_key, "Nexus v1 summary").await {
                if st.is_success() {
                    if let Ok(v1_json) = serde_json::from_str::<serde_json::Value>(&v1_body) {
                        fallback_summary = v1_json
                            .get("summary")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                    }
                }
            }
        }
    }

    let parsed = parse_nexus_mod_details_json(&val, &domain, fallback_summary)?;
    {
        let mut guard = details_cache.lock().await;
        guard.insert(cache_key, (Instant::now(), parsed.clone()));
    }
    Ok(parsed)
}

#[tauri::command]
pub async fn author_update_nexus_mod_page(
    request: NexusPageUpdateRequest,
) -> AppResult<AuthorPublishResult> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Settings → Accounts first.".into())
    })?;
    let payload = build_edit_mod_payload(&request)?;
    let domain = request
        .game_domain
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(nexus::NEXUS_GAME_DOMAIN)
        .to_string();
    let client = build_client(30)?;
    let v3_id = match request.v3_mod_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => id.to_string(),
        None => {
            let scoped = request
                .game_scoped_mod_id
                .filter(|n| *n > 0)
                .ok_or_else(|| AppError::Config("Select a Nexus mod or enter a Nexus Mod ID first.".into()))?;
            resolve_nexus_v3_mod_id(&client, &api_key, scoped).await?.0
        }
    };

    let resp = client
        .patch(format!("{NEXUS_V3_BASE}/mods/{v3_id}"))
        .header("apikey", &api_key)
        .header("accept", "application/json")
        .json(&payload)
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Could not update Nexus mod page: {}", e.without_url())))?;
    let st = resp.status();
    if !st.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::Nexus(parse_nexus_error(st, &body)));
    }
    if let Some(cache) = MOD_DETAILS_CACHE.get() {
        let mut guard = cache.lock().await;
        guard.remove(&format!("v3:{v3_id}"));
        if let Some(scoped) = request.game_scoped_mod_id {
            guard.remove(&format!("scoped:{domain}:{scoped}"));
        }
    }
    if request.name.is_some() {
        if let Some(team_cache) = TEAM_MODS_CACHE.get() {
            let mut guard = team_cache.lock().await;
            guard.clear();
        }
    }

    let page_url = match request.game_scoped_mod_id.filter(|n| *n > 0) {
        Some(scoped) => format!("https://www.nexusmods.com/{domain}/mods/edit/?id={scoped}&step=details"),
        None => format!("https://www.nexusmods.com/{domain}"),
    };
    let mut changed: Vec<&str> = Vec::new();
    if request.name.is_some() {
        changed.push("name");
    }
    if request.summary.is_some() {
        changed.push("summary");
    }
    if request.description.is_some() {
        changed.push("description");
    }
    let updated_fields = if changed.is_empty() {
        "mod page".to_string()
    } else {
        changed.join(", ")
    };
    Ok(AuthorPublishResult {
        provider: "nexus".into(),
        id: v3_id,
        url: page_url,
        message: format!("Saved {updated_fields} directly to Nexus Mods."),
    })
}

fn templates_file_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("author-page-templates.json")
}

fn load_page_templates_from_disk(data_dir: &Path) -> AppResult<Vec<AuthorPageTemplate>> {
    let path = templates_file_path(data_dir);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&path)?;
    let list: Vec<AuthorPageTemplate> = serde_json::from_str(&raw).unwrap_or_default();
    Ok(list)
}

fn save_page_templates_to_disk(data_dir: &Path, templates: &[AuthorPageTemplate]) -> AppResult<()> {
    std::fs::create_dir_all(data_dir)?;
    let path = templates_file_path(data_dir);
    let tmp = data_dir.join("author-page-templates.json.tmp");
    let json = serde_json::to_string_pretty(templates)
        .map_err(|e| AppError::Other(format!("Failed serializing templates: {e}")))?;
    std::fs::write(&tmp, json)?;
    std::fs::rename(&tmp, &path)?;
    Ok(())
}

#[tauri::command]
pub fn author_list_page_templates(
    state: tauri::State<'_, crate::AppState>,
) -> AppResult<Vec<AuthorPageTemplate>> {
    load_page_templates_from_disk(&state.data_dir)
}

#[tauri::command]
pub fn author_save_page_template(
    state: tauri::State<'_, crate::AppState>,
    mut template: AuthorPageTemplate,
) -> AppResult<Vec<AuthorPageTemplate>> {
    template.name = template.name.trim().to_string();
    if template.name.is_empty() {
        return Err(AppError::Config("Enter a name for the mod page template.".into()));
    }
    if template.id.trim().is_empty() {
        template.id = format!(
            "tpl-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        );
    }
    template.format = match template.format.trim().to_ascii_lowercase().as_str() {
        "markdown" | "md" => "markdown".into(),
        "html" => "html".into(),
        _ => "bbcode".into(),
    };
    template.updated_at = chrono::Utc::now().to_rfc3339();

    let mut list = load_page_templates_from_disk(&state.data_dir)?;
    if let Some(existing) = list.iter_mut().find(|t| t.id == template.id) {
        *existing = template;
    } else {
        list.insert(0, template);
    }
    save_page_templates_to_disk(&state.data_dir, &list)?;
    Ok(list)
}

#[tauri::command]
pub fn author_delete_page_template(
    state: tauri::State<'_, crate::AppState>,
    id: String,
) -> AppResult<Vec<AuthorPageTemplate>> {
    let mut list = load_page_templates_from_disk(&state.data_dir)?;
    list.retain(|t| t.id != id);
    save_page_templates_to_disk(&state.data_dir, &list)?;
    Ok(list)
}

fn parse_curseforge_input_to_id_or_slug(raw: &str) -> AppResult<Result<i64, String>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Config(
            "Enter a CurseForge Project ID or CurseForge mod URL.".into(),
        ));
    }
    if let Ok(id) = trimmed.parse::<i64>() {
        if id > 0 {
            return Ok(Ok(id));
        }
    }
    // Check URL like https://www.curseforge.com/runescape-dragonwilds/mods/<slug>
    // or https://authors.curseforge.com/#/projects/<id>...
    if let Ok(url) = url::Url::parse(trimmed) {
        if let Some(frag) = url.fragment() {
            let parts: Vec<&str> = frag.split('/').filter(|s| !s.is_empty()).collect();
            if let Some(pos) = parts.iter().position(|p| p.eq_ignore_ascii_case("projects")) {
                if let Some(id) = parts.get(pos + 1).and_then(|s| s.parse::<i64>().ok()) {
                    if id > 0 {
                        return Ok(Ok(id));
                    }
                }
            }
        }
        let segs: Vec<&str> = url
            .path_segments()
            .map(|s| s.filter(|p| !p.is_empty()).collect())
            .unwrap_or_default();
        if let Some(pos) = segs.iter().position(|p| p.eq_ignore_ascii_case("mods")) {
            if let Some(slug) = segs.get(pos + 1) {
                return Ok(Err((*slug).to_string()));
            }
        }
    }
    // Bare slug
    if trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Ok(Err(trimmed.to_string()));
    }
    Err(AppError::Config(
        "Enter a valid numeric CurseForge Project ID, slug, or CurseForge mod URL.".into(),
    ))
}

fn parse_curseforge_mod_details_json(
    data: &serde_json::Value,
    desc_html: String,
) -> AppResult<AuthorCurseForgeModDetails> {
    let project_id = data
        .get("id")
        .and_then(|v| v.as_i64())
        .filter(|n| *n > 0)
        .ok_or_else(|| AppError::CurseForge("Invalid CurseForge mod payload (missing id).".into()))?;
    let slug = data
        .get("slug")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let name = data
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("CurseForge Mod")
        .to_string();
    let summary = data
        .get("summary")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let author = data
        .get("authors")
        .and_then(|a| a.as_array())
        .and_then(|arr| arr.first())
        .and_then(|u| u.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let downloads = data
        .get("downloadCount")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let logo_url = data
        .pointer("/logo/url")
        .or_else(|| data.pointer("/logo/thumbnailUrl"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let screenshots: Vec<AuthorNexusGalleryImage> = data
        .get("screenshots")
        .and_then(|a| a.as_array())
        .map(|arr| {
            arr.iter()
                .enumerate()
                .filter_map(|(i, s)| {
                    let url = s
                        .get("url")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|u| !u.is_empty())?
                        .to_string();
                    let thumb = s
                        .get("thumbnailUrl")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|u| !u.is_empty())
                        .unwrap_or(&url)
                        .to_string();
                    let id = s
                        .get("id")
                        .and_then(|v| v.as_i64())
                        .map(|n| n.to_string())
                        .unwrap_or_else(|| format!("cf-img-{}", i + 1));
                    let title = s
                        .get("title")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .unwrap_or("")
                        .to_string();
                    Some(AuthorNexusGalleryImage {
                        id,
                        title,
                        url,
                        thumbnail_url: thumb.clone(),
                        large_thumbnail_url: thumb,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let page_url = data
        .pointer("/links/websiteUrl")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            if slug.is_empty() {
                format!("https://www.curseforge.com/projects/{project_id}")
            } else {
                format!("https://www.curseforge.com/runescape-dragonwilds/mods/{slug}")
            }
        });
    Ok(AuthorCurseForgeModDetails {
        project_id,
        slug,
        name,
        summary,
        description_html: desc_html,
        author,
        downloads,
        logo_url,
        screenshots,
        page_url,
        console_url: format!("https://authors.curseforge.com/#/projects/{project_id}"),
        edit_description_url: format!("https://authors.curseforge.com/#/projects/{project_id}/description"),
        files_url: format!("https://authors.curseforge.com/#/projects/{project_id}/files"),
        images_url: format!("https://authors.curseforge.com/#/projects/{project_id}/images"),
    })
}

#[tauri::command]
pub async fn author_get_curseforge_mod_details(
    project_id_or_url: String,
) -> AppResult<AuthorCurseForgeModDetails> {
    let api_key = crate::curseforge::get_curseforge_api_key().ok_or_else(|| {
        AppError::CurseForge(
            "Add your CurseForge API key in Accounts / Settings to pull CurseForge mod pages and screenshots."
                .into(),
        )
    })?;
    let project_id = match parse_curseforge_input_to_id_or_slug(&project_id_or_url)? {
        Ok(id) => id,
        Err(slug) => crate::curseforge::curseforge_project_for_slug(slug).await?,
    };
    let client = build_client(20)?;
    let resp = client
        .get(format!("https://api.curseforge.com/v1/mods/{project_id}"))
        .header("x-api-key", &api_key)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| AppError::CurseForge(format!("Could not fetch CurseForge mod: {}", e.without_url())))?;
    let st = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !st.is_success() {
        return Err(AppError::CurseForge(format!(
            "CurseForge mod #{project_id} lookup failed (HTTP {st})."
        )));
    }
    let val: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| AppError::CurseForge("Unreadable CurseForge mod response.".into()))?;
    let data = val
        .get("data")
        .ok_or_else(|| AppError::CurseForge(format!("CurseForge project #{project_id} not found.")))?;

    let desc_html = match client
        .get(format!("https://api.curseforge.com/v1/mods/{project_id}/description"))
        .header("x-api-key", &api_key)
        .header("Accept", "application/json")
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|v| v.get("data").and_then(|d| d.as_str()).map(str::to_string))
            .unwrap_or_default(),
        _ => String::new(),
    };

    parse_curseforge_mod_details_json(data, desc_html)
}

#[tauri::command]
pub async fn author_search_curseforge_mods(query: String) -> AppResult<Vec<nexus::NexusModCard>> {
    crate::curseforge::search_curseforge_mods(query.trim(), "endorsements", 1).await
}

fn workspace_links_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("author-mod-links.json")
}

fn load_workspace_links_from_disk(data_dir: &Path) -> AppResult<Vec<AuthorWorkspaceLink>> {
    let path = workspace_links_path(data_dir);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&path)?;
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

fn save_workspace_links_to_disk(data_dir: &Path, links: &[AuthorWorkspaceLink]) -> AppResult<()> {
    std::fs::create_dir_all(data_dir)?;
    let path = workspace_links_path(data_dir);
    let tmp = data_dir.join("author-mod-links.json.tmp");
    let json = serde_json::to_string_pretty(links)
        .map_err(|e| AppError::Other(format!("Failed serializing workspace links: {e}")))?;
    std::fs::write(&tmp, json)?;
    std::fs::rename(&tmp, &path)?;
    Ok(())
}

#[tauri::command]
pub fn author_list_workspace_links(
    state: tauri::State<'_, crate::AppState>,
) -> AppResult<Vec<AuthorWorkspaceLink>> {
    load_workspace_links_from_disk(&state.data_dir)
}

#[tauri::command]
pub fn author_save_workspace_link(
    state: tauri::State<'_, crate::AppState>,
    mut link: AuthorWorkspaceLink,
) -> AppResult<Vec<AuthorWorkspaceLink>> {
    link.id = link.id.trim().to_string();
    if link.id.is_empty() {
        link.id = format!(
            "mod-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        );
    }
    link.display_name = link.display_name.trim().to_string();
    if link.display_name.is_empty() {
        link.display_name = "Untitled Mod".into();
    }
    link.updated_at = chrono::Utc::now().to_rfc3339();
    let mut list = load_workspace_links_from_disk(&state.data_dir)?;
    if let Some(existing) = list.iter_mut().find(|x| x.id == link.id) {
        *existing = link;
    } else {
        list.insert(0, link);
    }
    save_workspace_links_to_disk(&state.data_dir, &list)?;
    Ok(list)
}

pub(crate) fn load_page_templates_for_mcp(data_dir: &Path) -> AppResult<Vec<AuthorPageTemplate>> {
    load_page_templates_from_disk(data_dir)
}

pub(crate) fn save_page_template_for_mcp(
    data_dir: &Path,
    mut template: AuthorPageTemplate,
) -> AppResult<Vec<AuthorPageTemplate>> {
    template.name = template.name.trim().to_string();
    if template.name.is_empty() {
        return Err(AppError::Config("Enter a name for the mod page template.".into()));
    }
    if template.id.trim().is_empty() {
        template.id = format!(
            "tpl-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        );
    }
    template.format = match template.format.trim().to_ascii_lowercase().as_str() {
        "markdown" | "md" => "markdown".into(),
        "html" => "html".into(),
        _ => "bbcode".into(),
    };
    template.updated_at = chrono::Utc::now().to_rfc3339();
    let mut list = load_page_templates_from_disk(data_dir)?;
    if let Some(existing) = list.iter_mut().find(|t| t.id == template.id) {
        *existing = template;
    } else {
        list.insert(0, template);
    }
    save_page_templates_to_disk(data_dir, &list)?;
    Ok(list)
}

pub(crate) fn load_workspace_links_for_mcp(data_dir: &Path) -> AppResult<Vec<AuthorWorkspaceLink>> {
    load_workspace_links_from_disk(data_dir)
}

pub(crate) fn save_workspace_link_for_mcp(
    data_dir: &Path,
    mut link: AuthorWorkspaceLink,
) -> AppResult<Vec<AuthorWorkspaceLink>> {
    link.id = link.id.trim().to_string();
    if link.id.is_empty() {
        link.id = format!(
            "mod-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        );
    }
    link.display_name = link.display_name.trim().to_string();
    if link.display_name.is_empty() {
        link.display_name = "Untitled Mod".into();
    }
    link.updated_at = chrono::Utc::now().to_rfc3339();
    let mut list = load_workspace_links_from_disk(data_dir)?;
    if let Some(existing) = list.iter_mut().find(|x| x.id == link.id) {
        *existing = link;
    } else {
        list.insert(0, link);
    }
    save_workspace_links_to_disk(data_dir, &list)?;
    Ok(list)
}

#[tauri::command]
pub async fn author_list_nexus_changelogs(
    v3_mod_id: Option<String>,
    game_scoped_mod_id: Option<i64>,
) -> AppResult<Vec<AuthorNexusChangelog>> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Connections first.".into())
    })?;
    let client = build_client(20)?;
    let resolved_id = match v3_mod_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => id.to_string(),
        None => {
            let scoped = game_scoped_mod_id
                .filter(|n| *n > 0)
                .ok_or_else(|| AppError::Config("Select a Nexus mod first.".into()))?;
            resolve_nexus_v3_mod_id(&client, &api_key, scoped).await?.0
        }
    };
    let resp = client
        .get(format!("{NEXUS_V3_BASE}/mods/{resolved_id}/changelogs?page=1&page_size=50"))
        .header("apikey", &api_key)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Could not load changelogs: {}", e.without_url())))?;
    let st = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !st.is_success() {
        return Err(AppError::Nexus(parse_nexus_error(st, &body)));
    }
    let val: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
    let arr = val
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let out = arr
        .into_iter()
        .filter_map(|item| {
            let version = item.get("version").and_then(|v| v.as_str())?.to_string();
            let entries = item
                .get("entries")
                .and_then(|e| e.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            Some(AuthorNexusChangelog { version, entries })
        })
        .collect();
    Ok(out)
}

#[tauri::command]
pub async fn author_add_nexus_changelog(
    v3_mod_id: Option<String>,
    game_scoped_mod_id: Option<i64>,
    version: String,
    changelog: String,
) -> AppResult<AuthorPublishResult> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Connections first.".into())
    })?;
    let ver = version.trim();
    let body_txt = changelog.trim();
    if ver.is_empty() || body_txt.is_empty() {
        return Err(AppError::Config("Enter both a version and changelog entries.".into()));
    }
    let client = build_client(20)?;
    let resolved_id = match v3_mod_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => id.to_string(),
        None => {
            let scoped = game_scoped_mod_id
                .filter(|n| *n > 0)
                .ok_or_else(|| AppError::Config("Select a Nexus mod first.".into()))?;
            resolve_nexus_v3_mod_id(&client, &api_key, scoped).await?.0
        }
    };
    let resp = client
        .post(format!("{NEXUS_V3_BASE}/mods/{resolved_id}/changelogs"))
        .header("apikey", &api_key)
        .header("accept", "application/json")
        .json(&serde_json::json!({ "version": ver, "changelog": body_txt }))
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Could not append changelog: {}", e.without_url())))?;
    let st = resp.status();
    if !st.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::Nexus(parse_nexus_error(st, &body)));
    }
    Ok(AuthorPublishResult {
        provider: "nexus".into(),
        id: resolved_id,
        url: String::new(),
        message: format!("Appended changelog entries for v{ver}."),
    })
}

fn parse_nexus_mod_bugs_response(val: &serde_json::Value) -> Vec<AuthorNexusModBug> {
    let arr = val
        .pointer("/data/bugs")
        .and_then(|v| v.as_array())
        .or_else(|| val.pointer("/data/mod_bugs").and_then(|v| v.as_array()))
        .or_else(|| val.get("data").and_then(|v| v.as_array()))
        .cloned()
        .unwrap_or_default();

    arr.into_iter()
        .filter_map(|b| {
            let id = b
                .get("id")
                .and_then(|v| v.as_str().map(str::to_string).or_else(|| v.as_i64().map(|n| n.to_string())))?;
            let mod_v3_id = b
                .pointer("/mod/id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let mod_name = b
                .pointer("/mod/name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let mod_id = b
                .pointer("/mod/game_scoped_id")
                .and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok())));
            let downloaded_version = b
                .pointer("/downloaded_version/version")
                .or_else(|| b.pointer("/downloaded_version/name"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let created_at = b
                .get("created_at")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let last_activity_at = b
                .get("last_activity_at")
                .and_then(|v| v.as_str())
                .unwrap_or(&created_at)
                .to_string();
            Some(AuthorNexusModBug {
                id,
                mod_v3_id,
                mod_name,
                mod_id,
                title: b.get("title").and_then(|v| v.as_str()).unwrap_or("Bug Report").to_string(),
                description: b.get("description").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                status: b.get("status").and_then(|v| v.as_str()).unwrap_or("new").to_string(),
                priority: b.get("priority").and_then(|v| v.as_str()).unwrap_or("medium").to_string(),
                is_private: b.get("is_private").and_then(|v| v.as_bool()).unwrap_or(false),
                is_locked: b.get("is_locked").and_then(|v| v.as_bool()).unwrap_or(false),
                reporter: b
                    .pointer("/reporter/name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("User")
                    .to_string(),
                downloaded_version,
                fixed_version: b.get("fixed_version").and_then(|v| v.as_str()).map(str::to_string),
                reply_count: b.get("reply_count").and_then(|v| v.as_i64()).unwrap_or(0),
                created_at,
                last_activity_at,
                url: b.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            })
        })
        .collect()
}

#[tauri::command]
pub async fn author_list_nexus_mod_bugs(
    v3_mod_id: String,
    state_filter: Option<String>,
    game_scoped_mod_id: Option<i64>,
) -> AppResult<Vec<AuthorNexusModBug>> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Connections first.".into())
    })?;
    let client = build_client(20)?;
    let mut mod_id = v3_mod_id.trim().to_string();
    if mod_id.is_empty() {
        if let Some(scoped) = game_scoped_mod_id.filter(|n| *n > 0) {
            if let Ok((resolved, _)) = resolve_nexus_v3_mod_id(&client, &api_key, scoped).await {
                mod_id = resolved;
            }
        }
    }
    if mod_id.is_empty() {
        return Ok(Vec::new());
    }
    let mut url = format!("{NEXUS_V3_BASE}/mod-bugs?mod_id={mod_id}&sort=last_activity&page=1&page_size=50");
    if let Some(sf) = state_filter.as_deref().map(str::trim).filter(|s| matches!(*s, "open" | "closed")) {
        url.push_str(&format!("&state={sf}"));
    }
    let (st, body) = nexus_get_paced(&client, &url, &api_key, "Could not load bug reports").await?;
    if !st.is_success() {
        return Err(AppError::Nexus(parse_nexus_error(st, &body)));
    }
    let val: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
    Ok(parse_nexus_mod_bugs_response(&val))
}

#[tauri::command]
pub async fn author_list_all_nexus_mod_bugs(
    state_filter: Option<String>,
) -> AppResult<Vec<AuthorNexusModBug>> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Connections first.".into())
    })?;
    let client = build_client(20)?;
    let mut url = format!("{NEXUS_V3_BASE}/mod-bugs?sort=last_activity&page=1&page_size=100");
    if let Some(sf) = state_filter.as_deref().map(str::trim).filter(|s| matches!(*s, "open" | "closed")) {
        url.push_str(&format!("&state={sf}"));
    }
    let (st, body) = nexus_get_paced(&client, &url, &api_key, "Could not load consolidated bug reports").await?;
    if !st.is_success() {
        return Err(AppError::Nexus(parse_nexus_error(st, &body)));
    }
    let val: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
    Ok(parse_nexus_mod_bugs_response(&val))
}

#[tauri::command]
pub async fn author_get_nexus_mod_bug_replies(
    bug_id: String,
) -> AppResult<Vec<AuthorNexusModBugReply>> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Connections first.".into())
    })?;
    let id = bug_id.trim();
    if id.is_empty() {
        return Ok(Vec::new());
    }
    let client = build_client(20)?;
    let url = format!("{NEXUS_V3_BASE}/mod-bugs/{id}");
    let (st, body) = nexus_get_paced(&client, &url, &api_key, "Could not load bug replies").await?;
    if !st.is_success() {
        return Err(AppError::Nexus(parse_nexus_error(st, &body)));
    }
    let val: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
    let arr = val
        .pointer("/data/replies")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    Ok(arr
        .into_iter()
        .filter_map(|r| {
            let rid = r
                .get("id")
                .and_then(|v| v.as_str().map(str::to_string).or_else(|| v.as_i64().map(|n| n.to_string())))?;
            Some(AuthorNexusModBugReply {
                id: rid,
                author: r
                    .pointer("/author/name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("User")
                    .to_string(),
                content: r.get("content").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                created_at: r.get("created_at").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            })
        })
        .collect())
}

#[tauri::command]
pub async fn author_reply_nexus_mod_bug(
    bug_id: String,
    content: String,
) -> AppResult<AuthorPublishResult> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Connections first.".into())
    })?;
    let id = bug_id.trim();
    let msg = content.trim();
    if id.is_empty() || msg.is_empty() {
        return Err(AppError::Config("Enter a reply message first.".into()));
    }
    let client = build_client(20)?;
    let resp = client
        .post(format!("{NEXUS_V3_BASE}/mod-bugs/{id}/replies"))
        .header("apikey", &api_key)
        .header("accept", "application/json")
        .json(&serde_json::json!({ "content": msg }))
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Could not post reply: {}", e.without_url())))?;
    let st = resp.status();
    if !st.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::Nexus(parse_nexus_error(st, &body)));
    }
    Ok(AuthorPublishResult {
        provider: "nexus".into(),
        id: id.to_string(),
        url: String::new(),
        message: "Posted reply to Nexus bug report.".into(),
    })
}

#[tauri::command]
pub async fn author_update_nexus_mod_bug(
    bug_id: String,
    status: String,
    fixed_version: Option<String>,
) -> AppResult<AuthorPublishResult> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Connections first.".into())
    })?;
    let id = bug_id.trim();
    let st_val = status.trim();
    if id.is_empty() || st_val.is_empty() {
        return Err(AppError::Config("Bug ID and status are required.".into()));
    }
    let mut payload = serde_json::json!({ "status": st_val });
    if let Some(fv) = fixed_version.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        payload["fixed_version"] = serde_json::json!(fv);
    }
    let client = build_client(20)?;
    let resp = client
        .patch(format!("{NEXUS_V3_BASE}/mod-bugs/{id}"))
        .header("apikey", &api_key)
        .header("accept", "application/json")
        .json(&payload)
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Could not update bug status: {}", e.without_url())))?;
    let st = resp.status();
    if !st.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::Nexus(parse_nexus_error(st, &body)));
    }
    Ok(AuthorPublishResult {
        provider: "nexus".into(),
        id: id.to_string(),
        url: String::new(),
        message: format!("Updated bug report status to '{st_val}'."),
    })
}

#[tauri::command]
pub fn author_delete_workspace_link(
    state: tauri::State<'_, crate::AppState>,
    id: String,
) -> AppResult<Vec<AuthorWorkspaceLink>> {
    let mut list = load_workspace_links_from_disk(&state.data_dir)?;
    list.retain(|x| x.id != id);
    save_workspace_links_to_disk(&state.data_dir, &list)?;
    Ok(list)
}

fn allowed_gallery_host(url: &url::Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    host == "staticdelivery.nexusmods.com"
        || host.ends_with(".nexusmods.com")
        || host == "media.forgecdn.net"
        || host.ends_with(".forgecdn.net")
        || host.ends_with(".curseforge.com")
}

fn sanitize_gallery_filename(index: usize, title: &str, url: &str) -> String {
    let ext = url::Url::parse(url)
        .ok()
        .and_then(|u| {
            u.path_segments()
                .and_then(|s| s.last())
                .and_then(|seg| seg.rsplit_once('.'))
                .map(|(_, e)| e.to_ascii_lowercase())
        })
        .filter(|e| matches!(e.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif"))
        .unwrap_or_else(|| "jpg".into());

    let slug: String = title
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    let trimmed_slug: String = slug.chars().take(48).collect();
    if trimmed_slug.is_empty() {
        format!("{index:02}-image.{ext}")
    } else {
        format!("{index:02}-{trimmed_slug}.{ext}")
    }
}

#[tauri::command]
pub async fn author_download_gallery_images(
    images: Vec<AuthorNexusGalleryImage>,
    destination_dir: String,
) -> AppResult<Vec<String>> {
    if images.is_empty() {
        return Err(AppError::Config("No gallery images available to download.".into()));
    }
    let dest = Path::new(destination_dir.trim());
    if destination_dir.trim().is_empty() {
        return Err(AppError::Config("Choose a destination folder first.".into()));
    }
    std::fs::create_dir_all(dest)?;
    let client = build_client(60)?;
    let mut saved = Vec::new();
    const MAX_IMAGE_BYTES: usize = 25 * 1024 * 1024;

    for (idx, img) in images.iter().take(60).enumerate() {
        let parsed = url::Url::parse(img.url.trim())
            .map_err(|_| AppError::Config(format!("Invalid gallery image URL: {}", img.url)))?;
        if !allowed_gallery_host(&parsed) {
            continue;
        }
        let resp = client
            .get(parsed.as_str())
            .send()
            .await
            .map_err(|e| AppError::Other(format!("Failed downloading image #{}: {}", idx + 1, e.without_url())))?;
        if !resp.status().is_success() {
            continue;
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| AppError::Other(format!("Failed reading image #{}: {e}", idx + 1)))?;
        if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
            continue;
        }
        let fname = sanitize_gallery_filename(idx, &img.title, parsed.as_str());
        let out_path = dest.join(&fname);
        tokio::fs::write(&out_path, &bytes).await?;
        saved.push(out_path.to_string_lossy().to_string());
    }
    if saved.is_empty() {
        return Err(AppError::Other(
            "Could not download any gallery images from Nexus/CurseForge CDN.".into(),
        ));
    }
    Ok(saved)
}

async fn check_nexus_upload_available(
    client: &reqwest::Client,
    api_key: &str,
    upload_id: &str,
) -> AppResult<bool> {
    let poll_resp = client
        .get(format!("{NEXUS_V3_BASE}/uploads/{upload_id}"))
        .header("apikey", api_key)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Failed verifying staged upload: {}", e.without_url())))?;
    let st = poll_resp.status();
    if st == reqwest::StatusCode::NOT_FOUND || st == reqwest::StatusCode::GONE {
        return Ok(false);
    }
    let body = poll_resp.text().await.unwrap_or_default();
    if !st.is_success() {
        return Ok(false);
    }
    let val: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
    let state_str = val
        .get("data")
        .and_then(|d| d.get("state"))
        .and_then(|s| s.as_str())
        .unwrap_or("");
    Ok(state_str.eq_ignore_ascii_case("available"))
}

async fn stage_nexus_archive(
    app: &AppHandle,
    client: &reqwest::Client,
    api_key: &str,
    archive_path: &std::path::PathBuf,
    filename: &str,
    file_size: u64,
) -> AppResult<String> {
    // Step 1: Create multipart upload session
    emit_progress_file(app, "Nexus Mods", "init", format!("Creating upload session for {filename}…"), 0, file_size, Some(filename));
    let init_resp = client
        .post(format!("{NEXUS_V3_BASE}/uploads/multipart"))
        .header("apikey", api_key)
        .header("accept", "application/json")
        .json(&serde_json::json!({
            "filename": filename,
            "size_bytes": file_size.to_string(),
        }))
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Failed starting Nexus upload: {}", e.without_url())))?;
    let init_status = init_resp.status();
    let init_body = init_resp.text().await.unwrap_or_default();
    if !init_status.is_success() {
        return Err(AppError::Nexus(parse_nexus_error(init_status, &init_body)));
    }
    let init_val: serde_json::Value = serde_json::from_str(&init_body)
        .map_err(|_| AppError::Nexus("Unreadable Nexus multipart upload response.".into()))?;
    let init_data = init_val.get("data").unwrap_or(&init_val);
    let upload_id = init_data
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AppError::Nexus("Nexus did not return an upload ID.".into()))?
        .to_string();
    let part_size_bytes = init_data
        .get("part_size_bytes")
        .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
        .filter(|n| *n > 0)
        .ok_or_else(|| AppError::Nexus("Nexus did not return a valid part_size_bytes.".into()))?;
    let part_urls: Vec<String> = init_data
        .get("part_presigned_urls")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let complete_url = init_data
        .get("complete_presigned_url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AppError::Nexus("Nexus did not return complete_presigned_url.".into()))?
        .to_string();
    if part_urls.is_empty() {
        return Err(AppError::Nexus("Nexus returned zero upload part URLs.".into()));
    }

    // Step 2: Upload each part to S3 presigned URLs (no apikey header sent to S3!)
    let s3_client = build_client(300)?;
    let mut parts: Vec<(usize, String)> = Vec::with_capacity(part_urls.len());
    let mut uploaded_bytes: u64 = 0;
    let total_parts = part_urls.len();

    for (idx, part_url) in part_urls.iter().enumerate() {
        let part_num = idx + 1;
        let offset = (idx as u64).saturating_mul(part_size_bytes);
        let remaining = file_size.saturating_sub(offset);
        let chunk_len = remaining.min(part_size_bytes) as usize;

        let path_clone = archive_path.clone();
        let chunk = tokio::task::spawn_blocking(move || -> AppResult<Vec<u8>> {
            let mut f = File::open(&path_clone)?;
            f.seek(SeekFrom::Start(offset))?;
            let mut buf = vec![0u8; chunk_len];
            f.read_exact(&mut buf)?;
            Ok(buf)
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()))??;

        emit_progress_file(
            app,
            "Nexus Mods",
            "uploading",
            format!("Uploading {filename} · part {part_num}/{total_parts}…"),
            uploaded_bytes,
            file_size,
            Some(filename),
        );

        let put_resp = s3_client
            .put(part_url)
            .header("Content-Type", "application/octet-stream")
            .body(chunk)
            .send()
            .await
            .map_err(|e| {
                AppError::Nexus(format!("Failed uploading part {part_num}: {}", e.without_url()))
            })?;
        if !put_resp.status().is_success() {
            let st = put_resp.status();
            let txt = put_resp.text().await.unwrap_or_default();
            return Err(AppError::Nexus(format!(
                "Part {part_num}/{total_parts} upload rejected (HTTP {st}): {}",
                txt.chars().take(180).collect::<String>()
            )));
        }
        let etag = put_resp
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| AppError::Nexus(format!("Part {part_num} missing ETag response header.")))?
            .trim_matches('"')
            .to_string();
        parts.push((part_num, etag));
        uploaded_bytes = uploaded_bytes.saturating_add(chunk_len as u64);
        emit_progress_file(
            app,
            "Nexus Mods",
            "uploading",
            format!("Uploaded {filename} · part {part_num}/{total_parts}"),
            uploaded_bytes,
            file_size,
            Some(filename),
        );
    }

    // Step 3: Complete S3 multipart upload
    emit_progress_file(app, "Nexus Mods", "completing", format!("Assembling {filename} on Nexus CDN…"), file_size, file_size, Some(filename));
    let xml_body = build_complete_multipart_xml(&parts);
    let comp_resp = s3_client
        .post(&complete_url)
        .header("Content-Type", "application/xml")
        .body(xml_body)
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Failed completing multipart upload: {}", e.without_url())))?;
    if !comp_resp.status().is_success() {
        let st = comp_resp.status();
        let txt = comp_resp.text().await.unwrap_or_default();
        return Err(AppError::Nexus(format!(
            "Could not complete multipart upload (HTTP {st}): {}",
            txt.chars().take(180).collect::<String>()
        )));
    }

    // Step 4: Finalise upload in Nexus v3
    emit_progress_file(app, "Nexus Mods", "finalising", format!("Finalising upload session for {filename}…"), file_size, file_size, Some(filename));
    let fin_resp = client
        .post(format!("{NEXUS_V3_BASE}/uploads/{upload_id}/finalise"))
        .header("apikey", api_key)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Failed finalising Nexus upload: {}", e.without_url())))?;
    if !fin_resp.status().is_success() {
        let st = fin_resp.status();
        let body = fin_resp.text().await.unwrap_or_default();
        return Err(AppError::Nexus(parse_nexus_error(st, &body)));
    }

    // Step 5: Poll until Nexus virus/upload state becomes "available"
    let mut delay_ms: u64 = 1500;
    let mut available = false;
    for attempt in 1..=45u32 {
        emit_progress_file(
            app,
            "Nexus Mods",
            "processing",
            format!("Waiting for Nexus upload processing · {filename} (check {attempt})…"),
            file_size,
            file_size,
            Some(filename),
        );
        let poll_resp = client
            .get(format!("{NEXUS_V3_BASE}/uploads/{upload_id}"))
            .header("apikey", api_key)
            .header("accept", "application/json")
            .send()
            .await
            .map_err(|e| AppError::Nexus(format!("Failed polling Nexus upload state: {}", e.without_url())))?;
        let st = poll_resp.status();
        let body = poll_resp.text().await.unwrap_or_default();
        if !st.is_success() {
            return Err(AppError::Nexus(parse_nexus_error(st, &body)));
        }
        let val: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
        let state_str = val
            .get("data")
            .and_then(|d| d.get("state"))
            .and_then(|s| s.as_str())
            .unwrap_or("");
        if state_str.eq_ignore_ascii_case("available") {
            available = true;
            break;
        }
        if matches!(state_str.to_ascii_lowercase().as_str(), "failed" | "rejected" | "error") {
            return Err(AppError::Nexus(format!(
                "Nexus upload processing failed with state '{state_str}'."
            )));
        }
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        delay_ms = ((delay_ms as f64) * 1.35).min(12_000.0) as u64;
    }
    if !available {
        return Err(AppError::Nexus(
            "Timed out waiting for Nexus Mods to finish processing the uploaded archive.".into(),
        ));
    }

    Ok(upload_id)
}

/// Phase 1 of Atomic Staged Publishing: uploads and finalises an archive in Nexus v3
/// staging storage without attaching it to the live mod page yet.
#[tauri::command]
pub async fn author_stage_nexus_upload(
    app: AppHandle,
    archive_path: String,
) -> AppResult<AuthorStagedNexusUpload> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Settings → Accounts first.".into())
    })?;
    let (resolved_path, filename, file_size) = validate_archive_path(&archive_path)?;
    let client = build_client(180)?;
    let upload_id = stage_nexus_archive(&app, &client, &api_key, &resolved_path, &filename, file_size).await?;
    emit_progress_file(
        &app,
        "Nexus Mods",
        "staged",
        format!("Staged {filename} privately on Nexus — ready for atomic publish"),
        file_size,
        file_size,
        Some(&filename),
    );
    Ok(AuthorStagedNexusUpload {
        upload_id,
        filename,
        size_bytes: file_size,
    })
}

#[tauri::command]
pub async fn author_publish_nexus(
    app: AppHandle,
    request: NexusPublishRequest,
) -> AppResult<AuthorPublishResult> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Settings → Accounts first.".into())
    })?;
    let category = validate_nexus_inputs(&request)?;
    let (archive_path, filename, file_size) = validate_archive_path(&request.archive_path)?;
    let client = build_client(180)?;

    // Resolve v3 mod ID if needed (required for creating a new file slot or adding a changelog)
    let mut v3_mod_id = request
        .v3_mod_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if v3_mod_id.is_none() {
        if let Some(scoped) = request.game_scoped_mod_id.filter(|n| *n > 0) {
            emit_progress_file(&app, "Nexus Mods", "resolving", format!("Resolving mod #{scoped}…"), 0, file_size, Some(&filename));
            v3_mod_id = Some(resolve_nexus_v3_mod_id(&client, &api_key, scoped).await?.0);
        }
    }
    let target_file_id = request
        .file_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if target_file_id.is_none() && v3_mod_id.is_none() {
        return Err(AppError::Config(
            "Provide either a Nexus Mod ID (to add a new file) or a File Slot ID (to update an existing file)."
                .into(),
        ));
    }

    // Steps 1–5: Reuse pre-staged upload_id if valid & still available, otherwise stage archive now
    let pre_staged = request
        .staged_upload_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let upload_id = if let Some(staged_id) = pre_staged {
        emit_progress_file(
            &app,
            "Nexus Mods",
            "verifying",
            format!("Verifying staged upload for {filename}…"),
            file_size,
            file_size,
            Some(&filename),
        );
        if check_nexus_upload_available(&client, &api_key, &staged_id).await.unwrap_or(false) {
            staged_id
        } else {
            stage_nexus_archive(&app, &client, &api_key, &archive_path, &filename, file_size).await?
        }
    } else {
        stage_nexus_archive(&app, &client, &api_key, &archive_path, &filename, file_size).await?
    };

    // Step 6: Publish file version or create new file slot
    let clean_desc = request
        .description
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let (published_id, action_label) = if let Some(ref file_id) = target_file_id {
        emit_progress_file(&app, "Nexus Mods", "publishing", format!("Creating new file version for {filename} on Nexus Mods…"), file_size, file_size, Some(&filename));
        let mut payload = serde_json::json!({
            "upload_id": upload_id,
            "name": request.display_name.trim(),
            "version": request.version.trim(),
            "file_category": category,
            "archive_existing_file": request.archive_existing_version,
            "allow_mod_manager_download": request.allow_mod_manager_download,
            "show_requirements_pop_up": request.show_requirements_pop_up,
            "update_mod_version": request.update_mod_version,
        });
        if category == "main" {
            payload["primary_mod_manager_download"] = serde_json::json!(request.primary_mod_manager_download);
        }
        if let Some(d) = clean_desc {
            payload["description"] = serde_json::json!(d);
        }
        let resp = client
            .post(format!("{NEXUS_V3_BASE}/mod-files/{file_id}/versions"))
            .header("apikey", &api_key)
            .header("accept", "application/json")
            .json(&payload)
            .send()
            .await
            .map_err(|e| AppError::Nexus(format!("Failed publishing mod file version: {}", e.without_url())))?;
        let st = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !st.is_success() {
            return Err(AppError::Nexus(parse_nexus_error(st, &body)));
        }
        let val: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
        let ver_id = val
            .pointer("/data/version/id")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .unwrap_or_else(|| file_id.clone());
        (ver_id, "Updated existing Nexus file slot")
    } else {
        let mod_id_v3 = v3_mod_id.clone().unwrap();
        emit_progress_file(&app, "Nexus Mods", "publishing", format!("Creating new file entry for {filename} on Nexus Mods…"), file_size, file_size, Some(&filename));
        let mut payload = serde_json::json!({
            "upload_id": upload_id,
            "mod_id": mod_id_v3,
            "name": request.display_name.trim(),
            "version": request.version.trim(),
            "file_category": category,
            "primary_mod_manager_download": category == "main" && request.primary_mod_manager_download,
            "allow_mod_manager_download": request.allow_mod_manager_download,
            "show_requirements_pop_up": request.show_requirements_pop_up,
            "update_mod_version": request.update_mod_version,
        });
        if let Some(d) = clean_desc {
            payload["description"] = serde_json::json!(d);
        }
        let resp = client
            .post(format!("{NEXUS_V3_BASE}/mod-files"))
            .header("apikey", &api_key)
            .header("accept", "application/json")
            .json(&payload)
            .send()
            .await
            .map_err(|e| AppError::Nexus(format!("Failed creating Nexus mod file: {}", e.without_url())))?;
        let st = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !st.is_success() {
            return Err(AppError::Nexus(parse_nexus_error(st, &body)));
        }
        let val: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
        let created_id = val
            .pointer("/data/id")
            .or_else(|| val.pointer("/data/file/id"))
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .unwrap_or_else(|| upload_id.clone());
        (created_id, "Added new Nexus file slot")
    };

    // Step 7: Append changelog if provided
    let mut changelog_note = String::new();
    if let (Some(cl), Some(mod_id_v3)) = (
        request.changelog.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        v3_mod_id.as_deref(),
    ) {
        emit_progress_file(&app, "Nexus Mods", "changelog", "Posting changelog entry…", file_size, file_size, Some(&filename));
        let cl_resp = client
            .post(format!("{NEXUS_V3_BASE}/mods/{mod_id_v3}/changelogs"))
            .header("apikey", &api_key)
            .header("accept", "application/json")
            .json(&serde_json::json!({
                "version": request.version.trim(),
                "changelog": cl,
            }))
            .send()
            .await;
        match cl_resp {
            Ok(r) if r.status().is_success() => changelog_note = " + changelog posted".into(),
            _ => changelog_note = " (file published; changelog could not be appended)".into(),
        }
    }

    let page_url = match request.game_scoped_mod_id.filter(|n| *n > 0) {
        Some(scoped) => format!(
            "https://www.nexusmods.com/{}/mods/{scoped}?tab=files",
            nexus::NEXUS_GAME_DOMAIN
        ),
        None => format!("https://www.nexusmods.com/{}", nexus::NEXUS_GAME_DOMAIN),
    };

    emit_progress_file(&app, "Nexus Mods", "done", format!("Published {filename} to Nexus Mods!"), file_size, file_size, Some(&filename));
    Ok(AuthorPublishResult {
        provider: "nexus".into(),
        id: published_id,
        url: page_url,
        message: format!("{action_label} v{}{changelog_note}.", request.version.trim()),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusCollectionModEntry {
    pub name: String,
    pub version: String,
    pub nexus_mod_id: i64,
    pub file_id: Option<i64>,
    pub file_name: Option<String>,
    pub size_bytes: Option<u64>,
    pub optional: bool,
    pub phase: u32,
    pub author: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusCollectionExportRequest {
    pub name: String,
    pub author: String,
    pub summary: String,
    pub description: String,
    pub game_domain: Option<String>,
    pub output_zip_path: String,
    pub mods: Vec<NexusCollectionModEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusCollectionPushRequest {
    pub collection_id: String,
    pub name: String,
    pub summary: String,
    pub description: String,
    pub category_id: Option<i64>,
    pub author: String,
    pub game_domain: Option<String>,
    pub mods: Vec<NexusCollectionModEntry>,
    pub push_revision: bool,
}

fn build_vortex_collection_json(
    name: &str,
    author: &str,
    summary: &str,
    description: &str,
    domain: &str,
    mods: &[NexusCollectionModEntry],
) -> serde_json::Value {
    let mod_entries: Vec<serde_json::Value> = mods
        .iter()
        .filter(|m| m.nexus_mod_id > 0)
        .map(|m| {
            let mut source = serde_json::json!({
                "type": "nexus",
                "modId": m.nexus_mod_id,
                "updatePolicy": "latest",
                "adultContent": false,
            });
            if let Some(fid) = m.file_id.filter(|n| *n > 0) {
                source["fileId"] = serde_json::json!(fid);
            }
            if let Some(sz) = m.size_bytes.filter(|n| *n > 0) {
                source["fileSize"] = serde_json::json!(sz);
            }
            if let Some(ref fnm) = m.file_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                source["logicalFilename"] = serde_json::json!(fnm);
            }
            let mut obj = serde_json::json!({
                "name": m.name.trim(),
                "version": if m.version.trim().is_empty() { "1.0.0" } else { m.version.trim() },
                "optional": m.optional,
                "domainName": domain,
                "source": source,
                "phase": m.phase,
            });
            if let Some(ref a) = m.author.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                obj["author"] = serde_json::json!(a);
            }
            if let Some(ref n) = m.notes.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                obj["instructions"] = serde_json::json!(n);
            }
            obj
        })
        .collect();

    serde_json::json!({
        "info": {
            "author": if author.trim().is_empty() { "Unknown" } else { author.trim() },
            "authorUrl": "",
            "name": name.trim(),
            "description": description.trim(),
            "summary": summary.trim(),
            "installInstructions": "",
            "domainName": domain,
            "gameVersions": [],
        },
        "mods": mod_entries,
        "modRules": [],
    })
}

fn write_collection_zip_bytes(collection_json: &serde_json::Value) -> AppResult<Vec<u8>> {
    use std::io::Write;
    let pretty = serde_json::to_string_pretty(collection_json)
        .map_err(|e| AppError::Other(format!("Failed serializing collection.json: {e}")))?;
    let mut cursor = std::io::Cursor::new(Vec::new());
    {
        let mut zw = zip::ZipWriter::new(&mut cursor);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        zw.start_file("collection.json", opts)
            .map_err(|e| AppError::Archive(format!("Failed creating collection.json entry: {e}")))?;
        zw.write_all(pretty.as_bytes())?;
        zw.finish()
            .map_err(|e| AppError::Archive(format!("Failed finishing collection archive: {e}")))?;
    }
    Ok(cursor.into_inner())
}

#[tauri::command]
pub fn author_export_nexus_collection(
    request: NexusCollectionExportRequest,
) -> AppResult<AuthorPublishResult> {
    if request.name.trim().is_empty() {
        return Err(AppError::Config("Enter a collection name first.".into()));
    }
    let out_path = std::path::PathBuf::from(request.output_zip_path.trim());
    if request.output_zip_path.trim().is_empty() {
        return Err(AppError::Config("Choose an output path for the collection archive.".into()));
    }
    let domain = request
        .game_domain
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(nexus::NEXUS_GAME_DOMAIN);
    let manifest = build_vortex_collection_json(
        &request.name,
        &request.author,
        &request.summary,
        &request.description,
        domain,
        &request.mods,
    );
    let zip_bytes = write_collection_zip_bytes(&manifest)?;
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(&out_path, &zip_bytes)?;
    let count = request.mods.iter().filter(|m| m.nexus_mod_id > 0).count();
    Ok(AuthorPublishResult {
        provider: "nexus".into(),
        id: out_path.to_string_lossy().to_string(),
        url: format!("https://next.nexusmods.com/{domain}/collections"),
        message: format!(
            "Exported Vortex/Nexus collection bundle ({count} mod{}) to {}",
            if count == 1 { "" } else { "s" },
            out_path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| out_path.to_string_lossy().to_string())
        ),
    })
}

#[tauri::command]
pub async fn author_push_nexus_collection(
    app: AppHandle,
    request: NexusCollectionPushRequest,
) -> AppResult<AuthorPublishResult> {
    let api_key = nexus::get_api_key().ok_or_else(|| {
        AppError::Nexus("Save your Nexus Personal API Key in Settings → Accounts first.".into())
    })?;
    let cid = request.collection_id.trim();
    if cid.is_empty() {
        return Err(AppError::Config(
            "Enter an existing Nexus Collection ID or slug first (create the collection shell on Nexus first, then Sync updates it directly).".into(),
        ));
    }
    let name = request.name.trim();
    if name.len() < 3 || name.len() > 36 {
        return Err(AppError::Config(
            "Nexus Mods requires collection names to be between 3 and 36 characters.".into(),
        ));
    }
    let domain = request
        .game_domain
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(nexus::NEXUS_GAME_DOMAIN);
    let client = build_client(120)?;

    // 1. Update collection metadata via PATCH /v3/collections/{id}
    let mut patch_body = serde_json::json!({
        "name": name,
        "summary": request.summary.trim().chars().take(255).collect::<String>(),
        "description": request.description.trim(),
    });
    if let Some(cat_id) = request.category_id.filter(|n| *n > 0) {
        patch_body["category_id"] = serde_json::json!(cat_id);
    }
    let patch_resp = client
        .patch(format!("{NEXUS_V3_BASE}/collections/{cid}"))
        .header("apikey", &api_key)
        .header("accept", "application/json")
        .json(&patch_body)
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Failed updating Nexus collection details: {}", e.without_url())))?;
    let patch_st = patch_resp.status();
    if !patch_st.is_success() {
        let body = patch_resp.text().await.unwrap_or_default();
        return Err(AppError::Nexus(parse_nexus_error(patch_st, &body)));
    }

    let mut note = "Updated collection details on Nexus Mods".to_string();

    // 2. Optionally upload collection.json archive and create a new draft revision via POST /v3/collections/{id}/revisions
    if request.push_revision && request.mods.iter().any(|m| m.nexus_mod_id > 0) {
        let manifest = build_vortex_collection_json(
            name,
            &request.author,
            &request.summary,
            &request.description,
            domain,
            &request.mods,
        );
        let zip_bytes = write_collection_zip_bytes(&manifest)?;
        let tmp_dir = std::env::temp_dir().join("dragonwilds-sync-collections");
        std::fs::create_dir_all(&tmp_dir)?;
        let safe_slug: String = name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        let tmp_file = tmp_dir.join(format!("{safe_slug}_collection.zip"));
        std::fs::write(&tmp_file, &zip_bytes)?;
        let filename = tmp_file
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "collection.zip".into());
        let upload_id = stage_nexus_archive(
            &app,
            &client,
            &api_key,
            &tmp_file,
            &filename,
            zip_bytes.len() as u64,
        )
        .await;
        let _ = std::fs::remove_file(&tmp_file);
        let upload_id = upload_id?;

        let rev_resp = client
            .post(format!("{NEXUS_V3_BASE}/collections/{cid}/revisions"))
            .header("apikey", &api_key)
            .header("accept", "application/json")
            .json(&serde_json::json!({
                "upload_id": upload_id,
                "collection_data": manifest,
            }))
            .send()
            .await
            .map_err(|e| AppError::Nexus(format!("Failed creating Nexus collection revision: {}", e.without_url())))?;
        let rev_st = rev_resp.status();
        let rev_body = rev_resp.text().await.unwrap_or_default();
        if !rev_st.is_success() {
            return Err(AppError::Nexus(parse_nexus_error(rev_st, &rev_body)));
        }
        note.push_str(" + uploaded new draft revision");
    }

    Ok(AuthorPublishResult {
        provider: "nexus".into(),
        id: cid.to_string(),
        url: format!("https://next.nexusmods.com/{domain}/collections/{cid}"),
        message: format!("{note}."),
    })
}

#[tauri::command]
pub async fn author_curseforge_game_versions() -> AppResult<Vec<AuthorCurseForgeVersion>> {
    let token = read_keyring_secret(CF_AUTHOR_KEY_USER).ok_or_else(|| {
        AppError::CurseForge("Save your CurseForge Author API token in Author → My Mods first.".into())
    })?;
    let client = build_client(20)?;
    let resp = client
        .get(format!("{CURSEFORGE_UPLOAD_BASE}/game/versions"))
        .header("X-Api-Token", &token)
        .send()
        .await
        .map_err(|e| AppError::CurseForge(format!("Failed loading CurseForge game versions: {}", e.without_url())))?;
    let st = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !st.is_success() {
        return Err(AppError::CurseForge(format!(
            "CurseForge game versions request failed (HTTP {st})."
        )));
    }
    let arr: Vec<serde_json::Value> = serde_json::from_str(&body)
        .map_err(|_| AppError::CurseForge("Unreadable CurseForge game versions response.".into()))?;
    let mut versions: Vec<AuthorCurseForgeVersion> = arr
        .into_iter()
        .filter_map(|v| {
            let id = v.get("id").and_then(|x| x.as_i64())?;
            let name = v.get("name").and_then(|x| x.as_str())?.to_string();
            let slug = v
                .get("slug")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let game_version_type_id = v.get("gameVersionTypeID").and_then(|x| x.as_i64());
            Some(AuthorCurseForgeVersion {
                id,
                name,
                slug,
                game_version_type_id,
            })
        })
        .collect();
    versions.sort_by(|a, b| b.id.cmp(&a.id));
    Ok(versions)
}

#[tauri::command]
pub async fn author_publish_curseforge(
    app: AppHandle,
    request: CurseForgePublishRequest,
) -> AppResult<AuthorPublishResult> {
    let token = read_keyring_secret(CF_AUTHOR_KEY_USER).ok_or_else(|| {
        AppError::CurseForge("Save your CurseForge Author API token in Author → My Mods first.".into())
    })?;
    let metadata = build_curseforge_metadata_json(&request)?;
    let (archive_path, filename, file_size) = validate_archive_path(&request.archive_path)?;

    emit_progress_file(&app, "CurseForge", "uploading", format!("Uploading {filename} to CurseForge…"), 0, file_size, Some(&filename));
    let bytes = tokio::fs::read(&archive_path).await?;
    let file_part = reqwest::multipart::Part::bytes(bytes)
        .file_name(filename.clone())
        .mime_str("application/octet-stream")
        .map_err(|e| AppError::CurseForge(e.to_string()))?;
    let form = reqwest::multipart::Form::new()
        .text("metadata", metadata.to_string())
        .part("file", file_part);

    let client = build_client(300)?;
    let url = format!("{CURSEFORGE_UPLOAD_BASE}/projects/{}/upload-file", request.project_id);
    let resp = client
        .post(&url)
        .header("X-Api-Token", &token)
        .multipart(form)
        .send()
        .await
        .map_err(|e| AppError::CurseForge(format!("CurseForge upload failed: {}", e.without_url())))?;
    let st = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !st.is_success() {
        let snippet: String = body.trim().chars().take(240).collect();
        return Err(AppError::CurseForge(format!(
            "CurseForge rejected upload (HTTP {st}): {snippet}"
        )));
    }
    let val: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
    let file_id = val
        .get("id")
        .and_then(|v| v.as_i64())
        .map(|n| n.to_string())
        .unwrap_or_else(|| "uploaded".into());

    emit_progress_file(&app, "CurseForge", "done", format!("Uploaded {filename} to CurseForge!"), file_size, file_size, Some(&filename));
    Ok(AuthorPublishResult {
        provider: "curseforge".into(),
        id: file_id.clone(),
        url: format!("https://authors.curseforge.com/#/projects/{}/files", request.project_id),
        message: format!("Uploaded {filename} to CurseForge project #{} (File #{file_id}).", request.project_id),
    })
}

#[tauri::command]
pub async fn author_list_github_repos() -> AppResult<Vec<AuthorGitHubRepo>> {
    let token = read_keyring_secret(GH_AUTHOR_KEY_USER).ok_or_else(|| {
        AppError::Config("Save a GitHub Personal Access Token in Author → My Mods first.".into())
    })?;
    let client = build_client(20)?;
    let resp = client
        .get(format!("{GITHUB_API_BASE}/user/repos?sort=updated&per_page=50&affiliation=owner,collaborator"))
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|e| AppError::Other(format!("Could not fetch GitHub repositories: {}", e.without_url())))?;
    let st = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !st.is_success() {
        return Err(AppError::Config(format!(
            "GitHub repository list failed (HTTP {st})."
        )));
    }
    let arr: Vec<serde_json::Value> = serde_json::from_str(&body).unwrap_or_default();
    let repos = arr
        .into_iter()
        .filter_map(|r| {
            let full_name = r.get("full_name").and_then(|v| v.as_str())?.to_string();
            let name = r.get("name").and_then(|v| v.as_str())?.to_string();
            let html_url = r.get("html_url").and_then(|v| v.as_str())?.to_string();
            Some(AuthorGitHubRepo {
                full_name,
                name,
                private: r.get("private").and_then(|v| v.as_bool()).unwrap_or(false),
                html_url,
                description: r
                    .get("description")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                updated_at: r
                    .get("updated_at")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
            })
        })
        .collect();
    Ok(repos)
}

#[tauri::command]
pub async fn author_publish_github(
    app: AppHandle,
    request: GitHubPublishRequest,
) -> AppResult<AuthorPublishResult> {
    let token = read_keyring_secret(GH_AUTHOR_KEY_USER).ok_or_else(|| {
        AppError::Config("Save a GitHub Personal Access Token in Author → My Mods first.".into())
    })?;
    let repo = request.repo.trim();
    if !crate::mod_identity::valid_repo(repo) {
        return Err(AppError::Config(
            "Enter a valid GitHub repository as owner/repo.".into(),
        ));
    }
    let tag = request.tag_name.trim();
    if tag.is_empty() || tag.chars().any(char::is_whitespace) {
        return Err(AppError::Config(
            "Enter a valid GitHub release tag without spaces (e.g. v1.0.0).".into(),
        ));
    }
    let (archive_path, filename, file_size) = validate_archive_path(&request.archive_path)?;
    let client = build_client(300)?;

    emit_progress(&app, "GitHub", "creating", format!("Creating GitHub release {tag} on {repo}…"), 0, file_size);
    let create_resp = client
        .post(format!("{GITHUB_API_BASE}/repos/{repo}/releases"))
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .json(&serde_json::json!({
            "tag_name": tag,
            "name": if request.release_name.trim().is_empty() { tag } else { request.release_name.trim() },
            "body": request.body.trim(),
            "draft": request.draft,
            "prerelease": request.prerelease,
        }))
        .send()
        .await
        .map_err(|e| AppError::Other(format!("Failed creating GitHub release: {}", e.without_url())))?;
    let create_st = create_resp.status();
    let create_body = create_resp.text().await.unwrap_or_default();
    if !create_st.is_success() {
        let snippet: String = create_body.trim().chars().take(240).collect();
        return Err(AppError::Config(format!(
            "GitHub rejected release creation (HTTP {create_st}): {snippet}"
        )));
    }
    let release: serde_json::Value = serde_json::from_str(&create_body)
        .map_err(|_| AppError::Other("Unreadable GitHub release response.".into()))?;
    let release_id = release
        .get("id")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| AppError::Other("GitHub did not return a release ID.".into()))?;
    let html_url = release
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    // Upload mod archive asset
    emit_progress(&app, "GitHub", "uploading", format!("Uploading {filename} to GitHub Release…"), 0, file_size);
    let archive_bytes = tokio::fs::read(&archive_path).await?;
    let sha_hex = hex::encode(Sha256::digest(&archive_bytes));
    let encoded_name = percent_encoding::utf8_percent_encode(&filename, percent_encoding::NON_ALPHANUMERIC).to_string();
    let upload_url = format!("{GITHUB_UPLOAD_BASE}/repos/{repo}/releases/{release_id}/assets?name={encoded_name}");
    let up_resp = client
        .post(&upload_url)
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .header("Content-Type", "application/octet-stream")
        .body(archive_bytes)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("Failed uploading GitHub release asset: {}", e.without_url())))?;
    if !up_resp.status().is_success() {
        let st = up_resp.status();
        let body = up_resp.text().await.unwrap_or_default();
        return Err(AppError::Other(format!(
            "GitHub asset upload failed (HTTP {st}): {}",
            body.chars().take(180).collect::<String>()
        )));
    }

    // Optionally upload SHA256SUMS.txt
    if request.upload_sha256 {
        let sums = format!("{sha_hex}  {filename}\n");
        let sums_url = format!("{GITHUB_UPLOAD_BASE}/repos/{repo}/releases/{release_id}/assets?name=SHA256SUMS.txt");
        let _ = client
            .post(&sums_url)
            .header("Authorization", format!("Bearer {token}"))
            .header("Accept", "application/vnd.github+json")
            .header("Content-Type", "text/plain; charset=utf-8")
            .body(sums)
            .send()
            .await;
    }

    emit_progress(&app, "GitHub", "done", "Published GitHub Release!", file_size, file_size);
    Ok(AuthorPublishResult {
        provider: "github".into(),
        id: release_id.to_string(),
        url: html_url,
        message: format!(
            "Published GitHub {} {tag} on {repo} ({filename}).",
            if request.draft { "draft release" } else { "release" }
        ),
    })
}

// =========================================================================
// YouTube Channel & YouTube Studio Integration (No OAuth wall required)
// =========================================================================

const YOUTUBE_CHANNEL_SETTING_KEY: &str = "author_youtube_channel_v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorYouTubeVideo {
    pub video_id: String,
    pub title: String,
    pub url: String,
    pub thumbnail_url: String,
    pub published_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorYouTubeChannel {
    pub channel_id: String,
    pub handle: Option<String>,
    pub title: String,
    pub channel_url: String,
    pub studio_upload_url: String,
    pub studio_videos_url: String,
    pub videos: Vec<AuthorYouTubeVideo>,
    pub updated_at: String,
}

fn is_valid_yt_channel_id(s: &str) -> bool {
    s.starts_with("UC")
        && s.len() >= 18
        && s.len() <= 36
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn extract_yt_channel_id_from_input(raw: &str) -> (Option<String>, Option<String>, Option<String>) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return (None, None, None);
    }
    if is_valid_yt_channel_id(trimmed) {
        return (Some(trimmed.to_string()), None, None);
    }
    if let Some(handle) = trimmed.strip_prefix('@') {
        let clean: String = handle
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
            .collect();
        if !clean.is_empty() {
            let h = format!("@{clean}");
            return (
                None,
                Some(h.clone()),
                Some(format!("https://www.youtube.com/{h}")),
            );
        }
    }
    let with_scheme = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    if let Ok(url) = url::Url::parse(&with_scheme) {
        let host = url.host_str().unwrap_or("").to_ascii_lowercase();
        let allowed = host == "youtube.com"
            || host == "www.youtube.com"
            || host == "m.youtube.com"
            || host == "studio.youtube.com";
        if allowed {
            let segs: Vec<&str> = url
                .path_segments()
                .map(|s| s.filter(|p| !p.is_empty()).collect())
                .unwrap_or_default();
            if segs.len() >= 2 && segs[0].eq_ignore_ascii_case("channel") && is_valid_yt_channel_id(segs[1]) {
                return (Some(segs[1].to_string()), None, None);
            }
            if let Some(first) = segs.first() {
                if first.starts_with('@') && first.len() > 1 {
                    let h = (*first).to_string();
                    return (
                        None,
                        Some(h.clone()),
                        Some(format!("https://www.youtube.com/{h}")),
                    );
                }
                if (first.eq_ignore_ascii_case("c") || first.eq_ignore_ascii_case("user"))
                    && segs.len() >= 2
                {
                    return (
                        None,
                        None,
                        Some(format!("https://www.youtube.com/{}/{}", segs[0], segs[1])),
                    );
                }
            }
        }
    }
    (None, None, None)
}

fn extract_yt_channel_id_from_html(html: &str) -> Option<String> {
    let patterns = [
        r#""externalId":"(UC[A-Za-z0-9_-]{18,34})""#,
        r#""channelId":"(UC[A-Za-z0-9_-]{18,34})""#,
        r#"channel_id=(UC[A-Za-z0-9_-]{18,34})"#,
        r#"https://www\.youtube\.com/channel/(UC[A-Za-z0-9_-]{18,34})"#,
    ];
    for pat in patterns {
        if let Ok(re) = regex::Regex::new(pat) {
            if let Some(cap) = re.captures(html).and_then(|c| c.get(1)) {
                let id = cap.as_str();
                if is_valid_yt_channel_id(id) {
                    return Some(id.to_string());
                }
            }
        }
    }
    None
}

fn parse_youtube_atom_feed(xml: &str) -> (Option<String>, Vec<AuthorYouTubeVideo>) {
    use quick_xml::events::Event;
    use quick_xml::Reader;

    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();

    let mut channel_title: Option<String> = None;
    let mut in_entry = false;
    let mut current_tag = String::new();
    let mut cur_id = String::new();
    let mut cur_title = String::new();
    let mut cur_pub = String::new();
    let mut videos = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let name = String::from_utf8_lossy(e.name().as_ref()).to_string();
                if name == "entry" {
                    in_entry = true;
                    cur_id.clear();
                    cur_title.clear();
                    cur_pub.clear();
                } else {
                    current_tag = name;
                }
            }
            Ok(Event::Text(e)) => {
                let txt = e.unescape().map(|c| c.into_owned()).unwrap_or_default();
                if txt.is_empty() {
                    continue;
                }
                if !in_entry {
                    if current_tag == "title" && channel_title.is_none() {
                        channel_title = Some(txt);
                    }
                } else {
                    match current_tag.as_str() {
                        "yt:videoId" | "videoId" => cur_id = txt,
                        "title" if cur_title.is_empty() => cur_title = txt,
                        "published" if cur_pub.is_empty() => cur_pub = txt,
                        _ => {}
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let name = String::from_utf8_lossy(e.name().as_ref()).to_string();
                if name == "entry" {
                    if !cur_id.is_empty() {
                        videos.push(AuthorYouTubeVideo {
                            video_id: cur_id.clone(),
                            title: if cur_title.is_empty() {
                                "YouTube Video".into()
                            } else {
                                cur_title.clone()
                            },
                            url: format!("https://www.youtube.com/watch?v={cur_id}"),
                            thumbnail_url: format!("https://i.ytimg.com/vi/{cur_id}/hqdefault.jpg"),
                            published_at: cur_pub.clone(),
                        });
                    }
                    in_entry = false;
                }
                current_tag.clear();
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    (channel_title, videos)
}

#[tauri::command]
pub fn author_get_youtube_channel(
    state: tauri::State<'_, crate::AppState>,
) -> AppResult<Option<AuthorYouTubeChannel>> {
    let raw = state
        .db
        .get_setting(YOUTUBE_CHANNEL_SETTING_KEY)
        .ok()
        .flatten();
    let Some(json_str) = raw.filter(|s| !s.trim().is_empty()) else {
        return Ok(None);
    };
    Ok(serde_json::from_str::<AuthorYouTubeChannel>(&json_str).ok())
}

#[tauri::command]
pub fn author_unlink_youtube_channel(state: tauri::State<'_, crate::AppState>) -> AppResult<()> {
    let _ = state.db.set_setting(YOUTUBE_CHANNEL_SETTING_KEY, "");
    Ok(())
}

#[tauri::command]
pub async fn author_link_youtube_channel(
    state: tauri::State<'_, crate::AppState>,
    channel_input: String,
) -> AppResult<AuthorYouTubeChannel> {
    let (direct_id, handle, page_url) = extract_yt_channel_id_from_input(&channel_input);
    let client = build_client(20)?;

    let channel_id = match direct_id {
        Some(id) => id,
        None => {
            let url = page_url.ok_or_else(|| {
                AppError::Config(
                    "Enter your YouTube @handle (e.g. @Jonesing4Space), channel URL, Studio URL, or UC… Channel ID.".into(),
                )
            })?;
            let resp = client
                .get(&url)
                .header("Accept-Language", "en-US,en;q=0.9")
                .send()
                .await
                .map_err(|e| {
                    AppError::Other(format!(
                        "Could not reach YouTube channel page: {}",
                        e.without_url()
                    ))
                })?;
            if !resp.status().is_success() {
                return Err(AppError::Other(format!(
                    "YouTube returned HTTP {} for that channel. Double-check the @handle or paste your UC… Channel ID.",
                    resp.status()
                )));
            }
            let html = resp.text().await.unwrap_or_default();
            extract_yt_channel_id_from_html(&html).ok_or_else(|| {
                AppError::Other(
                    "Could not resolve a YouTube Channel ID from that page. Paste your YouTube Studio URL (studio.youtube.com/channel/UC…) or UC… Channel ID directly.".into(),
                )
            })?
        }
    };

    let feed_url = format!("https://www.youtube.com/feeds/videos.xml?channel_id={channel_id}");
    let feed_resp = client
        .get(&feed_url)
        .header("Accept", "application/atom+xml, application/xml, text/xml")
        .send()
        .await
        .map_err(|e| {
            AppError::Other(format!(
                "Could not fetch YouTube channel feed: {}",
                e.without_url()
            ))
        })?;
    let (title, videos) = if feed_resp.status().is_success() {
        let xml = feed_resp.text().await.unwrap_or_default();
        parse_youtube_atom_feed(&xml)
    } else {
        (None, Vec::new())
    };

    let display_title = title
        .or_else(|| handle.clone())
        .unwrap_or_else(|| channel_id.clone());
    let channel_url = handle
        .as_ref()
        .map(|h| format!("https://www.youtube.com/{h}"))
        .unwrap_or_else(|| format!("https://www.youtube.com/channel/{channel_id}"));

    let channel = AuthorYouTubeChannel {
        channel_id: channel_id.clone(),
        handle,
        title: display_title,
        channel_url,
        studio_upload_url: format!(
            "https://studio.youtube.com/channel/{channel_id}/videos/upload?d=ud"
        ),
        studio_videos_url: format!(
            "https://studio.youtube.com/channel/{channel_id}/videos/upload"
        ),
        videos,
        updated_at: chrono::Utc::now().to_rfc3339(),
    };

    if let Ok(encoded) = serde_json::to_string(&channel) {
        let _ = state.db.set_setting(YOUTUBE_CHANNEL_SETTING_KEY, &encoded);
    }

    Ok(channel)
}

// =========================================================================
// Polite Mod Board & Author Post/Bug Notification Watcher (Zero 429 spam!)
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthoredModBoardSnapshot {
    pub v3_id: String,
    pub mod_id: i64,
    pub name: String,
    pub open_bug_count: i64,
    #[serde(default)]
    pub comment_count: i64,
    #[serde(default)]
    pub quarantined_file_count: i64,
    #[serde(default)]
    pub pending_media_count: i64,
    pub posts_url: String,
    pub bugs_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowedNexusBoardSnapshot {
    pub mod_id: i64,
    pub name: String,
    pub version: String,
    pub updated_at: String,
    pub endorsements: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowedGitHubBoardSnapshot {
    pub repo: String,
    pub latest_issue_number: i64,
    pub latest_issue_title: String,
    pub latest_updated_at: String,
    pub comments_count: i64,
    pub html_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurseForgeBoardSnapshot {
    pub project_id: i64,
    pub name: String,
    pub status_code: i64,
    pub status_label: String,
    pub latest_file_id: Option<i64>,
    pub latest_file_name: String,
    pub latest_file_date: String,
    pub date_modified: String,
    pub downloads: i64,
    pub page_url: String,
    pub files_url: String,
    pub is_authored: bool,
}

fn curseforge_status_label(code: i64) -> &'static str {
    match code {
        1 => "New",
        2 => "Changes Required",
        3 => "Under Soft Review",
        4 => "Approved",
        5 => "Rejected",
        6 => "Changes Made",
        7 => "Inactive",
        8 => "Abandoned",
        9 => "Deleted",
        10 => "Under Review",
        _ => "Unknown",
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModBoardsPollResult {
    pub nexus_unread_notifications: Option<i64>,
    pub authored_mods: Vec<AuthoredModBoardSnapshot>,
    pub recent_nexus_bugs: Vec<AuthorNexusModBug>,
    pub curseforge_projects: Vec<CurseForgeBoardSnapshot>,
    pub followed_nexus: Vec<FollowedNexusBoardSnapshot>,
    pub followed_github: Vec<FollowedGitHubBoardSnapshot>,
}

#[tauri::command]
pub async fn author_poll_mod_boards(
    state: tauri::State<'_, crate::AppState>,
    followed_nexus_ids: Vec<i64>,
    followed_github_repos: Vec<String>,
    followed_curseforge_ids: Option<Vec<i64>>,
) -> AppResult<ModBoardsPollResult> {
    let client = build_client(18)?;
    let api_key = nexus::get_api_key();

    // 1. Authored mods open bug counts (reuses 3-min TEAM_MODS_CACHE -> zero extra 429 load!)
    //    AND fetch the actual live open Nexus bug reports across all authored/team mods in 1 v3 call!
    let mut authored_mods = Vec::new();
    let mut recent_nexus_bugs = Vec::new();
    if let Some(ref key) = api_key {
        if let Ok(mods) = author_list_nexus_mods(Some(true), Some(false)).await {
            for m in mods {
                if m.mod_id > 0 {
                    authored_mods.push(AuthoredModBoardSnapshot {
                        v3_id: m.v3_id,
                        mod_id: m.mod_id,
                        name: m.name,
                        open_bug_count: m.open_bug_count,
                        comment_count: m.comment_count,
                        quarantined_file_count: m.quarantined_file_count,
                        pending_media_count: m.pending_media_count,
                        posts_url: format!("{}?tab=posts", m.page_url),
                        bugs_url: m.bugs_url,
                    });
                }
            }
        }
        let bugs_url = format!("{NEXUS_V3_BASE}/mod-bugs?state=open&sort=last_activity&page=1&page_size=25");
        if let Ok((st, body)) = nexus_get_paced(&client, &bugs_url, key, "Could not load open Nexus bugs").await {
            if st.is_success() {
                let val: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
                recent_nexus_bugs = parse_nexus_mod_bugs_response(&val);
            }
        }
    }

    // 2. Single batched Nexus GraphQL v2 query for ALL followed mod IDs + user's Nexus account notification count
    let mut nexus_unread_notifications: Option<i64> = None;
    let mut followed_nexus = Vec::new();
    let nexus_user = state
        .db
        .get_setting("verified_nexus_username")
        .ok()
        .flatten()
        .filter(|s| !s.trim().is_empty());

    let unique_ids: Vec<i64> = {
        let mut seen = std::collections::HashSet::new();
        followed_nexus_ids
            .into_iter()
            .filter(|id| *id > 0 && seen.insert(*id))
            .take(40)
            .collect()
    };

    if !unique_ids.is_empty() || (api_key.is_some() && nexus_user.is_some()) {
        let mut query_parts = Vec::new();
        if !unique_ids.is_empty() {
            let ids_lit = unique_ids
                .iter()
                .map(|id| format!(r#"{{ gameDomain: "{}", modId: {id} }}"#, nexus::NEXUS_GAME_DOMAIN))
                .collect::<Vec<_>>()
                .join(", ");
            query_parts.push(format!(
                "mods: legacyModsByDomain(ids: [{ids_lit}]) {{ nodes {{ modId name version updatedAt endorsements }} }}"
            ));
        }
        if let Some(ref uname) = nexus_user {
            if api_key.is_some() {
                let escaped = uname.replace('\\', "\\\\").replace('"', "\\\"");
                query_parts.push(format!(
                    r#"me: userByName(name: "{escaped}") {{ fullPageNotificationCount }}"#
                ));
            }
        }
        if !query_parts.is_empty() {
            let gql = format!("{{ {} }}", query_parts.join(" "));
            let mut req = client
                .post(NEXUS_GQL_URL)
                .header("content-type", "application/json")
                .json(&serde_json::json!({ "query": gql }));
            if let Some(ref key) = api_key {
                req = req.header("apikey", key);
            }
            if let Ok(resp) = req.send().await {
                if resp.status().is_success() {
                    if let Ok(val) = resp.json::<serde_json::Value>().await {
                        if let Some(n) = val
                            .pointer("/data/me/fullPageNotificationCount")
                            .and_then(|v| v.as_i64())
                        {
                            nexus_unread_notifications = Some(n);
                        }
                        if let Some(nodes) = val
                            .pointer("/data/mods/nodes")
                            .and_then(|v| v.as_array())
                        {
                            for node in nodes {
                                let Some(mid) = node.get("modId").and_then(|v| v.as_i64()) else {
                                    continue;
                                };
                                followed_nexus.push(FollowedNexusBoardSnapshot {
                                    mod_id: mid,
                                    name: node
                                        .get("name")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("Mod")
                                        .to_string(),
                                    version: node
                                        .get("version")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string(),
                                    updated_at: node
                                        .get("updatedAt")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string(),
                                    endorsements: node
                                        .get("endorsements")
                                        .and_then(|v| v.as_i64())
                                        .unwrap_or(0),
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    // 3. Followed GitHub repos (public issues/comments — max 6 per poll)
    let mut followed_github = Vec::new();
    let gh_token = read_keyring_secret(GH_AUTHOR_KEY_USER);
    for raw_repo in followed_github_repos.into_iter().take(6) {
        let repo = raw_repo
            .trim()
            .trim_start_matches("https://github.com/")
            .trim_matches('/')
            .to_string();
        if !repo.contains('/') {
            continue;
        }
        let url = format!("{GITHUB_API_BASE}/repos/{repo}/issues?sort=updated&direction=desc&per_page=1");
        let mut req = client
            .get(&url)
            .header("Accept", "application/vnd.github+json");
        if let Some(ref tok) = gh_token {
            req = req.header("Authorization", format!("Bearer {tok}"));
        }
        if let Ok(resp) = req.send().await {
            if resp.status().is_success() {
                if let Ok(arr) = resp.json::<Vec<serde_json::Value>>().await {
                    if let Some(issue) = arr.first() {
                        followed_github.push(FollowedGitHubBoardSnapshot {
                            repo: repo.clone(),
                            latest_issue_number: issue
                                .get("number")
                                .and_then(|v| v.as_i64())
                                .unwrap_or(0),
                            latest_issue_title: issue
                                .get("title")
                                .and_then(|v| v.as_str())
                                .unwrap_or("Issue")
                                .to_string(),
                            latest_updated_at: issue
                                .get("updated_at")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            comments_count: issue
                                .get("comments")
                                .and_then(|v| v.as_i64())
                                .unwrap_or(0),
                            html_url: issue
                                .get("html_url")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                        });
                    }
                }
            }
        }
    }

    // 4. Batched CurseForge project status & update watcher (authored workspace links + followed CF boards)
    let mut curseforge_projects = Vec::new();
    if let Some(cf_key) = crate::curseforge::get_curseforge_api_key() {
        let mut authored_cf_ids = std::collections::HashSet::new();
        let mut all_cf_ids = Vec::new();
        let mut seen_cf = std::collections::HashSet::new();

        if let Ok(links) = load_workspace_links_from_disk(&state.data_dir) {
            for link in links {
                if let Some(pid) = link.curseforge_project_id.filter(|n| *n > 0) {
                    authored_cf_ids.insert(pid);
                    if seen_cf.insert(pid) {
                        all_cf_ids.push(pid);
                    }
                }
            }
        }
        for pid in followed_curseforge_ids.unwrap_or_default() {
            if pid > 0 && seen_cf.insert(pid) {
                all_cf_ids.push(pid);
            }
        }
        all_cf_ids.truncate(40);

        if !all_cf_ids.is_empty() {
            if let Ok(resp) = client
                .post("https://api.curseforge.com/v1/mods")
                .header("x-api-key", &cf_key)
                .header("Accept", "application/json")
                .json(&serde_json::json!({ "modIds": all_cf_ids }))
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(val) = resp.json::<serde_json::Value>().await {
                        if let Some(items) = val.get("data").and_then(|v| v.as_array()) {
                            for m in items {
                                let Some(pid) = m.get("id").and_then(|v| v.as_i64()) else {
                                    continue;
                                };
                                let status_code = m.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                                let latest_file = m
                                    .get("latestFiles")
                                    .and_then(|v| v.as_array())
                                    .and_then(|arr| {
                                        arr.iter().max_by_key(|f| {
                                            f.get("fileDate").and_then(|d| d.as_str()).unwrap_or("")
                                        })
                                    });
                                let latest_file_id = latest_file
                                    .and_then(|f| f.get("id").and_then(|v| v.as_i64()));
                                let latest_file_name = latest_file
                                    .and_then(|f| {
                                        f.get("displayName")
                                            .or_else(|| f.get("fileName"))
                                            .and_then(|v| v.as_str())
                                    })
                                    .unwrap_or("")
                                    .to_string();
                                let latest_file_date = latest_file
                                    .and_then(|f| f.get("fileDate").and_then(|v| v.as_str()))
                                    .unwrap_or("")
                                    .to_string();
                                let page_url = m
                                    .pointer("/links/websiteUrl")
                                    .and_then(|v| v.as_str())
                                    .map(str::to_string)
                                    .unwrap_or_else(|| {
                                        format!("https://authors.curseforge.com/#/projects/{pid}")
                                    });
                                curseforge_projects.push(CurseForgeBoardSnapshot {
                                    project_id: pid,
                                    name: m
                                        .get("name")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("CurseForge Project")
                                        .to_string(),
                                    status_code,
                                    status_label: curseforge_status_label(status_code).to_string(),
                                    latest_file_id,
                                    latest_file_name,
                                    latest_file_date,
                                    date_modified: m
                                        .get("dateModified")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string(),
                                    downloads: m
                                        .get("downloadCount")
                                        .and_then(|v| v.as_i64())
                                        .unwrap_or(0),
                                    page_url,
                                    files_url: format!(
                                        "https://authors.curseforge.com/#/projects/{pid}/files"
                                    ),
                                    is_authored: authored_cf_ids.contains(&pid),
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(ModBoardsPollResult {
        nexus_unread_notifications,
        authored_mods,
        recent_nexus_bugs,
        curseforge_projects,
        followed_nexus,
        followed_github,
    })
}

// ==================== Local Staged Media, Animated GIFs & Direct Hosting ====================

const MAX_STAGED_MEDIA_BYTES: usize = 25 * 1024 * 1024; // 25 MiB per image / GIF

fn sanitize_mod_media_key(mod_key: &str) -> String {
    let cleaned: String = mod_key
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        "default-mod".to_string()
    } else {
        trimmed.chars().take(72).collect()
    }
}

fn detect_media_mime_and_ext(filename: &str, bytes: &[u8]) -> Option<(&'static str, &'static str, bool)> {
    // Magic-byte sniffing first (prevents spoofed files and handles animated GIFs reliably)
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some(("image/gif", "gif", true));
    }
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some(("image/png", "png", false));
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some(("image/jpeg", "jpg", false));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("image/webp", "webp", false));
    }
    if bytes.starts_with(b"BM") {
        return Some(("image/bmp", "bmp", false));
    }
    // Fallback by extension if bytes check didn't match
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())?;
    match ext.as_str() {
        "gif" => Some(("image/gif", "gif", true)),
        "png" => Some(("image/png", "png", false)),
        "jpg" | "jpeg" => Some(("image/jpeg", "jpg", false)),
        "webp" => Some(("image/webp", "webp", false)),
        "bmp" => Some(("image/bmp", "bmp", false)),
        _ => None,
    }
}

fn sanitize_media_stem(raw: &str) -> String {
    let stem = Path::new(raw)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("image");
    let cleaned: String = stem
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    if trimmed.is_empty() {
        "image".to_string()
    } else {
        trimmed.chars().take(60).collect()
    }
}

fn staged_media_dir(data_dir: &Path, mod_key: &str) -> std::path::PathBuf {
    data_dir
        .join("author_media")
        .join(sanitize_mod_media_key(mod_key))
}

fn staged_media_index_path(dir: &Path) -> std::path::PathBuf {
    dir.join("media-index.json")
}

fn load_staged_media_index(dir: &Path) -> Vec<AuthorStagedMedia> {
    let idx = staged_media_index_path(dir);
    let Ok(raw) = std::fs::read_to_string(&idx) else {
        return Vec::new();
    };
    let items: Vec<AuthorStagedMedia> = serde_json::from_str(&raw).unwrap_or_default();
    items
        .into_iter()
        .filter(|item| Path::new(&item.local_path).is_file())
        .collect()
}

fn save_staged_media_index(dir: &Path, items: &[AuthorStagedMedia]) -> AppResult<()> {
    std::fs::create_dir_all(dir)?;
    let raw = serde_json::to_string_pretty(items)?;
    let tmp = dir.join("media-index.json.tmp");
    std::fs::write(&tmp, raw)?;
    std::fs::rename(&tmp, staged_media_index_path(dir))?;
    Ok(())
}

fn stage_media_bytes_to_dir(
    dir: &Path,
    filename: &str,
    bytes: &[u8],
    title_override: Option<&str>,
) -> AppResult<Vec<AuthorStagedMedia>> {
    if bytes.is_empty() {
        return Err(AppError::Config("Image file is empty.".into()));
    }
    if bytes.len() > MAX_STAGED_MEDIA_BYTES {
        return Err(AppError::Config(
            "Image/GIF exceeds the 25 MiB per-file limit.".into(),
        ));
    }
    let (mime, ext, is_gif) = detect_media_mime_and_ext(filename, bytes).ok_or_else(|| {
        AppError::Config(format!(
            "Unsupported media format for '{filename}'. Use PNG, JPG, WEBP, BMP, or animated GIF."
        ))
    })?;
    std::fs::create_dir_all(dir)?;
    let mut items = load_staged_media_index(dir);
    let id = uuid::Uuid::new_v4().to_string();
    let short = &id[..8];
    let stem = sanitize_media_stem(filename);
    let stored_name = format!("{stem}-{short}.{ext}");
    let out_path = dir.join(&stored_name);
    std::fs::write(&out_path, bytes)?;
    let title = title_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            Path::new(filename)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&stem)
                .replace(['_', '-'], " ")
        });
    items.push(AuthorStagedMedia {
        id,
        filename: stored_name,
        title,
        mime: mime.to_string(),
        size_bytes: bytes.len() as u64,
        is_gif,
        local_path: out_path.to_string_lossy().into_owned(),
        hosted_url: None,
        created_at: chrono::Utc::now().to_rfc3339(),
    });
    save_staged_media_index(dir, &items)?;
    Ok(items)
}

#[tauri::command]
pub async fn author_list_staged_media(
    app: AppHandle,
    state: tauri::State<'_, crate::AppState>,
    mod_key: String,
) -> AppResult<Vec<AuthorStagedMedia>> {
    let dir = staged_media_dir(&state.data_dir, &mod_key);
    if dir.is_dir() {
        let _ = app.asset_protocol_scope().allow_directory(&dir, true);
    }
    Ok(load_staged_media_index(&dir))
}

#[tauri::command]
pub async fn author_add_staged_media(
    app: AppHandle,
    state: tauri::State<'_, crate::AppState>,
    mod_key: String,
    paths: Vec<String>,
) -> AppResult<Vec<AuthorStagedMedia>> {
    let dir = staged_media_dir(&state.data_dir, &mod_key);
    std::fs::create_dir_all(&dir)?;
    let _ = app.asset_protocol_scope().allow_directory(&dir, true);
    let mut latest = load_staged_media_index(&dir);
    let mut added_any = false;
    for raw_path in paths.into_iter().take(40) {
        let p = Path::new(raw_path.trim());
        if !p.is_file() {
            continue;
        }
        let meta = std::fs::metadata(p)?;
        if meta.len() == 0 || meta.len() as usize > MAX_STAGED_MEDIA_BYTES {
            continue;
        }
        let bytes = std::fs::read(p)?;
        let fname = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("image.png");
        if let Ok(updated) = stage_media_bytes_to_dir(&dir, fname, &bytes, None) {
            latest = updated;
            added_any = true;
        }
    }
    if !added_any {
        return Err(AppError::Config(
            "No valid PNG, JPG, WEBP, BMP, or GIF files (under 25 MiB) were found.".into(),
        ));
    }
    Ok(latest)
}

#[tauri::command]
pub async fn author_add_staged_media_bytes(
    app: AppHandle,
    state: tauri::State<'_, crate::AppState>,
    mod_key: String,
    filename: String,
    base64_data: String,
    title: Option<String>,
) -> AppResult<Vec<AuthorStagedMedia>> {
    use base64::Engine;
    let dir = staged_media_dir(&state.data_dir, &mod_key);
    std::fs::create_dir_all(&dir)?;
    let _ = app.asset_protocol_scope().allow_directory(&dir, true);
    let cleaned = base64_data
        .split_once(',')
        .map(|(_, rhs)| rhs)
        .unwrap_or(&base64_data)
        .trim();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(cleaned)
        .map_err(|_| AppError::Config("Could not decode image bytes.".into()))?;
    stage_media_bytes_to_dir(&dir, &filename, &bytes, title.as_deref())
}

#[tauri::command]
pub async fn author_update_staged_media(
    state: tauri::State<'_, crate::AppState>,
    mod_key: String,
    media_id: String,
    title: Option<String>,
    hosted_url: Option<String>,
) -> AppResult<Vec<AuthorStagedMedia>> {
    let dir = staged_media_dir(&state.data_dir, &mod_key);
    let mut items = load_staged_media_index(&dir);
    let item = items
        .iter_mut()
        .find(|i| i.id == media_id)
        .ok_or_else(|| AppError::Config("Staged media item not found.".into()))?;
    if let Some(t) = title {
        let trimmed = t.trim();
        if !trimmed.is_empty() {
            item.title = trimmed.chars().take(120).collect();
        }
    }
    if let Some(u) = hosted_url {
        let trimmed = u.trim();
        if trimmed.is_empty() {
            item.hosted_url = None;
        } else {
            let parsed = url::Url::parse(trimmed)
                .map_err(|_| AppError::Config("Enter a valid HTTPS image URL.".into()))?;
            if parsed.scheme() != "https" || parsed.host_str().is_none() {
                return Err(AppError::Config("Hosted image URL must use https://.".into()));
            }
            item.hosted_url = Some(parsed.to_string());
        }
    }
    save_staged_media_index(&dir, &items)?;
    Ok(items)
}

#[tauri::command]
pub async fn author_remove_staged_media(
    state: tauri::State<'_, crate::AppState>,
    mod_key: String,
    media_id: String,
) -> AppResult<Vec<AuthorStagedMedia>> {
    let dir = staged_media_dir(&state.data_dir, &mod_key);
    let mut items = load_staged_media_index(&dir);
    if let Some(pos) = items.iter().position(|i| i.id == media_id) {
        let removed = items.remove(pos);
        let p = Path::new(&removed.local_path);
        if p.starts_with(&dir) && p.is_file() {
            let _ = std::fs::remove_file(p);
        }
        save_staged_media_index(&dir, &items)?;
    }
    Ok(items)
}

#[tauri::command]
pub async fn author_reveal_staged_media_folder(
    state: tauri::State<'_, crate::AppState>,
    mod_key: String,
) -> AppResult<String> {
    let dir = staged_media_dir(&state.data_dir, &mod_key);
    std::fs::create_dir_all(&dir)?;
    Ok(dir.to_string_lossy().into_owned())
}

/// Upload a staged local image or animated GIF directly to a linked GitHub repository
/// (`media/<mod_key>/<filename>`) using the author's saved GitHub PAT so it gets an
/// immediate permanent HTTPS URL ready for Nexus BBCode `[img]...[/img]` & CurseForge HTML.
#[tauri::command]
pub async fn author_upload_media_to_github(
    state: tauri::State<'_, crate::AppState>,
    mod_key: String,
    media_id: String,
    repo: String,
) -> AppResult<AuthorStagedMedia> {
    use base64::Engine;
    let token = read_keyring_secret(GH_AUTHOR_KEY_USER).ok_or_else(|| {
        AppError::Config(
            "Save your GitHub Personal Access Token under Mod Management → Credentials (key icon) first.".into(),
        )
    })?;
    let repo_clean = repo.trim().trim_matches('/');
    let Some((owner, name)) = repo_clean.split_once('/') else {
        return Err(AppError::Config(
            "Link a GitHub repository (owner/repo) under Permissions & Links first.".into(),
        ));
    };
    if owner.is_empty() || name.is_empty() || name.contains('/') {
        return Err(AppError::Config("GitHub repository must be in owner/repo format.".into()));
    }
    let dir = staged_media_dir(&state.data_dir, &mod_key);
    let mut items = load_staged_media_index(&dir);
    let idx = items
        .iter()
        .position(|i| i.id == media_id)
        .ok_or_else(|| AppError::Config("Staged media item not found.".into()))?;
    let file_path = Path::new(&items[idx].local_path).to_path_buf();
    let bytes = std::fs::read(&file_path)?;
    if bytes.len() > MAX_STAGED_MEDIA_BYTES {
        return Err(AppError::Config("File exceeds 25 MiB upload limit.".into()));
    }
    let remote_rel = format!(
        "media/{}/{}",
        sanitize_mod_media_key(&mod_key),
        items[idx].filename
    );
    let api_url = format!("{GITHUB_API_BASE}/repos/{owner}/{name}/contents/{remote_rel}");
    let client = build_client(60)?;
    // Check if file already exists to include its sha for idempotent updates
    let existing_sha: Option<String> = match client
        .get(&api_url)
        .header("authorization", format!("Bearer {token}"))
        .header("accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|v| v.get("sha").and_then(|s| s.as_str()).map(str::to_string)),
        _ => None,
    };

    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let mut payload = serde_json::json!({
        "message": format!("Upload mod media: {}", items[idx].filename),
        "content": b64,
    });
    if let Some(sha) = existing_sha {
        payload["sha"] = serde_json::json!(sha);
    }

    let resp = client
        .put(&api_url)
        .header("authorization", format!("Bearer {token}"))
        .header("accept", "application/vnd.github+json")
        .json(&payload)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("GitHub media upload failed: {}", e.without_url())))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::Other(format!(
            "GitHub returned HTTP {status}: {}",
            body.chars().take(240).collect::<String>()
        )));
    }
    let parsed: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
    let download_url = parsed
        .pointer("/content/download_url")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| format!("https://raw.githubusercontent.com/{owner}/{name}/main/{remote_rel}"));

    items[idx].hosted_url = Some(download_url);
    let updated_item = items[idx].clone();
    save_staged_media_index(&dir, &items)?;
    Ok(updated_item)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalImageResult {
    pub title: String,
    pub url: String,
    pub thumbnail_url: String,
    pub width: u32,
    pub height: u32,
    pub mime: String,
    pub source: String,
    pub page_url: String,
}

async fn query_mediawiki_images(
    client: &reqwest::Client,
    api_url: &str,
    source_label: &str,
    query: &str,
    limit: usize,
) -> Vec<ExternalImageResult> {
    let resp = match client
        .get(api_url)
        .query(&[
            ("action", "query"),
            ("generator", "search"),
            ("gsrsearch", query),
            ("gsrnamespace", "6"),
            ("gsrlimit", &limit.to_string()),
            ("prop", "imageinfo"),
            ("iiprop", "url|size|mime"),
            ("iiurlwidth", "420"),
            ("format", "json"),
        ])
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };
    let val: serde_json::Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let Some(pages) = val.pointer("/query/pages").and_then(|v| v.as_object()) else {
        return Vec::new();
    };
    let mut items: Vec<(i64, ExternalImageResult)> = Vec::new();
    for page in pages.values() {
        let index = page.get("index").and_then(|v| v.as_i64()).unwrap_or(999);
        let raw_title = page
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let clean_title = raw_title
            .strip_prefix("File:")
            .or_else(|| raw_title.strip_prefix("Image:"))
            .unwrap_or(raw_title)
            .to_string();
        let Some(info) = page
            .get("imageinfo")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
        else {
            continue;
        };
        let mime = info
            .get("mime")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(
            mime.as_str(),
            "image/png" | "image/jpeg" | "image/webp" | "image/gif"
        ) {
            continue;
        }
        let Some(url) = info
            .get("url")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|u| u.starts_with("https://"))
        else {
            continue;
        };
        let thumb = info
            .get("thumburl")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|u| u.starts_with("https://"))
            .unwrap_or(url);
        let page_url = info
            .get("descriptionurl")
            .and_then(|v| v.as_str())
            .unwrap_or(url)
            .to_string();
        let width = info.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let height = info.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        items.push((
            index,
            ExternalImageResult {
                title: clean_title,
                url: url.to_string(),
                thumbnail_url: thumb.to_string(),
                width,
                height,
                mime,
                source: source_label.to_string(),
                page_url,
            },
        ));
    }
    items.sort_by_key(|(idx, _)| *idx);
    items.into_iter().map(|(_, item)| item).collect()
}

#[tauri::command]
pub async fn search_external_images(
    query: String,
    source: Option<String>,
) -> AppResult<Vec<ExternalImageResult>> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let client = reqwest::Client::builder()
        .https_only(true)
        .timeout(std::time::Duration::from_secs(12))
        .user_agent("DragonwildsSync/0.5 (https://github.com/gh0sted5456-us/Dragonwilds-Sync)")
        .build()
        .map_err(|e| AppError::Other(format!("Could not create HTTP client: {e}")))?;

    let src = source
        .as_deref()
        .map(str::trim)
        .unwrap_or("all")
        .to_ascii_lowercase();

    let mut results = Vec::new();
    match src.as_str() {
        "dragonwilds_wiki" => {
            results.extend(
                query_mediawiki_images(
                    &client,
                    "https://dragonwilds.wiki/api.php",
                    "Dragonwilds Wiki",
                    q,
                    18,
                )
                .await,
            );
        }
        "rs_wiki" => {
            results.extend(
                query_mediawiki_images(
                    &client,
                    "https://runescape.wiki/api.php",
                    "RuneScape Wiki",
                    q,
                    18,
                )
                .await,
            );
        }
        "wikimedia" => {
            results.extend(
                query_mediawiki_images(
                    &client,
                    "https://commons.wikimedia.org/w/api.php",
                    "Wikimedia Commons",
                    q,
                    18,
                )
                .await,
            );
        }
        _ => {
            let (dw, rs, wm) = tokio::join!(
                query_mediawiki_images(
                    &client,
                    "https://dragonwilds.wiki/api.php",
                    "Dragonwilds Wiki",
                    q,
                    8,
                ),
                query_mediawiki_images(
                    &client,
                    "https://runescape.wiki/api.php",
                    "RuneScape Wiki",
                    q,
                    8,
                ),
                query_mediawiki_images(
                    &client,
                    "https://commons.wikimedia.org/w/api.php",
                    "Wikimedia Commons",
                    q,
                    8,
                ),
            );
            results.extend(dw);
            results.extend(rs);
            results.extend(wm);
        }
    }

    let mut seen = std::collections::HashSet::new();
    results.retain(|item| seen.insert(item.url.to_ascii_lowercase()));
    Ok(results)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateGithubIssueResult {
    pub number: u64,
    pub html_url: String,
    pub title: String,
}

#[tauri::command]
pub async fn create_github_issue(
    repo: String,
    title: String,
    body: String,
    labels: Option<Vec<String>>,
) -> AppResult<CreateGithubIssueResult> {
    let slug = validate_github_repo_slug(&repo)?;
    let title = title.trim().to_string();
    let body = body.trim().to_string();
    if title.is_empty() {
        return Err(AppError::Config("Enter a subject/title for your GitHub issue.".into()));
    }
    if body.is_empty() {
        return Err(AppError::Config("Enter a message or bug description before sending.".into()));
    }
    let token = read_keyring_secret(GH_AUTHOR_KEY_USER).ok_or_else(|| {
        AppError::Config(
            "Connect your GitHub Personal Access Token in Mod Author / Settings to submit issues directly via API."
                .into(),
        )
    })?;

    let mut payload = serde_json::json!({
        "title": title,
        "body": body,
    });
    if let Some(lbls) = labels {
        let clean: Vec<String> = lbls
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .take(5)
            .collect();
        if !clean.is_empty() {
            payload["labels"] = serde_json::json!(clean);
        }
    }

    let client = reqwest::Client::builder()
        .user_agent("Dragonwilds-Sync")
        .https_only(true)
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let url = format!("https://api.github.com/repos/{slug}/issues");
    let resp = client
        .post(&url)
        .header("Accept", "application/vnd.github+json")
        .header("Authorization", format!("Bearer {token}"))
        .json(&payload)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("GitHub API request failed: {e}")))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let msg = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|v| v["message"].as_str().map(str::to_string))
            .unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
        return Err(AppError::Config(format!(
            "GitHub rejected the issue on {slug}: {msg}"
        )));
    }

    let doc: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| AppError::Other("Invalid JSON response from GitHub API.".into()))?;
    Ok(CreateGithubIssueResult {
        number: doc["number"].as_u64().unwrap_or(0),
        html_url: doc["html_url"]
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| format!("https://github.com/{slug}/issues")),
        title: doc["title"].as_str().unwrap_or(&title).to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_nexus_v3_upload_inputs_and_builds_complete_xml() {
        let base = NexusPublishRequest {
            v3_mod_id: Some("mod-uuid".into()),
            game_scoped_mod_id: Some(1100),
            file_id: Some("file-uuid".into()),
            archive_path: "demo.zip".into(),
            display_name: "Demo v1.0".into(),
            version: "1.0.0".into(),
            category: "main".into(),
            description: Some("Short description".into()),
            changelog: Some("- Initial release".into()),
            archive_existing_version: true,
            update_mod_version: true,
            primary_mod_manager_download: true,
            allow_mod_manager_download: true,
            show_requirements_pop_up: false,
            staged_upload_id: None,
        };
        assert_eq!(validate_nexus_inputs(&base).unwrap(), "main");

        // Primary Mod Manager Download must be rejected for non-main categories
        let mut bad_primary = base.clone();
        bad_primary.category = "optional".into();
        assert!(validate_nexus_inputs(&bad_primary).is_err());

        // Description > 255 chars must be rejected before upload
        let mut long_desc = base.clone();
        long_desc.description = Some("a".repeat(256));
        assert!(validate_nexus_inputs(&long_desc).is_err());

        let xml = build_complete_multipart_xml(&[(1, "\"abc123\"".into()), (2, "def456".into())]);
        assert!(xml.contains("<PartNumber>1</PartNumber>"));
        assert!(xml.contains("<ETag>abc123</ETag>"));
        assert!(xml.contains("<PartNumber>2</PartNumber>"));
        assert!(xml.contains("</CompleteMultipartUpload>"));
    }

    #[test]
    fn parses_nexus_v3_mod_bugs_data_bugs_payload_and_cf_status_labels() {
        let sample = serde_json::json!({
            "data": {
                "bugs": [
                    {
                        "id": "bug-99",
                        "mod": { "id": "mod-v3-643", "game_scoped_id": "643", "name": "Bigger Inventory" },
                        "title": "Chest slot overflow",
                        "description": "Opening large chests shifts slot 40.",
                        "status": "new",
                        "priority": "high",
                        "is_private": false,
                        "is_locked": false,
                        "reporter": { "id": "u1", "name": "PlayerOne" },
                        "downloaded_version": { "name": "Main", "version": "1.3" },
                        "fixed_version": null,
                        "reply_count": 2,
                        "created_at": "2026-12-30T10:00:00Z",
                        "last_activity_at": "2026-12-31T12:30:00Z",
                        "url": "https://www.nexusmods.com/runescapedragonwilds/mods/643?tab=bugs"
                    }
                ]
            },
            "meta": { "page": 1, "total_count": 1 }
        });
        let bugs = parse_nexus_mod_bugs_response(&sample);
        assert_eq!(bugs.len(), 1);
        assert_eq!(bugs[0].id, "bug-99");
        assert_eq!(bugs[0].mod_v3_id, "mod-v3-643");
        assert_eq!(bugs[0].mod_id, Some(643));
        assert_eq!(bugs[0].mod_name, "Bigger Inventory");
        assert_eq!(bugs[0].reporter, "PlayerOne");
        assert_eq!(bugs[0].downloaded_version.as_deref(), Some("1.3"));
        assert_eq!(bugs[0].reply_count, 2);
        assert_eq!(curseforge_status_label(4), "Approved");
        assert_eq!(curseforge_status_label(2), "Changes Required");
        assert_eq!(curseforge_status_label(10), "Under Review");
    }

    #[test]
    fn builds_curseforge_metadata_payload_cleanly() {
        let req = CurseForgePublishRequest {
            project_id: 999111,
            archive_path: "demo.zip".into(),
            display_name: "My Mod 2.0".into(),
            changelog: "## Changes\n- Added stuff".into(),
            changelog_type: "markdown".into(),
            release_type: "beta".into(),
            game_versions: vec![101, 102],
            is_marked_for_manual_release: true,
        };
        let meta = build_curseforge_metadata_json(&req).unwrap();
        assert_eq!(meta["changelogType"], "markdown");
        assert_eq!(meta["releaseType"], "beta");
        assert_eq!(meta["displayName"], "My Mod 2.0");
        assert_eq!(meta["isMarkedForManualRelease"], true);
        assert_eq!(meta["gameVersions"], serde_json::json!([101, 102]));
    }

    #[test]
    fn parses_nexus_v3_mod_details_with_gallery_images_and_edit_payload() {
        let sample = serde_json::json!({
            "data": {
                "id": "v3-mod-99",
                "game_scoped_id": "1234",
                "name": "Northrend Building Kit",
                "description": "[heading]Overview[/heading]\nWIP draft",
                "version": "0.1.0",
                "author": "Jonesing4Space",
                "status": "not_published",
                "category": { "id": "4", "name": "Building" },
                "stats": { "downloads": 0, "unique_downloads": 0, "endorsements": 0, "views": 0 },
                "primary_image": {
                    "url": "https://staticdelivery.nexusmods.com/mods/7597/images/1234/main.jpg",
                    "thumbnail_url": "https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/1234/main.jpg",
                    "large_thumbnail_url": "https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/1234/main-lg.jpg"
                },
                "gallery_images": [
                    {
                        "id": "img-1",
                        "title": "Timber Wall Corner",
                        "url": "https://staticdelivery.nexusmods.com/mods/7597/images/1234/1.jpg",
                        "thumbnail_url": "https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/1234/1.jpg",
                        "large_thumbnail_url": "https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/1234/1-lg.jpg"
                    },
                    {
                        "id": "img-2",
                        "title": "Hearth Room",
                        "url": "https://staticdelivery.nexusmods.com/mods/7597/images/1234/2.jpg",
                        "thumbnail_url": "https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/1234/2.jpg",
                        "large_thumbnail_url": "https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/1234/2-lg.jpg"
                    }
                ]
            }
        });
        let details = parse_nexus_mod_details_json(
            &sample,
            "runescapedragonwilds",
            Some("Nordic timber building pieces".into()),
        )
        .unwrap();
        assert_eq!(details.status, "not_published");
        assert_eq!(details.summary, "Nordic timber building pieces");
        assert_eq!(details.gallery_images.len(), 2);
        assert_eq!(details.gallery_images[0].title, "Timber Wall Corner");
        assert!(details.images_url.ends_with("mods/edit/?id=1234&step=images"));

        let edit = build_edit_mod_payload(&NexusPageUpdateRequest {
            v3_mod_id: Some("v3-mod-99".into()),
            game_scoped_mod_id: Some(1234),
            game_domain: None,
            name: Some("  Northrend   Building Kit ".into()),
            summary: Some("Line 1\n  Line 2".into()),
            description: Some("[heading]Hello[/heading]".into()),
        })
        .unwrap();
        assert_eq!(edit["name"], "Northrend Building Kit");
        assert_eq!(edit["summary"], "Line 1 Line 2");
        assert_eq!(edit["description"], "[heading]Hello[/heading]");

        assert!(build_edit_mod_payload(&NexusPageUpdateRequest {
            v3_mod_id: Some("v3-mod-99".into()),
            game_scoped_mod_id: None,
            game_domain: None,
            name: None,
            summary: Some("   ".into()),
            description: None,
        })
        .is_err());
    }

    #[test]
    fn round_trips_page_templates_on_disk() {
        let dir = std::env::temp_dir().join(format!("dw-sync-tpl-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let tpl = AuthorPageTemplate {
            id: "tpl-custom-1".into(),
            name: "My Building Kit Layout".into(),
            category: "Building".into(),
            format: "bbcode".into(),
            summary_template: "{{MOD_NAME}} — custom structures for Dragonwilds".into(),
            body_template: "[heading]{{MOD_NAME}}[/heading]\n{{GALLERY}}".into(),
            updated_at: "2026-12-30T00:00:00Z".into(),
        };
        save_page_templates_to_disk(&dir, &[tpl.clone()]).unwrap();
        let loaded = load_page_templates_from_disk(&dir).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].name, "My Building Kit Layout");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_curseforge_identifiers_and_mod_details_with_screenshots() {
        assert_eq!(
            parse_curseforge_input_to_id_or_slug("1700528").unwrap(),
            Ok(1700528)
        );
        assert_eq!(
            parse_curseforge_input_to_id_or_slug(
                "https://authors.curseforge.com/#/projects/1700528/description"
            )
            .unwrap(),
            Ok(1700528)
        );
        assert_eq!(
            parse_curseforge_input_to_id_or_slug(
                "https://www.curseforge.com/runescape-dragonwilds/mods/northrend-building-kit"
            )
            .unwrap(),
            Err("northrend-building-kit".to_string())
        );

        let sample = serde_json::json!({
            "id": 1700528,
            "slug": "northrend-kit",
            "name": "Northrend Building Kit",
            "summary": "Nordic builds",
            "downloadCount": 420,
            "authors": [{ "name": "Jonesing4Space" }],
            "logo": { "url": "https://media.forgecdn.net/logo.png" },
            "screenshots": [
                {
                    "id": 55,
                    "title": "Hallway",
                    "url": "https://media.forgecdn.net/attachments/1.png",
                    "thumbnailUrl": "https://media.forgecdn.net/attachments/thumb/1.png"
                }
            ],
            "links": { "websiteUrl": "https://www.curseforge.com/runescape-dragonwilds/mods/northrend-kit" }
        });
        let details = parse_curseforge_mod_details_json(&sample, "<h2>Hello</h2>".into()).unwrap();
        assert_eq!(details.project_id, 1700528);
        assert_eq!(details.screenshots.len(), 1);
        assert_eq!(details.screenshots[0].title, "Hallway");
        assert_eq!(details.description_html, "<h2>Hello</h2>");
        assert!(details.edit_description_url.ends_with("/projects/1700528/description"));
    }

    #[test]
    fn sanitizes_gallery_filenames_and_checks_cdn_hosts() {
        assert_eq!(
            sanitize_gallery_filename(0, "Primary Cover Image!", "https://staticdelivery.nexusmods.com/mods/7597/images/1.png"),
            "00-primary-cover-image.png"
        );
        assert_eq!(
            sanitize_gallery_filename(2, "", "https://media.forgecdn.net/attachments/99/shot.webp?v=1"),
            "02-image.webp"
        );
        assert!(allowed_gallery_host(&url::Url::parse("https://staticdelivery.nexusmods.com/a.jpg").unwrap()));
        assert!(allowed_gallery_host(&url::Url::parse("https://media.forgecdn.net/a.png").unwrap()));
        assert!(!allowed_gallery_host(&url::Url::parse("http://staticdelivery.nexusmods.com/a.jpg").unwrap()));
        assert!(!allowed_gallery_host(&url::Url::parse("https://evil.example.com/a.jpg").unwrap()));
    }

    #[test]
    fn resolves_youtube_inputs_and_parses_atom_feed() {
        let (id, handle, url) = extract_yt_channel_id_from_input(
            "https://studio.youtube.com/channel/UC1234567890abcdefghij/videos/upload",
        );
        assert_eq!(id.as_deref(), Some("UC1234567890abcdefghij"));
        assert!(handle.is_none());
        assert!(url.is_none());

        let (id2, handle2, url2) = extract_yt_channel_id_from_input("@Jonesing4Space");
        assert!(id2.is_none());
        assert_eq!(handle2.as_deref(), Some("@Jonesing4Space"));
        assert_eq!(url2.as_deref(), Some("https://www.youtube.com/@Jonesing4Space"));

        let html = r#"<script>{"externalId":"UCabcdefghij1234567890"}</script>"#;
        assert_eq!(
            extract_yt_channel_id_from_html(html).as_deref(),
            Some("UCabcdefghij1234567890")
        );

        let atom = r#"<?xml version="1.0" encoding="UTF-8"?>
        <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015">
          <title>Jonesing4Space</title>
          <entry>
            <yt:videoId>UCBI8NRBZ9A</yt:videoId>
            <title>Greenhouse Building Kit Showcase</title>
            <published>2026-12-29T18:00:00+00:00</published>
          </entry>
        </feed>"#;
        let (ch_title, vids) = parse_youtube_atom_feed(atom);
        assert_eq!(ch_title.as_deref(), Some("Jonesing4Space"));
        assert_eq!(vids.len(), 1);
        assert_eq!(vids[0].video_id, "UCBI8NRBZ9A");
        assert_eq!(vids[0].title, "Greenhouse Building Kit Showcase");
    }

    #[test]
    fn stages_png_and_animated_gif_media_per_mod() {
        let dir = std::env::temp_dir().join(format!("dw-sync-media-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let gif_bytes = b"GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;";
        let png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
        let list = stage_media_bytes_to_dir(&dir, "showcase.gif", gif_bytes, Some("Animated Showcase")).unwrap();
        assert_eq!(list.len(), 1);
        assert!(list[0].is_gif);
        assert_eq!(list[0].mime, "image/gif");
        assert_eq!(list[0].title, "Animated Showcase");

        let list2 = stage_media_bytes_to_dir(&dir, "cover.png", png_bytes, None).unwrap();
        assert_eq!(list2.len(), 2);
        assert!(!list2[1].is_gif);
        assert_eq!(list2[1].mime, "image/png");
        assert!(stage_media_bytes_to_dir(&dir, "bad.exe", b"MZ\x90\x00", None).is_err());

        let reloaded = load_staged_media_index(&dir);
        assert_eq!(reloaded.len(), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn classifies_and_sorts_active_old_archived_and_removed_nexus_slots() {
        let raw_slots = vec![
            serde_json::json!({
                "id": "slot-archived",
                "name": "RuneSchema Core 1.0.5",
                "is_active": true,
                "versions_count": 2,
                "archived_count": 2,
                "removed_count": 0,
                "last_file_uploaded_at": "2026-10-01T00:00:00Z"
            }),
            serde_json::json!({
                "id": "slot-old",
                "name": "RuneSchema Legacy",
                "is_active": true,
                "versions_count": 1,
                "archived_count": 0,
                "removed_count": 0,
                "last_file_uploaded_at": "2026-11-01T00:00:00Z"
            }),
            serde_json::json!({
                "id": "slot-opt",
                "name": "Helpy",
                "is_active": true,
                "versions_count": 4,
                "archived_count": 3,
                "removed_count": 0,
                "last_file_uploaded_at": "2026-12-20T00:00:00Z"
            }),
            serde_json::json!({
                "id": "slot-main",
                "name": "RuneSchema",
                "is_active": true,
                "versions_count": 6,
                "archived_count": 5,
                "removed_count": 0,
                "last_file_uploaded_at": "2026-12-29T00:00:00Z"
            }),
            serde_json::json!({
                "id": "slot-removed",
                "name": "Broken Test Zip",
                "is_active": false,
                "versions_count": 1,
                "archived_count": 0,
                "removed_count": 1,
                "last_file_uploaded_at": "2026-09-01T00:00:00Z"
            }),
        ];
        let live_files = vec![
            AuthorLiveNexusFile {
                is_primary: true,
                file_id: 200,
                name: "RuneSchema".into(),
                version: "1.0.7.2".into(),
                category_name: "MAIN".into(),
                file_name: "RuneSchema-1.0.7.2-Vortex.zip".into(),
                uploaded_timestamp: Some(1798502400),
                superseded: false,
                size_bytes: Some(12_345_678),
            },
            AuthorLiveNexusFile {
                is_primary: false,
                file_id: 201,
                name: "Helpy".into(),
                version: "1.0.7.2".into(),
                category_name: "OPTIONAL".into(),
                file_name: "RuneSchema.Helpy-Standalone-1.0.7.2.zip".into(),
                uploaded_timestamp: Some(1797724800),
                superseded: false,
                size_bytes: Some(2_048_000),
            },
            AuthorLiveNexusFile {
                is_primary: false,
                file_id: 150,
                name: "RuneSchema Legacy".into(),
                version: "1.0.4".into(),
                category_name: "OLD_VERSION".into(),
                file_name: "RuneSchema-1.0.4.zip".into(),
                uploaded_timestamp: Some(1793491200),
                superseded: true,
                size_bytes: None,
            },
        ];

        let slots = classify_and_sort_nexus_file_slots(&raw_slots, &live_files);
        assert_eq!(slots.len(), 5);
        assert_eq!(slots[0].id, "slot-main");
        assert_eq!(slots[0].slot_status, "active");
        assert_eq!(slots[0].category.as_deref(), Some("main"));
        assert_eq!(slots[0].latest_version.as_deref(), Some("1.0.7.2"));
        assert_eq!(slots[0].active_versions_count, 1);
        assert_eq!(slots[0].size_bytes, Some(12_345_678));
        assert!(slots[0].is_primary);
        assert_eq!(slots[0].latest_file_name.as_deref(), Some("RuneSchema-1.0.7.2-Vortex.zip"));

        assert_eq!(slots[1].id, "slot-opt");
        assert_eq!(slots[1].slot_status, "active");
        assert_eq!(slots[1].category.as_deref(), Some("optional"));

        assert_eq!(slots[2].id, "slot-old");
        assert_eq!(slots[2].slot_status, "old");
        assert!(!slots[2].is_active);

        assert_eq!(slots[3].id, "slot-archived");
        assert_eq!(slots[3].slot_status, "archived");
        assert!(!slots[3].is_active);

        assert_eq!(slots[4].id, "slot-removed");
        assert_eq!(slots[4].slot_status, "removed");
        assert!(!slots[4].is_active);
    }
}
