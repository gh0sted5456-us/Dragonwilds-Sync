//! Read legacy Electron registries and link existing private installs in place.
//! No migration, process adoption, directory renaming, or automatic publishing.
use crate::{
    db::Database, models::ServerWorldRecord, server_host::server_binary_path, AppError, AppResult,
};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};
fn bad(s: &str) -> AppError {
    AppError::Config(s.into())
}
fn direct(path: &Path) -> bool {
    path.is_absolute()
        && path.parent().is_some()
        && !path.to_string_lossy().starts_with(r"\\")
        && !path
            .components()
            .any(|p| {
                let part = p.as_os_str().to_string_lossy().to_ascii_lowercase();
                matches!(p, std::path::Component::ParentDir)
                    || part == ".sync-server-builds"
                    || part.starts_with(".sync-update-")
                    || part.starts_with(".steam-")
            })
}
fn path_key(p: &Path) -> String {
    fs::canonicalize(p)
        .unwrap_or_else(|_| p.to_owned())
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}
fn present(p: &Path) -> bool {
    direct(p)
        && p.symlink_metadata().is_ok_and(|m| m.is_dir())
        && server_binary_path(p)
            .symlink_metadata()
            .is_ok_and(|m| m.is_file())
}
fn setting(c: &Connection, k: &str) -> Option<String> {
    let text = c
        .query_row("SELECT value FROM app_settings WHERE key=?1", [k], |r| {
            r.get::<_, String>(0)
        })
        .optional()
        .ok()??;
    Some(serde_json::from_str::<String>(&text).unwrap_or(text))
}
#[derive(Default)]
struct Scan {
    roots: BTreeSet<PathBuf>,
    items: Vec<ServerWorldRecord>,
    warnings: Vec<String>,
    registered: BTreeSet<String>,
    explicit: bool,
}
pub fn profile(p: &Path) -> ServerWorldRecord {
    let cfg = crate::world_manager::read_dedicated_server_ini(p);
    let name = if !cfg.server_name.is_empty() {
        cfg.server_name
    } else if !cfg.default_world_name.is_empty() {
        cfg.default_world_name
    } else {
        p.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string()
    };
    let id = p
        .file_name()
        .and_then(|n| uuid::Uuid::parse_str(n.to_str()?).ok())
        .unwrap_or_else(uuid::Uuid::new_v4)
        .to_string();
    let cap = fs::read_to_string(
        crate::world_manager::dedicated_server_ini_path(p).with_file_name("Game.ini"),
    )
    .ok()
    .and_then(|text| {
        text.lines().find_map(|l| {
            let (k, v) = l.split_once('=')?;
            if !k.trim().eq_ignore_ascii_case("MaxPlayers") {
                return None;
            }
            v.trim().parse::<u16>().ok()
        })
    })
    .unwrap_or(4)
    .clamp(1, 128);
    ServerWorldRecord {
        id,
        name,
        install_dir: p.to_string_lossy().to_string(),
        profile_id: String::new(),
        game_port: 7777,
        query_port: 27015,
        rest_api_port: 7779,
        rest_api_enabled: false,
        max_players: cap,
        mods_enabled: true,
        server_password: String::new(),
        sync_enabled: false,
        sync_password: String::new(),
        extra_args: String::new(),
        created_at: String::new(),
        updated_at: String::new(),
        inherited: true,
    }
}
impl Scan {
    // A folder picked in Host may be the Steam client itself, a library,
    // steamapps/common, or the game folder. Follow only Steam's local library list.
    fn selected_folder(&mut self, path: &Path) {
        self.standard_locations(path);
        self.roots.insert(path.to_owned());
        let library = if path.ends_with("steamapps/common") {
            path.parent().and_then(Path::parent)
        } else if path.ends_with("steamapps") || path.ends_with("config") {
            path.parent()
        } else { Some(path) };
        let Some(library) = library else { return };
        self.steam_library(library);
        let mut seen = BTreeSet::new();
        for file in ["steamapps/libraryfolders.vdf", "config/libraryfolders.vdf"] {
            if let Ok(vdf) = fs::read_to_string(library.join(file)) {
                for entry in crate::game_detect::parse_steam_library_folders(&vdf).into_iter().take(128) {
                    let root = PathBuf::from(entry);
                    if direct(&root.join("steamapps")) && seen.insert(root.clone()) {
                        self.steam_library(&root);
                    }
                }
            }
        }
    }
    fn steam_library(&mut self, library: &Path) {
        use crate::{game_detect::parse_vdf_value, server_host::DRAGONWILDS_SERVER_APP_ID as APP};
        let apps = library.join("steamapps");
        if !direct(&apps) || !apps.is_dir() { return; }
        let common = apps.join("common");
        self.roots_at(&common);
        if let Ok(acf) = fs::read_to_string(apps.join(format!("appmanifest_{APP}.acf"))) {
            if parse_vdf_value(&acf, "appid").as_deref() == Some(APP) {
                if let Some(dir) = parse_vdf_value(&acf, "installdir") {
                    if !dir.contains(['/', '\\', ':']) && dir != "." && dir != ".." {
                        let install = common.join(dir);
                        self.roots_at(&install);
                        self.roots.insert(install.clone());
                        if !present(&install) && self.explicit { self.warnings.push(format!(
                            "Steam lists {} but the dedicated server executable is missing. Verify the server files in Steam.", install.display())); }
                    }
                }
            }
        }
        // SteamCMD can have the executable before Steam writes the manifest.
        if let Ok(entries) = fs::read_dir(&common) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if name.contains("dragonwilds") && !name.starts_with('.') && present(&entry.path()) {
                    self.roots_at(&entry.path());
                    self.roots.insert(entry.path());
                }
            }
        }
    }
    fn standard_locations(&mut self, base: &Path) {
        self.roots_at(base);
        for dir in ["steamcmd", "Dragonwilds Server/steamcmd", "SteamLibrary", "Steam"] {
            self.steam_library(&base.join(dir));
        }
        for dir in ["Dragonwilds Server", "RSDragonwildsServer", "steamcmd"] {
            let path = base.join(dir);
            self.roots_at(&path);
            if present(&path) { self.roots.insert(path); }
        }
    }
    #[cfg(windows)]
    fn local_drives(&mut self) {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetDriveTypeW(path: *const u16) -> u32;
        }
        for drive in b'C'..=b'Z' {
            let name = format!("{}:\\", char::from(drive));
            let buffer: Vec<_> = name.encode_utf16().chain([0]).collect();
            // SAFETY: null-terminated drive root lives until the call returns.
            if unsafe { GetDriveTypeW(buffer.as_ptr()) } == 3 {
                self.standard_locations(Path::new(&name));
            }
        }
    }
    fn roots_at(&mut self, p: &Path) {
        self.roots.insert(p.join("RSDW/Profiles"));
        self.roots.insert(p.join("RSDW-Server-Profiles"));
    }
    fn registry(&mut self, file: &Path) -> AppResult<()> {
        let c = Connection::open_with_flags(
            file,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        c.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;")?;
        if let Some(path) = setting(&c, "applicationSetup:serverProfilesDir") {
            self.roots.insert(path.into());
        }
        if let Some(core) = setting(&c, "applicationSetup:serverDir") {
            if let Some(p) = Path::new(&core).parent() {
                self.roots_at(p)
            }
        }
        let active = setting(&c, "activeServerWorldId");
        let mut query = c.prepare("SELECT * FROM worlds LIMIT 1024")?;
        let mut rows = query.query([])?;
        let mut entries = vec![];
        while let Some(r) = rows.next()? {
            let p = PathBuf::from(r.get::<_, String>("install_dir")?);
            let label = r.get::<_, String>("display_name")?;
            if r.get::<_, String>("platform")
                .is_ok_and(|v| v.eq_ignore_ascii_case("linux"))
            {
                continue;
            }
            if !present(&p) {
                self.warnings
                    .push(format!("{label} • missing server executable"));
                continue;
            }
            let mut w = profile(&p);
            let id = r.get::<_, String>("world_id")?;
            if uuid::Uuid::parse_str(&id).is_ok() {
                w.id = id.clone()
            }
            w.name = label;
            w.game_port = r.get("game_port").unwrap_or(w.game_port);
            w.query_port = r.get("query_port").unwrap_or(w.query_port);
            w.rest_api_enabled = r.get("rest_api_enabled").unwrap_or(false);
            w.rest_api_port = r.get("rest_api_port").unwrap_or(w.rest_api_port);
            w.mods_enabled = r.get("mods_enabled").unwrap_or(true);
            w.extra_args = r.get("extra_args").unwrap_or_default();
            if let Some(cap) = setting(&c, &format!("serverProfilePlayerCap:{id}"))
                .and_then(|v| v.parse::<u16>().ok())
            {
                w.max_players = cap.clamp(1, 128)
            }
            self.registered.insert(path_key(&p));
            entries.push((path_key(&p), id, w));
        }
        for (key, id, w) in &entries {
            if entries.iter().any(|(k, i, _)| k == key && i != id) && active.as_ref() != Some(id) {
                self.warnings.push(format!(
                    "{} • shares a folder, open its private install separately",
                    w.name
                ));
                continue;
            }
            self.items.push(w.clone());
        }
        Ok(())
    }
    fn scan(&mut self, db: &Database) -> AppResult<Value> {
        let mut seen: BTreeSet<_> = db
            .list_server_worlds()?
            .iter()
            .map(|w| path_key(Path::new(&w.install_dir)))
            .collect();
        for root in &self.roots {
            if !direct(root) || !root.is_dir() {
                continue;
            }
            let mut candidates = vec![root.clone()];
            if let Ok(children) = fs::read_dir(root) {
                candidates.extend(
                    children
                        .flatten()
                        .take(1024)
                        .filter(|e| {
                            e.file_type().is_ok_and(|t| t.is_dir())
                                && !e.file_name().to_string_lossy().starts_with('.')
                        })
                        .map(|e| e.path()),
                );
            }
            for p in candidates {
                if present(&p) && !self.registered.contains(&path_key(&p)) {
                    self.items.push(profile(&p));
                }
            }
        }
        // The original launcher kept a clean SteamCMD base beside private
        // profiles. A referenced sibling is a build source, not another world.
        let mut bases=BTreeSet::new();
        for w in &self.items {
            let dir=Path::new(&w.install_dir);
            let Some(parent)=dir.parent().filter(|p|p.ends_with("RSDW-Server-Profiles")) else {continue};
            let marker=dir.join(".rsdw-core.json");
            if !marker.symlink_metadata().is_ok_and(|m|m.is_file() && m.len()<16*1024*1024){continue}
            let Some(meta)=fs::read(&marker).ok().and_then(|b|serde_json::from_slice::<Value>(&b).ok()) else {continue};
            if let Some(core)=meta["coreDir"].as_str().map(Path::new) {
                if direct(core) && core.parent().is_some_and(|p|parent.parent().is_some_and(|root|path_key(p)==path_key(root))) {
                    bases.insert(path_key(core));
                }
            }
        }
        self.items.retain(|w|!bases.contains(&path_key(Path::new(&w.install_dir))));
        let mut linked = 0;
        for w in &self.items {
            let key = path_key(Path::new(&w.install_dir));
            if !seen.insert(key.clone()) {
                continue;
            }
            if !self.explicit && db.get_setting(&format!("unlinked:{key}"))?.as_deref() == Some("1")
            {
                continue;
            }
            match db.link_legacy(w) {
                Ok(true) => {
                    linked += 1;
                    db.set_setting(&format!("unlinked:{key}"), "0")?;
                }
                Ok(false) => {}
                Err(e) => self.warnings.push(format!("{} • {e}", w.name)),
            }
        }
        let paths: BTreeSet<_> = self.items.iter().map(|w|path_key(Path::new(&w.install_dir))).collect();
        let matches: Vec<_> = db.list_server_worlds()?.into_iter()
            .filter(|w| paths.contains(&path_key(Path::new(&w.install_dir))))
            .map(|w|json!({"id":w.id,"name":w.name,"path":w.install_dir})).collect();
        Ok(json!({"linked":linked,"warnings":self.warnings,"matches":matches}))
    }
}
#[tauri::command]
pub async fn find_server_profiles(
    state: tauri::State<'_, crate::AppState>,
    path: Option<PathBuf>,
) -> AppResult<Value> {
    let db = state.db.clone();
    let data = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let mut scan = Scan::default();
        if let Some(p) = path {
            if !direct(&p) {
                return Err(bad(
                    "Select a local server, profiles folder or original Sync registry.",
                ));
            }
            scan.explicit = true;
            if p.is_file() {
                scan.registry(&p)?
            } else {
                if p.join("registry.sqlite").is_file() {
                    scan.registry(&p.join("registry.sqlite"))?
                }
                scan.selected_folder(&p);
            }
        } else {
            let mut bases = vec![data.clone()];
            if std::env::var_os("RSDW_SYNC_DATA_DIR").is_none() {
                #[cfg(windows)]
                scan.local_drives();
                for library in crate::game_detect::steam_libraries() {
                    scan.steam_library(&library);
                }
                if let Some(path) = crate::game_detect::steam_registration(crate::server_host::DRAGONWILDS_SERVER_APP_ID) {
                    if present(&path) { scan.roots.insert(path); }
                }
                for base in [dirs::data_dir(), dirs::data_local_dir()]
                    .into_iter()
                    .flatten()
                {
                    for name in [
                        "dragonwilds-sync-next",
                        "dragonwilds-sync-electron",
                        "RSDW Sync",
                        "RSDW Sync Experimental",
                        "Dragonwilds Sync",
                    ] {
                        bases.push(base.join(name));
                    }
                }
                if let Some(dir) = std::env::var_os("APP_MANAGER_DATA_DIR") {
                    bases.push(dir.into())
                }
            }
            for base in bases {
                if !direct(&base) {
                    continue;
                }
                let file = base.join("registry.sqlite");
                if file.is_file() {
                    if let Err(e) = scan.registry(&file) {
                        scan.warnings
                            .push(format!("Registry {} • {e}", file.display()))
                    }
                }
                scan.standard_locations(&base);
            }
            for w in db.list_server_worlds()? {
                if let Some(parent) = Path::new(&w.install_dir).parent() {
                    if parent.ends_with("Profiles") || parent.ends_with("RSDW-Server-Profiles") {
                        scan.roots.insert(parent.to_owned());
                    }
                }
            }
        }
        scan.scan(&db)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}
