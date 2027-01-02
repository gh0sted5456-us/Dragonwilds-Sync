use crate::db::Database;
use crate::deployer::quick_sha256;
use crate::error::{AppError, AppResult};
use crate::fomod::copy_dir_recursive;
use crate::game_detect::{self, STEAM_APP_ID};
use crate::models::{
    GameInstallation, GamePlatform, ProfileRecord, SaveBackupRecord, VanillaBackupRecord,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::path::{Path, PathBuf};
use uuid::Uuid;
use walkdir::WalkDir;

const INI_MARKER_START: &str = ";; === DRAGONWILDS LAUNCHER PROFILE START ===";
const INI_MARKER_END: &str = ";; === DRAGONWILDS LAUNCHER PROFILE END ===";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VanillaEstimate {
    pub exe_bytes: u64,
    pub exe_file_count: usize,
    pub paks_bytes: u64,
    pub paks_file_count: usize,
    pub build_id: Option<String>,
    pub steam_update_locked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct VanillaSnapshotFile {
    relative_path: String,
    sha256: String,
    size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct VanillaSnapshotManifest {
    platform: GamePlatform,
    build_id: Option<String>,
    include_paks: bool,
    created_at: String,
    files: Vec<VanillaSnapshotFile>,
}

// ---- Save & World Backups ----

pub fn create_save_backup(
    db: &Database,
    inst: &GameInstallation,
    backups_root: &Path,
    profile_id: &str,
    label: &str,
) -> AppResult<SaveBackupRecord> {
    create_typed_save_backup(db, inst, backups_root, profile_id, label, "both")
}

/// Creates a clearly categorized World Save (`"world"`), Player/Character Save (`"player"`),
/// or Full (`"both"`) snapshot.
pub fn create_typed_save_backup(
    db: &Database,
    inst: &GameInstallation,
    backups_root: &Path,
    profile_id: &str,
    label: &str,
    backup_kind: &str,
) -> AppResult<SaveBackupRecord> {
    let kind = match backup_kind.to_lowercase().as_str() {
        "world" => "world",
        "player" | "character" => "player",
        _ => "both",
    };
    let saves_dir = Path::new(&inst.saves_dir);
    let char_dir = inst.character_saves_dir.as_deref().map(Path::new);

    let out_dir = backups_root.join("saves").join(profile_id);
    std::fs::create_dir_all(&out_dir)?;

    let ts = Utc::now().format("%Y%m%d_%H%M%S");
    let safe_label: String = label
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let archive_path = out_dir.join(format!("{ts}_{kind}_{safe_label}_{}.zip", Uuid::new_v4()));

    let file = File::create_new(&archive_path)?;
    let mut zw = zip::ZipWriter::new(file);
    // UE5 .sav files are already zlib-compressed; fast level-1 deflate keeps snapshots near-instant
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .compression_level(Some(1));

    let mut world_count = 0usize;
    let mut player_count = 0usize;
    if (kind == "world" || kind == "both") && saves_dir.exists() {
        world_count = zip_dir_into(&mut zw, saves_dir, "SaveGames", opts)?;
    }
    if kind == "player" || kind == "both" {
        if let Some(cdir) = char_dir {
            if cdir.exists() {
                player_count = zip_dir_into(&mut zw, cdir, "SaveCharacters", opts)?;
            }
        }
    }
    zw.finish()
        .map_err(|e| AppError::Archive(format!("Failed to finalize save backup zip: {e}")))?;

    let size_bytes = std::fs::metadata(&archive_path)?.len();
    let total_files = world_count + player_count;
    let rec = SaveBackupRecord {
        id: Uuid::new_v4().to_string(),
        profile_id: profile_id.to_string(),
        platform: inst.platform,
        label: if total_files == 0 {
            format!("{label} (empty)")
        } else {
            label.to_string()
        },
        backup_kind: kind.to_string(),
        world_count,
        player_count,
        archive_path: archive_path.to_string_lossy().to_string(),
        size_bytes,
        created_at: Utc::now().to_rfc3339(),
    };
    db.insert_save_backup(&rec)?;
    Ok(rec)
}

pub fn restore_save_backup(
    db: &Database,
    inst: &GameInstallation,
    backups_root: &Path,
    backup_id: &str,
    skip_running_check: bool,
) -> AppResult<()> {
    if !skip_running_check && game_detect::is_game_running() {
        return Err(AppError::GameRunning);
    }
    let backups = db.list_save_backups(None)?;
    let rec = backups
        .into_iter()
        .find(|b| b.id == backup_id)
        .ok_or_else(|| AppError::NotFound(format!("Save backup {backup_id}")))?;

    if !matches!(rec.backup_kind.as_str(), "world" | "player" | "both")
        || rec.platform != inst.platform {
        return Err(AppError::Config("Choose a folder snapshot for the active storefront.".into()));
    }
    // Verify the snapshot before replacing any live files.
    let file = File::open(&rec.archive_path)?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| AppError::Archive(format!("Failed to open save backup: {e}")))?;
    if archive.is_empty() {
        return Err(AppError::Archive("This snapshot contains no saves.".into()));
    }
    if archive.len() > 10_000 {
        return Err(AppError::Archive("Too many entries in save snapshot.".into()));
    }
    let mut remaining_bytes = 2u64 * 1024 * 1024 * 1024;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| AppError::Archive(e.to_string()))?;
        if entry.is_symlink() {
            return Err(AppError::Archive("Linked entry rejected in save snapshot.".into()));
        }
        let name = entry.name().replace('\\', "/");
        let allowed = match name.split_once('/') {
            Some(("SaveGames", rest)) if rec.backup_kind != "player" => rest,
            Some(("SaveCharacters", rest)) if rec.backup_kind != "world" && inst.character_saves_dir.is_some() => rest,
            _ => return Err(AppError::Archive("Unexpected save folder in snapshot.".into())),
        };
        if allowed.split('/').any(|s| s.is_empty() || s == "." || s == ".." || s.contains(':') || s.ends_with(['.', ' '])) {
            return Err(AppError::Archive("Invalid path in save snapshot.".into()));
        }
        if !entry.is_dir() {
            let size = entry.size();
            remaining_bytes = remaining_bytes
                .checked_sub(size)
                .ok_or_else(|| AppError::Archive("Save snapshot exceeds 2 GB limit.".into()))?;
            use std::io::Read;
            let copied = std::io::copy(&mut (&mut entry).take(size.saturating_add(1)), &mut std::io::sink())?;
            if copied != size {
                return Err(AppError::Archive("Incorrect entry size in save snapshot.".into()));
            }
        }
    }
    create_typed_save_backup(
        db, inst, backups_root, &rec.profile_id, "pre_restore_safety", &rec.backup_kind,
    )?;

    let saves_dir = Path::new(&inst.saves_dir);
    let char_dir = inst.character_saves_dir.as_deref().map(Path::new);

    let restore_worlds = rec.backup_kind != "player";
    let restore_players = rec.backup_kind != "world";

    // Extract into a staging directory first so any extraction error leaves live saves untouched.
    std::fs::create_dir_all(backups_root)?;
    let staging = tempfile::Builder::new()
        .prefix("restore-stage-")
        .tempdir_in(backups_root)?;
    let stage_games = staging.path().join("SaveGames");
    let stage_chars = staging.path().join("SaveCharacters");
    if restore_worlds {
        std::fs::create_dir_all(&stage_games)?;
    }
    if restore_players && char_dir.is_some() {
        std::fs::create_dir_all(&stage_chars)?;
    }

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| AppError::Archive(e.to_string()))?;
        let name = entry.name().replace('\\', "/");
        let target = if let Some(rest) = name.strip_prefix("SaveGames/") {
            if rest.is_empty() {
                continue;
            }
            stage_games.join(rest)
        } else if let Some(rest) = name.strip_prefix("SaveCharacters/") {
            if rest.is_empty() || char_dir.is_none() {
                continue;
            }
            stage_chars.join(rest)
        } else {
            continue;
        };

        if entry.is_dir() {
            std::fs::create_dir_all(&target)?;
        } else {
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let size = entry.size();
            let mut out = File::create(&target)?;
            use std::io::Read;
            let copied = std::io::copy(&mut (&mut entry).take(size.saturating_add(1)), &mut out)?;
            if copied != size {
                return Err(AppError::Archive("Incorrect entry size while extracting save snapshot.".into()));
            }
            out.sync_all()?;
        }
    }

    // Stash current live saves into a rollback folder before replacing, then restore on failure.
    let rollback = tempfile::Builder::new()
        .prefix("restore-rollback-")
        .tempdir_in(backups_root)?;
    let rb_games = rollback.path().join("SaveGames");
    let rb_chars = rollback.path().join("SaveCharacters");
    let mut moved_games = false;
    let mut moved_chars = false;

    let apply_result: AppResult<()> = (|| {
        if restore_worlds {
            if saves_dir.exists() {
                copy_dir_recursive(saves_dir, &rb_games)?;
                moved_games = true;
                clear_dir_contents(saves_dir)?;
            } else {
                std::fs::create_dir_all(saves_dir)?;
            }
            copy_dir_recursive(&stage_games, saves_dir)?;
        }
        if restore_players {
            if let Some(cdir) = char_dir {
                if cdir.exists() {
                    copy_dir_recursive(cdir, &rb_chars)?;
                    moved_chars = true;
                    clear_dir_contents(cdir)?;
                } else {
                    std::fs::create_dir_all(cdir)?;
                }
                copy_dir_recursive(&stage_chars, cdir)?;
            }
        }
        Ok(())
    })();

    if let Err(err) = apply_result {
        if moved_games {
            let _ = clear_dir_contents(saves_dir);
            let _ = copy_dir_recursive(&rb_games, saves_dir);
        }
        if moved_chars {
            if let Some(cdir) = char_dir {
                let _ = clear_dir_contents(cdir);
                let _ = copy_dir_recursive(&rb_chars, cdir);
            }
        }
        return Err(err);
    }
    Ok(())
}

