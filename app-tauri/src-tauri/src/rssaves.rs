//! First-class support for RuneSchema's RSSaves plugin & local save extension store.
//!
//! RSSaves (and its legacy sibling folder `%LOCALAPPDATA%\J4SSaves`) stores:
//! - `RSSaves.sqlite3` / `WinGdkNative.sqlite3` (mod save extension DBs)
//! - `saves/*.json` (per-character sidecar extension saves)
//! - `worlds/*.sav` + `worlds/*.meta.json` (world sidecar backups/extensions)
//! - `recovery-vault.json`, `recovery-catalog.json`, `cleanup/attribution-catalog.json`
//! - `vault-backups/`, `PreviewRecovery/`, `worlds/backups/`
//!
//! Active when RuneSchema is installed (or when existing RSSaves data is detected on disk).

use crate::{
    error::{AppError, AppResult},
    game_detect,
    models::GameInstallation,
    AppState,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
};
use tauri::State;
use walkdir::WalkDir;

const MAX_RESTORE_BYTES: u64 = 1024 * 1024 * 1024; // 1 GiB
const MAX_RESTORE_ENTRIES: usize = 20_000;

fn bad(msg: impl Into<String>) -> AppError {
    AppError::Config(msg.into())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RsSavesSidecarEntry {
    pub id: String,
    pub name: String,
    pub kind: String, // "character" | "world" | "vault_backup" | "preview_recovery"
    pub path: String,
    pub meta_path: Option<String>,
    pub size_bytes: u64,
    pub modified_at: String,
    pub section_count: usize,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RsSavesBackupRecord {
    pub id: String,
    pub file_name: String,
    pub label: String,
    pub archive_path: String,
    pub size_bytes: u64,
    pub file_count: usize,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RsSavesStatus {
    pub runeschema_installed: bool,
    pub runeschema_version: Option<String>,
    pub rssaves_plugin_installed: bool,
    pub rssaves_version: Option<String>,
    pub data_dir: Option<String>,
    pub secondary_data_dirs: Vec<String>,
    pub sqlite_present: bool,
    pub sqlite_bytes: u64,
    pub wingdk_sqlite_present: bool,
    pub wingdk_sqlite_bytes: u64,
    pub recovery_vault_present: bool,
    pub recovery_catalog_present: bool,
    pub attribution_catalog_present: bool,
    pub character_sidecar_count: usize,
    pub world_sidecar_count: usize,
    pub vault_backup_count: usize,
    pub preview_recovery_count: usize,
    pub total_bytes: u64,
    pub entries: Vec<RsSavesSidecarEntry>,
}

/// Returns candidate local RSSaves / J4SSaves data directories (in priority order).
/// New installs may use `%LOCALAPPDATA%\RSSaves`; existing RuneSchema / RSSaves uses `%LOCALAPPDATA%\J4SSaves`.
pub fn candidate_data_dirs() -> Vec<PathBuf> {
    let Some(local) = dirs::data_local_dir() else {
        return Vec::new();
    };
    let mut dirs_out = Vec::new();
    for name in ["RSSaves", "J4SSaves"] {
        let p = local.join(name);
        if p.is_dir() {
            dirs_out.push(p);
        }
    }
    dirs_out
}

/// Returns all existing catalog directories (both `RSSaves` and `J4SSaves` if present).
pub fn catalog_dirs() -> Vec<PathBuf> {
    candidate_data_dirs()
}

/// Detects whether RuneSchema's RSSaves plugin is present in the game folder and parses its version.
pub fn detect_rssaves_plugin(inst: &GameInstallation) -> (bool, Option<String>) {
    let rs_dir = Path::new(&inst.runeschema_dir);
    let plugin_candidates = [
        rs_dir.join("dlls/plugins/RSSaves"),
        rs_dir.join("plugins/RSSaves"),
        rs_dir.join("RSSaves"),
    ];
    let mut plugin_found = plugin_candidates.iter().any(|p| p.exists());

    // Also inspect RuneSchema.log for `[RuneSchema] Plugin RSSaves: v1.4.2`
    let mut version: Option<String> = None;
    let log_path = rs_dir.join("RuneSchema.log");
    if let Ok(f) = File::open(&log_path) {
        let mut buf = Vec::new();
        if f.take(256 * 1024).read_to_end(&mut buf).is_ok() {
            let text = String::from_utf8_lossy(&buf);
            if let Ok(re) = regex::Regex::new(
                r"(?im)\[RuneSchema\]\s+Plugin\s+RSSaves(?:\s*:|\s+)(?:\s*v)?(\d+\.\d+\.\d+(?:\.\d+)?)",
            ) {
                if let Some(cap) = re.captures_iter(&text).last() {
                    version = Some(cap[1].to_owned());
                    plugin_found = true;
                }
            }
            if !plugin_found && text.contains("RSSaves") {
                plugin_found = true;
            }
        }
    }

    // Check plugin ID.txt / manifest.json if version wasn't in log
    if version.is_none() {
        for dir in &plugin_candidates {
            if let Some(id) = crate::mod_identity::read(dir) {
                if let Some(v) = id.version.filter(|v| !v.trim().is_empty()) {
                    version = Some(v.trim().trim_start_matches(['v', 'V']).to_owned());
                    plugin_found = true;
                    break;
                }
            }
        }
    }

    (plugin_found, version)
}

fn modified_rfc3339(path: &Path) -> String {
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .map(|t| {
            let dt: DateTime<Utc> = t.into();
            dt.to_rfc3339()
        })
        .unwrap_or_default()
}

fn inspect_character_json(path: &Path) -> (Option<String>, usize) {
    let Ok(meta) = fs::metadata(path) else {
        return (None, 0);
    };
    if meta.len() > 16 * 1024 * 1024 {
        return (None, 0);
    }
    let Ok(raw) = fs::read(path) else {
        return (None, 0);
    };
    let text = if raw.starts_with(&[0xFF, 0xFE]) && raw.len() % 2 == 0 {
        let u16s: Vec<u16> = raw[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16(&u16s).ok()
    } else {
        let plain = raw.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&raw);
        String::from_utf8(plain.to_vec()).ok()
    };
    let Some(text) = text else {
        return (None, 0);
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) else {
        return (None, 0);
    };
    let char_name = val
        .pointer("/meta_data/char_name")
        .or_else(|| val.get("characterName"))
        .or_else(|| val.get("charName"))
        .or_else(|| val.get("name"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let mut sections = 0usize;
    for key in ["RSSaves", "J4SSaves", "sections", "mods"] {
        if let Some(obj) = val.get(key).and_then(|v| v.as_object()) {
            if let Some(inner) = obj
                .get("sections")
                .or_else(|| obj.get("mods"))
                .and_then(|v| v.as_object())
            {
                sections += inner.len();
            } else {
                sections += obj.len();
            }
        }
    }
    (char_name, sections)
}

fn inspect_world_meta(meta_path: &Path) -> Option<String> {
    if !meta_path.is_file() {
        return None;
    }
    let raw = fs::read_to_string(meta_path).ok()?;
    let val: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let world_name = val
        .get("worldName")
        .or_else(|| val.get("name"))
        .or_else(|| val.get("world_name"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    if world_name.is_some() {
        return world_name;
    }
    // Fall back to compact summary of useful keys
    let parts: Vec<String> = ["platform", "store", "updatedAt", "version"]
        .iter()
        .filter_map(|k| {
            val.get(*k)
                .and_then(|v| v.as_str())
                .map(|s| format!("{k}: {s}"))
        })
        .collect();
    (!parts.is_empty()).then(|| parts.join(" · "))
}

pub fn inspect_rssaves_dir(
    data_dir: Option<&Path>,
    secondary_dirs: Vec<PathBuf>,
    runeschema_installed: bool,
    runeschema_version: Option<String>,
    rssaves_plugin_installed: bool,
    rssaves_version: Option<String>,
) -> RsSavesStatus {
    let mut status = RsSavesStatus {
        runeschema_installed,
        runeschema_version,
        rssaves_plugin_installed,
        rssaves_version,
        data_dir: data_dir.map(|p| p.to_string_lossy().to_string()),
        secondary_data_dirs: secondary_dirs
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect(),
        sqlite_present: false,
        sqlite_bytes: 0,
        wingdk_sqlite_present: false,
        wingdk_sqlite_bytes: 0,
        recovery_vault_present: false,
        recovery_catalog_present: false,
        attribution_catalog_present: false,
        character_sidecar_count: 0,
        world_sidecar_count: 0,
        vault_backup_count: 0,
        preview_recovery_count: 0,
        total_bytes: 0,
        entries: Vec::new(),
    };

    let Some(root) = data_dir.filter(|p| p.is_dir()) else {
        return status;
    };

    let sqlite = root.join("RSSaves.sqlite3");
    if let Ok(m) = fs::metadata(&sqlite) {
        if m.is_file() {
            status.sqlite_present = true;
            status.sqlite_bytes = m.len();
        }
    }
    let wingdk = root.join("WinGdkNative.sqlite3");
    if let Ok(m) = fs::metadata(&wingdk) {
        if m.is_file() {
            status.wingdk_sqlite_present = true;
            status.wingdk_sqlite_bytes = m.len();
        }
    }
    status.recovery_vault_present = root.join("recovery-vault.json").is_file();
    status.recovery_catalog_present = root.join("recovery-catalog.json").is_file();
    status.attribution_catalog_present = root.join("cleanup/attribution-catalog.json").is_file();

    // Total disk usage across the RSSaves root
    for entry in WalkDir::new(root)
        .max_depth(4)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_file())
    {
        if let Ok(m) = entry.metadata() {
            status.total_bytes = status.total_bytes.saturating_add(m.len());
        }
    }

    // 1. Character sidecars (saves/*.json)
    let saves_dir = root.join("saves");
    if saves_dir.is_dir() {
        for entry in fs::read_dir(&saves_dir).into_iter().flatten().flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
            if !ext.eq_ignore_ascii_case("json") && !ext.eq_ignore_ascii_case("sav") {
                continue;
            }
            status.character_sidecar_count += 1;
            let stem = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Character")
                .to_string();
            let (parsed_name, sections) = inspect_character_json(&p);
            let size = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            status.entries.push(RsSavesSidecarEntry {
                id: format!("char:{stem}"),
                name: parsed_name.unwrap_or(stem.clone()),
                kind: "character".into(),
                path: p.to_string_lossy().to_string(),
                meta_path: None,
                size_bytes: size,
                modified_at: modified_rfc3339(&p),
                section_count: sections,
                note: Some(format!("ID: {stem}")),
            });
        }
    }

    // 2. World sidecars (worlds/*.sav + optional *.meta.json)
    let worlds_dir = root.join("worlds");
    if worlds_dir.is_dir() {
        for entry in fs::read_dir(&worlds_dir).into_iter().flatten().flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
            if !ext.eq_ignore_ascii_case("sav") {
                continue;
            }
            status.world_sidecar_count += 1;
            let stem = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("World")
                .to_string();
            let meta_candidate = worlds_dir.join(format!("{stem}.meta.json"));
            let meta_note = inspect_world_meta(&meta_candidate);
            let size = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            status.entries.push(RsSavesSidecarEntry {
                id: format!("world:{stem}"),
                name: stem,
                kind: "world".into(),
                path: p.to_string_lossy().to_string(),
                meta_path: meta_candidate
                    .is_file()
                    .then(|| meta_candidate.to_string_lossy().to_string()),
                size_bytes: size,
                modified_at: modified_rfc3339(&p),
                section_count: 0,
                note: meta_note,
            });
        }
    }

    // 3. Vault backups count + PreviewRecovery count
    let vault_dir = root.join("vault-backups");
    if vault_dir.is_dir() {
        for entry in fs::read_dir(&vault_dir).into_iter().flatten().flatten() {
            let p = entry.path();
            if p.is_file() {
                status.vault_backup_count += 1;
                if status.vault_backup_count <= 25 {
                    let name = p
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("Backup")
                        .to_string();
                    let size = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                    status.entries.push(RsSavesSidecarEntry {
                        id: format!("vault:{name}"),
                        name,
                        kind: "vault_backup".into(),
                        path: p.to_string_lossy().to_string(),
                        meta_path: None,
                        size_bytes: size,
                        modified_at: modified_rfc3339(&p),
                        section_count: 0,
                        note: Some("RSSaves Recovery Vault backup".into()),
                    });
                }
            }
        }
    }

    let preview_dir = root.join("PreviewRecovery");
    if preview_dir.is_dir() {
        status.preview_recovery_count = fs::read_dir(&preview_dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.path().is_file())
            .count();
    }

    // Sort newest first
    status
        .entries
        .sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    status
}

/// Checks if a character save file stem matches any RSSaves character sidecar JSON.
pub fn find_character_sidecar_for_save(save_path: &Path) -> Option<String> {
    let stem = save_path.file_stem()?.to_str()?;
    if stem.len() < 4 {
        return None;
    }
    for dir in candidate_data_dirs() {
        let candidate = dir.join("saves").join(format!("{stem}.json"));
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().to_string());
        }
    }
    None
}

fn rssaves_backups_dir(backups_root: &Path) -> PathBuf {
    backups_root.join("rssaves")
}

pub fn backup_rssaves_dir(
    source_dir: &Path,
    backups_root: &Path,
    label: &str,
) -> AppResult<RsSavesBackupRecord> {
    if !source_dir.is_dir() {
        return Err(bad("No RSSaves data folder was found to back up."));
    }
    let out_dir = rssaves_backups_dir(backups_root);
    fs::create_dir_all(&out_dir)?;

    let ts = Utc::now().format("%Y%m%d_%H%M%S");
    let safe_label: String = label
        .trim()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(48)
        .collect();
    let safe_label = if safe_label.is_empty() {
        "rssaves_snapshot".to_string()
    } else {
        safe_label
    };
    let file_name = format!(
        "{ts}_{safe_label}_{}.zip",
        &uuid::Uuid::new_v4().to_string()[..8]
    );
    let archive_path = out_dir.join(&file_name);

    let file = File::create_new(&archive_path)?;
    let mut zw = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .compression_level(Some(1));

    let mut file_count = 0usize;
    for entry in WalkDir::new(source_dir)
        .max_depth(5)
        .into_iter()
        .flatten()
    {
        if entry.file_type().is_symlink() || !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let Ok(rel) = path.strip_prefix(source_dir) else {
            continue;
        };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str.is_empty() {
            continue;
        }
        // Skip SQLite journal/WAL lock files while copying main data cleanly
        if rel_str.ends_with("-shm") || rel_str.ends_with("-wal") {
            continue;
        }
        zw.start_file(&rel_str, opts)
            .map_err(|e| AppError::Archive(format!("RSSaves zip error: {e}")))?;
        let mut src = File::open(path)?;
        std::io::copy(&mut src, &mut zw)?;
        file_count += 1;
    }

    zw.finish()
        .map_err(|e| AppError::Archive(format!("Failed to finalize RSSaves backup zip: {e}")))?;

    let size_bytes = fs::metadata(&archive_path)?.len();
    Ok(RsSavesBackupRecord {
        id: file_name.clone(),
        file_name,
        label: if label.trim().is_empty() {
            "RSSaves Snapshot".into()
        } else {
            label.trim().to_string()
        },
        archive_path: archive_path.to_string_lossy().to_string(),
        size_bytes,
        file_count,
        created_at: Utc::now().to_rfc3339(),
    })
}

pub fn list_rssaves_backups_in(backups_root: &Path) -> Vec<RsSavesBackupRecord> {
    let dir = rssaves_backups_dir(backups_root);
    if !dir.is_dir() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
        let p = entry.path();
        if !p.is_file()
            || !p
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("zip"))
        {
            continue;
        }
        let file_name = p
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("backup.zip")
            .to_string();
        let meta = fs::metadata(&p).ok();
        let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let created_at = modified_rfc3339(&p);
        let file_count = File::open(&p)
            .ok()
            .and_then(|f| zip::ZipArchive::new(f).ok())
            .map(|z| z.len())
            .unwrap_or(0);
        // Strip leading timestamp and trailing short uuid for readable label
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or(&file_name);
        let label = stem
            .split('_')
            .skip(2)
            .collect::<Vec<_>>()
            .join("_")
            .trim_end_matches(|c: char| c.is_ascii_hexdigit() || c == '_')
            .replace('_', " ");
        let label = if label.trim().is_empty() {
            stem.to_string()
        } else {
            label.trim().to_string()
        };
        out.push(RsSavesBackupRecord {
            id: file_name.clone(),
            file_name,
            label,
            archive_path: p.to_string_lossy().to_string(),
            size_bytes,
            file_count,
            created_at,
        });
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    out
}

pub fn restore_rssaves_backup_to(
    target_dir: &Path,
    backups_root: &Path,
    backup_file_name: &str,
    skip_running_check: bool,
) -> AppResult<usize> {
    if !skip_running_check && game_detect::is_game_running() {
        return Err(AppError::GameRunning);
    }
    if backup_file_name.contains(['/', '\\'])
        || backup_file_name.contains("..")
        || !backup_file_name.to_ascii_lowercase().ends_with(".zip")
    {
        return Err(bad("Invalid RSSaves backup filename."));
    }
    let archive_path = rssaves_backups_dir(backups_root).join(backup_file_name);
    if !archive_path.is_file() {
        return Err(AppError::NotFound(format!(
            "RSSaves backup {backup_file_name}"
        )));
    }

    // Validate zip before touching anything
    let f = File::open(&archive_path)?;
    let mut archive = zip::ZipArchive::new(f)
        .map_err(|e| AppError::Archive(format!("Could not open RSSaves backup: {e}")))?;
    if archive.is_empty() {
        return Err(AppError::Archive("This RSSaves backup is empty.".into()));
    }
    if archive.len() > MAX_RESTORE_ENTRIES {
        return Err(AppError::Archive(
            "RSSaves backup exceeds maximum file count.".into(),
        ));
    }
    let mut remaining = MAX_RESTORE_BYTES;
    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|e| AppError::Archive(e.to_string()))?;
        if entry.is_symlink() {
            return Err(AppError::Archive(
                "Symlink entry rejected in RSSaves backup.".into(),
            ));
        }
        let name = entry.name().replace('\\', "/");
        if name.starts_with('/')
            || name
                .split('/')
                .any(|s| s == ".." || s.contains(':') || s.ends_with(['.', ' ']))
        {
            return Err(AppError::Archive(
                "Invalid path inside RSSaves backup.".into(),
            ));
        }
        if !entry.is_dir() {
            remaining = remaining
                .checked_sub(entry.size())
                .ok_or_else(|| AppError::Archive("RSSaves backup exceeds 1 GiB limit.".into()))?;
        }
    }

    // Safety backup of current RSSaves directory if it exists
    if target_dir.is_dir() {
        let _ = backup_rssaves_dir(target_dir, backups_root, "pre_restore_safety");
    } else {
        fs::create_dir_all(target_dir)?;
    }

    let mut restored = 0usize;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| AppError::Archive(e.to_string()))?;
        let name = entry.name().replace('\\', "/");
        if name.is_empty() {
            continue;
        }
        let dest = target_dir.join(&name);
        if entry.is_dir() {
            fs::create_dir_all(&dest)?;
            continue;
        }
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut out = File::create(&dest)?;
        let size = entry.size();
        let copied = std::io::copy(&mut (&mut entry).take(size.saturating_add(1)), &mut out)?;
        if copied != size {
            return Err(AppError::Archive(
                "Unexpected entry size while restoring RSSaves backup.".into(),
            ));
        }
        restored += 1;
    }
    Ok(restored)
}

