//! Server builds are immutable. SteamCMD never validates through a live profile's links.
use crate::{
    db::Database,
    deployer,
    models::{DeploymentRecord, ServerWorldRecord},
    runtime,
    server_host::{server_binary_path, DRAGONWILDS_SERVER_APP_ID},
    server_install::{guard, hash},
    AppError, AppResult,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};
use walkdir::WalkDir;
fn bad(s: impl Into<String>) -> AppError {
    AppError::Config(s.into())
}
fn safe(p: &Path) -> AppResult<()> {
    if !p.is_absolute() || p.parent().is_none() {
        return Err(bad("Select a dedicated folder."));
    }
    guard(p.ancestors().last().unwrap(), p)
}
fn base(w: &ServerWorldRecord) -> AppResult<PathBuf> {
    let root = Path::new(&w.install_dir);
    safe(root)?;
    let dir = root.parent().unwrap().join(".sync-server-builds");
    safe(&dir)?;
    if root
        .iter()
        .any(|s| s.eq_ignore_ascii_case(".sync-server-builds"))
    {
        return Err(bad(
            "Select a server profile outside the shared build folder.",
        ));
    }
    Ok(dir)
}
fn key(w: &ServerWorldRecord) -> String {
    format!("host-storage:{}", w.id)
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Storage {
    archive_dir: String,
    before_update: bool,
    latest: String,
    build: String,
    core: String,
    engine_link: bool,
    shared_files: usize,
}
fn read(db: &Database, w: &ServerWorldRecord) -> AppResult<Storage> {
    Ok(db
        .get_setting(&key(w))?
        .map(|s| serde_json::from_str(&s))
        .transpose()?
        .unwrap_or_default())
}
fn save(db: &Database, w: &ServerWorldRecord, c: &Storage) -> AppResult<()> {
    db.set_setting(&key(w), &serde_json::to_string(c)?)?;
    Ok(())
}
fn managed_core(w: &ServerWorldRecord, c: &Storage) -> AppResult<PathBuf> {
    let path = base(w)?.join(&c.core);
    if c.core.is_empty() || !c.core.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err(bad("Invalid shared build reference."));
    }
    safe(&path)?;
    Ok(path)
}
const ACF: &str = "steamapps/appmanifest_4019830.acf";
pub fn verify(root: &Path) -> AppResult<String> {
    let exe = server_binary_path(root);
    guard(root, &exe)?;
    if !exe.is_file() || exe.metadata()?.len() == 0 {
        return Err(bad("The dedicated server executable is missing or empty."));
    }
    let paks = root.join("RSDragonwilds/Content/Paks");
    guard(root, &paks)?;
    if !fs::read_dir(&paks).is_ok_and(|mut items| {
        items.any(|f| {
            f.is_ok_and(|e| {
                let p = e.path();
                p.extension().is_some_and(|v| v.eq_ignore_ascii_case("pak"))
                    && e.file_type().is_ok_and(|t| t.is_file())
                    && e.metadata().is_ok_and(|m| m.len() > 0)
            })
        })
    }) {
        return Err(bad("SteamCMD did not install the dedicated server PAKs."));
    }
    let acf = root.join(ACF);
    guard(root, &acf)?;
    let text = fs::read_to_string(acf).map_err(|_| {
        bad("SteamCMD did not write a readable appmanifest_4019830.acf in its download folder.")
    })?;
    let value = |k| crate::game_detect::parse_vdf_value(&text, k).unwrap_or_default();
    let id = value("buildid");
    if value("appid") != DRAGONWILDS_SERVER_APP_ID
        || value("StateFlags") != "4"
        || !id.parse::<u64>().is_ok_and(|v| v > 0)
    {
        return Err(bad(format!(
            "SteamCMD reports an incomplete install (app {}, state {}, build {}).",
            value("appid"),
            value("StateFlags"),
            id
        )));
    }
    Ok(id)
}

