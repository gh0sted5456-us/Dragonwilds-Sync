//! Turn Vortex manifest references into a suggested acquisition order.
//! Never execute collection tools, apply patches or change deployment order.
use crate::{AppError, AppResult};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};

fn number(v: &Value) -> Option<u64> {
    v.as_u64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|n| (1..=9_007_199_254_740_991).contains(n))
}
fn key(kind: &str, v: &Value) -> Option<String> {
    let text = match v {
        Value::Number(n) => n.to_string(),
        _ => v.as_str()?.trim().to_ascii_lowercase(),
    };
    (!text.is_empty() && text.len() <= 512).then(|| format!("{kind}:{text}"))
}
fn keys(m: &Value) -> Vec<String> {
    let s = &m["source"];
    let mut ids = vec![];
    for field in [m, s, &m["repo"]] {
        for (name, kind) in [
            ("md5", "hash"),
            ("fileMD5", "hash"),
            ("md5Hint", "hash"),
            ("tag", "tag"),
            ("logicalFilename", "filename"),
            ("logicalFileName", "filename"),
            ("fileExpression", "filename"),
            ("id", "id"),
            ("name", "name"),
        ] {
            if let Some(k) = key(kind, &field[name]) {
                ids.push(k);
            }
        }
        if let Some(id) = number(&field["modId"]) {
            ids.push(format!("project:{id}"));
            if let Some(file) = number(&field["fileId"]) {
                ids.push(format!("pair:{id}/{file}"));
            }
        }
        if let Some(file) = number(&field["fileId"]) {
            ids.push(format!("file:{file}"));
        }
    }
    if let Some(k) = key("name", m) {
        ids.push(k)
    }
    ids
}
type Index = HashMap<String, BTreeSet<usize>>;
fn resolve(r: &Value, index: &Index) -> Option<usize> {
    let mut matches: Option<BTreeSet<usize>> = None;
    for k in keys(r) {
        let Some(set) = index.get(&k) else {
            // Never silently substitute another file from the same Nexus mod.
            if k.starts_with("pair:") || k.starts_with("file:") {
                return None;
            }
            continue;
        };
        if let Some(existing) = &mut matches {
            existing.retain(|id| set.contains(id));
        } else {
            matches = Some(set.clone())
        }
    }
    let matches = matches.or_else(|| {
        let key = key("name", &r["description"])?;
        index.get(&key).cloned()
    })?;
    if matches.len() == 1 {
        matches.first().copied()
    } else {
        None
    }
}
fn text(v: &Value) -> Option<&str> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty())
}
fn site(s: &Value) -> Option<String> {
    let url = url::Url::parse(text(&s["url"])?).ok()?;
    (url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some())
    .then(|| url.to_string())
}

/// Parse a Nexus Mods Collection slug or URL (with optional `/revisions/<n>`).
pub fn parse_collection_slug(input: &str) -> Option<(String, Option<i64>)> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.len() > 512 {
        return None;
    }
    let valid_slug = |s: &str| {
        (2..=32).contains(&s.len())
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    if trimmed.contains("://") || trimmed.to_ascii_lowercase().contains("nexusmods.com") {
        let candidate = if trimmed.contains("://") {
            trimmed.to_string()
        } else {
            format!("https://{trimmed}")
        };
        let url = url::Url::parse(&candidate).ok()?;
        let host = url.host_str()?.to_ascii_lowercase();
        if !matches!(
            host.as_str(),
            "nexusmods.com" | "www.nexusmods.com" | "next.nexusmods.com"
        ) {
            return None;
        }
        let segs: Vec<&str> = url
            .path_segments()?
            .filter(|s| !s.is_empty())
            .collect();
        let pos = segs
            .iter()
            .position(|s| s.eq_ignore_ascii_case("collections"))?;
        let slug = *segs.get(pos + 1)?;
        if !valid_slug(slug) {
            return None;
        }
        let rev = if segs
            .get(pos + 2)
            .is_some_and(|s| s.eq_ignore_ascii_case("revisions"))
        {
            segs.get(pos + 3)
                .and_then(|s| s.parse::<i64>().ok())
                .filter(|&n| n > 0)
        } else {
            None
        };
        return Some((slug.to_string(), rev));
    }
    if valid_slug(trimmed) {
        return Some((trimmed.to_string(), None));
    }
    None
}