#[tauri::command]
pub async fn rssaves_status(state: State<'_, AppState>) -> AppResult<RsSavesStatus> {
    let inst = state.active_installation().ok().filter(|i| i.is_valid);
    tokio::task::spawn_blocking(move || {
        let (rs_installed, rs_version, plugin_installed, plugin_version) =
            if let Some(ref game) = inst {
                let dll = Path::new(&game.runeschema_dir).join("dlls/main.dll");
                let installed = dll.is_file();
                let ver = if installed {
                    crate::loader_setup::file_version(&dll)
                } else {
                    None
                };
                let (p_inst, p_ver) = detect_rssaves_plugin(game);
                (installed, ver, p_inst, p_ver)
            } else {
                (false, None, false, None)
            };
        let mut dirs = candidate_data_dirs();
        let primary = if dirs.is_empty() {
            None
        } else {
            Some(dirs.remove(0))
        };
        inspect_rssaves_dir(
            primary.as_deref(),
            dirs,
            rs_installed,
            rs_version,
            plugin_installed,
            plugin_version,
        )
    })
    .await
    .map_err(|e| bad(e.to_string()))
}

#[tauri::command]
pub async fn rssaves_backup(
    state: State<'_, AppState>,
    label: String,
) -> AppResult<RsSavesBackupRecord> {
    let backups_root = PathBuf::from(state.get_settings()?.backups_dir);
    tokio::task::spawn_blocking(move || {
        let dirs = candidate_data_dirs();
        let src = dirs
            .first()
            .ok_or_else(|| bad("No RSSaves data folder found on this PC yet."))?;
        backup_rssaves_dir(src, &backups_root, &label)
    })
    .await
    .map_err(|e| bad(e.to_string()))?
}