/// Swaps Steam world & character saves between isolated per-profile vaults.
/// For Game Pass (`wgs`), takes a snapshot without mutating `wgs` containers to keep Xbox Cloud Sync safe.
pub fn swap_profile_saves(
    db: &Database,
    inst: &GameInstallation,
    backups_root: &Path,
    from_profile_id: &str,
    to_profile: &ProfileRecord,
    auto_backup: bool,
) -> AppResult<String> {
    if auto_backup {
        create_save_backup(db, inst, backups_root, from_profile_id, "auto_pre_switch")?;
    }

    if inst.platform == GamePlatform::GamePass {
        return Ok("Game Pass saves backed up safely (wgs folder kept intact to prevent Xbox Cloud conflicts).".into());
    }

    if !to_profile.isolate_saves {
        return Ok("Profile save isolation disabled; keeping current live saves.".into());
    }

    let vault_root = backups_root.join("profile_saves");
    let from_vault = vault_root.join(from_profile_id);
    let to_vault = vault_root.join(&to_profile.id);
    std::fs::create_dir_all(&from_vault)?;

    let live_games = Path::new(&inst.saves_dir);
    let live_chars = inst.character_saves_dir.as_deref().map(Path::new);

    // 1. Stage current live saves into sibling directories inside `from_vault` before
    //    replacing the old vault snapshot so a mid-copy error never destroys the old vault.
    let mut staged_games_dir: Option<PathBuf> = None;
    let mut staged_chars_dir: Option<PathBuf> = None;
    let stage_tag = Uuid::new_v4().simple().to_string();

    let stage_result: AppResult<()> = (|| {
        if live_games.exists() {
            let stage = from_vault.join(format!("SaveGames.stage-{stage_tag}"));
            copy_dir_recursive(live_games, &stage)?;
            staged_games_dir = Some(stage);
        }
        if let Some(lc) = live_chars {
            if lc.exists() {
                let stage = from_vault.join(format!("SaveCharacters.stage-{stage_tag}"));
                copy_dir_recursive(lc, &stage)?;
                staged_chars_dir = Some(stage);
            }
        }
        Ok(())
    })();
    if let Err(err) = stage_result {
        if let Some(p) = staged_games_dir {
            let _ = std::fs::remove_dir_all(p);
        }
        if let Some(p) = staged_chars_dir {
            let _ = std::fs::remove_dir_all(p);
        }
        return Err(err);
    }

    let commit_vault_dir = |stage: PathBuf, dst: PathBuf| -> AppResult<()> {
        let old = dst.with_file_name(format!(
            "{}.old-{stage_tag}",
            dst.file_name().unwrap_or_default().to_string_lossy()
        ));
        let had_old = dst.exists();
        if had_old {
            std::fs::rename(&dst, &old)?;
        }
        if let Err(e) = std::fs::rename(&stage, &dst) {
            if had_old {
                let _ = std::fs::rename(&old, &dst);
            }
            let _ = std::fs::remove_dir_all(&stage);
            return Err(e.into());
        }
        if had_old {
            let _ = std::fs::remove_dir_all(&old);
        }
        Ok(())
    };

    if let Some(stage) = staged_games_dir {
        commit_vault_dir(stage, from_vault.join("SaveGames"))?;
    }
    if let Some(stage) = staged_chars_dir {
        commit_vault_dir(stage, from_vault.join("SaveCharacters"))?;
    }

    // 2. Replace live saves with `to_vault`, rolling back from `from_vault` if any step fails.
    let to_games = to_vault.join("SaveGames");
    let to_chars = to_vault.join("SaveCharacters");
    let from_games = from_vault.join("SaveGames");
    let from_chars = from_vault.join("SaveCharacters");

    let swap_result: AppResult<()> = (|| {
        if live_games.exists() {
            clear_dir_contents(live_games)?;
        } else {
            std::fs::create_dir_all(live_games)?;
        }
        if to_games.exists() {
            copy_dir_recursive(&to_games, live_games)?;
        }
        if let Some(lc) = live_chars {
            if lc.exists() {
                clear_dir_contents(lc)?;
            } else {
                std::fs::create_dir_all(lc)?;
            }
            if to_chars.exists() {
                copy_dir_recursive(&to_chars, lc)?;
            }
        }
        Ok(())
    })();

    if let Err(err) = swap_result {
        if from_games.exists() {
            let _ = clear_dir_contents(live_games);
            let _ = copy_dir_recursive(&from_games, live_games);
        }
        if let Some(lc) = live_chars {
            if from_chars.exists() {
                let _ = clear_dir_contents(lc);
                let _ = copy_dir_recursive(&from_chars, lc);
            }
        }
        return Err(err);
    }

    Ok(format!("Swapped isolated Steam saves to profile '{}'.", to_profile.name))
}

