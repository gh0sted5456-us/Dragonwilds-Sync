//! RSDW Archive catalog loader & live GitHub synchronizer.
//!
//! Combines the bundled RSDW Archive records (`character-records.json`, `vanilla-ids.json`,
//! `native-file-ids.json`) with an optional user-refreshed cache synced directly from
//! `RSDWArchive/RSDWTools` on GitHub. Provides both vanilla ID protection AND human-readable
//! display names / internal codes / categories for Character & World Save Cleanup.

use crate::{AppError, AppResult, AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::LazyLock,
};

const BUNDLED_RECORDS: &str = include_str!("../character-records.json");
const LIVE_CACHE_FILE: &str = "rsdw-archive-live.json";
const REPO_API_COMMIT: &str = "https://api.github.com/repos/RSDWArchive/RSDWTools/commits/main";
const RAW_BASE: &str = "https://raw.githubusercontent.com/RSDWArchive/RSDWTools";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordLabel {
    pub id: String,
    pub kind: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// "rsdw_archive" | "rsdw_archive_live" | "installed_mod" | "save_manifest"
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mod_name: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveArchiveCache {
    pub version: String,
    pub revision: String,
    pub synced_at: String,
    pub ids: BTreeMap<String, BTreeSet<String>>,
    pub appearance: BTreeMap<String, BTreeSet<String>>,
    pub labels: BTreeMap<String, RecordLabel>,
}

#[derive(Deserialize)]
struct BundledRecordRow {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    group: Option<String>,
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    icon: Option<String>,
}

#[derive(Deserialize)]
struct BundledRecordsDoc {
    version: String,
    #[serde(default)]
    tools: String,
    groups: BTreeMap<String, Vec<BundledRecordRow>>,
}

pub struct BundledArchiveIndex {
    pub version: String,
    pub revision: String,
    pub ids: BTreeMap<String, BTreeSet<String>>,
    pub labels: BTreeMap<String, RecordLabel>,
}

pub static BUNDLED_ARCHIVE: LazyLock<BundledArchiveIndex> = LazyLock::new(|| {
    let doc: BundledRecordsDoc =
        serde_json::from_str(BUNDLED_RECORDS).expect("bundled character-records.json");
    let mut ids: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut labels: BTreeMap<String, RecordLabel> = BTreeMap::new();
    for (kind, rows) in doc.groups {
        let bucket = ids.entry(kind.clone()).or_default();
        for row in rows {
            if row.id.is_empty() {
                continue;
            }
            bucket.insert(row.id.clone());
            let display = if !row.name.trim().is_empty() {
                row.name.trim().to_string()
            } else {
                row.code.clone().unwrap_or_else(|| row.id.clone())
            };
            let key = format!("{kind}:{}", row.id);
            labels.entry(key).or_insert(RecordLabel {
                id: row.id.clone(),
                kind: kind.clone(),
                name: display,
                code: row.code,
                group: row.group,
                icon: row.icon,
                source: "rsdw_archive".into(),
                mod_name: None,
            });
        }
    }
    BundledArchiveIndex {
        version: doc.version,
        revision: doc.tools,
        ids,
        labels,
    }
});

pub fn live_cache_path(root: &Path) -> PathBuf {
    root.join("CleanSave").join(LIVE_CACHE_FILE)
}

pub fn load_live_cache(root: &Path) -> Option<LiveArchiveCache> {
    let p = live_cache_path(root);
    let data = fs::read(p).ok()?;
    serde_json::from_slice::<LiveArchiveCache>(&data).ok()
}

pub fn merge_into_vanilla(
    root: &Path,
    native: &mut BTreeMap<String, BTreeSet<String>>,
    appearance: &mut BTreeMap<String, BTreeSet<String>>,
    labels: &mut BTreeMap<String, RecordLabel>,
) -> Value {
    // 1. Always merge bundled RSDW Archive records (includes 1,162 Buildings, 1,475 Journals, 11 Prayers, etc.)
    for (kind, set) in &BUNDLED_ARCHIVE.ids {
        native.entry(kind.clone()).or_default().extend(set.iter().cloned());
    }
    for (k, lbl) in &BUNDLED_ARCHIVE.labels {
        labels.entry(k.clone()).or_insert_with(|| lbl.clone());
    }

    // 2. Merge live GitHub-synced RSDW Archive cache if present
    if let Some(live) = load_live_cache(root) {
        let live_id_count: usize = live.ids.values().map(BTreeSet::len).sum();
        for (kind, set) in live.ids {
            native.entry(kind).or_default().extend(set);
        }
        for (slot, rows) in live.appearance {
            appearance.entry(slot).or_default().extend(rows);
        }
        for (k, lbl) in live.labels {
            labels.insert(k, lbl);
        }
        return json!({
            "source": "RSDWArchive/RSDWTools (live)",
            "version": live.version,
            "revision": live.revision,
            "syncedAt": live.synced_at,
            "liveRecords": live_id_count,
            "bundledRecords": BUNDLED_ARCHIVE.labels.len(),
        });
    }

    json!({
        "source": "RSDWArchive/RSDWTools (bundled)",
        "version": BUNDLED_ARCHIVE.version,
        "revision": BUNDLED_ARCHIVE.revision,
        "syncedAt": Value::Null,
        "liveRecords": 0,
        "bundledRecords": BUNDLED_ARCHIVE.labels.len(),
    })
}

pub fn lookup_label<'a>(
    labels: &'a BTreeMap<String, RecordLabel>,
    kind: &str,
    id: &str,
) -> Option<&'a RecordLabel> {
    labels
        .get(&format!("{kind}:{id}"))
        .or_else(|| labels.get(&format!("Item:{id}")))
        .or_else(|| labels.get(&format!("Building:{id}")))
        .or_else(|| labels.get(&format!("Recipe:{id}")))
        .or_else(|| labels.get(&format!("Spell:{id}")))
        .or_else(|| labels.get(&format!("Quest:{id}")))
        .or_else(|| labels.get(&format!("Journal:{id}")))
        .or_else(|| labels.get(&format!("Prayer:{id}")))
        .or_else(|| labels.get(&format!("Mount:{id}")))
        .or_else(|| labels.get(&format!("Skill:{id}")))
}

