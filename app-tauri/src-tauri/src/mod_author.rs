//! Build declarations from observed save records. Never run mod code.
use crate::{
    clean_save, mod_identity, save_manifest as manifest, world_cleanup, AppError, AppResult,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
};
#[derive(Default)]
pub(crate) struct Package {
    pub(crate) identity: Option<mod_identity::ModIdentity>,
    pub(crate) declared: Option<manifest::Declaration>,
    pub(crate) definitions: BTreeSet<(String, String)>,
    skipped: usize,
    used: usize,
}
fn bad(s: &str) -> AppError {
    AppError::Config(s.into())
}
impl Package {
    pub(crate) fn add(&mut self, path: &Path, input: impl Read) -> AppResult<()> {
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        let folder = path.ancestors().skip(1).find_map(|dir| {
            match dir.file_name()?.to_str()?.to_lowercase().as_str() {
                "items" => Some("Item"),
                "recipes" => Some("Recipe"),
                "journal" => Some("Journal"),
                "quests" => Some("Quest"),
                "buildings" => Some("Building"),
                "skills" => Some("Skill"),
                "spells" => Some("Spell"),
                "prayers" => Some("Prayer"),
                "mounts" => Some("Mount"),
                _ => None,
            }
        });
        let marker = name == "id.txt";
        let doc = name == manifest::FILE;
        if !(marker
            || doc
            || folder.is_some() && (name.ends_with(".json") || name.ends_with(".jsonc")))
        {
            return Ok(());
        }
        let max = if marker { 16384 } else { 4 * 1024 * 1024 };
        let mut data = vec![];
        input.take(max + 1).read_to_end(&mut data)?;
        self.used += data.len();
        if self.used > 64 * 1024 * 1024 || data.len() > max as usize {
            return Err(bad(
                "Too much mod metadata. Choose one smaller runtime folder.",
            ));
        }
        if marker {
            if self.identity.is_some() {
                return Err(bad(
                    "Multiple ID.txt files. Choose one individual mod folder.",
                ));
            }
            self.identity = Some(
                mod_identity::parse(std::str::from_utf8(&data).unwrap_or_default())
                    .ok_or_else(|| bad("Invalid ID.txt. Check the mod ID."))?,
            );
        } else if doc {
            if self.declared.is_some() {
                return Err(bad("More than one save manifest. Choose one mod."));
            }
            let d = manifest::parse(&data)?;
            for (k, ids) in &d.save_ids {
                for id in ids {
                    self.definitions.insert((k.clone(), id.clone()));
                }
            }
            self.declared = Some(d);
        } else if let Some(k) = folder {
            let text = String::from_utf8_lossy(&data);
            let lines = text
                .trim_start_matches('\u{feff}')
                .lines()
                .filter(|s| !s.trim_start().starts_with("//"))
                .collect::<Vec<_>>()
                .join("\n");
            if let Ok(v) = serde_json::from_str::<Value>(&lines) {
                let mut ids = BTreeSet::new();
                manifest::definition_ids(&v, &mut ids);
                self.definitions
                    .extend(ids.into_iter().map(|id| (k.into(), id)));
            } else {
                self.skipped += 1;
            }
        }
        Ok(())
    }
    fn load(p: &Path) -> AppResult<Self> {
        let mut result = Self::default();
        if p.symlink_metadata()?.is_dir() {
            for (n, e) in walkdir::WalkDir::new(p)
                .follow_links(false)
                .follow_root_links(false)
                .into_iter()
                .enumerate()
            {
                if n > 10000 {
                    return Err(bad("Choose one mod, up to 10,000 files."));
                }
                let e = e.map_err(|e| AppError::Other(e.to_string()))?;
                if !e.file_type().is_file() {
                    continue;
                }
                if !e.path().extension().is_some_and(|s| {
                    matches!(
                        s.to_string_lossy().to_lowercase().as_str(),
                        "json" | "jsonc" | "txt"
                    )
                }) {
                    continue;
                }
                result.add(
                    e.path()
                        .strip_prefix(p)
                        .map_err(|_| bad("Unexpected folder."))?,
                    fs::File::open(e.path())?,
                )?;
            }
        } else if p.extension().is_some_and(|s| s.eq_ignore_ascii_case("zip")) {
            let mut z =
                zip::ZipArchive::new(fs::File::open(p)?).map_err(|_| bad("Unreadable mod ZIP."))?;
            if z.len() > 10000 {
                return Err(bad("Choose one mod, up to 10,000 files."));
            }
            for i in 0..z.len() {
                let entry = z.by_index(i).map_err(|_| bad("Unreadable ZIP entry."))?;
                if !entry.is_file() {
                    continue;
                }
                let name = entry
                    .enclosed_name()
                    .ok_or_else(|| bad("Unsafe ZIP path."))?;
                result.add(&name, entry)?;
            }
        } else {
            return Err(bad("Choose a mod folder or ZIP file."));
        }
        if let (Some(i), Some(d)) = (&result.identity, &result.declared) {
            if i.mod_id != d.mod_id {
                return Err(bad("ID.txt and the existing manifest disagree."));
            }
        }
        Ok(result)
    }
}
type Pair = (String, String);
fn observations(
    path: &Path,
    root: &Path,
    local: &Path,
) -> AppResult<(String, BTreeMap<Pair, BTreeSet<String>>)> {
    let bytes = world_cleanup::payload(path)?;
    if bytes.starts_with(b"SAVE") {
        let known = manifest::collect(root)?;
        let mut rows = BTreeMap::new();
        for id in world_cleanup::ids(&bytes)? {
            if !clean_save::native_building(&id)? {
                let owners = known
                    .get("Building")
                    .and_then(|v| v.get(&id))
                    .cloned()
                    .unwrap_or_default();
                rows.insert(("Building".into(), id), owners);
            }
        }
        return Ok(("world".into(), rows));
    }
    clean_save::observations(&bytes, root, local)
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Export {
    ticket: String,
    folder: PathBuf,
    mod_id: String,
    name: String,
    version: String,
    selected: BTreeSet<Pair>,
}
fn author(
    root: &Path,
    local: &Path,
    source: &Path,
    saves: Vec<PathBuf>,
    before: Option<PathBuf>,
    automatic: bool,
    export: Option<Export>,
) -> AppResult<Value> {
    let package = Package::load(source)?;
    let marker = package.identity.as_ref();
    let old = package.declared.as_ref();
    let stem = source.file_stem().unwrap_or_default().to_string_lossy();
    let pinned = marker
        .map(|m| m.mod_id.clone())
        .or_else(|| old.map(|m| m.mod_id.clone()));
    let key = pinned.clone().unwrap_or_else(|| {
        stem.chars()
            .filter(|c| c.is_ascii_alphanumeric() || "._-".contains(*c))
            .take(96)
            .collect()
    });
    let name = marker
        .and_then(|m| m.name.clone())
        .or_else(|| old.map(|m| m.name.clone()))
        .unwrap_or_else(|| key.clone());
    let version = marker
        .and_then(|m| m.version.clone())
        .or_else(|| old.map(|m| m.version.clone()))
        .unwrap_or_else(|| "1.0.0".into());
    let base = before
        .as_ref()
        .map(|p| observations(p, root, local))
        .transpose()?;
    let mut matched = BTreeMap::new();
    let mut scanned = 0;
    let mut skipped = 0;
    for path in saves {
        if scanned + skipped >= 128 {
            skipped += 1;
            continue;
        }
        let (kind, ids) = match observations(&path, root, local) {
            Ok(v) => v,
            Err(_) if automatic => {
                skipped += 1;
                continue;
            }
            Err(e) => return Err(e),
        };
        if base.as_ref().is_some_and(|v| v.0 != kind) {
            return Err(bad(
                "Use two saves of the same type and version for comparison.",
            ));
        }
        scanned += 1;
        for (pair, owners) in ids {
            if !manifest::valid_id(&pair.1)
                || base.as_ref().is_some_and(|v| v.1.contains_key(&pair))
            {
                continue;
            }
            let evidence = if owners.contains(&key) {
                "Recorded owner"
            } else if package.definitions.contains(&pair) {
                "Package match"
            } else if base.is_some() {
                "New in save"
            } else {
                continue;
            };
            let shared = owners.iter().any(|s| s != &key);
            let row = matched.entry(pair).or_insert((evidence, 0, false));
            row.1 += 1;
            row.2 |= shared;
            if matched.len() > 16384 {
                return Err(bad("Too many IDs. Choose an individual save."));
            }
        }
    }
    let rows:Vec<_>=matched.iter().map(|((k,id),(why,n,shared))|json!({"kind":k,"id":id,"reason":why,"hits":n,"shared":shared,"checked":!*shared&&*why!="New in save"})).collect();
    let ticket = hex::encode(Sha256::digest(serde_json::to_vec(&(
        &key,
        &rows,
        &package.definitions,
    ))?));
    let mut destination = None;
    if let Some(x) = export {
        if ticket != x.ticket
            || !x.folder.is_dir()
            || pinned.as_ref().is_some_and(|s| *s != x.mod_id)
        {
            return Err(bad("Package or save evidence changed. Scan again."));
        }
        let mut save_ids: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for pair in x.selected {
            if !matched.contains_key(&pair) {
                return Err(bad("Only observed IDs may be exported."));
            }
            save_ids.entry(pair.0).or_default().push(pair.1);
        }
        let file = x.folder.join(manifest::FILE);
        if file.exists() {
            // If an existing unified v2 dragonwilds-sync.json exists, merge saveIds cleanly while preserving legal/metadata
            if let Ok(existing_bytes) = fs::read(&file) {
                if let Ok(Some(mut v2)) = crate::sync_manifest::parse_v2(&existing_bytes) {
                    v2.mod_meta.id = x.mod_id;
                    v2.mod_meta.name = Some(x.name);
                    v2.mod_meta.version = Some(x.version);
                    v2.save_ids = save_ids;
                    let merged = crate::sync_manifest::to_pretty_json(&v2)?;
                    manifest::parse(merged.as_bytes())?;
                    let tmp = tempfile::NamedTempFile::new_in(&x.folder)?;
                    fs::write(tmp.path(), merged.as_bytes())?;
                    tmp.persist(&file).map_err(|e| AppError::Io(e.error))?;
                    destination = Some(file);
                } else {
                    return Err(bad(
                        "That folder already contains dragonwilds-sync.json. Choose another output folder.",
                    ));
                }
            } else {
                return Err(bad(
                    "That folder already contains dragonwilds-sync.json. Choose another output folder.",
                ));
            }
        } else {
            let doc = json!({"schema":"Dragonwilds.Sync.Save.v1","modId":x.mod_id,"name":x.name,"version":x.version,"saveIds":save_ids});
            let bytes = serde_json::to_vec_pretty(&doc)?;
            manifest::parse(&bytes)?;
            clean_save::write_new(&file, &bytes)?;
            destination = Some(file);
        }
    }
    Ok(
        json!({"name":name,"version":version,"modId":key,"pinned":pinned.is_some(),"scanned":scanned,"skipped":skipped,"ignored":package.skipped,"definitions":package.definitions.len(),"ticket":ticket,"rows":rows,"destination":destination}),
    )
}
#[tauri::command]
pub async fn build_save_manifest(
    state: tauri::State<'_, crate::AppState>,
    source: PathBuf,
    after: Option<PathBuf>,
    before: Option<PathBuf>,
    export: Option<Export>,
) -> AppResult<Value> {
    let root = state.data_dir.clone();
    let db = state.db.clone();
    let inst = state.active_installation().ok();
    let local = crate::rssaves::catalog_dirs()
        .into_iter()
        .next()
        .unwrap_or_else(|| {
            dirs::data_local_dir()
                .unwrap_or_default()
                .join("J4SSaves")
        });
    tokio::task::spawn_blocking(move || {
        let automatic = after.is_none();
        if automatic && before.is_some() {
            return Err(bad("Choose an after save for comparison."));
        }
        let files = if let Some(path) = after {
            vec![path]
        } else {
            let mut files = crate::world_manager::discover_worlds_and_saves(inst.as_ref(), &db);
            files.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
            files.into_iter().map(|s| PathBuf::from(s.path)).collect()
        };
        author(&root, &local, &source, files, before, automatic, export)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    #[test]
    fn folder_zip_and_diff_require_save_evidence() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path();
        let root = p.join("Example");
        fs::create_dir_all(root.join("items")).unwrap();
        let files = [
            (
                "ID.txt",
                "ModID: Example\nName: Test Example\nInstalledVersion: 7",
            ),
            (
                "items/data.json",
                r#"[{"PersistenceID":"lit"},{"PersistenceID":"unused"}]"#,
            ),
        ];
        let archive = p.join("test.zip");
        let mut z = zip::ZipWriter::new(fs::File::create(&archive).unwrap());
        for (name, content) in files {
            fs::write(root.join(name), content).unwrap();
            z.start_file(
                format!("Example/{name}"),
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
            z.write_all(content.as_bytes()).unwrap();
        }
        z.finish().unwrap();
        let before = p.join("before.json");
        let after = p.join("after.json");
        let mut v = json!({"Version":1,"Customization":{},"GameProgress":{"Inventory":{"0":{"ItemData":"prior"}}}});
        fs::write(&before, v.to_string()).unwrap();
        v["GameProgress"]["Inventory"]["1"] = json!({"ItemData":"lit"});
        v["GameProgress"]["Inventory"]["2"] = json!({"ItemData":"dynamic"});
        fs::write(&after, v.to_string()).unwrap();
        for source in [&root, &archive] {
            let r = author(p, p, source, vec![after.clone()], None, true, None).unwrap();
            assert_eq!(r["rows"].as_array().unwrap().len(), 1);
            assert_eq!(r["rows"][0]["id"], "lit");
        }
        let run = |export| {
            author(
                p,
                p,
                &archive,
                vec![after.clone()],
                Some(before.clone()),
                false,
                export,
            )
        };
        let r = run(None).unwrap();
        assert_eq!(r["rows"].as_array().unwrap().len(), 2);
        assert_eq!(r["rows"][0]["checked"], false);
        let emit = |id: &str| {
            run(Some(Export {
                ticket: r["ticket"].as_str().unwrap().into(),
                folder: p.into(),
                mod_id: "Example".into(),
                name: "Mod".into(),
                version: "7".into(),
                selected: BTreeSet::from([("Item".into(), id.into())]),
            }))
        };
        assert!(emit("unused").is_err());
        emit("lit").unwrap();
        assert!(emit("lit").is_err());
        assert_eq!(
            manifest::read_package(&p.join(manifest::FILE))
                .unwrap()
                .summary()
                .entries,
            1
        );
    }
}
