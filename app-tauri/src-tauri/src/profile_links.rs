//! Adopt the mod folders of a stopped, local dedicated installation. Never
//! touch the Steam payload, worlds, core loaders, existing links or loose PAKs.
use crate::{
    db::Database,
    deployer::{create_dir_link, is_dir_link, quick_sha256, remove_dir_link},
    models::{DeploymentRecord, ModLane, ServerWorldRecord},
    server_install::guard,
    AppError, AppResult,
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

fn bad(s: impl Into<String>) -> AppError {
    AppError::Config(s.into())
}
fn safe(p: &Path) -> AppResult<()> {
    if !p.is_absolute() || p.parent().is_none() || p.to_string_lossy().starts_with(r"\\") {
        return Err(bad("Choose a private local installation."));
    }
    guard(p.ancestors().last().unwrap(), p)
}
type Index = BTreeMap<PathBuf, Option<String>>;
pub(crate) fn index(root: &Path) -> AppResult<Index> {
    safe(root)?;
    let mut result = Index::new();
    for item in walkdir::WalkDir::new(root)
        .follow_links(false)
        .follow_root_links(false)
    {
        let item = item.map_err(|e| bad(e.to_string()))?;
        guard(root, item.path())?;
        let relative = item
            .path()
            .strip_prefix(root)
            .map_err(|_| bad("Invalid mod path."))?;
        let hash = if item.file_type().is_file() {
            Some(quick_sha256(item.path())?)
        } else if item.file_type().is_dir() {
            None
        } else {
            return Err(bad("Nested links cannot be migrated."));
        };
        result.insert(relative.to_owned(), hash);
    }
    Ok(result)
}

#[derive(serde::Serialize)]
struct Candidate {
    name: String,
    folder: String,
    version: String,
    lane: ModLane,
    enabled: bool,
    order: i64,
    path: PathBuf,
    files: Index,
}

fn candidates(db: &Database, w: &ServerWorldRecord) -> AppResult<Vec<Candidate>> {
    let root = Path::new(&w.install_dir);
    safe(root)?;
    let base = root.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods");
    safe(&base)?;
    safe(&base.join("RuneSchema/mods"))?;
    let mut rows = crate::profile_scan::inventory(root)?;
    crate::server_roles::annotate(db, w, &mut rows)?;
    let mut out = Vec::new();
    let profile = db.list_profile_mods(&w.profile_id)?;
    for row in rows {
        let lane = match row["lane"].as_str() {
            Some("UE4SS") => ModLane::Ue4ssMod,
            Some("RuneSchema") => ModLane::RuneschemaMod,
            _ => continue,
        };
        let path = PathBuf::from(
            row["path"]
                .as_str()
                .ok_or_else(|| bad("Invalid mod folder."))?,
        );
        let folder = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| bad("Unsupported folder name."))?
            .to_string();
        if is_dir_link(&path)
            || !path.is_dir()
            || row["serverLoader"] == true
            || row["protected"] == true
            || !crate::network::eligible(lane, &folder)
            || lane == ModLane::Ue4ssMod
                && (crate::loader_setup::bundled_mod(&folder)
                    || matches!(
                        folder.to_ascii_lowercase().as_str(),
                        "shared" | "settingsmenu"
                    ))
        {
            continue;
        }
        if profile.iter().any(|e| {
            e.mod_record.lane == lane && e.mod_record.folder_name.eq_ignore_ascii_case(&folder)
        }) {
            return Err(bad(format!(
                "{} already has a staged entry. Resolve that conflict before migration.",
                folder
            )));
        }
        let files = index(&path)?;
        if !files.values().any(Option::is_some) {
            continue;
        }
        out.push(Candidate {
            name: row["name"].as_str().unwrap_or(&folder).to_owned(),
            folder,
            version: row["version"].as_str().unwrap_or("Adopted").to_owned(),
            lane,
            enabled: row["enabled"]
                .as_bool()
                .unwrap_or(lane == ModLane::RuneschemaMod),
            order: row["position"].as_i64().unwrap_or(10000 + out.len() as i64),
            path,
            files,
        });
    }
    out.sort_by_key(|m| (m.lane.as_str(), m.order, m.folder.clone()));
    Ok(out)
}

// A rollback directory is local to each source so a failed rename never
// requires a cross-volume restore. Keep both copies if restoration fails.
struct Swap {
    target: PathBuf,
    staged: PathBuf,
    held: PathBuf,
    committed: bool,
}
impl Drop for Swap {
    fn drop(&mut self) {
        if self.committed {
            return;
        }
        if crate::runtime::same_link(&self.staged, &self.target) {
            let _ = remove_dir_link(&self.target);
        }
        if self.held.exists() && !self.target.exists() {
            let _ = fs::rename(&self.held, &self.target);
        }
    }
}

