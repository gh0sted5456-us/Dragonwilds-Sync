//! Replicate only the selected profile's managed runtime units. Never write to
//! the live game tree: a regular deploy/start consumes the new staged records.
pub(crate) mod publish;
pub(crate) mod personal;
mod service;
mod wire;
use crate::AppState;
use crate::{
    db::Database,
    mod_updates::Source,
    models::{GamePlatform, ModLane, ProfileModEntry},
    server_install::guard,
    AppError, AppResult,
};
use serde::{Deserialize, Serialize};
pub use service::*;
use sha2::{Digest, Sha256};
use std::{
    cmp::Ordering,
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};
use tempfile::TempDir;
use uuid::Uuid;

const MAX_MANIFEST: usize = 4 * 1024 * 1024;
const MAX_TOTAL: u64 = 32 * 1024 * 1024 * 1024;
const MAX_FILE: u64 = 8 * 1024 * 1024 * 1024;
fn bad(msg: impl Into<String>) -> AppError {
    AppError::Other(msg.into())
}
pub(crate) fn hash(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}
fn safe_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 160
        && !s.starts_with('.')
        && !s.ends_with([' ', '.'])
        && !s.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        && !s.chars().any(char::is_control)
        && !matches!(
            s.split('.')
                .next()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase()
                .as_str(),
            "con"
                | "prn"
                | "aux"
                | "nul"
                | "conin$"
                | "conout$"
                | "com1"
                | "com2"
                | "com3"
                | "com4"
                | "com5"
                | "com6"
                | "com7"
                | "com8"
                | "com9"
                | "lpt1"
                | "lpt2"
                | "lpt3"
                | "lpt4"
                | "lpt5"
                | "lpt6"
                | "lpt7"
                | "lpt8"
                | "lpt9"
        )
}
pub(crate) fn eligible(lane: ModLane, folder: &str) -> bool {
    matches!(
        lane,
        ModLane::Ue4ssMod | ModLane::RuneschemaMod | ModLane::VanillaPak
    ) && safe_name(folder)
        && !matches!(
            folder.to_ascii_lowercase().as_str(),
            "runeschema" | "rsdwsync" | "ue4ss" | "ue4ss_signatures"
        )
}
pub(crate) fn preference(file: &str) -> bool {
    file.ends_with(".ini")
        || matches!(
            file,
            "config.json"
                | "settings.json"
                | "settings.toml"
                | "config.toml"
                | "settings.lua"
                | "config.lua"
        )
}