pub fn unlink(db: &Database, w: &ServerWorldRecord) -> AppResult<()> {
    db.set_setting(
        &format!("unlinked:{}", path_key(Path::new(&w.install_dir))),
        "1",
    )?;
    db.delete_server_world(&w.id)
}
pub fn validate_folder(db: &Database, p: &Path) -> AppResult<()> {
    if !direct(p)
        || p.exists()
            && (!p.symlink_metadata()?.is_dir() || !present(p) && fs::read_dir(p)?.next().is_some())
    {
        return Err(bad(
            "Choose an empty local directory or an existing Dragonwilds server.",
        ));
    }
    if db
        .list_server_worlds()?
        .iter()
        .any(|w| path_key(Path::new(&w.install_dir)) == path_key(p))
    {
        return Err(bad("This folder already has a profile."));
    }
    Ok(())
}
pub(crate) fn inventory(p: &Path) -> AppResult<Vec<Value>> {
    let game = p.join("RSDragonwilds");
    inventory_paths(&game.join("Binaries/Win64/ue4ss/Mods"),&game.join("Content/Paks"))
}
pub(crate) fn inventory_paths(mods:&Path, paks:&Path)->AppResult<Vec<Value>>{
    let ue=mods.to_owned();
    let rs = ue.join("RuneSchema/mods");
    let mut rows = vec![];
    for (lane, dir, list) in [
        ("UE4SS", ue, "mods.txt"),
        ("RuneSchema", rs, "runeschema.txt"),
        ("PAK", paks.join("~mods"), ""),
        ("LogicMods", paks.join("LogicMods"), ""),
    ] {
        if !dir.is_dir() {
            continue;
        }
        let mut flags = BTreeMap::new();
        let mut positions = BTreeMap::new();
        if !list.is_empty() {
            if let Ok(text) = fs::read_to_string(dir.join(list)) {
                for line in text.lines() {
                    if let Some((k, v)) = line.trim_start_matches('\u{feff}').split_once(':') {
                        if let Some(flag) = crate::server_mods::loader_flag(v.trim()) {
                            let key=k.trim().to_lowercase();
                            let next=positions.len();
                            positions.entry(key.clone()).or_insert(next);
                            flags.insert(key, flag);
                        }
                    }
                }
            }
        }
        let depth = if list.is_empty() { 8 } else { 1 };
        for item in walkdir::WalkDir::new(&dir)
            .min_depth(1)
            .max_depth(depth)
            .follow_root_links(false)
            .into_iter()
            .take(20000)
        {
            let entry = item.map_err(|e| AppError::Other(e.to_string()))?;
            let file = entry.path().to_owned();
            let folder = entry.file_name().to_string_lossy().into_owned();
            if folder.starts_with(".sync-migrating-") { continue; }
            // Loader setup owns the framework. Only children of RuneSchema/mods
            // belong in a user-facing add-on inventory.
            if lane=="UE4SS" && folder.eq_ignore_ascii_case("RuneSchema"){continue;}
            let mut order_key = folder.to_lowercase();
            let mut page = None;
            let (name, enabled, version) = if list.is_empty() {
                let lower = folder.to_ascii_lowercase();
                if !entry.file_type().is_file()
                    || !(lower.ends_with(".pak") || lower.ends_with(".pak.disabled"))
                {
                    continue;
                }
                let disabled = lower.ends_with(".disabled");
                (
                    if disabled {
                        folder[..folder.len() - 9].to_string()
                    } else {
                        folder
                    },
                    Some(!disabled),
                    None,
                )
            } else if lane == "RuneSchema"
                && entry.file_type().is_file()
                && file.extension().is_some_and(|x| {
                    x.eq_ignore_ascii_case("json") || x.eq_ignore_ascii_case("jsonc")
                })
            {
                order_key = file.file_stem().unwrap().to_string_lossy().to_lowercase();
                (
                    folder,
                    Some(flags.get(&order_key).copied().unwrap_or(true)),
                    None,
                )
            } else {
                if !file.is_dir() {
                    continue;
                }
                let key = crate::mod_identity::read(&file);
                page=key.as_ref().and_then(|k|k.project_url.clone().or_else(||k.nexus_id().map(|id|format!("https://www.nexusmods.com/runescapedragonwilds/mods/{id}?tab=files"))));
                let has_pakloader = lane == "UE4SS"
                    && (file.join("paks").is_dir()
                        && fs::read_dir(file.join("paks"))
                            .ok()
                            .into_iter()
                            .flatten()
                            .flatten()
                            .any(|f| {
                                let n = f.file_name().to_string_lossy().to_ascii_lowercase();
                                n == "pakloader.json" || n.ends_with(".pak")
                            })
                        || fs::read_dir(&file)
                            .ok()
                            .into_iter()
                            .flatten()
                            .flatten()
                            .any(|f| {
                                let n = f.file_name().to_string_lossy().to_ascii_lowercase();
                                n == "pakloader.json" || n.ends_with(".pak")
                            }));
                let has_rs_content = lane == "RuneSchema"
                    && fs::read_dir(&file)
                        .ok()
                        .into_iter()
                        .flatten()
                        .flatten()
                        .any(|f| {
                            let p = f.path();
                            let n = f.file_name().to_string_lossy().to_ascii_lowercase();
                            if p.is_file() {
                                return n == "mod.json"
                                    || p.extension().is_some_and(|t| {
                                        t.eq_ignore_ascii_case("json")
                                            || t.eq_ignore_ascii_case("jsonc")
                                    });
                            }
                            if p.is_dir() && matches!(n.as_str(), "logicmods" | "paks") {
                                return walkdir::WalkDir::new(&p)
                                    .max_depth(3)
                                    .into_iter()
                                    .flatten()
                                    .any(|sub| {
                                        sub.file_type().is_file()
                                            && sub
                                                .path()
                                                .extension()
                                                .is_some_and(|ext| ext.eq_ignore_ascii_case("pak"))
                                    });
                            }
                            p.is_dir()
                                && matches!(
                                    n.as_str(),
                                    "recipes"
                                        | "journal"
                                        | "quests"
                                        | "buildings"
                                        | "skills"
                                        | "spells"
                                        | "prayers"
                                        | "items"
                                        | "mounts"
                                        | "loot"
                                        | "vendors"
                                        | "effects"
                                        | "patches"
                                        | "localization"
                                        | "categories"
                                        | "resources"
                                        | "weapons"
                                        | "armor"
                                )
                        });
                if key.is_none()
                    && !flags.contains_key(&folder.to_lowercase())
                    && !file.join("enabled.txt").exists()
                    && !file.join("Scripts/main.lua").is_file()
                    && !file.join("dlls/main.dll").is_file()
                    && !has_pakloader
                    && !has_rs_content
                {
                    continue;
                }
                // UE4SS starts a folder with enabled.txt even when its list says 0.
                let enabled = if lane=="UE4SS" && file.join("enabled.txt").is_file() {Some(true)} else {flags.get(&folder.to_lowercase()).copied().or_else(|| {
                    (lane == "RuneSchema").then_some(true)
                })};
                (
                    key.as_ref().and_then(|k| k.name.clone()).unwrap_or(folder),
                    enabled,
                    key.and_then(|k| k.version),
                )
            };
            rows.push(
                json!({"name":name,"lane":lane,"version":version,"enabled":enabled,"path":file,"page":page,"position":positions.get(&order_key)}),
            );
        }
    }
    rows.sort_by_cached_key(|row| row["name"].as_str().unwrap_or_default().to_lowercase());
    Ok(rows)
}
pub(crate) fn server_rows(
    db: &crate::db::Database, world: &crate::models::ServerWorldRecord,
    candidate: Option<(crate::models::ModLane, &str)>,
) -> AppResult<Vec<Value>> {
    let root = Path::new(&world.install_dir);
    let mut rows = inventory(root)?;
    if let Some((lane, folder)) = candidate {
        crate::installed::include_leftovers(&mut rows, root, &root.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods"), lane, folder)?;
    }
    crate::installed::annotate(&mut rows)?;
    for row in &mut rows {
        crate::installed::enrich(db, row);
        // A managed deployment can detach its own junction during a local
        // update. change_row verifies its destination under the server lock.
        if !world.inherited && row["linked"] == true {
            row["managedLink"] = Value::Bool(true);
        }
    }
    Ok(rows)
}

#[tauri::command]
pub async fn server_inventory(
    state: tauri::State<'_, crate::AppState>,
    world_id: String,
    expected_dir: Option<String>,
    lane: Option<crate::models::ModLane>,
    folder: Option<String>,
) -> AppResult<Vec<Value>> {
    let db = state.db.clone();
    let data = state.data_dir.clone();
    let w = db.get_server_world(&world_id)?;
    if expected_dir.is_some_and(|dir| dir != w.install_dir) {
        return Err(crate::AppError::Config("The server folder changed. Reopen the profile.".into()));
    }
    tokio::task::spawn_blocking(move || {
        let mut rows=server_rows(&db,&w,lane.zip(folder.as_deref()))?;
        if !w.inherited && lane.is_none() {
            if let Some(raw)=db.get_setting(&format!("server-deployment:{}",w.id))? {
                let entries:Vec<crate::models::DeploymentRecord>=serde_json::from_str(&raw)?;
                let inst=crate::game_detect::build_installation(crate::models::GamePlatform::Steam,Path::new(&w.install_dir));
                crate::mod_lifecycle::annotate(&db,&w.profile_id,&entries,&inst,Some(&w),&mut rows)?;
            }
        }
        crate::server_roles::annotate(&db,&w,&mut rows)?;
        crate::install_manifest::attach_bundle_metadata_to_rows(&data, &mut rows);
        Ok(rows)
    })
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selected_steam_client_resolves_other_library_and_server_profiles() {
        let tmp = tempfile::tempdir().unwrap();
        let steam = tmp.path().join("Steam");
        let lib = tmp.path().join("Other disk");
        let apps = lib.join("steamapps");
        let server = apps.join("common/CustomServer");
        let second = server.join("RSDW-Server-Profiles/Other");
        fs::create_dir_all(steam.join("steamapps")).unwrap();
        fs::create_dir_all(&second).unwrap();
        fs::write(steam.join("steamapps/libraryfolders.vdf"),
            format!(r#""libraryfolders" {{ "1" {{ "path" {} }} }}"#, serde_json::to_string(&lib).unwrap())).unwrap();
        fs::write(apps.join("appmanifest_4019830.acf"), r#""appid" "4019830" "installdir" "CustomServer""#).unwrap();
        for dir in [&server,&second] { fs::write(dir.join("RSDragonwildsServer.exe"), "fixture").unwrap(); }
        let db = Database::open_in_memory().unwrap();
        for (i, path) in [steam,apps.clone(),apps.join("common"),lib].into_iter().enumerate() {
            let mut scan = Scan::default();
            scan.selected_folder(&path);
            let result = scan.scan(&db).unwrap();
            assert_eq!(result["linked"], if i==0 {2} else {0});
            assert_eq!(result["matches"].as_array().unwrap().len(),2);
        }
    }
    #[test]
    fn steam_server_manifest_identifies_a_custom_install_without_a_game() {
        let tmp = tempfile::tempdir().unwrap();
        let apps = tmp.path().join("steamapps");
        let server = apps.join("common/Private World");
        let bin = server.join("RSDragonwilds/Binaries/Win64");
        fs::create_dir_all(&bin).unwrap();
        fs::write(apps.join("appmanifest_4019830.acf"), r#""appid" "4019830" "installdir" "Private World""#).unwrap();
        let db = Database::open_in_memory().unwrap();
        let mut scan = Scan::default();
        scan.steam_library(tmp.path());
        assert_eq!(scan.scan(&db).unwrap()["linked"], 0);
        fs::write(bin.join("RSDragonwildsServer-Win64-Shipping.exe"), "fixture").unwrap();
        assert!(!crate::game_detect::build_installation(crate::models::GamePlatform::Steam, &server).is_valid);
        assert_eq!(scan.scan(&db).unwrap()["linked"], 1);
        assert_eq!(scan.scan(&db).unwrap()["linked"], 0);
        assert_eq!(Path::new(&db.list_server_worlds().unwrap()[0].install_dir), server);
    }
    #[test]
    fn steam_server_fallback_ignores_client_and_unsafe_manifest_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let apps = tmp.path().join("SteamLibrary/steamapps");
        let common = apps.join("common");
        let game = common.join("RuneScape Dragonwilds");
        let server = common.join("RuneScape Dragonwilds Dedicated Server");
        fs::create_dir_all(&game).unwrap();
        fs::create_dir_all(&server).unwrap();
        fs::write(game.join("RSDragonwilds.exe"), "fixture").unwrap();
        fs::write(server.join("RSDragonwildsServer.exe"), "fixture").unwrap();
        fs::write(apps.join("appmanifest_4019830.acf"), r#""appid" "4019830" "installdir" "../escape""#).unwrap();
        let mut scan = Scan::default();
        scan.standard_locations(tmp.path());
        assert!(!scan.roots.contains(&common.join("../escape")));
        let db = Database::open_in_memory().unwrap();
        assert_eq!(scan.scan(&db).unwrap()["linked"], 1);
        assert_eq!(Path::new(&db.list_server_worlds().unwrap()[0].install_dir), server);
    }
    #[test]
    fn legacy_steamcmd_folders_are_discovered_without_registry() {
        let tmp = tempfile::tempdir().unwrap();
        let common = tmp
            .path()
            .join("Dragonwilds Server/steamcmd/steamapps/common");
        for name in [
            "RSDW-Server-Profiles/OK",
            "RSDW/Profiles/Second",
            "RSDW-Server-Profiles/.staging",
            "unrelated",
        ] {
            let p = common.join(name);
            fs::create_dir_all(&p).unwrap();
            fs::write(p.join("RSDragonwildsServer.exe"), "fixture").unwrap();
        }
        let mut scan = Scan::default();
        scan.standard_locations(tmp.path());
        let db = Database::open_in_memory().unwrap();
        assert_eq!(scan.scan(&db).unwrap()["linked"], 2);
        assert_eq!(db.list_server_worlds().unwrap().len(), 2);
    }
    #[test]
    fn inherits_once_skips_missing_and_preserves_install() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("RSDW-Server-Profiles");
        let id = uuid::Uuid::new_v4().to_string();
        let p = root.join(&id);
        let ue = p.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods");
        fs::create_dir_all(ue.join("Example")).unwrap();
        fs::write(ue.join("Example/ID.txt"), "ModID: Sample\nName: Installed").unwrap();
        fs::write(ue.join("mods.txt"), "Example : 0").unwrap();
        fs::write(p.join("RSDragonwildsServer.exe"), "fixture").unwrap();
        let file = tmp.path().join("registry.sqlite");
        let legacy = Connection::open(&file).unwrap();
        legacy.execute_batch("CREATE TABLE worlds(world_id TEXT,display_name TEXT,install_dir TEXT,game_port INTEGER);CREATE TABLE app_settings(key TEXT,value TEXT); INSERT INTO worlds VALUES ('abc','Gone','missing',7777);").unwrap();
        legacy
            .execute(
                "INSERT INTO worlds VALUES(?1,'Host',?2,8123)",
                rusqlite::params![id, p.to_string_lossy()],
            )
            .unwrap();
        drop(legacy);
        let previous = fs::read(&file).unwrap();
        let db = Database::open_in_memory().unwrap();
        let mut scan = Scan::default();
        scan.registry(&file).unwrap();
        scan.roots.insert(root);
        assert_eq!(scan.scan(&db).unwrap()["linked"], 1);
        assert_eq!(scan.scan(&db).unwrap()["linked"], 0);
        let w = db.get_server_world(&id).unwrap();
        assert_eq!(w.game_port, 8123);
        assert!(w.inherited && !w.sync_enabled);
        assert!(db.list_profile_mods(&w.profile_id).unwrap().is_empty());
        assert_eq!(inventory(&p).unwrap()[0]["enabled"], false);
        assert_eq!(fs::read(file).unwrap(), previous);
        unlink(&db, &w).unwrap();
        assert_eq!(scan.scan(&db).unwrap()["linked"], 0);
        assert!(server_binary_path(&p).is_file());
    }
}
