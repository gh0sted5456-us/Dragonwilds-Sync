//! Author Release Automation & Timed Releases engine.
//!
//! Capabilities:
//! 1. **GitHub Release → Nexus Mods (+ optional CurseForge) Sync Rules**:
//!    - Inspects a GitHub repository's latest release (public or token-authenticated).
//!    - Compares the GitHub release version against the live Nexus Mods version / active slot versions
//!      FIRST so identical or older versions are never re-uploaded.
//!    - Matches GitHub release `.zip` / `.7z` / `.rar` assets via wildcard patterns (with optional
//!      `!exclude` clauses) directly to active Nexus file slots, downloads matched archives to a
//!      temporary staging folder, publishes them with deduplicated release-notes changelog, and
//!      optionally mirrors to CurseForge.
//! 2. **Timed Releases (Scheduled Uploads)**:
//!    - Persists staged multi-file upload batches with an exact UTC scheduled timestamp.
//!    - Background scheduler polls every 30s while Dragonwilds Sync is running, executes due timed
//!      releases and auto-polling GitHub sync rules, and emits `"author-automation-updated"` events.

use crate::author_publish::{
    author_get_nexus_mod_details, author_list_nexus_mod_files, author_publish_curseforge,
    author_publish_nexus, build_client, read_keyring_secret, CurseForgePublishRequest,
    NexusPublishRequest, GH_AUTHOR_KEY_USER,
};
use crate::{AppError, AppResult, AppState};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex as AsyncMutex;

const GITHUB_API_BASE: &str = "https://api.github.com";
const MAX_GITHUB_ASSET_BYTES: u64 = 512 * 1024 * 1024; // 512 MiB safety cap