pub(crate) fn allowed(path: &str, lane: ModLane) -> bool {
    if path.len() > 500 || !path.split('/').all(safe_name) {
        return false;
    }
    let lower = path.to_lowercase();
    if lower.split('/').any(|s| {
        matches!(
            s,
            "logs" | "cache" | "saves" | "saved" | "backups" | "crashes" | "ue4ss_signatures"
        ) || [
            "password",
            "secret",
            "token",
            "credential",
            "webhook",
            "apikey",
            "api_key",
            "privatekey",
        ]
        .iter()
        .any(|p| s.contains(p))
    }) {
        return false;
    }
    let file = lower.rsplit('/').next().unwrap();
    if preference(file)
        || matches!(
            file,
            "enabled.txt"
                | "enabled.txt.sync-off"
                | "mods.txt"
                | "runeschema.txt"
                | "panel-url.txt"
                | "open server settings.html"
                | "version.dll"
                | "dwmapi.dll"
                | "xinput1_3.dll"
                | "ue4ss.dll"
        )
    {
        return false;
    }
    let ext = file.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
    matches!(ext, "pak" | "utoc" | "ucas" | "sig")
        || matches!(file, "id.txt" | "license-jonesing4space.txt")
        || (lane != ModLane::VanillaPak
            && matches!(
                ext,
                "lua"
                    | "dll"
                    | "json"
                    | "txt"
                    | "csv"
                    | "bin"
                    | "uasset"
                    | "uexp"
                    | "ubulk"
                    | "png"
                    | "jpg"
                    | "webp"
                    | "ogg"
                    | "wav"
                    | "ttf"
                    | "otf"
                    | "xml"
                    | "toml"
                    | "md"
                    | "locres"
            ))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
struct Part {
    path: String,
    size: u64,
    sha: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
struct Unit {
    lane: ModLane,
    folder: String,
    name: String,
    version: String,
    source: Option<Source>,
    files: Vec<Part>,
    role: String,
    platform: String,
    enabled: bool,
    order: i64,
    removed: bool,
    // Logical time is only used for profile membership, toggles and ordering.
    stamp: (u64, Uuid),
}
type Manifest = BTreeMap<String, Unit>;
impl Unit {
    fn key(&self) -> String {
        format!("{}/{}", self.lane.as_str(), self.folder.to_lowercase())
    }
    fn compatible(&self, server: bool, gdk: bool) -> bool {
        // The server installs its own stock UE4SS scripts with the Windows loader.
        !(server
            && self.lane == ModLane::Ue4ssMod
            && (crate::loader_setup::bundled_mod(&self.folder) || self.folder.eq_ignore_ascii_case("SettingsMenu")
                || self.folder.eq_ignore_ascii_case("shared")))
            && (self.role == "both" || self.role == if server { "server" } else { "client" })
            && (self.platform == "any" || self.platform == if gdk { "gdk" } else { "win64" })
    }
    fn layout(&self) -> (bool, i64, bool) {
        (self.enabled, self.order, self.removed)
    }
}
fn validate(m: &Manifest) -> AppResult<()> {
    let mut total = 0u64;
    if m.len() > 1500 {
        return Err(bad("Too many network mods."));
    }
    for (key, u) in m {
        if !eligible(u.lane, &u.folder)
            || key != &u.key()
            || u.name.len() > 240
            || u.name.chars().any(char::is_control)
            || u.version.len() > 120
            || u.stamp.0 > i64::MAX as u64
            || u.order.unsigned_abs() > 10_000_000
            || !matches!(u.role.as_str(), "both" | "client" | "server")
            || !matches!(u.platform.as_str(), "any" | "win64" | "gdk")
            || u.source.is_some_and(|s| {
                matches!(s.project, 0 | i64::MIN) || s.file.is_some_and(|f| f <= 0)
            })
            || u.removed != u.files.is_empty()
        {
            return Err(bad("Invalid network mod entry."));
        }
        let mut seen = HashSet::new();
        for f in &u.files {
            if !allowed(&f.path, u.lane)
                || !seen.insert(f.path.to_lowercase())
                || f.size > MAX_FILE
                || f.sha.len() != 64
                || !f.sha.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err(bad("Invalid network file entry."));
            }
            total = total.saturating_add(f.size);
            if total > MAX_TOTAL {
                return Err(bad("Network profile exceeds 32 GiB."));
            }
        }
        if !u.removed
            && u.lane == ModLane::VanillaPak
            && !u
                .files
                .iter()
                .any(|p| p.path.to_ascii_lowercase().ends_with(".pak"))
        {
            return Err(bad("Incomplete network pak."));
        }
    }
    Ok(())
}

#[derive(Default)]
struct Snapshot {
    creator: Option<bool>,
    receiver_world: Option<String>,
    manifest: Manifest,
    revision: String,
    paths: HashMap<String, PathBuf>,
    ids: HashMap<String, String>,
    rows: Vec<ProfileModEntry>,
    server: bool,
    receiver: bool,
    node: Uuid,
    gdk: bool,
    excluded: usize,
}
type Cache = HashMap<PathBuf, (u64, SystemTime, String)>;
fn digest(p: &Path) -> AppResult<String> {
    let mut file = fs::File::open(p)?;
    let mut sha = Sha256::new();
    std::io::copy(&mut file, &mut sha)?;
    Ok(hex::encode(sha.finalize()))
}
fn regular(p: &Path) -> AppResult<()> {
    guard(p.ancestors().last().ok_or_else(|| bad("Invalid path."))?, p)?;
    if !p.is_absolute() || !p.is_file() {
        return Err(bad("Staged file is unavailable."));
    }
    Ok(())
}
fn target(db: &Database, id: &str, server: bool, receiver: bool) -> AppResult<bool> {
    let p = db.get_profile(id)?;
    if p.is_server_profile != server || p.sync_endpoint.is_some() {
        return Err(bad(
            "Choose a local profile. Server participation requires explicit opt-in.",
        ));
    }
    if receiver && !server {
        return Err(bad("Only a dedicated server can receive a push."));
    }
    if server {
        let worlds = db.list_server_worlds()?;
        let mut matches = worlds.iter().filter(|w| w.profile_id == id);
        if !matches
            .next()
            .is_some_and(|w| w.mods_enabled && (!w.inherited || receiver))
            || matches.next().is_some()
        {
            return Err(bad("Select one Host profile with mods enabled. Original Sync servers can join in receive-only mode."));
        }
    }
    Ok(!server && p.store_platform == GamePlatform::GamePass)
}
fn scan(db: &Database, c: &Config, stage: &Path, cache: &mut Cache) -> AppResult<Snapshot> {
    let mut snap = Snapshot {
        creator: c.creator,
        server: c.server,
        receiver: c.receiver,
        receiver_world: if c.server {
            db.list_server_worlds()?
                .into_iter()
                .find(|w| w.profile_id == c.profile)
                .map(|w| w.id)
        } else {
            None
        },
        node: c.node,
        gdk: target(db, &c.profile, c.server, c.receiver)?,
        rows: db.list_profile_mods(&c.profile)?,
        ..Default::default()
    };
    let previous: Manifest =
        serde_json::from_str(&db.get_setting(&c.ledger())?.unwrap_or_else(|| "{}".into()))?;
    let mut roots = crate::staging::previous(db)?;
    roots.push(stage.to_owned());
    let mut fresh = HashMap::new();
    for row in &snap.rows {
        let m = &row.mod_record;
        if m.is_master || !eligible(m.lane, &m.folder_name) {
            snap.excluded += 1;
            continue;
        }
        let root = Path::new(&m.staging_path);
        if !roots.iter().any(|r| root == r.join("mods").join(&m.id))
            || Uuid::parse_str(&m.id).is_err()
        {
            snap.excluded += 1;
            continue;
        }
        guard(root.ancestors().last().unwrap(), root)?;
        if !root.is_dir() {
            return Err(bad(format!(
                "{} is missing from staging. Repair it before syncing.",
                m.name
            )));
        }
        let win = crate::runtime::compatible(m, GamePlatform::Steam);
        let gdk = crate::runtime::compatible(m, GamePlatform::GamePass);
        let platform = match (win, gdk) {
            (true, true) => "any",
            (true, false) => "win64",
            (false, true) => "gdk",
            _ => {
                snap.excluded += 1;
                continue;
            }
        };
        let marker = crate::mod_identity::read(root);
        let role = marker
            .as_ref()
            .and_then(|v| v.runtime_role.clone())
            .unwrap_or_else(|| "both".into());
        let mut unit = Unit {
            lane: m.lane,
            folder: m.folder_name.clone(),
            name: m.name.clone(),
            version: if m.version == "1.0.0" {
                marker
                    .and_then(|v| v.version)
                    .unwrap_or_else(|| m.version.clone())
            } else {
                m.version.clone()
            },
            source: db.mod_source(m)?,
            files: vec![],
            enabled: row.enabled,
            order: row.sort_order,
            stamp: (1, c.node),
            removed: false,
            role,
            platform: platform.into(),
        };
        if !unit.compatible(snap.server, snap.gdk) {
            snap.excluded += 1;
            continue;
        }
        for file in walkdir::WalkDir::new(root).follow_links(false).min_depth(1) {
            let file = file.map_err(|e| bad(e.to_string()))?;
            let p = file.path();
            guard(root, p)?;
            if !file.file_type().is_file() {
                continue;
            }
            let rel = p
                .strip_prefix(root)
                .unwrap()
                .to_str()
                .ok_or_else(|| bad("Invalid mod filename."))?
                .replace('\\', "/");
            if !allowed(&rel, m.lane) {
                continue;
            }
            let meta = fs::metadata(p)?;
            let key = (meta.len(), meta.modified()?);
            if key.0 > MAX_FILE {
                return Err(bad("A network mod file exceeds 8 GiB."));
            }
            let sha = match cache.get(p) {
                Some((size, time, sha)) if (*size, *time) == key => sha.clone(),
                _ => digest(p)?,
            };
            fresh.insert(p.to_owned(), (key.0, key.1, sha.clone()));
            snap.paths.insert(sha.clone(), p.to_owned());
            unit.files.push(Part {
                path: rel,
                size: key.0,
                sha,
            });
        }
        if unit.files.is_empty() {
            snap.excluded += 1;
            continue;
        }
        unit.files.sort_by(|a, b| a.path.cmp(&b.path));
        let key = unit.key();
        if let Some(old) = previous.get(&key) {
            unit.stamp = old.stamp;
            if old.layout() != unit.layout() {
                unit.stamp = (old.stamp.0 + 1, c.node)
            }
        }
        if snap.ids.insert(key.clone(), m.id.clone()).is_some() {
            return Err(bad(format!(
                "Resolve duplicate mod folders for {} before syncing.",
                m.name
            )));
        }
        snap.manifest.insert(key, unit);
    }
    // Only explicit removal from this profile creates a tombstone. A broken
    // staging drive, an excluded master or an incompatible variant never does.
    for (key, mut old) in previous {
        if !snap.manifest.contains_key(&key)
            && !snap.rows.iter().any(|r| {
                r.mod_record.lane == old.lane
                    && r.mod_record.folder_name.eq_ignore_ascii_case(&old.folder)
            })
        {
            if !old.removed {
                old.removed = true;
                old.files.clear();
                old.stamp = (old.stamp.0 + 1, c.node);
            }
            snap.manifest.insert(key, old);
        }
    }
    validate(&snap.manifest)?;
    let json = serde_json::to_string(&snap.manifest)?;
    if json.len() > MAX_MANIFEST {
        return Err(bad("Network manifest exceeds 4 MiB."));
    }
    snap.revision = hash(json.as_bytes());
    if db.get_setting(&c.ledger())?.as_deref() != Some(json.as_str()) {
        db.set_setting(&c.ledger(), &json)?
    }
    *cache = fresh;
    Ok(snap)
}

#[derive(Clone, Serialize, Deserialize)]
struct Config {
    #[serde(default)]
    creator: Option<bool>,
    profile: String,
    node: Uuid,
    server: bool,
    #[serde(default)]
    receiver: bool,
    group: String,
}
impl Config {
    fn ledger(&self) -> String {
        format!("network-ledger-{}-{}", self.group, self.profile)
    }
}
fn version(s: &str) -> Option<semver::Version> {
    let s = s.trim().trim_start_matches(['v', 'V']);
    let split = s.find(['+', '-']).unwrap_or(s.len());
    let core = &s[..split];
    let pad = match core.matches('.').count() {
        0 => ".0.0",
        1 => ".0",
        _ => "",
    };
    semver::Version::parse(&format!("{core}{pad}{}", &s[split..])).ok()
}
fn compare(a: &Unit, b: &Unit) -> Option<Ordering> {
    if (a.role.as_str(), a.platform.as_str()) != (b.role.as_str(), b.platform.as_str()) {
        return None;
    }
    if let (Some(left), Some(right)) = (a.source, b.source) {
        if left.project != right.project {
            return None;
        }
        if let (Some(x), Some(y)) = (left.file, right.file) {
            if x != y {
                return Some(x.cmp(&y));
            }
            return (a.files == b.files).then_some(Ordering::Equal);
        }
    }
    if let (Some(x), Some(y)) = (version(&a.version), version(&b.version)) {
        let order = x.cmp_precedence(&y);
        if order != Ordering::Equal {
            return Some(order);
        }
    }
    (a.files == b.files).then_some(Ordering::Equal)
}
#[derive(Default)]
struct Plan {
    changes: Manifest,
    conflicts: Vec<String>,
}
fn plan(local: &Snapshot, remote: &Manifest) -> AppResult<Plan> {
    validate(remote)?;
    let mut plan = Plan::default();
    for (key, peer) in remote {
        if !peer.compatible(local.server, local.gdk) {
            continue;
        }
        let Some(ours) = local.manifest.get(key) else {
            if local.rows.iter().any(|r| {
                r.mod_record.lane == peer.lane
                    && r.mod_record.folder_name.eq_ignore_ascii_case(&peer.folder)
            }) {
                plan.conflicts.push(peer.name.clone());
            } else {
                plan.changes.insert(key.clone(), peer.clone());
            }
            continue;
        };
        // A receive-only server never votes on client membership. Restore a
        // locally detached mod even when its old tombstone has a higher clock.
        if local.receiver && ours.stamp.1 == local.node {
            // Do not discard an existing local installation based on an
            // unrelated peer tombstone during the first handshake.
            if peer.removed && !ours.removed {
                plan.conflicts.push(peer.name.clone());
            } else if !peer.removed
                && !ours.removed
                && matches!(compare(peer, ours), None | Some(Ordering::Less))
            {
                plan.conflicts.push(peer.name.clone());
            } else if peer != ours {
                plan.changes.insert(key.clone(), peer.clone());
            }
            continue;
        }
        let newer = if peer.stamp > ours.stamp { peer } else { ours };
        // A removal made offline against an old release must not discard
        // a newer package that another member had already installed.
        let mut layout = newer;
        if peer.removed != ours.removed && newer.removed {
            let live = if peer.removed { ours } else { peer };
            if compare(live, newer) == Some(Ordering::Greater) {
                layout = live;
            }
        }
        let mut merged = if ours.removed || peer.removed {
            layout.clone()
        } else {
            match compare(peer, ours) {
                Some(Ordering::Greater) => peer.clone(),
                Some(Ordering::Less) => ours.clone(),
                Some(Ordering::Equal) => {
                    if peer.stamp > ours.stamp {
                        peer.clone()
                    } else {
                        ours.clone()
                    }
                }
                None => {
                    plan.conflicts.push(peer.name.clone());
                    continue;
                }
            }
        };
        merged.enabled = layout.enabled;
        merged.order = layout.order;
        merged.stamp = newer.stamp;
        if layout.removed != newer.removed {
            merged.stamp.0 += 1;
        }
        if &merged != ours {
            plan.changes.insert(key.clone(), merged);
        }
    }
    Ok(plan)
}

struct Prepared {
    id: String,
    dir: TempDir,
}
type PreparedMods = BTreeMap<String, Prepared>;

// Membership and the ledger commit together. New revisions get independent
// staging IDs so that other profiles and active junctions retain their files.
fn commit(
    db: &Database,
    c: &Config,
    snap: &Snapshot,
    changes: &Manifest,
    prepared: PreparedMods,
) -> AppResult<()> {
    use rusqlite::params;
    let mut merged = snap.manifest.clone();
    merged.extend(changes.clone());
    validate(&merged)?;
    let json = serde_json::to_string(&merged)?;
    if json.len() > MAX_MANIFEST {
        return Err(bad("Merged manifest exceeds 4 MiB."));
    }
    target(db, &c.profile, c.server, c.receiver)?;
    let now = chrono::Utc::now().to_rfc3339();
    db.network_transaction(&c.profile,&snap.rows,|tx|{
        for (key,u) in changes{
            let previous=snap.ids.get(key);
            if let Some(id)=previous{
                tx.execute("DELETE FROM profile_mods WHERE profile_id=?1 AND mod_id=?2",params![c.profile,id])?;
            }
            if u.removed{continue}
            let id=if let Some(item)=prepared.get(key){
                let source=u.source;
                let nexus=source.filter(|s|s.project>0);
                let tags=if u.platform=="any"{"[]"}else if u.platform=="gdk"{r#"["WinGDK"]"#}else{r#"["Win64"]"#};
                tx.execute("INSERT INTO mods(id,name,folder_name,version,lane,staging_path,nexus_mod_id,nexus_file_id,tags_json,installed_at)
                    VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",params![
                    item.id,u.name,u.folder,u.version,u.lane.as_str(),item.dir.path().to_string_lossy(),
                    nexus.map(|s|s.project),nexus.and_then(|s|s.file),tags,now])?;
                if let Some(s)=source{
                    tx.execute("INSERT INTO mod_sources(mod_id,project,file) VALUES(?1,?2,?3)",params![item.id,s.project,s.file])?;
                    if let (Some(before),Some(file))=(snap.manifest.get(key).filter(|m| !m.removed),s.file) {
                        if before.source!=u.source || before.version!=u.version {
                            tx.execute("INSERT INTO mod_update_log(mod_id,name,project,file,old_version,new_version,installed_at)
                                VALUES (?1,?2,?3,?4,?5,?6,?7)",params![item.id,u.name,s.project,file,before.version,u.version,now])?;
                        }
                    }
                }
                &item.id
            }else{previous.ok_or_else(||bad("No verified files for network mod."))?};
            tx.execute("INSERT INTO profile_mods(profile_id,mod_id,enabled,sort_order) VALUES (?1,?2,?3,?4)",
                params![c.profile,id,u.enabled,u.order])?;
        }
        tx.execute("INSERT OR REPLACE INTO settings(key,value) VALUES (?1,?2)",params![c.ledger(),json])?;
        tx.execute("UPDATE profiles SET updated_at=?1 WHERE id=?2",params![now,c.profile])?;
        Ok(())
    })?;
    for (_, item) in prepared {
        let _ = item.dir.keep();
    }
    Ok(())
}
async fn finish_unit(snap: &Snapshot, key: &str, unit: &Unit, dir: &TempDir) -> AppResult<()> {
    // Local options never leave this computer, even during an update.
    if let Some(old) = snap
        .rows
        .iter()
        .find(|r| snap.ids.get(key) == Some(&r.mod_id))
    {
        let source = Path::new(&old.mod_record.staging_path);
        for entry in walkdir::WalkDir::new(source)
            .follow_links(false)
            .min_depth(1)
        {
            let entry = entry.map_err(|e| bad(e.to_string()))?;
            if !entry.file_type().is_file()
                || !preference(&entry.file_name().to_string_lossy().to_ascii_lowercase())
            {
                continue;
            }
            regular(entry.path())?;
            let to = dir.path().join(entry.path().strip_prefix(source).unwrap());
            guard(dir.path(), &to)?;
            tokio::fs::create_dir_all(to.parent().unwrap()).await?;
            tokio::fs::copy(entry.path(), to).await?;
        }
    }
    let role = crate::mod_identity::read(dir.path())
        .and_then(|v| v.runtime_role)
        .unwrap_or_else(|| "both".into());
    if role != unit.role {
        return Err(bad("ID.txt disagrees with the network profile."));
    }
    Ok(())
}
#[cfg(test)]
mod tests;
