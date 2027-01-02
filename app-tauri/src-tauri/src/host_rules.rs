//! Read and patch only the selected server's settings, preserving other keys.
use crate::{
    db::Database, host_world, models::ServerWorldRecord, server_install::guard, AppError,
    AppResult, AppState,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};
const SERVER: &str = "[/Script/Dominion.DedicatedServerSettings]";
const GAME: &str = "[/Script/Engine.GameSession]";
type Values = BTreeMap<String, String>;
fn bad(msg: &str) -> AppError {
    AppError::Config(msg.into())
}
fn clean(s: &str) -> AppResult<String> {
    if s.len() > 160 || s.chars().any(char::is_control) || s.contains('"') {
        return Err(bad("Use a single line without double quotes."));
    }
    Ok(s.to_owned())
}
fn decode(s: &str) -> String {
    s.trim().trim_matches('"').to_owned()
}
pub(crate) fn section(text: &str, header: &str) -> Values {
    let mut active = false;
    let mut values = Values::new();
    for line in text.trim_start_matches('\u{feff}').lines().map(str::trim) {
        if line.starts_with('[') {
            active = line.eq_ignore_ascii_case(header)
        } else if active && !line.starts_with([';', '#']) {
            if let Some((k, v)) = line.split_once('=') {
                values.insert(k.trim().to_owned(), decode(v));
            }
        }
    }
    values
}
pub(crate) fn set_default_world(root: &Path, name: &str) -> AppResult<()> {
    let path = crate::world_manager::dedicated_server_ini_path(root);
    guard(root, &path)?;
    let current = read(&path)?.unwrap_or_default();
    let updated = patch(
        &current,
        SERVER,
        &Values::from([("DefaultWorldName".into(), clean(name)?)]),
    )?;
    write(&path, Some(&updated))
}
pub(crate) fn patch(text: &str, header: &str, changes: &Values) -> AppResult<String> {
    let mut lines = Vec::new();
    let mut insert = None;
    let mut active = false;
    for line in text.trim_start_matches('\u{feff}').lines() {
        if line.trim_start().starts_with('[') {
            active = line.trim().eq_ignore_ascii_case(header);
            if active && insert.is_some() {
                return Err(bad(
                    "Duplicate INI sections. Review the server settings file.",
                ));
            }
        }
        if active
            && line
                .split_once('=')
                .is_some_and(|(k, _)| changes.keys().any(|key| key.eq_ignore_ascii_case(k.trim())))
        {
            continue;
        }
        lines.push(line.to_owned());
        if active {
            insert = Some(lines.len());
        }
    }
    let at = insert.unwrap_or_else(|| {
        lines.push(header.to_owned());
        lines.len()
    });
    lines.splice(at..at, changes.iter().map(|(k, v)| format!("{k}={v}")));
    let nl = if text.contains("\r\n") || text.is_empty() {
        "\r\n"
    } else {
        "\n"
    };
    let bom = if text.starts_with('\u{feff}') {
        "\u{feff}"
    } else {
        ""
    };
    Ok(format!("{bom}{}{nl}", lines.join(nl)))
}
fn read(p: &Path) -> AppResult<Option<String>> {
    if !p.try_exists()? {
        return Ok(None);
    }
    if fs::metadata(p)?.len() > 4 * 1024 * 1024 {
        return Err(bad("Unexpectedly large server configuration."));
    }
    Ok(Some(fs::read_to_string(p)?))
}
pub(crate) fn write(p: &Path, value: Option<&str>) -> AppResult<()> {
    if let Some(s) = value {
        let parent = p.parent().unwrap();
        fs::create_dir_all(parent)?;
        let mut f = tempfile::NamedTempFile::new_in(parent)?;
        f.write_all(s.as_bytes())?;
        f.persist(p).map_err(|e| AppError::Io(e.error))?;
    } else if p.is_file() {
        fs::remove_file(p)?
    }
    Ok(())
}
fn files(w: &ServerWorldRecord) -> AppResult<(PathBuf, PathBuf, PathBuf)> {
    let root = Path::new(&w.install_dir);
    let saved = root.join("RSDragonwilds/Saved");
    let ini = saved.join("Config/WindowsServer/DedicatedServer.ini");
    let game = ini.with_file_name("Game.ini");
    let worlds = saved.join("SaveGames");
    for p in [&ini, &game, &worlds] {
        guard(root, p)?;
    }
    Ok((ini, game, worlds))
}
fn editable(k: &str, v: &str) -> bool {
    let k = k.to_lowercase();
    [
        "difficulty",
        "damage",
        "pvp",
        "friendlyfire",
        "death",
        "respawn",
        "multiplier",
        "hunger",
        "stamina",
        "resource",
        "weather",
        "durability",
        "keepinventory",
        "allowbuilding",
        "daylength",
        "nightlength",
        "dropitems",
    ]
    .iter()
    .any(|key| k.contains(key))
        && !k.contains("password")
        && (matches!(v.to_ascii_lowercase().as_str(), "true" | "false")
            || v.parse::<f64>().is_ok_and(f64::is_finite))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rules {
    server_name: String,
    default_world: String,
    owner_id: String,
    policy: String,
    server_guid: String,
    has_password: bool,
    worlds: Vec<host_world::World>,
    fields: Values,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    server_name: String,
    default_world: String,
    owner_id: String,
    policy: String,
    server_guid: String,
    password: Option<String>,
    import: Option<PathBuf>,
    mode: Option<String>,
    fields: Values,
}
fn get(w: &ServerWorldRecord) -> AppResult<Rules> {
    let (ini, _, dir) = files(w)?;
    let conf = section(&read(&ini)?.unwrap_or_default(), SERVER);
    let value = |key: &str| {
        conf.iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.clone())
            .unwrap_or_default()
    };
    let name = value("ServerName");
    let policy = value("PlatformPolicy");
    Ok(Rules {
        server_name: if name.is_empty() {
            w.name.clone()
        } else {
            name
        },
        default_world: value("DefaultWorldName"),
        owner_id: value("OwnerId"),
        server_guid: value("ServerGuid"),
        policy: if policy.is_empty() {
            "Crossplay".into()
        } else {
            policy
        },
        has_password: !value("WorldPassword").is_empty(),
        worlds: host_world::list(&dir)?,
        fields: conf.into_iter().filter(|(k, v)| editable(k, v)).collect(),
    })
}
fn save(
    db: &Database,
    w: &ServerWorldRecord,
    mut changes: Changes,
) -> AppResult<ServerWorldRecord> {
    let (ini, game, dir) = files(w)?;
    if !crate::server_host::server_binary_path(Path::new(&w.install_dir)).is_file() {
        return Err(bad("Install the server before editing world settings."));
    }
    let orig = read(&ini)?;
    let orig_game = read(&game)?;
    let old = section(orig.as_deref().unwrap_or(""), SERVER);
    if changes.default_world.contains(['/', '\\', ':'])
        || changes.default_world.starts_with('.')
        || changes.server_name.trim().is_empty()
        || !matches!(
            changes.policy.as_str(),
            "Crossplay" | "SteamOnly" | "XboxOnly"
        )
    {
        return Err(bad(
            "Check the server name, world name and platform access.",
        ));
    }
    for (k, v) in &changes.fields {
        if !old.get(k).is_some_and(|previous| {
            editable(k, previous)
                && editable(k, v)
                && previous.parse::<f64>().is_ok() == v.parse::<f64>().is_ok()
        }) {
            return Err(bad("The server rule changed. Reopen Settings."));
        }
    }
    clean(&changes.default_world)?;
    let mut entries = changes.fields;
    entries.insert("ServerName".into(), clean(changes.server_name.trim())?);
    entries.insert("OwnerId".into(), clean(&changes.owner_id)?);
    if old.contains_key("ServerGuid") || !changes.server_guid.is_empty() {
        if !changes.server_guid.is_empty()
            && uuid::Uuid::parse_str(&changes.server_guid).is_err()
            && old.get("ServerGuid") != Some(&changes.server_guid)
        {
            return Err(bad("Enter a valid server GUID or keep the original."));
        }
        entries.insert("ServerGuid".into(), clean(&changes.server_guid)?);
    }
    entries.insert("PlatformPolicy".into(), changes.policy);
    entries.insert("PublicPort".into(), w.game_port.to_string());
    entries.insert("RESTAPIPort".into(), w.rest_api_port.to_string());
    entries.insert(
        "RESTAPIEnabled".into(),
        if w.rest_api_enabled { "True" } else { "False" }.into(),
    );
    if let Some(password) = changes.password {
        entries.insert("WorldPassword".into(), clean(&password)?);
    }
    let cap = patch(
        orig_game.as_deref().unwrap_or(""),
        GAME,
        &Values::from([("MaxPlayers".into(), w.max_players.to_string())]),
    )?;
    let mut copied = None;
    if changes.import.is_some() || changes.mode.is_some() {
        let source = changes
            .import
            .unwrap_or_else(|| dir.join(format!("{}.sav", changes.default_world)));
        if source.starts_with(&dir) {
            guard(&dir, &source)?;
        }
        let dest = host_world::copy_world(&source, &dir, changes.mode.as_deref())?;
        changes.default_world = dest.file_stem().unwrap().to_string_lossy().into_owned();
        copied = Some(dest);
    }
    let mut touched = Vec::new();
    let result = (|| {
        entries.insert("DefaultWorldName".into(), clean(&changes.default_world)?);
        let updated = patch(orig.as_deref().unwrap_or(""), SERVER, &entries)?;
        for (path, previous, next) in [(&game, &orig_game, &cap), (&ini, &orig, &updated)] {
            if previous.as_ref() == Some(next) {
                continue;
            }
            if &read(path)? != previous {
                return Err(bad("Server files changed. Reopen Settings before saving."));
            }
            write(path, Some(next))?;
            touched.push((path, previous));
        }
        db.update_server_world(w)
    })();
    if result.is_err() {
        for (path, value) in touched.into_iter().rev() {
            write(path, value.as_deref())?
        }
        if let Some(file) = copied {
            fs::remove_file(file)?
        }
    }
    result
}

