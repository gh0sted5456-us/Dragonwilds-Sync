//! Experimental character exports. Begin with a readable character and
//! recover only recognized progress. Never overwrite or activate a save.
use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use uuid::Uuid;

const RECORDS: &str = include_str!("../character-records.json");

// Both the picker and the export validator use the same pinned records.
#[tauri::command]
pub fn character_records() -> tauri::ipc::Response {
    tauri::ipc::Response::new(RECORDS.to_owned())
}
#[derive(Deserialize)]
struct Entry {
    id: String,
    stack: Option<u32>,
}
#[derive(Deserialize)]
struct Records {
    groups: BTreeMap<String, Vec<Entry>>,
}
static RECORD_INDEX: std::sync::LazyLock<BTreeMap<String, BTreeMap<String, u32>>> =
    std::sync::LazyLock::new(|| {
        let catalog: Records = serde_json::from_str(RECORDS).expect("bundled character records");
        catalog
            .groups
            .into_iter()
            .map(|(k, items)| {
                (
                    k,
                    items
                        .into_iter()
                        .map(|row| (row.id, row.stack.unwrap_or(1)))
                        .collect(),
                )
            })
            .collect()
    });

const LISTS: [(&str, &str); 7] = [
    ("ItemsPickedUp", "Item"),
    ("RecipesUnlocked", "Recipe"),
    ("BuildingsUnlocked", "Building"),
    ("SpellsUnlocked", "Spell"),
    ("PrayersUnlocked", "Prayer"),
    ("UnlockedEntries", "Journal"),
    ("Quests", "Quest"),
];

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    template: PathBuf,
    donor: Option<PathBuf>,
    name: String,
    body: String,
    vanilla: bool,
    recover: Vec<String>,
    unlock: Vec<String>,
    #[serde(default)]
    choices: Ids,
    items: Vec<Item>,
    expected: Option<String>,
    output: Option<PathBuf>,
}
#[derive(Deserialize)]
pub struct Item {
    id: String,
    count: u32,
}

fn read_partial(input: &[u8]) -> AppResult<Value> {
    let plain;
    let s = if let Some(wide) = input.strip_prefix(&[255, 254]) {
        plain = String::from_utf16_lossy(
            &wide
                .chunks_exact(2)
                .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                .collect::<Vec<_>>(),
        );
        plain.as_str()
    } else {
        std::str::from_utf8(input).map_err(|_| malformed())?
    };
    let mut v = json!({"GameProgress":{}});
    let mut found = false;
    for key in ["Progress", "Journal", "QuestProgress", "Inventory"] {
        let tag = format!("\"{key}\"");
        for (_, suffix) in s
            .match_indices(&tag)
            .take(8)
            .map(|(i, k)| (i, &s[i + k.len()..]))
        {
            let Some(rest) = suffix.trim_start().strip_prefix(':') else {
                continue;
            };
            let Some(Ok(section)) = serde_json::Deserializer::from_str(rest)
                .into_iter::<Value>()
                .next()
            else {
                continue;
            };
            if section.is_object() {
                v["GameProgress"][key] = section;
                found = true;
                break;
            }
        }
    }
    if !found {
        return Err(bad(
            "No intact progress sections could be recovered from this file.",
        ));
    }
    Ok(v)
}
fn pointer(key: &str) -> String {
    let group = match key {
        "Quests" => "QuestProgress",
        "UnlockedEntries" => "Journal",
        _ => "Progress",
    };
    format!("/GameProgress/{group}/{key}")
}
fn id<'a>(key: &str, row: &'a Value) -> Option<&'a str> {
    if key == "Quests" {
        row.get("QuestId")?.as_str()
    } else {
        row.as_str()
    }
}

