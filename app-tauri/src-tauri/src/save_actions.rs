//! Item actions never run the directory-level rollback code. Restore destinations
//! come from local discovery and are stored separately from the portable ZIP.
use crate::{
    db::Database,
    deployer::quick_sha256,
    error::{AppError, AppResult},
    game_detect,
    models::{GamePlatform, SaveBackupRecord},
    server_host::ServerManager,
    server_install::guard,
    world_manager::{self, DiscoveredSaveFile},
    AppState,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
struct Target {
    save: DiscoveredSaveFile,
    sha256: String,
}

fn invalid(msg: &str) -> AppError {
    AppError::Config(msg.into())
}

fn check_destination(
    db: &Database,
    servers: &ServerManager,
    save: &DiscoveredSaveFile,
) -> AppResult<()> {
    let sp_root = dirs::data_local_dir().map(|d| d.join("RSDragonwilds/Saved"));
    check_destination_in(db, servers, save, sp_root.as_deref())
}

fn is_save_actively_running(save: &DiscoveredSaveFile) -> bool {
    let running = game_detect::running_game_info();
    if !running.any_running() {
        return false;
    }
    let mtime_secs = fs::metadata(&save.path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs());

    if save.format == "wgs" || save.scope == "gamepass" {
        let Some(started) = running.wingdk_started else {
            // Game Pass isn't running (only Steam/Epic is), so WGS saves aren't in use.
            return false;
        };
        // Protect the active Current WGS slot or any WGS slot written during this session.
        let is_current_slot = save.source_label.to_ascii_lowercase().contains("current");
        let written_in_session = mtime_secs.is_some_and(|t| t + 2 >= started);
        return is_current_slot || written_in_session;
    }

    if save.scope == "singleplayer" {
        let Some(started) = running.win64_started else {
            // Steam/Epic isn't running (only Game Pass WinGDK is), so local JSON/SAV saves aren't in use!
            return false;
        };
        // Protect only saves modified by the active running session (or exclusively locked).
        let written_in_session = mtime_secs.is_some_and(|t| t + 2 >= started);
        let locked = fs::OpenOptions::new().write(true).open(&save.path).is_err();
        return written_in_session || locked;
    }

    false
}

fn check_destination_in(
    db: &Database,
    servers: &ServerManager,
    save: &DiscoveredSaveFile,
    singleplayer_root: Option<&Path>,
) -> AppResult<()> {
    let path = Path::new(&save.path);
    let dir = match (
        save.scope.as_str(),
        save.save_type.as_str(),
        &save.server_world_id,
    ) {
        ("server", "world", Some(id)) => {
            let world = db.get_server_world(id)?;
            servers.require_stopped(&world)?;
            world_manager::server_saves_dir(Path::new(&world.install_dir))
        }
        ("singleplayer", "player" | "world", None) => {
            if is_save_actively_running(save) {
                return Err(invalid(
                    "This save is currently in use by the running game session. Switch saves or close the game first.",
                ));
            }
            singleplayer_root
                .ok_or_else(|| invalid("Local game folder unavailable."))?
                .join(if save.save_type == "player" {
                    "SaveCharacters"
                } else {
                    "SaveGames"
                })
        }
        _ => return Err(invalid("Manage Xbox cloud saves in the game.")),
    };
    if !dir.is_absolute()
        || !path.starts_with(&dir)
        || path.strip_prefix(&dir).unwrap().components().count() > 2
        || !matches!(
            path.extension()
                .and_then(|e| e.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase()
                .as_str(),
            "sav" | "json"
        )
    {
        return Err(invalid(
            "This save no longer belongs to its original folder.",
        ));
    }
    guard(path.ancestors().last().unwrap(), path)?;
    Ok(())
}

fn check_fresh(save: &DiscoveredSaveFile) -> AppResult<()> {
    let m = fs::symlink_metadata(&save.path)?;
    let when: chrono::DateTime<Utc> = m.modified()?.into();
    if !m.is_file() || m.len() != save.size_bytes || when.to_rfc3339() != save.modified_at {
        return Err(invalid(
            "This save has changed. Rescan and select it again.",
        ));
    }
    Ok(())
}

// Read to EOF (including ZIP CRC), bound the extracted size, then check against
// the source fingerprint. Never use archive member names as destination paths.
fn unpack(file: File, target: &Target, mut out: impl Write) -> AppResult<()> {
    let mut zip = zip::ZipArchive::new(file).map_err(|e| AppError::Archive(e.to_string()))?;
    if zip.len() != 1 {
        return Err(invalid("Expected a single save in this backup."));
    }
    let mut entry = zip
        .by_index(0)
        .map_err(|e| AppError::Archive(e.to_string()))?;
    if entry.size() != target.save.size_bytes {
        return Err(invalid("Unexpected backup size."));
    }
    let mut hash = Sha256::new();
    let mut remaining = target.save.size_bytes;
    let mut buffer = [0u8; 65536];
    loop {
        let n = entry.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        remaining = remaining
            .checked_sub(n as u64)
            .ok_or_else(|| invalid("Backup exceeds the expected size."))?;
        hash.update(&buffer[..n]);
        out.write_all(&buffer[..n])?;
    }
    if remaining != 0 || hex::encode(hash.finalize()) != target.sha256 {
        return Err(invalid(
            "Backup verification failed. No saves were replaced.",
        ));
    }
    Ok(())
}

enum Snapshot {
    Manual,
    Delete,
    RemoveWgs,
    Restore,
}

fn snapshot(
    db: &Database,
    root: &Path,
    profile_id: &str,
    platform: GamePlatform,
    save: &DiscoveredSaveFile,
    reason: Snapshot,
) -> AppResult<SaveBackupRecord> {
    let prefix = match reason {
        Snapshot::Manual => "",
        Snapshot::Delete => "Before deletion · ",
        Snapshot::RemoveWgs => "Before local removal · ",
        Snapshot::Restore => "Before restore · ",
    };
    let source = Path::new(&save.path);
    check_fresh(save)?;
    let sha256 = quick_sha256(source)?;
    let target = Target {
        save: save.clone(),
        sha256,
    };
    let folder = root.join("saves").join("individual");
    fs::create_dir_all(&folder)?;
    let id = Uuid::new_v4().to_string();
    let archive = folder.join(format!("{id}.zip"));
    let mut temp = NamedTempFile::new_in(&folder)?;
    let mut zip = zip::ZipWriter::new(temp.as_file_mut());
    let filename = source
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| invalid("Invalid save name."))?;
    zip.start_file(
        filename,
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored),
    )
    .map_err(|e| AppError::Archive(e.to_string()))?;
    io::copy(&mut File::open(source)?, &mut zip)?;
    zip.finish()
        .map_err(|e| AppError::Archive(e.to_string()))?
        .sync_all()?;
    unpack(temp.reopen()?, &target, io::sink())?;
    check_fresh(save)?;
    let wgs = save.format == "wgs";
    let rec = SaveBackupRecord {
        id,
        profile_id: profile_id.into(),
        platform: if wgs {
            GamePlatform::GamePass
        } else {
            platform
        },
        label: format!("{prefix}{} · {}", save.name, save.source_label),
        backup_kind: format!(
            "{}_{}",
            if matches!(reason, Snapshot::RemoveWgs) {
                "wgs_removed"
            } else if wgs {
                "wgs"
            } else {
                "file"
            },
            save.save_type
        ),
        world_count: usize::from(save.save_type == "world"),
        player_count: usize::from(save.save_type == "player"),
        archive_path: archive.to_string_lossy().into_owned(),
        size_bytes: temp.as_file().metadata()?.len(),
        created_at: Utc::now().to_rfc3339(),
    };
    temp.persist_noclobber(&archive).map_err(|e| e.error)?;
    db.insert_single_save(&rec, &serde_json::to_string(&target)?)?;
    Ok(rec)
}