// ---- Vanilla Game Backups (Exe & Paks) ----

pub fn estimate_vanilla_backup(inst: &GameInstallation) -> AppResult<VanillaEstimate> {
    let exe_files = collect_vanilla_exe_files(inst);
    let exe_bytes = exe_files
        .iter()
        .filter_map(|p| std::fs::metadata(p).ok().map(|m| m.len()))
        .sum();

    let pak_files = collect_vanilla_pak_files(inst);
    let paks_bytes = pak_files
        .iter()
        .filter_map(|p| std::fs::metadata(p).ok().map(|m| m.len()))
        .sum();

    let steam_update_locked = is_steam_manifest_readonly(inst);

    Ok(VanillaEstimate {
        exe_bytes,
        exe_file_count: exe_files.len(),
        paks_bytes,
        paks_file_count: pak_files.len(),
        build_id: inst.build_id.clone(),
        steam_update_locked,
    })
}

pub fn create_vanilla_backup(
    db: &Database,
    inst: &GameInstallation,
    backups_root: &Path,
    label: &str,
    include_paks: bool,
) -> AppResult<VanillaBackupRecord> {
    let id = Uuid::new_v4().to_string();
    let backup_dir = backups_root.join("vanilla").join(&id);
    std::fs::create_dir_all(&backup_dir)?;

    let root = Path::new(&inst.root_path);
    let mut source_files = collect_vanilla_exe_files(inst);
    if include_paks {
        source_files.extend(collect_vanilla_pak_files(inst));
    }

    let mut manifest_files = Vec::new();
    let mut total_bytes = 0u64;

    for src in &source_files {
        let rel = src
            .strip_prefix(root)
            .map_err(|e| AppError::Other(e.to_string()))?;
        let dst = backup_dir.join("files").join(rel);
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::copy(src, &dst)?;
        let size = std::fs::metadata(&dst)?.len();
        total_bytes += size;
        let sha = quick_sha256(&dst).unwrap_or_default();
        manifest_files.push(VanillaSnapshotFile {
            relative_path: rel.to_string_lossy().to_string(),
            sha256: sha,
            size_bytes: size,
        });
    }

    let created_at = Utc::now().to_rfc3339();
    let manifest = VanillaSnapshotManifest {
        platform: inst.platform,
        build_id: inst.build_id.clone(),
        include_paks,
        created_at: created_at.clone(),
        files: manifest_files,
    };
    std::fs::write(
        backup_dir.join("vanilla_snapshot.json"),
        serde_json::to_string_pretty(&manifest)?,
    )?;

    let rec = VanillaBackupRecord {
        id,
        platform: inst.platform,
        label: label.trim().to_string(),
        build_id: inst.build_id.clone(),
        include_paks,
        backup_dir: backup_dir.to_string_lossy().to_string(),
        size_bytes: total_bytes,
        file_count: source_files.len(),
        created_at,
    };
    db.insert_vanilla_backup(&rec)?;
    Ok(rec)
}

