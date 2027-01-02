use crate::models::{GameInstallation, GamePlatform};
use regex::Regex;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

pub const STEAM_APP_ID: &str = "1374490";
pub const XBOX_PACKAGE_FAMILY: &str = "JagexLimited.Dominion_srxstwq7wczqa";

/// Normalizes any user-picked or detected Dragonwilds folder (game root, Content/,
/// RSDragonwilds/, Binaries/Win64|WinGDK, ue4ss/, Mods/, RuneSchema/, Paks/, ~mods/, LogicMods/)
/// into `(normalized_root, base_game_dir)`.
pub fn resolve_game_dirs(platform: GamePlatform, input: &Path) -> (PathBuf, PathBuf) {
    let p = input.to_path_buf();

    // 1. Walk upward looking for an ancestor that IS `RSDragonwilds` (containing Binaries or Content)
    //    so picking `ue4ss`, `ue4ss/Mods`, `RuneSchema/mods`, `Content/Paks/~mods`, `LogicMods`, etc.
    //    always resolves cleanly back to the real game root!
    for anc in p.ancestors() {
        let aname = anc
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if aname == "rsdragonwilds"
            && (anc.join("Binaries").is_dir() || anc.join("Content").is_dir())
        {
            let parent = anc.parent().unwrap_or(anc);
            let parent_name = parent
                .file_name()
                .map(|n| n.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            let root = if parent_name == "content" {
                parent.parent().unwrap_or(parent).to_path_buf()
            } else {
                parent.to_path_buf()
            };
            return (root, anc.to_path_buf());
        }
        // Also handle picking a folder directly inside Binaries/Win64 or Binaries/WinGDK even if parent isn't named RSDragonwilds
        if aname == "win64" || aname == "wingdk" {
            if let Some(rs_dir) = anc.parent().and_then(|b| b.parent()) {
                let parent = rs_dir.parent().unwrap_or(rs_dir);
                let parent_name = parent
                    .file_name()
                    .map(|n| n.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                let root = if parent_name == "content" {
                    parent.parent().unwrap_or(parent).to_path_buf()
                } else {
                    parent.to_path_buf()
                };
                return (root, rs_dir.to_path_buf());
            }
        }
    }

    let fname = p
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();

    match platform {
        GamePlatform::GamePass => {
            if p.join("Content").join("RSDragonwilds").exists() {
                (p.clone(), p.join("Content").join("RSDragonwilds"))
            } else if p.join("RSDragonwilds").exists() {
                let root = if fname == "content" {
                    p.parent().unwrap_or(&p).to_path_buf()
                } else {
                    p.clone()
                };
                (root, p.join("RSDragonwilds"))
            } else if p.join("Binaries").join("WinGDK").exists() {
                let root = p.parent().unwrap_or(&p).to_path_buf();
                (root, p)
            } else {
                (p.clone(), p.join("Content").join("RSDragonwilds"))
            }
        }
        GamePlatform::Steam | GamePlatform::Epic => {
            if p.join("RSDragonwilds").exists() {
                (p.clone(), p.join("RSDragonwilds"))
            } else if p.join("Content").join("RSDragonwilds").exists() {
                // User picked a Game Pass folder while Steam/Epic was selected
                (p.clone(), p.join("Content").join("RSDragonwilds"))
            } else if p.join("Binaries").join("Win64").exists()
                || p.join("Content").join("Paks").exists()
            {
                let root = p.parent().unwrap_or(&p).to_path_buf();
                (root, p)
            } else {
                (p.clone(), p.join("RSDragonwilds"))
            }
        }
    }
}

/// Infers whether a user-picked game or mod directory belongs to Steam, Epic, or Game Pass.
pub fn infer_platform_from_path(input: &Path, fallback: GamePlatform) -> GamePlatform {
    let lower_full = input.to_string_lossy().to_lowercase();
    if lower_full.contains("wingdk")
        || lower_full.contains("xboxgames")
        || lower_full.contains("modifiablewindowsapps")
        || lower_full.contains("jagexlimited.dominion")
    {
        return GamePlatform::GamePass;
    }

    // Resolve using both GamePass and Steam layouts to inspect actual Binaries subdir
    for candidate_plat in [GamePlatform::GamePass, GamePlatform::Steam] {
        let (root, base) = resolve_game_dirs(candidate_plat, input);
        if base.join("Binaries").join("WinGDK").exists()
            || root.join("Content").join("MicrosoftGame.config").exists()
            || root.join("MicrosoftGame.config").exists()
        {
            return GamePlatform::GamePass;
        }
        if root.join(".egstore").exists() || lower_full.contains("epic games") {
            return GamePlatform::Epic;
        }
        if base.join("Binaries").join("Win64").exists() {
            if lower_full.contains("steamapps") || read_steam_build_id(&root).is_some() {
                return GamePlatform::Steam;
            }
            return if fallback == GamePlatform::Epic {
                GamePlatform::Epic
            } else {
                GamePlatform::Steam
            };
        }
    }

    fallback
}

/// Resolves the Dragonwilds `Saved/` directory for a given installation.
/// On Linux / Steam Deck (Proton), locates `<steamapps>/compatdata/1374490/pfx/drive_c/users/steamuser/AppData/Local/RSDragonwilds/Saved`.
pub fn resolve_saved_root(platform: GamePlatform, norm_root: &Path) -> PathBuf {
    #[cfg(target_os = "linux")]
    {
        if platform == GamePlatform::Steam {
            // Check sibling steamapps/compatdata/1374490 first (works for internal SSD & Steam Deck microSD!)
            if let Some(steamapps) = norm_root.parent().and_then(|c| c.parent()) {
                let pfx_saved = steamapps
                    .join("compatdata")
                    .join(STEAM_APP_ID)
                    .join("pfx/drive_c/users/steamuser/AppData/Local/RSDragonwilds/Saved");
                if pfx_saved.exists() || steamapps.join("compatdata").join(STEAM_APP_ID).exists() {
                    return pfx_saved;
                }
            }
            if let Some(home) = dirs::home_dir() {
                for steam_base in [
                    home.join(".local/share/Steam"),
                    home.join(".steam/steam"),
                    home.join(".var/app/com.valvesoftware.Steam/.local/share/Steam"),
                ] {
                    let compat = steam_base.join("steamapps/compatdata").join(STEAM_APP_ID);
                    if compat.exists() {
                        return compat
                            .join("pfx/drive_c/users/steamuser/AppData/Local/RSDragonwilds/Saved");
                    }
                }
            }
        }
    }

    let _ = (platform, norm_root);
    let local_app_data =
        dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("C:\\Users\\Public"));
    local_app_data.join("RSDragonwilds").join("Saved")
}

pub fn build_installation(platform: GamePlatform, root: &Path) -> GameInstallation {
    let local_app_data =
        dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("C:\\Users\\Public"));
    let (norm_root, base_game_dir) = resolve_game_dirs(platform, root);
    let saved_root = resolve_saved_root(platform, &norm_root);

    let (bin_subdir, exe_name, saves_dir, char_saves_dir, build_id) = match platform {
        GamePlatform::Steam => {
            let saves = saved_root.join("SaveGames");
            let chars = saved_root.join("SaveCharacters");
            let build = read_steam_build_id(&norm_root);
            (
                "Win64",
                "RSDragonwilds-Win64-Shipping.exe",
                saves,
                Some(chars),
                build,
            )
        }
        GamePlatform::Epic => {
            let saves = saved_root.join("SaveGames");
            let chars = saved_root.join("SaveCharacters");
            (
                "Win64",
                "RSDragonwilds-Win64-Shipping.exe",
                saves,
                Some(chars),
                None,
            )
        }
        GamePlatform::GamePass => {
            let saves = local_app_data
                .join("Packages")
                .join(XBOX_PACKAGE_FAMILY)
                .join("SystemAppData")
                .join("wgs");
            (
                "WinGDK",
                "RSDragonwilds-WinGDK-Shipping.exe",
                saves,
                None,
                None,
            )
        }
    };

    let binaries_dir = base_game_dir.join("Binaries").join(bin_subdir);
    let shipping_exe = binaries_dir.join(exe_name);
    let fallback_exe = norm_root.join("RSDragonwilds.exe");
    let content_exe = norm_root.join("Content").join("RSDragonwilds.exe");
    let exe_path = if shipping_exe.exists() {
        shipping_exe
    } else if content_exe.exists() {
        content_exe
    } else if fallback_exe.exists() {
        fallback_exe
    } else {
        binaries_dir.join(exe_name)
    };

    let ue4ss_dir = binaries_dir.join("ue4ss");
    let ue4ss_mods_dir = ue4ss_dir.join("Mods");
    let runeschema_dir = ue4ss_mods_dir.join("RuneSchema");
    let runeschema_mods_dir = runeschema_dir.join("mods");
    let paks_dir = base_game_dir.join("Content").join("Paks");
    let mods_pak_dir = paks_dir.join("~mods");

    let config_dir = saved_root.join("Config").join(match platform {
        GamePlatform::Steam | GamePlatform::Epic => "Windows",
        GamePlatform::GamePass => "WinGDK",
    });
    let crashes_dir = saved_root.join("Crashes");
    let logs_dir = saved_root.join("Logs");

    // Dedicated servers have the same Win64 and Paks directories as the game.
    let is_valid = exe_path.is_file() || ((binaries_dir.exists() || paks_dir.exists())
        && !crate::server_host::server_binary_path(&norm_root).is_file());

    GameInstallation {
        platform,
        root_path: norm_root.to_string_lossy().to_string(),
        binaries_dir: binaries_dir.to_string_lossy().to_string(),
        exe_path: exe_path.to_string_lossy().to_string(),
        // Incomplete folders can be useful for mod inspection, but must not be
        // suggested as playable clients by the setup guide.
        has_game_executable: binaries_dir.is_dir() && exe_path.is_file(),
        ue4ss_dir: ue4ss_dir.to_string_lossy().to_string(),
        ue4ss_mods_dir: ue4ss_mods_dir.to_string_lossy().to_string(),
        runeschema_dir: runeschema_dir.to_string_lossy().to_string(),
        runeschema_mods_dir: runeschema_mods_dir.to_string_lossy().to_string(),
        paks_dir: paks_dir.to_string_lossy().to_string(),
        mods_pak_dir: mods_pak_dir.to_string_lossy().to_string(),
        saves_dir: saves_dir.to_string_lossy().to_string(),
        character_saves_dir: char_saves_dir.map(|p| p.to_string_lossy().to_string()),
        config_dir: config_dir.to_string_lossy().to_string(),
        crashes_dir: crashes_dir.to_string_lossy().to_string(),
        logs_dir: logs_dir.to_string_lossy().to_string(),
        build_id,
        is_valid,
    }
}