fn build(opt: Options) -> AppResult<Value> {
    let raw = bytes(&opt.template)?;
    let (mut character, enc) = decode(&raw)?;
    if character
        .pointer("/meta_data/char_secure")
        .and_then(Value::as_bool)
        != Some(false)
        || !character
            .pointer("/meta_data/char_guid")
            .is_some_and(|s| s.as_str().is_some_and(|g| Uuid::parse_str(g).is_ok()))
        || !character
            .pointer("/Customization/CustomizationData/BodyType")
            .is_some_and(Value::is_object)
    {
        return Err(bad(
            "Choose a healthy, ordinary local character with a supported identity.",
        ));
    }
    let cat: Catalog = serde_json::from_str(BUNDLED)?;
    let mut native = cat.ids;
    for (kind, entries) in RECORD_INDEX.iter() {
        native
            .entry(kind.clone())
            .or_default()
            .extend(entries.keys().cloned());
    }
    for key in &opt.unlock {
        if key == "Quests" || !LISTS.iter().any(|(k, _)| key == k) {
            return Err(bad("Invalid bulk unlock. Select quests individually."));
        }
    }
    for (key, ids) in &opt.choices {
        let Some((_, kind)) = LISTS.iter().find(|(k, _)| k == key) else {
            return Err(bad("Unknown character record category."));
        };
        if !ids.iter().all(|i| RECORD_INDEX[*kind].contains_key(i)) {
            return Err(bad("An entry does not belong to this catalog category."));
        }
    }
    let index: Value = serde_json::from_str(NATIVE)?;
    for v in index["ids"].as_array().ok_or_else(malformed)? {
        add(&mut native, "Native", v.as_str().ok_or_else(malformed)?)
    }
    let mut registry = Registry {
        native,
        appearance: cat.appearance,
        mods: Owners::default(),
        policy: Policy {
            level: Level::Vanilla,
            ..Default::default()
        },
        selected: Ids::new(),
        labels: BTreeMap::new(),
    };
    let donor_raw = opt.donor.as_ref().map(|p| bytes(p)).transpose()?;
    let mut partial = false;
    let donor = match donor_raw.as_ref() {
        Some(input) => match decode(input) {
            Ok((doc, _)) => {
                if doc["Version"] != character["Version"] {
                    return Err(bad("Use two characters from the same save version."));
                }
                doc
            }
            Err(_) => {
                partial = true;
                read_partial(input)?
            }
        },
        None => Value::Null,
    };
    let fingerprint = hash(
        format!(
            "{}:{}:{}:{}:{}:{:?}:{:?}:{}:{}",
            hash(&raw),
            donor_raw.as_ref().map(|v| hash(v)).unwrap_or_default(),
            opt.name,
            opt.body,
            opt.vanilla,
            opt.recover,
            opt.unlock,
            serde_json::to_string(&opt.choices)?,
            serde_json::to_string(
                &opt.items
                    .iter()
                    .map(|it| (&it.id, it.count))
                    .collect::<Vec<_>>()
            )?
        )
        .as_bytes(),
    );
    let template_name = character["meta_data"]["char_name"]
        .as_str()
        .unwrap_or("")
        .to_owned();
    let name = if opt.name.trim().is_empty() {
        template_name.clone()
    } else {
        opt.name.trim().to_owned()
    };
    if name.is_empty() || name.chars().count() > 48 || name.chars().any(char::is_control) {
        return Err(bad("Enter a character name of up to 48 characters."));
    }
    if opt.vanilla {
        clean(&mut character, &mut registry)?;
    }
    let unique = Uuid::new_v4().simple().to_string().to_uppercase();
    character["meta_data"]["char_name"] = json!(name);
    character["meta_data"]["char_guid"] = json!(unique);
    if !opt.body.is_empty() {
        if !matches!(opt.body.as_str(), "male" | "female") {
            return Err(bad("Unknown character body."));
        }
        let look = &mut character["Customization"]["CustomizationData"];
        for (key, row) in [
            ("BodyType", format!("{}_A_01", opt.body)),
            ("Head", format!("{}_A_01", opt.body)),
            (
                "FacialHairPreset",
                if opt.body == "female" {
                    "F_A_PresetNone"
                } else {
                    "M_A_PresetNone"
                }
                .to_owned(),
            ),
        ] {
            if let Some(table) = look.get_mut(key).and_then(Value::as_object_mut) {
                let kind = if key == "Head" {
                    "FaceType"
                } else if key == "FacialHairPreset" {
                    "FacialHairPresets"
                } else {
                    key
                };
                table.insert("rowName".into(), json!(row));
                table.insert("dataTable".into(),json!(format!("/Script/Engine.DataTable'/Game/Gameplay/Character/Player/Customization/DT_Customization_{kind}.DT_Customization_{kind}'")));
            }
        }
    }
    let verified = |kind: &str, value: &str| {
        known(&registry.native, kind, value) || known(&registry.native, "Native", value)
    };
    let mut report = vec![];
    let mut skipped = 0usize;
    for (key, kind) in LISTS {
        let p = pointer(key);
        let picked = opt.choices.get(key);
        let all = opt.unlock.iter().any(|k| k == key);
        let Some(rows) = character.pointer_mut(&p).and_then(Value::as_array_mut) else {
            if all || picked.is_some_and(|ids| !ids.is_empty()) {
                return Err(bad(&format!(
                    "This character does not have a supported {kind} section."
                )));
            }
            continue;
        };
        let mut keys = rows
            .iter()
            .filter_map(|r| id(key, r).map(str::to_owned))
            .collect::<BTreeSet<_>>();
        let old = rows.len();
        let mut available = 0;
        let mut seen = BTreeSet::new();
        for entry in donor
            .pointer(&p)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(value) = id(key, entry) else {
                continue;
            };
            if !verified(kind, value) {
                skipped += 1;
                continue;
            }
            if !seen.insert(value) {
                continue;
            }
            let mut row = entry.clone();
            if key == "Quests" {
                if !entry["QuestState"].is_u64()
                    || !entry["QuestObjective"].is_string()
                    || !entry["QuestInts"].is_array()
                    || !entry["QuestBools"].is_array()
                {
                    skipped += 1;
                    continue;
                }
                row.as_object_mut().unwrap().retain(|k, _| {
                    matches!(
                        k.as_str(),
                        "QuestId" | "QuestState" | "QuestObjective" | "QuestInts" | "QuestBools"
                    )
                });
            }
            available += 1;
            if opt.recover.iter().any(|k| k == key) {
                if keys.insert(value.to_owned()) {
                    rows.push(row)
                } else if key == "Quests" {
                    if let Some(target) = rows.iter_mut().find(|item| id(key, item) == Some(value))
                    {
                        *target = row
                    }
                }
            }
        }
        let catalog = &RECORD_INDEX[kind];
        // Preview the baseline after donor recovery, before manual selections.
        let owned = rows
            .iter()
            .filter(|r| key != "Quests" || r["QuestState"] == 2)
            .filter_map(|r| id(key, r))
            .filter(|s| catalog.contains_key(*s))
            .map(str::to_owned)
            .collect::<BTreeSet<_>>();
        let started = if key == "Quests" {
            keys.iter()
                .filter(|v| catalog.contains_key(*v) && !owned.contains(*v))
                .cloned()
                .collect::<Vec<_>>()
        } else {
            vec![]
        };
        let mut updated = 0;
        for value in catalog
            .keys()
            .filter(|v| all || picked.is_some_and(|ids| ids.contains(*v)))
        {
            if owned.contains(value) {
                continue;
            }
            if key == "Quests" {
                // RSDWTools' quest editor preserves objective state on existing rows.
                if keys.insert(value.clone()) {
                    rows.push(json!({"QuestId":value,"QuestState":2,"QuestObjective":"None","QuestInts":[],"QuestBools":[]}));
                } else {
                    for row in rows.iter_mut().filter(|r| r["QuestId"] == *value) {
                        row["QuestState"] = json!(2);
                    }
                    updated += 1;
                }
            } else if keys.insert(value.clone()) {
                rows.push(json!(value))
            }
        }
        report.push(
            json!({"key":key,"total":rows.len(),"added":rows.len()-old,"updated":updated,
            "available":available,"catalog":catalog.len(),"owned":owned,"started":started}),
        );
    }
    let bag = character["GameProgress"]["Inventory"]
        .as_object_mut()
        .ok_or_else(malformed)?;
    let mut skipped_items = 0;
    let mut recovered = 0;
    let mut available = 0;
    if let Some(slots) = donor
        .pointer("/GameProgress/Inventory")
        .and_then(Value::as_object)
    {
        for (slot, item) in slots {
            if slot.parse::<u16>().is_err() {
                continue;
            }
            let Some(item_id) = item["ItemData"].as_str().filter(|s| verified("Item", s)) else {
                skipped_items += 1;
                continue;
            };
            if !item["GUID"].is_string() {
                skipped_items += 1;
                continue;
            }
            available += 1;
            if !opt.recover.iter().any(|k| k == "Inventory") {
                continue;
            }
            if bag.contains_key(slot) || bag.values().any(|v| v["GUID"] == item["GUID"]) {
                skipped_items += 1;
                continue;
            }
            let mut copy = json!({"GUID":item["GUID"],"ItemData":item_id});
            for k in [
                "Count",
                "Durability",
                "AddedToInventoryTimestamp",
                "NumUpgradesApplied",
            ] {
                if item[k].is_number() {
                    copy[k] = item[k].clone();
                }
            }
            bag.insert(slot.clone(), copy);
            recovered += 1;
        }
    }
    if opt.items.len() > 100 {
        return Err(bad("Add at most 100 items per export."));
    }
    for item in &opt.items {
        if !RECORD_INDEX["Item"]
            .get(&item.id)
            .is_some_and(|max| (1..=*max).contains(&item.count))
        {
            return Err(bad("Choose a catalog item and stay within its stack size."));
        }
        let slot = (0..=999)
            .map(|n| n.to_string())
            .find(|k| !bag.contains_key(k))
            .ok_or_else(|| bad("No free inventory slots."))?;
        bag.insert(slot,json!({"GUID":URL_SAFE_NO_PAD.encode(Uuid::new_v4().as_bytes()),"ItemData":item.id,"Count":item.count}));
    }
    let highest = bag
        .keys()
        .filter_map(|k| k.parse::<u32>().ok())
        .max()
        .unwrap_or(0);
    let original = bag.get("MaxSlotIndex").and_then(Value::as_u64).unwrap_or(0);
    bag.insert("MaxSlotIndex".into(), json!(original.max(highest as u64)));
    report.push(json!({"key":"Inventory","total":bag.keys().filter(|k|k.parse::<u32>().is_ok()).count(),"available":available,"added":recovered+opt.items.len(),"catalog":0}));
    let bytes = encode(&character, enc)?;
    let (check, _) = decode(&bytes)?;
    if check != character {
        return Err(bad("Could not verify the generated character."));
    }
    if let Some(path) = &opt.output {
        if opt.expected.as_deref() != Some(&fingerprint) {
            return Err(bad("The source or choices changed. Preview again."));
        }
        if !path.is_absolute()
            || !path.extension().is_some_and(|ext| {
                ext.eq_ignore_ascii_case("json") || ext.eq_ignore_ascii_case("sav")
            })
        {
            return Err(bad("Choose a new .json or .sav file."));
        }
        write_new(path, &bytes)?;
    }
    Ok(
        json!({"name":name,"template":template_name,"fingerprint":fingerprint,"partial":partial,"skipped":skipped+skipped_items,
        "version":character["Version"],"rows":report,"output":opt.output}),
    )
}
#[tauri::command]
pub async fn build_character(options: Options) -> AppResult<Value> {
    tokio::task::spawn_blocking(move || build(options))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn archive_labels_and_ids_are_consistent() {
        let data: Value = serde_json::from_str(RECORDS).unwrap();
        let native: Value = serde_json::from_str(NATIVE).unwrap();
        let bundle: Value = serde_json::from_str(BUNDLED).unwrap();
        assert_eq!(data["version"], bundle["version"]);
        assert_eq!(data["tools"], bundle["revision"]);
        assert_eq!(data["game"], native["fingerprint"]);
        let native = native["ids"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect::<BTreeSet<_>>();
        for (_, kind) in LISTS {
            let ids = &RECORD_INDEX[kind];
            let entries = data["groups"][kind].as_array().unwrap();
            assert_eq!(entries.len(), ids.len());
            assert!(entries
                .iter()
                .all(|e| !e["name"].as_str().unwrap().trim().is_empty() && e["group"].is_string()));
            if let Some(list) = bundle["ids"][kind].as_array() {
                assert_eq!(list.len(), ids.len());
                assert!(list.iter().all(|id| ids.contains_key(id.as_str().unwrap())));
            } else {
                assert!(ids.keys().all(|id| native.contains(id.as_str())));
            }
        }
    }
    #[test]
    fn individual_records_update_only_selected_entries() {
        let tmp = tempfile::tempdir().unwrap();
        let template = tmp.path().join("template.json");
        let output = tmp.path().join("copy.json");
        let recipe = RECORD_INDEX["Recipe"].keys().next().unwrap();
        let lore = RECORD_INDEX["Journal"].keys().next().unwrap();
        let mut quests = RECORD_INDEX["Quest"].keys();
        let first = quests.next().unwrap();
        let next = quests.next().unwrap();
        let old = json!({"Version":93,"meta_data":{"char_name":"QA","char_secure":false,"char_guid":Uuid::new_v4().to_string()},
            "Customization":{"CustomizationData":{"BodyType":{}}},
            "GameProgress":{"Inventory":{},"Progress":{"RecipesUnlocked":[],"ItemsPickedUp":[]},
            "Journal":{"UnlockedEntries":[],"UnreadEntries":[]},
            "QuestProgress":{"Quests":[{"QuestId":first,"QuestObjective":"Objective2","QuestBools":[true],"QuestState":1,"QuestInts":[7]}]}}});
        fs::write(&template, serde_json::to_vec(&old).unwrap()).unwrap();
        let opts = || Options {
            template: template.clone(),
            choices: BTreeMap::from([
                ("RecipesUnlocked".into(), BTreeSet::from([recipe.clone()])),
                ("UnlockedEntries".into(), BTreeSet::from([lore.clone()])),
                (
                    "Quests".into(),
                    BTreeSet::from([first.clone(), next.clone()]),
                ),
            ]),
            ..Default::default()
        };
        let preview = build(opts()).unwrap();
        assert_eq!(preview["rows"][3]["updated"], 1);
        let export = || Options {
            output: Some(output.clone()),
            expected: Some(preview["fingerprint"].as_str().unwrap().into()),
            ..opts()
        };
        let mut stale = export();
        stale.choices.remove("UnlockedEntries");
        assert!(build(stale).is_err() && !output.exists());
        let mut invalid = opts();
        add(&mut invalid.choices, "RecipesUnlocked", lore);
        assert!(build(invalid).is_err());
        assert!(build(Options {
            unlock: vec!["Quests".into()],
            ..opts()
        })
        .is_err());
        build(export()).unwrap();
        let doc = decode(&bytes(&output).unwrap()).unwrap().0;
        let game = &doc["GameProgress"];
        assert_eq!(game["Progress"]["RecipesUnlocked"], json!([recipe]));
        assert_eq!(game["Progress"]["ItemsPickedUp"], json!([]));
        assert_eq!(game["Journal"]["UnlockedEntries"], json!([lore]));
        let quests = &game["QuestProgress"]["Quests"];
        assert_eq!(quests[0]["QuestState"], 2);
        assert_eq!(quests[0]["QuestInts"], json!([7]));
        assert_eq!(quests[1]["QuestObjective"], "None");
        assert_eq!(decode(&bytes(&template).unwrap()).unwrap().0, old);
        assert!(build(export()).is_err());
    }
    #[test]
    fn partial_recovers_intact_sections_only() {
        let v =
            read_partial(br#"{"Progress":{"RecipesUnlocked":["x"]},"Inventory":{"2": "#).unwrap();
        assert_eq!(v["GameProgress"]["Progress"]["RecipesUnlocked"][0], "x");
        assert!(v["GameProgress"]["Inventory"].is_null());
    }
    #[test]
    #[ignore = "Read-only local characters fixture"]
    fn exports_new_vanilla_identity_and_rejects_stale_edits() {
        let dir = PathBuf::from(std::env::var("SYNC_QA_WORLDS").unwrap())
            .with_file_name("SaveCharacters");
        let files: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_file() && p.extension().is_some_and(|e| e == "json" || e == "sav"))
            .collect();
        let tmp = tempfile::tempdir().unwrap();
        let base = files[0].clone();
        let raw = bytes(&base).unwrap();
        let catalog: Catalog = serde_json::from_str(BUNDLED).unwrap();
        let config = || Options {
            template: base.clone(),
            donor: files.get(1).cloned(),
            name: "QA".into(),
            body: "female".into(),
            vanilla: true,
            recover: LISTS
                .iter()
                .map(|r| r.0.to_string())
                .chain(["Inventory".into()])
                .collect(),
            unlock: vec!["RecipesUnlocked".into(), "SpellsUnlocked".into()],
            items: vec![Item {
                id: catalog.ids["Item"].first().unwrap().clone(),
                count: 1,
            }],
            ..Default::default()
        };
        let preview = build(config()).unwrap();
        let out = tmp.path().join("new.json");
        let mut opts = config();
        opts.output = Some(out.clone());
        opts.expected = Some("stale".into());
        assert!(build(opts).is_err() && !out.exists());
        let mut opts = config();
        opts.output = Some(out.clone());
        opts.expected = Some(preview["fingerprint"].as_str().unwrap().to_owned());
        build(opts).unwrap();
        let (v, _) = decode(&bytes(&out).unwrap()).unwrap();
        assert_ne!(
            v["meta_data"]["char_guid"],
            decode(&raw).unwrap().0["meta_data"]["char_guid"]
        );
        assert_eq!(v["meta_data"]["char_name"], "QA");
        assert!(
            v["GameProgress"]["Progress"]["RecipesUnlocked"]
                .as_array()
                .unwrap()
                .len()
                >= catalog.ids["Recipe"].len()
        );
        assert_eq!(raw, bytes(&base).unwrap());
    }
}
