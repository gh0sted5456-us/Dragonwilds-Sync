//! Vortex / MO2-inspired per-mod file ownership manifest (`.sync-file-manifest.json`).
//!
//! Tracks the exact relative paths and SHA-256 digests of files shipped by each
//! installed or updated archive so future updates can:
//!   1. Overwrite matching files cleanly (even if marked read-only on Windows),
//!   2. Preserve user-edited config files (`*.ini`, `config.json`, `settings.json`, etc.),
//!   3. Preserve unrelated sibling/add-on files in the same folder (e.g. JBM add-ons), and
//!   4. Cleanly remove obsolete files that WERE shipped by the previous version, are no
//!      longer in the new version, and were NOT modified by the user (preventing stale
//!      renamed/versioned `.pak` conflicts).

use crate::{server_install::hash, AppResult};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

pub const MANIFEST_FILENAME: &str = ".sync-file-manifest.json";
pub const BUNDLES_FILENAME: &str = "install_bundles.json";
pub const MANIFESTS_DIR_NAME: &str = "manifests";
pub const TRASH_MANIFESTS_REL: &str = "trash/manifests";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrackedFileEntry {
    pub rel_path: String,
    pub abs_path: String,
    pub sha256: String,
    pub size_bytes: u64,
}

/// Centralized per-mod install manifest stored under `<data_dir>/manifests/<id>.json`.
/// Remembers every installed file and its exact pathing; on update it updates matching files
/// in place; on uninstall Sync removes every tracked file from the manifest and moves the
/// retired manifest JSON into Application Trash (`<data_dir>/trash/manifests/`).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ModInstallManifest {
    pub schema_version: u32,
    pub id: String,
    pub mod_name: String,
    pub folder_name: String,
    pub lane: String,
    pub root_path: String,
    pub target_path: String,
    pub installed_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installed_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bundle_id: Option<String>,
    #[serde(default)]
    pub files: Vec<TrackedFileEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trashed_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed_file_count: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashedManifestSummary {
    pub file_name: String,
    pub trash_path: String,
    pub mod_name: String,
    pub folder_name: String,
    pub lane: String,
    pub version: Option<String>,
    pub target_path: String,
    pub file_count: usize,
    pub removed_file_count: usize,
    pub trashed_at: String,
}

fn manifest_key_hash(target_path: &Path) -> String {
    use sha2::{Digest, Sha256};
    let norm = norm_abs_path(target_path);
    let digest = Sha256::digest(norm.as_bytes());
    hex::encode(&digest[..12])
}

fn sanitize_slug(raw: &str) -> String {
    let mut s: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if s.len() > 48 {
        s.truncate(48);
    }
    let trimmed = s.trim_matches('_');
    if trimmed.is_empty() {
        "mod".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn manifests_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(MANIFESTS_DIR_NAME)
}

pub fn trash_manifests_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("trash").join("manifests")
}

pub fn find_install_manifest_path(data_dir: &Path, target_path: &Path) -> Option<PathBuf> {
    let dir = manifests_dir(data_dir);
    let direct = dir.join(format!("{}.json", manifest_key_hash(target_path)));
    if direct.is_file() {
        return Some(direct);
    }
    let want = norm_abs_path(target_path);
    let entries = fs::read_dir(&dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&p) {
            if let Ok(mf) = serde_json::from_str::<ModInstallManifest>(&raw) {
                if norm_abs_path(Path::new(&mf.target_path)) == want {
                    return Some(p);
                }
            }
        }
    }
    None
}

pub fn read_install_manifest(data_dir: &Path, target_path: &Path) -> Option<ModInstallManifest> {
    let p = find_install_manifest_path(data_dir, target_path)?;
    let raw = fs::read_to_string(&p).ok()?;
    serde_json::from_str(&raw).ok()
}