#[tauri::command]
pub async fn host_settings(
    state: tauri::State<'_, AppState>,
    world_id: String,
) -> AppResult<Rules> {
    let w = state.db.get_server_world(&world_id)?;
    tokio::task::spawn_blocking(move || get(&w))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
}
#[tauri::command]
pub async fn inspect_host_world(path: PathBuf) -> AppResult<host_world::World> {
    tokio::task::spawn_blocking(move || host_world::describe(&path))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
}
#[tauri::command]
pub async fn save_host_settings(
    state: tauri::State<'_, AppState>,
    world: ServerWorldRecord,
    changes: Changes,
) -> AppResult<ServerWorldRecord> {
    let db = state.db.clone();
    let manager = state.servers.clone();
    tokio::task::spawn_blocking(move||{
        let _guard=manager.exclusive()?;
        let mut w=db.get_server_world(&world.id)?;
        manager.require_stopped(&w)?;
        let ports=[world.game_port,world.query_port,world.rest_api_port];
        if world.updated_at!=w.updated_at || !(1..=128).contains(&world.max_players) || ports.contains(&0) ||
            ports[0]==ports[1] || ports[0]==ports[2] || ports[1]==ports[2]{
            return Err(bad("Review the player limit and three distinct ports, or reopen this profile if it changed."))
        }
        w.game_port=world.game_port;w.query_port=world.query_port;w.rest_api_port=world.rest_api_port;
        w.max_players=world.max_players;w.mods_enabled=world.mods_enabled;
        if !w.inherited{w.sync_enabled=world.sync_enabled}
        save(&db,&w,changes)
    }).await.map_err(|e|AppError::Other(e.to_string()))?
}