#[tauri::command]
pub async fn rssaves_list_backups(
    state: State<'_, AppState>,
) -> AppResult<Vec<RsSavesBackupRecord>> {
    let backups_root = PathBuf::from(state.get_settings()?.backups_dir);
    tokio::task::spawn_blocking(move || list_rssaves_backups_in(&backups_root))
        .await
        .map_err(|e| bad(e.to_string()))
}

#[tauri::command]
pub async fn rssaves_restore_backup(
    state: State<'_, AppState>,
    backup_id: String,
) -> AppResult<usize> {
    let backups_root = PathBuf::from(state.get_settings()?.backups_dir);
    tokio::task::spawn_blocking(move || {
        let dirs = candidate_data_dirs();
        let target = dirs.into_iter().next().or_else(|| {
            dirs::data_local_dir().map(|d| d.join("J4SSaves"))
        }).ok_or_else(|| bad("AppData unavailable."))?;
        restore_rssaves_backup_to(&target, &backups_root, &backup_id, false)
    })
    .await
    .map_err(|e| bad(e.to_string()))?
}

#[tauri::command]
pub async fn rssaves_delete_backup(
    state: State<'_, AppState>,
    backup_id: String,
) -> AppResult<()> {
    let backups_root = PathBuf::from(state.get_settings()?.backups_dir);
    if backup_id.contains(['/', '\\'])
        || backup_id.contains("..")
        || !backup_id.to_ascii_lowercase().ends_with(".zip")
    {
        return Err(bad("Invalid RSSaves backup filename."));
    }
    let path = rssaves_backups_dir(&backups_root).join(&backup_id);
    if path.is_file() {
        fs::remove_file(path)?;
    }
    Ok(())
}

