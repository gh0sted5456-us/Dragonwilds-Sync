//! Per-mod version archiving and rollback so users can snapshot any installed mod
//! before updating and cleanly revert to a previous archived version at any time.
//!
//! Restored archived mods are stamped in `.sync-file-manifest.json` (`is_archived_version = true`)
//! so Sync annotates them in orange across restarts and pauses auto-updates until the user
//! explicitly updates them again.

use crate::{
    game_detect, install_manifest, server_install::guard, AppError, AppResult, AppState,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::State;

const ARCHIVES_REGISTRY: &str = "mod_version_archives.json";
const DEFAULT_MAX_ARCHIVES: usize = 5;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModVersionArchive {
    pub id: String,
    pub mod_key: String,
    pub mod_name: String,
    pub lane: String,
    pub version: String,
    pub archived_at: String,
    pub size_bytes: u64,
    pub archive_path: String,
    pub original_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ArchiveRegistry {
    version: u32,
    #[serde(default)]
    archives: Vec<ModVersionArchive>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoredArchiveResult {
    pub archive_id: String,
    pub mod_name: String,
    pub version: String,
    pub archived_at: String,
    pub restored_at: String,
    pub files_restored: usize,
}

fn sanitize_key(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        "mod".to_string()
    } else {
        trimmed.chars().take(64).collect()
    }
}

fn load_registry(data_dir: &Path) -> ArchiveRegistry {
    let path = data_dir.join(ARCHIVES_REGISTRY);
    let Ok(raw) = fs::read_to_string(&path) else {
        return ArchiveRegistry {
            version: 1,
            archives: Vec::new(),
        };
    };
    serde_json::from_str(&raw).unwrap_or_else(|_| ArchiveRegistry {
        version: 1,
        archives: Vec::new(),
    })
}

fn save_registry(data_dir: &Path, reg: &ArchiveRegistry) -> AppResult<()> {
    fs::create_dir_all(data_dir)?;
    let target = data_dir.join(ARCHIVES_REGISTRY);
    let tmp = data_dir.join(format!(
        ".sync-arch-reg-{}-{}.json",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    fs::write(&tmp, serde_json::to_string_pretty(reg)?)?;
    install_manifest::clear_readonly(&target);
    let _ = fs::remove_file(&target);
    if fs::rename(&tmp, &target).is_err() {
        fs::copy(&tmp, &target)?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

fn zip_mod_path(source: &Path, dest_zip: &Path) -> AppResult<u64> {
    if let Some(parent) = dest_zip.parent() {
        fs::create_dir_all(parent)?;
    }
    let file = fs::File::create(dest_zip)?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    if source.is_file() {
        let leaf = source
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "mod.file".into());
        zip.start_file(leaf, opts)
            .map_err(|e| AppError::Archive(e.to_string()))?;
        let mut f = fs::File::open(source)?;
        let mut buf = Vec::new();
        f.read_to_end(&mut buf)?;
        zip.write_all(&buf)?;
    } else if source.is_dir() {
        for entry in walkdir::WalkDir::new(source)
            .follow_links(false)
            .into_iter()
            .flatten()
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let Ok(rel) = entry.path().strip_prefix(source) else {
                continue;
            };
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            let leaf_lower = entry
                .file_name()
                .to_string_lossy()
                .to_ascii_lowercase();
            // Skip transient lock/temp files
            if leaf_lower.starts_with(".sync-mf-") || leaf_lower.starts_with(".sync-thumb.") {
                continue;
            }
            zip.start_file(rel_str, opts)
                .map_err(|e| AppError::Archive(e.to_string()))?;
            let mut f = fs::File::open(entry.path())?;
            std::io::copy(&mut f, &mut zip)?;
        }
    } else {
        return Err(AppError::Config("Target mod path does not exist on disk.".into()));
    }
    zip.finish().map_err(|e| AppError::Archive(e.to_string()))?;
    Ok(fs::metadata(dest_zip).map(|m| m.len()).unwrap_or(0))
}

/// Core synchronous archiver called by both the Tauri command and automatic
/// pre-update archiving inside `install_direct`.
pub fn archive_path_sync(
    data_dir: &Path,
    staging_dir: &Path,
    target_path: &Path,
    mod_name: &str,
    lane: &str,
    version: Option<&str>,
    keep_max: Option<usize>,
) -> AppResult<ModVersionArchive> {
    if !target_path.exists() {
        return Err(AppError::Config("Cannot archive mod: path not found on disk.".into()));
    }
    let clean_ver = version
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_string();
    let folder_leaf = target_path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| mod_name.to_string());
    let mod_key = sanitize_key(&format!("{}_{}", lane.to_ascii_lowercase(), folder_leaf));
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now();
    let stamp = now.format("%Y%m%d-%H%M%S").to_string();
    let safe_ver = sanitize_key(&clean_ver);
    let archive_dir = staging_dir.join("mod-version-archives").join(&mod_key);
    let zip_name = format!("{stamp}_v{safe_ver}_{}.zip", &id[..8]);
    let dest_zip = archive_dir.join(zip_name);

    let size_bytes = zip_mod_path(target_path, &dest_zip)?;

    let entry = ModVersionArchive {
        id,
        mod_key: mod_key.clone(),
        mod_name: mod_name.trim().to_string(),
        lane: lane.trim().to_string(),
        version: clean_ver,
        archived_at: now.to_rfc3339(),
        size_bytes,
        archive_path: dest_zip.to_string_lossy().into_owned(),
        original_path: target_path.to_string_lossy().into_owned(),
    };

    let mut reg = load_registry(data_dir);
    reg.version = 1;
    reg.archives.insert(0, entry.clone());

    // Prune older snapshots for this mod beyond keep_max
    let max_keep = keep_max.unwrap_or(DEFAULT_MAX_ARCHIVES).clamp(1, 25);
    let mut kept_for_mod = 0usize;
    let mut pruned_paths: Vec<PathBuf> = Vec::new();
    reg.archives.retain(|a| {
        if a.mod_key.eq_ignore_ascii_case(&mod_key) {
            kept_for_mod += 1;
            if kept_for_mod > max_keep {
                pruned_paths.push(PathBuf::from(&a.archive_path));
                return false;
            }
        }
        true
    });
    for old_zip in pruned_paths {
        let _ = fs::remove_file(old_zip);
    }
    save_registry(data_dir, &reg)?;
    Ok(entry)
}

#[tauri::command]
pub async fn archive_mod_version(
    state: State<'_, AppState>,
    target_path: String,
    mod_name: String,
    lane: String,
    version: Option<String>,
    keep_max: Option<usize>,
) -> AppResult<ModVersionArchive> {
    let data_dir = state.data_dir.clone();
    let settings = state.get_settings()?;
    let staging_dir = PathBuf::from(settings.staging_dir);
    tokio::task::spawn_blocking(move || {
        archive_path_sync(
            &data_dir,
            &staging_dir,
            Path::new(target_path.trim()),
            &mod_name,
            &lane,
            version.as_deref(),
            keep_max,
        )
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn list_mod_version_archives(
    state: State<'_, AppState>,
    target_path: Option<String>,
    mod_name: Option<String>,
) -> AppResult<Vec<ModVersionArchive>> {
    let data_dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let reg = load_registry(&data_dir);
        let target_norm = target_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(|s| install_manifest::norm_abs_path(Path::new(s.trim())));
        let target_leaf = target_path
            .as_deref()
            .and_then(|s| Path::new(s.trim()).file_name())
            .map(|n| n.to_string_lossy().to_ascii_lowercase());
        let name_lower = mod_name
            .as_deref()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());

        let mut list: Vec<ModVersionArchive> = reg
            .archives
            .into_iter()
            .filter(|a| Path::new(&a.archive_path).is_file())
            .filter(|a| {
                if target_norm.is_none() && name_lower.is_none() {
                    return true;
                }
                if let Some(ref tn) = target_norm {
                    if install_manifest::norm_abs_path(Path::new(&a.original_path)) == *tn {
                        return true;
                    }
                }
                if let Some(ref leaf) = target_leaf {
                    let orig_leaf = Path::new(&a.original_path)
                        .file_name()
                        .map(|n| n.to_string_lossy().to_ascii_lowercase());
                    if orig_leaf.as_deref() == Some(leaf.as_str()) {
                        return true;
                    }
                }
                if let Some(ref nl) = name_lower {
                    if a.mod_name.to_ascii_lowercase() == *nl {
                        return true;
                    }
                }
                false
            })
            .collect();
        list.sort_by(|a, b| b.archived_at.cmp(&a.archived_at));
        Ok(list)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn restore_mod_version_archive(
    state: State<'_, AppState>,
    archive_id: String,
    target_path: String,
) -> AppResult<RestoredArchiveResult> {
    let data_dir = state.data_dir.clone();
    let db = state.db.clone();
    let lock = state.deployment.clone();
    let settings = state.get_settings()?;
    tokio::task::spawn_blocking(move || {
        let _guard = crate::installed::acquire_lock(
            &lock,
            5_000,
            "Wait for the active game folder operation to finish, then retry.",
        )?;
        if game_detect::is_game_running() {
            return Err(AppError::GameRunning);
        }
        let reg = load_registry(&data_dir);
        let entry = reg
            .archives
            .into_iter()
            .find(|a| a.id == archive_id)
            .ok_or_else(|| AppError::Config("Saved version archive was not found.".into()))?;
        let zip_path = PathBuf::from(&entry.archive_path);
        if !zip_path.is_file() {
            return Err(AppError::Config(
                "Archive ZIP file is missing on disk.".into(),
            ));
        }

        let target = PathBuf::from(target_path.trim());
        let parent_root = target
            .parent()
            .ok_or_else(|| AppError::Config("Invalid restore destination.".into()))?;
        // Ensure target is inside an active game folder, server folder, or Sync staging directory
        let staging_root = PathBuf::from(&settings.staging_dir);
        let active_inst = game_detect::active_installation(&settings).ok();
        let allowed_roots: Vec<PathBuf> = [
            Some(staging_root),
            active_inst.map(|i| PathBuf::from(i.root_path)),
        ]
        .into_iter()
        .flatten()
        .chain(
            db.list_server_worlds()
                .unwrap_or_default()
                .into_iter()
                .map(|w| PathBuf::from(w.install_dir)),
        )
        .collect();
        let matched_root = allowed_roots
            .iter()
            .find(|r| target.starts_with(r))
            .ok_or_else(|| {
                AppError::Config(
                    "Restore target is outside recognized game, server, and staging directories."
                        .into(),
                )
            })?;
        guard(matched_root, &target)?;

        let restored_at = chrono::Utc::now().to_rfc3339();
        let mut files_restored = 0usize;

        let zip_file = fs::File::open(&zip_path)?;
        let mut archive = zip::ZipArchive::new(zip_file)
            .map_err(|e| AppError::Archive(format!("Could not read version archive: {e}")))?;

        if target.is_file() {
            if archive.len() == 0 {
                return Err(AppError::Archive("Version archive is empty.".into()));
            }
            let mut zf = archive
                .by_index(0)
                .map_err(|e| AppError::Archive(e.to_string()))?;
            let mut buf = Vec::new();
            zf.read_to_end(&mut buf)?;
            install_manifest::clear_readonly(&target);
            fs::write(&target, &buf)?;
            files_restored = 1;
        } else {
            // Preserve enabled.txt / enabled.txt.sync-off state during directory restore
            let had_enabled = target.join("enabled.txt").is_file();
            let had_sync_off = target.join("enabled.txt.sync-off").is_file();

            // Extract into a sibling temp folder first for atomic-like swap safety
            let work = tempfile::tempdir_in(parent_root)?;
            for i in 0..archive.len() {
                let mut zf = archive
                    .by_index(i)
                    .map_err(|e| AppError::Archive(e.to_string()))?;
                let Some(rel) = zf.enclosed_name() else {
                    continue;
                };
                let out = work.path().join(&rel);
                if zf.is_dir() {
                    fs::create_dir_all(&out)?;
                } else {
                    if let Some(p) = out.parent() {
                        fs::create_dir_all(p)?;
                    }
                    let mut out_file = fs::File::create(&out)?;
                    std::io::copy(&mut zf, &mut out_file)?;
                    files_restored += 1;
                }
            }

            // Clear non-protected existing payload files in target before copying restored files
            if target.is_dir() {
                for entry_dir in walkdir::WalkDir::new(&target)
                    .contents_first(true)
                    .follow_links(false)
                    .into_iter()
                    .flatten()
                {
                    let p = entry_dir.path();
                    if p == target {
                        continue;
                    }
                    let leaf = entry_dir.file_name().to_string_lossy().to_ascii_lowercase();
                    if leaf == "enabled.txt"
                        || leaf == "enabled.txt.sync-off"
                        || leaf.starts_with(".sync-thumb.")
                    {
                        continue;
                    }
                    if entry_dir.file_type().is_file() {
                        install_manifest::clear_readonly(p);
                        let _ = fs::remove_file(p);
                    } else if entry_dir.file_type().is_dir() {
                        let _ = fs::remove_dir(p);
                    }
                }
            } else {
                fs::create_dir_all(&target)?;
            }

            // Copy restored archive contents into target
            for entry_dir in walkdir::WalkDir::new(work.path())
                .follow_links(false)
                .into_iter()
                .flatten()
            {
                if !entry_dir.file_type().is_file() {
                    continue;
                }
                let Ok(rel) = entry_dir.path().strip_prefix(work.path()) else {
                    continue;
                };
                let leaf = entry_dir.file_name().to_string_lossy().to_ascii_lowercase();
                if leaf == "enabled.txt" || leaf == "enabled.txt.sync-off" {
                    continue;
                }
                let dst = target.join(rel);
                if let Some(p) = dst.parent() {
                    fs::create_dir_all(p)?;
                }
                install_manifest::clear_readonly(&dst);
                fs::copy(entry_dir.path(), &dst)?;
            }

            // Restore prior enabled state cleanly
            if had_enabled && !target.join("enabled.txt").is_file() {
                let _ = fs::write(target.join("enabled.txt"), "");
            } else if had_sync_off && !target.join("enabled.txt.sync-off").is_file() {
                let _ = fs::write(target.join("enabled.txt.sync-off"), "");
            }

            // Rebuild manifest & stamp `is_archived_version = true` on disk so Sync marks it orange!
            let _ = install_manifest::write_manifest_for_dir(&target);
            let _ = install_manifest::stamp_manifest_archived(
                &target,
                true,
                Some(&entry.version),
                Some(&entry.archived_at),
                Some(&restored_at),
            );
        }

        // Update local receipt version if present
        let _ = crate::installed::update_receipt_version(&db, &target, &entry.version, None);

        Ok(RestoredArchiveResult {
            archive_id: entry.id,
            mod_name: entry.mod_name,
            version: entry.version,
            archived_at: entry.archived_at,
            restored_at,
            files_restored,
        })
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn delete_mod_version_archive(
    state: State<'_, AppState>,
    archive_id: String,
) -> AppResult<()> {
    let data_dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let mut reg = load_registry(&data_dir);
        let mut removed_file: Option<PathBuf> = None;
        reg.archives.retain(|a| {
            if a.id == archive_id {
                removed_file = Some(PathBuf::from(&a.archive_path));
                return false;
            }
            true
        });
        if let Some(p) = removed_file {
            let _ = fs::remove_file(p);
        }
        save_registry(&data_dir, &reg)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn archives_mod_folder_prunes_old_snapshots_and_stamps_manifest() {
        let tmp = tempdir().unwrap();
        let data_dir = tmp.path().join("data");
        let staging_dir = tmp.path().join("staging");
        let mod_dir = tmp.path().join("game/ue4ss/Mods/TestMod");
        fs::create_dir_all(mod_dir.join("Scripts")).unwrap();
        fs::write(mod_dir.join("Scripts/main.lua"), "print('v1')").unwrap();
        fs::write(mod_dir.join("enabled.txt"), "").unwrap();

        let a1 = archive_path_sync(
            &data_dir,
            &staging_dir,
            &mod_dir,
            "TestMod",
            "UE4SS",
            Some("1.0.0"),
            Some(2),
        )
        .unwrap();
        assert!(Path::new(&a1.archive_path).is_file());
        assert_eq!(a1.version, "1.0.0");

        let a2 = archive_path_sync(
            &data_dir,
            &staging_dir,
            &mod_dir,
            "TestMod",
            "UE4SS",
            Some("1.1.0"),
            Some(2),
        )
        .unwrap();
        let a3 = archive_path_sync(
            &data_dir,
            &staging_dir,
            &mod_dir,
            "TestMod",
            "UE4SS",
            Some("1.2.0"),
            Some(2),
        )
        .unwrap();

        let reg = load_registry(&data_dir);
        assert_eq!(reg.archives.len(), 2, "should prune oldest snapshot beyond keep_max=2");
        assert!(reg.archives.iter().any(|x| x.id == a2.id));
        assert!(reg.archives.iter().any(|x| x.id == a3.id));
        assert!(!Path::new(&a1.archive_path).exists(), "pruned archive zip should be deleted");
    }
}
