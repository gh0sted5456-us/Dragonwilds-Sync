//! Operate on the selected game's real directories without touching profile state.
use crate::{
    archive, backups, game_detect, models::GameInstallation, profile_scan, server_install,
    server_mods, AppError, AppResult, AppState,
};
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::State;

pub(crate) fn annotate(items: &mut [Value]) -> AppResult<()> {
    for item in items {
        let path = Path::new(item["path"].as_str().unwrap());
        let linked = crate::deployer::is_dir_link(path);
        let folder_name = path.file_name().unwrap().to_string_lossy();
        let is_ue4ss = item["lane"] == "UE4SS";
        let is_bundled = is_ue4ss && crate::loader_setup::bundled_mod(&folder_name);
        let is_core_integration = is_ue4ss && crate::companion::is_core_companion(&folder_name);
        let is_core_mod = is_bundled
            || is_core_integration
            || (is_ue4ss
                && (folder_name.eq_ignore_ascii_case("SettingsMenu")
                    || folder_name.eq_ignore_ascii_case("ModMenu")));
        let protected = is_bundled || is_core_integration;
        let marker = if !linked && path.is_dir() {
            crate::mod_identity::read(path)
        } else {
            None
        };
        item["identity"] = serde_json::to_value(marker)?;
        item["protected"] = Value::Bool(protected);
        item["coreMod"] = Value::Bool(is_core_mod);
        item["linked"] = Value::Bool(linked);
    }
    Ok(())
}

fn list(inst: &GameInstallation) -> AppResult<Vec<Value>> {
    let mut items =
        profile_scan::inventory_paths(Path::new(&inst.ue4ss_mods_dir), Path::new(&inst.paks_dir))?;
    annotate(&mut items)?;
    items.sort_by_key(|row| {
        (
            match row["lane"].as_str() {
                Some("UE4SS") => 0,
                Some("RuneSchema") => 1,
                _ => 2,
            },
            row["position"].as_u64().unwrap_or(u64::MAX),
        )
    });
    Ok(items)
}

