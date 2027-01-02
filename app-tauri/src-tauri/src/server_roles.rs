//! Server loader priority belongs to the host profile, never the client library.
use crate::{db::Database, models::ServerWorldRecord, server_install::guard, AppError, AppResult};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Write},
    path::Path,
};

fn bad(msg: &str) -> AppError {
    AppError::Config(msg.into())
}
fn declaration(path: &Path) -> Option<bool> {
    let file = fs::read_dir(path).ok()?.flatten().find(|e| {
        e.file_name().eq_ignore_ascii_case("ID.txt") && e.file_type().is_ok_and(|t| t.is_file())
    })?;
    let mut text = String::new();
    fs::File::open(file.path())
        .ok()?
        .take(16385)
        .read_to_string(&mut text)
        .ok()?;
    if text.len() > 16384 {
        return None;
    }
    text.trim_start_matches('\u{feff}').lines().find_map(|l| {
        let (key, value) = l.split_once([':', '='])?;
        match key
            .to_ascii_lowercase()
            .replace([' ', '_', '-'], "")
            .as_str()
        {
            "serverloader" | "servermaster" | "isserverloader" => {
                match value.trim().to_ascii_lowercase().as_str() {
                    "true" | "on" | "yes" | "1" => Some(true),
                    "false" | "off" | "no" | "0" => Some(false),
                    _ => None,
                }
            }
            _ => None,
        }
    })
}
fn identity(row: &Value) -> Option<(String, String)> {
    let lane = row["lane"].as_str()?;
    if !matches!(lane, "UE4SS" | "RuneSchema")
        || row["protected"] == true
        || row["stagedOnly"] == true
    {
        return None;
    }
    let path = Path::new(row["path"].as_str()?);
    let key = if path.is_file() {
        path.file_stem()?
    } else {
        path.file_name()?
    }
    .to_str()?
    .to_lowercase();
    if key.contains(['\r', '\n', ':'])
        || key.is_empty()
        || lane == "UE4SS" && crate::loader_setup::bundled_mod(&key)
    {
        return None;
    }
    Some((format!("{lane}/{key}"), key))
}
type Roles = BTreeMap<String, bool>;
fn setting(w: &ServerWorldRecord) -> String {
    format!("server-roles:{}", w.id)
}
fn roles(db: &Database, w: &ServerWorldRecord) -> AppResult<Roles> {
    Ok(db
        .get_setting(&setting(w))?
        .map(|v| serde_json::from_str(&v))
        .transpose()?
        .unwrap_or_default())
}
fn classify(row: &Value, roles: &Roles) -> Option<bool> {
    let (id, name) = identity(row)?;
    Some(
        roles
            .get(&id)
            .copied()
            .or_else(|| declaration(Path::new(row["path"].as_str()?)))
            .unwrap_or(row["lane"] == "UE4SS" && name == "settingsmenu"),
    )
}
pub fn annotate(db: &Database, w: &ServerWorldRecord, rows: &mut [Value]) -> AppResult<()> {
    let roles = roles(db, w)?;
    for row in rows {
        if let Some(on) = classify(row, &roles) {
            row["serverLoader"] = on.into();
            row["loaderOverride"] = roles.contains_key(&identity(row).unwrap().0).into();
        }
    }
    Ok(())
}
pub fn protected(db: &Database, w: &ServerWorldRecord, row: &Value) -> AppResult<bool> {
    Ok(classify(row, &roles(db, w)?) == Some(true))
}

#[tauri::command]
pub fn set_server_loader_role(
    state: tauri::State<'_, crate::AppState>,
    world_id: String,
    path: String,
    enabled: Option<bool>,
) -> AppResult<()> {
    let _lock = state.servers.exclusive()?;
    let w = state.db.get_server_world(&world_id)?;
    state.servers.require_stopped(&w)?;
    let mut roles = roles(&state.db, &w)?;
    let row = crate::profile_scan::server_rows(&state.db, &w, None)?
        .into_iter()
        .find(|r| r["path"] == path)
        .ok_or_else(|| bad("Refresh the server mod list."))?;
    let (id, _) = identity(&row)
        .ok_or_else(|| bad("Only installed UE4SS and RuneSchema add-ons can be promoted."))?;
    if let Some(on) = enabled {
        roles.insert(id, on);
    } else {
        roles.remove(&id);
    }
    state
        .db
        .set_setting(&setting(&w), &serde_json::to_string(&roles)?)?;
    Ok(())
}