fn migrate(
    db: &Database,
    w: &ServerWorldRecord,
    stage: &Path,
    approval: Option<String>,
) -> AppResult<Value> {
    if !w.inherited {
        return Err(bad("Already using a managed server profile."));
    }
    let root = Path::new(&w.install_dir);
    if !crate::server_host::server_binary_path(root).is_file() {
        return Err(bad("Check the server installation."));
    }
    let dest = stage.join("mods");
    safe(&dest)?;
    if dest.starts_with(root) || root.starts_with(&dest) {
        return Err(bad("Choose a staging folder outside the server."));
    }
    let expected = db.list_profile_mods(&w.profile_id)?;
    let candidates = candidates(db, w)?;
    let ownership = format!("server-deployment:{}", w.id);
    let old = db.get_setting(&ownership)?.unwrap_or_else(|| "[]".into());
    let mut entries: Vec<DeploymentRecord> = serde_json::from_str(&old)?;
    let mut local = crate::server_mods::local(db, w)?;
    let token = crate::network::hash(&serde_json::to_vec(&(
        &w.id,
        &w.install_dir,
        &w.profile_id,
        &dest,
        &old,
        &expected,
        &local,
        &candidates,
    ))?);
    let bin = root.join("RSDragonwilds/Binaries/Win64");
    let loaders = bin.join("ue4ss/Mods");
    let report = json!({"approval":token,"count":candidates.len(),"stage":dest,
        "ue4ss":bin.join("version.dll").is_file()&&bin.join("ue4ss/UE4SS.dll").is_file(),
        "schema":loaders.join("RuneSchema/dlls/main.dll").is_file(),
        "settings":loaders.join("SettingsMenu").is_dir(),
        "mods":candidates.iter().map(|m|m.folder.clone()).collect::<Vec<_>>()});
    let Some(approval) = approval else {
        return Ok(report);
    };
    if approval != token {
        return Err(bad("The installation changed. Review the migration again."));
    }
    fs::create_dir_all(&dest)?;
    safe(&dest)?;
    let mut copies = Vec::new();
    for m in &candidates {
        let id = Uuid::new_v4().to_string();
        let tmp = tempfile::Builder::new()
            .prefix(&id)
            .rand_bytes(0)
            .tempdir_in(&dest)?;
        for (rel, hash) in &m.files {
            let to = tmp.path().join(rel);
            let from = m.path.join(rel);
            guard(&m.path, &from)?;
            if hash.is_some() {
                fs::copy(from, to)?;
            } else {
                fs::create_dir_all(to)?;
            }
        }
        if index(tmp.path())? != m.files || index(&m.path)? != m.files {
            return Err(bad("Mod changed during staging. Retry when stopped."));
        }
        copies.push((id, tmp));
    }
    let mut swaps = Vec::new();
    for (m, (id, tmp)) in candidates.iter().zip(&copies) {
        let held = m.path.with_file_name(format!(".sync-migrating-{id}"));
        if held.try_exists()? || entries.iter().any(|e| Path::new(&e.target_path) == m.path) {
            return Err(bad("A previous deployment already owns the destination."));
        }
        safe(&m.path)?;
        fs::rename(&m.path, &held)?;
        swaps.push(Swap {
            target: m.path.clone(),
            staged: tmp.path().into(),
            held: held.clone(),
            committed: false,
        });
        if index(&held)? != m.files {
            return Err(bad("A mod changed during migration."));
        }
        let label = if m.lane == ModLane::Ue4ssMod {
            "UE4SS"
        } else {
            "RuneSchema"
        };
        local.remove(&format!("{label}:{}", m.folder.to_lowercase()));
        if m.enabled {
            create_dir_link(tmp.path(), &m.path)?;
            if !crate::runtime::same_link(tmp.path(), &m.path) {
                return Err(bad("Could not verify the new junction."));
            }
            entries.push(DeploymentRecord {
                loader: None,
                source_path: tmp.path().to_string_lossy().into_owned(),
                target_path: m.path.to_string_lossy().into_owned(),
                link_type: "junction".into(),
                mod_id: Some(id.clone()),
                mod_name: Some(m.name.clone()),
                lane: Some(m.lane),
                sha256: None,
            });
        }
    }
    for (m, s) in candidates.iter().zip(&swaps) {
        if index(&s.staged)? != m.files || index(&s.held)? != m.files {
            return Err(bad("Mod data changed at cutover."));
        }
    }
    db.network_transaction(&w.profile_id,&expected,|tx|{
        use rusqlite::params;
        let now=chrono::Utc::now().to_rfc3339();
        for (m,(id,tmp)) in candidates.iter().zip(&copies){
            tx.execute("INSERT INTO mods(id,name,folder_name,version,lane,staging_path,tags_json,installed_at) VALUES(?1,?2,?3,?4,?5,?6,'[\"Adopted\"]',?7)",
                params![id,m.name,m.folder,m.version,m.lane.as_str(),tmp.path().to_string_lossy(),now])?;
            tx.execute("INSERT INTO profile_mods(profile_id,mod_id,enabled,sort_order) VALUES(?1,?2,?3,?4)",params![w.profile_id,id,m.enabled,m.order])?;
        }
        if tx.execute("UPDATE server_worlds SET inherited=0 WHERE id=?1 AND profile_id=?2 AND install_dir=?3 AND inherited=1",params![w.id,w.profile_id,w.install_dir])?!=1{return Err(bad("Server selection changed."))}
        for (key,value) in [(ownership,serde_json::to_string(&entries)?),(format!("server-local:{}",w.id),serde_json::to_string(&local)?)]{
            tx.execute("INSERT OR REPLACE INTO settings(key,value) VALUES(?1,?2)",params![key,value])?;
        }
        Ok(())
    })?;
    for (_, tmp) in copies {
        let _ = tmp.keep();
    }
    for swap in &mut swaps {
        swap.committed = true;
    }
    let mut retained = Vec::new();
    for (m, s) in candidates.iter().zip(&swaps) {
        if !index(&s.held).is_ok_and(|v| v == m.files)
            || !index(&s.staged).is_ok_and(|v| v == m.files)
            || fs::remove_dir_all(&s.held).is_err()
        {
            retained.push(s.held.clone())
        }
    }
    Ok(json!({"count":swaps.len(),"retained":retained}))
}

