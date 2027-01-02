//! Character-only export. A missing entry is not evidence of mod ownership.
use crate::{
    save_manifest::{claim, collect, Owners},
    AppError, AppResult, AppState,
};
#[path="character_builder.rs"]
pub mod builder;
const NATIVE: &str = include_str!("../native-file-ids.json");
#[derive(Deserialize, Serialize, Clone, Copy, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Targeted,
    #[default]
    Confirmed,
    Vanilla,
}
#[derive(Default, Serialize, Deserialize)]
pub struct Policy {
    #[serde(default)]
    level: Level,
    #[serde(default)]
    owners: BTreeSet<String>,
}
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};

const BUNDLED: &str = include_str!("../vanilla-ids.json");
const LIMIT: u64 = 64 * 1024 * 1024;
type Ids = BTreeMap<String, BTreeSet<String>>;
fn bad(msg: &str) -> AppError {
    AppError::Config(msg.into())
}
fn malformed() -> AppError {
    bad("Unrecognized character data. Use a Dragonwilds character JSON or a decoded character save.")
}
fn hash(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}
fn bytes(path: &Path) -> AppResult<Vec<u8>> {
    let meta = path.symlink_metadata()?;
    if !meta.is_file() || meta.len() > LIMIT {
        return Err(malformed());
    }
    limited(fs::File::open(path)?)
}
fn limited(input: impl Read) -> AppResult<Vec<u8>> {
    let mut buf = Vec::new();
    input.take(LIMIT + 1).read_to_end(&mut buf)?;
    if buf.len() as u64 > LIMIT {
        return Err(malformed());
    }
    Ok(buf)
}

#[derive(Clone, Copy)]
pub(crate) enum Encoding {
    Utf8,
    Bom,
    Wide,
    ZlibUtf8([u8; 12]),
    ZlibBom([u8; 12]),
    ZlibWide([u8; 12]),
}
impl Encoding {
    fn is_compressed(self) -> bool {
        matches!(
            self,
            Encoding::ZlibUtf8(_) | Encoding::ZlibBom(_) | Encoding::ZlibWide(_)
        )
    }
    fn label(self) -> &'static str {
        match self {
            Encoding::Utf8 => "UTF-8 JSON",
            Encoding::Bom => "UTF-8 BOM JSON",
            Encoding::Wide => "UTF-16LE JSON",
            Encoding::ZlibUtf8(_) | Encoding::ZlibBom(_) | Encoding::ZlibWide(_) => {
                "Compressed .sav (zlib)"
            }
        }
    }
}
pub(crate) fn decode(input: &[u8]) -> AppResult<(Value, Encoding)> {
    let expanded;
    let zlib_header: Option<[u8; 12]>;
    let data = if input.len() > 14
        && input[12] == 0x78
        && matches!(input[13], 1 | 94 | 156 | 218)
        && !matches!(input[0], b'{' | 0xff | 0xef)
    {
        let mut hdr = [0u8; 12];
        hdr.copy_from_slice(&input[..12]);
        zlib_header = Some(hdr);
        expanded = limited(flate2::read::ZlibDecoder::new(&input[12..]))?;
        expanded.as_slice()
    } else {
        zlib_header = None;
        input
    };
    let (v, enc) = if let Some(wide) = data.strip_prefix(&[255, 254]) {
        if wide.len() % 2 != 0 {
            return Err(malformed());
        }
        let text = String::from_utf16(
            &wide
                .chunks_exact(2)
                .map(|b| u16::from_le_bytes([b[0], b[1]]))
                .collect::<Vec<_>>(),
        )
        .map_err(|_| malformed())?;
        (
            serde_json::from_str::<Value>(&text).map_err(|_| malformed())?,
            match zlib_header {
                Some(h) => Encoding::ZlibWide(h),
                None => Encoding::Wide,
            },
        )
    } else {
        let plain = data.strip_prefix(&[239, 187, 191]).unwrap_or(data);
        let has_bom = plain.len() != data.len();
        (
            serde_json::from_slice::<Value>(plain).map_err(|_| malformed())?,
            match (zlib_header, has_bom) {
                (Some(h), true) => Encoding::ZlibBom(h),
                (Some(h), false) => Encoding::ZlibUtf8(h),
                (None, true) => Encoding::Bom,
                (None, false) => Encoding::Utf8,
            },
        )
    };
    if !v["GameProgress"].is_object()
        || !v["Customization"].is_object()
        || !v["GameProgress"]["Inventory"].is_object()
        || v["Version"].as_u64().is_none()
    {
        return Err(malformed());
    }
    Ok((v, enc))
}
pub(crate) fn encode(v: &Value, enc: Encoding) -> AppResult<Vec<u8>> {
    let text = serde_json::to_string_pretty(v)?;
    let plain = match enc {
        Encoding::Utf8 | Encoding::ZlibUtf8(_) => text.into_bytes(),
        Encoding::Bom | Encoding::ZlibBom(_) => [&[239, 187, 191][..], text.as_bytes()].concat(),
        Encoding::Wide | Encoding::ZlibWide(_) => [255, 254]
            .into_iter()
            .chain(text.encode_utf16().flat_map(u16::to_le_bytes))
            .collect(),
    };
    match enc {
        Encoding::ZlibUtf8(hdr) | Encoding::ZlibBom(hdr) | Encoding::ZlibWide(hdr) => {
            let mut encoder = flate2::write::ZlibEncoder::new(
                hdr.to_vec(),
                flate2::Compression::default(),
            );
            encoder.write_all(&plain)?;
            Ok(encoder.finish()?)
        }
        _ => Ok(plain),
    }
}
#[derive(Deserialize)]
struct Catalog {
    version: String,
    ids: Ids,
    appearance: Ids,
}
#[derive(Deserialize, Serialize)]
struct Reference {
    version: u64,
    fingerprint: String,
    ids: Ids,
}