type Index = BTreeMap<PathBuf, String>;
fn files(root: &Path) -> AppResult<Index> {
    safe(root)?;
    let mut out = Index::new();
    for e in WalkDir::new(root).follow_links(false).min_depth(1) {
        let e = e.map_err(|e| bad(e.to_string()))?;
        guard(root, e.path())?;
        if e.file_type().is_dir() {
            continue;
        }
        if !e.file_type().is_file() {
            return Err(bad("Unexpected server file type."));
        }
        out.insert(
            e.path().strip_prefix(root).unwrap().to_owned(),
            hex::encode(hash(e.path())?),
        );
    }
    Ok(out)
}
fn copy_verified(source: &Path, destination: &Path, digest: &str) -> AppResult<()> {
    fs::create_dir_all(destination.parent().unwrap())?;
    let mut out = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(destination)?;
    std::io::copy(&mut fs::File::open(source)?, &mut out)?;
    out.sync_all()?;
    drop(out);
    if hex::encode(hash(destination)?) != digest {
        return Err(bad(format!(
            "Copy verification failed for {}",
            destination.display()
        )));
    }
    Ok(())
}
fn allowed(p: &Path) -> bool {
    let name = p.to_string_lossy().replace('\\', "/").to_lowercase();
    !(name.starts_with("steamapps/")
        || name.contains("/saved/")
        || name.contains("/ue4ss/")
        || name.ends_with("/version.dll")
        || name.contains("/~mods/")
        || name.contains("/logicmods/")
        || name.starts_with(".sync-"))
}
fn payload(p: &Path) -> bool {
    p.starts_with("RSDragonwilds/Content/Paks")
        && p.extension().is_some_and(|e| {
            matches!(
                e.to_string_lossy().to_ascii_lowercase().as_str(),
                "pak" | "ucas" | "utoc" | "sig"
            )
        })
}

pub fn stage(db: &Database, w: &ServerWorldRecord) -> AppResult<tempfile::TempDir> {
    let parent = base(w)?;
    fs::create_dir_all(&parent)?;
    let tmp = tempfile::Builder::new()
        .prefix(".steam-")
        .tempdir_in(&parent)?;
    let mut cfg = read(db, w)?;
    // A new sibling can reuse a verified download, without copying any profile data.
    if cfg.core.is_empty() {
        for other in db.list_server_worlds()? {
            if other.id != w.id
                && Path::new(&other.install_dir).parent() == Path::new(&w.install_dir).parent()
            {
                let Ok(candidate) = read(db, &other) else {
                    continue;
                };
                if managed_core(w, &candidate).is_ok_and(|p| p.is_dir()) {
                    cfg = candidate;
                    break;
                }
            }
        }
    }
    // Copy, never link, to seed validation without making SteamCMD write to a live build.
    if !cfg.core.is_empty() {
        let prev = managed_core(w, &cfg)?;
        if prev.is_dir() {
            for entry in WalkDir::new(&prev).min_depth(1) {
                let entry = entry.map_err(|e| bad(e.to_string()))?;
                guard(&prev, entry.path())?;
                if !entry.file_type().is_file() {
                    continue;
                }
                let rel = entry.path().strip_prefix(&prev).unwrap();
                if !allowed(rel) && rel != Path::new(ACF) {
                    continue;
                }
                let target = tmp.path().join(rel);
                fs::create_dir_all(target.parent().unwrap())?;
                fs::copy(entry.path(), target)?;
            }
        }
    }
    Ok(tmp)
}