pub fn check_game_folder(platform: GamePlatform, folder: &Path) -> crate::AppResult<GameInstallation> {
    if !folder.is_absolute() || !folder.is_dir() {
        return Err(crate::AppError::Config("Choose an existing Dragonwilds folder.".into()));
    }
    let candidate = build_installation(platform, folder);
    let root = Path::new(&candidate.root_path);
    // Validate the normalized root that Sync will actually use after a restart.
    let game = build_installation(platform, root);
    let detected = infer_platform_from_path(root, platform);
    if detected != platform {
        let label = match detected {
            GamePlatform::Steam => "Steam",
            GamePlatform::Epic => "Epic Games",
            GamePlatform::GamePass => "Game Pass",
        };
        return Err(crate::AppError::Config(format!(
            "This looks like a {label} installation. Go back to change storefronts or choose another folder."
        )));
    }
    if !game.has_game_executable && crate::server_host::server_binary_path(root).is_file() {
        return Err(crate::AppError::Config("Dedicated server detected. Open Host and link this folder to manage server mods.".into()));
    }
    if !game.has_game_executable {
        return Err(crate::AppError::Config(format!(
            "Could not find the Dragonwilds game executable and {} binaries. Choose the folder containing the installed game.",
            platform.binary_subdir()
        )));
    }
    Ok(game)
}

