//! Local crash evidence. Match explicit asset names and loader identities, never
//! an arbitrary substring of the log or the name of a mod in another profile.
#[path="save_trace.rs"]
pub(crate) mod save_trace;
use crate::{
    models::{ModLane, ModRecord, ModSnapshotEntry},
    save_manifest, AppError, AppResult,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use walkdir::WalkDir;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Index {
    stamp: String,
    digest: String,
    files: usize,
    identity: Option<String>,
    declared: Option<String>,
    ids: BTreeSet<String>,
    mounts: BTreeSet<String>,
    modules: BTreeSet<String>,
    #[serde(default)]
    containers: BTreeSet<String>,
    paths: BTreeSet<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Match {
    pub mod_id: String,
    pub name: String,
    pub version: String,
    pub lane: ModLane,
    pub evidence: String,
    pub digest: String,
    pub nexus_mod_id: Option<i64>,
}
fn key(data: &Path, m: &ModRecord) -> PathBuf {
    let hash = Sha256::digest(m.id.as_bytes());
    data.join("ModFingerprints")
        .join(format!("{}.json", hex::encode(hash)))
}
fn bad(msg: &str) -> AppError {
    AppError::Config(msg.into())
}
fn inventory(m: &ModRecord) -> AppResult<(String, Vec<PathBuf>)> {
    let root = Path::new(&m.staging_path);
    if !root.symlink_metadata()?.is_dir() {
        return Err(bad("This mod has no staged folder."));
    }
    let mut hash = Sha256::new();
    hash.update(serde_json::to_vec(&(
        &m.id,
        &m.version,
        &m.installed_at,
        &m.folder_name,
    ))?);
    let mut files = vec![];
    for (i, file) in WalkDir::new(root)
        .follow_root_links(false)
        .follow_links(false)
        .sort_by_file_name()
        .into_iter()
        .enumerate()
    {
        if i > 30000 {
            return Err(bad(
                "This mod exceeds the fingerprint limit of 30,000 entries.",
            ));
        }
        let file = file.map_err(|e| AppError::Other(e.to_string()))?;
        let meta = fs::symlink_metadata(file.path())?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(bad(
                    "A staged path is a link. Fingerprint the original files instead.",
                ));
            }
        }
        if !meta.is_file() {
            continue;
        }
        let rel = file
            .path()
            .strip_prefix(root)
            .map_err(|_| bad("Invalid staging path."))?;
        let stamp = meta
            .modified()?
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        hash.update(serde_json::to_vec(&(rel, meta.len(), stamp))?);
        files.push(rel.to_owned());
    }
    if files.is_empty() {
        return Err(bad("No staged files to fingerprint."));
    }
    Ok((hex::encode(hash.finalize()), files))
}
fn mount_name(s: &str) -> Option<String> {
    let v = s.to_ascii_lowercase();
    if v.len() < 3
        || v.len() > 160
        || matches!(
            v.as_str(),
            "game"
                | "engine"
                | "script"
                | "core"
                | "content"
                | "mods"
                | "shared"
                | "rsdragonwilds"
                | "plugin"
                | "plugins"
                | "ue4ss"
                | "runeschema"
        )
        || v.starts_with("pakchunk")
    {
        return None;
    }
    Some(v)
}
// Sync deploys "Name.pak" as "010_Name_P.pak". Keep the extension so
// a missing IoStore companion cannot be mistaken for a staged file.
fn container(name: &str) -> Option<String> {
    let path = Path::new(name);
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if !matches!(ext.as_str(), "pak" | "utoc" | "ucas") {
        return None;
    }
    let stem = path.file_stem()?.to_str()?.to_ascii_lowercase();
    let base = stem
        .split_once('_')
        .filter(|(p, _)| p.len() >= 3 && p.bytes().all(|b| b.is_ascii_digit()))
        .map_or(stem.as_str(), |(_, s)| s);
    let base = base.strip_suffix("_p").unwrap_or(base);
    (!base.is_empty()).then(|| format!("{base}.{ext}"))
}
impl Index {
    fn add_file(&mut self, path: &Path) {
        let ext = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        let stem = path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        let file = path
            .file_name()
            .and_then(|s| s.to_str())
            .and_then(container);
        if let Some(name) = &file {
            self.containers.insert(name.clone());
        }
        match ext.as_str() {
            "pak" | "utoc" | "uplugin" => {
                let stem = file
                    .as_deref()
                    .and_then(|s| s.rsplit_once('.'))
                    .map_or(stem.as_str(), |(s, _)| s)
                    .trim_end_matches("_p")
                    .trim_end_matches("-windows")
                    .trim_end_matches("-win64");
                if let Some(name) = mount_name(stem) {
                    self.mounts.insert(name);
                }
            }
            "dll"
                if !matches!(
                    stem.as_str(),
                    "main" | "version" | "dwmapi" | "winmm" | "ue4ss" | "kernel32" | "ntdll"
                ) =>
            {
                self.modules.insert(format!("{stem}.dll"));
            }
            "uasset" | "umap" => {
                let file = path
                    .with_extension("")
                    .to_string_lossy()
                    .replace('\\', "/")
                    .to_ascii_lowercase();
                let parts = file.split('/').collect::<Vec<_>>();
                if let Some(i) = parts.iter().position(|&s| s == "content") {
                    let owner = if i > 0 && parts[i - 1] != "rsdragonwilds" {
                        parts[i - 1]
                    } else {
                        "game"
                    };
                    self.paths
                        .insert(format!("/{owner}/{}", parts[i + 1..].join("/")));
                } else {
                    self.paths.insert(format!("/{file}"));
                }
            }
            _ => {}
        }
    }
    fn declaration(&mut self, doc: &save_manifest::Declaration) {
        self.identity = Some(doc.mod_id.clone());
        self.declared = Some(doc.summary().fingerprint);
        self.ids.extend(
            doc.save_ids
                .values()
                .flatten()
                .map(|id| id.to_ascii_lowercase()),
        );
    }
    fn evidence(
        &self,
        m: &ModRecord,
        package: Option<&str>,
        module: Option<&str>,
        names: &[String],
    ) -> Option<(u8, String)> {
        if let Some(path) = package {
            let path = path.to_ascii_lowercase();
            let path = path.split('.').next()?;
            let leaf = path.rsplit('/').next()?;
            if self.paths.contains(path)
                || self.ids.contains(path)
                || self.ids.contains(&format!("{path}.{leaf}"))
            {
                return Some((4, "Exact package path in the mod fingerprint".into()));
            }
            let mut parts = path.trim_start_matches('/').split('/');
            let mut root = parts.next()?;
            if root == "game" && parts.next() == Some("mods") {
                root = parts.next()?;
            }
            if let Some(root) = mount_name(root) {
                if self.mounts.contains(&root) {
                    return Some((
                        3,
                        format!("Package root matches a staged container · /{root}/"),
                    ));
                }
                if m.folder_name.eq_ignore_ascii_case(&root)
                    || self
                        .identity
                        .as_ref()
                        .is_some_and(|v| v.eq_ignore_ascii_case(&root))
                {
                    return Some((
                        2,
                        format!("Package root matches the mod folder or ID · /{root}/"),
                    ));
                }
            }
            if leaf.len() >= 6 && self.ids.contains(leaf) {
                return Some((1, format!("Asset name matches an indexed ID · {leaf}")));
            }
            return None;
        }
        if let Some(file) = module.and_then(|p| p.rsplit(['/', '\\']).next()) {
            if self.modules.contains(&file.to_ascii_lowercase()) {
                return Some((4, format!("Faulting module matches {file}")));
            }
        }
        for name in names {
            if let Some(key) = container(name) {
                if self.containers.contains(&key) {
                    return Some((
                        4,
                        format!("The failed container {name} matches a staged file"),
                    ));
                }
                continue;
            }
            if m.folder_name.eq_ignore_ascii_case(name)
                || self
                    .identity
                    .as_ref()
                    .is_some_and(|v| v.eq_ignore_ascii_case(name))
            {
                return Some((3, format!("Loader identified {name}")));
            }
        }
        None
    }
}
fn write(data: &Path, m: &ModRecord, index: &Index) -> AppResult<()> {
    let path = key(data, m);
    let dir = path.parent().unwrap();
    fs::create_dir_all(dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    temp.write_all(&serde_json::to_vec(index)?)?;
    temp.persist(path).map_err(|e| e.error)?;
    Ok(())
}
pub fn register(data: &Path, m: &ModRecord, doc: &save_manifest::Declaration) -> AppResult<()> {
    let mut index = Index {
        digest: doc.summary().fingerprint,
        ..Default::default()
    };
    index.declaration(doc);
    write(data, m, &index)
}
pub fn forget(data: &Path, m: &ModRecord) {
    let _ = fs::remove_file(key(data, m));
}

fn build(data: &Path, m: &ModRecord) -> AppResult<Index> {
    let (stamp, files) = inventory(m)?;
    let root = Path::new(&m.staging_path);
    let mut index = Index {
        stamp,
        files: files.len(),
        ..Default::default()
    };
    let mut hash = Sha256::new();
    let mut metadata = crate::mod_author::Package::default();
    for rel in files {
        index.add_file(&rel);
        let file = root.join(&rel);
        hash.update(serde_json::to_vec(&rel)?);
        hash.update(crate::deployer::quick_sha256(&file)?.as_bytes());
        if rel.extension().is_some_and(|ext| {
            matches!(
                ext.to_string_lossy().to_ascii_lowercase().as_str(),
                "json" | "jsonc" | "txt"
            )
        }) {
            metadata.add(&rel, fs::File::open(file)?)?;
        }
    }
    index.identity = metadata.identity.map(|i| i.mod_id);
    if let Some(doc) = metadata.declared {
        if index.identity.as_ref().is_some_and(|id| id != &doc.mod_id) {
            return Err(bad("ID.txt and the save declaration disagree."));
        }
        index.declaration(&doc);
    } else if let Some(doc) = declaration(data, m) {
        if index.identity.as_ref().is_none_or(|id| id == &doc.mod_id) {
            index.declaration(&doc)
        }
    }
    index.ids.extend(
        metadata
            .definitions
            .into_iter()
            .map(|(_, id)| id.to_ascii_lowercase()),
    );
    index.digest = hex::encode(hash.finalize());
    if inventory(m)?.0 != index.stamp {
        return Err(bad("Mod files changed during the scan. Try again."));
    }
    write(data, m, &index)?;
    Ok(index)
}
// Installers can carry the declaration outside the actual runtime folder.
fn declaration(data: &Path, m: &ModRecord) -> Option<save_manifest::Declaration> {
    let prior: Index = serde_json::from_slice(&fs::read(key(data, m)).ok()?).ok()?;
    let id = prior.identity?;
    let path = data.join("CleanSave/Mods");
    let fingerprint = prior.declared?;
    if fingerprint.len() != 64 || !fingerprint.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let doc = save_manifest::read_package(&path.join(format!("{fingerprint}.json"))).ok()?;
    (doc.mod_id == id && doc.summary().fingerprint == fingerprint).then_some(doc)
}
#[tauri::command]
pub async fn fingerprint_mod(
    state: tauri::State<'_, crate::AppState>,
    mod_id: String,
) -> AppResult<serde_json::Value> {
    let m = state.db.get_mod(&mod_id)?;
    let data = state.data_dir.clone();
    tokio::task::spawn_blocking(move||{
        let idx=build(&data,&m)?;
        Ok(serde_json::json!({"digest":idx.digest,"identity":idx.identity,"files":idx.files,"mounts":idx.mounts,
            "ids":idx.ids.len(),"modules":idx.modules,"paths":idx.paths.len()}))
    }).await.map_err(|e|AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn fingerprint_installed_mod(
    state: tauri::State<'_, crate::AppState>,
    path: String,
    name: String,
    lane: String,
    version: Option<String>,
) -> AppResult<serde_json::Value> {
    let target = PathBuf::from(path.trim());
    if !target.exists() {
        return Err(AppError::Config("That mod path no longer exists on disk.".into()));
    }
    let data = state.data_dir.clone();
    let parsed_lane = match lane.to_ascii_lowercase().as_str() {
        "ue4ss" | "ue4ss_mod" => ModLane::Ue4ssMod,
        "runeschema" | "runeschema_mod" => ModLane::RuneschemaMod,
        "pak" | "vanilla_pak" | "logicmods" => ModLane::VanillaPak,
        _ => ModLane::LooseConfig,
    };
    tokio::task::spawn_blocking(move || {
        let canon = fs::canonicalize(&target).unwrap_or_else(|_| target.clone());
        let mut hasher = Sha256::new();
        hasher.update(canon.to_string_lossy().to_ascii_lowercase().as_bytes());
        let id_hash = hex::encode(hasher.finalize());
        let folder_name = target
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| name.clone());
        let m = ModRecord {
            id: format!("installed-{}", &id_hash[..16]),
            name: name.clone(),
            folder_name,
            version: version.unwrap_or_else(|| "1.0.0".into()),
            author: String::new(),
            lane: parsed_lane,
            is_master: false,
            staging_path: target.to_string_lossy().to_string(),
            archive_name: None,
            nexus_mod_id: None,
            nexus_file_id: None,
            nexus_url: None,
            endorse_status: crate::models::EndorseStatus::Unknown,
            launched_with_mod: false,
            fomod_choices_json: None,
            tags: Vec::new(),
            installed_at: String::new(),
        };
        let idx = build(&data, &m)?;
        Ok(serde_json::json!({
            "digest": idx.digest,
            "identity": idx.identity,
            "files": idx.files,
            "mounts": idx.mounts,
            "ids": idx.ids.len(),
            "modules": idx.modules,
            "paths": idx.paths.len()
        }))
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}
pub fn matches(
    data: &Path,
    mods: &[ModRecord],
    snapshot: &[ModSnapshotEntry],
    package: Option<&str>,
    module: Option<&str>,
    names: &[String],
) -> Vec<Match> {
    let mut best = 0;
    let mut found = vec![];
    for m in mods {
        if !snapshot
            .iter()
            .any(|v| v.mod_id == m.id && v.version == m.version)
        {
            continue;
        }
        let idx = match fs::read(key(data, m)) {
            Ok(bytes) => {
                let Ok(index) = serde_json::from_slice::<Index>(&bytes) else {
                    continue;
                };
                index
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // Migrated profiles can already include an author fingerprint.
                let root = Path::new(&m.staging_path);
                if !root.symlink_metadata().is_ok_and(|meta| meta.is_dir()) {
                    continue;
                }
                let Ok(Some(doc)) = save_manifest::find(root, root) else {
                    continue;
                };
                let mut index = Index {
                    digest: doc.summary().fingerprint,
                    ..Default::default()
                };
                index.declaration(&doc);
                index
            }
            Err(_) => continue,
        };
        let Some((score, evidence)) = idx.evidence(m, package, module, names) else {
            continue;
        };
        if score < best {
            continue;
        }
        if !idx.stamp.is_empty() && !inventory(m).is_ok_and(|(stamp, _)| stamp == idx.stamp) {
            continue;
        }
        if score > best {
            best = score;
            found.clear();
        }
        found.push(Match {
            mod_id: m.id.clone(),
            name: m.name.clone(),
            version: m.version.clone(),
            lane: m.lane,
            digest: idx.digest,
            evidence,
            nexus_mod_id: m.nexus_mod_id,
        });
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{crash_parser::analyze_for_profile, db::Database, models::EndorseStatus};
    #[test]
    fn profile_matching_distinguishes_stale_disabled_and_shared_packages() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let db = Database::open_in_memory().unwrap();
        let profile = db.get_active_profile().unwrap().id;
        let fatal="Fatal error: [File:E:\\engine\\AsyncLoading2.cpp] [Line: 8278] ObjectSerializationError: /ColorsOfMoney/Core/Dyes/Pigments/ITEM_Pigment_Black (0x417F2512EEFA307E) - ItemData /ColorsOfMoney/Core/Dyes/Pigments/ITEM_Pigment_Black.ITEM_Pigment_Black: Serial size mismatch: Expected read size 214, Actual read size 173";
        let check = || analyze_for_profile(fatal.into(), &db, dir, Some(profile.clone())).unwrap();
        for id in ["one", "two"] {
            let root = dir.join(id);
            fs::create_dir(&root).unwrap();
            fs::write(root.join("ColorsOfMoney_P.pak"), b"placeholder").unwrap();
            fs::write(
                root.join("license-jonesing4space.txt"),
                include_bytes!("../../license-jonesing4space.txt"),
            )
            .unwrap();
            let record = ModRecord {
                id: id.into(),
                name: format!("Pigments {id}"),
                folder_name: id.into(),
                version: "1.2".into(),
                author: "Test".into(),
                lane: ModLane::VanillaPak,
                is_master: false,
                staging_path: root.to_string_lossy().to_string(),
                archive_name: None,
                nexus_mod_id: Some(80),
                nexus_file_id: None,
                nexus_url: None,
                endorse_status: EndorseStatus::Unknown,
                launched_with_mod: false,
                fomod_choices_json: None,
                tags: vec![],
                installed_at: "2026-01-01".into(),
            };
            db.insert_mod(&record, Some(&profile)).unwrap();
            if id == "one" {
                assert!(check().matches.is_empty());
            }
            let first = build(dir, &record).unwrap();
            assert_eq!(first.digest, build(dir, &record).unwrap().digest);
        }
        assert_eq!(check().matches.len(), 2);
        db.set_profile_mod_enabled(&profile, "two", false).unwrap();
        let pak = analyze_for_profile(
            "LogPakFile: Error: Failed to mount 010_ColorsOfMoney_P.pak".into(),
            &db,
            dir,
            Some(profile.clone()),
        )
        .unwrap();
        assert_eq!(pak.matches.len(), 1);
        assert_eq!(pak.matches[0].name, "Pigments one");
        assert_ne!(
            container("010_ColorsOfMoney_P.ucas"),
            container("ColorsOfMoney.pak")
        );
        let one = check();
        assert_eq!(one.matches.len(), 1);
        assert_eq!(one.matches[0].name, "Pigments one");
        assert!(one.redacted_share_text.contains("Pigments one v1.2"));
        let unrelated = analyze_for_profile(
            fatal.replace("ColorsOfMoney", "ColorsOfMoney2"),
            &db,
            dir,
            Some(profile.clone()),
        )
        .unwrap();
        assert!(unrelated.matches.is_empty());
        fs::write(dir.join("one/ColorsOfMoney_P.pak"), "different file").unwrap();
        assert!(check().matches.is_empty());
        let doc=save_manifest::parse(br#"{"schema":"Dragonwilds.Sync.Save.v1","modId":"pigments","name":"Colors","version":"1","saveIds":{"Item":["ITEM_Pigment_Black"]}}"#).unwrap();
        let m = db.get_mod("one").unwrap();
        save_manifest::remember(dir, &doc).unwrap();
        forget(dir, &m);
        fs::write(
            dir.join("one/dragonwilds-sync.json"),
            serde_json::to_vec(&doc).unwrap(),
        )
        .unwrap();
        assert_eq!(check().matches.len(), 1);
        fs::remove_file(dir.join("one/dragonwilds-sync.json")).unwrap();
        register(dir, &m, &doc).unwrap();
        assert!(check().matches[0].evidence.contains("indexed ID"));
        for _ in 0..2 {
            assert!(build(dir, &m).unwrap().ids.contains("item_pigment_black"));
        }
    }
}