// Stable partition of add-ons only. Keep framework entries, comments and enable flags intact.
fn ordered(text: &str, masters: &BTreeSet<String>) -> String {
    let bom = if text.starts_with('\u{feff}') {
        "\u{feff}"
    } else {
        ""
    };
    let lines: Vec<_> = text.trim_start_matches('\u{feff}').lines().collect();
    let mut result = lines.clone();
    let mut slots = vec![];
    for (i, line) in lines.iter().enumerate() {
        if let Some((name, flag)) = line.split_once(':') {
            let name = name.trim().to_lowercase();
            if crate::server_mods::loader_flag(flag.trim()).is_some()
                && name != "runeschema"
                && !crate::loader_setup::bundled_mod(&name)
                && !name.starts_with([';', '#', '/'])
            {
                slots.push((i, masters.contains(&name)));
            }
        }
    }
    let mut sorted = slots.clone();
    sorted.sort_by_key(|(_, first)| !*first);
    for ((dst, _), (src, _)) in slots.into_iter().zip(sorted) {
        result[dst] = lines[src]
    }
    if result == lines {
        return text.to_owned();
    }
    let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
    format!(
        "{bom}{}{}",
        result.join(nl),
        if text.ends_with('\n') { nl } else { "" }
    )
}
pub fn apply(db: &Database, w: &ServerWorldRecord) -> AppResult<()> {
    let root = Path::new(&w.install_dir);
    let rows = crate::profile_scan::inventory(root)?;
    let roles = roles(db, w)?;
    for (lane, rel) in [
        ("UE4SS", "mods.txt"),
        ("RuneSchema", "RuneSchema/mods/runeschema.txt"),
    ] {
        let file = root
            .join("RSDragonwilds/Binaries/Win64/ue4ss/Mods")
            .join(rel);
        let mut names = BTreeSet::new();
        let mut original = String::new();
        for row in &rows {
            if row["lane"] == lane && classify(row, &roles) == Some(true) && row["enabled"] == true
            {
                names.insert(identity(row).unwrap().1);
            }
        }
        if names.is_empty() {
            continue;
        }
        guard(root, &file)?;
        if file.try_exists()? {
            original = fs::read_to_string(&file)?
        }
        let mut text = original.clone();
        for name in &names {
            if !text.trim_start_matches('\u{feff}').lines().any(|l| {
                l.split_once(':')
                    .is_some_and(|(k, _)| k.trim().eq_ignore_ascii_case(name))
            }) {
                let row = rows
                    .iter()
                    .find(|r| r["lane"] == lane && identity(r).is_some_and(|(_, n)| n == *name))
                    .unwrap();
                let p = Path::new(row["path"].as_str().unwrap());
                let folder = if p.is_file() {
                    p.file_stem()
                } else {
                    p.file_name()
                }
                .unwrap()
                .to_string_lossy();
                text =
                    crate::server_mods::loader(&text, &folder, Some(true), lane == "RuneSchema")?;
            }
        }
        let next = ordered(&text, &names);
        if next != original {
            let mut tmp = tempfile::NamedTempFile::new_in(file.parent().unwrap())?;
            tmp.write_all(next.as_bytes())?;
            tmp.as_file().sync_all()?;
            tmp.persist(&file).map_err(|e| e.error)?;
        }
    }
    Ok(())
}
#[test]
fn automatic_roles_and_priority() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("SettingsMenu");
    fs::create_dir(&path).unwrap();
    let row = serde_json::json!({"lane":"UE4SS","path":path});
    let mut r = Roles::new();
    assert_eq!(classify(&row, &r), Some(true));
    r.insert("UE4SS/settingsmenu".into(), false);
    assert_eq!(classify(&row, &r), Some(false));
    fs::write(path.join("ID.txt"), "ServerLoader = yes\n").unwrap();
    assert_eq!(declaration(&path), Some(true));
    let text = "\u{feff}; keep\r\nExample : 0\r\nSettingsMenu : 1\r\n";
    let out = ordered(text, &BTreeSet::from(["settingsmenu".into()]));
    assert_eq!(out, "\u{feff}; keep\r\nSettingsMenu : 1\r\nExample : 0\r\n");
}