/// Detects ALL Dragonwilds installations across Steam (Win64), Epic Games (Win64),
/// and Xbox App / PC Game Pass (WinGDK), scanning registries, manifests, and all local drives.
/// A launch only needs the selected store. Keep the same precedence as the
/// full Settings scan, but stop at the first valid root.
pub fn active_installation(settings: &crate::models::AppSettings) -> crate::AppResult<GameInstallation> {
    let platform = settings.active_platform;
    let (custom, detect): (_, fn() -> Vec<PathBuf>) = match platform {
        GamePlatform::Steam => (&settings.steam_root_override, auto_detect_steam_games),
        GamePlatform::Epic => (&settings.epic_root_override, auto_detect_epic_games),
        GamePlatform::GamePass => (&settings.gamepass_root_override, auto_detect_gamepass_games),
    };
    let manual = custom.as_deref().filter(|s| !s.trim().is_empty())
        .map(|root| build_installation(platform, Path::new(root)));
    if let Some(inst) = manual.as_ref().filter(|i| i.is_valid) {
        return Ok(inst.clone());
    }
    let mut partial = None;
    for path in detect() {
        let inst = build_installation(platform, &path);
        if inst.has_game_executable {
            return Ok(inst);
        }
        if inst.is_valid && partial.is_none() {
            partial = Some(inst);
        }
    }
    partial.or(manual.filter(|i| !crate::server_host::server_binary_path(Path::new(&i.root_path)).is_file()))
        .ok_or_else(|| crate::AppError::Config(format!("No {platform:?} installation found. Set the game folder in Settings.")))
}