#[tauri::command]
pub async fn migrate_server_profile(
    state: tauri::State<'_, crate::AppState>,
    world_id: String,
    expected_dir: String,
    approval: Option<String>,
) -> AppResult<Value> {
    let db = state.db.clone();
    let stage = PathBuf::from(state.staging_root()?);
    let servers = state.servers.clone();
    let lock = state.deployment.clone();
    tokio::task::spawn_blocking(move || {
        let _deployment = lock.try_lock().map_err(|_| bad("Wait for deployment."))?;
        let _server = servers.exclusive()?;
        let w = db.get_server_world(&world_id)?;
        if w.install_dir != expected_dir {
            return Err(bad("Select the server again."));
        }
        servers.require_stopped(&w)?;
        migrate(&db, &w, &stage, approval)
    })
    .await
    .map_err(|e| bad(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn adoption_rechecks_bytes_and_preserves_installed_core_and_saves() {
        let db = Database::open_in_memory().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("server");
        let stage = tmp.path().join("stage");
        let mods = root.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods");
        for folder in [
            "SettingsMenu",
            "Keybinds",
            "First",
            "Off",
            "RuneSchema/mods/Furniture",
        ] {
            let dir = mods.join(folder).join("Scripts");
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("main.lua"), b"fixture").unwrap();
        }
        fs::write(root.join("RSDragonwildsServer.exe"), "fixture").unwrap();
        fs::write(root.join("world.sav"), "world").unwrap();
        fs::write(
            mods.join("mods.txt"),
            "First : 1\nOff : 0\nSettingsMenu : 1\n",
        )
        .unwrap();
        let w = crate::profile_scan::profile(&root);
        db.link_legacy(&w).unwrap();
        let w = db.get_server_world(&w.id).unwrap();
        let preview = migrate(&db, &w, &stage, None).unwrap();
        let script = mods.join("First/Scripts/main.lua");
        fs::write(&script, b"update").unwrap();
        assert!(migrate(
            &db,
            &w,
            &stage,
            Some(preview["approval"].as_str().unwrap().into())
        )
        .is_err());
        assert!(!is_dir_link(&mods.join("First")));
        let preview = migrate(&db, &w, &stage, None).unwrap();
        migrate(
            &db,
            &w,
            &stage,
            Some(preview["approval"].as_str().unwrap().into()),
        )
        .unwrap();
        assert!(is_dir_link(&mods.join("First")));
        assert!(is_dir_link(&mods.join("RuneSchema/mods/Furniture")));
        assert!(!mods.join("Off").exists());
        assert!(
            mods.join("SettingsMenu/Scripts/main.lua").is_file()
                && !is_dir_link(&mods.join("SettingsMenu"))
        );
        assert!(!is_dir_link(&mods.join("RuneSchema")) && !is_dir_link(&mods.join("Keybinds")));
        assert_eq!(fs::read_to_string(root.join("world.sav")).unwrap(), "world");
        assert_eq!(db.list_profile_mods(&w.profile_id).unwrap().len(), 3);
        assert!(!db.get_server_world(&w.id).unwrap().inherited);
    }
}