// On error reverse individual swaps. The server profile directory itself is never renamed.
struct Transaction {
    temp: Option<tempfile::TempDir>,
    parked: Vec<(PathBuf, PathBuf)>,
    created: Vec<PathBuf>,
    engine: Option<(PathBuf, Option<PathBuf>)>,
    done: bool,
}
impl Transaction {
    fn new(root: &Path) -> AppResult<Self> {
        Ok(Self {
            temp: Some(
                tempfile::Builder::new()
                    .prefix(".sync-update-")
                    .tempdir_in(root)?,
            ),
            parked: vec![],
            created: vec![],
            engine: None,
            done: false,
        })
    }
    fn park(&mut self, path: &Path) -> AppResult<()> {
        let dest = self
            .temp
            .as_ref()
            .unwrap()
            .path()
            .join(self.parked.len().to_string());
        fs::rename(path, &dest).map_err(|e| {
            bad(format!(
                "Cannot replace {}. Close programs using it. {e}",
                path.display()
            ))
        })?;
        self.parked.push((path.into(), dest));
        Ok(())
    }
}
impl Drop for Transaction {
    fn drop(&mut self) {
        if self.done {
            return;
        }
        let mut failed = false;
        for file in self.created.iter().rev() {
            failed |= fs::remove_file(file).is_err()
        }
        if let Some((dst, old)) = &self.engine {
            if deployer::is_dir_link(dst) {
                failed |= deployer::remove_dir_link(dst).is_err()
            }
            if let Some(src) = old {
                failed |= deployer::create_dir_link(src, dst).is_err()
            }
        }
        for (path, saved) in self.parked.iter().rev() {
            failed |= fs::rename(saved, path).is_err()
        }
        if failed {
            let _ = self.temp.take().unwrap().keep();
        }
    }
}
pub fn activate(db: &Database, w: &ServerWorldRecord, tmp: tempfile::TempDir) -> AppResult<String> {
    let build = verify(tmp.path())?;
    let mut cfg = read(db, w)?;
    let root = Path::new(&w.install_dir);
    let mut index = files(tmp.path())?;
    index.retain(|p, _| allowed(p));
    let signature = hex::encode(<sha2::Sha256 as sha2::Digest>::digest(serde_json::to_vec(
        &index,
    )?));
    let id = format!("{build}-{signature}");
    let core = base(w)?.join(&id);
    safe(&core)?;
    if core.try_exists()? {
        let mut stored = files(&core)?;
        stored.retain(|p, _| allowed(p));
        if stored != index {
            return Err(bad(
                "Shared build changed on disk. Preserve the affected profiles before repairing it.",
            ));
        }
    } else {
        // Link identical large packages across versions only after SteamCMD has exited.
        // Never use a live profile as a seed or write through an existing link.
        if !cfg.core.is_empty() {
            let prior = managed_core(w, &cfg)?;
            let scratch = tempfile::tempdir_in(tmp.path().parent().unwrap())?;
            for (rel, digest) in &index {
                if !payload(rel) {
                    continue;
                }
                let old = prior.join(rel);
                guard(&prior, &old)?;
                let fresh = tmp.path().join(rel);
                if old.is_file()
                    && old.metadata()?.len() == fresh.metadata()?.len()
                    && hex::encode(hash(&old)?) == *digest
                {
                    let pending = scratch.path().join("package");
                    if fs::hard_link(&old, &pending).is_ok() {
                        fs::rename(pending, fresh)?;
                    }
                }
            }
        }
        fs::rename(tmp.path(), &core)?;
        let _ = tmp.keep();
    }
    fs::create_dir_all(root)?;
    let mut tx = Transaction::new(root)?;
    let engine = root.join("Engine");
    let previous = if cfg.core.is_empty() {
        None
    } else {
        Some(managed_core(w, &cfg)?)
    };
    let old = previous.as_ref().map(|p| p.join("Engine"));
    let linked = deployer::is_dir_link(&engine);
    if linked && (!cfg.engine_link || !old.as_ref().is_some_and(|p| runtime::same_link(p, &engine)))
    {
        return Err(bad(
            "Unknown Engine junction. Reconnect the original profile before updating.",
        ));
    }
    let src = core.join("Engine");
    let mut share_engine = src.is_dir() && (linked || !engine.exists());
    if src.is_dir() && !share_engine {
        // Only retire an existing private tree when every byte already exists in the verified build.
        let private = files(&engine)?;
        share_engine = private
            .iter()
            .all(|(p, h)| index.get(&Path::new("Engine").join(p)) == Some(h));
        if share_engine {
            tx.park(&engine)?;
        }
    }
    if linked && !share_engine {
        return Err(bad("The new build has no Engine files."));
    }
    if share_engine && !runtime::same_link(&src, &engine) {
        if linked {
            deployer::remove_dir_link(&engine)?
        }
        tx.engine = Some((engine.clone(), if linked { old } else { None }));
        deployer::create_dir_link(&src, &engine)?;
        if !runtime::same_link(&src, &engine) {
            return Err(bad("Engine junction verification failed."));
        }
    }
    // Prune retired packages only if they still match Sync's previous release.
    if let Some(prev) = previous.filter(|p| p != &core && p.is_dir()) {
        let dir = prev.join("RSDragonwilds/Content/Paks");
        for e in WalkDir::new(&dir).into_iter().filter_map(Result::ok) {
            let p = e.path().strip_prefix(&prev).unwrap();
            if payload(p) && allowed(p) && !index.contains_key(p) {
                let dst = root.join(p);
                guard(root, &dst)?;
                guard(&prev, e.path())?;
                if dst.is_file() && hash(&dst)? == hash(e.path())? {
                    tx.park(&dst)?
                }
            }
        }
    }
    let mut shared = 0;
    for (rel, digest) in &index {
        if share_engine && rel.starts_with("Engine") {
            continue;
        }
        let source = core.join(rel);
        let dest = root.join(rel);
        guard(root, &dest)?;
        let link = payload(rel);
        if dest.try_exists()? {
            if !dest.is_file() {
                return Err(bad(format!("Folder blocks {}", dest.display())));
            }
            if !link && hex::encode(hash(&dest)?) == *digest {
                continue;
            }
            tx.park(&dest)?;
        }
        fs::create_dir_all(dest.parent().unwrap())?;
        if link && fs::hard_link(&source, &dest).is_ok() {
            tx.created.push(dest);
            shared += 1;
        } else {
            let pending = tx.temp.as_ref().unwrap().path().join("incoming");
            copy_verified(&source, &pending, digest)?;
            fs::rename(&pending, &dest)?;
            tx.created.push(dest);
        }
    }
    if !server_binary_path(root).is_file() {
        return Err(bad("Server executable did not deploy."));
    }
    crate::quick_server::initialize(w)?;
    cfg.core = id;
    cfg.build = build.clone();
    cfg.engine_link = share_engine;
    cfg.shared_files = shared;
    save(db, w, &cfg)?;
    tx.done = true;
    Ok(format!(
        "Verified build {build} · {shared} shared package files"
    ))
}

