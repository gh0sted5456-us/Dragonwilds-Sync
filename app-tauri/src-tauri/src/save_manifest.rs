use crate::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Read,
    path::Path,
};

pub const FILE: &str = "dragonwilds-sync.json";
const MAX: usize = 1024 * 1024;
const KINDS: &[&str] = &[
    "Item",
    "Recipe",
    "Building",
    "Spell",
    "Skill",
    "Prayer",
    "Quest",
    "Location",
    "Journal",
    "Mount",
    "Section",
    "Appearance",
];
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Declaration {
    #[serde(rename = "$schema", default, skip_serializing_if = "Option::is_none")]
    editor: Option<String>,
    pub schema: String,
    pub mod_id: String,
    pub name: String,
    pub version: String,
    pub save_ids: BTreeMap<String, Vec<String>>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub mod_id: String,
    pub name: String,
    pub version: String,
    pub entries: usize,
    pub fingerprint: String,
}

fn invalid() -> AppError {
    AppError::Config("Invalid dragonwilds-sync.json. Check the v1 schema, ID categories, duplicates and field lengths.".into())
}
pub(crate) fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 192
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-/#".contains(&b))
}
pub fn parse(data: &[u8]) -> AppResult<Declaration> {
    if data.len() > MAX {
        return Err(invalid());
    }
    let slice = data.strip_prefix(&[239, 187, 191]).unwrap_or(data);
    // Support unified Dragonwilds.Sync.Mod.v2 manifests that include saveIds
    if let Ok(Some(v2)) = crate::sync_manifest::parse_v2(slice) {
        if v2.save_ids.is_empty() {
            return Err(invalid());
        }
        let mut doc = Declaration {
            editor: v2.editor,
            schema: "Dragonwilds.Sync.Save.v1".into(),
            mod_id: v2.mod_meta.id.clone(),
            name: v2.mod_meta.name.unwrap_or_else(|| v2.mod_meta.id.clone()),
            version: v2.mod_meta.version.unwrap_or_else(|| "1.0.0".into()),
            save_ids: v2.save_ids,
        };
        let mut count = 0;
        for (kind, ids) in &mut doc.save_ids {
            count += ids.len();
            if !KINDS.contains(&kind.as_str())
                || ids.is_empty()
                || count > 16384
                || ids.iter().any(|id| !valid_id(id))
            {
                return Err(invalid());
            }
            ids.sort();
            if ids.windows(2).any(|p| p[0] == p[1]) {
                return Err(invalid());
            }
        }
        return Ok(doc);
    }
    let mut doc: Declaration = serde_json::from_slice(slice).map_err(|_| invalid())?;
    if doc.schema != "Dragonwilds.Sync.Save.v1"
        || doc.mod_id.len() > 96
        || !doc
            .mod_id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        || doc.mod_id.is_empty()
        || doc.name.trim().is_empty()
        || doc.name.chars().count() > 100
        || doc.name.chars().any(char::is_control)
        || doc.version.trim().is_empty()
        || doc.version.chars().count() > 64
        || doc.version.chars().any(char::is_control)
        || doc.save_ids.is_empty()
        || doc.editor.as_ref().is_some_and(|s| s.len() > 256)
    {
        return Err(invalid());
    }
    let mut count = 0;
    for (kind, ids) in &mut doc.save_ids {
        count += ids.len();
        if !KINDS.contains(&kind.as_str())
            || ids.is_empty()
            || count > 16384
            || ids.iter().any(|id| !valid_id(id))
        {
            return Err(invalid());
        }
        ids.sort();
        if ids.windows(2).any(|p| p[0] == p[1]) {
            return Err(invalid());
        }
    }
    Ok(doc)
}
impl Declaration {
    pub fn summary(&self) -> Summary {
        let fingerprint = hex::encode(Sha256::digest(
            serde_json::to_vec(&(&self.mod_id, &self.save_ids)).unwrap(),
        ));
        Summary {
            mod_id: self.mod_id.clone(),
            name: self.name.clone(),
            version: self.version.clone(),
            entries: self.save_ids.values().map(Vec::len).sum(),
            fingerprint,
        }
    }
}
fn read_limited(source: impl Read) -> AppResult<Declaration> {
    let mut buf = Vec::new();
    source.take((MAX + 1) as u64).read_to_end(&mut buf)?;
    parse(&buf)
}
pub fn find(content: &Path, wrapper: &Path) -> AppResult<Option<Declaration>> {
    for dir in [content, wrapper] {
        let path = dir.join(FILE);
        if path.is_file() {
            if !path.symlink_metadata()?.is_file() {
                return Err(invalid());
            }
            let mut buf = Vec::new();
            std::fs::File::open(path)?
                .take((2 * 1024 * 1024 + 1) as u64)
                .read_to_end(&mut buf)?;
            // A valid v2 unified manifest without saveIds is valid metadata-only, not an error.
            if let Ok(Some(v2)) = crate::sync_manifest::parse_v2(&buf) {
                if v2.save_ids.is_empty() {
                    return Ok(None);
                }
            }
            return parse(&buf).map(Some);
        }
    }
    Ok(None)
}
pub fn remember(root: &Path, doc: &Declaration) -> AppResult<Summary> {
    let summary = doc.summary();
    let folder = root.join("CleanSave/Mods");
    std::fs::create_dir_all(&folder)?;
    let file = folder.join(format!("{}.json", summary.fingerprint));
    if !file.exists() {
        super::clean_save::write_new(&file, &serde_json::to_vec(doc)?)?;
    }
    Ok(summary)
}
pub fn read_package(path: &Path) -> AppResult<Declaration> {
    let file = std::fs::File::open(path)?;
    if path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        let mut zip = zip::ZipArchive::new(file).map_err(|_| invalid())?;
        if zip.len() > 10000 {
            return Err(invalid());
        }
        let matches: Vec<_> = zip
            .file_names()
            .filter(|s| s.rsplit('/').next() == Some(FILE))
            .map(String::from)
            .collect();
        if matches.len() != 1 {
            return Err(AppError::Config(
                "Choose a ZIP with exactly one dragonwilds-sync.json.".into(),
            ));
        }
        let entry = zip.by_name(&matches[0]).map_err(|_| invalid())?;
        if entry.enclosed_name().is_none() || entry.size() > MAX as u64 {
            return Err(invalid());
        }
        return read_limited(entry);
    }
    read_limited(file)
}
#[tauri::command]
pub fn import_save_manifest(
    state: tauri::State<'_, crate::AppState>,
    path: String,
) -> AppResult<Summary> {
    let doc = read_package(Path::new(&path))?;
    remember(&state.data_dir, &doc)
}