/// Safely deletes an individual RSSaves sidecar or vault-backup file strictly
/// inside one of the known RSSaves data directories. Refuses SQLite database
/// files, symlinks, or any path outside the RSSaves folder tree.
pub fn delete_rssaves_entry_in(roots: &[PathBuf], target_path: &Path) -> AppResult<()> {
    if !target_path.is_absolute() {
        return Err(bad("RSSaves entry path must be absolute."));
    }
    let meta = fs::symlink_metadata(target_path)
        .map_err(|_| bad("RSSaves file no longer exists."))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(bad("Only regular RSSaves files can be deleted."));
    }
    let canonical_target = fs::canonicalize(target_path)
        .map_err(|e| bad(format!("Could not resolve RSSaves path: {e}")))?;
    let inside_root = roots.iter().any(|r| {
        fs::canonicalize(r)
            .ok()
            .is_some_and(|cr| canonical_target.starts_with(&cr))
    });
    if !inside_root {
        return Err(bad(
            "Refused to delete file outside the RSSaves data directory.",
        ));
    }
    let lower_name = canonical_target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if lower_name.ends_with(".sqlite3")
        || lower_name.ends_with(".sqlite3-wal")
        || lower_name.ends_with(".sqlite3-shm")
        || lower_name == "recovery-vault.json"
        || lower_name == "recovery-catalog.json"
        || lower_name == "attribution-catalog.json"
    {
        return Err(bad(
            "Core RSSaves database and catalog files cannot be deleted here.",
        ));
    }
    // Keep the live character/world sidecar that belongs to an actively running game session,
    // while still allowing deletion of all inactive sidecars and vault backups.
    let norm_path = canonical_target.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    let is_live_sidecar = norm_path.contains("/saves/") || norm_path.contains("/worlds/");
    if is_live_sidecar {
        if let Some(started) = crate::game_detect::running_game_info().earliest_started() {
            let mtime_secs = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs());
            if mtime_secs.is_some_and(|t| t + 2 >= started) {
                return Err(bad(
                    "This RSSaves sidecar belongs to the currently running game session and is protected until you close the game.",
                ));
            }
        }
    }
    fs::remove_file(&canonical_target)?;
    Ok(())
}

