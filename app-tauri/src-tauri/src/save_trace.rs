//! Optional local evidence. A reference is never authority to change a save.
use crate::{models::ModRecord, save_manifest, AppError, AppResult};
use regex::bytes::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::Path,
    sync::{LazyLock, Mutex},
    time::Instant,
};
use tauri::Emitter;

static LOCK: Mutex<()> = Mutex::new(());
const LIMIT: usize = 50000;
const MAX_BYTES: u64 = 48 * 1024 * 1024;
const BLOCK: usize = 512 * 1024;
const OVERLAP: usize = 1024;
static CODE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i-u)\b(?:AsyncSaveGameToSlot|SaveGameToSlot|SaveGameToMemory|LoadGameFromSlot|WriteSaveGame|SetPersistenceID|AddToInventory|UnlockRecipe|UnlockSpell|SetQuestState|AddJournalEntry|SavePlayerData|SaveWorldData)\b"
).unwrap()
});
static ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r#"(?i-u)(?:persistence_?id|persistent_?id|recipe_?id|quest_?id|journal_?id|building_?id|item_?id|spell_?id|prayer_?id|skill_?id|mount_?id)\b["'\]\x00\s]{0,8}[:=]\s{0,12}["']?([a-z0-9_./:#-]{2,192})\b"#
).unwrap()
});
static ASSET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i-u)(?:/[a-z0-9_-]{2,80}/[a-z0-9_/.-]{0,240}|\b)(?:item|recipe|quest|journal|building|spell|lore|prayer|skill|mount|persist)_[-a-z0-9_]{2,110}\b"
).unwrap()
});

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct Finding {
    kind: String,
    value: String,
    file: String,
    first: String,
    last: String,
}
#[derive(Serialize, Deserialize)]
struct Revision {
    version: String,
    at: String,
    digest: String,
    files: usize,
    added: usize,
    seen: usize,
    limited: bool,
}
#[derive(Serialize, Deserialize, Default)]
struct Ledger {
    name: String,
    target: String,
    folder: String,
    lane: String,
    findings: BTreeMap<String, Finding>,
    history: Vec<Revision>,
}
#[derive(Default)]
struct Found {
    items: BTreeMap<String, (String, String, String)>,
    limited: bool,
    bytes: usize,
}
impl Found {
    fn add(&mut self, kind: &str, value: &str, file: &str) {
        let value = value.trim();
        if value.is_empty() || value.len() > 480 || value.chars().any(char::is_control) {
            return;
        }
        let key = format!("{kind}:{}", value.to_ascii_lowercase());
        if self.items.contains_key(&key) {
            return;
        }
        if self.items.len() >= LIMIT || self.bytes > 10 * 1024 * 1024 {
            self.limited = true;
            return;
        }
        let source: String = file.chars().take(256).collect();
        self.bytes += source.len() + value.len() + key.len();
        self.items.insert(key, (kind.into(), value.into(), source));
    }
    fn read(&mut self, data: &[u8], file: &str, until: usize) {
        for m in CODE.find_iter(data).take_while(|m| m.start() < until) {
            if self.limited {
                return;
            }
            self.add(
                "API reference",
                std::str::from_utf8(m.as_bytes()).unwrap_or(""),
                file,
            );
        }
        for cap in ID
            .captures_iter(data)
            .take_while(|m| m.get(0).unwrap().start() < until)
        {
            if self.limited {
                return;
            }
            let id = std::str::from_utf8(&cap[1]).unwrap_or("");
            if !matches!(
                id.to_ascii_lowercase().as_str(),
                "true" | "false" | "null" | "none" | "nil" | "self" | "undefined"
            ) {
                self.add("ID reference", id, file);
            }
        }
        for m in ASSET.find_iter(data).take_while(|m| m.start() < until) {
            if self.limited {
                return;
            }
            self.add(
                "Asset reference",
                std::str::from_utf8(m.as_bytes()).unwrap_or(""),
                file,
            );
        }
    }
    fn block(&mut self, data: &[u8], file: &str, until: usize) {
        self.read(data, file, until);
        // Recover ASCII identifiers stored as UE UTF-16LE strings at either alignment.
        if data.contains(&0) {
            for offset in 0..2 {
                if !data[offset..]
                    .chunks_exact(2)
                    .any(|c| c[1] == 0 && c[0].is_ascii_alphabetic())
                {
                    continue;
                }
                let narrow: Vec<_> = data[offset..]
                    .chunks_exact(2)
                    .map(|c| if c[1] == 0 { c[0] } else { 0 })
                    .collect();
                self.read(&narrow, file, until.saturating_sub(offset).div_ceil(2));
            }
        }
    }
}
fn fail(text: &str) -> AppError {
    AppError::Config(text.into())
}
fn dir(data: &Path) -> AppResult<std::path::PathBuf> {
    let p = data.join("SaveFingerprints");
    fs::create_dir_all(&p)?;
    validate(&p, true)?;
    Ok(p)
}
fn validate(path: &Path, directory: bool) -> AppResult<u64> {
    let meta = path.symlink_metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(fail("Linked fingerprint path."));
        }
    }
    if meta.is_symlink()
        || if directory {
            !meta.is_dir()
        } else {
            !meta.is_file()
        }
    {
        return Err(fail("Unexpected fingerprint path."));
    }
    Ok(meta.len())
}
fn read(path: &Path) -> AppResult<Ledger> {
    if validate(path, false)? > MAX_BYTES {
        return Err(fail("Fingerprint exceeds local limit."));
    }
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}
fn identity(m: &ModRecord, scope: &str) -> String {
    // Staged UUIDs survive updates. Unmanaged archives get a fresh UUID each time.
    let label = if scope == "Profile" {
        m.id.clone()
    } else {
        format!(
            "{}|{}|{}",
            scope
                .split('|')
                .take(2)
                .collect::<Vec<_>>()
                .join("|")
                .to_lowercase(),
            m.lane.as_str(),
            m.folder_name.to_lowercase()
        )
    };
    hex::encode(Sha256::digest(label.as_bytes()))
}
fn scan(
    data: &Path,
    m: &ModRecord,
    scope: &str,
    doc: Option<&save_manifest::Declaration>,
    mut emit: impl FnMut(u8, String),
) -> AppResult<String> {
    emit(0, "Indexing the installed package…".into());
    let (stamp, files) = crate::fingerprint::inventory(m)?;
    let root = Path::new(&m.staging_path);
    let mut total = 0u64;
    for file in &files {
        total = total.saturating_add(validate(&root.join(file), false)?)
    }
    let mut hash = Sha256::new();
    let mut index = super::Index {
        stamp: stamp.clone(),
        files: files.len(),
        ..Default::default()
    };
    let mut found = Found::default();
    let mut done = 0u64;
    let mut timer = Instant::now();
    let mut prev = 0;
    let mut logged = 0;
    let mut block = vec![0; BLOCK + OVERLAP];
    let mut metadata = crate::mod_author::Package::default();
    let mut skipped = 0;
    let mut packages = 0usize;
    for (i, rel) in files.iter().enumerate() {
        let name = rel.to_string_lossy();
        let file = root.join(rel);
        let size = validate(&file, false)?;
        let ext = rel
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        let inspect = matches!(
            ext.as_str(),
            "pak"
                | "utoc"
                | "ucas"
                | "uasset"
                | "uexp"
                | "umap"
                | "dll"
                | "lua"
                | "json"
                | "jsonc"
                | "txt"
                | "ini"
                | "cfg"
                | "csv"
                | "toml"
                | "js"
                | "xml"
                | "yaml"
                | "yml"
                | "cs"
                | "ubulk"
                | "bin"
        );
        if matches!(ext.as_str(), "pak" | "utoc" | "ucas") {
            packages += 1;
            if packages <= 10 {
                emit(
                    (done as f64 * 96. / total.max(1) as f64) as u8,
                    format!("Container · {name}"),
                );
            }
        }
        index.add_file(rel);
        hash.update(serde_json::to_vec(rel)?);
        let mut source = fs::File::open(&file)?;
        let mut left = size;
        let mut tail = 0;
        let mut carry = 0;
        let mut file_hash = Sha256::new();
        while left > 0 {
            let n = left.min(BLOCK as u64) as usize;
            let end = tail + n;
            source.read_exact(&mut block[tail..end])?;
            file_hash.update(&block[tail..end]);
            left -= n as u64;
            done += n as u64;
            let until = if left == 0 {
                end
            } else {
                end.saturating_sub(OVERLAP / 2)
            };
            if inspect && !found.limited {
                found.block(&block[..end], &name, until);
            }
            tail = end.min(OVERLAP / 2);
            block.copy_within(end - tail..end, 0);
            let percent = (done as f64 * 96. / total.max(1) as f64) as u8;
            if timer.elapsed().as_millis() > 140 || i == 0 && carry == 0 {
                let count = found.items.len();
                let extra = if count > prev {
                    format!(" · +{} clues", count - prev)
                } else {
                    String::new()
                };
                emit(
                    percent,
                    format!("[{}/{}] {}{}", i + 1, files.len(), name, extra),
                );
                if count > prev && logged < 36 {
                    for (kind, value, _) in found.items.values().filter(|v| v.2 == name).take(2) {
                        emit(percent, format!("{kind} · {value}"));
                        logged += 1;
                    }
                }
                prev = count;
                timer = Instant::now();
            }
            carry += 1;
        }
        hash.update(hex::encode(file_hash.finalize()).as_bytes());
        if matches!(ext.as_str(), "json" | "jsonc" | "txt")
            && metadata.add(rel, fs::File::open(&file)?).is_err()
        {
            skipped += 1
        }
    }
    for (kind, id) in &metadata.definitions {
        if !metadata
            .declared
            .as_ref()
            .is_some_and(|d| d.save_ids.get(kind).is_some_and(|ids| ids.contains(id)))
        {
            found.add(&format!("{kind} definition"), id, "Package metadata")
        }
    }
    if let Some(d) = doc.or(metadata.declared.as_ref()) {
        for (kind, ids) in &d.save_ids {
            for id in ids {
                found.add(&format!("Declared {kind}"), id, save_manifest::FILE)
            }
        }
    }
    // Prefer structured evidence over weaker matches in this scan only.
    let mut strongest = BTreeMap::new();
    let rank = |k: &str| match k {
        "Asset reference" => 1,
        "ID reference" => 2,
        k if k.ends_with(" definition") => 3,
        k if k.starts_with("Declared ") => 4,
        _ => 0,
    };
    for (kind, value, _) in found.items.values() {
        let best = strongest.entry(value.to_ascii_lowercase()).or_insert(0);
        *best = (*best).max(rank(kind));
    }
    found.items.retain(|_, (kind, value, _)| {
        rank(kind) == 0 || rank(kind) == strongest[&value.to_ascii_lowercase()]
    });
    if skipped > 0 {
        emit(
            97,
            format!("{} metadata files could not be parsed", skipped),
        )
    }
    if crate::fingerprint::inventory(m)?.0 != stamp {
        return Err(fail(
            "Files changed during scanning. Previous fingerprint kept.",
        ));
    }
    emit(
        98,
        format!(
            "Comparing {} findings with local history…",
            found.items.len()
        ),
    );
    let _guard = LOCK.lock().map_err(|_| fail("Fingerprint storage busy."))?;
    let folder = dir(data)?;
    let key = identity(m, scope);
    let dest = folder.join(format!("{key}.json"));
    let mut book = if dest.try_exists()? {
        read(&dest)?
    } else {
        Ledger::default()
    };
    book.name = m.name.clone();
    book.lane = m.lane.as_str().into();
    book.target = if let Some(label) = scope.split('|').nth(2) {
        format!(
            "{} · {}",
            scope.split('|').next().unwrap_or_default(),
            label
        )
    } else {
        scope.split('|').next().unwrap_or(scope).into()
    };
    book.folder = m.folder_name.clone();
    let before = book.findings.len();
    let seen = found.items.len();
    let mut shown = 0;
    for (id, (kind, value, file)) in found.items {
        if !book.findings.contains_key(&id) && shown < 12 {
            emit(98, format!("New {kind} · {value}"));
            shown += 1;
        }
        book.findings
            .entry(id)
            .and_modify(|f| f.last = m.version.clone())
            .or_insert(Finding {
                kind,
                value,
                file,
                first: m.version.clone(),
                last: m.version.clone(),
            });
    }
    let added = book.findings.len() - before;
    index.digest = hex::encode(hash.finalize());
    index.identity = metadata.identity.map(|x| x.mod_id);
    if let Some(d) = doc.or(metadata.declared.as_ref()) {
        index.declaration(d)
    }
    index.ids.extend(
        metadata
            .definitions
            .iter()
            .map(|(_, id)| id.to_ascii_lowercase()),
    );
    book.history.push(Revision {
        version: m.version.clone(),
        at: chrono::Utc::now().to_rfc3339(),
        digest: index.digest.clone(),
        files: files.len(),
        added,
        seen,
        limited: found.limited || skipped > 0,
    });
    let bytes = serde_json::to_vec(&book)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(fail("Fingerprint full. Previous history was preserved."));
    }
    let mut tmp = tempfile::NamedTempFile::new_in(&folder)?;
    use std::io::Write;
    tmp.write_all(&bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(&dest).map_err(|e| e.error)?;
    if scope == "Profile" {
        super::write(data, m, &index)?;
    }
    Ok(format!(
        "{} new · {} previously recorded · {} total{}",
        added,
        before,
        book.findings.len(),
        if skipped > 0 || found.limited {
            " · Partial scan"
        } else {
            ""
        }
    ))
}