fn unchanged(db: &Database, rec: &SaveBackupRecord) -> AppResult<()> {
    let target: Target = serde_json::from_str(&db.save_file_target(&rec.id)?)?;
    check_fresh(&target.save)?;
    if quick_sha256(Path::new(&target.save.path))? != target.sha256 {
        return Err(invalid(
            "The save changed during backup. Rescan before trying again.",
        ));
    }
    Ok(())
}

fn backup(
    db: &Database,
    servers: &ServerManager,
    root: &Path,
    profile_id: &str,
    save: &DiscoveredSaveFile,
    delete: bool,
) -> AppResult<SaveBackupRecord> {
    // The profile selected in the launcher may differ from the last deployed profile.
    let profile = db.get_profile(profile_id)?;
    let _operation = if delete && save.scope == "server" {
        Some(servers.exclusive()?)
    } else {
        None
    };
    if delete {
        check_destination(db, servers, save)?;
    }
    let rec = snapshot(
        db,
        root,
        profile_id,
        profile.store_platform,
        save,
        if delete {
            Snapshot::Delete
        } else {
            Snapshot::Manual
        },
    )?;
    if delete {
        check_destination(db, servers, save)?;
        unchanged(db, &rec)?;
        fs::remove_file(&save.path)?;
    }
    Ok(rec)
}

