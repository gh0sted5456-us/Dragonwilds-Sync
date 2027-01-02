//! The installed file, the download history and a pending update are distinct.
use crate::{
    archive,
    db::Database,
    game_detect, mod_identity,
    models::{GamePlatform, ModLane, ModRecord},
    runtime,
    server_install::guard,
    AppError, AppResult, AppState,
};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::Path};

/// The same provider convention as get_nexus_mod_files and download_browser_file.
/// Negative project IDs identify CurseForge and never enter the Nexus columns.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Source {
    pub project: i64,
    pub file: Option<i64>,
}

impl Source {
    pub(crate) fn from_record(m: &ModRecord) -> Option<Self> {
        if let Some(project) = m.nexus_mod_id.filter(|p| *p > 0) {
            return Some(Self {
                project,
                file: m.nexus_file_id.or_else(|| {
                    mod_identity::read(Path::new(&m.staging_path))
                        .filter(|id| id.nexus_id() == Some(project))
                        .and_then(|id| id.file_id)
                }),
            });
        }
        let marker = mod_identity::read(Path::new(&m.staging_path))?;
        let id = marker.project_id.filter(|id| *id > 0)?;
        let project = match marker.provider.as_deref()? {
            "curseforge" => -id,
            "nexus" => id,
            _ => return None,
        };
        Some(Self {
            project,
            file: marker.file_id,
        })
    }
    pub(crate) fn validate(&self, request: &archive::InstallModRequest) -> AppResult<()> {
        if matches!(self.project, 0 | i64::MIN)
            || self.file.is_some_and(|f| f <= 0)
            || (self.project > 0
                && (request.nexus_mod_id.is_some_and(|id| id != self.project)
                    || request
                        .nexus_file_id
                        .is_some_and(|id| Some(id) != self.file)))
        {
            return Err(bad("The archive does not match this provider file."));
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub id: String,
    pub installed_at: String,
    #[serde(default)]
    pub manual: bool,
    #[serde(default)]
    pub allow_mismatch: bool,
}

fn bad(message: &str) -> AppError {
    AppError::Config(message.to_owned())
}

#[tauri::command]
pub async fn mod_update_files(project: i64) -> AppResult<serde_json::Value> {
    if project > 0 {
        let mut files = crate::nexus::files_for_project(project, true).await?;
        for file in &mut files {
            file.description.clear();
        }
        return Ok(serde_json::json!({
            "url":format!("https://www.nexusmods.com/runescapedragonwilds/mods/{project}"),
            "files":files
        }));
    }
    if project == 0 || project == i64::MIN {
        return Err(bad("Invalid mod project."));
    }
    let detail = crate::curseforge::get_curseforge_mod_detail(-project).await?;
    Ok(serde_json::json!({"url":detail.page_url,"files":detail.files}))
}

#[tauri::command]
pub fn profile_mod_origin(state:tauri::State<'_, AppState>, id:String) -> AppResult<serde_json::Value> {
    let record = state.db.get_mod(&id)?;
    let source = state.db.mod_source(&record)?;
    let identity = mod_identity::read(Path::new(&record.staging_path));
    Ok(serde_json::json!({"source":source,"identity":identity}))
}

#[tauri::command]
pub async fn mod_update_info(
    state: tauri::State<'_, AppState>,
    profile_id: String,
) -> AppResult<serde_json::Value> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let mut sources = HashMap::new();
        let mut github = HashMap::new();
        for row in db.list_profile_mods(&profile_id)? {
            if let Some(marker) = mod_identity::read(Path::new(&row.mod_record.staging_path))
                .filter(|m| m.github_repo.is_some()) {
                github.insert(row.mod_id.clone(), marker);
            }
            if let Some(source) = db.mod_source(&row.mod_record)? {
                sources.insert(row.mod_id, source);
            }
        }
        Ok(serde_json::json!({"sources":sources,"github":github,"history":db.update_history(&profile_id)?}))
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

pub(crate) fn install_with_progress<F>(
    state: &AppState,
    staging: &Path,
    req: &archive::InstallModRequest,
    target: &Target,
    source: Option<Source>,
    on_progress: F,
) -> AppResult<ModRecord>
where
    F: FnMut(crate::nexus::DownloadProgressEvent),
{
    let profile = req
        .profile_id
        .as_deref()
        .ok_or_else(|| bad("Select the mod’s profile first."))?;
    let _deploy = crate::installed::acquire_lock(
        &state.deployment,
        5_000,
        "Wait for deployment to finish, then retry.",
    )?;
    let _server = state.servers.exclusive()?;
    if game_detect::is_game_running() {
        return Err(bad("Close Dragonwilds before updating a mod."));
    }
    for world in state.db.list_server_worlds()? {
        if state
            .db
            .list_profile_mods(&world.profile_id)?
            .iter()
            .any(|e| e.mod_id == target.id)
        {
            state.servers.require_stopped(&world)?;
        }
    }
    let old = state.db.get_mod(&target.id)?;
    if old.installed_at != target.installed_at
        || old.lane != req.lane
        || !state
            .db
            .list_profile_mods(profile)?
            .iter()
            .any(|e| e.mod_id == old.id)
    {
        return Err(bad(
            "The selected mod or profile changed. Check for updates again.",
        ));
    }
    let work = tempfile::tempdir_in(staging)?;
    let new = archive::prepare_install_with_progress(req, work.path(), "Profile", on_progress)?;
    apply_checked(
        &state.db,
        &state.data_dir,
        staging,
        profile,
        &old,
        &new,
        source,
        target.manual,
        target.allow_mismatch,
    )
}

// A staged file is replaced by a new file, so an existing hard link still
// points at the previous bytes. Record its verified hash as a managed copy.
// The normal deploy path can then replace it, while detecting any local edits.
fn track_links(
    old: &ModRecord,
    entries: &mut [crate::models::DeploymentRecord],
) -> AppResult<bool> {
    let mut changed = false;
    for entry in entries {
        let src = Path::new(&entry.source_path);
        if entry.mod_id.as_deref() != Some(old.id.as_str())
            || entry.link_type != "hardlink"
            || !src.starts_with(&old.staging_path)
            || !src.is_file()
            || !runtime::owns_file(entry)
        {
            continue;
        }
        entry.sha256 = Some(crate::deployer::quick_sha256(src)?);
        entry.link_type = "copy".into();
        changed = true;
    }
    Ok(changed)
}

fn prepare_deployments(
    data: &Path,
    db: &Database,
    old: &ModRecord,
    changes: &mut runtime::Changes,
) -> AppResult<Vec<(String, String, String)>> {
    let mut paths = vec![crate::deployer::manifest_path(data)];
    for platform in [
        GamePlatform::Steam,
        GamePlatform::Epic,
        GamePlatform::GamePass,
    ] {
        paths.push(crate::deployer::manifest_path_for_platform(data, platform));
    }
    for path in paths {
        if !path.is_file() {
            continue;
        }
        let mut manifest: crate::models::DeploymentManifest =
            serde_json::from_reader(std::fs::File::open(&path)?)?;
        if track_links(old, &mut manifest.entries)? {
            let file = tempfile::NamedTempFile::new_in(data)?;
            serde_json::to_writer_pretty(file.as_file(), &manifest)?;
            changes.replace_verified(file.path(), &path)?;
        }
    }
    let mut servers = Vec::new();
    for world in db.list_server_worlds()? {
        let key = format!("server-deployment:{}", world.id);
        let Some(value) = db.get_setting(&key)? else {
            continue;
        };
        let mut entries: Vec<crate::models::DeploymentRecord> = serde_json::from_str(&value)?;
        if track_links(old, &mut entries)? {
            servers.push((key, value, serde_json::to_string(&entries)?));
        }
    }
    Ok(servers)
}

#[cfg(test)]
fn apply(
    db: &Database,
    data: &Path,
    staging: &Path,
    profile: &str,
    old: &ModRecord,
    new: &ModRecord,
    source: Source,
) -> AppResult<ModRecord> {
    apply_checked(db, data, staging, profile, old, new, Some(source), false, false)
}

fn apply_checked(
    db: &Database,
    data: &Path,
    staging: &Path,
    profile: &str,
    old: &ModRecord,
    new: &ModRecord,
    source: Option<Source>,
    manual: bool,
    allow_mismatch: bool,
) -> AppResult<ModRecord> {
    let current = db.mod_source(old)?;
    if old.lane != new.lane {
        return Err(bad("Choose the same mod type."));
    }
    let source = if manual {
        if !allow_mismatch
            && current
                .zip(source)
                .is_some_and(|(old, new)| old.project != new.project)
        {
            return Err(bad("The archive belongs to another project."));
        }
        // Preserve the provider link without attributing an unknown ZIP to an old file.
        source.or_else(|| {
            current.map(|s| Source {
                project: s.project,
                file: None,
            })
        })
    } else {
        let (previous, next) = current
            .zip(source)
            .ok_or_else(|| bad("Missing update source."))?;
        if (!allow_mismatch && next.project != previous.project) || next.file.is_none() {
            return Err(bad("Select a file for the same mod and loader."));
        }
        Some(next)
    };
    let root = Path::new(&old.staging_path);
    let raw_src = Path::new(&new.staging_path);
    let installed = root
        .parent()
        .and_then(Path::parent)
        .ok_or_else(|| bad("Invalid installed mod folder."))?;
    if (installed != staging && !crate::staging::previous(db)?.iter().any(|p| p == installed))
        || root.parent() != Some(installed.join("mods").as_path())
        || !raw_src.starts_with(staging)
        || root.file_name().and_then(|n| n.to_str()) != Some(old.id.as_str())
        || !root.is_dir()
    {
        return Err(bad(
            "This mod is outside the managed staging folder. Review the installation first.",
        ));
    }
    let src_buf = crate::archive::unwrap_redundant_mod_dir(raw_src, &old.folder_name, old.lane);
    let src = src_buf.as_path();
    guard(installed.ancestors().last().unwrap(), root)?;
    if !allow_mismatch {
        if let (Some(before), Some(after)) = (
            mod_identity::read_declared_id(root),
            mod_identity::read_declared_id(src),
        ) {
            if !before.eq_ignore_ascii_case(&after) {
                return Err(bad(
                    "ID.txt identifies a different component. Choose the matching mod.",
                ));
            }
        }
    }
    if old.lane == ModLane::Ue4ssCore
        && (old.tags.contains(&"SigPack".to_string()) != new.tags.contains(&"SigPack".to_string())
            || [GamePlatform::Steam, GamePlatform::GamePass]
                .iter()
                .any(|p| runtime::compatible(old, *p) != runtime::compatible(new, *p)))
    {
        return Err(bad("Choose the matching UE4SS package and storefront."));
    }
    // Preserve the junction target and the user's settings. The existing file
    // transaction restores every changed file if verification or SQLite fails.
    let mut changes = runtime::Changes::default();
    let deployments = prepare_deployments(data, db, old, &mut changes)?;
    let mut count = 0;
    let mut has_pak = false;
    let mut incoming_files: Vec<(std::path::PathBuf, std::path::PathBuf, String)> = Vec::new();
    let mut incoming_dirs = std::collections::HashSet::<String>::new();
    for entry in walkdir::WalkDir::new(src) {
        let e = entry.map_err(|err| AppError::Other(err.to_string()))?;
        if !e.file_type().is_file() {
            continue;
        }
        let rel = e.path().strip_prefix(src).unwrap().to_path_buf();
        for anc in rel.ancestors().skip(1) {
            let s = anc.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
            if !s.is_empty() {
                incoming_dirs.insert(s);
            }
        }
        let dest = root.join(&rel);
        guard(staging, e.path())?;
        guard(installed, &dest)?;
        let leaf = e.file_name().to_string_lossy().to_ascii_lowercase();
        let skip = matches!(leaf.as_str(), "enabled.txt" | "enabled.txt.sync-off")
            || (dest.exists()
                && (leaf.ends_with(".ini")
                    || leaf.starts_with(".sync-thumb.")
                    || matches!(
                        leaf.as_str(),
                        "config.lua"
                            | "config.json"
                            | "settings.json"
                            | "settings.lua"
                            | "config.toml"
                            | "mods.txt"
                            | "runeschema.txt"
                    )));
        if !skip {
            has_pak |= leaf.ends_with(".pak");
            if !matches!(
                leaf.as_str(),
                "id.txt" | "license-jonesing4space.txt" | "dragonwilds-sync.json"
            ) {
                count += 1;
            }
            incoming_files.push((e.path().to_path_buf(), rel, leaf));
        }
    }
    if count == 0 {
        return Err(bad("The update contains no installable mod files."));
    }
    if old.lane == ModLane::VanillaPak && !has_pak {
        return Err(bad("The update does not contain a PAK file."));
    }
    // 1. Vortex/MO2-style safe update:
    //    - Preserve sibling/add-on files never owned by the previous version,
    //    - Preserve user-edited configs,
    //    - Cleanly remove ONLY obsolete files from the previous manifest whose SHA-256
    //      still matches (unmodified by the user) so renamed/versioned PAKs never duplicate!
    let incoming_rel_keys: std::collections::HashSet<String> = incoming_files
        .iter()
        .map(|(_, rel, _)| crate::install_manifest::normalize_rel(rel))
        .collect();
    if let Some(prev_mf) = crate::install_manifest::read_manifest(root) {
        for obsolete in
            crate::install_manifest::find_safe_obsolete_files(root, &prev_mf, &incoming_rel_keys)
        {
            guard(installed, &obsolete)?;
            crate::install_manifest::clear_readonly(&obsolete);
            changes.take(&obsolete)?;
        }
    }
    // Only park an existing file if an incoming subdirectory literally occupies its exact path.
    let mut colliding_files = Vec::new();
    for dir_rel in &incoming_dirs {
        let candidate = root.join(dir_rel);
        if candidate.is_file() {
            guard(installed, &candidate)?;
            crate::install_manifest::clear_readonly(&candidate);
            colliding_files.push(candidate);
        }
    }
    for old_file in colliding_files {
        changes.take(&old_file)?;
    }
    // 2. Write every incoming file with SHA-256 verification (overwriting only matching files)
    //    and update `.sync-file-manifest.json` inside the same rollback-safe transaction.
    let mut new_manifest_files: std::collections::BTreeMap<String, String> =
        std::collections::BTreeMap::new();
    for (src_path, rel, leaf) in incoming_files {
        if leaf == crate::install_manifest::MANIFEST_FILENAME {
            continue;
        }
        let dest = root.join(&rel);
        crate::install_manifest::clear_readonly(&dest);
        changes.replace_verified(&src_path, &dest)?;
        if !crate::install_manifest::is_protected_user_config(&leaf) {
            if let Ok(digest) = crate::server_install::hash(&dest) {
                new_manifest_files.insert(
                    crate::install_manifest::normalize_rel(&rel),
                    hex::encode(digest),
                );
            }
        }
    }
    if !new_manifest_files.is_empty() {
        let mf_dest = root.join(crate::install_manifest::MANIFEST_FILENAME);
        guard(installed, &mf_dest)?;
        if let Ok(tmp_mf) =
            crate::install_manifest::write_manifest_temp(staging, new_manifest_files)
        {
            let _ = changes.replace_verified(&tmp_mf, &mf_dest);
            let _ = std::fs::remove_file(&tmp_mf);
        }
    }
    db.record_mod_update(old, new, profile, source.as_ref(), &deployments, allow_mismatch)?;
    changes.commit();
    db.get_mod(&old.id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::EndorseStatus;
    use std::fs;

    #[test]
    fn update_of_linked_pak_can_be_deployed_again_and_detect_local_edits() {
        use crate::{deployer, game_detect::build_installation};
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let db = Database::open_in_memory().unwrap();
        let profile = db.get_active_profile().unwrap().id;
        let game = root.join("Steam");
        fs::create_dir_all(game.join("RSDragonwilds/Binaries/Win64")).unwrap();
        let installation = build_installation(GamePlatform::Steam, &game);
        let mut old = staged(root, "tool", "1", 3);
        let mut new = staged(root, "next", "2", 7);
        for record in [&mut old, &mut new] {
            record.lane = ModLane::VanillaPak;
            fs::write(
                Path::new(&record.staging_path).join("Compass.pak"),
                &record.version,
            )
            .unwrap();
        }
        db.insert_mod(&old, Some(&profile)).unwrap();
        let deploy = || deployer::deploy_profile(&db, root, &installation, &profile, true);
        let installed = Path::new(&installation.mods_pak_dir).join("000_Compass_P.pak");
        assert!(deploy().unwrap().hardlinks_created > 0);
        let source = Source {
            project: 44,
            file: Some(7),
        };
        assert!(apply(&db, root, root, "missing", &old, &new, source).is_err());
        assert_eq!(fs::read_to_string(&installed).unwrap(), "1");
        assert!(same_file::is_same_file(&installed, root.join("mods/tool/Compass.pak")).unwrap());
        let current = apply(&db, root, root, &profile, &old, &new, source).unwrap();
        assert_eq!(fs::read_to_string(&installed).unwrap(), "1");
        deploy().unwrap();
        assert_eq!(fs::read_to_string(&installed).unwrap(), "2");
        new.version = "3".into();
        new.installed_at = "newer".into();
        fs::write(root.join("mods/next/Compass.pak"), "3").unwrap();
        apply(
            &db,
            root,
            root,
            &profile,
            &current,
            &new,
            Source {
                project: 44,
                file: Some(8),
            },
        )
        .unwrap();
        fs::write(&installed, "external").unwrap();
        assert!(deploy().is_err());
        assert_eq!(fs::read_to_string(&installed).unwrap(), "external");
    }

    fn staged(root: &Path, id: &str, version: &str, file: i64) -> ModRecord {
        let path = root.join("mods").join(id);
        fs::create_dir_all(path.join("Scripts")).unwrap();
        fs::write(path.join("Scripts/main.lua"), version).unwrap();
        fs::write(path.join("config.ini"), version).unwrap();
        ModRecord {
            id: id.into(),
            name: id.into(),
            folder_name: id.into(),
            version: version.into(),
            author: "test".into(),
            lane: ModLane::Ue4ssMod,
            is_master: false,
            staging_path: path.to_string_lossy().into(),
            archive_name: Some(format!("pack-{version}.zip")),
            nexus_mod_id: Some(44),
            nexus_file_id: Some(file),
            nexus_url: None,
            endorse_status: EndorseStatus::Endorsed,
            launched_with_mod: true,
            fomod_choices_json: None,
            tags: vec!["Combat".into()],
            installed_at: format!("2026-10-{file:02}"),
        }
    }
    #[test]
    fn local_update_without_provider_retains_profile_and_logs_once() {
        let t = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let profile = db.get_active_profile().unwrap().id;
        let mut old = staged(t.path(), "tool", "1", 3);
        let mut new = staged(t.path(), "next", "2", 7);
        for item in [&mut old, &mut new] {
            item.nexus_mod_id = None;
            item.nexus_file_id = None;
        }
        db.insert_mod(&old, Some(&profile)).unwrap();
        let apply_local =
            || apply_checked(&db, t.path(), t.path(), &profile, &old, &new, None, true, false);
        let updated = apply_local().unwrap();
        assert_eq!(updated.id, old.id);
        assert_eq!(updated.version, "2");
        assert!(db.mod_source(&updated).unwrap().is_none());
        assert!(apply_local().is_err());
        assert_eq!(db.update_history(&profile).unwrap().len(), 1);
        assert_eq!(db.list_profile_mods(&profile).unwrap().len(), 1);
    }
    #[test]
    fn updates_previous_staging_in_place_only_for_known_roots() {
        let t = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let profile = db.get_active_profile().unwrap().id;
        let previous = t.path().join("first");
        let next = t.path().join("second");
        let old = staged(&previous, "tool", "1", 1);
        db.insert_mod(&old, Some(&profile)).unwrap();
        let new = staged(&next.join("temporary"), "new", "2", 2);
        let update = || {
            apply(
                &db,
                t.path(),
                &next,
                &profile,
                &old,
                &new,
                Source {
                    project: 44,
                    file: Some(2),
                },
            )
        };
        assert!(update().is_err());
        crate::staging::prepare(
            &db,
            t.path(),
            previous.to_str().unwrap(),
            next.to_str().unwrap(),
            "",
            &[],
        )
        .unwrap();
        assert_eq!(update().unwrap().staging_path, old.staging_path);
        assert_eq!(
            fs::read_to_string(previous.join("mods/tool/Scripts/main.lua")).unwrap(),
            "2"
        );
    }

    #[test]
    fn installed_file_and_history_survive_reopen_without_duplicating_rows() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let dbfile = root.join("updates.sqlite");
        let db = Database::open(&dbfile).unwrap();
        let profile = db.get_active_profile().unwrap().id;
        let old = staged(root, "tool", "1.2", 3);
        let mut new = staged(root, "new", "1.10", 7);
        new.tags.clear();
        let source = Source {
            project: 44,
            file: Some(7),
        };
        db.insert_mod(&old, Some(&profile)).unwrap();
        db.set_profile_mod_enabled(&profile, &old.id, false)
            .unwrap();
        let order = db.list_profile_mods(&profile).unwrap()[0].sort_order;
        db.record_nexus_download(44, Some(7)).unwrap();
        assert_eq!(db.mod_source(&old).unwrap().unwrap().file, Some(3));
        assert!(db.update_history(&profile).unwrap().is_empty());
        let current = apply(&db, root, root, &profile, &old, &new, source).unwrap();
        assert_eq!(current.id, old.id);
        assert_eq!(current.tags, old.tags);
        assert_eq!(current.folder_name, old.folder_name);
        assert_eq!(current.nexus_file_id, Some(7));
        assert_eq!(
            fs::read_to_string(root.join("mods/tool/Scripts/main.lua")).unwrap(),
            "1.10"
        );
        assert_eq!(
            fs::read_to_string(root.join("mods/tool/config.ini")).unwrap(),
            "1.2"
        );
        // A different project must still be rejected unless explicitly confirmed.
        assert!(apply(
            &db,
            root,
            root,
            &profile,
            &current,
            &new,
            Source {
                project: source.project + 1,
                file: Some(8),
            },
        )
        .is_err());
        drop(db);
        let db = Database::open(&dbfile).unwrap();
        let rows = db.list_profile_mods(&profile).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(!rows[0].enabled);
        assert_eq!(rows[0].sort_order, order);
        assert_eq!(db.mod_source(&rows[0].mod_record).unwrap(), Some(source));
        let history = db.update_history(&profile).unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0]["before"], "1.2");
        assert_eq!(history[0]["after"], "1.10");
    }
    #[test]
    fn failed_commit_rolls_back_files_and_does_not_acknowledge_update() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let db = Database::open_in_memory().unwrap();
        let profile = db.get_active_profile().unwrap().id;
        let mut old = staged(root, "tool", "1", 3);
        old.nexus_mod_id = None;
        old.nexus_file_id = None;
        fs::write(
            root.join("mods/tool/ID.txt"),
            "ModId: Test\nProvider: CurseForge\nProjectID: 90\nFileID: 3",
        )
        .unwrap();
        let new = staged(root, "new", "2", 7);
        db.insert_mod(&old, Some(&profile)).unwrap();
        let source = Source {
            project: -90,
            file: Some(7),
        };
        assert!(apply(&db, root, root, "wrong-profile", &old, &new, source).is_err());
        assert_eq!(
            fs::read_to_string(root.join("mods/tool/Scripts/main.lua")).unwrap(),
            "1"
        );
        assert_eq!(db.mod_source(&old).unwrap().unwrap().file, Some(3));
        assert!(db.update_history(&profile).unwrap().is_empty());
        assert!(apply(
            &db,
            root,
            root,
            &profile,
            &old,
            &new,
            Source {
                project: 90,
                file: Some(7)
            }
        )
        .is_err());
        fs::write(root.join("mods/new/ID.txt"), "ModId: Different").unwrap();
        assert!(apply(&db, root, root, &profile, &old, &new, source).is_err());
        fs::write(root.join("mods/new/ID.txt"), "ModId: Test").unwrap();
        let current = apply(&db, root, root, &profile, &old, &new, source).unwrap();
        assert_eq!(db.mod_source(&current).unwrap(), Some(source));
        assert!(current.nexus_file_id.is_none());
    }

    #[test]
    fn profile_update_updates_matching_files_preserves_addons_thumbnails_and_leaves_no_tmp_files() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let db = Database::open_in_memory().unwrap();
        let profile = db.get_active_profile().unwrap().id;
        let old = staged(root, "tool", "1.0", 3);
        let old_dir = Path::new(&old.staging_path);
        fs::create_dir_all(old_dir.join("paks")).unwrap();
        fs::write(old_dir.join("paks/ExtraAddon_P.pak"), "keep-addon").unwrap();
        fs::write(old_dir.join(".sync-thumb.png"), "PNGDATA").unwrap();
        db.insert_mod(&old, Some(&profile)).unwrap();

        let new = staged(root, "next", "2.0", 7);
        fs::write(Path::new(&new.staging_path).join("fresh.json"), "new").unwrap();
        let source = Source {
            project: 44,
            file: Some(7),
        };
        apply(&db, root, root, &profile, &old, &new, source).unwrap();

        assert_eq!(fs::read_to_string(old_dir.join("paks/ExtraAddon_P.pak")).unwrap(), "keep-addon");
        assert!(old_dir.join("fresh.json").is_file());
        assert_eq!(fs::read_to_string(old_dir.join("Scripts/main.lua")).unwrap(), "2.0");
        assert_eq!(fs::read_to_string(old_dir.join("config.ini")).unwrap(), "1.0");
        assert_eq!(fs::read_to_string(old_dir.join(".sync-thumb.png")).unwrap(), "PNGDATA");
        // Verify zero leftover .sync-*.tmp files inside staged root
        let tmp_leftovers: Vec<_> = walkdir::WalkDir::new(old_dir)
            .into_iter()
            .flatten()
            .filter(|e| {
                let n = e.file_name().to_string_lossy();
                n.starts_with(".sync-") && n.ends_with(".tmp")
            })
            .collect();
        assert!(tmp_leftovers.is_empty());
    }

    #[test]
    fn profile_update_succeeds_for_license_only_mods_staged_under_distinct_uuids() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let db = Database::open_in_memory().unwrap();
        let profile = db.get_active_profile().unwrap().id;

        let old_id = uuid::Uuid::new_v4().to_string();
        let new_id = uuid::Uuid::new_v4().to_string();
        let old = staged(root, &old_id, "1.0", 3);
        let old_dir = Path::new(&old.staging_path);
        fs::write(old_dir.join("ID.txt"), "ModID: JBM\nVersion: 1.0\n").unwrap();
        fs::write(old_dir.join("license-jonesing4space.txt"), "Copyright Jonesing4Space").unwrap();
        db.insert_mod(&old, Some(&profile)).unwrap();

        let new = staged(root, &new_id, "2.0", 7);
        let new_dir = Path::new(&new.staging_path);
        // New archive has license-jonesing4space.txt and NO ID.txt
        fs::write(new_dir.join("license-jonesing4space.txt"), "Copyright Jonesing4Space").unwrap();

        let source = Source {
            project: 44,
            file: Some(7),
        };
        apply(&db, root, root, &profile, &old, &new, source).unwrap();
        assert_eq!(fs::read_to_string(old_dir.join("Scripts/main.lua")).unwrap(), "2.0");
        assert!(old_dir.join("ID.txt").is_file(), "Existing files not in the update archive must stay intact");
    }
}