pub(crate) fn run(
    app: &tauri::AppHandle,
    data: &Path,
    m: &ModRecord,
    scope: &str,
    doc: Option<&save_manifest::Declaration>,
) {
    let report = |percent: u8, line: String, failed: bool| {
        let _ = app.emit_to(
            "main",
            "save-trace",
            serde_json::json!({"name":m.name,"percent":percent,"line":line,"failed":failed}),
        );
    };
    let result = scan(data, m, scope, doc, |n, line| report(n, line, false));
    match result {
        Ok(text) => report(100, text, false),
        Err(e) => report(
            100,
            format!("Installed. Fingerprint incomplete · {e}"),
            true,
        ),
    }
}

#[tauri::command]
pub async fn save_fingerprints(
    state: tauri::State<'_, crate::AppState>,
    id: Option<String>,
) -> AppResult<serde_json::Value> {
    let data = state.data_dir.clone();
    tokio::task::spawn_blocking(move||{
        let folder=dir(&data)?;
        if let Some(id)=id{
          if id.len()!=64||!id.bytes().all(|c|c.is_ascii_hexdigit()){return Err(fail("Unknown fingerprint."))}
          let book=read(&folder.join(format!("{id}.json")))?;
          return Ok(serde_json::to_value(book)?)
        }
        let mut rows=vec![];
        for file in fs::read_dir(folder)?{
           let path=file?.path();
           let Some(key)=path.file_stem().and_then(|n|n.to_str())else{continue};
           if path.extension().is_none_or(|e|e!="json")||key.len()!=64||!key.bytes().all(|c|c.is_ascii_hexdigit()){continue}
           if let Ok(book)=read(&path){
             rows.push(serde_json::json!({"id":key,"name":book.name,"target":book.target,"folder":book.folder,"lane":book.lane,"count":book.findings.len(),"latest":book.history.last()}))
           }
        }
        Ok(serde_json::Value::Array(rows))
    }).await.map_err(|e|AppError::Other(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(p: &Path) -> ModRecord {
        ModRecord {
            id: "test-1".into(),
            name: "Sample".into(),
            folder_name: "Sample".into(),
            version: "1".into(),
            author: String::new(),
            lane: crate::models::ModLane::RuneschemaMod,
            is_master: false,
            staging_path: p.display().to_string(),
            archive_name: None,
            nexus_mod_id: None,
            nexus_file_id: None,
            nexus_url: None,
            endorse_status: crate::models::EndorseStatus::Unendorsed,
            launched_with_mod: false,
            fomod_choices_json: None,
            tags: vec![],
            installed_at: "1".into(),
        }
    }
    #[test]
    fn keeps_prior_ids_and_current_crash_index_separate() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        let p = data.join("Sample");
        let mut m = fixture(&p);
        fs::create_dir_all(p.join("Items")).unwrap();
        fs::write(p.join("Items/A.json"), br#"{"PersistenceID":"Ruby_012"}"#).unwrap();
        let mut blob = vec![0; BLOCK - 7];
        blob.extend_from_slice(b"SaveGameToSlot\0/Gold/Items/ITEM_Golden\0");
        blob.extend(
            "QuestID = \"Knight_012\""
                .encode_utf16()
                .flat_map(u16::to_le_bytes),
        );
        fs::write(p.join("sample.pak"), &blob).unwrap();
        let mut progress = vec![];
        scan(data, &m, "Profile", None, |n, _| progress.push(n)).unwrap();
        assert!(progress.is_sorted());
        let key = dir(data)
            .unwrap()
            .join(format!("{}.json", identity(&m, "Profile")));
        let one = read(&key).unwrap();
        for id in [
            "Ruby_012",
            "SaveGameToSlot",
            "/Gold/Items/ITEM_Golden",
            "Knight_012",
        ] {
            assert!(one.findings.values().any(|f| f.value == id), "{id}");
        }
        m.version = "2".into();
        fs::write(
            p.join("Items/A.json"),
            br#"{"PersistenceID":"Emerald_012"}"#,
        )
        .unwrap();
        scan(data, &m, "Profile", None, |_, _| {}).unwrap();
        scan(data, &m, "Profile", None, |_, _| {}).unwrap();
        let two = read(&key).unwrap();
        assert!(two.history[1].added > 0);
        assert_eq!(two.history[2].added, 0);
        assert!(two
            .findings
            .values()
            .any(|v| v.value == "Ruby_012" && v.last == "1"));
        assert!(two
            .findings
            .values()
            .any(|v| v.value == "Emerald_012" && v.first == "2"));
        assert!(two
            .findings
            .values()
            .any(|v| v.value == "SaveGameToSlot" && v.first == "1" && v.last == "2"));
        let index: super::super::Index =
            serde_json::from_slice(&fs::read(super::super::key(data, &m)).unwrap()).unwrap();
        assert!(index.ids.contains("emerald_012") && !index.ids.contains("ruby_012"));
        assert_eq!(index.digest, two.history[2].digest);
        fs::write(&key, b"damaged").unwrap();
        assert!(scan(data, &m, "Profile", None, |_, _| {}).is_err());
        assert_eq!(fs::read(key).unwrap(), b"damaged");
    }
    #[test]
    fn scopes_follow_target_not_temp_record() {
        let mut m = fixture(Path::new("."));
        let id = identity(&m, "Game|Steam");
        m.id = "new-uuid".into();
        assert_eq!(id, identity(&m, "Game|Steam"));
        assert_ne!(id, identity(&m, "Server|world"));
        assert_ne!(id, identity(&m, "Game|Xbox"));
    }
}