#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default,rename_all="camelCase")]
pub struct Placard {
    pub about:String,
    pub community:String,
    pub community_notes:String,
    pub notes_updated_at:String,
    pub show_world:bool,
    pub active_world:String,
    pub game_mode:String,
    pub rules:Vec<String>,
    pub policy:String,
    pub players:u16,
}
fn card_key(w:&ServerWorldRecord)->String{format!("public-card:{}",w.id)}
pub fn placard(db:&Database,w:&ServerWorldRecord)->Placard{
    let mut card:Placard=db.get_setting(&card_key(w)).ok().flatten()
        .and_then(|v|serde_json::from_str(&v).ok()).unwrap_or_default();
    card.players=w.max_players;
    if card.show_world {
        if let Ok(r)=get(w){
            card.policy=r.policy;
            card.active_world=r.default_world;
            if let Some(world)=r.worlds.into_iter().find(|x|x.name==card.active_world){
                card.game_mode=world.mode.unwrap_or_default();
                card.rules=world.rules.into_iter().take(12).collect();
            }
        }
    }
    card
}

#[tauri::command]
pub async fn world_shelf(state:tauri::State<'_,AppState>,world_id:String,action:String,
    selected:Option<String>,import:Option<PathBuf>,card:Option<Placard>)->AppResult<serde_json::Value>{
    let db=state.db.clone();
    let manager=state.servers.clone();
    tokio::task::spawn_blocking(move||{
        let _lock=manager.exclusive()?;
        let w=db.get_server_world(&world_id)?;
        let rules=get(&w)?;
        match action.as_str(){
            "list"=>{},
            "card"=>{
                let p=card.ok_or_else(||bad("Provide the world card."))?;
                let notes_clean = p.community_notes.replace("\r\n", "\n");
                let bad_note_ctrl = notes_clean.chars().any(|c| c.is_control() && c != '\n' && c != '\t');
                if p.about.len()>600 || p.about.chars().any(char::is_control) ||
                   notes_clean.len()>2000 || bad_note_ctrl ||
                   (!p.community.is_empty() && (p.community.len()>300 || !url::Url::parse(&p.community).is_ok_and(|v|
                    v.scheme()=="https" && v.host().is_some() && v.username().is_empty() && v.password().is_none() && v.query().is_none() && v.fragment().is_none()))){
                    return Err(bad("Use a short description, community notes under 2000 characters, and a public HTTPS community link without credentials, query or fragment."));
                }
                let prev: Placard = db.get_setting(&card_key(&w)).ok().flatten()
                    .and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
                let notes_trimmed = notes_clean.trim().to_owned();
                let notes_updated_at = if notes_trimmed.is_empty() {
                    String::new()
                } else if notes_trimmed != prev.community_notes.trim() || prev.notes_updated_at.is_empty() {
                    chrono::Utc::now().to_rfc3339()
                } else {
                    prev.notes_updated_at
                };
                let public=Placard{about:p.about,community:p.community,community_notes:notes_trimmed,notes_updated_at,show_world:p.show_world,..Default::default()};
                db.set_setting(&card_key(&w),&serde_json::to_string(&public)?)?;
            }
            "select"|"import"=>{
                manager.require_stopped(&w)?;
                let (_,_,dir)=files(&w)?;
                let name=if action=="import" {
                    let src=import.ok_or_else(||bad("Choose a .sav file."))?;
                    if !src.is_absolute(){return Err(bad("Select a local save."))}
                    guard(src.ancestors().last().unwrap(),&src)?;
                    clean(src.file_stem().and_then(|x|x.to_str()).unwrap_or(""))?;
                    let dest=host_world::copy_world(&src,&dir,None)?;
                    dest.file_stem().unwrap().to_string_lossy().into_owned()
                }else{
                    rules.worlds.into_iter().find(|x| Some(&x.name)==selected.as_ref() && x.mode.is_some())
                        .ok_or_else(||bad("Rescan and select a recognized world save."))?.name
                };
                set_default_world(Path::new(&w.install_dir),&name)?;
            }
            _=>return Err(bad("Unknown world action.")),
        }
        let r=get(&w)?;
        Ok(serde_json::json!({"worlds":r.worlds,"active":r.default_world,"card":placard(&db,&w)}))
    }).await.map_err(|e|AppError::Other(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saves_only_selected_profile_preserving_other_settings() {
        let d = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let mut w = crate::quick_server::create(&db, d.path()).unwrap();
        let (ini, game, _) = files(&w).unwrap();
        fs::create_dir_all(ini.parent().unwrap()).unwrap();
        fs::write(
            Path::new(&w.install_dir).join("RSDragonwildsServer.exe"),
            b"fixture",
        )
        .unwrap();
        fs::write(&ini,format!("{SERVER}\n; keep\nWorldPassword=secret\nFriendlyFire=True\nOther=42\n[Other]\nServerName=Keep\n")).unwrap();
        fs::write(&game, format!("{GAME}\nMaxPlayers=4\nKeepThis=True\n")).unwrap();
        let rules = get(&w).unwrap();
        assert!(rules.has_password);
        assert_eq!(rules.fields.len(), 1);
        w.max_players = 12;
        let changes = Changes {
            server_name: "Test".into(),
            default_world: "Pines".into(),
            policy: "SteamOnly".into(),
            password: None,
            owner_id: String::new(),
            server_guid: String::new(),
            mode: None,
            import: None,
            fields: Values::from([("FriendlyFire".into(), "False".into())]),
        };
        save(&db, &w, changes).unwrap();
        let card=placard(&db,&w);
        assert_eq!(card.active_world,"");
        db.set_setting(&card_key(&w), r#"{"showWorld":true,"about":"Friends"}"#).unwrap();
        let card=placard(&db,&w);
        assert_eq!(card.active_world,"Pines");
        assert!(!serde_json::to_string(&card).unwrap().contains("secret"));
        set_default_world(Path::new(&w.install_dir),"Marsh").unwrap();
        assert_eq!(get(&w).unwrap().default_world,"Marsh");
        set_default_world(Path::new(&w.install_dir),"Pines").unwrap();
        let output = fs::read_to_string(ini).unwrap();
        for key in [
            "; keep",
            "WorldPassword=secret",
            "Other=42",
            "ServerName=Keep",
            "DefaultWorldName=Pines",
            "FriendlyFire=False",
            "PlatformPolicy=SteamOnly",
        ] {
            assert!(output.contains(key))
        }
        assert!(
            fs::read_to_string(game)
                .unwrap()
                .contains("MaxPlayers=12\nKeepThis=True")
                || fs::read_to_string(files(&w).unwrap().1)
                    .unwrap()
                    .contains("KeepThis=True\nMaxPlayers=12")
        );
    }
}