static AUTOMATION_RUN_LOCK: OnceLock<AsyncMutex<()>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubAssetSlotMapping {
    /// Wildcard pattern with optional comma-separated `!exclude` clauses,
    /// e.g. `RuneSchema-*-Vortex.zip,!*-Core-*`
    pub pattern: String,
    /// Target Nexus v3 file slot ID (empty = create new file slot)
    pub slot_id: String,
    pub slot_name: String,
    pub display_name: String,
    /// "main" | "optional" | "miscellaneous"
    pub category: String,
    #[serde(default)]
    pub is_primary: bool,
    #[serde(default = "default_true")]
    pub to_nexus: bool,
    #[serde(default)]
    pub to_curseforge: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubSyncRule {
    pub id: String,
    pub mod_key: String,
    pub mod_name: String,
    pub nexus_v3_id: Option<String>,
    pub nexus_mod_id: Option<i64>,
    pub curseforge_project_id: Option<i64>,
    /// `owner/repo` on GitHub (e.g. `RSDW-Modding-Community/RuneSchema`)
    pub github_repo: String,
    #[serde(default)]
    pub include_prereleases: bool,
    #[serde(default = "default_true")]
    pub use_release_notes_as_changelog: bool,
    #[serde(default = "default_true")]
    pub archive_existing_version: bool,
    #[serde(default = "default_true")]
    pub update_mod_version: bool,
    #[serde(default)]
    pub push_to_curseforge: bool,
    #[serde(default = "default_release_type")]
    pub cf_release_type: String,
    #[serde(default)]
    pub cf_game_versions: Vec<i64>,
    #[serde(default)]
    pub mappings: Vec<GitHubAssetSlotMapping>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// 0 = manual only; >0 = auto-check every N minutes while Sync is running
    #[serde(default)]
    pub auto_poll_minutes: u32,
    pub last_checked_at: Option<String>,
    pub last_synced_version: Option<String>,
    pub last_status: Option<String>,
    pub last_message: Option<String>,
}

fn default_release_type() -> String {
    "release".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimedReleaseFile {
    pub archive_path: String,
    pub display_name: String,
    pub version: String,
    pub nexus_slot_id: String,
    pub nexus_category: String,
    pub file_description: String,
    #[serde(default)]
    pub custom_changelog: Option<String>,
    #[serde(default)]
    pub is_primary: bool,
    #[serde(default = "default_true")]
    pub to_nexus: bool,
    #[serde(default)]
    pub to_curseforge: bool,
    #[serde(default = "default_release_type")]
    pub cf_release_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimedReleaseJob {
    pub id: String,
    pub mod_key: String,
    pub mod_name: String,
    pub nexus_v3_id: Option<String>,
    pub nexus_mod_id: Option<i64>,
    pub curseforge_project_id: Option<i64>,
    /// ISO-8601 UTC timestamp when this release should publish automatically
    pub scheduled_at_utc: String,
    pub changelog: String,
    #[serde(default = "default_true")]
    pub post_changelog_to_nexus: bool,
    #[serde(default = "default_true")]
    pub archive_existing_version: bool,
    #[serde(default = "default_true")]
    pub update_mod_version: bool,
    #[serde(default = "default_changelog_type")]
    pub cf_changelog_type: String,
    #[serde(default)]
    pub cf_game_versions: Vec<i64>,
    #[serde(default)]
    pub files: Vec<TimedReleaseFile>,
    /// "scheduled" | "paused" | "running" | "completed" | "failed"
    pub status: String,
    pub created_at: String,
    pub executed_at: Option<String>,
    pub last_message: Option<String>,
}

fn default_changelog_type() -> String {
    "markdown".into()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorAutomationState {
    #[serde(default)]
    pub github_rules: Vec<GitHubSyncRule>,
    #[serde(default)]
    pub timed_releases: Vec<TimedReleaseJob>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubReleaseAssetInfo {
    pub id: i64,
    pub name: String,
    pub size: u64,
    pub download_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubReleasePreview {
    pub tag_name: String,
    pub version: String,
    pub name: String,
    pub body: String,
    pub published_at: String,
    pub html_url: String,
    pub prerelease: bool,
    pub assets: Vec<GitHubReleaseAssetInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchedGitHubAsset {
    pub asset_name: String,
    pub asset_size: u64,
    pub download_url: String,
    pub slot_id: String,
    pub slot_name: String,
    pub display_name: String,
    pub category: String,
    pub is_primary: bool,
    pub slot_current_version: Option<String>,
    pub needs_upload: bool,
    pub to_nexus: bool,
    pub to_curseforge: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubSyncCheckResult {
    pub github_version: String,
    pub nexus_version: Option<String>,
    pub update_needed: bool,
    pub summary: String,
    pub matched_assets: Vec<MatchedGitHubAsset>,
    pub release: GitHubReleasePreview,
}

fn automations_path(data_dir: &Path) -> PathBuf {
    data_dir.join("author-automations.json")
}

fn load_automations_from_disk(data_dir: &Path) -> AppResult<AuthorAutomationState> {
    let path = automations_path(data_dir);
    if !path.exists() {
        return Ok(AuthorAutomationState::default());
    }
    let raw = std::fs::read_to_string(&path)?;
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

fn save_automations_to_disk(data_dir: &Path, state: &AuthorAutomationState) -> AppResult<()> {
    std::fs::create_dir_all(data_dir)?;
    let path = automations_path(data_dir);
    let tmp = data_dir.join("author-automations.json.tmp");
    let json = serde_json::to_string_pretty(state)
        .map_err(|e| AppError::Other(format!("Failed serializing automations: {e}")))?;
    std::fs::write(&tmp, json)?;
    std::fs::rename(&tmp, &path)?;
    Ok(())
}

pub(crate) fn normalize_release_version(raw: &str) -> String {
    let trimmed = raw.trim();
    let no_prefix = trimmed
        .strip_prefix("release-")
        .or_else(|| trimmed.strip_prefix("Release-"))
        .or_else(|| trimmed.strip_prefix('v'))
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed)
        .trim();
    no_prefix.to_string()
}

fn parse_version_parts(ver: &str) -> Vec<u64> {
    normalize_release_version(ver)
        .split(|c: char| !c.is_ascii_digit())
        .filter(|p| !p.is_empty())
        .filter_map(|p| p.parse::<u64>().ok())
        .collect()
}

/// Returns true iff `candidate` is strictly newer than `current` (e.g. 1.0.7.3 > 1.0.7.2).
/// If `current` is empty/missing, returns true.
pub(crate) fn is_version_newer(candidate: &str, current: Option<&str>) -> bool {
    let cand_norm = normalize_release_version(candidate);
    if cand_norm.is_empty() {
        return false;
    }
    let Some(curr_raw) = current.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let curr_norm = normalize_release_version(curr_raw);
    if cand_norm.eq_ignore_ascii_case(&curr_norm) {
        return false;
    }
    let ca = parse_version_parts(&cand_norm);
    let cb = parse_version_parts(&curr_norm);
    if !ca.is_empty() && !cb.is_empty() {
        for i in 0..ca.len().max(cb.len()) {
            let a = *ca.get(i).unwrap_or(&0);
            let b = *cb.get(i).unwrap_or(&0);
            if a != b {
                return a > b;
            }
        }
        return false;
    }
    cand_norm != curr_norm
}

fn glob_match_single(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let t: Vec<char> = text.to_ascii_lowercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_idx, mut match_idx) = (None, 0usize);

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Case-insensitive wildcard matcher supporting comma-separated include/exclude clauses:
/// e.g. `RuneSchema-*-Vortex.zip, !*-Core-*, !*Helpy*`
pub(crate) fn wildcard_matches(pattern_expr: &str, filename: &str) -> bool {
    let mut includes = Vec::new();
    let mut excludes = Vec::new();
    for part in pattern_expr.split(',') {
        let p = part.trim();
        if p.is_empty() {
            continue;
        }
        if let Some(ex) = p.strip_prefix('!') {
            let ex_clean = ex.trim();
            if !ex_clean.is_empty() {
                excludes.push(ex_clean);
            }
        } else {
            includes.push(p);
        }
    }
    if includes.is_empty() {
        return false;
    }
    let included = includes.iter().any(|p| glob_match_single(p, filename));
    if !included {
        return false;
    }
    !excludes.iter().any(|p| glob_match_single(p, filename))
}

fn clean_github_repo(raw: &str) -> AppResult<String> {
    let cleaned = raw
        .trim()
        .trim_start_matches("https://github.com/")
        .trim_start_matches("http://github.com/")
        .trim_matches('/')
        .to_string();
    let parts: Vec<&str> = cleaned.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() != 2 {
        return Err(AppError::Config(
            "Enter a GitHub repository in owner/repo format (e.g. RSDW-Modding-Community/RuneSchema).".into(),
        ));
    }
    Ok(format!("{}/{}", parts[0], parts[1]))
}

fn allowed_github_asset_url(raw: &str) -> bool {
    let Ok(url) = url::Url::parse(raw) else {
        return false;
    };
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    host == "github.com"
        || host.ends_with(".github.com")
        || host.ends_with(".githubusercontent.com")
        || host == "objects.githubusercontent.com"
}

fn is_archive_filename(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".zip") || lower.ends_with(".7z") || lower.ends_with(".rar")
}

async fn fetch_latest_github_release(
    repo: &str,
    include_prereleases: bool,
) -> AppResult<GitHubReleasePreview> {
    let clean_repo = clean_github_repo(repo)?;
    let client = build_client(25)?;
    let token = read_keyring_secret(GH_AUTHOR_KEY_USER);

    let url = if include_prereleases {
        format!("{GITHUB_API_BASE}/repos/{clean_repo}/releases?per_page=8")
    } else {
        format!("{GITHUB_API_BASE}/repos/{clean_repo}/releases/latest")
    };

    let mut req = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28");
    if let Some(ref tok) = token {
        req = req.header("Authorization", format!("Bearer {tok}"));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| AppError::Other(format!("Could not fetch GitHub release: {}", e.without_url())))?;
    let st = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !st.is_success() {
        return Err(AppError::Other(format!(
            "GitHub release lookup failed for {clean_repo} (HTTP {st})."
        )));
    }

    let val: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| AppError::Other("Unreadable GitHub release JSON response.".into()))?;
    let rel = if include_prereleases {
        val.as_array()
            .and_then(|arr| {
                arr.iter()
                    .find(|r| !r.get("draft").and_then(|v| v.as_bool()).unwrap_or(false))
            })
            .cloned()
            .ok_or_else(|| {
                AppError::NotFound(format!("No published releases found on GitHub for {clean_repo}."))
            })?
    } else {
        val
    };

    let tag_name = rel
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let version = normalize_release_version(&tag_name);
    let name = rel
        .get("name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&tag_name)
        .to_string();
    let notes = rel
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let published_at = rel
        .get("published_at")
        .or_else(|| rel.get("created_at"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let html_url = rel
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let prerelease = rel
        .get("prerelease")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let assets: Vec<GitHubReleaseAssetInfo> = rel
        .get("assets")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|a| {
                    let asset_name = a.get("name")?.as_str()?.to_string();
                    if !is_archive_filename(&asset_name) {
                        return None;
                    }
                    let download_url = a.get("browser_download_url")?.as_str()?.to_string();
                    Some(GitHubReleaseAssetInfo {
                        id: a.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
                        name: asset_name,
                        size: a.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
                        download_url,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(GitHubReleasePreview {
        tag_name,
        version,
        name,
        body: notes,
        published_at,
        html_url,
        prerelease,
        assets,
    })
}

async fn evaluate_github_sync_rule(rule: &GitHubSyncRule) -> AppResult<GitHubSyncCheckResult> {
    let release = fetch_latest_github_release(&rule.github_repo, rule.include_prereleases).await?;
    let gh_version = if release.version.is_empty() {
        release.tag_name.clone()
    } else {
        release.version.clone()
    };

    // Fetch live Nexus mod version + active slots so we NEVER re-upload an already-live version!
    let mut nexus_version: Option<String> = None;
    let mut slot_version_map: HashMap<String, Option<String>> = HashMap::new();
    let mut slot_name_map: HashMap<String, String> = HashMap::new();

    if rule.nexus_v3_id.is_some() || rule.nexus_mod_id.filter(|n| *n > 0).is_some() {
        if let Ok(details) = author_get_nexus_mod_details(
            rule.nexus_v3_id.clone(),
            rule.nexus_mod_id,
            None,
            Some(true),
        )
        .await
        {
            if !details.version.trim().is_empty() {
                nexus_version = Some(details.version.trim().to_string());
            }
        }
        if let Ok((_, slots)) =
            author_list_nexus_mod_files(rule.nexus_v3_id.clone(), rule.nexus_mod_id).await
        {
            for s in slots {
                slot_name_map.insert(s.id.clone(), s.name.clone());
                slot_version_map.insert(s.id, s.latest_version);
            }
        }
    }

    let mut matched_assets = Vec::new();
    let mut used_asset_names = HashSet::new();

    for mapping in &rule.mappings {
        let Some(asset) = release
            .assets
            .iter()
            .find(|a| !used_asset_names.contains(&a.name) && wildcard_matches(&mapping.pattern, &a.name))
        else {
            continue;
        };
        used_asset_names.insert(asset.name.clone());

        let slot_ver = if mapping.slot_id.trim().is_empty() {
            nexus_version.clone()
        } else {
            slot_version_map
                .get(&mapping.slot_id)
                .cloned()
                .flatten()
                .or_else(|| nexus_version.clone())
        };
        let needs_upload = is_version_newer(&gh_version, slot_ver.as_deref());
        let resolved_slot_name = slot_name_map
            .get(&mapping.slot_id)
            .cloned()
            .unwrap_or_else(|| mapping.slot_name.clone());

        matched_assets.push(MatchedGitHubAsset {
            asset_name: asset.name.clone(),
            asset_size: asset.size,
            download_url: asset.download_url.clone(),
            slot_id: mapping.slot_id.clone(),
            slot_name: resolved_slot_name,
            display_name: if mapping.display_name.trim().is_empty() {
                mapping.slot_name.clone()
            } else {
                mapping.display_name.clone()
            },
            category: mapping.category.clone(),
            is_primary: mapping.is_primary,
            slot_current_version: slot_ver,
            needs_upload,
            to_nexus: mapping.to_nexus,
            to_curseforge: rule.push_to_curseforge && mapping.to_curseforge,
        });
    }

    let any_slot_needs = matched_assets.iter().any(|m| m.needs_upload);
    let mod_ver_newer = is_version_newer(&gh_version, nexus_version.as_deref());
    let update_needed = !matched_assets.is_empty() && (any_slot_needs || mod_ver_newer);

    let summary = if matched_assets.is_empty() {
        format!(
            "GitHub {} found ({} archive assets), but 0 assets matched your mapping patterns.",
            release.tag_name,
            release.assets.len()
        )
    } else if !update_needed {
        format!(
            "Up to date — Nexus already has v{} (GitHub latest is v{}). Skipping re-upload.",
            nexus_version.as_deref().unwrap_or(&gh_version),
            gh_version
        )
    } else {
        let count = matched_assets.iter().filter(|m| m.needs_upload).count();
        format!(
            "Update available: GitHub v{} > Nexus v{} — {count}/{} mapped file(s) ready to sync.",
            gh_version,
            nexus_version.as_deref().unwrap_or("none"),
            matched_assets.len()
        )
    };

    Ok(GitHubSyncCheckResult {
        github_version: gh_version,
        nexus_version,
        update_needed,
        summary,
        matched_assets,
        release,
    })
}

async fn download_github_asset_to_temp(
    download_url: &str,
    filename: &str,
    temp_dir: &Path,
) -> AppResult<PathBuf> {
    if !allowed_github_asset_url(download_url) {
        return Err(AppError::Config(format!(
            "Blocked non-GitHub asset download URL: {download_url}"
        )));
    }
    let client = build_client(300)?;
    let token = read_keyring_secret(GH_AUTHOR_KEY_USER);
    let mut req = client
        .get(download_url)
        .header("Accept", "application/octet-stream");
    if let Some(ref tok) = token {
        // Send bearer token only to github.com (redirects to S3 drop auth automatically via reqwest)
        req = req.header("Authorization", format!("Bearer {tok}"));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| AppError::Other(format!("Failed downloading {filename}: {}", e.without_url())))?;
    if !resp.status().is_success() {
        return Err(AppError::Other(format!(
            "GitHub asset download failed for {filename} (HTTP {}).",
            resp.status()
        )));
    }
    if let Some(len) = resp.content_length() {
        if len > MAX_GITHUB_ASSET_BYTES {
            return Err(AppError::Config(format!(
                "{filename} exceeds the 512 MiB automation asset limit."
            )));
        }
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| AppError::Other(format!("Failed reading {filename}: {e}")))?;
    if bytes.is_empty() || bytes.len() as u64 > MAX_GITHUB_ASSET_BYTES {
        return Err(AppError::Config(format!("Invalid size for downloaded asset {filename}.")));
    }
    std::fs::create_dir_all(temp_dir)?;
    let safe_name: String = Path::new(filename)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("release.zip")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let out_path = temp_dir.join(safe_name);
    tokio::fs::write(&out_path, &bytes).await?;
    Ok(out_path)
}

async fn execute_github_sync_rule_internal(
    app: &AppHandle,
    data_dir: &Path,
    rule_id: &str,
    force: bool,
) -> AppResult<GitHubSyncRule> {
    let lock = AUTOMATION_RUN_LOCK.get_or_init(|| AsyncMutex::new(()));
    let _guard = lock.lock().await;

    let mut store = load_automations_from_disk(data_dir)?;
    let rule = store
        .github_rules
        .iter()
        .find(|r| r.id == rule_id)
        .cloned()
        .ok_or_else(|| AppError::NotFound("GitHub sync rule not found.".into()))?;

    let check = evaluate_github_sync_rule(&rule).await?;
    let now_iso = Utc::now().to_rfc3339();

    if !check.update_needed && !force {
        if let Some(target) = store.github_rules.iter_mut().find(|r| r.id == rule_id) {
            target.last_checked_at = Some(now_iso);
            target.last_status = Some("up_to_date".into());
            target.last_message = Some(check.summary.clone());
        }
        save_automations_to_disk(data_dir, &store)?;
        let _ = app.emit_to("main", "author-automation-updated", ());
        return store
            .github_rules
            .into_iter()
            .find(|r| r.id == rule_id)
            .ok_or_else(|| AppError::NotFound("Rule missing after save.".into()));
    }

    let to_upload: Vec<&MatchedGitHubAsset> = check
        .matched_assets
        .iter()
        .filter(|m| force || m.needs_upload)
        .collect();
    if to_upload.is_empty() {
        return Err(AppError::Config(
            "No matched GitHub release assets need uploading.".into(),
        ));
    }

    let staging_dir = data_dir
        .join("automation_staging")
        .join(format!("gh-{}", uuid::Uuid::new_v4()));
    let mut uploaded_notes: Vec<String> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    let mut posted_nexus_changelog = false;
    let release_notes = if rule.use_release_notes_as_changelog {
        let trimmed = check.release.body.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    } else {
        None
    };

    for matched in to_upload {
        let local_zip = match download_github_asset_to_temp(
            &matched.download_url,
            &matched.asset_name,
            &staging_dir,
        )
        .await
        {
            Ok(p) => p,
            Err(e) => {
                errors.push(format!("{}: {e}", matched.asset_name));
                continue;
            }
        };
        let path_str = local_zip.to_string_lossy().to_string();

        if matched.to_nexus {
            let cl = if !posted_nexus_changelog {
                release_notes.clone()
            } else {
                None
            };
            let req = NexusPublishRequest {
                v3_mod_id: rule.nexus_v3_id.clone(),
                game_scoped_mod_id: rule.nexus_mod_id,
                file_id: if matched.slot_id.trim().is_empty() {
                    None
                } else {
                    Some(matched.slot_id.clone())
                },
                archive_path: path_str.clone(),
                display_name: matched.display_name.clone(),
                version: check.github_version.clone(),
                category: matched.category.clone(),
                description: None,
                changelog: cl.clone(),
                archive_existing_version: rule.archive_existing_version,
                update_mod_version: rule.update_mod_version && matched.category == "main",
                primary_mod_manager_download: matched.category == "main" && matched.is_primary,
                allow_mod_manager_download: true,
                show_requirements_pop_up: false,
                staged_upload_id: None,
            };
            match author_publish_nexus(app.clone(), req).await {
                Ok(res) => {
                    if cl.is_some() {
                        posted_nexus_changelog = true;
                    }
                    uploaded_notes.push(format!("{} → Nexus ({})", matched.asset_name, res.message));
                }
                Err(e) => errors.push(format!("{} → Nexus: {e}", matched.asset_name)),
            }
        }

        if matched.to_curseforge {
            if let Some(pid) = rule.curseforge_project_id.filter(|n| *n > 0) {
                let cf_req = CurseForgePublishRequest {
                    project_id: pid,
                    archive_path: path_str.clone(),
                    display_name: format!("{} {}", matched.display_name, check.github_version),
                    changelog: release_notes.clone().unwrap_or_default(),
                    changelog_type: "markdown".into(),
                    release_type: rule.cf_release_type.clone(),
                    game_versions: rule.cf_game_versions.clone(),
                    is_marked_for_manual_release: false,
                };
                match author_publish_curseforge(app.clone(), cf_req).await {
                    Ok(res) => {
                        uploaded_notes.push(format!("{} → CF ({})", matched.asset_name, res.message));
                    }
                    Err(e) => errors.push(format!("{} → CF: {e}", matched.asset_name)),
                }
            }
        }
    }

    let _ = std::fs::remove_dir_all(&staging_dir);

    let mut store = load_automations_from_disk(data_dir)?;
    let status_str = if errors.is_empty() {
        "synced"
    } else if !uploaded_notes.is_empty() {
        "partial"
    } else {
        "failed"
    };
    let summary_msg = if errors.is_empty() {
        format!(
            "Synced v{} ({} upload(s)): {}",
            check.github_version,
            uploaded_notes.len(),
            uploaded_notes.join(" · ")
        )
    } else {
        format!(
            "{} succeeded, {} failed: {}",
            uploaded_notes.len(),
            errors.len(),
            errors.join(" | ")
        )
    };
    if let Some(target) = store.github_rules.iter_mut().find(|r| r.id == rule_id) {
        target.last_checked_at = Some(Utc::now().to_rfc3339());
        if errors.is_empty() {
            target.last_synced_version = Some(check.github_version.clone());
        }
        target.last_status = Some(status_str.into());
        target.last_message = Some(summary_msg);
    }
    save_automations_to_disk(data_dir, &store)?;
    let _ = app.emit_to("main", "author-automation-updated", ());

    store
        .github_rules
        .into_iter()
        .find(|r| r.id == rule_id)
        .ok_or_else(|| AppError::NotFound("Rule missing after execution.".into()))
}

async fn execute_timed_release_internal(
    app: &AppHandle,
    data_dir: &Path,
    job_id: &str,
) -> AppResult<TimedReleaseJob> {
    let lock = AUTOMATION_RUN_LOCK.get_or_init(|| AsyncMutex::new(()));
    let _guard = lock.lock().await;

    let mut store = load_automations_from_disk(data_dir)?;
    let job = {
        let target = store
            .timed_releases
            .iter_mut()
            .find(|j| j.id == job_id)
            .ok_or_else(|| AppError::NotFound("Timed release job not found.".into()))?;
        target.status = "running".into();
        target.last_message = Some("Publishing scheduled release…".into());
        target.clone()
    };
    save_automations_to_disk(data_dir, &store)?;
    let _ = app.emit_to("main", "author-automation-updated", ());

    let mut successes = Vec::new();
    let mut errors = Vec::new();
    let mut posted_versions: HashSet<String> = HashSet::new();
    let shared_cl = job.changelog.trim().to_string();

    for f in &job.files {
        let custom_cl = f
            .custom_changelog
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let ver_key = f.version.trim().to_ascii_lowercase();

        if f.to_nexus {
            let nexus_cl = if !job.post_changelog_to_nexus {
                None
            } else if let Some(c) = custom_cl {
                Some(c.to_string())
            } else if !shared_cl.is_empty() && !posted_versions.contains(&ver_key) {
                Some(shared_cl.clone())
            } else {
                None
            };

            let req = NexusPublishRequest {
                v3_mod_id: job.nexus_v3_id.clone(),
                game_scoped_mod_id: job.nexus_mod_id,
                file_id: if f.nexus_slot_id.trim().is_empty() {
                    None
                } else {
                    Some(f.nexus_slot_id.clone())
                },
                archive_path: f.archive_path.clone(),
                display_name: f.display_name.clone(),
                version: f.version.clone(),
                category: f.nexus_category.clone(),
                description: if f.file_description.trim().is_empty() {
                    None
                } else {
                    Some(f.file_description.clone())
                },
                changelog: nexus_cl.clone(),
                archive_existing_version: job.archive_existing_version,
                update_mod_version: job.update_mod_version && f.nexus_category == "main",
                primary_mod_manager_download: f.nexus_category == "main" && f.is_primary,
                allow_mod_manager_download: true,
                show_requirements_pop_up: false,
                staged_upload_id: None,
            };
            match author_publish_nexus(app.clone(), req).await {
                Ok(res) => {
                    if nexus_cl.is_some() && custom_cl.is_none() {
                        posted_versions.insert(ver_key.clone());
                    }
                    successes.push(format!("{} → Nexus: {}", f.display_name, res.message));
                }
                Err(e) => errors.push(format!("{} → Nexus: {e}", f.display_name)),
            }
        }

        if f.to_curseforge {
            if let Some(pid) = job.curseforge_project_id.filter(|n| *n > 0) {
                let cf_req = CurseForgePublishRequest {
                    project_id: pid,
                    archive_path: f.archive_path.clone(),
                    display_name: f.display_name.clone(),
                    changelog: custom_cl.map(str::to_string).unwrap_or_else(|| shared_cl.clone()),
                    changelog_type: job.cf_changelog_type.clone(),
                    release_type: f.cf_release_type.clone(),
                    game_versions: job.cf_game_versions.clone(),
                    is_marked_for_manual_release: false,
                };
                match author_publish_curseforge(app.clone(), cf_req).await {
                    Ok(res) => successes.push(format!("{} → CF: {}", f.display_name, res.message)),
                    Err(e) => errors.push(format!("{} → CF: {e}", f.display_name)),
                }
            }
        }
    }

    let mut store = load_automations_from_disk(data_dir)?;
    if let Some(target) = store.timed_releases.iter_mut().find(|j| j.id == job_id) {
        target.executed_at = Some(Utc::now().to_rfc3339());
        if errors.is_empty() {
            target.status = "completed".into();
            target.last_message = Some(format!(
                "Published {} upload(s): {}",
                successes.len(),
                successes.join(" · ")
            ));
        } else {
            target.status = "failed".into();
            target.last_message = Some(format!(
                "{} ok, {} failed: {}",
                successes.len(),
                errors.len(),
                errors.join(" | ")
            ));
        }
    }
    save_automations_to_disk(data_dir, &store)?;
    let _ = app.emit_to("main", "author-automation-updated", ());

    store
        .timed_releases
        .into_iter()
        .find(|j| j.id == job_id)
        .ok_or_else(|| AppError::NotFound("Timed release missing after execution.".into()))
}

/// Starts the polite background scheduler that executes due timed releases and
/// enabled auto-polling GitHub→Nexus/CF sync rules while Sync is running.
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // Initial delay so startup stays snappy
        tokio::time::sleep(Duration::from_secs(20)).await;
        let mut interval = tokio::time::interval(Duration::from_secs(30));
        loop {
            interval.tick().await;
            let data_dir = match app.try_state::<AppState>() {
                Some(st) => st.data_dir.clone(),
                None => continue,
            };
            let Ok(store) = load_automations_from_disk(&data_dir) else {
                continue;
            };
            let now = Utc::now();

            // 1. Run any scheduled timed releases whose UTC trigger time has arrived
            let due_jobs: Vec<String> = store
                .timed_releases
                .iter()
                .filter(|j| j.status == "scheduled")
                .filter(|j| {
                    DateTime::parse_from_rfc3339(&j.scheduled_at_utc)
                        .map(|dt| dt.with_timezone(&Utc) <= now)
                        .unwrap_or(false)
                })
                .map(|j| j.id.clone())
                .collect();

            for job_id in due_jobs {
                let _ = execute_timed_release_internal(&app, &data_dir, &job_id).await;
            }

            // 2. Run any enabled GitHub→Nexus auto-poll rules whose interval elapsed
            let due_rules: Vec<String> = store
                .github_rules
                .iter()
                .filter(|r| r.enabled && r.auto_poll_minutes > 0 && !r.mappings.is_empty())
                .filter(|r| match r.last_checked_at.as_deref() {
                    None => true,
                    Some(ts) => DateTime::parse_from_rfc3339(ts)
                        .map(|dt| {
                            (now - dt.with_timezone(&Utc)).num_seconds()
                                >= (r.auto_poll_minutes as i64) * 60
                        })
                        .unwrap_or(true),
                })
                .map(|r| r.id.clone())
                .collect();

            for rule_id in due_rules {
                let _ = execute_github_sync_rule_internal(&app, &data_dir, &rule_id, false).await;
            }
        }
    });
}

#[tauri::command]
pub fn author_get_automations(
    state: tauri::State<'_, AppState>,
) -> AppResult<AuthorAutomationState> {
    load_automations_from_disk(&state.data_dir)
}

#[tauri::command]
pub async fn author_inspect_github_release(
    repo: String,
    include_prereleases: Option<bool>,
) -> AppResult<GitHubReleasePreview> {
    fetch_latest_github_release(&repo, include_prereleases.unwrap_or(false)).await
}

#[tauri::command]
pub fn author_save_github_sync_rule(
    state: tauri::State<'_, AppState>,
    mut rule: GitHubSyncRule,
) -> AppResult<AuthorAutomationState> {
    rule.github_repo = clean_github_repo(&rule.github_repo)?;
    if rule.id.trim().is_empty() {
        rule.id = format!("ghrule-{}", uuid::Uuid::new_v4());
    }
    let mut store = load_automations_from_disk(&state.data_dir)?;
    if let Some(existing) = store.github_rules.iter_mut().find(|r| r.id == rule.id) {
        *existing = rule;
    } else {
        store.github_rules.insert(0, rule);
    }
    save_automations_to_disk(&state.data_dir, &store)?;
    Ok(store)
}

#[tauri::command]
pub fn author_delete_github_sync_rule(
    state: tauri::State<'_, AppState>,
    rule_id: String,
) -> AppResult<AuthorAutomationState> {
    let mut store = load_automations_from_disk(&state.data_dir)?;
    store.github_rules.retain(|r| r.id != rule_id);
    save_automations_to_disk(&state.data_dir, &store)?;
    Ok(store)
}

#[tauri::command]
pub async fn author_check_github_sync_rule(
    state: tauri::State<'_, AppState>,
    rule_id: String,
) -> AppResult<GitHubSyncCheckResult> {
    let mut store = load_automations_from_disk(&state.data_dir)?;
    let rule = store
        .github_rules
        .iter()
        .find(|r| r.id == rule_id)
        .cloned()
        .ok_or_else(|| AppError::NotFound("GitHub sync rule not found.".into()))?;
    let res = evaluate_github_sync_rule(&rule).await?;
    if let Some(target) = store.github_rules.iter_mut().find(|r| r.id == rule_id) {
        target.last_checked_at = Some(Utc::now().to_rfc3339());
        target.last_status = Some(if res.update_needed { "update_ready" } else { "up_to_date" }.into());
        target.last_message = Some(res.summary.clone());
    }
    let _ = save_automations_to_disk(&state.data_dir, &store);
    Ok(res)
}

#[tauri::command]
pub async fn author_run_github_sync_rule(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    rule_id: String,
    force: Option<bool>,
) -> AppResult<GitHubSyncRule> {
    execute_github_sync_rule_internal(&app, &state.data_dir, &rule_id, force.unwrap_or(false)).await
}

#[tauri::command]
pub fn author_save_timed_release(
    state: tauri::State<'_, AppState>,
    mut job: TimedReleaseJob,
) -> AppResult<AuthorAutomationState> {
    if job.files.is_empty() {
        return Err(AppError::Config(
            "Add at least one mod archive file to schedule a timed release.".into(),
        ));
    }
    DateTime::parse_from_rfc3339(&job.scheduled_at_utc).map_err(|_| {
        AppError::Config("Choose a valid release date and time.".into())
    })?;
    if job.id.trim().is_empty() {
        job.id = format!("timed-{}", uuid::Uuid::new_v4());
    }
    if job.created_at.trim().is_empty() {
        job.created_at = Utc::now().to_rfc3339();
    }
    if job.status.trim().is_empty() {
        job.status = "scheduled".into();
    }
    let mut store = load_automations_from_disk(&state.data_dir)?;
    if let Some(existing) = store.timed_releases.iter_mut().find(|j| j.id == job.id) {
        *existing = job;
    } else {
        store.timed_releases.insert(0, job);
    }
    save_automations_to_disk(&state.data_dir, &store)?;
    Ok(store)
}

#[tauri::command]
pub fn author_update_timed_release_status(
    state: tauri::State<'_, AppState>,
    job_id: String,
    status: String,
) -> AppResult<AuthorAutomationState> {
    let next = match status.trim().to_ascii_lowercase().as_str() {
        "scheduled" => "scheduled",
        "paused" => "paused",
        _ => {
            return Err(AppError::Config(
                "Timed release status can only be toggled between 'scheduled' and 'paused'.".into(),
            ));
        }
    };
    let mut store = load_automations_from_disk(&state.data_dir)?;
    if let Some(target) = store.timed_releases.iter_mut().find(|j| j.id == job_id) {
        target.status = next.into();
    }
    save_automations_to_disk(&state.data_dir, &store)?;
    Ok(store)
}

#[tauri::command]
pub fn author_delete_timed_release(
    state: tauri::State<'_, AppState>,
    job_id: String,
) -> AppResult<AuthorAutomationState> {
    let mut store = load_automations_from_disk(&state.data_dir)?;
    store.timed_releases.retain(|j| j.id != job_id);
    save_automations_to_disk(&state.data_dir, &store)?;
    Ok(store)
}

#[tauri::command]
pub async fn author_run_timed_release_now(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    job_id: String,
) -> AppResult<TimedReleaseJob> {
    execute_timed_release_internal(&app, &state.data_dir, &job_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_github_vs_nexus_versions_accurately() {
        assert_eq!(normalize_release_version("v1.0.7.3"), "1.0.7.3");
        assert!(is_version_newer("v1.0.7.3", Some("1.0.7.2")));
        assert!(!is_version_newer("v1.0.7.3", Some("1.0.7.3")));
        assert!(!is_version_newer("v1.0.7.2", Some("1.0.7.3")));
        assert!(is_version_newer("1.0.8", Some("1.0.7.9")));
        assert!(is_version_newer("1.0.0", None));
    }

    #[test]
    fn matches_runeschema_three_assets_with_wildcard_exclusions() {
        let main_pat = "RuneSchema-*-Vortex.zip, !*-Core-*, !*Helpy*";
        let core_pat = "RuneSchema-Core-*-Vortex.zip";
        let helpy_pat = "*Helpy*.zip";

        assert!(wildcard_matches(main_pat, "RuneSchema-1.0.7.3-Vortex.zip"));
        assert!(!wildcard_matches(main_pat, "RuneSchema-Core-1.0.7.3-Vortex.zip"));
        assert!(!wildcard_matches(main_pat, "RuneSchema.Helpy-Standalone-1.0.7.3.zip"));

        assert!(wildcard_matches(core_pat, "RuneSchema-Core-1.0.7.3-Vortex.zip"));
        assert!(!wildcard_matches(core_pat, "RuneSchema-1.0.7.3-Vortex.zip"));

        assert!(wildcard_matches(helpy_pat, "RuneSchema.Helpy-Standalone-1.0.7.3.zip"));
    }

    #[test]
    fn round_trips_automation_state_on_disk() {
        let dir = std::env::temp_dir().join(format!("dw-sync-auto-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let state = AuthorAutomationState {
            github_rules: vec![GitHubSyncRule {
                id: "r1".into(),
                mod_key: "nexus:570".into(),
                mod_name: "RuneSchema".into(),
                nexus_v3_id: Some("v3-570".into()),
                nexus_mod_id: Some(570),
                curseforge_project_id: None,
                github_repo: "RSDW-Modding-Community/RuneSchema".into(),
                include_prereleases: false,
                use_release_notes_as_changelog: true,
                archive_existing_version: true,
                update_mod_version: true,
                push_to_curseforge: false,
                cf_release_type: "release".into(),
                cf_game_versions: vec![],
                mappings: vec![],
                enabled: true,
                auto_poll_minutes: 30,
                last_checked_at: None,
                last_synced_version: None,
                last_status: None,
                last_message: None,
            }],
            timed_releases: vec![],
        };
        save_automations_to_disk(&dir, &state).unwrap();
        let loaded = load_automations_from_disk(&dir).unwrap();
        assert_eq!(loaded.github_rules.len(), 1);
        assert_eq!(loaded.github_rules[0].github_repo, "RSDW-Modding-Community/RuneSchema");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