// Snapshots contain normal files, including managed mod junction contents. Never follow unknown links.
fn snapshot_map(
    db: &Database,
    w: &ServerWorldRecord,
    cfg: &Storage,
) -> AppResult<BTreeMap<PathBuf, PathBuf>> {
    let root = Path::new(&w.install_dir);
    safe(root)?;
    let mut links = BTreeMap::new();
    if cfg.engine_link {
        links.insert(root.join("Engine"), managed_core(w, cfg)?.join("Engine"));
    }
    if let Some(raw) = db.get_setting(&format!("server-deployment:{}", w.id))? {
        for row in serde_json::from_str::<Vec<DeploymentRecord>>(&raw)? {
            if row.link_type == "junction" {
                links.insert(
                    PathBuf::from(row.target_path),
                    PathBuf::from(row.source_path),
                );
            }
        }
    }
    let mut result = BTreeMap::new();
    let mut stack = vec![(root.to_owned(), PathBuf::new())];
    while let Some((dir, rel)) = stack.pop() {
        for f in fs::read_dir(&dir)? {
            let f = f?;
            let p = f.path();
            let name = rel.join(f.file_name());
            if rel.as_os_str().is_empty() && f.file_name().to_string_lossy().starts_with(".sync-") {
                continue;
            }
            if deployer::is_dir_link(&p) {
                let src = links
                    .get(&p)
                    .filter(|s| runtime::same_link(s, &p))
                    .ok_or_else(|| {
                        bad(format!(
                            "Unknown junction {}. Snapshot stopped.",
                            p.display()
                        ))
                    })?;
                safe(src)?;
                if src.starts_with(root) || root.starts_with(src) {
                    return Err(bad("Recursive snapshot link."));
                }
                stack.push((src.clone(), name));
            } else {
                guard(&dir, &p)?;
                if f.file_type()?.is_dir() {
                    stack.push((p, name))
                } else if f.file_type()?.is_file() {
                    result.insert(name, p);
                } else {
                    return Err(bad("Unsupported link in server folder."));
                }
            }
        }
    }
    Ok(result)
}
fn snapshot(db: &Database, w: &ServerWorldRecord, cfg: &mut Storage) -> AppResult<()> {
    let parent = Path::new(&cfg.archive_dir);
    safe(parent)?;
    let root = Path::new(&w.install_dir);
    if !parent.is_dir() || parent.starts_with(root) || parent.starts_with(base(w)?) {
        return Err(bad(
            "Choose an available archive folder outside the server and build folders.",
        ));
    }
    if !server_binary_path(root).is_file() {
        return Err(bad("Install the server first."));
    }
    let sources = snapshot_map(db, w, cfg)?;
    let tmp = tempfile::Builder::new()
        .prefix(".snapshot-")
        .tempdir_in(parent)?;
    let payload = tmp.path().join("Server");
    let mut manifest = Index::new();
    for (rel, path) in &sources {
        if parent.starts_with(path.parent().unwrap()) {
            return Err(bad("Archive directory overlaps a source folder."));
        }
        let digest = hex::encode(hash(path)?);
        copy_verified(path, &payload.join(rel), &digest)?;
        manifest.insert(rel.clone(), digest);
    }
    if snapshot_map(db, w, cfg)? != sources {
        return Err(bad("Server files changed during snapshot."));
    }
    for (rel, path) in &sources {
        if hex::encode(hash(path)?) != manifest[rel] {
            return Err(bad(
                "Server changed during snapshot. Retry with all writers stopped.",
            ));
        }
    }
    fs::write(
        tmp.path().join("files.json"),
        serde_json::to_vec_pretty(&manifest)?,
    )?;
    fs::write(
        tmp.path().join("profile.json"),
        serde_json::to_vec_pretty(w)?,
    )?;
    let id = uuid::Uuid::new_v4();
    let dest = parent.join(format!(
        "Dragonwilds-{}-{}-{}",
        chrono::Utc::now().format("%Y%m%d-%H%M%S"),
        if cfg.build.is_empty() {
            "local"
        } else {
            &cfg.build
        },
        id.simple()
    ));
    fs::rename(tmp.path(), &dest)?;
    let _ = tmp.keep();
    cfg.latest = dest.to_string_lossy().into_owned();
    save(db, w, cfg)
}
fn restore(snapshot: &Path, parent: &Path) -> AppResult<PathBuf> {
    safe(snapshot)?;
    safe(parent)?;
    if !parent.is_dir() || parent.starts_with(snapshot) {
        return Err(bad("Select a new location outside the snapshot."));
    }
    let root = snapshot.join("Server");
    let file = snapshot.join("files.json");
    safe(&file)?;
    let manifest: Index = serde_json::from_slice(&fs::read(file)?)?;
    if files(&root)? != manifest || !server_binary_path(&root).is_file() {
        return Err(bad(
            "Snapshot verification failed. The original server was left in place.",
        ));
    }
    let tmp = tempfile::Builder::new()
        .prefix(".restore-")
        .tempdir_in(parent)?;
    for (rel, digest) in manifest {
        copy_verified(&root.join(&rel), &tmp.path().join(rel), &digest)?
    }
    let dest = parent.join(format!("Restored-{}", uuid::Uuid::new_v4()));
    fs::rename(tmp.path(), &dest)?;
    let _ = tmp.keep();
    Ok(dest)
}
pub fn prepare(db: &Database, w: &ServerWorldRecord) -> AppResult<tempfile::TempDir> {
    let mut cfg = read(db, w)?;
    if cfg.before_update && server_binary_path(Path::new(&w.install_dir)).is_file() {
        snapshot(db, w, &mut cfg)?;
    }
    stage(db, w)
}
#[tauri::command]
pub async fn server_storage(
    state: tauri::State<'_, crate::AppState>,
    world_id: String,
    action: String,
    path: Option<PathBuf>,
    automatic: Option<bool>,
    archive: Option<PathBuf>,
) -> AppResult<serde_json::Value> {
    let db = state.db.clone();
    let servers = state.servers.clone();
    let deployment = state.deployment.clone();
    tokio::task::spawn_blocking(move || {
        let w = db.get_server_world(&world_id)?;
        let mut cfg = read(&db, &w)?;
        if action == "status" {
            return Ok(serde_json::to_value(cfg)?);
        }
        let _lock = deployment
            .try_lock()
            .map_err(|_| bad("Wait for the current mod operation."))?;
        let _op = servers.exclusive()?;
        servers.require_stopped(&w)?;
        match action.as_str() {
            "configure" => {
                if let Some(dir) = path {
                    safe(&dir)?;
                    if !dir.is_dir()
                        || dir.starts_with(&w.install_dir)
                        || dir.starts_with(base(&w)?)
                    {
                        return Err(bad("Choose an independent archive folder."));
                    }
                    cfg.archive_dir = dir.to_string_lossy().into_owned();
                }
                if let Some(on) = automatic {
                    if on && cfg.archive_dir.is_empty() {
                        return Err(bad("Choose an archive folder first."));
                    }
                    cfg.before_update = on;
                }
                save(&db, &w, &cfg)?;
            }
            "snapshot" => snapshot(&db, &w, &mut cfg)?,
            "restore" => {
                let dir = path.ok_or_else(|| bad("Choose a destination."))?;
                let from = archive.ok_or_else(|| bad("Choose a snapshot."))?;
                if db
                    .list_server_worlds()?
                    .iter()
                    .any(|w| dir.starts_with(&w.install_dir))
                {
                    return Err(bad("Restore outside existing server folders."));
                }
                return Ok(serde_json::json!({"restored":restore(&from,&dir)?}));
            }
            _ => return Err(bad("Unknown storage operation.")),
        }
        Ok(serde_json::to_value(cfg)?)
    })
    .await
    .map_err(|e| bad(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn download(tmp: &Path, id: u32) {
        for (name, bytes) in [
            ("RSDragonwildsServer.exe", format!("exe{id}")),
            ("RSDragonwilds/Content/Paks/common.pak", "same".to_owned()),
            ("Engine/Binaries/Core.dll", format!("engine{id}")),
            ("RSDragonwilds/Content/Paks/base.pak", format!("pak{id}")),
            (
                ACF,
                format!("\"appid\" \"4019830\"\n\"StateFlags\" \"4\"\n\"buildid\" \"{id}\""),
            ),
        ] {
            let file = tmp.join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, bytes).unwrap();
        }
    }
    #[test]
    fn profile_updates_are_isolated_and_snapshots_are_portable() {
        let db = Database::open_in_memory().unwrap();
        let space = tempfile::tempdir().unwrap();
        let profile = |s: &str| crate::profile_scan::profile(&space.path().join(s));
        let a = profile("A");
        let b = profile("B");
        for w in [&a, &b] {
            let tmp = stage(&db, w).unwrap();
            download(tmp.path(), 1);
            activate(&db, w, tmp).unwrap();
        }
        let root = Path::new(&a.install_dir);
        let mut internal = profile("ignored");
        internal.install_dir = managed_core(&a, &read(&db, &a).unwrap())
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert!(stage(&db, &internal).is_err());
        assert!(
            crate::profile_scan::validate_folder(&db, Path::new(&internal.install_dir)).is_err()
        );
        assert!(deployer::is_dir_link(&root.join("Engine")));
        let path = "RSDragonwilds/Binaries/Win64/ue4ss/Mods/SettingsMenu/ID.txt";
        fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
        fs::write(root.join(path), "ServerLoader=yes").unwrap();
        let mut cfg = read(&db, &a).unwrap();
        cfg.archive_dir = space.path().to_string_lossy().into_owned();
        snapshot(&db, &a, &mut cfg).unwrap();
        let snap = Path::new(&cfg.latest);
        let temp = stage(&db, &a).unwrap();
        download(temp.path(), 2);
        assert_eq!(
            fs::read(root.join("RSDragonwilds/Content/Paks/base.pak")).unwrap(),
            b"pak1"
        );
        activate(&db, &a, temp).unwrap();
        assert_eq!(
            fs::read(root.join("Engine/Binaries/Core.dll")).unwrap(),
            b"engine2"
        );
        assert_eq!(
            fs::read(Path::new(&b.install_dir).join("Engine/Binaries/Core.dll")).unwrap(),
            b"engine1"
        );
        assert!(root.join(path).is_file());
        let restored = restore(snap, space.path()).unwrap();
        assert!(!deployer::is_dir_link(&restored.join("Engine")));
        assert_eq!(
            fs::read(restored.join("Engine/Binaries/Core.dll")).unwrap(),
            b"engine1"
        );
        assert_eq!(fs::read(restored.join(path)).unwrap(), b"ServerLoader=yes");
        fs::write(snap.join("Server").join(path), "changed").unwrap();
        assert!(restore(snap, space.path()).is_err());
    }
    #[test]
    fn incomplete_build_and_activation_failure_leave_original_running_files() {
        let db = Database::open_in_memory().unwrap();
        let space = tempfile::tempdir().unwrap();
        let root = space.path().join("test");
        let w = crate::profile_scan::profile(&root);
        let tmp = stage(&db, &w).unwrap();
        download(tmp.path(), 1);
        activate(&db, &w, tmp).unwrap();
        let tmp = stage(&db, &w).unwrap();
        download(tmp.path(), 2);
        fs::write(tmp.path().join(ACF), "\"StateFlags\" \"6\"").unwrap();
        assert!(activate(&db, &w, tmp).is_err());
        let tmp = stage(&db, &w).unwrap();
        download(tmp.path(), 2);
        fs::write(tmp.path().join("zzz"), "test").unwrap();
        fs::create_dir(root.join("zzz")).unwrap();
        assert!(activate(&db, &w, tmp).is_err());
        assert_eq!(
            fs::read(root.join("RSDragonwildsServer.exe")).unwrap(),
            b"exe1"
        );
        assert_eq!(
            fs::read(root.join("Engine/Binaries/Core.dll")).unwrap(),
            b"engine1"
        );
    }
}