/// Scans `target_path` (folder or single `.pak` + companion `.ucas`/`.utoc`/`.sig`) plus any
/// tracked `extra_files` and writes/merges a centralized `ModInstallManifest` under
/// `<data_dir>/manifests/<key>.json`. On updates, matching file pathings are updated in place
/// so the manifest always reflects every file owned by the mod.
#[allow(clippy::too_many_arguments)]
pub fn record_install_manifest(
    data_dir: &Path,
    root_path: &Path,
    target_path: &Path,
    mod_name: &str,
    folder_name: &str,
    lane: &str,
    installed_version: Option<&str>,
    archive_name: Option<&str>,
    project: Option<i64>,
    file_id: Option<i64>,
    bundle_id: Option<&str>,
    extra_files: &[String],
    previous_target: Option<&Path>,
) -> AppResult<ModInstallManifest> {
    let now = chrono::Utc::now().to_rfc3339();
    let existing = read_install_manifest(data_dir, target_path)
        .or_else(|| previous_target.and_then(|p| read_install_manifest(data_dir, p)));

    let mut tracked_by_abs: BTreeMap<String, TrackedFileEntry> = BTreeMap::new();
    // Preserve any existing tracked entries that still exist on disk (e.g. sibling add-ons or
    // files kept in place during a partial update) before refreshing all current files.
    if let Some(ref prev) = existing {
        for f in &prev.files {
            let abs = PathBuf::from(&f.abs_path);
            if abs.is_file() {
                tracked_by_abs.insert(norm_abs_path(&abs), f.clone());
            }
        }
    }

    let mut add_file = |p: &Path| {
        if !p.is_file() {
            return;
        }
        let leaf = p
            .file_name()
            .map(|s| s.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        if leaf == MANIFEST_FILENAME || leaf.starts_with(".sync-mf-") || leaf.starts_with(".sync-thumb.") {
            return;
        }
        let rel = p
            .strip_prefix(root_path)
            .or_else(|_| p.strip_prefix(target_path))
            .map(normalize_rel)
            .unwrap_or_else(|_| leaf.clone());
        let sha = hash(p).map(hex::encode).unwrap_or_default();
        let size = fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        tracked_by_abs.insert(
            norm_abs_path(p),
            TrackedFileEntry {
                rel_path: rel,
                abs_path: p.to_string_lossy().into_owned(),
                sha256: sha,
                size_bytes: size,
            },
        );
    };

    if target_path.is_dir() {
        for entry in walkdir::WalkDir::new(target_path)
            .follow_links(false)
            .into_iter()
            .flatten()
        {
            if entry.file_type().is_file() {
                add_file(entry.path());
            }
        }
    } else if target_path.is_file() {
        add_file(target_path);
        // Include companion PAK sidecar files (.ucas, .utoc, .sig)
        let raw_str = target_path.to_string_lossy().to_string();
        let disabled = raw_str.to_ascii_lowercase().ends_with(".disabled");
        let base_str = if disabled {
            &raw_str[..raw_str.len() - ".disabled".len()]
        } else {
            &raw_str[..]
        };
        let base_path = Path::new(base_str);
        if base_path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("pak"))
        {
            for ext in ["ucas", "utoc", "sig"] {
                let side = base_path.with_extension(ext);
                add_file(&side);
                if disabled {
                    let dis_side = PathBuf::from(format!("{}.disabled", side.display()));
                    add_file(&dis_side);
                }
            }
        }
    }

    for extra in extra_files {
        let ep = PathBuf::from(extra);
        add_file(&ep);
        if ep.extension().is_some_and(|e| e.eq_ignore_ascii_case("pak")) {
            for ext in ["ucas", "utoc", "sig"] {
                add_file(&ep.with_extension(ext));
            }
        }
    }

    let id = manifest_key_hash(target_path);
    let manifest = ModInstallManifest {
        schema_version: 1,
        id: id.clone(),
        mod_name: mod_name.trim().to_string(),
        folder_name: folder_name.trim().to_string(),
        lane: lane.trim().to_string(),
        root_path: root_path.to_string_lossy().into_owned(),
        target_path: target_path.to_string_lossy().into_owned(),
        installed_at: existing
            .as_ref()
            .map(|e| e.installed_at.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| now.clone()),
        updated_at: now,
        installed_version: installed_version
            .map(str::to_string)
            .or_else(|| existing.as_ref().and_then(|e| e.installed_version.clone())),
        archive_name: archive_name
            .map(str::to_string)
            .or_else(|| existing.as_ref().and_then(|e| e.archive_name.clone())),
        project: project.or_else(|| existing.as_ref().and_then(|e| e.project)),
        file_id: file_id.or_else(|| existing.as_ref().and_then(|e| e.file_id)),
        bundle_id: bundle_id
            .map(str::to_string)
            .or_else(|| existing.as_ref().and_then(|e| e.bundle_id.clone())),
        files: tracked_by_abs.into_values().collect(),
        trashed_at: None,
        removed_file_count: None,
    };

    let dir = manifests_dir(data_dir);
    fs::create_dir_all(&dir)?;
    // If folder was renamed on update, remove old manifest file keyed by old path
    if let Some(prev_path) = previous_target {
        if norm_abs_path(prev_path) != norm_abs_path(target_path) {
            if let Some(old_mf_path) = find_install_manifest_path(data_dir, prev_path) {
                let _ = fs::remove_file(old_mf_path);
            }
        }
    }
    let out_path = dir.join(format!("{id}.json"));
    let tmp = dir.join(format!(
        ".sync-inst-mf-{}-{}.json",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    fs::write(&tmp, serde_json::to_string_pretty(&manifest)?)?;
    clear_readonly(&out_path);
    let _ = fs::remove_file(&out_path);
    if fs::rename(&tmp, &out_path).is_err() {
        fs::copy(&tmp, &out_path)?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(manifest)
}

/// Cleans up every tracked file recorded in a mod's manifest (guarded inside `root_path`),
/// removes empty parent directories created for the mod, and moves the retired manifest into
/// Sync's Application Trash (`<data_dir>/trash/manifests/`) so uninstalls are 100% clean and auditable.
pub fn cleanup_manifest_and_move_to_trash(
    data_dir: &Path,
    root_path: &Path,
    target_path: &Path,
    fallback_name: Option<&str>,
    fallback_lane: Option<&str>,
    extra_files: &[String],
) -> AppResult<usize> {
    let active_path = find_install_manifest_path(data_dir, target_path);
    let existing = active_path
        .as_ref()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str::<ModInstallManifest>(&raw).ok());

    let mut removed_count = 0usize;
    let mut touched_parents: Vec<PathBuf> = Vec::new();

    let mut remove_guarded = |p: &Path| {
        if crate::server_install::guard(root_path, p).is_err() {
            return;
        }
        if p.is_file() {
            clear_readonly(p);
            if fs::remove_file(p).is_ok() {
                removed_count += 1;
                if let Some(par) = p.parent() {
                    touched_parents.push(par.to_path_buf());
                }
            }
        }
    };

    if let Some(ref mf) = existing {
        for entry in &mf.files {
            remove_guarded(Path::new(&entry.abs_path));
        }
    }
    for ef in extra_files {
        let ep = PathBuf::from(ef);
        remove_guarded(&ep);
        if ep.extension().is_some_and(|e| e.eq_ignore_ascii_case("pak")) {
            for ext in ["ucas", "utoc", "sig"] {
                remove_guarded(&ep.with_extension(ext));
            }
        }
    }
    // Prune any now-empty directories inside the uninstalled target subtree
    touched_parents.sort_by(|a, b| b.components().count().cmp(&a.components().count()));
    touched_parents.dedup();
    for dir in touched_parents {
        if dir != root_path && crate::server_install::guard(root_path, &dir).is_ok() {
            let _ = fs::remove_dir(&dir);
        }
    }

    // Build retired manifest record and place it into Application Trash
    let now = chrono::Utc::now().to_rfc3339();
    let mut retired = existing.unwrap_or_else(|| {
        let leaf = target_path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Mod".to_string());
        ModInstallManifest {
            schema_version: 1,
            id: manifest_key_hash(target_path),
            mod_name: fallback_name.unwrap_or(&leaf).to_string(),
            folder_name: leaf,
            lane: fallback_lane.unwrap_or("Mod").to_string(),
            root_path: root_path.to_string_lossy().into_owned(),
            target_path: target_path.to_string_lossy().into_owned(),
            installed_at: now.clone(),
            updated_at: now.clone(),
            ..Default::default()
        }
    });
    retired.trashed_at = Some(now.clone());
    retired.removed_file_count = Some(removed_count.max(retired.files.len()));

    let trash_dir = trash_manifests_dir(data_dir);
    fs::create_dir_all(&trash_dir)?;
    let ts = chrono::Utc::now().format("%Y%m%dT%H%M%SZ");
    let slug = sanitize_slug(&retired.mod_name);
    let trash_file = trash_dir.join(format!("{ts}_{slug}_{}.json", retired.id));
    fs::write(&trash_file, serde_json::to_string_pretty(&retired)?)?;

    if let Some(old_active) = active_path {
        clear_readonly(&old_active);
        let _ = fs::remove_file(old_active);
    }

    Ok(removed_count)
}

#[tauri::command]
pub fn list_trashed_manifests(
    state: tauri::State<'_, crate::AppState>,
) -> AppResult<Vec<TrashedManifestSummary>> {
    let dir = trash_manifests_dir(&state.data_dir);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for entry in fs::read_dir(&dir)?.flatten() {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&p) else {
            continue;
        };
        let Ok(mf) = serde_json::from_str::<ModInstallManifest>(&raw) else {
            continue;
        };
        let file_name = p
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(TrashedManifestSummary {
            file_name,
            trash_path: p.to_string_lossy().into_owned(),
            mod_name: mf.mod_name,
            folder_name: mf.folder_name,
            lane: mf.lane,
            version: mf.installed_version,
            target_path: mf.target_path,
            file_count: mf.files.len(),
            removed_file_count: mf.removed_file_count.unwrap_or(mf.files.len()),
            trashed_at: mf.trashed_at.unwrap_or(mf.updated_at),
        });
    }
    out.sort_by(|a, b| b.trashed_at.cmp(&a.trashed_at));
    Ok(out)
}

#[tauri::command]
pub fn delete_trashed_manifest(
    state: tauri::State<'_, crate::AppState>,
    file_name: String,
) -> AppResult<()> {
    let clean = Path::new(&file_name)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    if clean.is_empty() || !clean.ends_with(".json") {
        return Err(crate::AppError::Config("Invalid trashed manifest name.".into()));
    }
    let dir = trash_manifests_dir(&state.data_dir);
    let target = dir.join(&clean);
    if target.is_file() {
        clear_readonly(&target);
        fs::remove_file(&target)?;
    }
    Ok(())
}

#[tauri::command]
pub fn empty_manifest_trash(state: tauri::State<'_, crate::AppState>) -> AppResult<usize> {
    let dir = trash_manifests_dir(&state.data_dir);
    if !dir.is_dir() {
        return Ok(0);
    }
    let mut removed = 0usize;
    for entry in fs::read_dir(&dir)?.flatten() {
        let p = entry.path();
        if p.is_file() && p.extension().and_then(|e| e.to_str()) == Some("json") {
            clear_readonly(&p);
            if fs::remove_file(&p).is_ok() {
                removed += 1;
            }
        }
    }
    Ok(removed)
}

#[tauri::command]
pub fn open_manifest_trash_folder(state: tauri::State<'_, crate::AppState>) -> AppResult<String> {
    let dir = trash_manifests_dir(&state.data_dir);
    fs::create_dir_all(&dir)?;
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer").arg(&dir).spawn();
    }
    Ok(dir.to_string_lossy().into_owned())
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct InstalledFileManifest {
    pub version: u32,
    /// RFC 3339 UTC timestamp when this mod copy was installed or last updated.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installed_at: Option<String>,
    /// Installed version string recorded at install/update time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installed_version: Option<String>,
    /// Upstream provider upload timestamp of the installed archive (if known).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_uploaded_at: Option<String>,
    /// True when this copy was restored from a previous archived version (annotated orange in UI).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_archived_version: bool,
    /// Version label of the restored archive (e.g. "1.2.0").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_version_label: Option<String>,
    /// Timestamp when the restored archive snapshot was originally created.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<String>,
    /// Timestamp when this archived version was restored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restored_at: Option<String>,
    /// Normalized lowercase relative path (`"paks/mymod_p.pak"`) -> SHA-256 hex digest.
    #[serde(default)]
    pub files: BTreeMap<String, String>,
    /// Shared bundle ID linking multi-part installs (e.g. UE4SS + RuneSchema + LogicMods).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bundle_id: Option<String>,
    /// Human-readable name of the source package/bundle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bundle_name: Option<String>,
    /// Loader lane of this component (`"UE4SS"`, `"RuneSchema"`, `"PAK"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lane: Option<String>,
    /// Absolute paths to companion files dropped outside `mod_root` (e.g. LogicMods PAKs).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BundleMember {
    pub lane: String,
    pub name: String,
    pub folder_name: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub managed_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InstallBundle {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_id: Option<i64>,
    pub installed_at: String,
    #[serde(default)]
    pub members: Vec<BundleMember>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InstallBundleRegistry {
    pub version: u32,
    #[serde(default)]
    pub bundles: Vec<InstallBundle>,
}

pub fn norm_abs_path(p: &Path) -> String {
    p.to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

pub fn load_bundles(data_dir: &Path) -> InstallBundleRegistry {
    let path = data_dir.join(BUNDLES_FILENAME);
    let Ok(raw) = fs::read_to_string(&path) else {
        return InstallBundleRegistry {
            version: 1,
            bundles: Vec::new(),
        };
    };
    serde_json::from_str(&raw).unwrap_or_else(|_| InstallBundleRegistry {
        version: 1,
        bundles: Vec::new(),
    })
}

pub fn save_bundles(data_dir: &Path, reg: &InstallBundleRegistry) -> AppResult<()> {
    fs::create_dir_all(data_dir)?;
    let target = data_dir.join(BUNDLES_FILENAME);
    let tmp = data_dir.join(format!(
        ".sync-bundles-{}-{}.json",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    let json = serde_json::to_string_pretty(reg)?;
    fs::write(&tmp, json)?;
    clear_readonly(&target);
    let _ = fs::remove_file(&target);
    if fs::rename(&tmp, &target).is_err() {
        fs::copy(&tmp, &target)?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

/// Records or updates a component inside an install bundle so multi-loader installs
/// (e.g. UE4SS + RuneSchema + LogicMods) stay linked for Smart view and clean uninstall.
pub fn record_bundle_member(
    data_dir: &Path,
    bundle_id: &str,
    bundle_name: &str,
    archive_name: Option<&str>,
    project: Option<i64>,
    file_id: Option<i64>,
    member: BundleMember,
) -> AppResult<()> {
    let clean_id = bundle_id.trim();
    if clean_id.is_empty() || member.path.trim().is_empty() {
        return Ok(());
    }
    let mut reg = load_bundles(data_dir);
    reg.version = 1;
    let norm_target = norm_abs_path(Path::new(&member.path));

    // Remove any stale membership of this exact path in older bundles
    for b in &mut reg.bundles {
        if b.id != clean_id {
            b.members
                .retain(|m| norm_abs_path(Path::new(&m.path)) != norm_target);
        }
    }
    reg.bundles.retain(|b| !b.members.is_empty() || b.id == clean_id);

    if let Some(bundle) = reg.bundles.iter_mut().find(|b| b.id == clean_id) {
        if let Some(existing) = bundle
            .members
            .iter_mut()
            .find(|m| norm_abs_path(Path::new(&m.path)) == norm_target)
        {
            *existing = member;
        } else {
            bundle.members.push(member);
        }
        if bundle.project.is_none() {
            bundle.project = project;
        }
        if bundle.file_id.is_none() {
            bundle.file_id = file_id;
        }
    } else {
        reg.bundles.push(InstallBundle {
            id: clean_id.to_string(),
            name: bundle_name.trim().to_string(),
            archive_name: archive_name.map(str::to_string),
            project,
            file_id,
            installed_at: chrono::Utc::now().to_rfc3339(),
            members: vec![member],
        });
    }
    save_bundles(data_dir, &reg)
}

/// Finds the bundle containing `path` (if any).
pub fn find_bundle_for_path<'a>(reg: &'a InstallBundleRegistry, path: &Path) -> Option<&'a InstallBundle> {
    let norm = norm_abs_path(path);
    reg.bundles.iter().find(|b| {
        b.members
            .iter()
            .any(|m| norm_abs_path(Path::new(&m.path)) == norm)
    })
}

/// Removes one or more uninstalled paths from the bundle registry, pruning empty bundles.
pub fn remove_bundle_members_by_paths(data_dir: &Path, paths: &[PathBuf]) -> AppResult<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let removed: HashSet<String> = paths.iter().map(|p| norm_abs_path(p)).collect();
    let mut reg = load_bundles(data_dir);
    let mut changed = false;
    for b in &mut reg.bundles {
        let before = b.members.len();
        b.members
            .retain(|m| !removed.contains(&norm_abs_path(Path::new(&m.path))));
        if b.members.len() != before {
            changed = true;
        }
    }
    let before_bundles = reg.bundles.len();
    reg.bundles.retain(|b| !b.members.is_empty());
    if reg.bundles.len() != before_bundles {
        changed = true;
    }
    if changed {
        save_bundles(data_dir, &reg)?;
    }
    Ok(())
}

fn fs_timestamp_rfc3339(p: &Path) -> Option<String> {
    let meta = fs::metadata(p).ok()?;
    let st = meta.modified().ok().or_else(|| meta.created().ok())?;
    let dt: chrono::DateTime<chrono::Utc> = st.into();
    Some(dt.to_rfc3339())
}

/// Attaches `bundleId`, `bundleName`, currently-existing `bundlePeers`, and `installedAt`
/// onto scanner inventory rows (used uniformly by both client `installed_mods` and `server_inventory`).
pub fn attach_bundle_metadata_to_rows(data_dir: &Path, rows: &mut [serde_json::Value]) {
    let bundles = load_bundles(data_dir);
    let existing_norms: HashSet<String> = rows
        .iter()
        .filter_map(|r| r["path"].as_str())
        .map(|p| norm_abs_path(Path::new(p)))
        .collect();
    for row in rows.iter_mut() {
        let Some(path_str) = row["path"].as_str().map(str::to_string) else {
            continue;
        };
        let p = Path::new(&path_str);
        let my_norm = norm_abs_path(p);
        let mf = if p.is_dir() { read_manifest(p) } else { None };
        let bundle = find_bundle_for_path(&bundles, p);
        if let Some(bundle) = bundle {
            let peers: Vec<serde_json::Value> = bundle
                .members
                .iter()
                .filter(|m| {
                    let mn = norm_abs_path(Path::new(&m.path));
                    mn != my_norm && existing_norms.contains(&mn)
                })
                .map(|m| {
                    serde_json::json!({
                        "lane": m.lane,
                        "name": m.name,
                        "folderName": m.folder_name,
                        "path": m.path,
                    })
                })
                .collect();
            row["bundleId"] = serde_json::Value::String(bundle.id.clone());
            if !bundle.name.is_empty() {
                row["bundleName"] = serde_json::Value::String(bundle.name.clone());
            }
            if !peers.is_empty() {
                row["bundlePeers"] = serde_json::Value::Array(peers);
            }
        } else if let Some(ref mf) = mf {
            if let Some(ref bid) = mf.bundle_id {
                row["bundleId"] = serde_json::Value::String(bid.clone());
            }
            if let Some(ref bname) = mf.bundle_name {
                row["bundleName"] = serde_json::Value::String(bname.clone());
            }
        }
        // Populate `installedAt` from manifest -> bundle -> receipt -> filesystem mtime
        let installed_at = mf
            .as_ref()
            .and_then(|m| m.installed_at.clone())
            .or_else(|| bundle.map(|b| b.installed_at.clone()).filter(|s| !s.is_empty()))
            .or_else(|| {
                row["receipt"]["installedAt"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            })
            .or_else(|| fs_timestamp_rfc3339(p));
        if let Some(ts) = installed_at {
            if row["installedAt"].is_null() {
                row["installedAt"] = serde_json::Value::String(ts);
            }
        }
        // Expose orange archived-version annotation from `.sync-file-manifest.json`
        if let Some(ref mf) = mf {
            if mf.is_archived_version {
                row["archivedVersion"] = serde_json::json!({
                    "version": mf.archived_version_label.clone().or_else(|| mf.installed_version.clone()),
                    "archivedAt": mf.archived_at,
                    "restoredAt": mf.restored_at,
                });
            }
        }
    }
}

/// Removes tracked extra companion files (e.g. LogicMods PAK/UCAS/UTOC) recorded in
/// a mod's manifest/bundle, strictly guarded inside `root`.
pub fn cleanup_tracked_extra_files(root: &Path, extra_files: &[String]) {
    for raw in extra_files {
        let p = PathBuf::from(raw);
        if crate::server_install::guard(root, &p).is_err() {
            continue;
        }
        if p.is_file() {
            clear_readonly(&p);
            let _ = fs::remove_file(&p);
            if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("pak")) {
                for ext in ["ucas", "utoc"] {
                    let side = p.with_extension(ext);
                    if crate::server_install::guard(root, &side).is_ok() && side.is_file() {
                        clear_readonly(&side);
                        let _ = fs::remove_file(&side);
                    }
                }
            }
            if let Some(parent) = p.parent() {
                if crate::server_install::guard(root, parent).is_ok() {
                    let _ = fs::remove_dir(parent);
                }
            }
        }
    }
}

/// Collects all tracked extra companion files for `path` from both its folder manifest
/// and the centralized bundle registry before uninstall removes the folder.
pub fn collect_tracked_extra_files(data_dir: &Path, path: &Path) -> Vec<String> {
    let mut extra_files = Vec::new();
    if path.is_dir() {
        if let Some(mf) = read_manifest(path) {
            extra_files.extend(mf.extra_files);
        }
    }
    let bundles = load_bundles(data_dir);
    if let Some(b) = find_bundle_for_path(&bundles, path) {
        let norm = norm_abs_path(path);
        for m in &b.members {
            if norm_abs_path(Path::new(&m.path)) == norm {
                extra_files.extend(m.extra_files.iter().cloned());
            }
        }
    }
    extra_files
}

/// Stamps or clears the archived-version restoration state on `.sync-file-manifest.json`
/// so restored previous versions stay annotated in orange across restarts.
pub fn stamp_manifest_archived(
    mod_root: &Path,
    is_archived: bool,
    version_label: Option<&str>,
    archived_at: Option<&str>,
    restored_at: Option<&str>,
) -> AppResult<()> {
    if !mod_root.is_dir() {
        return Ok(());
    }
    let mut mf = read_manifest(mod_root).unwrap_or_else(|| InstalledFileManifest {
        version: 1,
        ..Default::default()
    });
    mf.version = 1;
    mf.is_archived_version = is_archived;
    mf.archived_version_label = if is_archived {
        version_label.map(str::to_string)
    } else {
        None
    };
    mf.archived_at = if is_archived {
        archived_at.map(str::to_string)
    } else {
        None
    };
    mf.restored_at = if is_archived {
        restored_at.map(str::to_string)
    } else {
        None
    };
    let tmp = mod_root.join(format!(
        ".sync-mf-{}-{}.json",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    let json = serde_json::to_string_pretty(&mf)?;
    fs::write(&tmp, json)?;
    let target = mod_root.join(MANIFEST_FILENAME);
    clear_readonly(&target);
    let _ = fs::remove_file(&target);
    if fs::rename(&tmp, &target).is_err() {
        let _ = fs::copy(&tmp, &target);
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

/// Stamps bundle metadata and companion extra files onto an installed folder's
/// `.sync-file-manifest.json`, preserving any tracked file hashes.
pub fn stamp_manifest_bundle(
    mod_root: &Path,
    bundle_id: &str,
    bundle_name: &str,
    lane: &str,
    extra_files: &[String],
) -> AppResult<()> {
    if !mod_root.is_dir() {
        return Ok(());
    }
    let mut mf = read_manifest(mod_root).unwrap_or_else(|| InstalledFileManifest {
        version: 1,
        ..Default::default()
    });
    mf.version = 1;
    mf.installed_at = Some(chrono::Utc::now().to_rfc3339());
    mf.bundle_id = Some(bundle_id.to_string());
    mf.bundle_name = Some(bundle_name.to_string());
    mf.lane = Some(lane.to_string());
    if !extra_files.is_empty() {
        for ef in extra_files {
            if !mf.extra_files.iter().any(|x| x.eq_ignore_ascii_case(ef)) {
                mf.extra_files.push(ef.clone());
            }
        }
    }
    let tmp = mod_root.join(format!(
        ".sync-mf-{}-{}.json",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    let json = serde_json::to_string_pretty(&mf)?;
    fs::write(&tmp, json)?;
    let target = mod_root.join(MANIFEST_FILENAME);
    clear_readonly(&target);
    let _ = fs::remove_file(&target);
    if fs::rename(&tmp, &target).is_err() {
        let _ = fs::copy(&tmp, &target);
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

pub fn normalize_rel(rel: &Path) -> String {
    rel.to_string_lossy()
        .replace('\\', "/")
        .trim_start_matches("./")
        .to_ascii_lowercase()
}

pub fn is_protected_user_config(leaf_lower: &str) -> bool {
    matches!(
        leaf_lower,
        "enabled.txt"
            | "enabled.txt.sync-off"
            | "config.lua"
            | "config.json"
            | "settings.json"
            | "settings.lua"
            | "config.toml"
            | "mods.txt"
            | "runeschema.txt"
            | ".sync-file-manifest.json"
    ) || leaf_lower.ends_with(".ini")
        || leaf_lower.starts_with(".sync-thumb.")
}

/// Clears Windows read-only attribute before replacing/moving a file so read-only
/// files extracted from game/mod archives never fail updates with Access Denied.
pub fn clear_readonly(path: &Path) {
    if let Ok(meta) = fs::metadata(path) {
        let mut perms = meta.permissions();
        if perms.readonly() {
            perms.set_readonly(false);
            let _ = fs::set_permissions(path, perms);
        }
    }
}

pub fn read_manifest(mod_root: &Path) -> Option<InstalledFileManifest> {
    let p = mod_root.join(MANIFEST_FILENAME);
    let raw = fs::read_to_string(&p).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn write_manifest_temp_with_existing(
    tmp_dir: &Path,
    existing_mod_dir: &Path,
    files: BTreeMap<String, String>,
) -> AppResult<PathBuf> {
    let existing = read_manifest(existing_mod_dir);
    let manifest = InstalledFileManifest {
        version: 1,
        installed_at: Some(chrono::Utc::now().to_rfc3339()),
        installed_version: existing.as_ref().and_then(|e| e.installed_version.clone()),
        file_uploaded_at: existing.as_ref().and_then(|e| e.file_uploaded_at.clone()),
        // A fresh install/update clears any prior archived-version rollback marker
        is_archived_version: false,
        archived_version_label: None,
        archived_at: None,
        restored_at: None,
        files,
        bundle_id: existing.as_ref().and_then(|e| e.bundle_id.clone()),
        bundle_name: existing.as_ref().and_then(|e| e.bundle_name.clone()),
        lane: existing.as_ref().and_then(|e| e.lane.clone()),
        extra_files: existing.map(|e| e.extra_files).unwrap_or_default(),
    };
    let tmp = tmp_dir.join(format!(
        ".sync-mf-{}-{}.json",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    let json = serde_json::to_string_pretty(&manifest)?;
    fs::write(&tmp, json)?;
    Ok(tmp)
}

pub fn write_manifest_temp(
    dir: &Path,
    files: BTreeMap<String, String>,
) -> AppResult<PathBuf> {
    write_manifest_temp_with_existing(dir, dir, files)
}

/// Scans an installed or freshly-staged mod directory and writes `.sync-file-manifest.json`
/// for all non-protected payload files so future updates can safely prune unmodified obsolete files.
pub fn write_manifest_for_dir(mod_root: &Path) -> AppResult<()> {
    let mut files = BTreeMap::new();
    for entry in walkdir::WalkDir::new(mod_root)
        .follow_links(false)
        .into_iter()
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(mod_root) else {
            continue;
        };
        let leaf = entry
            .file_name()
            .to_string_lossy()
            .to_ascii_lowercase();
        if leaf == MANIFEST_FILENAME || leaf.starts_with(".sync-mf-") || is_protected_user_config(&leaf)
        {
            continue;
        }
        if let Ok(digest) = hash(entry.path()) {
            files.insert(normalize_rel(rel), hex::encode(digest));
        }
    }
    if files.is_empty() {
        return Ok(());
    }
    let tmp = write_manifest_temp(mod_root, files)?;
    let target = mod_root.join(MANIFEST_FILENAME);
    clear_readonly(&target);
    let _ = fs::remove_file(&target);
    if fs::rename(&tmp, &target).is_err() {
        let _ = fs::copy(&tmp, &target);
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

/// Computes the safe list of obsolete files in `mod_root` to remove on update:
/// ONLY files that:
///   1. Existed in the previous version's `.sync-file-manifest.json`,
///   2. Are NOT in `incoming_rel_keys` (normalized lowercase relative paths),
///   3. Are NOT protected user config files, AND
///   4. Still exist on disk with the EXACT same SHA-256 hash as the previous manifest
///      (meaning the user never edited or replaced them manually).
pub fn find_safe_obsolete_files(
    mod_root: &Path,
    previous: &InstalledFileManifest,
    incoming_rel_keys: &HashSet<String>,
) -> Vec<PathBuf> {
    // Build a case-insensitive lookup of real on-disk paths so normalized lowercase
    // manifest keys match files cleanly on both Windows and case-sensitive Linux/Steam Deck.
    let mut disk_by_rel: std::collections::HashMap<String, PathBuf> =
        std::collections::HashMap::new();
    for entry in walkdir::WalkDir::new(mod_root)
        .follow_root_links(false)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        if !entry.file_type().is_file() {
            continue;
        }
        if let Ok(rel) = entry.path().strip_prefix(mod_root) {
            disk_by_rel.insert(normalize_rel(rel), entry.into_path());
        }
    }

    let mut out = Vec::new();
    for (rel_key, prev_sha) in &previous.files {
        if incoming_rel_keys.contains(rel_key) {
            continue;
        }
        let candidate = match disk_by_rel.get(rel_key) {
            Some(path) => path.clone(),
            None => {
                let direct = mod_root.join(rel_key.replace('/', std::path::MAIN_SEPARATOR_STR));
                if !direct.is_file() {
                    continue;
                }
                direct
            }
        };
        let leaf = candidate
            .file_name()
            .map(|s| s.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        if is_protected_user_config(&leaf) {
            continue;
        }
        if let Ok(cur_hash) = hash(&candidate) {
            if hex::encode(cur_hash).eq_ignore_ascii_case(prev_sha) {
                out.push(candidate);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn removes_only_unmodified_obsolete_files_and_preserves_siblings_and_edited_configs() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        fs::create_dir_all(root.join("paks")).unwrap();

        let old_pak = root.join("paks/Mod_v1_P.pak");
        let kept_pak = root.join("paks/Core_P.pak");
        let sibling_addon = root.join("paks/ArmourAddon_P.pak");
        let edited_lua = root.join("custom.lua");
        let cfg_ini = root.join("config.ini");

        fs::write(&old_pak, b"old-v1-bytes").unwrap();
        fs::write(&kept_pak, b"core-v1-bytes").unwrap();
        fs::write(&sibling_addon, b"addon-bytes").unwrap();
        fs::write(&edited_lua, b"user-edited-lua").unwrap();
        fs::write(&cfg_ini, b"setting=1").unwrap();

        let mut prev_files = BTreeMap::new();
        prev_files.insert("paks/mod_v1_p.pak".into(), hex::encode(hash(&old_pak).unwrap()));
        prev_files.insert("paks/core_p.pak".into(), hex::encode(hash(&kept_pak).unwrap()));
        // Pretend custom.lua originally shipped with different bytes, then the user edited it
        prev_files.insert("custom.lua".into(), "0000000000000000".into());
        prev_files.insert("config.ini".into(), hex::encode(hash(&cfg_ini).unwrap()));
        // Note: sibling_addon is NOT in prev_files because it came from another add-on archive

        let prev = InstalledFileManifest {
            version: 1,
            files: prev_files,
            ..Default::default()
        };
        let mut incoming = HashSet::new();
        incoming.insert("paks/core_p.pak".into());
        incoming.insert("paks/mod_v2_p.pak".into());

        let obsolete = find_safe_obsolete_files(root, &prev, &incoming);
        // ONLY unmodified obsolete `paks/Mod_v1_P.pak` is flagged for cleanup!
        // Sibling add-on, user-edited script, and config.ini are all 100% preserved.
        assert_eq!(obsolete.len(), 1);
        assert_eq!(
            normalize_rel(obsolete[0].strip_prefix(root).unwrap()),
            "paks/mod_v1_p.pak"
        );
    }

    #[test]
    fn bundle_registry_tracks_hybrid_ue4ss_and_runeschema_and_cleans_up_on_uninstall() {
        let tmp = tempdir().unwrap();
        let data_dir = tmp.path().join("data");
        let ue_dir = tmp.path().join("ue4ss/Mods/HybridMod");
        let rs_dir = tmp.path().join("ue4ss/Mods/RuneSchema/mods/HybridMod");
        fs::create_dir_all(&ue_dir).unwrap();
        fs::create_dir_all(&rs_dir).unwrap();

        let bundle_id = "session-hybrid-001";
        let extra_pak = tmp.path().join("Paks/LogicMods/HybridMod.pak");
        record_bundle_member(
            &data_dir,
            bundle_id,
            "HybridMod",
            Some("HybridMod-1.0.zip"),
            Some(999),
            Some(1234),
            BundleMember {
                lane: "UE4SS".into(),
                name: "HybridMod".into(),
                folder_name: "HybridMod".into(),
                path: ue_dir.to_string_lossy().into_owned(),
                managed_id: None,
                extra_files: vec![extra_pak.to_string_lossy().into_owned()],
            },
        )
        .unwrap();
        record_bundle_member(
            &data_dir,
            bundle_id,
            "HybridMod",
            Some("HybridMod-1.0.zip"),
            Some(999),
            Some(1234),
            BundleMember {
                lane: "RuneSchema".into(),
                name: "HybridMod".into(),
                folder_name: "HybridMod".into(),
                path: rs_dir.to_string_lossy().into_owned(),
                managed_id: None,
                extra_files: Vec::new(),
            },
        )
        .unwrap();

        stamp_manifest_bundle(&ue_dir, bundle_id, "HybridMod", "UE4SS", &[extra_pak.to_string_lossy().into_owned()]).unwrap();
        stamp_manifest_bundle(&rs_dir, bundle_id, "HybridMod", "RuneSchema", &[]).unwrap();

        let reg = load_bundles(&data_dir);
        let found = find_bundle_for_path(&reg, &rs_dir).expect("should find bundle from RuneSchema side");
        assert_eq!(found.id, bundle_id);
        assert_eq!(found.members.len(), 2);

        let ue_mf = read_manifest(&ue_dir).unwrap();
        assert_eq!(ue_mf.bundle_id.as_deref(), Some(bundle_id));
        assert_eq!(ue_mf.extra_files.len(), 1);

        remove_bundle_members_by_paths(&data_dir, &[ue_dir.clone(), rs_dir.clone()]).unwrap();
        let after = load_bundles(&data_dir);
        assert!(after.bundles.is_empty(), "bundle should prune once all parts are removed");
    }

    #[test]
    fn install_manifest_tracks_paths_updates_in_place_and_moves_to_application_trash_on_uninstall() {
        let tmp = tempdir().unwrap();
        let data_dir = tmp.path().join("app_data");
        let game_root = tmp.path().join("Game");
        let mod_dir = game_root.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods/MyMod");
        let extra_pak = game_root.join("RSDragonwilds/Content/Paks/LogicMods/MyMod_P.pak");
        let extra_ucas = game_root.join("RSDragonwilds/Content/Paks/LogicMods/MyMod_P.ucas");
        fs::create_dir_all(mod_dir.join("Scripts")).unwrap();
        fs::create_dir_all(extra_pak.parent().unwrap()).unwrap();
        fs::write(mod_dir.join("Scripts/main.lua"), b"-- v1").unwrap();
        fs::write(&extra_pak, b"pak-v1").unwrap();
        fs::write(&extra_ucas, b"ucas-v1").unwrap();

        // 1. Install records every file path + hash in centralized manifest
        let mf1 = record_install_manifest(
            &data_dir,
            &game_root,
            &mod_dir,
            "My Mod",
            "MyMod",
            "UE4SS",
            Some("1.0.0"),
            Some("MyMod-1.0.zip"),
            Some(555),
            Some(101),
            Some("bundle-1"),
            &[extra_pak.to_string_lossy().into_owned()],
            None,
        )
        .unwrap();
        assert_eq!(mf1.files.len(), 3);
        assert!(find_install_manifest_path(&data_dir, &mod_dir).is_some());

        // 2. Update refreshes changed files in place and keeps manifest synced
        fs::write(mod_dir.join("Scripts/main.lua"), b"-- v2 updated").unwrap();
        let mf2 = record_install_manifest(
            &data_dir,
            &game_root,
            &mod_dir,
            "My Mod",
            "MyMod",
            "UE4SS",
            Some("2.0.0"),
            Some("MyMod-2.0.zip"),
            Some(555),
            Some(202),
            Some("bundle-1"),
            &[extra_pak.to_string_lossy().into_owned()],
            Some(&mod_dir),
        )
        .unwrap();
        assert_eq!(mf2.installed_version.as_deref(), Some("2.0.0"));
        assert_eq!(mf2.installed_at, mf1.installed_at);
        assert_eq!(mf2.files.len(), 3);

        // 3. Uninstall removes all manifest-tracked files & moves manifest into Application Trash
        let removed = cleanup_manifest_and_move_to_trash(
            &data_dir,
            &game_root,
            &mod_dir,
            Some("My Mod"),
            Some("UE4SS"),
            &[],
        )
        .unwrap();
        assert_eq!(removed, 3);
        assert!(!mod_dir.join("Scripts/main.lua").exists());
        assert!(!extra_pak.exists());
        assert!(!extra_ucas.exists());
        assert!(
            find_install_manifest_path(&data_dir, &mod_dir).is_none(),
            "active manifest should be removed on uninstall"
        );
        let trash_entries: Vec<_> = fs::read_dir(trash_manifests_dir(&data_dir))
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(
            trash_entries.len(),
            1,
            "retired manifest should be moved into Application Trash"
        );
        let trashed_mf: ModInstallManifest =
            serde_json::from_str(&fs::read_to_string(trash_entries[0].path()).unwrap()).unwrap();
        assert!(trashed_mf.trashed_at.is_some());
        assert_eq!(trashed_mf.mod_name, "My Mod");
        assert_eq!(trashed_mf.files.len(), 3);
    }
}