pub fn detect_installations(
    steam_override: Option<&str>,
    epic_override: Option<&str>,
    gamepass_override: Option<&str>,
) -> Vec<GameInstallation> {
    let mut found: Vec<(GameInstallation, bool)> = Vec::new();
    let mut seen_keys: HashSet<String> = HashSet::new();

    let mut push_unique = |inst: GameInstallation, manual: bool| {
        if !manual && !inst.is_valid {
            return;
        }
        let key = format!(
            "{}:{}",
            inst.platform.as_str(),
            inst.root_path.replace('\\', "/").trim_end_matches('/').to_lowercase()
        );
        if !seen_keys.insert(key) {
            return;
        }
        // Windows can expose the same Xbox game through several package junctions.
        // Keep manual overrides first and retain both paths if identity can't be verified.
        if inst.platform == GamePlatform::GamePass && inst.has_game_executable
            && found.iter().any(|(other, _)| {
                other.platform == inst.platform && other.has_game_executable
                    && same_file::is_same_file(&other.binaries_dir, &inst.binaries_dir).unwrap_or(false)
            })
        {
            return;
        }
        found.push((inst, manual));
    };

    // 1. Steam (Win64)
    if let Some(custom) = steam_override.filter(|s| !s.trim().is_empty()) {
        push_unique(build_installation(GamePlatform::Steam, Path::new(custom)), true);
    }
    for path in auto_detect_steam_games() {
        push_unique(build_installation(GamePlatform::Steam, &path), false);
    }

    // 2. Epic Games Store (Win64)
    if let Some(custom) = epic_override.filter(|s| !s.trim().is_empty()) {
        push_unique(build_installation(GamePlatform::Epic, Path::new(custom)), true);
    }
    for path in auto_detect_epic_games() {
        push_unique(build_installation(GamePlatform::Epic, &path), false);
    }

    // 3. Game Pass / Xbox App (WinGDK)
    if let Some(custom) = gamepass_override.filter(|s| !s.trim().is_empty()) {
        push_unique(build_installation(GamePlatform::GamePass, Path::new(custom)), true);
    }
    for path in auto_detect_gamepass_games() {
        push_unique(build_installation(GamePlatform::GamePass, &path), false);
    }

    // Keep an explicit valid override first, then playable clients, then partial installs.
    found.sort_by_key(|(game, manual)| (!game.is_valid, !*manual, !game.has_game_executable));
    found.into_iter().map(|(game, _)| game).collect()
}

fn existing_windows_drives() -> Vec<String> {
    ('C'..='Z')
        .map(|d| format!("{d}:\\"))
        .filter(|root| Path::new(root).exists())
        .collect()
}

pub(crate) fn steam_libraries() -> Vec<PathBuf> {
    let mut steam_roots = Vec::new();

    #[cfg(windows)]
    {
        use winreg::enums::*;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(key) = hkcu.open_subkey("Software\\Valve\\Steam") {
            if let Ok(path) = key.get_value::<String, _>("SteamPath") {
                steam_roots.push(PathBuf::from(path));
            }
        }
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        for reg_path in [
            "SOFTWARE\\WOW6432Node\\Valve\\Steam",
            "SOFTWARE\\Valve\\Steam",
        ] {
            if let Ok(key) = hklm.open_subkey(reg_path) {
                if let Ok(path) = key.get_value::<String, _>("InstallPath") {
                    steam_roots.push(PathBuf::from(path));
                }
            }
        }
    }

    #[cfg(windows)]
    {
        steam_roots.push(PathBuf::from("C:\\Program Files (x86)\\Steam"));
        steam_roots.push(PathBuf::from("C:\\Program Files\\Steam"));
    }

    #[cfg(target_os = "linux")]
    {
        if let Some(home) = dirs::home_dir() {
            steam_roots.push(home.join(".local/share/Steam"));
            steam_roots.push(home.join(".steam/steam"));
            steam_roots.push(home.join(".steam/root"));
            // Flatpak Steam
            steam_roots.push(home.join(".var/app/com.valvesoftware.Steam/.local/share/Steam"));
        }
        // Steam Deck microSD card & removable media mounts
        steam_roots.push(PathBuf::from("/run/media/mmcblk0p1"));
        if let Ok(users) = std::fs::read_dir("/run/media") {
            for user_entry in users.flatten() {
                let upath = user_entry.path();
                if upath.join("steamapps").is_dir() {
                    steam_roots.push(upath.clone());
                }
                if let Ok(mounts) = std::fs::read_dir(&upath) {
                    for m in mounts.flatten() {
                        if m.path().join("steamapps").is_dir() {
                            steam_roots.push(m.path());
                        }
                    }
                }
            }
        }
    }

    let mut library_paths = Vec::new();
    for steam_root in steam_roots {
        if !steam_root.exists() {
            continue;
        }
        library_paths.push(steam_root.clone());
        let vdf = steam_root.join("steamapps").join("libraryfolders.vdf");
        if let Ok(text) = std::fs::read_to_string(&vdf) {
            for lib in parse_steam_library_folders(&text) {
                library_paths.push(PathBuf::from(lib));
            }
        }
    }

    for drive in existing_windows_drives() {
        library_paths.push(PathBuf::from(&drive).join("SteamLibrary"));
        library_paths.push(PathBuf::from(&drive).join("Steam"));
        library_paths.push(PathBuf::from(&drive).join("Games").join("SteamLibrary"));
    }

    let mut seen = HashSet::new();
    library_paths.retain(|p| seen.insert(p.clone()));
    library_paths
}