fn local_wgs_root_for(save: Option<&DiscoveredSaveFile>) -> AppResult<std::path::PathBuf> {
    if let Some(s) = save {
        if is_save_actively_running(s) {
            return Err(invalid(
                "This Xbox save is currently active in the running Game Pass session. Switch saves or close Dragonwilds first.",
            ));
        }
    } else if game_detect::running_game_info().wingdk_started.is_some() {
        return Err(AppError::GameRunning);
    }
    Ok(dirs::data_local_dir()
        .ok_or_else(|| invalid("Local save directory unavailable."))?
        .join("Packages")
        .join(game_detect::XBOX_PACKAGE_FAMILY)
        .join("SystemAppData/wgs"))
}

// Data files are separate from the account index and container descriptors.
// Never remove a directory, a descriptor or anything outside this game's WGS.
fn check_wgs(root: &Path, save: &DiscoveredSaveFile) -> AppResult<()> {
    let path = Path::new(&save.path);
    let invalid_slot =
        || invalid("This local Xbox save is no longer in its original slot. Rescan your saves.");
    let relative = path.strip_prefix(root).map_err(|_| invalid_slot())?;
    let names: Vec<_> = relative.iter().collect();
    if save.format != "wgs"
        || save.scope != "gamepass"
        || save.server_world_id.is_some()
        || !matches!(save.save_type.as_str(), "player" | "world")
        || names.len() != 3
        || !root.is_absolute()
        || !path.parent().is_some_and(Path::is_dir)
        || names[1..].iter().any(|name| {
            !name
                .to_str()
                .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        })
    {
        return Err(invalid_slot());
    }
    guard(root.ancestors().last().unwrap(), path)
}

// A store conversion may replace only the exact current slot the player reviewed.
pub(crate) fn validate_conversion(
    db: &Database,
    servers: &ServerManager,
    selected: &DiscoveredSaveFile,
) -> AppResult<()> {
    let save = world_manager::discover_worlds_and_saves(None, db)
        .into_iter()
        .find(|s| {
            s.path == selected.path
                && s.server_world_id == selected.server_world_id
                && s.scope == selected.scope
                && s.save_type == selected.save_type
                && s.format == selected.format
                && s.modified_at == selected.modified_at
                && s.size_bytes == selected.size_bytes
        })
        .ok_or_else(|| invalid("The selected save changed. Rescan and select it again."))?;
    if save.format == "wgs" {
        check_wgs(&local_wgs_root_for(Some(&save))?, &save)?;
        if !world_manager::current_slot(Path::new(&save.path)) {
            return Err(invalid(
                "Choose a current Game Pass slot. Export backup or unlisted saves first.",
            ));
        }
    } else {
        check_destination(db, servers, &save)?;
    }
    check_fresh(&save)
}

