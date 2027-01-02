//! Change a library mod and its live deployments under one rollback boundary.
use crate::DeploySummary;
use crate::{
    db::Database,
    deployer, game_detect,
    models::*,
    runtime::{self, Changes},
    server_host::ServerManager,
    server_install::guard,
    server_mods, AppError, AppResult, AppState,
};
use std::{
    fs,
    path::{Path, PathBuf},
};
fn bad(text: impl Into<String>) -> AppError {
    AppError::Config(text.into())
}

pub(crate) async fn edit(
    state: &AppState,
    profile: Option<String>,
    id: String,
    on: Option<bool>,
) -> AppResult<()> {
    let db = state.db.clone();
    let data = state.data_dir.clone();
    let servers = state.servers.clone();
    let lock = state.deployment.clone();
    let settings = state.get_settings()?;
    tokio::task::spawn_blocking(move || {
        let _lock = crate::installed::acquire_lock(
            &lock,
            5_000,
            "Wait for the game folder operation to finish, then retry.",
        )?;
        let _server = servers.exclusive()?;
        let m = db.get_mod(&id)?;
        if let Some(pid) = profile.as_deref() {
            db.get_profile(pid)?;
        }
        change(&db, &data, &settings, &servers, &m, profile.as_deref(), on, game_detect::is_game_running)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub(crate) async fn remove_profile_mod(
    state: tauri::State<'_, AppState>,
    profile_id: String,
    mod_id: String,
) -> AppResult<()> {
    edit(&state, Some(profile_id), mod_id, None).await
}

// Earlier As installed toggles renamed deployed PAKs without updating the
// profile manifest. Only accept a renamed file with matching bytes or file ID.
fn recover_disabled_pak(r: &mut DeploymentRecord, root: &Path) -> AppResult<()> {
    if r.lane != Some(ModLane::VanillaPak) || !matches!(r.link_type.as_str(), "hardlink" | "copy") {
        return Ok(());
    }
    let old = Path::new(&r.target_path);
    guard(root, old)?;
    if old.try_exists()? || r.target_path.to_lowercase().ends_with(".disabled") {
        return Ok(());
    }
    let mut renamed = r.clone();
    renamed.target_path.push_str(".disabled");
    let off = Path::new(&renamed.target_path);
    guard(root, off)?;
    if off.try_exists()?
        && (r.link_type == "hardlink" && Path::new(&r.source_path).is_file()
            || r.link_type == "copy" && r.sha256.is_some())
        && runtime::owns_file(&renamed)
    {
        *r = renamed;
    }
    Ok(())
}

// Never infer a profile's ownership from the displayed name alone. An
// independent installation may use the same folder as a library mod.
pub(crate) fn annotate(
    db: &Database,
    profile: &str,
    entries: &[DeploymentRecord],
    inst: &GameInstallation,
    world: Option<&ServerWorldRecord>,
    rows: &mut Vec<serde_json::Value>,
) -> AppResult<()> {
    if !db.list_profiles()?.iter().any(|p| p.id == profile) {
        return Ok(());
    }
    if entries
        .iter()
        .any(|r| !Path::new(&r.target_path).starts_with(&inst.root_path))
    {
        return Ok(());
    }
    let local = world
        .map(|w| server_mods::local(db, w))
        .transpose()?
        .unwrap_or_default();
    for e in runtime::profile_entries(db, profile, inst.platform, world.is_some())? {
        let m = e.mod_record;
        if server_mods::local_mod(&local, &m) {
            continue;
        }
        let lane = match m.lane {
            ModLane::Ue4ssMod => "UE4SS",
            ModLane::RuneschemaMod => "RuneSchema",
            ModLane::VanillaPak => "PAK",
            _ => continue,
        };
        let mut found = false;
        for r in entries
            .iter()
            .filter(|r| r.mod_id.as_deref() == Some(&m.id))
        {
            let mut recovered = r.clone();
            recover_disabled_pak(&mut recovered, Path::new(&inst.root_path))?;
            let r = &recovered;
            let dst = Path::new(&r.target_path);
            let Some(row) = rows
                .iter_mut()
                .find(|x| x["path"].as_str().map(Path::new) == Some(dst))
            else {
                continue;
            };
            let src = Path::new(&r.source_path);
            if row["protected"] == true || !src.starts_with(&m.staging_path) {
                continue;
            }
            if runtime::same_link(src, dst) || (src.is_file() && runtime::owns_file(r)) {
                row["managedId"] = m.id.clone().into();
                row["managedProfile"] = profile.into();
                row["master"] = m.is_master.into();
                found = true;
            }
        }
        if found || e.enabled || !Path::new(&m.staging_path).is_dir() {
            continue;
        }
        let base = if lane == "UE4SS" {
            &inst.ue4ss_mods_dir
        } else {
            &inst.runeschema_mods_dir
        };
        if lane != "PAK" && Path::new(base).join(&m.folder_name).exists() {
            continue;
        }
        rows.push(serde_json::json!({"name":m.name,"lane":lane,"version":m.version,"path":m.staging_path,
            "managedId":m.id,"managedProfile":profile,"master":m.is_master,"stagedOnly":true,"linked":true,"enabled":false}));
    }
    Ok(())
}

fn validate_stage(db: &Database, staging: &Path, m: &ModRecord) -> AppResult<()> {
    let p = Path::new(&m.staging_path);
    let roots = crate::staging::previous(db)?;
    if !p.is_absolute()
        || m.id.is_empty()
        || matches!(m.id.as_str(), "." | "..")
        || m.id.contains(['/', '\\', ':'])
        || !std::iter::once(staging)
            .chain(roots.iter().map(PathBuf::as_path))
            .any(|r| {
                p == r.join("mods").join(&m.id)
                    || (p.parent() == Some(r.join("synced").as_path())
                        && m.tags.iter().any(|s| s == "Synced")
                        && p.file_name()
                            .is_some_and(|s| s.to_string_lossy().starts_with("unit-")))
            })
    {
        return Err(bad(
            "This mod is outside Sync’s managed staging folders. No files were changed.",
        ));
    }
    guard(p.ancestors().last().unwrap(), p)?;
    if db.list_all_mods()?.iter().any(|other| {
        other.id != m.id
            && (other.staging_path.eq_ignore_ascii_case(&m.staging_path)
                || Path::new(&other.staging_path).starts_with(p))
    }) {
        return Err(bad("Another library entry shares this staging folder. Resolve the duplicate before changing it."));
    }
    if !p.parent().unwrap().is_dir() {
        return Err(bad("The staging drive or folder is unavailable."));
    }
    if p.try_exists()? {
        if !p.is_dir() {
            return Err(bad("Expected a staging directory."));
        }
        for e in walkdir::WalkDir::new(p).follow_root_links(false) {
            let e = e.map_err(|e| bad(e.to_string()))?;
            guard(p, e.path())?;
        }
    }
    Ok(())
}

fn list_key(m: &ModRecord) -> Option<(&str, &str)> {
    match m.lane {
        ModLane::Ue4ssMod => Some(("mods.txt", &m.folder_name)),
        ModLane::RuneschemaCore => Some(("mods.txt", "RuneSchema")),
        ModLane::RuneschemaMod => Some(("RuneSchema/mods/runeschema.txt", &m.folder_name)),
        _ => None,
    }
}
fn relevant(entries: &[DeploymentRecord], m: &ModRecord, member: bool, on: Option<bool>) -> bool {
    entries.iter().any(|r| r.mod_id.as_deref() == Some(&m.id))
        || member
            && (on == Some(true)
                || list_key(m).is_some_and(|(file, name)| {
                    entries.iter().any(|r| {
                        r.link_type == "generated"
                            && Path::new(&r.target_path).ends_with(file)
                            && (file != "mods.txt" || r.lane == Some(ModLane::Ue4ssCore))
                            && r.loader
                                .as_ref()
                                .is_some_and(|l| l.rows.contains(&name.to_lowercase()))
                    })
                }))
}

fn save_bytes(tx: &mut Changes, path: &Path, bytes: &[u8]) -> AppResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| bad("Invalid deployment path."))?;
    let temp = tempfile::NamedTempFile::new_in(parent)?;
    fs::write(temp.path(), bytes)?;
    tx.replace_verified(temp.path(), path)
}

#[allow(clippy::too_many_arguments)]
fn reconcile(
    db: &Database,
    m: &ModRecord,
    on: Option<bool>,
    profile: &str,
    inst: &GameInstallation,
    world: Option<&ServerWorldRecord>,
    entries: &mut Vec<DeploymentRecord>,
    tx: &mut Changes,
) -> AppResult<()> {
    let root = Path::new(&inst.root_path);
    let bin = Path::new(&inst.binaries_dir);
    let paks = Path::new(&inst.mods_pak_dir);
    let mods = bin.join("ue4ss/Mods");
    if !root.is_absolute() || !bin.is_dir() {
        return Err(bad(
            "A deployed installation is unavailable. Check its game folder.",
        ));
    }
    if entries
        .iter()
        .any(|r| !Path::new(&r.target_path).starts_with(root))
    {
        return Err(bad("The installation path changed. Review the deployed folder before editing this profile."));
    }
    let (mut mine, mut rest): (Vec<_>, Vec<_>) = std::mem::take(entries)
        .into_iter()
        .partition(|r| r.mod_id.as_deref() == Some(&m.id));
    for r in &mut mine {
        recover_disabled_pak(r, root)?;
        let dst = Path::new(&r.target_path);
        let src = Path::new(&r.source_path);
        if !(dst.starts_with(bin) || dst.starts_with(paks))
            || !src.starts_with(&m.staging_path)
            || r.lane != Some(m.lane)
        {
            return Err(bad(format!(
                "Deployment location changed. Review {} before editing this mod.",
                dst.display()
            )));
        }
        guard(root, dst.parent().ok_or_else(|| bad("Invalid mod path."))?)?;
        if r.link_type != "junction" {
            guard(root, dst)?;
        }
        if dst.try_exists()? || deployer::is_dir_link(dst) {
            let owned = match r.link_type.as_str() {
                "junction" => runtime::same_link(src, dst),
                "hardlink" => src.is_file() && runtime::owns_file(r),
                "copy" => r.sha256.is_some() && runtime::owns_file(r),
                _ => false,
            };
            if !owned {
                return Err(bad(format!(
                    "{} was replaced outside Sync. Review that copy first.",
                    dst.display()
                )));
            }
        }
    }
    let mut summary = DeploySummary::default();
    let plan = if on == Some(true) {
        runtime::build_selected(
            db,
            profile,
            inst.platform,
            bin,
            paks,
            world,
            &mut summary,
            Some(m),
        )?
    } else {
        runtime::Plan::default()
    };
    let next = plan.apply_in(root, mine, &mut summary, tx)?;
    if on == Some(true) && next.is_empty() {
        return Err(bad(
            "A local copy occupies this location. Manage it from the installed mod list.",
        ));
    }
    rest.extend(next);
    if let Some((file, name)) = list_key(m) {
        let list = mods.join(file);
        guard(root, &list)?;
        let schema = m.lane == ModLane::RuneschemaMod;
        let dir = list.parent().unwrap();
        if name.is_empty()
            || name.starts_with([';', '#'])
            || name.contains(['/', '\\', ':', '\r', '\n'])
            || name.trim() != name
            || matches!(name, "." | "..")
        {
            return Err(bad("Invalid mod folder name."));
        }
        if on != Some(true) && m.lane != ModLane::RuneschemaCore && dir.join(name).try_exists()? {
            return Err(bad(
                "A different mod uses this folder. Review the installed copy first.",
            ));
        }
        if schema
            && ["json", "jsonc"]
                .iter()
                .any(|ext| dir.join(format!("{name}.{ext}")).is_file())
        {
            return Err(bad(
                "A loose RuneSchema file uses the same name. Resolve the duplicate first.",
            ));
        }
        let current = if list.try_exists()? {
            Some(fs::read_to_string(&list)?)
        } else {
            None
        };
        let text = server_mods::loader(current.as_deref().unwrap_or_default(), name, on, schema)?;
        let index = rest.iter().position(|r| Path::new(&r.target_path) == list);
        if index.is_none() && on.is_some() {
            rest.push(DeploymentRecord {
                source_path: String::new(),
                target_path: list.to_string_lossy().into(),
                mod_id: None,
                mod_name: Some(file.into()),
                lane: Some(if schema {
                    ModLane::RuneschemaCore
                } else {
                    ModLane::Ue4ssCore
                }),
                sha256: None,
                link_type: "generated".into(),
                loader: Some(LoaderState {
                    original: current.clone(),
                    rendered: current.clone().unwrap_or_default(),
                    rows: vec![],
                }),
            });
        }
        if let Some(row) = rest.iter_mut().find(|r| Path::new(&r.target_path) == list) {
            let loader = row
                .loader
                .as_mut()
                .ok_or_else(|| bad("Deploy this profile again to refresh the loader list."))?;
            // Leave the last rendered snapshot intact if there are outside edits.
            // merge_order then adopts those edits on the next normal deployment.
            if current.as_deref().unwrap_or_default() == loader.rendered {
                loader.rendered = text.clone();
            }
            loader.rows.retain(|n| !n.eq_ignore_ascii_case(name));
            if on.is_some() {
                loader.rows.push(name.to_lowercase());
            } else if let Some(base) = &loader.original {
                loader.original = Some(server_mods::loader(base, name, None, schema)?);
            }
        }
        if text != current.unwrap_or_default() {
            save_bytes(tx, &list, text.as_bytes())?;
        }
    }
    *entries = rest;
    Ok(())
}

fn change(
    db: &Database,
    data: &Path,
    settings: &AppSettings,
    servers: &ServerManager,
    m: &ModRecord,
    profile: Option<&str>,
    on: Option<bool>,
    game_running: fn() -> bool,
) -> AppResult<()> {
    let owners = db.mod_owners(&m.id)?;
    // Uninstall from one profile releases the package only on last use.
    // Check ownership again inside the write transaction to cover concurrent imports.
    let last_owner = if let (Some(pid), None) = (profile, on) {
        if m.is_master {
            return Err(bad(
                "Disable this master here or delete it from the library.",
            ));
        }
        if !owners.iter().any(|id| id == pid) {
            return Err(bad("This mod is no longer in that profile."));
        }
        (owners.len() == 1).then_some(pid)
    } else {
        None
    };
    let profile = if last_owner.is_some() { None } else { profile };
    validate_stage(db, Path::new(&settings.staging_dir), m)?;
    let staged = Path::new(&m.staging_path);
    let mut tx = Changes::default();
    let mut server_updates = vec![];
    let mut paths = vec![deployer::manifest_path(data)];
    for platform in [
        GamePlatform::Steam,
        GamePlatform::Epic,
        GamePlatform::GamePass,
    ] {
        paths.push(deployer::manifest_path_for_platform(data, platform));
    }
    let member = |id: &str| profile == Some(id) || owners.iter().any(|p| p == id);
    for path in paths {
        if !path.try_exists()? {
            continue;
        }
        guard(data, &path)?;
        let bytes = fs::read(&path)?;
        let mut mf: DeploymentManifest = serde_json::from_slice(&bytes)?;
        if profile.is_some_and(|id| id != mf.profile_id)
            || !relevant(&mf.entries, m, member(&mf.profile_id), on)
        {
            continue;
        }
        if game_running() {
            return Err(AppError::GameRunning);
        }
        let mut cfg = settings.clone();
        cfg.active_platform = mf.platform;
        let inst = game_detect::active_installation(&cfg)?;
        reconcile(
            db,
            m,
            on,
            &mf.profile_id,
            &inst,
            None,
            &mut mf.entries,
            &mut tx,
        )?;
        if fs::read(&path)? != bytes {
            return Err(bad("Deployment changed. Refresh and retry."));
        }
        save_bytes(&mut tx, &path, &serde_json::to_vec_pretty(&mf)?)?;
    }
    for w in db.list_server_worlds()? {
        if profile.is_some_and(|p| p != w.profile_id) {
            continue;
        }
        let key = format!("server-deployment:{}", w.id);
        let Some(value) = db.get_setting(&key)? else {
            continue;
        };
        let mut entries: Vec<DeploymentRecord> = serde_json::from_str(&value)?;
        if !relevant(&entries, m, member(&w.profile_id), on) {
            continue;
        }
        servers.require_stopped(&w)?;
        let root = Path::new(&w.install_dir);
        let mut inst = game_detect::build_installation(GamePlatform::Steam, root);
        inst.root_path = w.install_dir.clone();
        reconcile(
            db,
            m,
            on,
            &w.profile_id,
            &inst,
            Some(&w),
            &mut entries,
            &mut tx,
        )?;
        server_updates.push((key, value, serde_json::to_string(&entries)?));
    }
    // Keep the original intact until SQLite accepts every deployment update.
    let parked = if profile.is_none() && staged.try_exists()? {
        let dir = tempfile::Builder::new()
            .prefix(".sync-remove-")
            .tempdir_in(staged.parent().unwrap())?;
        fs::rename(staged, dir.path().join("payload"))?;
        Some(dir)
    } else {
        None
    };
    if let Err(e) = db.commit_mod_edit(m, profile, on, last_owner, &server_updates) {
        if let Some(dir) = parked {
            if fs::rename(dir.path().join("payload"), staged).is_err() {
                return Err(bad(format!(
                    "Could not restore staging. Files retained at {}. {e}",
                    dir.keep().display()
                )));
            }
        }
        return Err(e);
    }
    tx.commit();
    if profile.is_none() {
        crate::fingerprint::forget(data, m);
    }
    if let Some(dir) = parked {
        let path = dir.path().to_owned();
        dir.close().map_err(|e| {
            bad(format!(
                "Removed the mod, but Windows could not clean up {}: {e}",
                path.display()
            ))
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture {
        dir: tempfile::TempDir,
        db: Database,
        settings: AppSettings,
        profile: String,
        game: GameInstallation,
    }
    impl Fixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path();
            let db = Database::open_in_memory().unwrap();
            let profile = db.get_active_profile().unwrap().id;
            let game = game_detect::build_installation(GamePlatform::Steam, &root.join("Steam"));
            fs::create_dir_all(&game.binaries_dir).unwrap();
            let settings = AppSettings {
                setup_pending: false,
                active_platform: game.platform,
                steam_root_override: Some(game.root_path.clone()),
                epic_root_override: None,
                gamepass_root_override: Some(root.join("Xbox").display().to_string()),
                staging_dir: root.join("stage").display().to_string(),
                backups_dir: String::new(),
                auto_backup_saves_on_switch: false,
                nexus_api_key_configured: false,
                curseforge_api_key_configured: false,
                nxm_registered: false,
                curseforge_handler_registered: false,
                sync_port: 4318,
                lan_discovery_enabled: false,
            };
            Self {
                dir,
                db,
                settings,
                profile,
                game,
            }
        }
        fn add(&self, id: &str, lane: ModLane) -> ModRecord {
            let stage = Path::new(&self.settings.staging_dir).join("mods").join(id);
            let files: &[&str] = match lane {
                ModLane::Ue4ssMod => &["enabled.txt", "Scripts/main.lua"],
                ModLane::RuneschemaMod => &["example.json"],
                _ => &["Stuff.pak", "Stuff.utoc", "Stuff.ucas", "Stuff.sig"],
            };
            for file in files {
                let path = stage.join(file);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, "fixture").unwrap();
            }
            let m = ModRecord {
                id: id.into(),
                name: id.into(),
                folder_name: id.into(),
                version: "1".into(),
                author: String::new(),
                lane,
                is_master: false,
                staging_path: stage.display().to_string(),
                archive_name: None,
                nexus_mod_id: None,
                nexus_file_id: None,
                nexus_url: None,
                endorse_status: EndorseStatus::Unknown,
                launched_with_mod: false,
                fomod_choices_json: None,
                tags: vec![],
                installed_at: "now".into(),
            };
            self.db.insert_mod(&m, Some(&self.profile)).unwrap();
            m
        }
        fn deploy(&self, game: &GameInstallation) {
            let detected =
                game_detect::build_installation(game.platform, Path::new(&game.root_path));
            deployer::deploy_profile(&self.db, self.dir.path(), &detected, &self.profile, true)
                .unwrap();
        }
        fn edit(&self, m: &ModRecord, profile: Option<&str>, on: Option<bool>) -> AppResult<()> {
            change(
                &self.db,
                self.dir.path(),
                &self.settings,
                &ServerManager::default(),
                m,
                profile,
                on,
                || false, // Only this fixture’s private install is being edited.
            )
        }
        fn inventory(&self) -> Vec<serde_json::Value> {
            let mf = deployer::read_manifest_for_platform(self.dir.path(), self.game.platform)
                .unwrap()
                .unwrap();
            let mut rows = crate::profile_scan::inventory_paths(
                Path::new(&self.game.ue4ss_mods_dir),
                Path::new(&self.game.paks_dir),
            )
            .unwrap();
            annotate(
                &self.db,
                &self.profile,
                &mf.entries,
                &self.game,
                None,
                &mut rows,
            )
            .unwrap();
            rows
        }
    }

    #[test]
    fn deployed_mod_edits_still_respect_a_running_game() {
        let f = Fixture::new();
        let m = f.add("LiveLua", ModLane::Ue4ssMod);
        f.deploy(&f.game);
        let result = change(&f.db, f.dir.path(), &f.settings, &ServerManager::default(),
            &m, Some(&f.profile), Some(false), || true);
        assert!(matches!(result, Err(AppError::GameRunning)));
        assert!(f.inventory().iter().any(|row| row["enabled"] == true));
    }

    #[test]
    fn disable_enable_uninstall_and_redeploy_across_stores() {
        let f = Fixture::new();
        let xbox =
            game_detect::build_installation(GamePlatform::GamePass, &f.dir.path().join("Xbox"));
        fs::create_dir_all(&xbox.binaries_dir).unwrap();
        let a = f.add("LiveLua", ModLane::Ue4ssMod);
        let b = f.add("AA_Colors", ModLane::RuneschemaMod);
        let c = f.add("Stuff", ModLane::VanillaPak);
        f.deploy(&f.game);
        f.deploy(&xbox);
        assert_eq!(
            f.inventory()
                .iter()
                .filter(|r| r["managedId"].is_string())
                .count(),
            3
        );
        let pending = f.add("Pending", ModLane::Ue4ssMod);
        for m in [&a, &b, &c] {
            f.edit(m, Some(&f.profile), Some(false)).unwrap();
            assert!(Path::new(&m.staging_path).exists());
        }
        for g in [&f.game, &xbox] {
            assert!(!deployer::is_dir_link(
                &Path::new(&g.ue4ss_mods_dir).join("LiveLua")
            ));
            assert!(!Path::new(&g.runeschema_mods_dir).join("AA_Colors").exists());
            assert!(
                fs::read_to_string(Path::new(&g.runeschema_mods_dir).join("runeschema.txt"))
                    .unwrap()
                    .contains("AA_Colors : 0")
            );
            assert_eq!(fs::read_dir(&g.mods_pak_dir).unwrap().count(), 0);
        }
        assert_eq!(
            f.inventory()
                .iter()
                .filter(|r| r["stagedOnly"] == true)
                .count(),
            3
        );
        for m in [&a, &b, &c] {
            f.edit(m, Some(&f.profile), Some(true)).unwrap();
        }
        assert!(!Path::new(&f.game.ue4ss_mods_dir)
            .join(&pending.name)
            .exists());
        assert_eq!(fs::read_dir(&xbox.mods_pak_dir).unwrap().count(), 4);
        assert!(Path::new(&xbox.ue4ss_mods_dir)
            .join("LiveLua/enabled.txt")
            .is_file());
        for m in [&a, &b, &c] {
            f.edit(m, None, None).unwrap();
            assert!(!Path::new(&m.staging_path).exists());
            assert!(f.db.get_mod(&m.id).is_err());
        }
        for g in [&f.game, &xbox] {
            f.deploy(g);
            assert!(!deployer::is_dir_link(
                &Path::new(&g.ue4ss_mods_dir).join("LiveLua")
            ));
            assert!(!Path::new(&g.runeschema_mods_dir).join("AA_Colors").exists());
            assert!(
                !fs::read_to_string(Path::new(&g.ue4ss_mods_dir).join("mods.txt"))
                    .unwrap()
                    .contains("LiveLua")
            );
            assert_eq!(fs::read_dir(&g.mods_pak_dir).unwrap().count(), 0);
        }
    }
    #[test]
    fn shared_staging_is_kept_until_last_user_and_server_does_not_reinstall() {
        let f = Fixture::new();
        let m = f.add("Shared", ModLane::Ue4ssMod);
        let server = f.dir.path().join("server");
        let w =
            f.db.create_server_world("Test", server.to_str().unwrap(), None, 7777, 8, "")
                .unwrap();
        let mods = server.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods");
        fs::create_dir_all(&mods).unwrap();
        f.db.set_profile_mod_enabled(&w.profile_id, &m.id, true)
            .unwrap();
        f.deploy(&f.game);
        crate::server_host::deploy_mods_to_server(&f.db, &w).unwrap();
        let live = Path::new(&f.game.ue4ss_mods_dir).join(&m.name);
        let srv = mods.join(&m.name);
        assert!(srv.exists());
        f.edit(&m, Some(&w.profile_id), Some(false)).unwrap();
        assert!(live.exists() && !srv.exists());
        f.edit(&m, Some(&w.profile_id), Some(true)).unwrap();
        assert!(srv.exists());
        f.edit(&m, Some(&w.profile_id), None).unwrap();
        crate::server_host::deploy_mods_to_server(&f.db, &w).unwrap();
        assert!(!srv.exists() && live.exists() && Path::new(&m.staging_path).exists());
        f.edit(&m, None, None).unwrap();
        assert!(!live.exists() && !Path::new(&m.staging_path).exists());
    }
    #[test]
    fn replaced_second_installation_rolls_back_first_without_touching_local_copy() {
        let f = Fixture::new();
        let m = f.add("Safe", ModLane::Ue4ssMod);
        let xbox =
            game_detect::build_installation(GamePlatform::GamePass, &f.dir.path().join("Xbox"));
        fs::create_dir_all(&xbox.binaries_dir).unwrap();
        f.deploy(&f.game);
        f.deploy(&xbox);
        let live = Path::new(&f.game.ue4ss_mods_dir).join("Safe");
        let other = Path::new(&xbox.ue4ss_mods_dir).join("Safe");
        deployer::remove_dir_link(&other).unwrap();
        fs::create_dir(&other).unwrap();
        fs::write(other.join("mine.ini"), "personal").unwrap();
        let manifest = deployer::manifest_path_for_platform(f.dir.path(), GamePlatform::Steam);
        let before = fs::read(&manifest).unwrap();
        assert!(f.edit(&m, None, None).is_err());
        assert_eq!(fs::read(manifest).unwrap(), before);
        assert!(live.join("enabled.txt").exists() && f.db.get_mod(&m.id).is_ok());
        assert_eq!(
            fs::read_to_string(other.join("mine.ini")).unwrap(),
            "personal"
        );
    }
    #[test]
    fn direct_loader_flags_markers_and_ambiguity() {
        let f = Fixture::new();
        let ue = Path::new(&f.game.ue4ss_mods_dir);
        let lua = ue.join("Local");
        let rs = Path::new(&f.game.runeschema_mods_dir);
        let root = Path::new(&f.game.root_path);
        fs::create_dir_all(&lua).unwrap();
        fs::create_dir_all(rs).unwrap();
        fs::write(lua.join("enabled.txt"), "override").unwrap();
        fs::write(lua.join("enabled.txt.sync-off"), "saved").unwrap();
        fs::write(ue.join("mods.txt"), "Local : 0\nLocal : 1\nLocal : 0\n").unwrap();
        fs::write(rs.join("Colors.json"), "{}").unwrap();
        fs::write(rs.join("runeschema.txt"), "Colors : 1 ; custom\n").unwrap();
        let rows = crate::profile_scan::inventory_paths(ue, Path::new(&f.game.paks_dir)).unwrap();
        let a = rows.iter().find(|r| r["lane"] == "UE4SS").unwrap();
        let b = rows.iter().find(|r| r["lane"] == "RuneSchema").unwrap();
        assert_eq!(a["enabled"], true);
        server_mods::toggle_installed(root, a, false).unwrap();
        assert!(!lua.join("enabled.txt").exists());
        assert!(!fs::read_to_string(ue.join("mods.txt"))
            .unwrap()
            .contains(": 1"));
        server_mods::toggle_installed(root, b, false).unwrap();
        assert_eq!(
            fs::read_to_string(rs.join("runeschema.txt")).unwrap(),
            "Colors : 0\n; custom\n"
        );
        fs::create_dir(rs.join("Colors")).unwrap();
        assert!(server_mods::toggle_installed(root, b, true).is_err());
    }
    #[test]
    fn old_disabled_pak_and_sidecars_are_found_and_removed_on_last_use() {
        let f = Fixture::new();
        let m = f.add("OldPak", ModLane::VanillaPak);
        f.deploy(&f.game);
        let dir = Path::new(&f.game.mods_pak_dir);
        for entry in fs::read_dir(dir).unwrap() {
            let file = entry.unwrap().path();
            fs::rename(&file, format!("{}.disabled", file.display())).unwrap();
        }
        let rows = f.inventory();
        assert_eq!(rows[0]["managedId"], m.id);
        assert_eq!(rows[0]["enabled"], false);
        f.edit(&m, Some(&f.profile), None).unwrap();
        assert!(!Path::new(&m.staging_path).exists());
        assert_eq!(fs::read_dir(dir).unwrap().count(), 0);
    }

    #[test]
    fn disabled_builtin_stays_off_and_stale_edit_restores_staging() {
        let f = Fixture::new();
        let mut m = f.add("Example", ModLane::Ue4ssMod);
        f.deploy(&f.game);
        let mods = Path::new(&f.game.ue4ss_mods_dir);
        let key = mods.join("Keybinds");
        fs::create_dir_all(&key).unwrap();
        let row = serde_json::json!({"path":key,"lane":"UE4SS","enabled":true});
        server_mods::toggle_installed(Path::new(&f.game.root_path), &row, false).unwrap();
        f.deploy(&f.game);
        let list = mods.join("mods.txt");
        let before = fs::read_to_string(&list).unwrap();
        assert!(before.contains("Keybinds : 0") && !before.contains("Keybinds : 1"));
        m.installed_at = "stale".into();
        assert!(f.edit(&m, None, None).is_err());
        assert!(mods.join("Example/enabled.txt").exists());
        assert!(Path::new(&m.staging_path).join("enabled.txt").exists());
        assert_eq!(fs::read_to_string(&list).unwrap(), before);
    }

    #[test]
    fn refuse_unmanaged_staging_and_nested_junctions() {
        let f = Fixture::new();
        let mut m = f.add("NotMine", ModLane::Ue4ssMod);
        let external = f.dir.path().join("outside");
        fs::create_dir(&external).unwrap();
        fs::write(external.join("data"), "safe").unwrap();
        let link = Path::new(&m.staging_path).join("nested");
        deployer::create_dir_link(&external, &link).unwrap();
        assert!(f.edit(&m, None, None).is_err());
        deployer::remove_dir_link(&link).unwrap();
        m.staging_path = external.display().to_string();
        assert!(f.edit(&m, None, None).is_err());
        assert!(external.join("data").exists());
    }
}