pub(crate) fn steam_registration(app: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        use winreg::{enums::HKEY_LOCAL_MACHINE, RegKey};
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        for base in [r"SOFTWARE", r"SOFTWARE\WOW6432Node"] {
            let path = format!(r"{base}\Microsoft\Windows\CurrentVersion\Uninstall\Steam App {app}");
            if let Ok(dir) = hklm.open_subkey(path).and_then(|k| k.get_value::<String,_>("InstallLocation")) {
                let folder = PathBuf::from(dir);
                if folder.is_dir() { return Some(folder); }
            }
        }
        None
    }
    #[cfg(not(windows))]
    { let _ = app; None }
}

fn auto_detect_steam_games() -> Vec<PathBuf> {
    let mut results = Vec::new();
    if let Some(path) = steam_registration(&STEAM_APP_ID.to_string()).filter(|p| p.exists()) {
        results.push(path);
    }
    for lib in steam_libraries() {
        let steamapps = lib.join("steamapps");
        if !steamapps.exists() {
            continue;
        }
        let manifest = steamapps.join(format!("appmanifest_{STEAM_APP_ID}.acf"));
        if let Ok(text) = std::fs::read_to_string(&manifest) {
            if let Some(install_dir) = parse_vdf_value(&text, "installdir") {
                let candidate = steamapps.join("common").join(install_dir);
                if candidate.exists() {
                    results.push(candidate);
                }
            }
        }
        let common = steamapps.join("common");
        if let Ok(entries) = std::fs::read_dir(&common) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if name.contains("dragonwilds") && entry.path().is_dir() {
                    results.push(entry.path());
                }
            }
        }
    }

    results
}