fn insert_live_record(
    cache: &mut LiveArchiveCache,
    kind: &str,
    id: &str,
    name: &str,
    code: Option<String>,
    group: Option<String>,
    icon: Option<String>,
) {
    let id = id.trim();
    if id.is_empty() || id.len() > 256 {
        return;
    }
    cache
        .ids
        .entry(kind.to_string())
        .or_default()
        .insert(id.to_string());
    let clean_name = name.trim();
    let display = if !clean_name.is_empty() {
        clean_name.to_string()
    } else {
        code.clone().unwrap_or_else(|| id.to_string())
    };
    cache.labels.insert(
        format!("{kind}:{id}"),
        RecordLabel {
            id: id.to_string(),
            kind: kind.to_string(),
            name: display,
            code,
            group,
            icon,
            source: "rsdw_archive_live".into(),
            mod_name: None,
        },
    );
}

fn parse_item_catalog(val: &Value, cache: &mut LiveArchiveCache) {
    let Some(tabs) = val.get("tabs").and_then(Value::as_object) else {
        return;
    };
    for tab in tabs.values() {
        let Some(items) = tab.get("items").and_then(Value::as_array) else {
            continue;
        };
        for item in items {
            let Some(id) = item
                .get("itemData")
                .or_else(|| item.get("persistence_id"))
                .and_then(Value::as_str)
            else {
                continue;
            };
            let name = item.get("name").and_then(Value::as_str).unwrap_or("");
            let group = item
                .get("category")
                .or_else(|| item.get("equipment"))
                .and_then(Value::as_str)
                .map(String::from);
            let code = item
                .get("sourcePath")
                .and_then(Value::as_str)
                .and_then(|s| s.rsplit('/').next())
                .map(|s| s.trim_end_matches(".json").to_string());
            let icon = item
                .get("iconPath")
                .and_then(Value::as_str)
                .and_then(|s| s.rsplit('/').next())
                .map(String::from);
            insert_live_record(cache, "Item", id, name, code, group, icon);
        }
    }
}