pub fn restore_vanilla_backup(
    db: &Database,
    inst: &GameInstallation,
    backup_id: &str,
    skip_running_check: bool,
) -> AppResult<usize> {
    if !skip_running_check && game_detect::is_game_running() {
        return Err(AppError::GameRunning);
    }
    let rec = db
        .list_vanilla_backups()?
        .into_iter()
        .find(|b| b.id == backup_id)
        .ok_or_else(|| AppError::NotFound(format!("Vanilla backup {backup_id}")))?;

    let backup_dir = Path::new(&rec.backup_dir);
    let manifest_text = std::fs::read_to_string(backup_dir.join("vanilla_snapshot.json"))?;
    let manifest: VanillaSnapshotManifest = serde_json::from_str(&manifest_text)?;

    let root = Path::new(&inst.root_path);
    let files_root = backup_dir.join("files");
    let mut restored = 0usize;
    for entry in &manifest.files {
        let safe_rel = crate::fomod::sanitize_relative_path(&entry.relative_path)?;
        if safe_rel.as_os_str().is_empty() {
            continue;
        }
        let src = files_root.join(&safe_rel);
        let dst = root.join(&safe_rel);
        crate::server_install::guard(&files_root, &src)?;
        crate::server_install::guard(root, &dst)?;
        if src.is_file() {
            if let Some(parent) = dst.parent() {
                std::fs::create_dir_all(parent)?;
                let mut temp = tempfile::NamedTempFile::new_in(parent)?;
                std::io::copy(&mut File::open(&src)?, &mut temp)?;
                temp.as_file().sync_all()?;
                temp.persist(&dst).map_err(|e| AppError::Io(e.error))?;
            }
            restored += 1;
        }
    }
    Ok(restored)
}

pub fn set_steam_update_lock(inst: &GameInstallation, lock: bool) -> AppResult<bool> {
    if inst.platform != GamePlatform::Steam {
        return Err(AppError::Config(
            "Steam update lock is only available for Steam installations.".into(),
        ));
    }
    let manifest = steam_manifest_path(inst)
        .ok_or_else(|| AppError::NotFound("Steam appmanifest_1374490.acf not found".into()))?;
    let mut perms = std::fs::metadata(&manifest)?.permissions();
    perms.set_readonly(lock);
    std::fs::set_permissions(&manifest, perms)?;
    Ok(lock)
}

fn steam_manifest_path(inst: &GameInstallation) -> Option<PathBuf> {
    let steamapps = Path::new(&inst.root_path).parent()?.parent()?;
    let p = steamapps.join(format!("appmanifest_{STEAM_APP_ID}.acf"));
    p.exists().then_some(p)
}

fn is_steam_manifest_readonly(inst: &GameInstallation) -> bool {
    steam_manifest_path(inst)
        .and_then(|p| std::fs::metadata(p).ok())
        .map(|m| m.permissions().readonly())
        .unwrap_or(false)
}

// ---- Managed Engine.ini & Offline / Local Config ----

pub fn default_offline_engine_ini_block() -> &'static str {
    "[OnlineSubsystem]\r\nDefaultPlatformService=Null\r\n\r\n[/Script/Engine.GameEngine]\r\n+NetDriverDefinitions=(DefName=\"GameNetDriver\",DriverClassName=\"OnlineSubsystemUtils.IpNetDriver\",DriverClassNameFallback=\"OnlineSubsystemUtils.IpNetDriver\")"
}

pub fn apply_profile_engine_ini(inst: &GameInstallation, profile: &ProfileRecord) -> AppResult<PathBuf> {
    let config_dir = Path::new(&inst.config_dir);
    std::fs::create_dir_all(config_dir)?;
    let ini_path = config_dir.join("Engine.ini");

    // Preserve a one-time vanilla backup of Engine.ini
    let orig_backup = config_dir.join("Engine.ini.dragonwilds_vanilla.bak");
    if ini_path.exists() && !orig_backup.exists() {
        let _ = std::fs::copy(&ini_path, &orig_backup);
    }

    let existing = if ini_path.exists() {
        std::fs::read_to_string(&ini_path)?
    } else {
        String::new()
    };

    let stripped = strip_launcher_ini_block(&existing);

    let mut managed_sections = Vec::new();
    if profile.offline_mode {
        managed_sections.push(default_offline_engine_ini_block().to_string());
    }
    if !profile.custom_engine_ini.trim().is_empty() {
        managed_sections.push(profile.custom_engine_ini.trim().to_string());
    }

    let final_content = if managed_sections.is_empty() {
        stripped
    } else {
        let block = format!(
            "\r\n{INI_MARKER_START}\r\n{}\r\n{INI_MARKER_END}\r\n",
            managed_sections.join("\r\n\r\n")
        );
        format!("{}{}", stripped.trim_end(), block)
    };

    if final_content != existing {
        std::fs::write(&ini_path, final_content)?;
    }
    Ok(ini_path)
}