/// Extract human-readable FOMOD selections from Vortex's `choices` block.
fn extract_fomod_choices(choices: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let Some(options) = choices.get("options").and_then(|v| v.as_array()) else {
        return out;
    };
    for step in options.iter().take(24) {
        let step_name = text(&step["name"]).unwrap_or("");
        let Some(groups) = step.get("groups").and_then(|v| v.as_array()) else {
            continue;
        };
        for group in groups.iter().take(24) {
            let group_name = text(&group["name"]).unwrap_or("");
            let picks: Vec<&str> = group
                .get("choices")
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten()
                .filter_map(|c| text(&c["name"]))
                .take(12)
                .collect();
            if picks.is_empty() {
                continue;
            }
            let prefix = match (step_name.is_empty(), group_name.is_empty()) {
                (false, false) if !step_name.eq_ignore_ascii_case(group_name) => {
                    format!("{step_name} · {group_name}: ")
                }
                (_, false) => format!("{group_name}: "),
                (false, true) => format!("{step_name}: "),
                (true, true) => String::new(),
            };
            out.push(format!("{prefix}{}", picks.join(", ")));
        }
    }
    out
}

pub fn plan(doc: &Value, stamp: String) -> AppResult<Value> {
    let mods = doc["mods"]
        .as_array()
        .ok_or_else(|| AppError::Config("Collection has no mods list.".into()))?;
    let rules = doc["modRules"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if mods.is_empty()
        || mods.len() > 5000
        || rules.len() > 20000
        || mods.iter().any(|m| !m.is_object())
    {
        return Err(AppError::Config(
            "Expected 1–5,000 mod entries and at most 20,000 rules.".into(),
        ));
    }
    let mut index = Index::new();
    let mut rows = Vec::new();
    let mut priority = vec![];
    for (i, m) in mods.iter().enumerate() {
        for k in keys(m) {
            index.entry(k).or_default().insert(i);
        }
        let s = &m["source"];
        let game = text(&m["domainName"]).unwrap_or("runescapedragonwilds");
        let kind = text(&s["type"]).unwrap_or("manual");
        let nexus = game.eq_ignore_ascii_case("runescapedragonwilds") && kind == "nexus";
        let project = if nexus { number(&s["modId"]) } else { None };
        let file = project.and_then(|_| number(&s["fileId"]));
        let name = text(&m["name"])
            .or_else(|| text(&s["logicalFilename"]))
            .unwrap_or("Unnamed mod");
        let phase = m["phase"].as_u64().unwrap_or(0);
        priority.push((phase, i));
        let link = if matches!(kind, "manual" | "direct" | "browse") {
            site(s)
        } else {
            None
        };
        let md5 = text(&s["md5"])
            .or_else(|| text(&s["fileMD5"]))
            .or_else(|| text(&s["md5Hint"]));
        let size_bytes = number(&s["fileSize"]);
        let file_hash_count = m["hashes"].as_array().map(|a| a.len()).unwrap_or(0);
        let choices_summary = extract_fomod_choices(&m["choices"]);
        let patches_count = m["patches"].as_object().map(|o| o.len()).unwrap_or(0);
        let overrides_count = m["fileOverrides"].as_array().map(|a| a.len()).unwrap_or(0);
        rows.push(json!({"name":name,"optional":m["optional"]==true,"phase":phase,"version":text(&m["version"]),
         "kind":kind,"project":project,"file":file,"policy":text(&s["updatePolicy"]),"url":link,
         "filename":text(&s["logicalFilename"]).or_else(||text(&s["fileExpression"])),
         "category":text(&m["details"]["category"]),"notes":text(&m["instructions"]).or_else(||text(&s["instructions"])),
         "md5":md5,"sizeBytes":size_bytes,"fileHashCount":file_hash_count,"bundled":kind=="bundle",
         "choicesSummary":choices_summary,"patchesCount":patches_count,"overridesCount":overrides_count,
         "custom":!m["choices"].is_null()||!m["patches"].is_null()||!m["fileOverrides"].is_null()}));
    }
    let mut counts = BTreeMap::new();
    let mut warnings = Vec::new();
    if doc
        .get("modRules")
        .is_some_and(|v| !v.is_array() && !v.is_null())
    {
        warnings.push(
            "The collection rule list is unreadable. Check the author’s installation order."
                .to_string(),
        );
    }
    let mut edges = vec![BTreeSet::new(); mods.len()];
    let mut incoming = vec![0usize; mods.len()];
    let mut notes = vec![Vec::new(); mods.len()];
    for (i, rule) in rules.iter().enumerate() {
        let kind = text(&rule["type"]).unwrap_or("unknown");
        *counts.entry(kind).or_insert(0usize) += 1;
        let (Some(a), Some(b)) = (
            resolve(&rule["source"], &index),
            resolve(&rule["reference"], &index),
        ) else {
            warnings.push(format!(
                "Rule {} ({kind}) has a missing or ambiguous mod reference.",
                i + 1
            ));
            continue;
        };
        let title = |id: usize| {
            rows[id]["name"]
                .as_str()
                .unwrap()
                .chars()
                .take(90)
                .collect::<String>()
        };
        let (first, last) = match kind {
            "before" => (a, b),
            "after" | "requires" => (b, a),
            "recommends" | "provides" => {
                notes[a].push(format!("{kind} {}", title(b)));
                continue;
            }
            "conflicts" => {
                warnings.push(format!(
                    "{} conflicts with {}. Check before installing both.",
                    title(a),
                    title(b)
                ));
                continue;
            }
            _ => {
                warnings.push(format!("Rule {} was not applied ({kind}).", i + 1));
                continue;
            }
        };
        if kind == "requires" && mods[b]["optional"] == true && mods[a]["optional"] != true {
            warnings.push(format!(
                "{} requires the optional mod {}.",
                title(a),
                title(b)
            ));
        }
        if priority[first].0 > priority[last].0 {
            warnings.push(format!(
                "{} goes before {} by rule, across collection phases.",
                title(first),
                title(last)
            ));
        }
        if edges[first].insert(last) {
            incoming[last] += 1;
            notes[last].push(format!(
                "{} {}",
                if kind == "requires" {
                    "Requires"
                } else {
                    "After"
                },
                title(first)
            ));
        }
    }
    // Stable topological sort. Phase, then original position break ties.
    let mut ready = priority
        .iter()
        .copied()
        .filter(|&(_, i)| incoming[i] == 0)
        .collect::<BTreeSet<_>>();
    let mut order = Vec::new();
    while let Some((_, id)) = ready.pop_first() {
        order.push(id);
        for &next in &edges[id] {
            incoming[next] -= 1;
            if incoming[next] == 0 {
                ready.insert(priority[next]);
            }
        }
    }
    if order.len() < mods.len() {
        warnings.push("Circular rules prevent a complete order. Review the marked mods in their original order.".into());
        order.extend((0..mods.len()).filter(|&i| incoming[i] > 0));
    }
    let mut sorted = vec![];
    for i in order {
        let mut row = rows[i].take();
        row["reasons"] = json!(notes[i]);
        row["blocked"] = json!(incoming[i] > 0);
        sorted.push(row);
    }
    let info = &doc["info"];
    let source_url = site(&json!({ "url": &info["sourceUrl"] }));
    Ok(json!({
        "name": text(&info["name"]).unwrap_or("Dragonwilds collection"),
        "author": text(&info["author"]),
        "summary": text(&info["summary"]),
        "sourceUrl": source_url,
        "instructions": text(&info["installInstructions"]),
        "stamp": stamp,
        "manifestSource": "vortex_file",
        "rules": counts,
        "warnings": warnings,
        "mods": sorted
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dependencies_and_phase_order() {
        let doc = json!({"mods":[
        {"name":"Patch","phase":1,"source":{"type":"nexus","modId":"43","fileId":"99","tag":"c"}},
        {"name":"Late","phase":2,"source":{"type":"manual","url":"javascript:void(0)"}},
        {"name":"Library","phase":1,"source":{"md5":"aaaa","logicalFilename":"lib"}},
        {"name":"Core","phase":1,"source":{"type":"nexus","modId":22,"fileId":50}}],
        "modRules":[{"type":"requires","source":{"tag":"c"},"reference":{"fileMD5":"AAAA"}},
            {"type":"before","source":{"repo":{"modId":"22","fileId":"50"}},"reference":{"logicalFileName":"lib"}}]});
        let result = plan(&doc, String::new()).unwrap();
        let rows = result["mods"].as_array().unwrap();
        assert_eq!(
            rows.iter()
                .map(|m| m["name"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["Core", "Library", "Patch", "Late"]
        );
        assert_eq!(rows[2]["file"], 99);
        assert!(rows[3]["url"].is_null() && result["warnings"].as_array().unwrap().is_empty());
    }
    #[test]
    fn no_false_resolution() {
        let doc = json!({"mods":[{"name":"A","source":{"type":"nexus","modId":10,"fileId":1}},{"name":"B","source":{"type":"nexus","modId":10,"fileId":2}}],
         "modRules":[{"type":"after","source":{"name":"A"},"reference":{"name":"B"}},
         {"type":"requires","source":{"name":"B"},"reference":{"name":"A"}},
         {"type":"conflicts","source":{"modId":10},"reference":{"name":"B"}},
         {"type":"before","source":{"modId":10,"fileId":9},"reference":{"name":"A"}}]});
        let result = plan(&doc, String::new()).unwrap();
        assert_eq!(result["warnings"].as_array().unwrap().len(), 3);
        assert_eq!(result["mods"][0]["blocked"], true);
    }

    #[test]
    fn parses_collection_slugs_and_vortex_fomod_choices() {
        assert_eq!(
            parse_collection_slug("dxdk3y"),
            Some(("dxdk3y".into(), None))
        );
        assert_eq!(
            parse_collection_slug(
                "https://www.nexusmods.com/games/runescapedragonwilds/collections/dxdk3y/revisions/31?tab=mods"
            ),
            Some(("dxdk3y".into(), Some(31)))
        );
        assert_eq!(
            parse_collection_slug("https://next.nexusmods.com/runescapedragonwilds/collections/w32fwd"),
            Some(("w32fwd".into(), None))
        );
        assert_eq!(parse_collection_slug("https://evil.example/collections/abc"), None);

        let doc = json!({
            "info": { "name": "Test Set", "author": "Curator", "summary": "All mods" },
            "mods": [{
                "name": "Configurable Mod",
                "source": { "type": "nexus", "modId": 100, "fileId": 200, "md5": "deadbeef", "fileSize": 1048576 },
                "hashes": [{ "path": "a.pak", "md5": "1111" }, { "path": "b.json", "md5": "2222" }],
                "choices": {
                    "type": "fomod",
                    "options": [{
                        "name": "Setup",
                        "groups": [{
                            "name": "Texture Quality",
                            "choices": [{ "name": "2K Balanced", "idx": 1 }]
                        }]
                    }]
                }
            }]
        });
        let out = plan(&doc, "stamp".into()).unwrap();
        let row = &out["mods"][0];
        assert_eq!(row["md5"], "deadbeef");
        assert_eq!(row["sizeBytes"], 1048576);
        assert_eq!(row["fileHashCount"], 2);
        assert_eq!(
            row["choicesSummary"],
            json!(["Setup · Texture Quality: 2K Balanced"])
        );
    }
}