// Index only declarative save identities. Textures, models and code are never
// candidates for removal. Older versions remain useful after uninstall.
pub type Owners = BTreeMap<String, BTreeMap<String, BTreeSet<String>>>;
pub fn claim(owners: &mut Owners, kind: &str, id: &str, owner: &str) {
    if valid_id(id) && !owner.is_empty() {
        owners
            .entry(kind.into())
            .or_default()
            .entry(id.into())
            .or_default()
            .insert(owner.to_owned());
    }
}
pub fn collect(root: &Path) -> AppResult<Owners> {
    let mut owned = Owners::new();
    let dir = root.join("CleanSave/Mods");
    if dir.is_dir() {
        for f in std::fs::read_dir(dir)? {
            let f = f?;
            if !f.file_type()?.is_file() || f.path().extension().is_none_or(|e| e != "json") {
                continue;
            }
            let doc = read_limited(std::fs::File::open(f.path())?)?;
            if f.path().file_stem().and_then(|s| s.to_str())
                != Some(doc.summary().fingerprint.as_str())
            {
                return Err(invalid());
            }
            for (kind, ids) in doc.save_ids {
                for id in ids {
                    claim(&mut owned, &kind, &id, &doc.mod_id)
                }
            }
        }
    }
    Ok(owned)
}