pub fn strip_launcher_ini_block(content: &str) -> String {
    if let (Some(start), Some(end)) = (content.find(INI_MARKER_START), content.find(INI_MARKER_END))
    {
        if end >= start {
            let after = end + INI_MARKER_END.len();
            let before_str = content[..start].trim_end();
            let after_str = content[after..].trim_start_matches(['\r', '\n']);
            if before_str.is_empty() {
                return after_str.to_string();
            }
            if after_str.is_empty() {
                return format!("{before_str}\r\n");
            }
            return format!("{before_str}\r\n{after_str}");
        }
    }
    content.to_string()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LaunchPlan {
    Uri {
        uri: String,
        label: String,
    },
    ShellApp {
        aumid: String,
        label: String,
    },
    DirectExe {
        exe_path: PathBuf,
        working_dir: PathBuf,
        args: Vec<String>,
        label: String,
    },
}

/// Resolves the cleanest, store-correct launch mechanism for Steam (Win64),
/// Epic Games (Win64), and PC Game Pass / Xbox App (WinGDK).
pub fn resolve_launch_plan(
    inst: &GameInstallation,
    profile: &ProfileRecord,
) -> AppResult<LaunchPlan> {
    store_plan(inst,profile.offline_mode,&profile.launch_args)
}

fn request_game_log(inst:&GameInstallation,args:&mut Vec<String>) {
    if inst.platform!=GamePlatform::GamePass || inst.logs_dir.is_empty() {return}
    #[cfg(windows)]
    if !crate::captures::session::GAME_PASS_LOG.load(std::sync::atomic::Ordering::SeqCst){return}
    let has = |key:&str|args.iter().any(|a|a.split('=').next().is_some_and(|k|k.eq_ignore_ascii_case(key)));
    if has("-nolog") || has("-abslog") || args.iter().any(|a|a.to_ascii_lowercase().starts_with("-log=")) {return}
    if !has("-log"){args.push("-log".into())}
    // Command::arg passes the path (including any spaces) as one argument.
    args.push(format!("-abslog={}",Path::new(&inst.logs_dir).join("RSDragonwilds.log").display()));
}

/// As-installed launches never read an active profile, including its arguments.
pub fn store_plan(inst:&GameInstallation,offline:bool,args:&str)->AppResult<LaunchPlan>{
    let root = Path::new(&inst.root_path);
    let extra_args: Vec<String> = args
        .split_whitespace()
        .map(str::to_string)
        .collect();

    match inst.platform {
        GamePlatform::Steam => {
            if !offline {
                let uri = if extra_args.is_empty() {
                    format!("steam://rungameid/{STEAM_APP_ID}")
                } else {
                    let joined = extra_args.join(" ");
                    let encoded = url::form_urlencoded::byte_serialize(joined.as_bytes())
                        .collect::<String>()
                        .replace('+', "%20");
                    format!("steam://run/{STEAM_APP_ID}//{encoded}")
                };
                return Ok(LaunchPlan::Uri {
                    uri,
                    label: "Steam (App 1374490)".into(),
                });
            }

            // Offline / local direct launch: prefer Win64 Shipping exe, fall back to root RSDragonwilds.exe
            let candidates = [
                PathBuf::from(&inst.binaries_dir).join("RSDragonwilds-Win64-Shipping.exe"),
                PathBuf::from(&inst.exe_path),
                root.join("RSDragonwilds.exe"),
            ];
            let exe = candidates
                .into_iter()
                .find(|p| p.is_file())
                .ok_or_else(|| {
                    AppError::NotFound(format!(
                        "Steam executable not found in {}",
                        inst.root_path
                    ))
                })?;
            let working_dir = exe.parent().unwrap_or(root).to_path_buf();
            Ok(LaunchPlan::DirectExe {
                exe_path: exe,
                working_dir,
                args: extra_args,
                label: "Steam Win64 Shipping (Offline)".into(),
            })
        }

        GamePlatform::Epic => {
            if !offline && extra_args.is_empty() {
                if let Some(uri) = game_detect::find_epic_launch_uri(root) {
                    return Ok(LaunchPlan::Uri {
                        uri,
                        label: "Epic Games Launcher".into(),
                    });
                }
            }

            let candidates = [
                PathBuf::from(&inst.binaries_dir).join("RSDragonwilds-Win64-Shipping.exe"),
                PathBuf::from(&inst.exe_path),
                root.join("RSDragonwilds.exe"),
            ];
            let exe = candidates
                .into_iter()
                .find(|p| p.is_file())
                .ok_or_else(|| {
                    AppError::NotFound(format!(
                        "Epic Games executable not found in {}",
                        inst.root_path
                    ))
                })?;
            let working_dir = exe.parent().unwrap_or(root).to_path_buf();
            Ok(LaunchPlan::DirectExe {
                exe_path: exe,
                working_dir,
                args: extra_args,
                label: if offline {
                    "Epic Win64 Shipping (Offline)".into()
                } else {
                    "Epic Win64 Direct".into()
                },
            })
        }

        GamePlatform::GamePass => {
            // 1. Official Xbox GDK bootstrapper (`Content\gamelaunchhelper.exe`) — initializes
            //    Gaming Services + Xbox Live + WinGDK UE4SS cleanly!
            let mut extra_args=extra_args;
            request_game_log(inst,&mut extra_args);
            if let Some(helper) = game_detect::find_gamepass_launch_helper(root) {
                let working_dir = helper.parent().unwrap_or(root).to_path_buf();
                return Ok(LaunchPlan::DirectExe {
                    exe_path: helper,
                    working_dir,
                    args: extra_args,
                    label: "Game Pass (gamelaunchhelper.exe)".into(),
                });
            }

            // 2. Windows AppX Shell activation via `MicrosoftGame.config` AUMID
            let has_ms_config = root.join("Content").join("MicrosoftGame.config").is_file()
                || root.join("MicrosoftGame.config").is_file();
            if has_ms_config {
                let aumid = game_detect::read_gamepass_aumid(root);
                return Ok(LaunchPlan::ShellApp {
                    aumid,
                    label: if extra_args.is_empty(){"Game Pass (Xbox App)".into()}else{"Xbox App (shortcut arguments unavailable)".into()},
                });
            }

            // 3. Fallback: Content\RSDragonwilds.exe or WinGDK Shipping binary
            let candidates = [
                root.join("Content").join("RSDragonwilds.exe"),
                PathBuf::from(&inst.binaries_dir).join("RSDragonwilds-WinGDK-Shipping.exe"),
                PathBuf::from(&inst.exe_path),
            ];
            let exe = candidates
                .into_iter()
                .find(|p| p.is_file())
                .ok_or_else(|| {
                    AppError::NotFound(format!(
                        "Game Pass executable not found in {}",
                        inst.root_path
                    ))
                })?;
            let working_dir = exe.parent().unwrap_or(root).to_path_buf();
            Ok(LaunchPlan::DirectExe {
                exe_path: exe,
                working_dir,
                args: extra_args,
                label: "Game Pass (WinGDK)".into(),
            })
        }
    }
}

pub fn launch_game(plan: LaunchPlan, offline: bool) -> AppResult<String> {
    match plan {
        LaunchPlan::Uri { uri, label } => {
            if !(uri.starts_with("steam://") || uri.starts_with("com.epicgames.launcher://"))
                || uri.chars().any(|c| c.is_control() || matches!(c, '"' | '&' | '|' | '^' | '<' | '>' | ';'))
            {
                return Err(AppError::Config("Refused unsafe game launch URI.".into()));
            }
            #[cfg(windows)]
            {
                // Avoid `cmd /C start` shell interpretation; explorer.exe opens URI handlers directly.
                std::process::Command::new("explorer.exe").arg(&uri).spawn()?;
            }
            #[cfg(target_os = "linux")]
            {
                std::process::Command::new("xdg-open").arg(&uri).spawn()?;
            }
            #[cfg(target_os = "macos")]
            {
                std::process::Command::new("open").arg(&uri).spawn()?;
            }
            Ok(format!("Launched RuneScape: Dragonwilds via {label}."))
        }
        LaunchPlan::ShellApp { aumid, label } => {
            #[cfg(windows)]
            {
                std::process::Command::new("explorer.exe")
                    .arg(format!("shell:AppsFolder\\{aumid}"))
                    .spawn()?;
                Ok(format!("Launched RuneScape: Dragonwilds via {label}."))
            }
            #[cfg(not(windows))]
            {
                let _ = (aumid, label);
                Err(AppError::Config(
                    "Xbox / PC Game Pass AppX launch is only supported on Windows.".into(),
                ))
            }
        }
        LaunchPlan::DirectExe {
            exe_path,
            working_dir,
            args,
            label,
        } => {
            let mut cmd = std::process::Command::new(&exe_path);
            cmd.current_dir(&working_dir);
            for arg in &args {
                cmd.arg(arg);
            }
            cmd.spawn()?;

            Ok(format!(
                "Launched {} via {label}{}.",
                exe_path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "RSDragonwilds".into()),
                if offline {
                    " with Offline/Local Engine.ini preset"
                } else {
                    ""
                }
            ))
        }
    }
}