fn remove_local_wgs(
    db: &Database,
    root: &Path,
    profile: &str,
    save: &DiscoveredSaveFile,
    wgs: &Path,
) -> AppResult<SaveBackupRecord> {
    check_wgs(wgs, save)?;
    db.get_profile(profile)?;
    let record = snapshot(
        db,
        root,
        profile,
        GamePlatform::GamePass,
        save,
        Snapshot::RemoveWgs,
    )?;
    unchanged(db, &record)?;
    check_wgs(wgs, save)?;
    fs::remove_file(&save.path)?;
    Ok(record)
}

fn restore_local_wgs(rec: &SaveBackupRecord, target: &Target, wgs: &Path) -> AppResult<()> {
    check_wgs(wgs, &target.save)?;
    let path = Path::new(&target.save.path);
    let slot = path.parent().unwrap();
    let occupied = || -> AppResult<bool> {
        for item in fs::read_dir(slot)? {
            let entry = item?;
            let name = entry.file_name();
            if !name.to_string_lossy().starts_with("container.") {
                return Ok(true);
            }
        }
        Ok(false)
    };
    if occupied()? {
        return Err(invalid(
            "This Xbox slot already contains data. No files were replaced.",
        ));
    }
    let mut temp = NamedTempFile::new_in(slot)?;
    unpack(File::open(&rec.archive_path)?, target, &mut temp)?;
    temp.as_file().sync_all()?;
    check_wgs(wgs, &target.save)?;
    temp.persist_noclobber(path)
        .map_err(|e| AppError::Io(e.error))?;
    Ok(())
}

// Opt-in only. Never fall back to deleting if making a verified backup failed.
// Supports local and dedicated-server world & character files (non-WGS cloud slots).
fn delete_without_backup(
    db: &Database,
    servers: &ServerManager,
    profile_id: &str,
    save: &DiscoveredSaveFile,
) -> AppResult<()> {
    let sp_root = dirs::data_local_dir().map(|d| d.join("RSDragonwilds/Saved"));
    delete_without_backup_in(db, servers, profile_id, save, sp_root.as_deref())
}

fn delete_without_backup_in(
    db: &Database,
    servers: &ServerManager,
    profile_id: &str,
    save: &DiscoveredSaveFile,
    singleplayer_root: Option<&Path>,
) -> AppResult<()> {
    if !matches!(save.save_type.as_str(), "world" | "player") || save.format == "wgs" {
        return Err(invalid(
            "Only local and dedicated server worlds or characters can be deleted without a backup.",
        ));
    }
    db.get_profile(profile_id)?;
    let _operation = if save.scope == "server" {
        Some(servers.exclusive()?)
    } else {
        None
    };
    check_destination_in(db, servers, save, singleplayer_root)?;
    check_fresh(save)?;
    fs::remove_file(&save.path)?;
    Ok(())
}