// Older RuneSchema packages can declare persistence fields directly in
// their data folders. Read only typed definitions, never scripts or PAKs.
fn extract_display_name(map: &serde_json::Map<String, serde_json::Value>) -> Option<String> {
    for key in [
        "DisplayName",
        "displayName",
        "display_name",
        "Name",
        "name",
        "Title",
        "title",
        "ItemName",
        "BuildingName",
        "RecipeName",
        "MountName",
        "SpellName",
        "QuestName",
        "FriendlyName",
    ] {
        if let Some(val) = map.get(key) {
            if let Some(s) = val.as_str() {
                let t = s.trim();
                if !t.is_empty() && t.len() <= 160 {
                    return Some(t.to_string());
                }
            } else if let Some(obj) = val.as_object() {
                for sub in ["LocalizedString", "SourceString", "en", "default", "text"] {
                    if let Some(s) = obj.get(sub).and_then(|x| x.as_str()) {
                        let t = s.trim();
                        if !t.is_empty() && t.len() <= 160 {
                            return Some(t.to_string());
                        }
                    }
                }
            }
        }
    }
    None
}

fn extract_internal_code(map: &serde_json::Map<String, serde_json::Value>) -> Option<String> {
    for key in [
        "RowName",
        "rowName",
        "row_name",
        "InternalName",
        "internalName",
        "internal_name",
        "Id",
        "id",
        "AssetName",
        "Code",
    ] {
        if let Some(s) = map.get(key).and_then(|x| x.as_str()) {
            let t = s.trim();
            if !t.is_empty() && t.len() <= 160 {
                return Some(t.to_string());
            }
        }
    }
    None
}

fn extract_persistence_id(map: &serde_json::Map<String, serde_json::Value>) -> Option<String> {
    for key in [
        "PersistenceID",
        "persistenceId",
        "persistence_id",
        "PersistenceId",
        "ItemData",
        "QuestId",
        "QuestLocationId",
        "BuildingId",
        "RecipeId",
        "MountId",
        "SpellId",
        "PrayerId",
    ] {
        if let Some(id) = map.get(key).and_then(|v| v.as_str()).filter(|s| valid_id(s)) {
            return Some(id.to_owned());
        }
    }
    None
}

pub(crate) fn definition_ids(value: &serde_json::Value, ids: &mut BTreeSet<String>) {
    match value {
        serde_json::Value::Object(map) => {
            if let Some(id) = extract_persistence_id(map) {
                ids.insert(id);
            }
            for child in map.values() {
                definition_ids(child, ids)
            }
        }
        serde_json::Value::Array(rows) => {
            for row in rows {
                definition_ids(row, ids)
            }
        }
        _ => {}
    }
}

fn collect_definition_labels(
    value: &serde_json::Value,
    kind: &str,
    mod_display: &str,
    file_stem: &str,
    labels: &mut BTreeMap<String, crate::rsdw_archive::RecordLabel>,
) {
    match value {
        serde_json::Value::Object(map) => {
            if let Some(id) = extract_persistence_id(map) {
                let code = extract_internal_code(map).or_else(|| {
                    (!file_stem.is_empty()).then(|| file_stem.to_string())
                });
                let name = extract_display_name(map)
                    .or_else(|| code.clone())
                    .unwrap_or_else(|| id.clone());
                labels.insert(
                    format!("{kind}:{id}"),
                    crate::rsdw_archive::RecordLabel {
                        id,
                        kind: kind.to_string(),
                        name,
                        code,
                        group: Some(mod_display.to_string()),
                        icon: None,
                        source: "installed_mod".into(),
                        mod_name: Some(mod_display.to_string()),
                    },
                );
            }
            for child in map.values() {
                collect_definition_labels(child, kind, mod_display, file_stem, labels);
            }
        }
        serde_json::Value::Array(rows) => {
            for row in rows {
                collect_definition_labels(row, kind, mod_display, file_stem, labels);
            }
        }
        _ => {}
    }
}