fn collect_vanilla_exe_files(inst: &GameInstallation) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let root = Path::new(&inst.root_path);
    let launcher_exe = root.join("RSDragonwilds.exe");
    if launcher_exe.is_file() {
        files.push(launcher_exe);
    }
    let shipping = Path::new(&inst.exe_path);
    if shipping.is_file() && !files.contains(&shipping.to_path_buf()) {
        files.push(shipping.to_path_buf());
    }
    files
}

fn collect_vanilla_pak_files(inst: &GameInstallation) -> Vec<PathBuf> {
    let paks_dir = Path::new(&inst.paks_dir);
    if !paks_dir.exists() {
        return Vec::new();
    }
    let mut files = Vec::new();
    if let Ok(entries) = std::fs::read_dir(paks_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                let ext = p
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_lowercase();
                if matches!(ext.as_str(), "pak" | "utoc" | "ucas" | "sig") {
                    files.push(p);
                }
            }
        }
    }
    files
}

fn zip_dir_into(
    zw: &mut zip::ZipWriter<File>,
    dir: &Path,
    prefix: &str,
    opts: zip::write::SimpleFileOptions,
) -> AppResult<usize> {
    let mut count = 0usize;
    for entry in WalkDir::new(dir) {
        let entry = entry.map_err(|e| AppError::Archive(e.to_string()))?;
        if entry.file_type().is_symlink() {
            return Err(AppError::Config("A linked file prevents a complete save backup.".into()));
        }
        if entry.file_type().is_file() {
            let rel = entry
                .path()
                .strip_prefix(dir)
                .map_err(|e| AppError::Other(e.to_string()))?;
            let zip_name = format!(
                "{}/{}",
                prefix,
                rel.to_string_lossy().replace('\\', "/")
            );
            zw.start_file(zip_name, opts)
                .map_err(|e| AppError::Archive(e.to_string()))?;
            let mut src = File::open(entry.path())?;
            std::io::copy(&mut src, zw)?;
            count += 1;
        }
    }
    Ok(count)
}