fn auto_detect_epic_games() -> Vec<PathBuf> {
    let mut results = Vec::new();

    // 1. Epic Games Launcher manifest .item files
    let manifests_dir = PathBuf::from("C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests");
    if let Ok(entries) = std::fs::read_dir(&manifests_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("item") {
                if let Ok(text) = std::fs::read_to_string(&p) {
                    if let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) {
                        let display = json
                            .get("DisplayName")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_lowercase();
                        if display.contains("dragonwilds") {
                            if let Some(loc) = json.get("InstallLocation").and_then(|v| v.as_str()) {
                                let candidate = PathBuf::from(loc);
                                if candidate.exists() {
                                    results.push(candidate);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Scan all local drives for Epic Games folders (Windows) or Heroic Games Launcher (Linux/Steam Deck)
    #[cfg(windows)]
    for drive in existing_windows_drives() {
        for base in [
            PathBuf::from(&drive).join("Program Files").join("Epic Games"),
            PathBuf::from(&drive).join("Epic Games"),
            PathBuf::from(&drive).join("Games").join("Epic Games"),
        ] {
            if let Ok(entries) = std::fs::read_dir(&base) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_lowercase();
                    if name.contains("dragonwilds") && entry.path().is_dir() {
                        results.push(entry.path());
                    }
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    if let Some(home) = dirs::home_dir() {
        for heroic_base in [
            home.join("Games/Heroic"),
            home.join("Games/Epic"),
            PathBuf::from("/run/media/mmcblk0p1/Games/Heroic"),
        ] {
            if let Ok(entries) = std::fs::read_dir(&heroic_base) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_lowercase();
                    if name.contains("dragonwilds") && entry.path().is_dir() {
                        results.push(entry.path());
                    }
                }
            }
        }
    }

    results
}

fn auto_detect_gamepass_games() -> Vec<PathBuf> {
    let mut results = Vec::new();
    let mut xbox_roots: Vec<PathBuf> = Vec::new();

    // 1. Query Windows GamingServices & Appx PackageRepository registry for JagexLimited.Dominion
    #[cfg(windows)]
    {
        use winreg::enums::*;
        use winreg::RegKey;
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        for repo_path in [
            "SOFTWARE\\Microsoft\\GamingServices\\PackageRepository\\Package",
            "SOFTWARE\\Microsoft\\GamingServices\\PackageRepository\\Root",
        ] {
            if let Ok(pkg_root) = hklm.open_subkey(repo_path) {
                for sub_name in pkg_root.enum_keys().flatten() {
                    let lower = sub_name.to_lowercase();
                    if lower.contains("dominion") || lower.contains("dragonwilds") {
                        if let Ok(sub) = pkg_root.open_subkey(&sub_name) {
                            if let Ok(root) = sub.get_value::<String, _>("Root") {
                                let p = PathBuf::from(root);
                                if p.exists() {
                                    results.push(p);
                                }
                            }
                            for child_name in sub.enum_keys().flatten() {
                                if let Ok(child) = sub.open_subkey(&child_name) {
                                    if let Ok(root) = child.get_value::<String, _>("Root") {
                                        let p = PathBuf::from(root);
                                        if p.exists() {
                                            results.push(p);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Canonical Windows 10/11 Appx package repository (finds Game Pass installs anywhere!)
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(pkgs) = hkcu.open_subkey(
            "Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages",
        ) {
            for pkg_name in pkgs.enum_keys().flatten() {
                let lower = pkg_name.to_lowercase();
                if lower.contains("dominion") || lower.contains("dragonwilds") {
                    if let Ok(sub) = pkgs.open_subkey(&pkg_name) {
                        if let Ok(root) = sub.get_value::<String, _>("PackageRootFolder") {
                            let p = PathBuf::from(root);
                            if p.exists() {
                                results.push(p);
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Parse `.GamingRoot` on every Windows drive (reveals custom XboxGames folders!)
    for drive in existing_windows_drives() {
        let drive_path = PathBuf::from(&drive);
        let gaming_root_file = drive_path.join(".GamingRoot");
        if let Ok(bytes) = std::fs::read(&gaming_root_file) {
            if let Some(rel) = parse_gaming_root_bytes(&bytes) {
                xbox_roots.push(drive_path.join(rel));
            }
        }
        xbox_roots.push(drive_path.join("XboxGames"));
        xbox_roots.push(drive_path.join("Games").join("XboxGames"));
        xbox_roots.push(drive_path.join("Program Files").join("ModifiableWindowsApps"));
    }

    // 3. Scan all discovered Xbox / Game Pass root folders
    for base in xbox_roots {
        if let Ok(entries) = std::fs::read_dir(&base) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if (name.contains("dragonwilds") || name.contains("dominion"))
                    && entry.path().is_dir()
                {
                    results.push(entry.path());
                }
            }
        }
    }

    // Prefer the Xbox library users manage over its WindowsApps package alias.
    results.sort_by_key(|path| is_windows_package(path));
    results
}

fn is_windows_package(path: &Path) -> bool {
    path.components().any(|part| part.as_os_str().eq_ignore_ascii_case("WindowsApps"))
}

/// Parses Microsoft Xbox App's binary `.GamingRoot` file (`RGBX` header + UTF-16LE relative path).
pub fn parse_gaming_root_bytes(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 10 || &bytes[0..4] != b"RGBX" {
        return None;
    }
    let payload = &bytes[8..];
    let mut u16s = Vec::with_capacity(payload.len() / 2);
    for chunk in payload.chunks_exact(2) {
        let code = u16::from_le_bytes([chunk[0], chunk[1]]);
        if code == 0 {
            if !u16s.is_empty() {
                break;
            }
            continue;
        }
        u16s.push(code);
    }
    let decoded = String::from_utf16(&u16s).ok()?;
    let trimmed = decoded.trim().trim_matches('\\').trim_matches('/');
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn read_steam_build_id(game_root: &Path) -> Option<String> {
    let steamapps = game_root.parent()?.parent()?;
    let manifest = steamapps.join(format!("appmanifest_{STEAM_APP_ID}.acf"));
    let text = std::fs::read_to_string(manifest).ok()?;
    parse_vdf_value(&text, "buildid")
}

pub fn parse_steam_library_folders(vdf: &str) -> Vec<String> {
    let re = Regex::new(r#""path"\s+"([^"]+)""#).unwrap();
    re.captures_iter(vdf)
        .filter_map(|c| c.get(1).map(|m| m.as_str().replace("\\\\", "\\")))
        .collect()
}

pub fn parse_vdf_value(vdf: &str, key: &str) -> Option<String> {
    let pattern = format!(r#""{}"\s+"([^"]+)""#, regex::escape(key));
    let re = Regex::new(&pattern).ok()?;
    re.captures(vdf)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().replace("\\\\", "\\"))
}

/// Locates `gamelaunchhelper.exe` for Xbox / PC Game Pass (WinGDK) installations.
pub fn find_gamepass_launch_helper(root_path: &Path) -> Option<PathBuf> {
    for candidate in [
        root_path.join("Content").join("gamelaunchhelper.exe"),
        root_path.join("gamelaunchhelper.exe"),
    ] {
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Reads the Game Pass AUMID (`<PackageFamily>!<ExecutableId>`) from `MicrosoftGame.config`.
pub fn read_gamepass_aumid(root_path: &Path) -> String {
    let mut exe_id = "AppRSDragonwildsShipping".to_string();
    for cfg in [
        root_path.join("Content").join("MicrosoftGame.config"),
        root_path.join("MicrosoftGame.config"),
    ] {
        if let Ok(text) = std::fs::read_to_string(&cfg) {
            if let Ok(re) = Regex::new(r#"(?i)<Executable[^>]*\bId\s*=\s*"([^"]+)""#) {
                if let Some(cap) = re.captures(&text).and_then(|c| c.get(1)) {
                    let v = cap.as_str().trim();
                    if !v.is_empty()
                        && v.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
                    {
                        exe_id = v.to_string();
                        break;
                    }
                }
            }
        }
    }
    format!("{XBOX_PACKAGE_FAMILY}!{exe_id}")
}

/// Looks up the Epic Games Launcher `com.epicgames.launcher://` URI for an Epic Dragonwilds install.
pub fn find_epic_launch_uri(root_path: &Path) -> Option<String> {
    let manifests_dir = PathBuf::from("C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests");
    let entries = std::fs::read_dir(&manifests_dir).ok()?;
    let norm_root = root_path
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase();

    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("item") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&p) else {
            continue;
        };
        let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) else {
            continue;
        };
        let display = json
            .get("DisplayName")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        let loc = json
            .get("InstallLocation")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase();

        if (!norm_root.is_empty() && loc == norm_root) || display.contains("dragonwilds") {
            let ns = json.get("CatalogNamespace").and_then(|v| v.as_str())?;
            let item = json.get("CatalogItemId").and_then(|v| v.as_str())?;
            let app = json.get("AppName").and_then(|v| v.as_str())?;
            let valid_id = |s: &str| {
                !s.is_empty()
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
            };
            if valid_id(ns) && valid_id(item) && valid_id(app) {
                return Some(format!(
                    "com.epicgames.launcher://apps/{ns}%3A{item}%3A{app}?action=launch&silent=true"
                ));
            }
        }
    }
    None
}

#[derive(Debug, Clone, Default)]
pub struct RunningGameInfo {
    /// Unix epoch seconds when a Steam/Epic (`Win64`) client process started, if running.
    pub win64_started: Option<u64>,
    /// Unix epoch seconds when a Game Pass (`WinGDK`) client process started, if running.
    pub wingdk_started: Option<u64>,
}

impl RunningGameInfo {
    pub fn any_running(&self) -> bool {
        self.win64_started.is_some() || self.wingdk_started.is_some()
    }
    pub fn earliest_started(&self) -> Option<u64> {
        match (self.win64_started, self.wingdk_started) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        }
    }
}

pub fn running_game_info() -> RunningGameInfo {
    let mut sys = sysinfo::System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let mut info = RunningGameInfo::default();
    for p in sys.processes().values() {
        let name = p.name().to_string_lossy().to_lowercase();
        if !name.contains("rsdragonwilds") || name.contains("server") {
            continue;
        }
        let exe_path = p
            .exe()
            .map(|e| e.to_string_lossy().to_lowercase().replace('/', "\\"))
            .unwrap_or_default();
        let started = p.start_time();
        let is_wingdk = name.contains("wingdk")
            || exe_path.contains("\\wingdk\\")
            || exe_path.contains("\\windowsapps\\")
            || exe_path.contains("\\xboxgames\\")
            || exe_path.contains("jagexlimited.dominion");
        let is_win64 = !is_wingdk
            && (name.contains("win64")
                || exe_path.contains("\\win64\\")
                || exe_path.contains("\\steamapps\\")
                || exe_path.contains("\\epic"));
        if is_wingdk {
            info.wingdk_started = Some(
                info.wingdk_started
                    .map_or(started, |prev| prev.min(started)),
            );
        } else if is_win64 {
            info.win64_started = Some(
                info.win64_started
                    .map_or(started, |prev| prev.min(started)),
            );
        }
    }
    // If an unrecognized RSDragonwilds stub was found without a matching path, treat it conservatively
    // only when neither Win64 nor WinGDK was identified.
    if !info.any_running() {
        for p in sys.processes().values() {
            let name = p.name().to_string_lossy().to_lowercase();
            if name.contains("rsdragonwilds") && !name.contains("server") {
                info.win64_started = Some(p.start_time());
                break;
            }
        }
    }
    info
}

pub fn is_game_running() -> bool {
    running_game_info().any_running()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn parses_steam_vdf_and_manifest() {
        let vdf = r#"
        "libraryfolders" {
            "0" { "path" "C:\\Program Files (x86)\\Steam" }
            "1" { "path" "D:\\SteamLibrary" }
        }
        "#;
        let libs = parse_steam_library_folders(vdf);
        assert_eq!(libs, vec!["C:\\Program Files (x86)\\Steam", "D:\\SteamLibrary"]);

        let acf = r#"
        "AppState" {
            "appid" "1374490"
            "installdir" "RSDragonwilds"
            "buildid" "18123456"
        }
        "#;
        assert_eq!(parse_vdf_value(acf, "installdir").as_deref(), Some("RSDragonwilds"));
        assert_eq!(parse_vdf_value(acf, "buildid").as_deref(), Some("18123456"));
    }

    #[test]
    fn setup_prefers_xbox_library_over_package_paths() {
        let library = PathBuf::from("XboxGames/Dragonwilds");
        let package = PathBuf::from("Program Files/WINDOWSAPPS/Dominion");
        let mut roots = [package.clone(), library.clone()];
        roots.sort_by_key(|path| is_windows_package(path));
        assert_eq!(roots, [library, package]);
        assert!(!is_windows_package(Path::new("Program Files/ModifiableWindowsApps/Dragonwilds")));
    }

    #[test]
    fn setup_checks_client_binary_and_store_before_accepting_a_folder() {
        let tmp = tempdir().unwrap();
        for (store, name, sub) in [
            (GamePlatform::Steam, "steamapps/common/Test", "RSDragonwilds/Binaries/Win64"),
            (GamePlatform::Epic, "Epic Games/Test", "RSDragonwilds/Binaries/Win64"),
            (GamePlatform::GamePass, "XboxGames/Test", "Content/RSDragonwilds/Binaries/WinGDK"),
        ] {
            let root = tmp.path().join(name);
            let binaries = root.join(sub);
            std::fs::create_dir_all(&binaries).unwrap();
            assert!(check_game_folder(store, &root).is_err());
            let exe = format!("RSDragonwilds-{}-Shipping.exe", store.binary_subdir());
            std::fs::write(binaries.join(exe), "fixture").unwrap();
            assert_eq!(Path::new(&check_game_folder(store, &binaries).unwrap().root_path), root);
            for other in [GamePlatform::Steam, GamePlatform::Epic, GamePlatform::GamePass] {
                if other != store { assert!(check_game_folder(other, &root).is_err()); }
            }
        }
        assert!(check_game_folder(GamePlatform::Steam, Path::new(".")).is_err());
    }

    #[test]
    fn resolves_steam_epic_and_nested_gamepass_layouts() {
        let tmp = tempdir().unwrap();
        let steam_root = tmp.path().join("SteamGame");
        std::fs::create_dir_all(steam_root.join("RSDragonwilds/Binaries/Win64")).unwrap();
        let steam_inst = build_installation(GamePlatform::Steam, &steam_root);
        assert!(steam_inst.is_valid);
        assert!(steam_inst.binaries_dir.ends_with("Win64"));

        // Game Pass picked at root OR at Content/ OR at Content/RSDragonwilds must all resolve validly!
        let gp_root = tmp.path().join("XboxGames/RuneScape- Dragonwilds");
        let gp_content = gp_root.join("Content");
        std::fs::create_dir_all(gp_content.join("RSDragonwilds/Binaries/WinGDK")).unwrap();

        let gp_from_root = build_installation(GamePlatform::GamePass, &gp_root);
        let gp_from_content = build_installation(GamePlatform::GamePass, &gp_content);
        let gp_from_nested =
            build_installation(GamePlatform::GamePass, &gp_content.join("RSDragonwilds"));
        assert!(gp_from_root.is_valid);
        assert!(gp_from_content.is_valid);
        assert!(gp_from_nested.is_valid);
        assert!(gp_from_content.binaries_dir.ends_with("WinGDK"));
        assert!(gp_from_root.saves_dir.contains(XBOX_PACKAGE_FAMILY));

        // Picking deeply nested mod folders (ue4ss/Mods, ~mods) resolves all the way back to root
        let deep_mods = gp_content.join("RSDragonwilds/Binaries/WinGDK/ue4ss/Mods");
        std::fs::create_dir_all(&deep_mods).unwrap();
        let gp_from_deep = build_installation(GamePlatform::GamePass, &deep_mods);
        assert!(gp_from_deep.is_valid);
        assert_eq!(gp_from_deep.root_path, gp_from_root.root_path);
        assert_eq!(
            infer_platform_from_path(&deep_mods, GamePlatform::Steam),
            GamePlatform::GamePass
        );
    }

    #[test]
    fn parses_xbox_gaming_root_file() {
        let mut bytes = b"RGBX\x01\x00\x00\x00".to_vec();
        for ch in "CustomXbox\\Games\0".encode_utf16() {
            bytes.extend_from_slice(&ch.to_le_bytes());
        }
        assert_eq!(
            parse_gaming_root_bytes(&bytes).as_deref(),
            Some("CustomXbox\\Games")
        );
    }
}