fn read_mod_display_name(dir: &Path, fallback: &str) -> String {
    if let Some(ident) = crate::mod_identity::read(dir) {
        if let Some(n) = ident.name.filter(|s| !s.trim().is_empty()) {
            return n;
        }
    }
    let mj = dir.join("mod.json");
    if mj.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&mj) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(n) = v
                    .get("name")
                    .or_else(|| v.get("title"))
                    .and_then(|x| x.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    return n.to_string();
                }
            }
        }
    }
    fallback.to_string()
}

const MOD_LABELS_FILE: &str = "mod-record-labels.json";

pub fn load_mod_labels(root: &Path) -> BTreeMap<String, crate::rsdw_archive::RecordLabel> {
    let p = root.join("CleanSave").join(MOD_LABELS_FILE);
    std::fs::read(p)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_mod_labels(
    root: &Path,
    new_labels: &BTreeMap<String, crate::rsdw_archive::RecordLabel>,
) -> AppResult<()> {
    if new_labels.is_empty() {
        return Ok(());
    }
    let dir = root.join("CleanSave");
    std::fs::create_dir_all(&dir)?;
    let mut merged = load_mod_labels(root);
    for (k, v) in new_labels {
        merged.insert(k.clone(), v.clone());
    }
    let dst = dir.join(MOD_LABELS_FILE);
    let tmp = tempfile::NamedTempFile::new_in(&dir)?;
    std::io::Write::write_all(&mut tmp.as_file(), &serde_json::to_vec(&merged)?)?;
    tmp.persist(&dst).map_err(|e| AppError::Io(e.error))?;
    Ok(())
}

fn legacy_manifest(
    dir: &Path,
    owner: &str,
    budget: &mut u64,
    labels: &mut BTreeMap<String, crate::rsdw_archive::RecordLabel>,
) -> Option<Declaration> {
    let mut save_ids = BTreeMap::new();
    let mut count = 0;
    let mod_display = read_mod_display_name(dir, owner);
    for (folder, kind) in [
        ("recipes", "Recipe"),
        ("journal", "Journal"),
        ("quests", "Quest"),
        ("buildings", "Building"),
        ("skills", "Skill"),
        ("spells", "Spell"),
        ("prayers", "Prayer"),
        ("items", "Item"),
        ("mounts", "Mount"),
        ("appearances", "Appearance"),
        ("locations", "Location"),
    ] {
        let base = dir.join(folder);
        if !base.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            continue;
        }
        let mut ids = BTreeSet::new();
        for entry in walkdir::WalkDir::new(base)
            .max_depth(4)
            .follow_links(false)
            .into_iter()
            .flatten()
            .take(1500)
        {
            let p = entry.path();
            if !entry.file_type().is_file()
                || !p.extension().is_some_and(|s| {
                    s.eq_ignore_ascii_case("json") || s.eq_ignore_ascii_case("jsonc")
                })
            {
                continue;
            }
            let size = entry.metadata().ok()?.len();
            if size > *budget || size > 4 * 1024 * 1024 {
                continue;
            }
            *budget -= size;
            let Ok(data) = std::fs::read_to_string(p) else {
                continue;
            };
            let low = data.to_ascii_lowercase();
            if !low.contains("persistenceid")
                && !low.contains("persistence_id")
                && !low.contains("itemdata")
                && !low.contains("questid")
                && !low.contains("buildingid")
                && !low.contains("recipeid")
                && !low.contains("mountid")
                && !low.contains("spellid")
                && !low.contains("prayerid")
            {
                continue;
            }
            let data = data
                .trim_start_matches('\u{feff}')
                .lines()
                .filter(|s| !s.trim_start().starts_with("//"))
                .collect::<Vec<_>>()
                .join("\n");
            if let Ok(value) = serde_json::from_str(&data) {
                definition_ids(&value, &mut ids);
                let stem = p
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                collect_definition_labels(&value, kind, &mod_display, stem, labels);
            }
        }
        count += ids.len();
        if count > 16384 {
            return None;
        }
        if !ids.is_empty() {
            save_ids.insert(kind.to_owned(), ids.into_iter().collect());
        }
    }
    if save_ids.is_empty() {
        return None;
    }
    let key = crate::mod_identity::read(dir)
        .map(|m| m.mod_id)
        .unwrap_or_else(|| owner.to_owned());
    let doc = Declaration {
        editor: None,
        schema: "Dragonwilds.Sync.Save.v1".into(),
        mod_id: key,
        name: mod_display,
        version: "local".into(),
        save_ids,
    };
    parse(&serde_json::to_vec(&doc).ok()?).ok()
}
pub fn index_installed(
    root: &Path,
    staged: &[(std::path::PathBuf, String)],
    runtime: Option<&Path>,
) -> AppResult<()> {
    let mut sources = staged.to_vec();
    if let Some(mods) = runtime {
        if let Ok(children) = std::fs::read_dir(mods) {
            for item in children.flatten().take(1024) {
                if item.file_type().is_ok_and(|t| t.is_dir()) {
                    sources.push((item.path(), item.file_name().to_string_lossy().into_owned()))
                }
            }
        }
    }
    let mut budget = 64 * 1024 * 1024;
    let mut labels = BTreeMap::new();
    for (dir, name) in sources {
        if !dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            continue;
        }
        let Ok(doc) = find(&dir, &dir) else { continue };
        // Always scan typed RuneSchema folders to capture human-readable labels even if dragonwilds-sync.json exists
        let legacy = legacy_manifest(&dir, &name, &mut budget, &mut labels);
        if let Some(record) = doc.or(legacy) {
            remember(root, &record)?;
        }
    }
    let _ = save_mod_labels(root, &labels);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn older_mod_index_only_reads_typed_records() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let folder = root.join("mods/Owner/journal");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(
            folder.join("notes.jsonc"),
            "// comment\n[{\"PersistenceID\":\"note_flag\"}]",
        )
        .unwrap();
        std::fs::write(
            root.join("mods/Owner/unrelated.json"),
            r#"{"PersistenceID":"unrelated"}"#,
        )
        .unwrap();
        index_installed(root, &[], Some(&root.join("mods"))).unwrap();
        let entries = collect(root).unwrap();
        assert_eq!(entries["Journal"].len(), 1);
        assert!(entries["Journal"]["note_flag"].contains("Owner"));
    }
    #[test]
    fn metadata_only_archive_and_mod_archives_match() {
        use std::io::Write;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("wrapped.zip");
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        zip.start_file(
            "Wrapped/dragonwilds-sync.json",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(include_bytes!("../../mod-author/dragonwilds-sync.json"))
            .unwrap();
        zip.start_file(
            "Wrapped/Scripts/main.lua",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(b"-- fixture only").unwrap();
        zip.finish().unwrap();
        let manifest = read_package(&path).unwrap();
        let scanned =
            crate::archive::inspect_archive(&path, root.path(), None, None, None, None, None)
                .unwrap();
        assert_eq!(scanned.suggested_name, "Example Camp Kit");
        assert_eq!(
            manifest.summary().fingerprint,
            scanned.save_manifest.unwrap().fingerprint
        );
    }
    #[test]
    fn declared_save_data_is_bounded_and_stable() {
        let example = include_bytes!("../../mod-author/dragonwilds-sync.json");
        let d = parse(example).unwrap();
        let summary = d.summary();
        let tmp = tempfile::tempdir().unwrap();
        remember(tmp.path(), &d).unwrap();
        let mut v: serde_json::Value = serde_json::from_slice(example).unwrap();
        v["version"] = serde_json::json!("2.0");
        v["saveIds"]["Item"].as_array_mut().unwrap().reverse();
        let read = |v: &serde_json::Value| parse(&serde_json::to_vec(v).unwrap());
        assert_eq!(read(&v).unwrap().summary().fingerprint, summary.fingerprint);
        assert!(!collect(tmp.path()).unwrap().is_empty());
        v["saveIds"]["Item"] = serde_json::json!(["duplicate", "duplicate"]);
        assert!(read(&v).is_err());
        v["saveIds"] = serde_json::json!({"GameProgress":["clear"]});
        assert!(read(&v).is_err());
    }
}