// Reorder only recognized entries from the same loader. Preserve every
// non-participating line (including loader-owned entries) and all line endings.
pub(crate) fn reorder_text(text: &str, before: &[String], after: &[String]) -> AppResult<String> {
    use std::collections::{BTreeMap, BTreeSet};
    let stale = || AppError::Config("The load order changed. Refresh the game folder.".into());
    let keys: BTreeSet<_> = before.iter().collect();
    if keys.len() != before.len()
        || before.len() != after.len()
        || keys != after.iter().collect::<BTreeSet<_>>()
    {
        return Err(stale());
    }
    let body = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut entries = BTreeMap::new();
    let mut slots = Vec::new();
    let lines: Vec<_> = body.split_inclusive('\n').collect();
    for (i, line) in lines.iter().enumerate() {
        let Some((name, flag)) = line.split_once(':') else {
            continue;
        };
        let key = name.trim().to_lowercase();
        if !keys.contains(&key) {
            continue;
        }
        if before.get(slots.len()) != Some(&key)
            || server_mods::loader_flag(flag.trim_end()).is_none()
        {
            return Err(stale());
        }
        entries.insert(key, line.trim_end_matches(['\r', '\n']));
        slots.push(i);
    }
    if slots.len() != before.len() {
        return Err(stale());
    }
    let mut result = String::from(&text[..text.len() - body.len()]);
    let mut next = slots.into_iter().zip(after).peekable();
    for (i, line) in lines.iter().enumerate() {
        if next.peek().is_some_and(|(index, _)| *index == i) {
            let (_, key) = next.next().unwrap();
            result.push_str(entries[key]);
            result.push_str(&line[line.trim_end_matches(['\r', '\n']).len()..]);
        } else {
            result.push_str(line);
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn reorder_installed(
    state: State<'_, AppState>,
    lane: String,
    before: Vec<PathBuf>,
    after: Vec<PathBuf>,
) -> AppResult<()> {
    perform(state, true, move |inst, _| {
        use std::{fs, io::Write};
        let ue = Path::new(&inst.ue4ss_mods_dir);
        let file = match lane.as_str() {
            "UE4SS" => ue.join("mods.txt"),
            "RuneSchema" => ue.join("RuneSchema/mods/runeschema.txt"),
            _ => return Err(AppError::Config("Choose a loader list.".into())),
        };
        let root = Path::new(&inst.root_path);
        server_install::guard(root, &file)?;
        let rows = list(inst)?;
        let actual: Vec<PathBuf> = rows
            .iter()
            .filter(|r| r["lane"] == lane && r["linked"] == false && r["position"].is_number())
            .filter_map(|r| r["path"].as_str().map(PathBuf::from))
            .collect();
        if before != actual
            || before.len() < 2
            || after.len() != before.len()
            || after.iter().any(|p| !actual.contains(p))
        {
            return Err(AppError::Config(
                "Refresh before changing this loader's order.".into(),
            ));
        }
        let names = |paths: &[PathBuf]| {
            paths
                .iter()
                .map(|p| {
                    let key = if lane == "RuneSchema" && p.is_file() {
                        p.file_stem()
                    } else {
                        p.file_name()
                    };
                    key.unwrap().to_string_lossy().to_lowercase()
                })
                .collect::<Vec<_>>()
        };
        let original = fs::read_to_string(&file)?;
        let new = reorder_text(&original, &names(&before), &names(&after))?;
        let mut temp = tempfile::NamedTempFile::new_in(file.parent().unwrap())?;
        temp.write_all(new.as_bytes())?;
        temp.as_file().sync_all()?;
        server_install::guard(root, &file)?;
        if fs::read_to_string(&file)? != original || game_detect::is_game_running() {
            return Err(AppError::Config(
                "The game started or the loader list changed. Refresh and retry.".into(),
            ));
        }
        temp.persist(&file).map_err(|e| AppError::Io(e.error))?;
        Ok(())
    })
    .await
}

/// Acquire the shared game-folder/deployment lock, waiting briefly for transient
/// read-only scans or back-to-back multi-component installs instead of failing immediately.
pub(crate) fn acquire_lock<'a>(
    lock: &'a std::sync::Mutex<()>,
    wait_ms: u64,
    busy_msg: &str,
) -> AppResult<std::sync::MutexGuard<'a, ()>> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(wait_ms);
    loop {
        match lock.try_lock() {
            Ok(guard) => return Ok(guard),
            Err(std::sync::TryLockError::Poisoned(poisoned)) => return Ok(poisoned.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => {
                if std::time::Instant::now() >= deadline {
                    return Err(AppError::Config(busy_msg.into()));
                }
                std::thread::sleep(std::time::Duration::from_millis(30));
            }
        }
    }
}

async fn perform<T: Send + 'static>(
    state: State<'_, AppState>,
    change: bool,
    op: impl FnOnce(&GameInstallation, &Path) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    let settings = state.get_settings()?;
    let lock = state.deployment.clone();
    tokio::task::spawn_blocking(move || {
        let wait_ms = if change { 5_000 } else { 6_000 };
        let _guard = acquire_lock(
            &lock,
            wait_ms,
            "A game folder operation is in progress. Please retry in a moment.",
        )?;
        let inst = game_detect::active_installation(&settings)?;
        if !inst.is_valid {
            return Err(AppError::Config(
                "Check the game folder in Settings.".into(),
            ));
        }
        if change && game_detect::is_game_running() {
            return Err(AppError::GameRunning);
        }
        op(&inst, Path::new(&settings.staging_dir))
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}
// A remembered provider is a hint only. Bind it to this directory instance,
// never to a loader row that can outlive an externally removed mod.
fn receipt_key(path: &Path) -> Option<String> {
    let created = path
        .symlink_metadata()
        .ok()?
        .created()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    Some(format!(
        "installed.source.{}.{}",
        created.as_nanos(),
        path.to_string_lossy().to_lowercase()
    ))
}

// Windows paths built by the scanner may mix '/' with '\'. Keep reading
// pre-normalization receipts until the next successful update.
fn receipt(db: &crate::db::Database, key: &str) -> Option<Value> {
    let normalized = key.replace('/', "\\");
    let raw = db.get_setting(&normalized).ok().flatten().or_else(|| {
        if normalized == key { None } else { db.get_setting(key).ok().flatten() }
    })?;
    serde_json::from_str(&raw).ok()
}

pub(crate) fn enrich(db: &crate::db::Database, row: &mut Value) {
    if row["linked"] == true || row["protected"] == true {
        return;
    }
    let Some(key) = row["path"].as_str().map(Path::new).and_then(receipt_key) else {
        return;
    };
    use sha2::{Digest, Sha256};
    row["sourceKey"] = format!("{:x}", Sha256::digest(key.replace('/', "\\"))).into();
    let Some(receipt) = receipt(db, &key)
    else {
        return;
    };
    row["receipt"] = receipt.clone();
    if row["identity"]["projectId"].is_null() {
        row["project"] = receipt["project"].clone();
    }
    if row["version"].is_null() {
        row["version"] = receipt["version"].clone();
    }
}

#[tauri::command]
pub async fn installed_mods(state: State<'_, AppState>) -> AppResult<Vec<Value>> {
    let db = state.db.clone();
    let data = state.data_dir.clone();
    perform(state, false, move |inst, _| {
        let mut rows = list(inst)?;
        if let Some(mf) = crate::deployer::read_manifest_for_platform(&data, inst.platform)? {
            crate::mod_lifecycle::annotate(&db, &mf.profile_id, &mf.entries, inst, None, &mut rows)?;
        }
        for row in &mut rows {
            enrich(&db, row);
        }
        crate::install_manifest::attach_bundle_metadata_to_rows(&data, &mut rows);
        Ok(rows)
    })
    .await
}
#[tauri::command]
pub async fn toggle_installed(
    state: State<'_, AppState>,
    path: PathBuf,
    enabled: bool,
) -> AppResult<()> {
    perform(state, true, move |inst, _| {
        let row = list(inst)?
            .into_iter()
            .find(|r| r["path"].as_str().is_some_and(|s| Path::new(s) == path))
            .ok_or_else(|| {
                AppError::Config("Mod no longer found. Refresh the game folder.".into())
            })?;
        server_mods::toggle_installed(Path::new(&inst.root_path), &row, enabled)
    })
    .await
}
pub(crate) fn include_leftovers(
    rows: &mut Vec<Value>,
    root: &Path,
    ue: &Path,
    lane: crate::models::ModLane,
    folder: &str,
) -> AppResult<()> {
    use crate::models::ModLane;
    // Only inspect the exact target for leftovers that are not a loadable mod.
    let target = match lane {
        ModLane::Ue4ssMod if !folder.eq_ignore_ascii_case("RuneSchema") => {
            Some((ue.join(folder), "UE4SS"))
        }
        ModLane::RuneschemaMod => Some((ue.join("RuneSchema/mods").join(folder), "RuneSchema")),
        _ => None,
    };
    if let Some((path, label)) = target.filter(|_| archive::sanitize_folder_name(folder) == folder)
    {
        if path.is_dir()
            && !rows
                .iter()
                .any(|r| r["path"].as_str().map(Path::new) == Some(&path))
        {
            server_install::guard(root, &path)?;
            if !server_install::empty_tree(root, &path)? {
                rows.push(
                    serde_json::json!({"name":folder,"path":path,"lane":label,"leftovers":true}),
                );
            }
        }
    }
    Ok(())
}

fn matches_on_disk(
    inst: &GameInstallation,
    lane: crate::models::ModLane,
    folder: &str,
) -> AppResult<Vec<Value>> {
    let mut rows = list(inst)?;
    let root = Path::new(&inst.root_path);
    include_leftovers(
        &mut rows,
        root,
        Path::new(&inst.ue4ss_mods_dir),
        lane,
        folder,
    )?;
    Ok(rows)
}

#[tauri::command]
pub async fn update_candidates(
    state: State<'_, AppState>,
    profile_id: Option<String>,
    lane: crate::models::ModLane,
    folder: String,
) -> AppResult<Vec<Value>> {
    if let Some(profile) = profile_id {
        let db = state.db.clone();
        return tokio::task::spawn_blocking(move || {
            db.list_profile_mods(&profile)?
                .into_iter()
                .filter(|e| e.mod_record.lane == lane)
                .map(|entry| {
                    let m = entry.mod_record;
                    let marker = crate::mod_identity::read(Path::new(&m.staging_path));
                    Ok(
                        serde_json::json!({"id":m.id,"name":m.name,"folder":m.folder_name,
                    "version":m.version,"installedAt":m.installed_at,"identity":marker,
                    "project":db.mod_source(&m)?.map(|s|s.project),"master":m.is_master}),
                    )
                })
                .collect()
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()))?;
    }
    let db = state.db.clone();
    perform(state, false, move |inst, _| {
        let mut result = vec![];
        for mut row in matches_on_disk(inst, lane, &folder)? {
            let label = row["lane"].as_str().unwrap_or("");
            let kind = match label {
                "UE4SS" => crate::models::ModLane::Ue4ssMod,
                "RuneSchema" => crate::models::ModLane::RuneschemaMod,
                _ => crate::models::ModLane::VanillaPak,
            };
            if kind != lane {
                continue;
            }
            let path = PathBuf::from(row["path"].as_str().unwrap());
            if path
                .file_name()
                .is_some_and(|n| n.eq_ignore_ascii_case(&folder))
                && path.is_dir()
                && row["linked"] != true
                && server_install::empty_tree(Path::new(&inst.root_path), &path)?
            {
                continue;
            }
            row["id"] = row["path"].clone();
            row["folder"] = Value::String(path.file_name().unwrap().to_string_lossy().into_owned());
            enrich(&db, &mut row);
            result.push(row);
        }
        Ok(result)
    })
    .await
}

fn uninstall_one_path(
    inst: &GameInstallation,
    data: &Path,
    rows: &[Value],
    path: &Path,
) -> AppResult<bool> {
    let Some(row) = rows
        .iter()
        .find(|r| r["path"].as_str().map(Path::new) == Some(path))
    else {
        return Ok(false);
    };
    let extra_files = crate::install_manifest::collect_tracked_extra_files(data, path);
    let mod_name = row["name"].as_str().map(str::to_string);
    let mod_lane = row["lane"].as_str().map(str::to_string);
    let _ = server_mods::change_client(inst, row, None, false)?;
    let _ = crate::install_manifest::cleanup_manifest_and_move_to_trash(
        data,
        Path::new(&inst.root_path),
        path,
        mod_name.as_deref(),
        mod_lane.as_deref(),
        &extra_files,
    );
    crate::mod_thumbnails::cleanup_sidecars(path);
    Ok(true)
}

#[tauri::command]
pub async fn uninstall_installed(state: State<'_, AppState>, path: PathBuf) -> AppResult<()> {
    let data = state.data_dir.clone();
    perform(state, true, move |inst, _| {
        let rows = list(inst)?;
        if !uninstall_one_path(inst, &data, &rows, &path)? {
            return Err(AppError::Config("Already removed. Refresh the game folder.".into()));
        }
        let _ = crate::install_manifest::remove_bundle_members_by_paths(&data, &[path]);
        Ok(())
    })
    .await
}

/// Cleanly uninstalls all components of a multi-part mod bundle (e.g. UE4SS + RuneSchema + PAK)
/// in a single locked game-folder pass so no companion parts or LogicMods files are stranded.
#[tauri::command]
pub async fn uninstall_installed_bundle(
    state: State<'_, AppState>,
    paths: Vec<PathBuf>,
) -> AppResult<usize> {
    let data = state.data_dir.clone();
    perform(state, true, move |inst, _| {
        let mut seen = std::collections::HashSet::new();
        let mut unique: Vec<PathBuf> = Vec::new();
        for p in paths {
            let norm = crate::install_manifest::norm_abs_path(&p);
            if seen.insert(norm) {
                unique.push(p);
            }
        }
        let mut removed_count = 0usize;
        for p in &unique {
            // Re-list before each removal so mods.txt / runeschema.txt stay strictly consistent
            let rows = list(inst)?;
            if uninstall_one_path(inst, &data, &rows, p)? {
                removed_count += 1;
            }
        }
        let _ = crate::install_manifest::remove_bundle_members_by_paths(&data, &unique);
        Ok(removed_count)
    })
    .await
}

fn commit_direct(
    inst: &GameInstallation,
    record: &crate::models::ModRecord,
    target: Option<&Path>,
    allow_mismatch: bool,
) -> AppResult<(Vec<PathBuf>, Option<PathBuf>)> {
    if let Some(path) = target {
        let row = matches_on_disk(inst, record.lane, &record.folder_name)?
            .into_iter()
            .find(|r| r["path"].as_str().map(Path::new) == Some(path))
            .ok_or_else(|| {
                AppError::Config(
                    "This mod was removed or moved. Reopen the archive to install it again.".into(),
                )
            })?;
        let final_path = server_mods::change_client(inst, &row, Some(record), allow_mismatch)?;
        Ok((Vec::new(), final_path))
    } else {
        let mut added = server_install::install_at(Path::new(&inst.root_path), record, Some(inst))?;
        added.commit = true;
        Ok((added.files.clone(), None))
    }
}

pub(crate) fn update_receipt_version(
    db: &crate::db::Database,
    path: &Path,
    version: &str,
    source: Option<crate::mod_updates::Source>,
) -> AppResult<()> {
    if let Some(key) = receipt_key(path) {
        let normalized = key.replace('/', "\\");
        let mut obj = receipt(db, &normalized)
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        obj.insert("version".into(), Value::String(version.to_owned()));
        if let Some(s) = source {
            obj.insert("project".into(), Value::from(s.project));
            if let Some(f) = s.file {
                obj.insert("file".into(), Value::from(f));
            }
        }
        db.set_setting(&normalized, &Value::Object(obj).to_string())?;
    }
    Ok(())
}

pub(crate) fn source_key_for_path(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let key = receipt_key(path)?;
    Some(format!("{:x}", Sha256::digest(key.replace('/', "\\"))))
}

pub(crate) fn remember_source_with_previous(
    db: &crate::db::Database,
    ue: &Path,
    record: &crate::models::ModRecord,
    update_path: Option<&Path>,
    source: Option<crate::mod_updates::Source>,
    previous_receipt: Option<Value>,
) {
    let installed_path = match record.lane {
        crate::models::ModLane::Ue4ssMod => Some(ue.join(&record.folder_name)),
        crate::models::ModLane::RuneschemaMod => {
            Some(ue.join("RuneSchema/mods").join(&record.folder_name))
        }
        _ => None,
    };
    if let Some(key) = update_path.or(installed_path.as_deref()).and_then(receipt_key) {
        let previous = receipt(db, &key).or(previous_receipt);
        let project = source
            .map(|s| s.project)
            .or_else(|| previous.and_then(|v| v["project"].as_i64()));
        // Metadata is advisory. Do not retry a committed install after a cache error.
        let _ = db.set_setting(
            &key.replace('/', "\\"),
            &serde_json::json!({"project":project,"file":source.and_then(|s| s.file),
                "version":record.version, "archive":record.archive_name, "author":record.author,
                "name":record.name, "installedAt":chrono::Utc::now().to_rfc3339()}).to_string(),
        );
    }
}

pub(crate) fn remember_source(
    db: &crate::db::Database,
    ue: &Path,
    record: &crate::models::ModRecord,
    update_path: Option<&Path>,
    source: Option<crate::mod_updates::Source>,
) {
    remember_source_with_previous(db, ue, record, update_path, source, None);
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectInstallResult {
    pub final_path: Option<String>,
    pub old_source_key: Option<String>,
    pub new_source_key: Option<String>,
}

#[tauri::command]
pub async fn install_direct(
    app: tauri::AppHandle, scan_saves: Option<bool>,
    state: State<'_, AppState>,
    request: archive::InstallModRequest,
    update_path: Option<PathBuf>,
    source: Option<crate::mod_updates::Source>,
    allow_mismatch: Option<bool>,
    archive_before_update: Option<bool>,
) -> AppResult<DirectInstallResult> {
    if let Some(origin) = source {
        origin.validate(&request)?;
    }
    let data=state.data_dir.clone();
    let db = state.db.clone();
    let force_mismatch = allow_mismatch.unwrap_or(false);
    let do_archive = archive_before_update.unwrap_or(false);
    perform(state, true, move |inst, staging| {
        let dir = Path::new(&request.temp_extract_dir);
        archive::session(staging, &request.session_id, dir)?;
        server_install::guard(dir, Path::new(&request.content_root))?;
        if request.fomod_config.is_some() {
            return Err(AppError::Config(
                "Review the selected FOMOD files first.".into(),
            ));
        }
        let declaration = crate::save_manifest::find(Path::new(&request.content_root), dir)?;
        if let Some(doc) = &declaration {
            let _ = crate::save_manifest::remember(&data, doc);
        }
        // Snapshot old receipt & sourceKey BEFORE commit_direct in case the folder is renamed to its official name.
        let old_receipt_key = update_path.as_deref().and_then(receipt_key);
        let old_receipt = old_receipt_key.as_deref().and_then(|k| receipt(&db, k));
        let old_source_key = update_path.as_deref().and_then(source_key_for_path);

        let work = tempfile::tempdir_in(staging)?;
        let app_for_install = app.clone();
        let record = archive::prepare_install_with_progress(
            &request,
            work.path(),
            "Game folder",
            move |ev| {
                use tauri::Emitter;
                let _ = app_for_install.emit_to("main", "nxm-download-progress", ev);
            },
        )?;
        // Optional pre-update snapshot so the user can always revert to the previous version.
        if do_archive {
            let existing_target = update_path.clone().or_else(|| match record.lane {
                crate::models::ModLane::Ue4ssMod => {
                    let p = Path::new(&inst.ue4ss_mods_dir).join(&record.folder_name);
                    p.is_dir().then_some(p)
                }
                crate::models::ModLane::RuneschemaMod => {
                    let p = Path::new(&inst.ue4ss_mods_dir)
                        .join("RuneSchema/mods")
                        .join(&record.folder_name);
                    p.is_dir().then_some(p)
                }
                _ => None,
            });
            if let Some(ref existing) = existing_target {
                let old_ver = old_receipt
                    .as_ref()
                    .and_then(|v| v["version"].as_str())
                    .map(str::to_string)
                    .or_else(|| {
                        crate::mod_identity::read(existing).and_then(|id| id.version)
                    });
                let lane_lbl = match record.lane {
                    crate::models::ModLane::Ue4ssMod => "UE4SS",
                    crate::models::ModLane::RuneschemaMod => "RuneSchema",
                    crate::models::ModLane::VanillaPak => "PAK",
                    _ => "Mod",
                };
                let _ = crate::mod_archives::archive_path_sync(
                    &data,
                    staging,
                    existing,
                    &record.name,
                    lane_lbl,
                    old_ver.as_deref(),
                    Some(5),
                );
            }
        }
        let (added, final_path) = commit_direct(inst, &record, update_path.as_deref(), force_mismatch)?;
        let fallback_installed = match record.lane {
            crate::models::ModLane::Ue4ssMod => {
                Some(Path::new(&inst.ue4ss_mods_dir).join(&record.folder_name))
            }
            crate::models::ModLane::RuneschemaMod => {
                Some(Path::new(&inst.ue4ss_mods_dir).join("RuneSchema/mods").join(&record.folder_name))
            }
            crate::models::ModLane::VanillaPak => added
                .iter()
                .find(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("pak")))
                .cloned(),
            _ => None,
        };
        let resolved_path = final_path
            .as_deref()
            .or(update_path.as_deref())
            .or(fallback_installed.as_deref());
        for pak in added.iter().filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("pak"))) {
            remember_source(&db, Path::new(&inst.ue4ss_mods_dir), &record, Some(pak), source);
        }
        remember_source_with_previous(
            &db,
            Path::new(&inst.ue4ss_mods_dir),
            &record,
            resolved_path,
            source,
            old_receipt,
        );
        // Record install bundle membership so hybrid multi-loader archives (e.g. UE4SS + RuneSchema + PAK)
        // stay linked for Smart view and clean zero-stranded-file uninstalls.
        if let Some(rp) = resolved_path {
            let lane_label = match record.lane {
                crate::models::ModLane::Ue4ssMod => "UE4SS",
                crate::models::ModLane::RuneschemaMod => "RuneSchema",
                crate::models::ModLane::VanillaPak => "PAK",
                _ => "Mod",
            };
            let extra_files: Vec<String> = added
                .iter()
                .filter(|p| !p.starts_with(rp) && *p != rp)
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            let bundle_name = request
                .archive_name
                .as_deref()
                .map(|a| {
                    a.trim_end_matches(".zip")
                        .trim_end_matches(".7z")
                        .trim_end_matches(".rar")
                })
                .filter(|s| !s.is_empty())
                .unwrap_or(&record.name);
            if rp.is_dir() {
                let _ = crate::install_manifest::stamp_manifest_bundle(
                    rp,
                    &request.session_id,
                    bundle_name,
                    lane_label,
                    &extra_files,
                );
            }
            let _ = crate::install_manifest::record_install_manifest(
                &data,
                Path::new(&inst.root_path),
                rp,
                &record.name,
                &record.folder_name,
                lane_label,
                Some(record.version.as_str()).filter(|v| !v.is_empty()),
                request.archive_name.as_deref(),
                source.map(|s| s.project).or(request.nexus_mod_id),
                source.and_then(|s| s.file).or(request.nexus_file_id),
                Some(&request.session_id),
                &extra_files,
                update_path.as_deref(),
            );
            let _ = crate::install_manifest::record_bundle_member(
                &data,
                &request.session_id,
                bundle_name,
                request.archive_name.as_deref(),
                source.map(|s| s.project).or(request.nexus_mod_id),
                source.and_then(|s| s.file).or(request.nexus_file_id),
                crate::install_manifest::BundleMember {
                    lane: lane_label.to_string(),
                    name: record.name.clone(),
                    folder_name: record.folder_name.clone(),
                    path: rp.to_string_lossy().into_owned(),
                    managed_id: None,
                    extra_files,
                },
            );
        }
        let new_source_key = resolved_path.and_then(source_key_for_path);
        if scan_saves==Some(true){
            crate::fingerprint::save_trace::run(&app,&data,&record,&format!("Game|{}|{}",inst.root_path,inst.platform.as_str()),declaration.as_ref());
        }
        if !request.keep_extract {
            let _ = std::fs::remove_dir_all(dir);
        }
        Ok(DirectInstallResult {
            final_path: resolved_path.map(|p| p.to_string_lossy().into_owned()),
            old_source_key,
            new_source_key,
        })
    })
    .await
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::GamePlatform;
    fn weapon(root: &Path) -> crate::models::ModRecord {
        use std::{fs, io::Write};
        let path = root.join("WeaponHolster.zip");
        let mut z = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        for (name, body) in [
            ("dlls/main.dll", "new dll"),
            ("enabled.txt", ""),
            ("icon.png", "icon"),
            ("paks/PAKLoader.json", "{}"),
            ("paks/WeaponHolster_P.pak", "new pak"),
            ("README.txt", "readme"),
            ("config.ini", "default"),
        ] {
            z.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            z.write_all(body.as_bytes()).unwrap();
        }
        z.finish().unwrap();
        let a = archive::inspect_archive(
            &path,
            &root.join("tmp_extract"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(a.suggested_lane, crate::models::ModLane::Ue4ssMod);
        assert_eq!(a.suggested_folder_name, "WeaponHolster");
        archive::prepare_install(
            &archive::InstallModRequest {
                session_id: a.session_id,
                temp_extract_dir: a.temp_extract_dir,
                content_root: a.content_root,
                name: a.suggested_name,
                folder_name: a.suggested_folder_name,
                version: a.version,
                author: a.author,
                lane: a.suggested_lane,
                is_master: false,
                archive_name: Some(a.archive_name),
                nexus_mod_id: None,
                nexus_file_id: None,
                profile_id: None,
                fomod_config: None,
                fomod_selection: None,
                store_variant: None,
                keep_extract: false,
            },
            root,
        )
        .unwrap()
    }

    #[test]
    fn installed_source_keeps_archive_and_file_across_scans() {
        let temp = tempfile::tempdir().unwrap();
        let db = crate::db::Database::open_in_memory().unwrap();
        let mut record = weapon(temp.path());
        record.archive_name = Some("Weapon.zip".into());
        let path = temp.path().join("test");
        std::fs::create_dir(&path).unwrap();
        let source = crate::mod_updates::Source { project:-45, file:Some(87) };
        remember_source(&db,temp.path(),&record,Some(&path),Some(source));
        let mut row = serde_json::json!({"path":path});
        enrich(&db, &mut row);
        assert_eq!(row["receipt"]["file"],87);
        assert_eq!(row["receipt"]["archive"],"Weapon.zip");
        assert_eq!(row["project"],-45);
        remember_source(&db,temp.path(),&record,Some(&path),None);
        enrich(&db, &mut row);
        assert!(row["receipt"]["file"].is_null());
        assert_eq!(row["project"],-45);
    }

    #[test]
    fn dropped_dll_mod_updates_in_place_uninstalls_and_reinstalls() {
        use std::fs;
        let t = tempfile::tempdir().unwrap();
        let m = weapon(t.path());
        for platform in [GamePlatform::Steam, GamePlatform::GamePass] {
            let inst = game_detect::build_installation(platform, t.path());
            let ue = Path::new(&inst.ue4ss_mods_dir);
            let path = ue.join("WeaponHolster");
            let order = ue.join("mods.txt");
            fs::create_dir_all(path.join("dlls")).unwrap();
            let original = "\u{feff}Before : 1\r\nWeaponHolster : 0 ; keep\r\nAfter : 1\r\n";
            fs::write(&order, original).unwrap();
            // Empty directories and a stale disabled row used to block reinstalls.
            commit_direct(&inst, &m, None, false).unwrap();
            assert!(!path.join("enabled.txt").exists());
            assert!(path.join("enabled.txt.sync-off").exists());
            fs::write(path.join("dlls/main.dll"), "old dll").unwrap();
            fs::write(path.join("config.ini"), "custom").unwrap();
            // Direct reinstall cleanly overwrites existing files without failing.
            commit_direct(&inst, &m, None, false).unwrap();
            assert_eq!(
                fs::read_to_string(path.join("dlls/main.dll")).unwrap(),
                "new dll"
            );
            // Reset to old dll + custom config to verify explicit in-place update keeps config.ini.
            fs::write(path.join("dlls/main.dll"), "old dll").unwrap();
            fs::write(path.join("config.ini"), "custom").unwrap();
            commit_direct(&inst, &m, Some(&path), false).unwrap();
            assert_eq!(
                fs::read_to_string(path.join("dlls/main.dll")).unwrap(),
                "new dll"
            );
            assert_eq!(
                fs::read_to_string(path.join("config.ini")).unwrap(),
                "custom"
            );
            assert_eq!(fs::read_to_string(&order).unwrap(), original);
            assert!(!path.join("enabled.txt").exists());
            let row = list(&inst).unwrap().pop().unwrap();
            server_mods::change_client(&inst, &row, None, false).unwrap();
            assert!(!path.exists());
            assert_eq!(
                fs::read_to_string(&order).unwrap(),
                "\u{feff}Before : 1\r\nAfter : 1\r\n"
            );
            assert!(commit_direct(&inst, &m, Some(&path), false).is_err());
            commit_direct(&inst, &m, None, false).unwrap();
            assert_eq!(
                fs::read_to_string(&order)
                    .unwrap()
                    .matches("WeaponHolster")
                    .count(),
                1
            );
        }
    }

    #[test]
    fn direct_update_rejects_wrong_identity_and_supports_leftover_configs() {
        use std::fs;
        let t = tempfile::tempdir().unwrap();
        let m = weapon(t.path());
        let inst = game_detect::build_installation(GamePlatform::Epic, t.path());
        let path = Path::new(&inst.ue4ss_mods_dir).join("WeaponHolster");
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("config.ini"), "user").unwrap();
        let rows = matches_on_disk(&inst, m.lane, &m.folder_name).unwrap();
        assert_eq!(rows[0]["leftovers"], true);
        commit_direct(&inst, &m, Some(&path), false).unwrap();
        assert_eq!(fs::read_to_string(path.join("config.ini")).unwrap(), "user");
        assert_eq!(
            fs::read_to_string(Path::new(&inst.ue4ss_mods_dir).join("mods.txt")).unwrap(),
            "WeaponHolster : 1\r\n"
        );
        fs::write(path.join("ID.txt"), "other").unwrap();
        fs::write(Path::new(&m.staging_path).join("ID.txt"), "this").unwrap();
        fs::write(path.join("dlls/main.dll"), "preserve").unwrap();
        assert!(commit_direct(&inst, &m, Some(&path), false).is_err());
        assert_eq!(
            fs::read_to_string(path.join("dlls/main.dll")).unwrap(),
            "preserve"
        );
    }

    #[test]
    fn direct_update_follows_official_folder_name_and_removes_obsolete_files() {
        use crate::models::ModLane;
        use std::fs;
        let t = tempfile::tempdir().unwrap();
        let inst = game_detect::build_installation(GamePlatform::Steam, t.path());
        let rs = Path::new(&inst.ue4ss_mods_dir).join("RuneSchema/mods");
        let old_dir = rs.join("Gifts");
        fs::create_dir_all(old_dir.join("paks/Gifts")).unwrap();
        fs::write(old_dir.join("ID.txt"), "Gifts").unwrap();
        fs::write(old_dir.join("old_obsolete.json"), "legacy").unwrap();
        fs::write(old_dir.join("paks/Gifts/Gifts_P.pak"), "old pak").unwrap();
        fs::write(old_dir.join("config.ini"), "user-settings").unwrap();
        fs::write(rs.join("runeschema.txt"), "First : 1\r\nGifts : 1\r\nLast : 0\r\n").unwrap();

        let src = t.path().join("official_christmas");
        fs::create_dir_all(src.join("paks/ChristmasPresents")).unwrap();
        fs::write(src.join("ID.txt"), "ChristmasPresents").unwrap();
        fs::write(src.join("buildings.json"), "official").unwrap();
        fs::write(src.join("paks/ChristmasPresents/ChristmasPresents_P.pak"), "new pak").unwrap();

        let mut m = weapon(t.path());
        m.staging_path = src.display().to_string();
        m.lane = ModLane::RuneschemaMod;
        m.name = "Christmas Presents".into();
        m.folder_name = "ChristmasPresents".into();

        // Without explicit mismatch confirmation, ID mismatch is rejected.
        assert!(commit_direct(&inst, &m, Some(&old_dir), false).is_err());
        assert!(old_dir.exists());

        // With mismatch confirmation, updates matching files, preserves existing extra files & config.ini,
        // renames directory to official name, and updates runeschema.txt in place.
        let (_, final_path) = commit_direct(&inst, &m, Some(&old_dir), true).unwrap();
        let expected_dir = rs.join("ChristmasPresents");
        assert_eq!(final_path.as_deref(), Some(expected_dir.as_path()));
        assert!(!old_dir.exists());
        assert!(expected_dir.is_dir());
        assert_eq!(fs::read_to_string(expected_dir.join("buildings.json")).unwrap(), "official");
        assert_eq!(fs::read_to_string(expected_dir.join("config.ini")).unwrap(), "user-settings");
        assert_eq!(fs::read_to_string(expected_dir.join("old_obsolete.json")).unwrap(), "legacy");
        assert_eq!(fs::read_to_string(expected_dir.join("paks/ChristmasPresents/ChristmasPresents_P.pak")).unwrap(), "new pak");
        assert_eq!(
            fs::read_to_string(rs.join("runeschema.txt")).unwrap(),
            "First : 1\r\nChristmasPresents : 1\r\nLast : 0\r\n"
        );
    }

    #[test]
    fn ue4ss_pakloader_mod_without_dll_is_detected_installed_and_updated_in_place() {
        use crate::models::ModLane;
        use std::{fs, io::Write};
        let t = tempfile::tempdir().unwrap();
        let inst = game_detect::build_installation(GamePlatform::Steam, t.path());

        let make_pakloader_zip = |zip_name: &str, pak_name: &str, body: &str| {
            let zp = t.path().join(zip_name);
            let mut z = zip::ZipWriter::new(fs::File::create(&zp).unwrap());
            for (rel, data) in [
                ("HairPack/enabled.txt", ""),
                ("HairPack/paks/PAKLoader.json", r#"{"paks":["*.pak"]}"#),
                (&format!("HairPack/paks/{pak_name}.pak"), body),
                (&format!("HairPack/paks/{pak_name}.ucas"), "ucas-data"),
                (&format!("HairPack/paks/{pak_name}.utoc"), "utoc-data"),
                ("HairPack/config.ini", "default-cfg"),
            ] {
                z.start_file(rel, zip::write::SimpleFileOptions::default()).unwrap();
                z.write_all(data.as_bytes()).unwrap();
            }
            z.finish().unwrap();
            let a = archive::inspect_archive(&zp, &t.path().join("tmp_extract"), None, None, None, None, None).unwrap();
            assert_eq!(a.suggested_lane, ModLane::Ue4ssMod, "PakLoader mod must be Ue4ssMod, not VanillaPak");
            assert_eq!(a.suggested_folder_name, "HairPack");
            archive::prepare_install(
                &archive::InstallModRequest {
                    session_id: a.session_id,
                    temp_extract_dir: a.temp_extract_dir,
                    content_root: a.content_root,
                    name: a.suggested_name,
                    folder_name: a.suggested_folder_name,
                    version: a.version,
                    author: a.author,
                    lane: a.suggested_lane,
                    is_master: false,
                    archive_name: Some(a.archive_name),
                    nexus_mod_id: None,
                    nexus_file_id: None,
                    profile_id: None,
                    fomod_config: None,
                    fomod_selection: None,
                    store_variant: None,
                    keep_extract: false,
                },
                t.path(),
            ).unwrap()
        };

        let v1 = make_pakloader_zip("HairPack-v1.zip", "HairPack_P", "pak-v1");
        commit_direct(&inst, &v1, None, false).unwrap();
        let mod_dir = Path::new(&inst.ue4ss_mods_dir).join("HairPack");
        assert!(mod_dir.join("paks/HairPack_P.pak").is_file());
        assert!(!Path::new(&inst.mods_pak_dir).join("HairPack_P.pak").exists());
        // Verify inventory scan sees it as a UE4SS mod.
        let rows = list(&inst).unwrap();
        assert!(rows.iter().any(|r| r["lane"] == "UE4SS" && r["path"].as_str() == Some(mod_dir.to_str().unwrap())));

        // Add an extra user add-on PAK & custom config inside the same folder (like JBM add-ons).
        fs::write(mod_dir.join("paks/CustomAddon_P.pak"), "keep-me").unwrap();
        fs::write(mod_dir.join("config.ini"), "user-cfg").unwrap();
        let v2 = make_pakloader_zip("HairPack-v2.zip", "HairPack_P", "pak-v2");
        commit_direct(&inst, &v2, Some(&mod_dir), false).unwrap();
        assert_eq!(fs::read_to_string(mod_dir.join("paks/HairPack_P.pak")).unwrap(), "pak-v2");
        assert_eq!(
            fs::read_to_string(mod_dir.join("paks/CustomAddon_P.pak")).unwrap(),
            "keep-me",
            "Existing add-on files not in the update archive must never be wiped"
        );
        assert_eq!(fs::read_to_string(mod_dir.join("config.ini")).unwrap(), "user-cfg");
    }

    #[test]
    fn multi_pak_update_replaces_target_and_companion_paks_cleanly() {
        use crate::models::ModLane;
        use std::{fs, io::Write};
        let t = tempfile::tempdir().unwrap();
        let inst = game_detect::build_installation(GamePlatform::Steam, t.path());
        let mods_pak = Path::new(&inst.mods_pak_dir);
        fs::create_dir_all(mods_pak).unwrap();
        fs::write(mods_pak.join("JBMHair_P.pak"), "old-pak").unwrap();
        fs::write(mods_pak.join("JBMHair_P.ucas"), "old-ucas").unwrap();
        fs::write(mods_pak.join("JBMHair_P.utoc"), "old-utoc").unwrap();
        fs::write(mods_pak.join("JBMHair_P.sig"), "old-sig").unwrap();

        let zp = t.path().join("JBMHair-v2.zip");
        let mut z = zip::ZipWriter::new(fs::File::create(&zp).unwrap());
        for (name, body) in [
            ("JBMHair_P.pak", "new-pak"),
            ("JBMHair_P.ucas", "new-ucas"),
            ("JBMHair_P.utoc", "new-utoc"),
            ("JBMHairBatch6_P.pak", "batch6-pak"),
            ("JBMHairBatch6_P.ucas", "batch6-ucas"),
            ("JBMHairBatch6_P.utoc", "batch6-utoc"),
        ] {
            z.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(body.as_bytes()).unwrap();
        }
        z.finish().unwrap();
        let a = archive::inspect_archive(&zp, &t.path().join("tmp_extract"), None, None, None, None, None).unwrap();
        assert_eq!(a.suggested_lane, ModLane::VanillaPak);
        let rec = archive::prepare_install(
            &archive::InstallModRequest {
                session_id: a.session_id,
                temp_extract_dir: a.temp_extract_dir,
                content_root: a.content_root,
                name: a.suggested_name,
                folder_name: a.suggested_folder_name,
                version: a.version,
                author: a.author,
                lane: a.suggested_lane,
                is_master: false,
                archive_name: Some(a.archive_name),
                nexus_mod_id: None,
                nexus_file_id: None,
                profile_id: None,
                fomod_config: None,
                fomod_selection: None,
                store_variant: None,
                keep_extract: false,
            },
            t.path(),
        ).unwrap();

        commit_direct(&inst, &rec, Some(&mods_pak.join("JBMHair_P.pak")), false).unwrap();
        assert_eq!(fs::read_to_string(mods_pak.join("JBMHair_P.pak")).unwrap(), "new-pak");
        assert!(!mods_pak.join("JBMHair_P.sig").exists(), "Obsolete .sig companion must be removed");
        assert_eq!(fs::read_to_string(mods_pak.join("JBMHairBatch6_P.pak")).unwrap(), "batch6-pak");
    }

    #[test]
    fn direct_update_succeeds_when_new_release_omits_id_txt_but_ships_license_in_uuid_stage() {
        use crate::models::ModLane;
        use std::fs;
        let t = tempfile::tempdir().unwrap();
        let inst = game_detect::build_installation(GamePlatform::Steam, t.path());
        let ue_mods = Path::new(&inst.ue4ss_mods_dir);
        let jbm = ue_mods.join("JBM");
        fs::create_dir_all(jbm.join("dlls")).unwrap();
        fs::write(jbm.join("dlls/main.dll"), "v1 dll").unwrap();
        fs::write(jbm.join("ID.txt"), "ModID: JBM\nVersion: 1\n").unwrap();
        fs::write(jbm.join("license-jonesing4space.txt"), "Copyright Jonesing4Space").unwrap();
        fs::write(ue_mods.join("mods.txt"), "JBM : 1\r\n").unwrap();

        // Simulate prepare_install staging the v2 archive into a random UUID directory
        // with license-jonesing4space.txt and NO ID.txt.
        let stage_uuid = t.path().join("mods").join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(stage_uuid.join("dlls")).unwrap();
        fs::create_dir_all(stage_uuid.join("assets/backgrounds")).unwrap();
        fs::write(stage_uuid.join("dlls/main.dll"), "v2 dll").unwrap();
        fs::write(stage_uuid.join("assets/backgrounds/01.jpg"), "bg").unwrap();
        fs::write(
            stage_uuid.join("license-jonesing4space.txt"),
            "Copyright Jonesing4Space",
        )
        .unwrap();

        let mut m = weapon(t.path());
        m.staging_path = stage_uuid.display().to_string();
        m.lane = ModLane::Ue4ssMod;
        m.name = "JBM".into();
        m.folder_name = "JBM".into();
        m.version = "2".into();

        // Must succeed WITHOUT requiring mismatch override, update matching files, and preserve existing files!
        commit_direct(&inst, &m, Some(&jbm), false).unwrap();
        assert_eq!(fs::read_to_string(jbm.join("dlls/main.dll")).unwrap(), "v2 dll");
        assert!(jbm.join("assets/backgrounds/01.jpg").is_file());
        assert!(jbm.join("ID.txt").is_file());
    }

    #[test]
    fn direct_runeschema_addon_and_disabled_pak_keep_other_files_and_order() {
        use crate::models::ModLane;
        use std::fs;
        let t = tempfile::tempdir().unwrap();
        let inst = game_detect::build_installation(GamePlatform::Steam, t.path());
        let mut m = weapon(t.path());
        let src = t.path().join("patch");
        fs::create_dir(&src).unwrap();
        m.staging_path = src.display().to_string();
        m.lane = ModLane::RuneschemaMod;
        m.folder_name = "Colors".into();
        let rs = Path::new(&inst.ue4ss_mods_dir).join("RuneSchema/mods");
        let colors = rs.join("Colors");
        fs::create_dir_all(&colors).unwrap();
        fs::write(colors.join("item.json"), "old").unwrap();
        fs::write(src.join("item.json"), "new").unwrap();
        fs::write(rs.join("runeschema.txt"), "First : 1\nColors : 0").unwrap();
        commit_direct(&inst, &m, Some(&colors), false).unwrap();
        assert_eq!(fs::read_to_string(colors.join("item.json")).unwrap(), "new");
        assert_eq!(
            fs::read_to_string(rs.join("runeschema.txt")).unwrap(),
            "First : 1\nColors : 0"
        );
        m.lane = ModLane::VanillaPak;
        let pak = Path::new(&inst.paks_dir).join("~mods/Compass_P.pak.disabled");
        fs::create_dir_all(pak.parent().unwrap()).unwrap();
        fs::write(&pak, "old").unwrap();
        fs::write(pak.with_file_name("Compass_P.utoc.disabled"), "old utoc").unwrap();
        fs::write(src.join("Compass_P.pak"), "new").unwrap();
        assert!(commit_direct(&inst, &m, Some(&pak), false).is_err());
        assert_eq!(fs::read_to_string(&pak).unwrap(), "old");
        fs::write(src.join("Compass_P.utoc"), "new utoc").unwrap();
        commit_direct(&inst, &m, Some(&pak), false).unwrap();
        assert_eq!(fs::read_to_string(&pak).unwrap(), "new");
        assert!(!pak.with_extension("").exists());
    }

    #[test]
    fn reorder_preserves_flags_other_rows_comments_bom_and_newlines() {
        let txt = "\u{feff}A : 1 ; enabled\r\n; note\r\nRuneSchema : 1\r\nB : 0";
        let a = ["a".into(), "b".into()];
        let b = ["b".into(), "a".into()];
        assert_eq!(
            reorder_text(txt, &a, &b).unwrap(),
            "\u{feff}B : 0\r\n; note\r\nRuneSchema : 1\r\nA : 1 ; enabled"
        );
        assert!(reorder_text(txt, &a, &["a".into(), "a".into()]).is_err());
        assert!(reorder_text(txt, &b, &a).is_err());
        assert!(reorder_text(txt, &a, &["b".into(), "other".into()]).is_err());
    }

    #[test]
    fn inventory_preserves_both_loader_orders_including_loose_runeschema_entries() {
        let dir = tempfile::tempdir().unwrap();
        let ue = dir.path().join("RSDragonwilds/Binaries/Win64/ue4ss/Mods");
        let rs = ue.join("RuneSchema/mods");
        for folder in [ue.join("Zoom"), ue.join("Arrows"), rs.join("Tools")] {
            std::fs::create_dir_all(folder).unwrap();
        }
        std::fs::write(ue.join("mods.txt"), "Zoom : 1\nRuneSchema : 1\nArrows : 0").unwrap();
        std::fs::write(rs.join("Colors.jsonc"), "{}").unwrap();
        std::fs::write(rs.join("runeschema.txt"), "Tools : 1\nColors : 0").unwrap();
        let rows = list(&game_detect::build_installation(
            GamePlatform::Steam,
            dir.path(),
        ))
        .unwrap();
        let names: Vec<_> = rows.iter().map(|m| m["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["Zoom", "Arrows", "Tools", "Colors.jsonc"]);
        assert_eq!(rows[3]["position"], 1);
        assert_eq!(rows[3]["enabled"], false);
    }

    #[test]
    fn direct_launch_uses_no_profile_and_leaves_the_loader_intact() {
        let dir = tempfile::tempdir().unwrap();
        let ue = dir.path().join("RSDragonwilds/Binaries/Win64/ue4ss/Mods");
        std::fs::create_dir_all(ue.join("Test/Scripts")).unwrap();
        std::fs::write(ue.join("Test/Scripts/main.lua"), "-- text").unwrap();
        std::fs::write(ue.join("mods.txt"), "Test : 1\r\n").unwrap();
        let inst = game_detect::build_installation(GamePlatform::Steam, dir.path());
        assert!(
            matches!(backups::store_plan(&inst,false,"").unwrap(),backups::LaunchPlan::Uri{uri,..} if uri.starts_with("steam://rungameid/"))
        );
        assert_eq!(
            std::fs::read_to_string(ue.join("mods.txt")).unwrap(),
            "Test : 1\r\n"
        );
        assert!(!dir.path().join("deployment_manifest_steam.json").exists());
        let row = list(&inst).unwrap().pop().unwrap();
        server_mods::toggle_installed(dir.path(), &row, false).unwrap();
        assert_eq!(
            std::fs::read_to_string(ue.join("mods.txt")).unwrap(),
            "Test : 0\r\n"
        );
        server_mods::toggle_installed(dir.path(), &row, true).unwrap();
        assert_eq!(
            std::fs::read_to_string(ue.join("mods.txt")).unwrap(),
            "Test : 1\r\n"
        );
    }

    #[test]
    fn direct_update_handles_file_to_dir_transition_preserves_thumb_and_migrates_receipt() {
        use std::fs;
        let t = tempfile::tempdir().unwrap();
        let db = crate::db::Database::open_in_memory().unwrap();
        let inst = game_detect::build_installation(GamePlatform::Steam, t.path());
        let rs_mods = Path::new(&inst.ue4ss_mods_dir).join("RuneSchema/mods");
        let old_dir = rs_mods.join("DesertOld");
        fs::create_dir_all(old_dir.join("paks")).unwrap();
        fs::create_dir_all(old_dir.join("buildings")).unwrap();
        // Old release had a file `paks/DesertSands` that becomes a directory `paks/DesertSands/DesertSands.pak` in v0.2.2!
        fs::write(old_dir.join("mod.json"), r#"{"id":"DesertSands","name":"Desert Sands","version":"0.1.1"}"#).unwrap();
        fs::write(old_dir.join("buildings/old-pieces.json"), "{}").unwrap();
        fs::write(old_dir.join("paks/DesertSands"), "old flat file").unwrap();
        fs::write(old_dir.join("config.ini"), "user_setting=1").unwrap();
        fs::write(old_dir.join(".sync-thumb.png"), "THUMB").unwrap();
        fs::write(rs_mods.join("runeschema.txt"), "DesertOld : 1\r\n").unwrap();

        // Save initial receipt at old_dir
        let old_dummy = crate::models::ModRecord {
            id: "old".into(),
            name: "Desert Sands".into(),
            folder_name: "DesertOld".into(),
            version: "0.1.1".into(),
            author: "DotingDavid".into(),
            lane: crate::models::ModLane::RuneschemaMod,
            is_master: false,
            staging_path: old_dir.to_string_lossy().into(),
            archive_name: Some("DesertSands-0.1.1.zip".into()),
            nexus_mod_id: Some(1100),
            nexus_file_id: Some(100),
            nexus_url: None,
            endorse_status: crate::models::EndorseStatus::Unknown,
            launched_with_mod: false,
            fomod_choices_json: None,
            tags: vec![],
            installed_at: String::new(),
        };
        remember_source(
            &db,
            Path::new(&inst.ue4ss_mods_dir),
            &old_dummy,
            Some(&old_dir),
            Some(crate::mod_updates::Source {
                project: 1100,
                file: Some(100),
            }),
        );
        let old_receipt = receipt_key(&old_dir).and_then(|k| receipt(&db, &k));
        assert!(old_receipt.is_some());

        // Prepare v0.2.2 staged record with official folder name `DesertSands`
        let stage_new = t.path().join("stage_new");
        fs::create_dir_all(stage_new.join("buildings")).unwrap();
        fs::create_dir_all(stage_new.join("paks/DesertSands")).unwrap();
        fs::write(stage_new.join("mod.json"), r#"{"id":"DesertSands","name":"Desert Sands","version":"0.2.2"}"#).unwrap();
        fs::write(stage_new.join("buildings/20-pieces.jsonc"), "{}").unwrap();
        fs::write(stage_new.join("paks/DesertSands/DesertSands.pak"), "NEWPAK").unwrap();

        let new_record = crate::models::ModRecord {
            folder_name: "DesertSands".into(),
            version: "0.2.2".into(),
            staging_path: stage_new.to_string_lossy().into(),
            archive_name: Some("DesertSands-0.2.2.zip".into()),
            nexus_file_id: Some(200),
            ..old_dummy
        };

        let (_, final_path) = commit_direct(&inst, &new_record, Some(&old_dir), false).unwrap();
        let renamed = final_path.unwrap();
        assert_eq!(renamed, rs_mods.join("DesertSands"));
        assert!(!old_dir.exists());
        assert!(renamed.join("buildings/old-pieces.json").is_file());
        assert!(renamed.join("buildings/20-pieces.jsonc").is_file());
        assert_eq!(fs::read_to_string(renamed.join("paks/DesertSands/DesertSands.pak")).unwrap(), "NEWPAK");
        assert_eq!(fs::read_to_string(renamed.join("config.ini")).unwrap(), "user_setting=1");
        assert_eq!(fs::read_to_string(renamed.join(".sync-thumb.png")).unwrap(), "THUMB");
        assert_eq!(fs::read_to_string(rs_mods.join("runeschema.txt")).unwrap(), "DesertSands : 1\r\n");

        // Migrate receipt even on a manual update (source = None) and verify project 1100 is preserved!
        remember_source_with_previous(
            &db,
            Path::new(&inst.ue4ss_mods_dir),
            &new_record,
            Some(&renamed),
            None,
            old_receipt,
        );
        let mut row = serde_json::json!({"path": renamed, "identity": {"modId": "DesertSands"}});
        enrich(&db, &mut row);
        assert_eq!(row["project"], 1100);
        assert_eq!(row["version"], "0.2.2");
    }
}

#[tauri::command]
pub async fn launch_installed(state: State<'_, AppState>) -> AppResult<String> {
    perform(state, true, |inst, _| {
        backups::launch_game(backups::store_plan(inst, false, "")?, false)
    })
    .await
}