fn parse_recipes(val: &Value, cache: &mut LiveArchiveCache) {
    let Some(arr) = val.as_array() else { return };
    for rec in arr {
        if let Some(id) = rec.get("persistence_id").and_then(Value::as_str) {
            let name = rec
                .get("display_name")
                .or_else(|| rec.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let code = rec.get("name").and_then(Value::as_str).map(String::from);
            let icon = rec.get("icon").and_then(Value::as_str).map(String::from);
            insert_live_record(cache, "Recipe", id, name, code, Some("Recipe".into()), icon);
        }
        for key in ["items_created", "items_consumed"] {
            if let Some(items) = rec.get(key).and_then(Value::as_array) {
                for it in items {
                    if let Some(id) = it.get("persistence_id").and_then(Value::as_str) {
                        let name = it.get("display_name").and_then(Value::as_str).unwrap_or("");
                        let code = it.get("item_id").and_then(Value::as_str).map(String::from);
                        let icon = it.get("icon").and_then(Value::as_str).map(String::from);
                        insert_live_record(cache, "Item", id, name, code, None, icon);
                    }
                }
            }
        }
    }
}

fn parse_quests(val: &Value, cache: &mut LiveArchiveCache) {
    if let Some(v) = val.get("version").and_then(Value::as_str) {
        if !v.trim().is_empty() {
            cache.version = v.trim().to_string();
        }
    }
    let arr = val
        .get("quests")
        .and_then(Value::as_array)
        .or_else(|| val.as_array());
    let Some(arr) = arr else { return };
    for q in arr {
        if let Some(id) = q.get("persistence_id").and_then(Value::as_str) {
            let name = q
                .get("display_name")
                .or_else(|| q.get("internal_name"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let code = q
                .get("internal_name")
                .and_then(Value::as_str)
                .map(String::from);
            let group = q
                .get("quest_region")
                .and_then(Value::as_str)
                .map(String::from);
            insert_live_record(cache, "Quest", id, name, code, group, None);
        }
    }
}

fn parse_spells(val: &Value, cache: &mut LiveArchiveCache) {
    let Some(arr) = val.as_array() else { return };
    for sp in arr {
        if let Some(id) = sp.get("persistence_id").and_then(Value::as_str) {
            let name = sp
                .get("display_name")
                .or_else(|| sp.get("internal_name"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let code = sp
                .get("internal_name")
                .and_then(Value::as_str)
                .map(String::from);
            let icon = sp
                .get("spell_icon")
                .and_then(Value::as_str)
                .map(String::from);
            insert_live_record(cache, "Spell", id, name, code, Some("Spell".into()), icon);
        }
    }
}

fn parse_character_catalog(val: &Value, cache: &mut LiveArchiveCache) {
    let Some(obj) = val.as_object() else { return };
    for (slot, rows) in obj {
        let Some(arr) = rows.as_array() else { continue };
        let bucket = cache.appearance.entry(slot.clone()).or_default();
        for row in arr {
            if let Some(s) = row.as_str() {
                if !s.trim().is_empty() {
                    bucket.insert(s.trim().to_string());
                }
            }
        }
    }
}

#[tauri::command]
pub async fn rsdw_archive_catalog_status(state: tauri::State<'_, AppState>) -> AppResult<Value> {
    let root = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let live = load_live_cache(&root);
        Ok(json!({
            "bundledVersion": BUNDLED_ARCHIVE.version,
            "bundledRevision": BUNDLED_ARCHIVE.revision,
            "bundledRecords": BUNDLED_ARCHIVE.labels.len(),
            "liveVersion": live.as_ref().map(|l| &l.version),
            "liveRevision": live.as_ref().map(|l| &l.revision),
            "liveSyncedAt": live.as_ref().map(|l| &l.synced_at),
            "liveRecords": live.as_ref().map(|l| l.labels.len()).unwrap_or(0),
            "repoUrl": "https://github.com/RSDWArchive/RSDWTools",
        }))
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn sync_rsdw_archive_catalog(state: tauri::State<'_, AppState>) -> AppResult<Value> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(25))
        .user_agent("Dragonwilds-Sync/0.5")
        .build()
        .map_err(|e| AppError::Other(format!("HTTP client error: {e}")))?;

    // 1. Resolve latest commit SHA on RSDWArchive/RSDWTools main branch
    let commit_json: Value = client
        .get(REPO_API_COMMIT)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| AppError::Other(format!("Could not reach RSDW Archive on GitHub: {e}")))?
        .json()
        .await
        .map_err(|e| AppError::Other(format!("Invalid GitHub commit response: {e}")))?;

    let sha = commit_json["sha"]
        .as_str()
        .filter(|s| s.len() >= 7 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(|| AppError::Other("Missing commit SHA from RSDW Archive.".into()))?
        .to_string();

    let mut cache = LiveArchiveCache {
        version: BUNDLED_ARCHIVE.version.clone(),
        revision: sha.clone(),
        synced_at: chrono::Utc::now().to_rfc3339(),
        ids: BTreeMap::new(),
        appearance: BTreeMap::new(),
        labels: BTreeMap::new(),
    };

    // 2. Fetch official RSDWTools data catalogs pinned to that exact commit SHA
    let endpoints = [
        ("items", "website/tools/item-editor/data/catalog.json"),
        ("recipes", "website/tools/recipe-unlocker/data/recipes.json"),
        ("quests", "website/tools/quest-editor/data/quests.json"),
        ("spells", "website/tools/spell-editor/data/spells.json"),
        ("character", "website/tools/character-editor/data/character_catalog.json"),
    ];

    for (kind, rel) in endpoints {
        let url = format!("{RAW_BASE}/{sha}/{rel}");
        let resp = client
            .get(&url)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|e| AppError::Other(format!("Failed to download RSDW Archive {rel}: {e}")))?;
        let val: Value = resp
            .json()
            .await
            .map_err(|e| AppError::Other(format!("Invalid JSON in RSDW Archive {rel}: {e}")))?;
        match kind {
            "items" => parse_item_catalog(&val, &mut cache),
            "recipes" => parse_recipes(&val, &mut cache),
            "quests" => parse_quests(&val, &mut cache),
            "spells" => parse_spells(&val, &mut cache),
            "character" => parse_character_catalog(&val, &mut cache),
            _ => {}
        }
    }

    let total_records = cache.labels.len();
    let total_appearance: usize = cache.appearance.values().map(BTreeSet::len).sum();
    if total_records < 500 {
        return Err(AppError::Other(
            "RSDW Archive sync returned too few records; keeping existing catalog.".into(),
        ));
    }

    let root = state.data_dir.clone();
    let summary = json!({
        "version": cache.version,
        "revision": cache.revision,
        "syncedAt": cache.synced_at,
        "records": total_records,
        "appearanceRows": total_appearance,
        "items": cache.ids.get("Item").map(BTreeSet::len).unwrap_or(0),
        "recipes": cache.ids.get("Recipe").map(BTreeSet::len).unwrap_or(0),
        "quests": cache.ids.get("Quest").map(BTreeSet::len).unwrap_or(0),
        "spells": cache.ids.get("Spell").map(BTreeSet::len).unwrap_or(0),
    });

    tokio::task::spawn_blocking(move || {
        let dst = live_cache_path(&root);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        let bytes = serde_json::to_vec(&cache)?;
        let tmp = tempfile::NamedTempFile::new_in(dst.parent().unwrap())?;
        std::io::Write::write_all(&mut tmp.as_file(), &bytes)?;
        tmp.persist(&dst).map_err(|e| AppError::Io(e.error))?;
        Ok::<(), AppError>(())
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;

    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_archive_exposes_buildings_journals_prayers_and_names() {
        assert!(BUNDLED_ARCHIVE.ids["Building"].len() > 1000);
        assert!(BUNDLED_ARCHIVE.ids["Journal"].len() > 1000);
        assert!(BUNDLED_ARCHIVE.ids["Prayer"].len() >= 10);
        assert!(BUNDLED_ARCHIVE.ids["Item"].len() > 1500);
        let sample = lookup_label(&BUNDLED_ARCHIVE.labels, "Item", "oAUjCkgTFW7Xx9-8yDqUTw")
            .expect("Adamant Platebody lookup");
        assert_eq!(sample.name, "Adamant Platebody");
    }

    #[test]
    fn parses_live_rsdw_tools_payloads() {
        let mut cache = LiveArchiveCache::default();
        parse_item_catalog(
            &json!({"tabs":{"bag":{"items":[{"name":"Test Sword","itemData":"AbCdEfGhIjKlMnOpQrStUv","category":"Weapons","sourcePath":"data/items/ITEM_Test_Sword.json"}]}}}),
            &mut cache,
        );
        parse_recipes(
            &json!([{"name":"RECIPE_Test","persistence_id":"1234567890123456789012","display_name":"Test Recipe"}]),
            &mut cache,
        );
        parse_quests(
            &json!({"version":"1.2.0.0","quests":[{"persistence_id":"QqQqQqQqQqQqQqQqQqQqQq","display_name":"Dragon Trial","internal_name":"quest_trial"}]}),
            &mut cache,
        );
        parse_spells(
            &json!([{"persistence_id":"SsSsSsSsSsSsSsSsSsSsSs","display_name":"Arcane Surge","internal_name":"spell_surge"}]),
            &mut cache,
        );
        assert_eq!(cache.version, "1.2.0.0");
        assert_eq!(
            lookup_label(&cache.labels, "Item", "AbCdEfGhIjKlMnOpQrStUv")
                .unwrap()
                .name,
            "Test Sword"
        );
        assert_eq!(
            lookup_label(&cache.labels, "Quest", "QqQqQqQqQqQqQqQqQqQqQq")
                .unwrap()
                .name,
            "Dragon Trial"
        );
    }
}