#[tauri::command]
pub async fn backup_save_file(
    state: tauri::State<'_, AppState>,
    save: DiscoveredSaveFile,
    profile_id: String,
    delete: bool,
    without_backup: Option<bool>,
    remove_local: Option<bool>,
) -> AppResult<Option<SaveBackupRecord>> {
    let skip = without_backup.unwrap_or(false);
    if skip && !delete {
        return Err(invalid("Choose a save operation."));
    }
    let root = state.get_settings()?.backups_dir;
    let db = state.db.clone();
    let inst = state.active_installation().ok();
    let servers = state.servers.clone();
    let deployment = state.deployment.clone();
    tokio::task::spawn_blocking(move || {
        let _lock = deployment
            .try_lock()
            .map_err(|_| invalid("Wait for the current operation."))?;
        let found = world_manager::discover_worlds_and_saves(inst.as_ref(), &db)
            .into_iter()
            .find(|s| {
                s.path == save.path
                    && s.server_world_id == save.server_world_id
                    && s.size_bytes == save.size_bytes
                    && s.modified_at == save.modified_at
                    && s.save_type == save.save_type
                    && s.scope == save.scope
                    && s.format == save.format
                    && (s.format != "wgs" || s.wgs_slot == save.wgs_slot)
            })
            .ok_or_else(|| invalid("This save has changed or moved. Rescan your saves."))?;
        if remove_local.unwrap_or(false) {
            if !delete || skip || found.format != "wgs" {
                return Err(invalid("Local Xbox removal requires a verified backup."));
            }
            return remove_local_wgs(
                &db,
                Path::new(&root),
                &profile_id,
                &found,
                &local_wgs_root_for(Some(&found))?,
            )
            .map(Some);
        }
        if skip {
            delete_without_backup(&db, &servers, &profile_id, &found)?;
            return Ok(None);
        }
        backup(&db, &servers, Path::new(&root), &profile_id, &found, delete).map(Some)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

pub fn restore(
    db: &Database,
    servers: &ServerManager,
    root: &Path,
    rec: &SaveBackupRecord,
) -> AppResult<()> {
    if matches!(
        rec.backup_kind.as_str(),
        "wgs_removed_player" | "wgs_removed_world"
    ) {
        db.get_profile(&rec.profile_id)?;
        let target: Target = serde_json::from_str(&db.save_file_target(&rec.id)?)?;
        return restore_local_wgs(rec, &target, &local_wgs_root_for(None)?);
    }
    if !matches!(rec.backup_kind.as_str(), "file_player" | "file_world") {
        return Err(invalid(
            "Xbox cloud copies are for export only. Manage those saves in the game.",
        ));
    }
    db.get_profile(&rec.profile_id)?;
    let target: Target = serde_json::from_str(&db.save_file_target(&rec.id)?)?;
    let save = &target.save;
    let _operation = if save.scope == "server" {
        Some(servers.exclusive()?)
    } else {
        None
    };
    check_destination(db, servers, save)?;
    let path = Path::new(&save.path);
    let parent = path
        .parent()
        .ok_or_else(|| invalid("Missing save folder."))?;
    let mut temp = NamedTempFile::new_in(parent)?;
    unpack(File::open(&rec.archive_path)?, &target, &mut temp)?;
    temp.as_file().sync_all()?;
    if path.try_exists()? {
        let m = fs::metadata(path)?;
        let mut live = save.clone();
        live.size_bytes = m.len();
        live.modified_at = chrono::DateTime::<Utc>::from(m.modified()?).to_rfc3339();
        let safety = snapshot(
            db,
            root,
            &rec.profile_id,
            rec.platform,
            &live,
            Snapshot::Restore,
        )?;
        check_destination(db, servers, save)?;
        unchanged(db, &safety)?;
        temp.persist(path).map_err(|e| e.error)?;
    } else {
        temp.persist_noclobber(path).map_err(|e| e.error)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world_manager::server_saves_dir;

    fn fixture() -> (tempfile::TempDir, Database, DiscoveredSaveFile) {
        let temp = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let world = db
            .create_server_world("Test", temp.path().to_str().unwrap(), None, 7777, 4, "")
            .unwrap();
        let dir = server_saves_dir(temp.path());
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Original.sav");
        fs::write(&path, b"original").unwrap();
        fs::write(dir.join("Neighbor.sav"), b"neighbor").unwrap();
        let save = DiscoveredSaveFile {
            wgs_slot: None,
            id: path.display().to_string(),
            name: "Original".into(),
            save_type: "world".into(),
            format: "sav".into(),
            scope: "server".into(),
            source_label: "Test".into(),
            server_world_id: Some(world.id),
            path: path.display().to_string(),
            size_bytes: 8,
            modified_at: chrono::DateTime::<Utc>::from(
                fs::metadata(&path).unwrap().modified().unwrap(),
            )
            .to_rfc3339(),
        };
        (temp, db, save)
    }

    #[test]
    fn one_file_delete_restore_and_pre_restore_copy_preserve_neighbors() {
        let (tmp, db, save) = fixture();
        let servers = ServerManager::default();
        let pid = db.get_active_profile().unwrap().id;
        let rec = backup(&db, &servers, tmp.path(), &pid, &save, true).unwrap();
        assert!(!Path::new(&save.path).exists());
        assert_eq!(rec.backup_kind, "file_world");
        assert_eq!(db.list_save_backups(Some(&pid)).unwrap().len(), 1);
        assert!(db.list_save_backups(Some("another")).unwrap().is_empty());
        restore(&db, &servers, tmp.path(), &rec).unwrap();
        assert_eq!(fs::read(&save.path).unwrap(), b"original");
        fs::write(&save.path, b"later").unwrap();
        restore(&db, &servers, tmp.path(), &rec).unwrap();
        assert_eq!(fs::read(&save.path).unwrap(), b"original");
        let other = db
            .list_save_backups(None)
            .unwrap()
            .into_iter()
            .find(|r| r.id != rec.id)
            .unwrap();
        restore(&db, &servers, tmp.path(), &other).unwrap();
        assert_eq!(fs::read(&save.path).unwrap(), b"later");
        assert_eq!(
            fs::read(server_saves_dir(tmp.path()).join("Neighbor.sav")).unwrap(),
            b"neighbor"
        );
        db.delete_save_backup(&rec.id).unwrap();
        assert!(db.save_file_target(&rec.id).is_err());
    }

    #[test]
    fn backup_follows_selected_profile_and_detects_modified_zip_content() {
        let (tmp, db, save) = fixture();
        let servers = ServerManager::default();
        let selected = db.create_profile("Other", "", false, None).unwrap();
        let rec = backup(&db, &servers, tmp.path(), &selected.id, &save, false).unwrap();
        assert_eq!(
            db.list_save_backups(Some(&selected.id)).unwrap()[0].id,
            rec.id
        );
        // Recreate a valid ZIP with the correct length and CRC but different bytes.
        let mut zip = zip::ZipWriter::new(File::create(&rec.archive_path).unwrap());
        zip.start_file("Original.sav", zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"modified").unwrap();
        zip.finish().unwrap();
        assert!(restore(&db, &servers, tmp.path(), &rec).is_err());
        assert_eq!(fs::read(&save.path).unwrap(), b"original");
    }

    #[test]
    fn invalid_and_unverified_backups_do_not_replace_live_files() {
        let (tmp, db, save) = fixture();
        let servers = ServerManager::default();
        let pid = db.get_active_profile().unwrap().id;
        let rec = backup(&db, &servers, tmp.path(), &pid, &save, false).unwrap();
        fs::write(&save.path, b"newest").unwrap();
        fs::write(&rec.archive_path, b"truncated").unwrap();
        assert!(restore(&db, &servers, tmp.path(), &rec).is_err());
        assert_eq!(fs::read(&save.path).unwrap(), b"newest");
        let mut inst = game_detect::build_installation(rec.platform, tmp.path());
        inst.saves_dir = server_saves_dir(tmp.path()).display().to_string();
        assert!(
            crate::backups::restore_save_backup(&db, &inst, tmp.path(), &rec.id, true).is_err()
        );
        assert_eq!(fs::read(&save.path).unwrap(), b"newest");
    }

    #[test]
    fn local_wgs_removal_is_reversible_without_touching_neighbors_or_index() {
        let (tmp, db, mut save) = fixture();
        let pid = db.get_active_profile().unwrap().id;
        let root = tmp.path().join("wgs");
        let account = root.join("account");
        let dir = account.join("a".repeat(32));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("b".repeat(32));
        fs::write(&path, b"original").unwrap();
        fs::write(dir.join("container.1"), b"descriptor").unwrap();
        fs::write(account.join("containers.index"), b"index").unwrap();
        save.scope = "gamepass".into();
        save.format = "wgs".into();
        save.server_world_id = None;
        save.path = path.display().to_string();
        save.modified_at =
            chrono::DateTime::<Utc>::from(fs::metadata(&path).unwrap().modified().unwrap())
                .to_rfc3339();
        for kind in ["world", "player"] {
            save.save_type = kind.into();
            save.modified_at =
                chrono::DateTime::<Utc>::from(fs::metadata(&path).unwrap().modified().unwrap())
                    .to_rfc3339();
            assert!(remove_local_wgs(&db, &path, &pid, &save, &root).is_err());
            assert!(remove_local_wgs(&db, tmp.path(), &pid, &save, &account).is_err());
            let rec = remove_local_wgs(&db, tmp.path(), &pid, &save, &root).unwrap();
            assert!(!path.exists());
            let target: Target =
                serde_json::from_str(&db.save_file_target(&rec.id).unwrap()).unwrap();
            restore_local_wgs(&rec, &target, &root).unwrap();
            assert!(restore_local_wgs(&rec, &target, &root).is_err());
            assert_eq!(fs::read(&path).unwrap(), b"original");
            assert_eq!(fs::read(dir.join("container.1")).unwrap(), b"descriptor");
            assert_eq!(
                fs::read(account.join("containers.index")).unwrap(),
                b"index"
            );
        }
    }

    #[test]
    fn just_delete_supports_local_worlds_and_characters_without_writing_a_backup() {
        let (tmp, db, save) = fixture();
        let servers = ServerManager::default();
        let pid = db.get_active_profile().unwrap().id;
        let mut stale = save.clone();
        stale.modified_at.clear();
        let mut cloud = save.clone();
        cloud.format = "wgs".into();
        let mut outside = save.clone();
        outside.path = tmp.path().join("Elsewhere.sav").display().to_string();
        for bad in [stale, cloud, outside] {
            assert!(delete_without_backup(&db, &servers, &pid, &bad).is_err());
        }
        assert_eq!(fs::read(&save.path).unwrap(), b"original");
        delete_without_backup(&db, &servers, &pid, &save).unwrap();
        assert!(!Path::new(&save.path).exists());

        // Local JSON character can also be deleted without a backup when explicitly requested.
        let sp_root = tmp.path().join("Saved");
        let char_dir = sp_root.join("SaveCharacters");
        fs::create_dir_all(&char_dir).unwrap();
        let char_path = char_dir.join("Hero.json");
        fs::write(&char_path, br#"{"meta_data":{"char_name":"Hero"}}"#).unwrap();
        let mut character = save.clone();
        character.scope = "singleplayer".into();
        character.server_world_id = None;
        character.save_type = "player".into();
        character.format = "json".into();
        character.path = char_path.display().to_string();
        character.size_bytes = fs::metadata(&char_path).unwrap().len();
        character.modified_at =
            chrono::DateTime::<Utc>::from(fs::metadata(&char_path).unwrap().modified().unwrap())
                .to_rfc3339();
        delete_without_backup_in(&db, &servers, &pid, &character, Some(&sp_root)).unwrap();
        assert!(!char_path.exists());

        assert_eq!(
            fs::read(server_saves_dir(tmp.path()).join("Neighbor.sav")).unwrap(),
            b"neighbor"
        );
        assert!(db.list_save_backups(None).unwrap().is_empty());
    }

    #[test]
    fn stale_cloud_outside_and_failed_backup_never_delete() {
        let (tmp, db, save) = fixture();
        let servers = ServerManager::default();
        let pid = db.get_active_profile().unwrap().id;
        let mut cloud = save.clone();
        cloud.scope = "gamepass".into();
        cloud.format = "wgs".into();
        cloud.server_world_id = None;
        assert!(backup(&db, &servers, tmp.path(), &pid, &cloud, true).is_err());
        let copy = backup(&db, &servers, tmp.path(), &pid, &cloud, false).unwrap();
        assert!(restore(&db, &servers, tmp.path(), &copy).is_err());
        let mut outside = save.clone();
        outside.path = tmp.path().join("Elsewhere.sav").display().to_string();
        assert!(check_destination(&db, &servers, &outside).is_err());
        let mut stale = save.clone();
        stale.modified_at.clear();
        assert!(backup(&db, &servers, tmp.path(), &pid, &stale, true).is_err());
        assert!(backup(&db, &servers, Path::new(&save.path), &pid, &save, true).is_err());
        assert_eq!(fs::read(&save.path).unwrap(), b"original");
    }
}