#[tauri::command]
pub async fn rssaves_delete_entry(entry_path: String) -> AppResult<()> {
    tokio::task::spawn_blocking(move || {
        let roots = candidate_data_dirs();
        delete_rssaves_entry_in(&roots, Path::new(&entry_path))
    })
    .await
    .map_err(|e| bad(e.to_string()))?
}

#[tauri::command]
pub async fn rssaves_delete_entries(entry_paths: Vec<String>) -> AppResult<usize> {
    tokio::task::spawn_blocking(move || {
        let roots = candidate_data_dirs();
        let mut deleted = 0usize;
        for raw in entry_paths {
            delete_rssaves_entry_in(&roots, Path::new(&raw))?;
            deleted += 1;
        }
        Ok(deleted)
    })
    .await
    .map_err(|e| bad(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inspects_backs_up_and_restores_rssaves_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("J4SSaves");
        let backups = tmp.path().join("Backups");
        fs::create_dir_all(data.join("saves")).unwrap();
        fs::create_dir_all(data.join("worlds")).unwrap();
        fs::create_dir_all(data.join("cleanup")).unwrap();
        fs::write(data.join("RSSaves.sqlite3"), b"SQLite format 3\0test").unwrap();
        fs::write(data.join("recovery-vault.json"), b"{}").unwrap();
        fs::write(
            data.join("saves/char01.json"),
            br#"{"meta_data":{"char_name":"Aldric"},"RSSaves":{"sections":{"Northrend":{},"Dye":{}}}}"#,
        )
        .unwrap();
        fs::write(data.join("worlds/w1.sav"), b"GVAS_WORLD").unwrap();
        fs::write(
            data.join("worlds/w1.meta.json"),
            br#"{"worldName":"Ashenfall"}"#,
        )
        .unwrap();

        let status = inspect_rssaves_dir(
            Some(&data),
            Vec::new(),
            true,
            Some("1.4.2".into()),
            true,
            Some("1.4.2".into()),
        );
        assert!(status.runeschema_installed);
        assert!(status.rssaves_plugin_installed);
        assert!(status.sqlite_present);
        assert_eq!(status.character_sidecar_count, 1);
        assert_eq!(status.world_sidecar_count, 1);
        assert!(status
            .entries
            .iter()
            .any(|e| e.kind == "character" && e.name == "Aldric" && e.section_count == 2));
        assert!(status
            .entries
            .iter()
            .any(|e| e.kind == "world" && e.note.as_deref() == Some("Ashenfall")));

        let rec = backup_rssaves_dir(&data, &backups, "before_patch").unwrap();
        assert!(rec.file_count >= 5);
        let listed = list_rssaves_backups_in(&backups);
        assert_eq!(listed.len(), 1);

        // Mutate file and restore
        fs::write(data.join("worlds/w1.sav"), b"CORRUPTED").unwrap();
        let restored = restore_rssaves_backup_to(&data, &backups, &rec.id, true).unwrap();
        assert!(restored >= 5);
        assert_eq!(fs::read(data.join("worlds/w1.sav")).unwrap(), b"GVAS_WORLD");

        // Deleting an individual sidecar/backup file inside RSSaves succeeds,
        // while SQLite databases and files outside RSSaves are strictly refused.
        let vault_bk = data.join("saves/char01.json");
        delete_rssaves_entry_in(std::slice::from_ref(&data), &vault_bk).unwrap();
        assert!(!vault_bk.exists());
        assert!(delete_rssaves_entry_in(std::slice::from_ref(&data), &data.join("RSSaves.sqlite3")).is_err());
        let outside = tmp.path().join("outside.json");
        fs::write(&outside, b"{}").unwrap();
        assert!(delete_rssaves_entry_in(std::slice::from_ref(&data), &outside).is_err());
    }
}