fn clear_dir_contents(dir: &Path) -> AppResult<()> {
    if !dir.exists() {
        return Ok(());
    }
    let dir_meta = std::fs::symlink_metadata(dir)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if dir_meta.file_attributes() & 0x400 != 0 {
            return Err(AppError::Config("Refusing to clear a linked save directory.".into()));
        }
    }
    if dir_meta.is_symlink() {
        return Err(AppError::Config("Refusing to clear a linked save directory.".into()));
    }
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let p = entry.path();
        let meta = std::fs::symlink_metadata(&p)?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(AppError::Config("Refusing to delete a linked entry in saves.".into()));
            }
        }
        if meta.is_symlink() {
            return Err(AppError::Config("Refusing to delete a linked entry in saves.".into()));
        }
        if meta.is_dir() {
            std::fs::remove_dir_all(p)?;
        } else {
            std::fs::remove_file(p)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game_detect::build_installation;
    use tempfile::tempdir;

    #[test]
    fn manages_engine_ini_markers_idempotently() {
        let tmp = tempdir().unwrap();
        let mut inst = build_installation(GamePlatform::Steam, tmp.path());
        inst.config_dir = tmp.path().join("Config").to_string_lossy().to_string();
        std::fs::create_dir_all(&inst.config_dir).unwrap();
        let ini_path = Path::new(&inst.config_dir).join("Engine.ini");
        std::fs::write(&ini_path, "[Core.System]\r\nPaths=../../../Engine/Content\r\n").unwrap();

        let mut profile = ProfileRecord {
            id: "p1".into(),
            name: "Offline".into(),
            description: String::new(),
            is_active: true,
            exclude_masters: false,
            offline_mode: true,
            isolate_saves: true,
            launch_args: String::new(),
            custom_engine_ini: "[SystemSettings]\nr.Fog=0".into(),
            store_platform: GamePlatform::Steam,
            target_stores: vec![GamePlatform::Steam],
            is_server_profile: false,
            server_world_id: None,
            sync_endpoint: None,
            sync_revision: None,
            last_synced_at: None,
            created_at: String::new(),
            updated_at: String::new(),
        };

        apply_profile_engine_ini(&inst, &profile).unwrap();
        let text = std::fs::read_to_string(&ini_path).unwrap();
        assert!(text.contains("[Core.System]"));
        assert!(text.contains("DefaultPlatformService=Null"));
        assert!(text.contains("r.Fog=0"));

        // Turning offline + custom off strips cleanly back to original user content
        profile.offline_mode = false;
        profile.custom_engine_ini.clear();
        apply_profile_engine_ini(&inst, &profile).unwrap();
        let cleaned = std::fs::read_to_string(&ini_path).unwrap();
        assert!(cleaned.contains("[Core.System]"));
        assert!(!cleaned.contains("DefaultPlatformService=Null"));
        assert!(!cleaned.contains("r.Fog=0"));
    }

    #[test]
    fn creates_and_restores_save_backup_and_isolates_profiles() {
        let tmp = tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let profiles = db.list_profiles().unwrap();
        let p1 = &profiles[0];
        let p2 = &profiles[1];

        let mut inst = build_installation(GamePlatform::Steam, tmp.path());
        let saves = tmp.path().join("LiveSaves");
        let chars = tmp.path().join("LiveChars");
        std::fs::create_dir_all(&saves).unwrap();
        std::fs::create_dir_all(&chars).unwrap();
        std::fs::write(saves.join("WorldA.sav"), b"WORLD_A").unwrap();
        std::fs::write(chars.join("HeroA.sav"), b"HERO_A").unwrap();
        inst.saves_dir = saves.to_string_lossy().to_string();
        inst.character_saves_dir = Some(chars.to_string_lossy().to_string());

        let backups_root = tmp.path().join("backups");
        let snap = create_save_backup(&db, &inst, &backups_root, &p1.id, "before_mod").unwrap();
        assert!(Path::new(&snap.archive_path).exists());

        // Swap to profile 2 -> live saves should now be clean/empty
        swap_profile_saves(&db, &inst, &backups_root, &p1.id, p2, false).unwrap();
        assert!(!saves.join("WorldA.sav").exists());

        // Swap back to profile 1 -> WorldA & HeroA return
        swap_profile_saves(&db, &inst, &backups_root, &p2.id, p1, false).unwrap();
        assert_eq!(std::fs::read(saves.join("WorldA.sav")).unwrap(), b"WORLD_A");
        assert_eq!(std::fs::read(chars.join("HeroA.sav")).unwrap(), b"HERO_A");
    }

    #[test]
    fn folder_restore_requires_valid_zip_and_safety_backup() {
        let tmp = tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let pid = db.get_active_profile().unwrap().id;
        let mut inst = build_installation(GamePlatform::Steam, tmp.path());
        let saves = tmp.path().join("SaveGames");
        let root = tmp.path().join("snapshots");
        std::fs::create_dir_all(&saves).unwrap();
        inst.saves_dir = saves.display().to_string();
        let live = saves.join("Fixture.sav");
        std::fs::write(&live, b"old").unwrap();
        let record = create_typed_save_backup(&db, &inst, &root, &pid, "Test", "world").unwrap();
        std::fs::write(&live, b"current").unwrap();
        assert!(restore_save_backup(&db, &inst, &live, &record.id, true).is_err());
        assert_eq!(std::fs::read(&live).unwrap(), b"current");
        restore_save_backup(&db, &inst, &root, &record.id, true).unwrap();
        assert_eq!(std::fs::read(&live).unwrap(), b"old");
        assert_eq!(db.list_save_backups(Some(&pid)).unwrap().len(), 2);
        std::fs::write(record.archive_path, b"corrupt").unwrap();
        assert!(restore_save_backup(&db, &inst, &root, &record.id, true).is_err());
        assert_eq!(std::fs::read(&live).unwrap(), b"old");
    }

    #[test]
    fn resolves_launch_plans_for_steam_epic_and_gamepass() {
        let tmp = tempdir().unwrap();

        let make_profile = |offline: bool, args: &str| ProfileRecord {
            id: "p1".into(),
            name: "Test".into(),
            description: String::new(),
            is_active: true,
            exclude_masters: false,
            offline_mode: offline,
            isolate_saves: false,
            launch_args: args.into(),
            custom_engine_ini: String::new(),
            store_platform: GamePlatform::Steam,
            target_stores: vec![GamePlatform::Steam, GamePlatform::Epic, GamePlatform::GamePass],
            is_server_profile: false,
            server_world_id: None,
            sync_endpoint: None,
            sync_revision: None,
            last_synced_at: None,
            created_at: String::new(),
            updated_at: String::new(),
        };

        // 1. Steam online -> steam://rungameid/1374490, offline -> RSDragonwilds-Win64-Shipping.exe
        let steam_root = tmp.path().join("SteamDW");
        let steam_bin = steam_root.join("RSDragonwilds/Binaries/Win64");
        std::fs::create_dir_all(&steam_bin).unwrap();
        let steam_exe = steam_bin.join("RSDragonwilds-Win64-Shipping.exe");
        std::fs::write(&steam_exe, b"MZ").unwrap();
        let steam_inst = build_installation(GamePlatform::Steam, &steam_root);

        match resolve_launch_plan(&steam_inst, &make_profile(false, "")).unwrap() {
            LaunchPlan::Uri { uri, .. } => assert_eq!(uri, "steam://rungameid/1374490"),
            other => panic!("Expected Steam URI, got {other:?}"),
        }
        match resolve_launch_plan(&steam_inst, &make_profile(true, "-dx12")).unwrap() {
            LaunchPlan::DirectExe { exe_path, args, .. } => {
                assert_eq!(exe_path, steam_exe);
                assert_eq!(args, vec!["-dx12"]);
            }
            other => panic!("Expected Steam DirectExe offline, got {other:?}"),
        }

        // 2. Epic direct fallback -> RSDragonwilds-Win64-Shipping.exe
        let epic_root = tmp.path().join("EpicDW");
        let epic_bin = epic_root.join("RSDragonwilds/Binaries/Win64");
        std::fs::create_dir_all(&epic_bin).unwrap();
        let epic_exe = epic_bin.join("RSDragonwilds-Win64-Shipping.exe");
        std::fs::write(&epic_exe, b"MZ").unwrap();
        let epic_inst = build_installation(GamePlatform::Epic, &epic_root);
        match resolve_launch_plan(&epic_inst, &make_profile(true, "")).unwrap() {
            LaunchPlan::DirectExe { exe_path, .. } => assert_eq!(exe_path, epic_exe),
            other => panic!("Expected Epic DirectExe, got {other:?}"),
        }

        // 3. Game Pass -> prefers Content\gamelaunchhelper.exe, falls back to MicrosoftGame.config AUMID
        let gp_root = tmp.path().join("XboxGames/RuneScape- Dragonwilds");
        let gp_content = gp_root.join("Content");
        std::fs::create_dir_all(gp_content.join("RSDragonwilds/Binaries/WinGDK")).unwrap();
        std::fs::write(
            gp_content.join("MicrosoftGame.config"),
            r#"<Game><ExecutableList><Executable Name="RSDragonwilds.exe" Id="AppRSDragonwildsShipping" /></ExecutableList></Game>"#,
        )
        .unwrap();
        let gp_inst = build_installation(GamePlatform::GamePass, &gp_root);

        // Without gamelaunchhelper.exe -> ShellApp AUMID
        match resolve_launch_plan(&gp_inst, &make_profile(false, "")).unwrap() {
            LaunchPlan::ShellApp { aumid, .. } => {
                assert_eq!(aumid, "JagexLimited.Dominion_srxstwq7wczqa!AppRSDragonwildsShipping");
            }
            other => panic!("Expected Game Pass ShellApp AUMID, got {other:?}"),
        }

        // With Content\gamelaunchhelper.exe -> DirectExe gamelaunchhelper.exe
        let helper = gp_content.join("gamelaunchhelper.exe");
        std::fs::write(&helper, b"MZ").unwrap();
        match resolve_launch_plan(&gp_inst, &make_profile(false, "")).unwrap() {
            LaunchPlan::DirectExe { exe_path, working_dir, args, .. } => {
                assert!(args.contains(&"-log".into()));
                assert!(args.iter().any(|a|a.starts_with("-abslog=")&&a.ends_with("RSDragonwilds.log")));
                let mut custom=vec!["-ABSLOG=custom.log".into()];
                request_game_log(&gp_inst,&mut custom);
                assert_eq!(custom,["-ABSLOG=custom.log"]);
                let mut off=vec!["-NoLog".into()];
                request_game_log(&gp_inst,&mut off);
                assert_eq!(off,["-NoLog"]);
                assert_eq!(exe_path, helper);
                assert_eq!(working_dir, gp_content);
            }
            other => panic!("Expected Game Pass gamelaunchhelper.exe, got {other:?}"),
        }
    }
}