fn add(ids: &mut Ids, kind: &str, id: &str) {
    if !id.is_empty() && id.len() < 512 {
        ids.entry(kind.into()).or_default().insert(id.into());
    }
}
fn known(ids: &Ids, kind: &str, id: &str) -> bool {
    ids.get(kind).is_some_and(|s| s.contains(id))
}
fn local_catalog(
    dir: &Path,
    native: &mut Ids,
    owned: &mut Owners,
    labels: &mut BTreeMap<String, crate::rsdw_archive::RecordLabel>,
) -> AppResult<usize> {
    let mut count = 0;
    let recovery = dir.join("recovery-catalog.json");
    if recovery.is_file() {
        let rows: Value = serde_json::from_slice(&bytes(&recovery)?)?;
        for (id, row) in rows["items"].as_object().ok_or_else(malformed)? {
            let owner = row["modName"].as_str().unwrap_or_default().trim();
            let display = row
                .get("displayName")
                .or_else(|| row.get("name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            if owner.eq_ignore_ascii_case("Dragonwilds") || owner.eq_ignore_ascii_case("Vanilla") {
                add(native, "Item", id);
                if let Some(name) = display {
                    labels.entry(format!("Item:{id}")).or_insert(
                        crate::rsdw_archive::RecordLabel {
                            id: id.clone(),
                            kind: "Item".into(),
                            name,
                            code: None,
                            group: Some("Dragonwilds".into()),
                            icon: None,
                            source: "rsdw_archive".into(),
                            mod_name: None,
                        },
                    );
                }
            } else if !owner.is_empty() && !owner.eq_ignore_ascii_case("Unknown") {
                claim(owned, "Item", id, owner);
                if let Some(name) = display {
                    labels.entry(format!("Item:{id}")).or_insert(
                        crate::rsdw_archive::RecordLabel {
                            id: id.clone(),
                            kind: "Item".into(),
                            name,
                            code: None,
                            group: Some(owner.to_string()),
                            icon: None,
                            source: "installed_mod".into(),
                            mod_name: Some(owner.to_string()),
                        },
                    );
                }
            }
        }
        count += 1;
    }
    let attribution = dir.join("cleanup/attribution-catalog.json");
    if attribution.is_file() {
        let rows: Value = serde_json::from_slice(&bytes(&attribution)?)?;
        for (id, row) in rows["Entries"].as_object().ok_or_else(malformed)? {
            if let (Some(kind), Some(owner)) = (row["Kind"].as_str(), row["Mod"].as_str()) {
                if !matches!(
                    owner.trim().to_lowercase().as_str(),
                    "" | "vanilla" | "dragonwilds" | "unknown"
                ) {
                    claim(owned, kind, id, owner);
                    if let Some(name) = row
                        .get("Name")
                        .or_else(|| row.get("DisplayName"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        labels.entry(format!("{kind}:{id}")).or_insert(
                            crate::rsdw_archive::RecordLabel {
                                id: id.clone(),
                                kind: kind.to_string(),
                                name: name.to_string(),
                                code: None,
                                group: Some(owner.to_string()),
                                icon: None,
                                source: "installed_mod".into(),
                                mod_name: Some(owner.to_string()),
                            },
                        );
                    }
                }
            }
        }
        count += 1;
    }
    Ok(count)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AuditRecordDetail {
    id: String,
    kind: String,
    status: String, // "vanilla" | "modded_removed" | "modded_kept" | "unknown_removed" | "unknown_kept"
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    group: Option<String>,
    source: String,
    owners: Vec<String>,
    locations: Vec<String>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Audit {
    changes: BTreeMap<String, usize>,
    unverified: Ids,
    kept: usize,
    kept_by_kind: BTreeMap<String, usize>,
    extension_sections: Vec<String>,
    #[serde(skip)]
    observed: Ids,
    removed: Ids,
    matched: BTreeMap<String, Ids>,
    #[serde(skip)]
    detail_map: BTreeMap<(String, String), AuditRecordDetail>,
    details: Vec<AuditRecordDetail>,
}
impl Audit {
    fn changed(&mut self, label: &str) {
        *self.changes.entry(label.to_owned()).or_default() += 1
    }
    fn record_detail(
        &mut self,
        kind: &str,
        id: &str,
        status: &str,
        location: &str,
        owners: Option<&BTreeSet<String>>,
        registry: &Registry,
    ) {
        let key = (kind.to_string(), id.to_string());
        let entry = self.detail_map.entry(key).or_insert_with(|| {
            let lbl = crate::rsdw_archive::lookup_label(&registry.labels, kind, id);
            let owner_vec: Vec<String> = owners
                .map(|o| o.iter().cloned().collect())
                .unwrap_or_else(|| {
                    lbl.and_then(|l| l.mod_name.clone())
                        .into_iter()
                        .collect()
                });
            let source = if status == "vanilla" {
                lbl.map(|l| l.source.clone())
                    .unwrap_or_else(|| "rsdw_archive".into())
            } else if !owner_vec.is_empty() {
                lbl.map(|l| l.source.clone())
                    .unwrap_or_else(|| "save_manifest".into())
            } else {
                "unknown".into()
            };
            AuditRecordDetail {
                id: id.to_string(),
                kind: kind.to_string(),
                status: status.to_string(),
                name: lbl.map(|l| l.name.clone()),
                code: lbl.and_then(|l| l.code.clone()),
                group: lbl.and_then(|l| l.group.clone()),
                source,
                owners: owner_vec,
                locations: Vec::new(),
            }
        });
        // Upgrade status if removed in any location
        if status.ends_with("_removed") {
            entry.status = status.to_string();
        }
        if !location.is_empty() && !entry.locations.iter().any(|l| l == location) {
            entry.locations.push(location.to_string());
        }
    }
    fn remove_at(&mut self, kind: &str, id: &str, location: &str, registry: &Registry) -> bool {
        if matches!(id, "" | "None" | "Invalid" | "AAAAAAAAAAAAAAAAAAAAAA") {
            return false;
        }
        add(&mut self.observed, kind, id);
        if known(&registry.native, kind, id) || known(&registry.native, "Native", id) {
            self.kept += 1;
            *self.kept_by_kind.entry(kind.to_string()).or_default() += 1;
            self.record_detail(kind, id, "vanilla", location, None, registry);
            return false;
        }
        let owners = registry.mods.get(kind).and_then(|group| group.get(id));
        if let Some(list) = owners {
            for m in list {
                add(self.matched.entry(m.clone()).or_default(), kind, id);
            }
        }
        let target =
            owners.is_some_and(|list| list.iter().all(|m| registry.policy.owners.contains(m)));
        let remove = match registry.policy.level {
            Level::Targeted => target,
            Level::Confirmed => owners.is_some() || known(&registry.selected, kind, id),
            // Location keys use UE names. Preserve unknown names without
            // ownership evidence when they aren't persistence GUIDs.
            Level::Vanilla => kind != "Location" || owners.is_some() || id.len() == 22,
        };
        if remove {
            self.changed(kind);
            add(&mut self.removed, kind, id);
            let st = if owners.is_some() {
                "modded_removed"
            } else {
                "unknown_removed"
            };
            self.record_detail(kind, id, st, location, owners, registry);
            return true;
        }
        if owners.is_none() {
            add(&mut self.unverified, kind, id);
            self.record_detail(kind, id, "unknown_kept", location, None, registry);
        } else {
            self.record_detail(kind, id, "modded_kept", location, owners, registry);
        }
        false
    }
    fn finalize_details(&mut self) {
        let mut list: Vec<AuditRecordDetail> = self.detail_map.values().cloned().collect();
        // Order: modded/unknown first (most actionable), then vanilla alphabetically
        list.sort_by(|a, b| {
            let rank = |s: &str| match s {
                "modded_removed" => 0,
                "modded_kept" => 1,
                "unknown_removed" => 2,
                "unknown_kept" => 3,
                _ => 4,
            };
            rank(&a.status)
                .cmp(&rank(&b.status))
                .then_with(|| a.kind.cmp(&b.kind))
                .then_with(|| {
                    a.name
                        .as_deref()
                        .unwrap_or(&a.id)
                        .cmp(b.name.as_deref().unwrap_or(&b.id))
                })
        });
        self.details = list;
    }
}
struct Registry {
    native: Ids,
    mods: Owners,
    policy: Policy,
    selected: Ids,
    appearance: Ids,
    labels: BTreeMap<String, crate::rsdw_archive::RecordLabel>,
}
fn ownership(raw: &mut Value, kind: &str, registry: &mut Registry) -> AppResult<()> {
    ownership_bounded(raw, kind, registry, 0)
}

fn ownership_bounded(raw: &mut Value, kind: &str, registry: &mut Registry, depth: usize) -> AppResult<()> {
    if depth >= 32 {
        return Err(malformed());
    }
    match raw {
        Value::Array(rows) => {
            for row in rows {
                ownership_bounded(row, kind, registry, depth + 1)?;
            }
        }
        Value::String(data) => {
            let mut object: Value = serde_json::from_str(data).map_err(|_| malformed())?;
            if !object.is_object() {
                return Err(malformed());
            }
            ownership_bounded(&mut object, kind, registry, depth + 1)?;
            if registry.policy.level == Level::Targeted && !registry.policy.owners.is_empty() {
                *data = serde_json::to_string(&object)?;
            }
        }
        Value::Object(map) => {
            for field in ["Entries", "Quests", "Locations", "QuestLocations"] {
                if let Some(rows) = map.get_mut(field).and_then(Value::as_array_mut) {
                    rows.retain(|entry| {
                        let owner = entry
                            .get("Mod")
                            .and_then(Value::as_str)
                            .unwrap_or("RuneSchema");
                        let k = if field.contains("Location") {
                            "Location"
                        } else {
                            kind
                        };
                        let Some(id) = entry
                            .get("Id")
                            .or_else(|| entry.get("QuestId"))
                            .or_else(|| entry.get("QuestLocationId"))
                            .and_then(Value::as_str)
                        else {
                            return true;
                        };
                        claim(&mut registry.mods, k, id, owner);
                        !registry.policy.owners.contains(owner)
                    });
                }
            }
        }
        _ => return Err(malformed()),
    }
    Ok(())
}

fn appearance(source: &mut Value, registry: &Registry, audit: &mut Audit) -> AppResult<()> {
    let Some(data) = source.pointer_mut("/Customization/CustomizationData") else {
        return Ok(());
    };
    let data = data.as_object_mut().ok_or_else(malformed)?;
    let female = data
        .get("BodyType")
        .and_then(|v| v["rowName"].as_str())
        .is_some_and(|s| s.to_ascii_lowercase().contains("female"));
    for (name, value) in data {
        let Some(rows) = registry.appearance.get(name) else {
            continue;
        };
        let row = value["rowName"].as_str().ok_or_else(malformed)?;
        let table = value["dataTable"].as_str().ok_or_else(malformed)?;
        let stem = match name.as_str() {
            "Head" => "FaceType",
            "HairPreset" => "HairPresets",
            "FacialHairPreset" => "FacialHairPresets",
            _ => name.as_str(),
        };
        let table_name = format!("DT_Customization_{stem}");
        let expected=format!("/Script/Engine.DataTable'/Game/Gameplay/Character/Player/Customization/{table_name}.{table_name}'");
        if rows.contains(row) && table == expected {
            continue;
        }
        let key = format!("{name}:{row}");
        if registry.policy.level == Level::Targeted
            && !audit.remove_at("Appearance", &key, &format!("Appearance ({name})"), registry)
        {
            continue;
        }
        if registry.policy.level != Level::Targeted {
            let owners = registry.mods.get("Appearance").and_then(|m| m.get(&key));
            if let Some(owners) = owners {
                for owner in owners {
                    add(
                        audit.matched.entry(owner.clone()).or_default(),
                        "Appearance",
                        &key,
                    );
                }
            }
            add(&mut audit.removed, "Appearance", &key);
            audit.record_detail(
                "Appearance",
                &key,
                if owners.is_some() {
                    "modded_removed"
                } else {
                    "unknown_removed"
                },
                &format!("Appearance ({name})"),
                owners,
                registry,
            );
        }
        let default = match name.as_str() {
            "Head" | "BodyType" => {
                if female {
                    "female_A_01"
                } else {
                    "male_A_01"
                }
            }
            "HairPreset" => "Preset_None",
            "FacialHairPreset" => {
                if female {
                    "F_A_PresetNone"
                } else {
                    "M_A_PresetNone"
                }
            }
            "SkinTone" => "SkinTone1",
            _ => "Color1",
        };
        let replacement = rows
            .get(default)
            .or_else(|| rows.first())
            .ok_or_else(malformed)?;
        audit.changed(&format!("Appearance · {name} → {replacement}"));
        value["dataTable"] = json!(expected);
        value["rowName"] = json!(replacement);
    }
    Ok(())
}

fn clean(doc: &mut Value, reg: &mut Registry) -> AppResult<Audit> {
    let mut audit = Audit::default();
    appearance(doc, reg, &mut audit)?;
    // Extension payloads may contain disabled items which the mod would restore.
    for key in ["J4SSaves", "RSSaves", "RuneSchemaOwnership"] {
        if doc.get(key).is_some() {
            audit.extension_sections.push(key.to_string());
        }
        for section in ["sections", "mods"] {
            if let Some(records) = doc
                .get_mut(key)
                .and_then(|d| d.get_mut(section))
                .and_then(Value::as_object_mut)
            {
                records.retain(|id, _| {
                    if !reg
                        .mods
                        .get("Section")
                        .is_some_and(|ids| ids.contains_key(id))
                    {
                        claim(&mut reg.mods, "Section", id, id);
                    }
                    !audit.remove_at("Section", id, &format!("{key}.{section}"), reg)
                });
            }
        }
        if reg.policy.level != Level::Targeted
            && doc
                .as_object_mut()
                .ok_or_else(malformed)?
                .remove(key)
                .is_some()
        {
            audit.changed(key)
        }
    }
    let game = &mut doc["GameProgress"];
    for (section, kind) in [("Journal", "Journal"), ("QuestProgress", "Quest")] {
        if let Some(map) = game.get_mut(section).and_then(Value::as_object_mut) {
            if let Some(raw) = map.get_mut("RuneSchemaOwnership") {
                ownership(raw, kind, reg)?;
                if reg.policy.level != Level::Targeted {
                    map.remove("RuneSchemaOwnership");
                    audit.changed(&format!("{section} · mod ownership"));
                }
            }
        }
    }
    let mut slots = BTreeSet::new();
    for name in ["Inventory", "PersonalInventory", "Loadout"] {
        let Some(rows) = game.get_mut(name) else {
            continue;
        };
        let rows = rows.as_object_mut().ok_or_else(malformed)?;
        let mut remove = Vec::new();
        for (slot, item) in rows.iter() {
            if slot == "MaxSlotIndex" {
                continue;
            }
            if !item.is_object() {
                return Err(malformed());
            }
            let slot_loc = if name == "Loadout" {
                let eq = match slot.as_str() {
                    "0" => "Head",
                    "1" => "Body",
                    "2" => "Legs",
                    "3" => "Cape",
                    "4" => "Jewellery",
                    _ => slot.as_str(),
                };
                format!("Loadout ({eq})")
            } else {
                let qty = item
                    .get("Quantity")
                    .or_else(|| item.get("Count"))
                    .and_then(Value::as_u64)
                    .filter(|&q| q > 1)
                    .map(|q| format!(", x{q}"))
                    .unwrap_or_default();
                let label = if name == "PersonalInventory" {
                    "Personal Inventory"
                } else {
                    "Inventory"
                };
                format!("{label} (Slot {slot}{qty})")
            };
            let linked = name == "Loadout"
                && item["PlayerInventoryItemIndex"]
                    .as_i64()
                    .is_some_and(|i| slots.contains(&i.to_string()));
            let remove_id = match item.get("ItemData") {
                None => false,
                Some(id) => audit.remove_at("Item", id.as_str().ok_or_else(malformed)?, &slot_loc, reg),
            };
            if remove_id || linked {
                if linked {
                    audit.changed("Linked loadout slot")
                }
                if name == "Inventory" {
                    slots.insert(slot.clone());
                }
                remove.push(slot.clone());
            }
        }
        for slot in remove {
            rows.remove(&slot);
        }
    }
    for (pointer, kind, field, loc_label) in [
        ("/Progress/ItemsPickedUp", "Item", "", "Items Picked Up"),
        (
            "/Progress/MilestoneMaterialsPickedUp",
            "Item",
            "",
            "Milestone Materials",
        ),
        ("/Progress/RecipesUnlocked", "Recipe", "", "Recipes Unlocked"),
        ("/Progress/RecipesNew", "Recipe", "", "Recipes New"),
        (
            "/Progress/BuildingsUnlocked",
            "Building",
            "",
            "Buildings Unlocked",
        ),
        (
            "/Progress/BuildingPiecesNew",
            "Building",
            "",
            "Building Pieces New",
        ),
        (
            "/Progress/BuildingsFavourited",
            "Building",
            "",
            "Buildings Favourited",
        ),
        ("/Progress/SpellsUnlocked", "Spell", "", "Spells Unlocked"),
        ("/Progress/SpellsNew", "Spell", "", "Spells New"),
        ("/Spellcasting/SelectedSpells", "Spell", "", "Selected Spells"),
        ("/Progress/PrayersUnlocked", "Prayer", "", "Prayers Unlocked"),
        ("/Prayer/SelectedPrayers", "Prayer", "", "Selected Prayers"),
        ("/QuestProgress/Quests", "Quest", "QuestId", "Quests"),
        (
            "/QuestProgress/QuestLocations",
            "Location",
            "QuestLocationId",
            "Quest Locations",
        ),
        ("/Journal/UnlockedEntries", "Journal", "", "Journal Unlocked"),
        ("/Journal/UnreadEntries", "Journal", "", "Journal Unread"),
        ("/Skills/Skills", "Skill", "Id", "Skills"),
        (
            "/Character/Mount/MountsUnlockedList",
            "Mount",
            "",
            "Mounts Unlocked",
        ),
    ] {
        let Some(v) = game.pointer_mut(pointer) else {
            continue;
        };
        let rows = v
            .as_array_mut()
            .ok_or_else(|| bad(&format!("Unsupported layout at {pointer}.")))?;
        for row in rows.iter() {
            if !(if field.is_empty() { row } else { &row[field] }).is_string() {
                return Err(bad(&format!("Unsupported entry in {pointer}.")));
            }
        }
        rows.retain(|row| {
            let id = if field.is_empty() { row } else { &row[field] };
            !audit.remove_at(kind, id.as_str().unwrap(), loc_label, reg)
        });
    }
    for (pointer, kind, loc_label) in [
        ("/QuestProgress/QuestTracked", "Quest", "Tracked Quest"),
        (
            "/QuestProgress/QuestTrackedMain",
            "Quest",
            "Tracked Main Quest",
        ),
        (
            "/QuestProgress/QuestTrackedSide",
            "Quest",
            "Tracked Side Quest",
        ),
        ("/Prayer/EquippedPrayer", "Prayer", "Equipped Prayer"),
        ("/Prayer/ActivePrayer", "Prayer", "Active Prayer"),
        ("/Character/Mount/MountEquipped", "Mount", "Equipped Mount"),
    ] {
        if let Some(v) = game.pointer_mut(pointer) {
            if v.as_str()
                .is_some_and(|id| audit.remove_at(kind, id, loc_label, reg))
            {
                *v = json!("");
            }
        }
    }
    audit.finalize_details();
    Ok(audit)
}

pub(crate) fn write_new(path: &Path, data: &[u8]) -> AppResult<()> {
    let mut file = OpenOptions::new().create_new(true).write(true).open(path)?;
    file.write_all(data)?;
    file.sync_all()?;
    drop(file);
    if bytes(path)? != data {
        return Err(bad("Could not verify the new file."));
    }
    Ok(())
}

fn registry_at(
    root: &Path,
    version: u64,
    local: &Path,
    selected: Ids,
) -> AppResult<(Registry, Value)> {
    let cat: Catalog = serde_json::from_str(BUNDLED)?;
    let folder = root.join("CleanSave");
    let refs = folder.join("Healthy");
    fs::create_dir_all(&refs)?;
    let manifest = folder.join(format!("vanilla-{}.json", cat.version));
    if !manifest.exists() {
        write_new(&manifest, BUNDLED.as_bytes())?
    }
    let mut native = cat.ids;
    let mut appearance = cat.appearance;
    let mut labels: BTreeMap<String, crate::rsdw_archive::RecordLabel> = BTreeMap::new();
    let archive_meta =
        crate::rsdw_archive::merge_into_vanilla(root, &mut native, &mut appearance, &mut labels);
    let index: Value = serde_json::from_str(NATIVE)?;
    let native_path = folder.join(format!(
        "native-{}.json",
        index["fingerprint"].as_str().ok_or_else(malformed)?
    ));
    if !native_path.exists() {
        write_new(&native_path, NATIVE.as_bytes())?
    }
    let references = index["ids"].as_array().ok_or_else(malformed)?;
    if references.len() < 5000 || index["fail"] != 0 {
        return Err(bad("Incomplete game file index."));
    }
    for value in references {
        add(&mut native, "Native", value.as_str().ok_or_else(malformed)?)
    }
    let mut mods = collect(root)?;
    let mod_labels = crate::save_manifest::load_mod_labels(root);
    let mod_label_count = mod_labels.len();
    for (k, v) in mod_labels {
        labels.entry(k).or_insert(v);
    }
    // Check both RSSaves and legacy J4SSaves local catalog folders if present
    let mut local_dirs = vec![local.to_path_buf()];
    for extra in crate::rssaves::catalog_dirs() {
        if !local_dirs.iter().any(|p| p == &extra) {
            local_dirs.push(extra);
        }
    }
    let mut ledgers = 0usize;
    for dir in &local_dirs {
        ledgers += local_catalog(dir, &mut native, &mut mods, &mut labels)?;
    }
    let mut count = 0;
    for file in fs::read_dir(&refs)? {
        let file = file?;
        let path = file.path();
        if !file.file_type()?.is_file() || path.extension().and_then(|s| s.to_str()) != Some("json")
        {
            continue;
        }
        let reference: Reference = serde_json::from_slice(&bytes(&path)?)?;
        if reference.version != version {
            continue;
        }
        for (kind, ids) in reference.ids {
            native.entry(kind).or_default().extend(ids)
        }
        count += 1;
    }
    let effective_version = archive_meta["version"]
        .as_str()
        .unwrap_or(&cat.version)
        .to_string();
    let info = json!({
        "version": effective_version,
        "ids": native.values().flatten().collect::<BTreeSet<_>>().len(),
        "packages": index["ok"],
        "fileIds": references.len(),
        "build": index["fingerprint"],
        "ledgers": ledgers,
        "healthy": count,
        "archive": archive_meta,
        "modLabels": mod_label_count,
    });
    Ok((
        Registry {
            native,
            mods,
            policy: Policy::default(),
            appearance,
            selected,
            labels,
        },
        info,
    ))
}

pub(crate) fn native_building(id: &str) -> AppResult<bool> {
    static IDS: std::sync::OnceLock<BTreeSet<String>> = std::sync::OnceLock::new();
    if IDS.get().is_none() {
        let index: Value = serde_json::from_str(NATIVE)?;
        let mut ids: BTreeSet<_> = index["ids"]
            .as_array()
            .ok_or_else(malformed)?
            .iter()
            .filter_map(|v| v.as_str().map(String::from))
            .collect();
        let cat: Catalog = serde_json::from_str(BUNDLED)?;
        if let Some(buildings) = cat.ids.get("Building") {
            ids.extend(buildings.iter().cloned());
        }
        if let Some(buildings) = crate::rsdw_archive::BUNDLED_ARCHIVE.ids.get("Building") {
            ids.extend(buildings.iter().cloned());
        }
        let _ = IDS.set(ids);
    }
    Ok(IDS.get().unwrap().contains(id))
}
pub(crate) fn observations(
    bytes: &[u8],
    root: &Path,
    local: &Path,
) -> AppResult<(String, BTreeMap<(String, String), BTreeSet<String>>)> {
    let (mut doc, _) = decode(bytes)?;
    let ver = doc["Version"].as_u64().ok_or_else(malformed)?;
    let (mut reg, _) = registry_at(root, ver, local, Ids::new())?;
    reg.policy.level = Level::Targeted;
    let report = clean(&mut doc, &mut reg)?;
    let mut out = BTreeMap::new();
    for (k, ids) in report.observed {
        for id in ids {
            if known(&reg.native, &k, &id) || known(&reg.native, "Native", &id) {
                continue;
            }
            let owners = reg
                .mods
                .get(&k)
                .and_then(|d| d.get(&id))
                .cloned()
                .unwrap_or_default();
            out.insert((k.clone(), id), owners);
        }
    }
    Ok((format!("character-{ver}"), out))
}

#[cfg(test)]
fn process(
    root: &Path,
    local: &Path,
    path: &Path,
    selected: Ids,
    healthy: bool,
    export: Option<(String, PathBuf)>,
) -> AppResult<Value> {
    process_with(
        root,
        local,
        path,
        selected,
        healthy,
        export,
        Policy::default(),
    )
}
fn process_with(
    root: &Path,
    local: &Path,
    path: &Path,
    selected: Ids,
    healthy: bool,
    export: Option<(String, PathBuf)>,
    policy: Policy,
) -> AppResult<Value> {
    let original = bytes(path)?;
    let fingerprint = hash(&original);
    let (mut doc, encoding) = decode(&original)?;
    let version = doc["Version"].as_u64().ok_or_else(malformed)?;
    let (mut reg, mut info) = registry_at(root, version, local, selected)?;
    if !healthy {
        reg.policy = policy;
    }
    let audit = clean(&mut doc, &mut reg)?;
    let output = encode(&doc, encoding)?;
    if decode(&output)?.0 != doc {
        return Err(bad("Character verification failed."));
    }
    let ticket = hash(&serde_json::to_vec(&(
        &fingerprint,
        &reg.policy,
        hash(&output),
        &audit,
        &info,
    ))?);
    let char_name = doc
        .pointer("/meta_data/char_name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let rssaves_sidecar = crate::rssaves::find_character_sidecar_for_save(path);
    let mut result = json!({
        "summary": audit,
        "catalog": info,
        "fingerprint": ticket,
        "version": version,
        "characterName": char_name,
        "saveFormat": encoding.label(),
        "rssavesSidecar": rssaves_sidecar,
        "destination": null
    });
    if healthy {
        if !audit.changes.is_empty() || !reg.selected.is_empty() {
            return Err(bad("This character still has mod data or unsupported appearance rows. Choose a known vanilla character."));
        }
        let file = root
            .join("CleanSave/Healthy")
            .join(format!("{fingerprint}.json"));
        let id_data = serde_json::to_vec(&Reference {
            version,
            fingerprint,
            ids: audit.observed,
        })?;
        if !file.exists() {
            write_new(&file, &id_data)?;
            info["healthy"] = json!(info["healthy"].as_u64().unwrap_or_default() + 1);
        }
        return Ok(info);
    }
    if let Some((expected, dir)) = export {
        if expected != ticket || original != bytes(path)? {
            return Err(bad(
                "The save or ID lists changed. Preview again before exporting.",
            ));
        }
        if !dir.is_dir() {
            return Err(bad("Choose a folder for the new character file."));
        }
        let ext = if encoding.is_compressed() { "sav" } else { "json" };
        let out = dir.join(format!("Clean-{}.{ext}", uuid::Uuid::new_v4()));
        write_new(&out, &output)?;
        result["destination"] = json!(out);
    }
    Ok(result)
}

#[tauri::command]
pub async fn clean_character(
    state: tauri::State<'_, AppState>,
    path: String,
    selected: Ids,
    healthy: bool,
    export: Option<(String, PathBuf)>,
    policy: Option<Policy>,
) -> AppResult<Value> {
    let root = state.data_dir.clone();
    let local = dirs::data_local_dir()
        .ok_or_else(|| bad("AppData unavailable."))?
        .join("J4SSaves");
    let staged = state
        .db
        .list_all_mods()?
        .into_iter()
        .filter(|m| !m.is_master)
        .map(|m| (PathBuf::from(m.staging_path), m.folder_name))
        .collect::<Vec<_>>();
    let runtime = state
        .active_installation()
        .ok()
        .filter(|i| i.is_valid)
        .map(|i| PathBuf::from(i.runeschema_mods_dir));
    tokio::task::spawn_blocking(move || {
        crate::save_manifest::index_installed(&root, &staged, runtime.as_deref())?;
        process_with(
            &root,
            &local,
            Path::new(&path),
            selected,
            healthy,
            export,
            policy.unwrap_or_default(),
        )
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Value {
        json!({"Version":93,"Customization":{"CustomizationData":{"HairPreset":{"dataTable":"mod","rowName":"CustomHair"}}},
            "meta_data":{"char_name":"QA"},"J4SSaves":{"sections":{"mod":{}}},
            "GameProgress":{"Inventory":{"0":{"ItemData":"base","Quantity":4},"3":{"ItemData":"mod"},"MaxSlotIndex":50},
            "PersonalInventory":{"9":{"ItemData":"unknown"}},"Loadout":{"3":{"PlayerInventoryItemIndex":3}},
            "Progress":{"ItemsPickedUp":["base","mod"],"RecipesUnlocked":["recipe"]},
            "Journal":{"RuneSchemaOwnership":[r#"{"Entries":[{"Id":"note","Mod":"Example"}]}"#],"UnlockedEntries":["note","keep"]},
            "QuestProgress":{"Quests":[{"QuestId":"q"}],"QuestTrackedMain":"q"},"Character":{"Health":75}}})
    }
    #[test]
    fn safe_copy_and_stale_preview() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let src = root.join("source.json");
        let data = encode(&fixture(), Encoding::Wide).unwrap();
        fs::write(&src, &data).unwrap();
        fs::create_dir_all(root.join("cleanup")).unwrap();
        fs::write(root.join("cleanup/attribution-catalog.json"),r#"{"Entries":{"mod":{"Kind":"Item","Mod":"Example"},"q":{"Kind":"Quest","Mod":"Example"}}}"#).unwrap();
        fs::write(
            root.join("recovery-catalog.json"),
            r#"{"items":{"base":{"modName":"Dragonwilds"}}}"#,
        )
        .unwrap();
        let mut select = Ids::new();
        add(&mut select, "Item", "base");
        let preview = process(root, root, &src, select.clone(), false, None).unwrap();
        let ticket = preview["fingerprint"].as_str().unwrap().to_string();
        let done = process(
            root,
            root,
            &src,
            select.clone(),
            false,
            Some((ticket.clone(), root.into())),
        )
        .unwrap();
        let output = fs::read(done["destination"].as_str().unwrap()).unwrap();
        assert_eq!(fs::read(&src).unwrap(), data);
        assert!(output.starts_with(&[255, 254]));
        let (v, _) = decode(&output).unwrap();
        let g = &v["GameProgress"];
        assert_eq!(v["meta_data"], fixture()["meta_data"]);
        assert_eq!(
            v["Customization"]["CustomizationData"]["HairPreset"]["rowName"],
            "Preset_None"
        );
        assert!(v.get("J4SSaves").is_none());
        assert_eq!(g["Inventory"]["0"]["Quantity"], 4);
        assert_eq!(g["Inventory"]["MaxSlotIndex"], 50);
        assert!(g["Inventory"].get("3").is_none());
        assert_eq!(g["Loadout"], json!({}));
        assert_eq!(g["Journal"]["UnlockedEntries"], json!(["keep"]));
        assert_eq!(g["Progress"]["ItemsPickedUp"], json!(["base"]));
        assert_eq!(g["QuestProgress"]["QuestTrackedMain"], "");
        assert_eq!(g["PersonalInventory"]["9"]["ItemData"], "unknown");
        assert_eq!(g["Character"]["Health"], 75);
        assert!(process(root, root, &src, Ids::new(), true, None).is_err());
        fs::write(&src, &output).unwrap();
        assert!(process(root, root, &src, select, false, Some((ticket, root.into()))).is_err());
        let healthy = process(root, root, &src, Ids::new(), true, None).unwrap();
        assert_eq!(healthy["healthy"], 1);
        let saved = process(root, root, &src, Ids::new(), false, None).unwrap();
        assert_eq!(saved["summary"]["unverified"], json!({}));
        assert!(decode(b"GVAS").is_err());
        assert!(decode(br#"{"Version":93,"GameProgress":{}}"#).is_err());
    }
    #[test]
    fn levels_preserve_native_ids_and_scope_selected_owners() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let (mut reg, _) = registry_at(root, 93, root, Ids::new()).unwrap();
        let native = reg.native["Native"].first().unwrap().clone();
        claim(&mut reg.mods, "Item", "mod", "Example");
        claim(&mut reg.mods, "Item", &native, "Example");
        reg.policy = Policy {
            level: Level::Targeted,
            owners: BTreeSet::from(["Example".into()]),
        };
        let mut src = fixture();
        src["GameProgress"]["Inventory"]["0"]["ItemData"] = json!(native);
        let targeted = clean(&mut src, &mut reg).unwrap();
        assert_eq!(targeted.matched["Example"]["Item"].len(), 1);
        assert!(src["GameProgress"]["Inventory"].get("3").is_none());
        assert!(src["GameProgress"]["Inventory"].get("0").is_some());
        assert!(src.get("J4SSaves").is_some());
        assert_eq!(
            src["GameProgress"]["PersonalInventory"]["9"]["ItemData"],
            "unknown"
        );
        reg.policy.level = Level::Vanilla;
        clean(&mut src, &mut reg).unwrap();
        assert!(src["GameProgress"]["PersonalInventory"].get("9").is_none());
        assert!(src["GameProgress"]["Inventory"].get("0").is_some());
        assert_eq!(src["GameProgress"]["Character"]["Health"], 75);
        assert!(src.get("J4SSaves").is_none());
    }

    #[test]
    fn compressed_json_and_native_catalog() {
        let catalog: Catalog = serde_json::from_str(BUNDLED).unwrap();
        assert!(catalog.ids["Recipe"].len() > 900);
        let mut zip = flate2::write::ZlibEncoder::new(vec![0; 12], flate2::Compression::default());
        zip.write_all(&serde_json::to_vec(&fixture()).unwrap())
            .unwrap();
        let compressed = zip.finish().unwrap();
        let (doc, enc) = decode(&compressed).unwrap();
        assert_eq!(doc, fixture());
        assert!(enc.is_compressed());
        let reencoded = encode(&doc, enc).unwrap();
        assert!(reencoded.len() > 14 && reencoded[12] == 0x78);
        assert_eq!(decode(&reencoded).unwrap().0, fixture());
    }

    #[test]
    fn rsdw_archive_protects_buildings_journals_and_labels_modded_records() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let mod_items = root.join("mods/NorthrendKit/items");
        fs::create_dir_all(&mod_items).unwrap();
        fs::write(
            root.join("mods/NorthrendKit/mod.json"),
            r#"{"id":"NorthrendKit","name":"Northrend Building Kit","version":"1.0.0"}"#,
        )
        .unwrap();
        fs::write(
            mod_items.join("oak_plank.json"),
            r#"{"PersistenceID":"ModdedOakPlank00000001","DisplayName":"Northrend Oak Plank","RowName":"ITEM_Northrend_OakPlank"}"#,
        )
        .unwrap();
        crate::save_manifest::index_installed(root, &[], Some(&root.join("mods"))).unwrap();

        let vanilla_building = crate::rsdw_archive::BUNDLED_ARCHIVE.ids["Building"]
            .iter()
            .next()
            .unwrap()
            .clone();
        let vanilla_journal = crate::rsdw_archive::BUNDLED_ARCHIVE.ids["Journal"]
            .iter()
            .next()
            .unwrap()
            .clone();
        let sample_save = json!({
            "Version": 93,
            "meta_data": {"char_name": "Hero"},
            "Customization": {"CustomizationData": {}},
            "GameProgress": {
                "Inventory": {
                    "0": {"ItemData": "oAUjCkgTFW7Xx9-8yDqUTw", "Quantity": 1},
                    "1": {"ItemData": "ModdedOakPlank00000001", "Quantity": 10},
                    "MaxSlotIndex": 50
                },
                "Progress": {
                    "BuildingsUnlocked": [vanilla_building]
                },
                "Journal": {
                    "UnlockedEntries": [vanilla_journal]
                }
            }
        });
        let src = root.join("hero.json");
        fs::write(&src, serde_json::to_vec(&sample_save).unwrap()).unwrap();

        let preview = process(root, root, &src, Ids::new(), false, None).unwrap();
        assert_eq!(preview["characterName"], "Hero");
        // Vanilla building & journal from RSDW Archive must NOT be unverified
        assert_eq!(preview["summary"]["unverified"], json!({}));
        let details = preview["summary"]["details"].as_array().unwrap();
        let modded = details
            .iter()
            .find(|d| d["id"] == "ModdedOakPlank00000001")
            .expect("modded item detail");
        assert_eq!(modded["name"], "Northrend Oak Plank");
        assert_eq!(modded["status"], "modded_removed");
        assert!(modded["locations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l.as_str().unwrap_or("").contains("Inventory (Slot 1")));

        let vanilla = details
            .iter()
            .find(|d| d["id"] == "oAUjCkgTFW7Xx9-8yDqUTw")
            .expect("vanilla Adamant Platebody detail");
        assert_eq!(vanilla["name"], "Adamant Platebody");
        assert_eq!(vanilla["status"], "vanilla");
    }
}
