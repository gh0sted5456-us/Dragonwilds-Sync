//! Install a selected client or registered dedicated server loader. Remote
//! downloads are resolved here, never from a URL supplied by the webview.
#[path = "server_loaders.rs"]
pub mod dedicated;
use crate::{
    db::Database,
    deployer, game_detect,
    models::{GameInstallation, GamePlatform},
    nexus,
    server_install::{guard, hash},
    AppError, AppResult, AppState,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
};
use tauri::State;
use tokio::io::AsyncWriteExt;

#[cfg(test)]
#[path = "loader_setup_tests.rs"]
mod tests;
use walkdir::WalkDir;

fn bad(msg: impl Into<String>) -> AppError {
    AppError::Config(msg.into())
}
fn key(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/").to_lowercase()
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Loader {
    Ue4ss,
    RuneSchema,
    SettingsMenu,
    ModMenu,
}

impl Loader {
    fn dll(self, game: &GameInstallation) -> PathBuf {
        match self {
            Self::Ue4ss => Path::new(&game.ue4ss_dir).join("UE4SS.dll"),
            Self::RuneSchema => Path::new(&game.runeschema_dir).join("dlls/main.dll"),
            Self::SettingsMenu => Path::new(&game.ue4ss_mods_dir).join("SettingsMenu/dlls/main.dll"),
            Self::ModMenu => {
                let base = Path::new(&game.ue4ss_mods_dir).join("ModMenu");
                let lua = base.join("Scripts/main.lua");
                if lua.is_file() {
                    lua
                } else {
                    let native = base.join("dlls/main.dll");
                    if native.is_file() {
                        native
                    } else {
                        lua
                    }
                }
            }
        }
    }
    fn project(self, store: GamePlatform) -> i64 {
        match self {
            Self::Ue4ss if store == GamePlatform::GamePass => UE4SS_NEXUS_GAMEPASS_MOD_ID,
            Self::Ue4ss => UE4SS_NEXUS_STEAM_MOD_ID,
            Self::RuneSchema => 570,
            Self::SettingsMenu => 939,
            Self::ModMenu => 548,
        }
    }
    fn record(self, g: &GameInstallation, server: bool) -> String {
        if server {
            return format!("server_loader_{}_{self:?}", key(Path::new(&g.binaries_dir)));
        }
        format!("setup_loader_{}_{self:?}", g.platform.as_str())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    loader: Loader,
    installed: bool,
    version: Option<String>,
    issue: Option<String>,
    managed: bool,
    project: i64,
    #[serde(default)]
    rssaves_installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    rssaves_version: Option<String>,
}
impl Status {
    fn ready(&self) -> bool {
        self.installed && self.issue.is_none()
    }
}

pub(crate) fn bundled_mod(folder: &str) -> bool {
    static FOLDERS: std::sync::OnceLock<Vec<&'static str>> = std::sync::OnceLock::new();
    FOLDERS
        .get_or_init(|| {
            serde_json::from_str(include_str!("../../loaders/ue4ss-mods.json"))
                .expect("UE4SS folder list")
        })
        .iter()
        .any(|name| folder.eq_ignore_ascii_case(name))
}

fn signature(dir: &Path) -> bool {
    fs::read_dir(dir.join("UE4SS_Signatures"))
        .into_iter()
        .flatten()
        .flatten()
        .any(|f| {
            f.path()
                .extension()
                .is_some_and(|v| v.eq_ignore_ascii_case("lua"))
                && f.metadata().is_ok_and(|m| m.is_file() && m.len() > 0)
        })
}
// Read the fixed file version from the PE version resource as bytes. No DLL
// loading. Both loaders place the resource near the end of the binary.
pub(crate) fn file_version(dll: &Path) -> Option<String> {
    use std::io::{Seek, SeekFrom};
    let mut file = fs::File::open(dll).ok()?;
    let mut magic = [0; 2];
    file.read_exact(&mut magic).ok()?;
    if magic != *b"MZ" {
        return None;
    }
    let n = file.metadata().ok()?.len().min(2 * 1024 * 1024);
    file.seek(SeekFrom::End(-(n as i64))).ok()?;
    let mut bytes = Vec::new();
    file.take(n).read_to_end(&mut bytes).ok()?;
    let tag = b"V\0S\0_\0V\0E\0R\0S\0I\0O\0N\0_\0I\0N\0F\0O\0\0\0\0\0\xbd\x04\xef\xfe";
    let pos = bytes.windows(tag.len()).rposition(|s| s == tag)? + tag.len() + 4;
    let v = bytes.get(pos..pos + 8)?;
    let word = |i: usize| u16::from_le_bytes([v[i], v[i + 1]]);
    let mut version = format!("{}.{}.{}", word(2), word(0), word(6));
    if word(4) != 0 {
        version.push_str(&format!(".{}", word(4)))
    }
    (version != "0.0.0").then_some(version)
}

pub(crate) fn settings_menu_log_version(dir: &Path, dll: &Path) -> Option<String> {
    let f = fs::File::open(dir.join("SettingsMenu.log")).ok()?;
    if f.metadata().ok()?.modified().ok()? < fs::metadata(dll).ok()?.modified().ok()? {
        return None;
    }
    let mut b = Vec::new();
    f.take(128 * 1024).read_to_end(&mut b).ok()?;
    let text = String::from_utf8_lossy(&b);
    regex::Regex::new(r"(?im)\bv(\d+\.\d+\.\d+(?:\.\d+)?)\s+started\b")
        .ok()?
        .captures_iter(&text)
        .last()
        .map(|m| m[1].to_owned())
}

fn mod_menu_version(dir: &Path) -> Option<String> {
    if let Some(v) = crate::mod_identity::read(dir).and_then(|id| id.version) {
        let trimmed = v.trim().trim_start_matches(['v', 'V']);
        if !trimmed.is_empty() {
            return Some(trimmed.to_owned());
        }
    }
    for rel in ["modmenu.json", "Scripts/main.lua"] {
        let Ok(raw) = fs::read_to_string(dir.join(rel)) else {
            continue;
        };
        if let Some(m) = regex::Regex::new(r#"(?im)(?:"version"|VERSION)\s*[:=]\s*["']v?(\d+\.\d+(?:\.\d+){0,2})["']"#)
            .ok()
            .and_then(|re| re.captures(&raw))
            .and_then(|c| c.get(1))
        {
            return Some(m.as_str().to_owned());
        }
    }
    None
}

fn log_version(loader: Loader, dll: &Path, g: &GameInstallation) -> Option<String> {
    if loader == Loader::SettingsMenu {
        let dir = Path::new(&g.ue4ss_mods_dir).join("SettingsMenu");
        if let Some(v) = crate::mod_identity::read(&dir).and_then(|id| id.version) {
            let trimmed = v.trim().trim_start_matches(['v', 'V']);
            if !trimmed.is_empty() {
                return Some(trimmed.to_owned());
            }
        }
        return settings_menu_log_version(&dir, dll);
    }
    if loader == Loader::ModMenu {
        let dir = Path::new(&g.ue4ss_mods_dir).join("ModMenu");
        return mod_menu_version(&dir);
    }
    let (path, pattern) = match loader {
        Loader::Ue4ss => (
            Path::new(&g.ue4ss_dir).join("UE4SS.log"),
            r"(?im)\bUE4SS\s*(?:-|version:?)?\s*v?(\d+\.\d+\.\d+(?:[.-]\d+)?)",
        ),
        Loader::RuneSchema => (
            Path::new(&g.runeschema_dir).join("RuneSchema.log"),
            r"(?im)\[RuneSchema\]\s+v(\d+\.\d+\.\d+(?:\.\d+)?)\s+loaded",
        ),
        Loader::SettingsMenu | Loader::ModMenu => unreachable!(),
    };
    let f = fs::File::open(path).ok()?;
    if f.metadata().ok()?.modified().ok()? < fs::metadata(dll).ok()?.modified().ok()? {
        return None;
    }
    let mut b = Vec::new();
    f.take(128 * 1024).read_to_end(&mut b).ok()?;
    let text = String::from_utf8_lossy(&b);
    regex::Regex::new(pattern)
        .ok()?
        .captures_iter(&text)
        .last()
        .map(|m| m[1].to_owned())
}

fn inspect(g: &GameInstallation, loader: Loader, db: &Database, data: &Path) -> AppResult<Status> {
    inspect_target(g, loader, db, data, false)
}

fn inspect_target(
    g: &GameInstallation,
    loader: Loader,
    db: &Database,
    data: &Path,
    server: bool,
) -> AppResult<Status> {
    let bin = Path::new(&g.binaries_dir);
    let dll = loader.dll(g);
    let installed = dll.metadata().is_ok_and(|m| m.is_file() && m.len() > 0);
    let mut issue = None;
    if loader == Loader::Ue4ss && server {
        let proxy = bin
            .join("version.dll")
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0);
        if bin.join("dwmapi.dll").exists() || bin.join("xinput1_3.dll").exists() {
            issue = Some(
                "Client proxy detected. Only the bundled dwmapi.dll can be swapped automatically."
                    .into(),
            );
        } else if installed && !proxy {
            issue = Some("Missing server version.dll.".into());
        } else if !installed && proxy {
            issue = Some("Server proxy found without UE4SS.dll.".into());
        }
    } else if loader == Loader::Ue4ss {
        let proxy = ["dwmapi.dll", "xinput1_3.dll"].iter().any(|n| {
            bin.join(n)
                .metadata()
                .is_ok_and(|m| m.is_file() && m.len() > 0)
        });
        if installed && !proxy {
            issue = Some("Missing the client proxy DLL.".into())
        } else if installed
            && g.platform == GamePlatform::GamePass
            && !signature(Path::new(&g.ue4ss_dir))
        {
            issue = Some("Missing Game Pass signatures.".into())
        } else if !installed && proxy {
            issue = Some("Client proxy found without UE4SS.dll.".into())
        }
    }
    let managed = guard(Path::new(&g.root_path), &dll).is_err()
        || deployer::read_manifest_for_platform(data, g.platform)?.is_some_and(|m| {
            m.entries.iter().any(|e| {
                let target = Path::new(&e.target_path);
                key(&dll) == key(target) || (e.link_type == "junction" && dll.starts_with(target))
            })
        });
    let mut version = None;
    if installed {
        if let Some(record) = db.get_setting(&loader.record(g, server))? {
            if let Some((digest, v)) = record.split_once('|') {
                if !v.is_empty() && hash(&dll).is_ok_and(|b| hex::encode(b) == digest) {
                    version = Some(v.to_owned())
                }
            }
        }
        version = version
            .or_else(|| file_version(&dll))
            .or_else(|| log_version(loader, &dll, g));
    }
    let (rssaves_installed, rssaves_version) = if loader == Loader::RuneSchema && installed {
        crate::rssaves::detect_rssaves_plugin(g)
    } else {
        (false, None)
    };
    Ok(Status {
        loader,
        installed,
        issue,
        version,
        managed,
        project: loader.project(g.platform),
        rssaves_installed,
        rssaves_version,
    })
}

#[tauri::command]
pub async fn setup_loaders(
    state: State<'_, AppState>,
    platform: GamePlatform,
    folder: String,
) -> AppResult<Vec<Status>> {
    let (db, data) = (state.db.clone(), state.data_dir.clone());
    tokio::task::spawn_blocking(move || {
        let g = game_detect::check_game_folder(platform, Path::new(&folder))?;
        [
            Loader::Ue4ss,
            Loader::RuneSchema,
            Loader::SettingsMenu,
            Loader::ModMenu,
        ]
            .into_iter()
            .map(|l| inspect(&g, l, &db, &data))
            .collect()
    })
    .await
    .map_err(|e| bad(e.to_string()))?
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    id: String,
    version: String,
    file_id: Option<i64>,
    #[serde(skip)]
    url: String,
    #[serde(skip)]
    digest: String,
    #[serde(skip)]
    proxy_url: String,
    #[serde(skip)]
    proxy_digest: String,
}

fn numbers(s: &str) -> Vec<u32> {
    s.trim_start_matches(['v', 'V'])
        .split('.')
        .map_while(|p| p.parse().ok())
        .collect()
}
fn older(loader: Loader, version: &str, local: &str) -> bool {
    // UE4SS sometimes logs only the semantic version, not its build number.
    let mut v = numbers(version.split('-').next().unwrap_or_default());
    let mut l = numbers(local.split('-').next().unwrap_or_default());
    if v.len() < 3 || l.len() < 3 {
        return false;
    }
    let n = if loader == Loader::Ue4ss { 3 } else { 4 };
    v.resize(n, 0);
    l.resize(n, 0);
    v < l
}

fn labels(name: &str) -> (bool, bool) {
    let s = name.to_ascii_lowercase().replace([' ', '-', '_'], "");
    (
        ["wingdk", "gamepass", "xbox"].iter().any(|v| s.contains(v)),
        ["win64", "steam", "epic", "gog"]
            .iter()
            .any(|v| s.contains(v)),
    )
}

async fn nexus_release(loader: Loader, store: GamePlatform) -> AppResult<Release> {
    let project = loader.project(store);
    let files = nexus::get_nexus_mod_files(project).await?;
    let f = files
        .into_iter()
        .find(|f| {
            if !f.category_name.eq_ignore_ascii_case("main")
                || f.name.to_lowercase().contains("server")
            {
                return false;
            }
            let (gp, pc) = labels(&f.name);
            let gamepass = store == GamePlatform::GamePass;
            if gp && !gamepass || pc && gamepass {
                return false;
            }
            loader != Loader::Ue4ss
                || if gamepass {
                    gp
                } else {
                    pc || (project == 4 && labels(&f.description).1)
                }
        })
        .ok_or_else(|| {
            bad("No matching Nexus client release. Choose a storefront-specific archive.")
        })?;
    let version = if project == 935 {
        regex::Regex::new(r"\d+\.\d+\.\d+(?:-\d+)?")
            .unwrap()
            .find(&f.name)
            .map(|m| m.as_str().to_owned())
            .unwrap_or(f.version)
    } else {
        f.version
    };
    Ok(Release {
        id: format!("nexus-{project}-{}-{version}", f.file_id),
        version,
        file_id: Some(f.file_id),
        url: String::new(),
        digest: String::new(),
        proxy_url: String::new(),
        proxy_digest: String::new(),
    })
}
pub(crate) const SYNC_REPO: &str = "gh0sted5456-us/Dragonwilds-Sync";
pub(crate) const UE4SS_NEXUS_GAMEPASS_MOD_ID: i64 = 935;
pub(crate) const UE4SS_NEXUS_STEAM_MOD_ID: i64 = 4;
const RS_REPO: &str = "gh0sted5456-us/RuneSchema";
pub(crate) const SETTINGS_MENU_REPO: &str = "gh0sted5456-us/RSDW-SettingsMenu";

fn is_allowed_sync_github_url(url: &str) -> bool {
    url.starts_with("https://raw.githubusercontent.com/gh0sted5456-us/Dragonwilds-Sync/")
        || url.starts_with("https://github.com/gh0sted5456-us/Dragonwilds-Sync/")
}

fn is_valid_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub(crate) fn parse_sync_ue4ss_manifest(
    doc: &serde_json::Value,
    store: GamePlatform,
    server: bool,
) -> AppResult<Release> {
    let err = || bad("Sync GitHub UE4SS manifest is unavailable or invalid.");
    let version = doc["version"]
        .as_str()
        .map(|s| s.trim().trim_start_matches(['v', 'V']))
        .filter(|v| {
            !v.is_empty()
                && v.chars()
                    .all(|c| c.is_ascii_digit() || c == '.' || c == '-')
                && numbers(v.split('-').next().unwrap_or("")).len() >= 3
        })
        .ok_or_else(err)?;
    let target_key = if server {
        "server"
    } else if store == GamePlatform::GamePass {
        "gamepass"
    } else {
        "steam"
    };
    let pkg = doc["packages"].get(target_key).ok_or_else(err)?;
    let url = pkg["url"]
        .as_str()
        .filter(|u| is_allowed_sync_github_url(u))
        .ok_or_else(err)?;
    let digest = pkg["sha256"]
        .as_str()
        .filter(|d| is_valid_sha256(d))
        .ok_or_else(err)?
        .to_ascii_lowercase();
    let proxy_url = pkg["proxyUrl"]
        .as_str()
        .filter(|u| is_allowed_sync_github_url(u))
        .unwrap_or("")
        .to_string();
    let proxy_digest = pkg["proxySha256"]
        .as_str()
        .filter(|d| is_valid_sha256(d))
        .unwrap_or("")
        .to_ascii_lowercase();
    if !proxy_url.is_empty() && proxy_digest.is_empty() {
        return Err(err());
    }
    Ok(Release {
        id: format!("github-ue4ss-{target_key}-{version}-{digest}"),
        version: version.to_string(),
        file_id: None,
        url: url.to_string(),
        digest,
        proxy_url,
        proxy_digest,
    })
}

pub(super) async fn sync_github_ue4ss_release(
    store: GamePlatform,
    server: bool,
) -> AppResult<Release> {
    let err = || bad("Could not reach Sync GitHub for UE4SS manifest.");
    let manifest_url = format!(
        "https://raw.githubusercontent.com/{SYNC_REPO}/main/app-tauri/loaders/ue4ss-manifest.json"
    );
    let doc = github_client()?
        .get(&manifest_url)
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| err())?
        .json::<serde_json::Value>()
        .await
        .map_err(|_| err())?;
    parse_sync_ue4ss_manifest(&doc, store, server)
}
fn github_client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent("Dragonwilds-Sync")
        .https_only(true)
        .timeout(std::time::Duration::from_secs(100))
        .build()
        .map_err(|_| bad("Could not open GitHub."))
}
pub(crate) fn parse_runeschema_release(
    doc: &serde_json::Value,
    store: GamePlatform,
) -> AppResult<Release> {
    let err = || bad("RuneSchema release information unavailable.");
    if doc["draft"].as_bool().unwrap_or(false) || doc["prerelease"].as_bool().unwrap_or(false) {
        return Err(err());
    }
    let tag = doc["tag_name"].as_str().ok_or_else(err)?;
    let v = tag.trim_start_matches(['v', 'V']);
    if v.is_empty()
        || !v.chars().all(|c| c.is_ascii_digit() || c == '.')
        || numbers(v).len() < 3
    {
        return Err(err());
    }
    let assets = doc["assets"].as_array().ok_or_else(err)?;
    let suffix = if store == GamePlatform::GamePass {
        "GamePass"
    } else {
        "Steam"
    };
    let other_suffix = if store == GamePlatform::GamePass {
        "steam"
    } else {
        "gamepass"
    };

    // Priority order matching both current universal RuneSchema releases (v1.0.7.4+)
    // and legacy storefront-specific Manual releases:
    //   1. Legacy storefront manual zip: RuneSchema-{v}-Manual-{GamePass|Steam}.zip
    //   2. Universal full zip:           RuneSchema-{v}.zip
    //   3. Universal Vortex zip:         RuneSchema-{v}-Vortex.zip
    //   4. Core Vortex / Core zip:       RuneSchema-Core-{v}-Vortex.zip / RuneSchema-Core-{v}.zip
    //   5. Any clean RuneSchema archive (skipping Helpy-only, server, debug, source, other storefront)
    let preferred_names = [
        format!("RuneSchema-{v}-Manual-{suffix}.zip"),
        format!("RuneSchema-{v}.zip"),
        format!("RuneSchema-{v}-Vortex.zip"),
        format!("RuneSchema-Core-{v}-Vortex.zip"),
        format!("RuneSchema-Core-{v}.zip"),
    ];
    let asset = preferred_names
        .iter()
        .find_map(|wanted| {
            assets.iter().find(|a| {
                a["state"].as_str().is_none_or(|s| s == "uploaded")
                    && a["name"]
                        .as_str()
                        .is_some_and(|n| n.eq_ignore_ascii_case(wanted))
            })
        })
        .or_else(|| {
            assets.iter().find(|a| {
                let state_ok = a["state"].as_str().is_none_or(|s| s == "uploaded");
                let name = a["name"].as_str().unwrap_or("");
                let lower = name.to_ascii_lowercase();
                state_ok
                    && lower.starts_with("runeschema")
                    && (lower.ends_with(".zip") || lower.ends_with(".7z"))
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-+() ".contains(&b))
                    && !["helpy", "standalone", "server", "pdb", "debug", "source", "src", other_suffix]
                        .iter()
                        .any(|skip| lower.contains(skip))
            })
        })
        .ok_or_else(err)?;

    let filename = asset["name"].as_str().ok_or_else(err)?;
    let digest = asset["digest"]
        .as_str()
        .and_then(|s| s.strip_prefix("sha256:"))
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .unwrap_or("");
    let id = if digest.is_empty() {
        format!("github-{v}-{}", asset["id"].as_u64().unwrap_or(0))
    } else {
        format!("github-{v}-{digest}")
    };
    Ok(Release {
        id,
        version: v.into(),
        file_id: None,
        url: format!("https://github.com/{RS_REPO}/releases/download/{tag}/{filename}"),
        digest: digest.to_ascii_lowercase(),
        proxy_url: String::new(),
        proxy_digest: String::new(),
    })
}

async fn github_release(store: GamePlatform) -> AppResult<Release> {
    let err = || bad("RuneSchema release information unavailable.");
    let doc = github_client()?
        .get(format!(
            "https://api.github.com/repos/{RS_REPO}/releases/latest"
        ))
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| err())?
        .json::<serde_json::Value>()
        .await
        .map_err(|_| err())?;
    parse_runeschema_release(&doc, store)
}

pub(crate) fn parse_settings_menu_release(doc: &serde_json::Value) -> AppResult<Release> {
    let err = || bad("No stable Settings Menu release published on GitHub yet.");
    if doc["draft"].as_bool().unwrap_or(false) || doc["prerelease"].as_bool().unwrap_or(false) {
        return Err(err());
    }
    let tag = doc["tag_name"].as_str().ok_or_else(err)?;
    let v = tag.trim_start_matches(['v', 'V']);
    if v.is_empty()
        || !v.chars().all(|c| c.is_ascii_digit() || c == '.')
        || numbers(v).len() < 2
    {
        return Err(err());
    }
    let assets = doc["assets"].as_array().ok_or_else(err)?;
    let archives: Vec<&serde_json::Value> = assets
        .iter()
        .filter(|a| {
            let state_ok = a["state"].as_str().is_none_or(|s| s == "uploaded");
            let name = a["name"].as_str().unwrap_or("");
            let lower = name.to_ascii_lowercase();
            state_ok
                && (lower.ends_with(".zip") || lower.ends_with(".7z"))
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-+() ".contains(&b))
                && !["pdb", "debug", "source", "src"]
                    .iter()
                    .any(|skip| lower.contains(skip))
        })
        .collect();
    let asset = archives
        .iter()
        .copied()
        .find(|a| {
            let lower = a["name"]
                .as_str()
                .unwrap_or("")
                .to_ascii_lowercase()
                .replace([' ', '-', '_'], "");
            lower.contains("settingsmenu")
                && !["stacksweights", "farmersqol", "proximityloot"]
                    .iter()
                    .any(|addon| lower.contains(addon))
        })
        .or_else(|| (archives.len() == 1).then_some(archives[0]))
        .ok_or_else(err)?;
    let filename = asset["name"].as_str().ok_or_else(err)?;
    let digest = asset["digest"]
        .as_str()
        .and_then(|s| s.strip_prefix("sha256:"))
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .unwrap_or("");
    let id = if digest.is_empty() {
        format!("github-sm-{v}-{}", asset["id"].as_u64().unwrap_or(0))
    } else {
        format!("github-sm-{v}-{digest}")
    };
    Ok(Release {
        id,
        version: v.into(),
        file_id: None,
        url: format!("https://github.com/{SETTINGS_MENU_REPO}/releases/download/{tag}/{filename}"),
        digest: digest.to_ascii_lowercase(),
        proxy_url: String::new(),
        proxy_digest: String::new(),
    })
}

pub(super) async fn github_release_settings_menu() -> AppResult<Release> {
    let err = || bad("No stable Settings Menu release published on GitHub yet.");
    let resp = github_client()?
        .get(format!(
            "https://api.github.com/repos/{SETTINGS_MENU_REPO}/releases/latest"
        ))
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| bad("Could not reach GitHub for Settings Menu."))?;
    if resp.status() == 404 {
        return Err(err());
    }
    let doc = resp
        .error_for_status()
        .map_err(|_| bad("Settings Menu release information unavailable."))?
        .json::<serde_json::Value>()
        .await
        .map_err(|_| err())?;
    parse_settings_menu_release(&doc)
}

#[tauri::command]
pub async fn setup_loader_release(
    loader: Loader,
    platform: GamePlatform,
    github: bool,
    server: Option<bool>,
) -> AppResult<Release> {
    if github && loader == Loader::Ue4ss {
        sync_github_ue4ss_release(platform, server.unwrap_or(false)).await
    } else if github && loader == Loader::RuneSchema {
        github_release(platform).await
    } else if github && loader == Loader::SettingsMenu {
        github_release_settings_menu().await
    } else if !github {
        nexus_release(loader, platform).await
    } else {
        Err(bad("Choose a supported source for this loader."))
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CoreFrameworkUpdateSummary {
    pub loader: Loader,
    pub installed: bool,
    pub installed_version: Option<String>,
    pub latest_version: Option<String>,
    pub release_id: Option<String>,
    pub source: String,
    pub update_available: bool,
    pub issue: Option<String>,
    pub managed: bool,
    pub rssaves_installed: bool,
    pub rssaves_version: Option<String>,
}

static FRAMEWORK_RELEASE_CACHE: std::sync::OnceLock<
    tokio::sync::Mutex<std::collections::HashMap<String, (std::time::Instant, Release)>>,
> = std::sync::OnceLock::new();

async fn cached_loader_release(
    loader: Loader,
    platform: GamePlatform,
    github: bool,
    force: bool,
) -> AppResult<Release> {
    let cache_key = format!("{loader:?}:{}:{github}", platform.as_str());
    let cache = FRAMEWORK_RELEASE_CACHE
        .get_or_init(|| tokio::sync::Mutex::new(std::collections::HashMap::new()));
    if !force {
        let guard = cache.lock().await;
        if let Some((at, rel)) = guard.get(&cache_key) {
            if at.elapsed() < std::time::Duration::from_secs(900) {
                return Ok(rel.clone());
            }
        }
    }
    let rel = setup_loader_release(loader, platform, github, Some(false)).await?;
    cache
        .lock()
        .await
        .insert(cache_key, (std::time::Instant::now(), rel.clone()));
    Ok(rel)
}

/// Checks status and latest upstream versions for optional Core Frameworks
/// (UE4SS, RuneSchema, and Settings Menu) with a 15-minute TTL cache so
/// background polling never triggers rate-limit bursts.
#[tauri::command]
pub async fn check_core_framework_updates(
    state: State<'_, AppState>,
    platform: GamePlatform,
    folder: String,
    force: Option<bool>,
) -> AppResult<Vec<CoreFrameworkUpdateSummary>> {
    let force = force.unwrap_or(false);
    let statuses = setup_loaders(state, platform, folder).await?;

    // Check GitHub releases for UE4SS (Sync's clean curated GitHub builds for Steam, Game Pass & Server),
    // RuneSchema, and Settings Menu (all free public GitHub endpoints, cached 15m).
    // When a Nexus API key is connected, also check Mod Menu (#548) and seamlessly fall back to
    // Nexus Mods for Settings Menu (#939) or RuneSchema (#570) if GitHub has no release yet.
    let has_nexus_key = nexus::get_api_key().is_some();
    let (rs_res, sm_res, ue_res, mm_res) = tokio::join!(
        async {
            match cached_loader_release(Loader::RuneSchema, platform, true, force).await {
                Ok(r) => Ok((r, "GitHub".to_string())),
                Err(gh_err) => {
                    if has_nexus_key {
                        cached_loader_release(Loader::RuneSchema, platform, false, force)
                            .await
                            .map(|r| (r, "Nexus Mods".to_string()))
                    } else {
                        Err(gh_err)
                    }
                }
            }
        },
        async {
            match cached_loader_release(Loader::SettingsMenu, platform, true, force).await {
                Ok(r) => Ok((r, "GitHub".to_string())),
                Err(gh_err) => {
                    if has_nexus_key {
                        cached_loader_release(Loader::SettingsMenu, platform, false, force)
                            .await
                            .map(|r| (r, "Nexus Mods".to_string()))
                    } else {
                        Err(gh_err)
                    }
                }
            }
        },
        cached_loader_release(Loader::Ue4ss, platform, true, force),
        async {
            if has_nexus_key {
                cached_loader_release(Loader::ModMenu, platform, false, force).await
            } else {
                Err(bad("Connect Nexus API key or choose local archive"))
            }
        }
    );

    let mut out = Vec::with_capacity(statuses.len());
    for st in statuses {
        let (rel, source) = match st.loader {
            Loader::Ue4ss => match &ue_res {
                Ok(r) => (Some(r.clone()), "Sync GitHub".to_string()),
                Err(_) => (
                    Some(Release {
                        id: "bundled-4.0.0".into(),
                        version: "4.0.0".into(),
                        file_id: None,
                        url: String::new(),
                        digest: String::new(),
                        proxy_url: String::new(),
                        proxy_digest: String::new(),
                    }),
                    "Bundled".to_string(),
                ),
            },
            Loader::RuneSchema => match &rs_res {
                Ok((r, src)) => (Some(r.clone()), src.clone()),
                Err(_) => (None, "GitHub".to_string()),
            },
            Loader::SettingsMenu => match &sm_res {
                Ok((r, src)) => (Some(r.clone()), src.clone()),
                Err(_) => (None, "GitHub".to_string()),
            },
            Loader::ModMenu => (mm_res.as_ref().ok().cloned(), "Nexus Mods".to_string()),
        };

        let latest_version = rel.as_ref().map(|r| r.version.clone());
        let release_id = rel.as_ref().map(|r| r.id.clone());
        let update_available = match (&st.version, &latest_version) {
            (Some(local), Some(latest)) if st.installed => {
                local.trim().trim_start_matches(['v', 'V'])
                    != latest.trim().trim_start_matches(['v', 'V'])
                    && !older(st.loader, latest, local)
            }
            _ => false,
        };

        out.push(CoreFrameworkUpdateSummary {
            loader: st.loader,
            installed: st.installed,
            installed_version: st.version,
            latest_version,
            release_id,
            source,
            update_available,
            issue: st.issue,
            managed: st.managed,
            rssaves_installed: st.rssaves_installed,
            rssaves_version: st.rssaves_version,
        });
    }
    Ok(out)
}

async fn download_verified_github_file(
    url: &str,
    expected_digest: &str,
    dest_path: &Path,
    label: &str,
) -> AppResult<PathBuf> {
    let err = || {
        bad(format!(
            "Could not download {label} from GitHub. Choose a local archive or retry."
        ))
    };
    let mut res = github_client()?
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| err())?;
    let mut file = tokio::fs::File::create(dest_path).await?;
    let mut size = 0;
    while let Some(chunk) = res.chunk().await.map_err(|_| err())? {
        size += chunk.len();
        if size > 256 * 1024 * 1024 {
            return Err(err());
        }
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    drop(file);
    if !expected_digest.is_empty() && hex::encode(hash(dest_path)?) != expected_digest {
        return Err(bad("GitHub’s SHA-256 did not match the downloaded file."));
    }
    Ok(dest_path.to_path_buf())
}

async fn download(
    r: &Release,
    loader: Loader,
    store: GamePlatform,
    dir: &Path,
) -> AppResult<PathBuf> {
    if let Some(file_id) = r.file_id {
        let link = nexus::NxmLink {
            game_domain: nexus::NEXUS_GAME_DOMAIN.into(),
            mod_id: loader.project(store),
            file_id,
            key: None,
            expires: None,
            user_id: None,
        };
        return Ok(nexus::download_nxm_file(&link, dir, |_| {}).await?.0);
    }
    // Fast offline-safe short-circuit: if Sync GitHub's UE4SS manifest points to the exact same
    // SHA-256 already bundled into Sync, stage the verified built-in copy directly.
    if loader == Loader::Ue4ss && !r.digest.is_empty() {
        if let Ok(local) = dedicated::bundled_if_matching_sha(store, &r.digest, dir) {
            return Ok(local);
        }
    }
    let label = match loader {
        Loader::Ue4ss => "UE4SS",
        Loader::SettingsMenu => "Settings Menu",
        _ => "RuneSchema",
    };
    let ext = if r.url.to_ascii_lowercase().ends_with(".7z") {
        "7z"
    } else {
        "zip"
    };
    let stem = match loader {
        Loader::Ue4ss => {
            if store == GamePlatform::GamePass {
                "UE4SS-GamePass"
            } else {
                "UE4SS-Steam"
            }
        }
        Loader::SettingsMenu => "SettingsMenu",
        _ => "RuneSchema",
    };
    let path = dir.join(format!("{stem}.{ext}"));
    download_verified_github_file(&r.url, &r.digest, &path, label).await
}

fn extract(archive: &Path, dest: &Path) -> AppResult<()> {
    let ext = archive
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    if fs::metadata(archive)?.len() > 256 * 1024 * 1024 {
        return Err(bad("Choose a standalone loader package under 256 MiB."));
    }
    fs::create_dir_all(dest)?;
    let mut budget = 512 * 1024 * 1024u64;
    let mut count = 0;
    let mut entry = |name: &str, reader: &mut dyn Read| -> AppResult<()> {
        count += 1;
        if count > 8192 {
            return Err(bad("Too many files for a loader package."));
        }
        let out = dest.join(crate::fomod::sanitize_relative_path(name)?);
        guard(dest, &out)?;
        fs::create_dir_all(out.parent().ok_or_else(|| bad("Missing archive folder."))?)?;
        let mut to = fs::File::create_new(out)?;
        let n = std::io::copy(&mut reader.take(budget + 1), &mut to)?;
        budget = budget
            .checked_sub(n)
            .ok_or_else(|| bad("The extracted loader exceeds 512 MiB."))?;
        Ok(())
    };
    match ext.as_str() {
        "zip" => {
            let mut zip =
                zip::ZipArchive::new(fs::File::open(archive)?).map_err(|e| bad(e.to_string()))?;
            for i in 0..zip.len() {
                let mut file = zip.by_index(i).map_err(|e| bad(e.to_string()))?;
                if !file.is_dir() {
                    entry(&file.name().to_owned(), &mut file)?;
                }
            }
        }
        "7z" => sevenz_rust::decompress_file_with_extract_fn(archive, dest, |item, reader, _| {
            if !item.is_directory {
                entry(&item.name, reader).map_err(|e| sevenz_rust::Error::other(e.to_string()))?
            }
            Ok(true)
        })
        .map_err(|e| bad(e.to_string()))?,
        _ => return Err(bad("Use a ZIP or 7z client package.")),
    }
    Ok(())
}

// Find the actual driver in a client package, never a server or another store's subtree.
fn package(
    dir: &Path,
    name: &str,
    loader: Loader,
    store: GamePlatform,
    trusted: bool,
) -> AppResult<PathBuf> {
    let mut candidates = Vec::new();
    for item in WalkDir::new(dir).max_depth(15) {
        let item = item.map_err(|e| bad(e.to_string()))?;
        if !item.file_type().is_file() {
            continue;
        }
        let p = item.path();
        let path = key(p.strip_prefix(dir).unwrap());
        let matches_marker = match loader {
            Loader::Ue4ss => path == "ue4ss/ue4ss.dll" || path.ends_with("/ue4ss/ue4ss.dll"),
            Loader::RuneSchema | Loader::SettingsMenu => {
                path == "dlls/main.dll" || path.ends_with("/dlls/main.dll")
            }
            Loader::ModMenu => {
                !path.contains("/example/")
                    && !path.starts_with("example/")
                    && (path == "scripts/main.lua"
                        || path.ends_with("/scripts/main.lua")
                        || path == "dlls/main.dll"
                        || path.ends_with("/dlls/main.dll"))
            }
        };
        if !matches_marker {
            continue;
        }
        let root = p.parent().unwrap().parent().unwrap();
        let hint = format!("{} /{}", name, key(root.strip_prefix(dir).unwrap())).to_lowercase();
        let (gp, pc) = labels(&hint);
        if !matches!(loader, Loader::SettingsMenu | Loader::ModMenu)
            && (hint.contains("server")
                || (if store == GamePlatform::GamePass {
                    pc
                } else {
                    gp
                })
                || crate::mod_identity::read(root)
                    .is_some_and(|id| id.runtime_role.as_deref() == Some("server")))
        {
            continue;
        }
        if loader == Loader::Ue4ss {
            if root.join("version.dll").exists() || !trusted && !pc && !gp {
                continue;
            }
            let proxy = ["dwmapi.dll", "xinput1_3.dll"]
                .into_iter()
                .filter(|s| root.join(s).is_file())
                .count();
            if proxy != 1 || store == GamePlatform::GamePass && !signature(&root.join("ue4ss")) {
                continue;
            }
        } else if loader == Loader::SettingsMenu {
            let folder_ok = root
                .file_name()
                .is_some_and(|v| v.eq_ignore_ascii_case("SettingsMenu"));
            let flat_ok = root == dir
                && (trusted
                    || name
                        .to_lowercase()
                        .replace([' ', '-', '_'], "")
                        .contains("settingsmenu"));
            if !folder_ok && !flat_ok {
                continue;
            }
        } else if loader == Loader::ModMenu {
            let folder_ok = root
                .file_name()
                .is_some_and(|v| v.eq_ignore_ascii_case("ModMenu"));
            let flat_ok = root == dir
                && (trusted
                    || name
                        .to_lowercase()
                        .replace([' ', '-', '_'], "")
                        .contains("modmenu"));
            if !folder_ok && !flat_ok {
                continue;
            }
        } else if !root
            .file_name()
            .is_some_and(|v| v.eq_ignore_ascii_case("RuneSchema"))
            && !(root == dir && (trusted || name.to_lowercase().contains("runeschema")))
        {
            continue;
        }
        candidates.push(root.to_owned());
    }
    if candidates.len() != 1 {
        return Err(bad(match loader {
            Loader::Ue4ss if store==GamePlatform::GamePass=>"Choose one Game Pass or WinGDK client package with its proxy DLL and UE4SS signatures.",
            Loader::Ue4ss=>"Choose one Steam, Epic or Win64 UE4SS client package with a proxy DLL. Local archives must identify the storefront.",
            Loader::RuneSchema=>"Choose one matching RuneSchema client package containing RuneSchema/dlls/main.dll.",
            Loader::SettingsMenu=>"Choose a Settings Menu package containing SettingsMenu/dlls/main.dll.",
            Loader::ModMenu=>"Choose a Mod Menu package containing ModMenu/Scripts/main.lua."
        }));
    }
    Ok(candidates.pop().unwrap())
}

fn apply(
    g: &GameInstallation,
    loader: Loader,
    source: &Path,
    version: &str,
    db: &Database,
    data: &Path,
) -> AppResult<Status> {
    apply_target(g, loader, source, version, db, data, false)
}

fn apply_target(
    g: &GameInstallation,
    loader: Loader,
    source: &Path,
    version: &str,
    db: &Database,
    data: &Path,
    server: bool,
) -> AppResult<Status> {
    let state = inspect_target(g, loader, db, data, server)?;
    if state.managed {
        return Err(bad("This loader belongs to a deployed profile or linked folder. Update it through Profiles & Mods."));
    }
    if state
        .version
        .as_deref()
        .is_some_and(|v| older(loader, version, v))
    {
        return Err(bad("This package is older than the installed loader."));
    }
    let root = Path::new(&g.root_path);
    let bin = Path::new(&g.binaries_dir);
    let sm_dir = Path::new(&g.ue4ss_mods_dir).join("SettingsMenu");
    let mm_dir = Path::new(&g.ue4ss_mods_dir).join("ModMenu");
    let target = match loader {
        Loader::Ue4ss => bin,
        Loader::RuneSchema => Path::new(&g.runeschema_dir),
        Loader::SettingsMenu => sm_dir.as_path(),
        Loader::ModMenu => mm_dir.as_path(),
    };
    let managed = deployer::read_manifest_for_platform(data, g.platform)?
        .map(|m| m.entries)
        .unwrap_or_default();
    let mut remove_proxy = None;
    if matches!(
        loader,
        Loader::RuneSchema | Loader::SettingsMenu | Loader::ModMenu
    ) {
        if !inspect_target(g, Loader::Ue4ss, db, data, server)?.ready() {
            return Err(bad("Install or repair UE4SS first."));
        }
    } else if server {
        for name in ["xinput1_3.dll", "dwmapi.dll", "version.dll"] {
            let dest = bin.join(name);
            guard(root, &dest)?;
            if !dest.exists() {
                continue;
            }
            if name == "xinput1_3.dll"
                || !dest.is_file()
                || hash(&dest)? != hash(&source.join(name))?
            {
                return Err(bad(format!("An unrecognized {name} is present. Review it before installing the server loader.")));
            }
            if name == "dwmapi.dll" {
                remove_proxy = Some(dest)
            }
        }
    } else {
        for proxy in ["xinput1_3.dll", "dwmapi.dll"] {
            guard(root, &bin.join(proxy))?;
            if bin.join(proxy).exists()
                && (!source.join(proxy).is_file()
                    || !state.installed && hash(&bin.join(proxy))? != hash(&source.join(proxy))?)
            {
                return Err(bad("An existing proxy DLL could belong to another loader. Review your game folder before replacing it."));
            }
        }
    }
    let mut plan = Vec::new();
    let mut seen = BTreeSet::new();
    for e in WalkDir::new(source) {
        let e = e.map_err(|e| bad(e.to_string()))?;
        if !e.file_type().is_file() {
            continue;
        }
        let rel = e.path().strip_prefix(source).unwrap();
        let normalized = key(rel);
        let path = normalized.as_str();
        let dest = target.join(rel);
        // Never import a bundled mod collection or overwrite a user's loader settings.
        match loader {
            Loader::Ue4ss => {
                let proxy = if server {
                    path == "version.dll"
                } else {
                    matches!(path, "dwmapi.dll" | "xinput1_3.dll")
                };
                if !(path.starts_with("ue4ss/") || proxy)
                    || path.starts_with("ue4ss/mods/runeschema/")
                {
                    continue;
                }
                if path.starts_with("ue4ss/mods/") {
                    let package = path.split('/').nth(2).unwrap_or("");
                    if !matches!(package, "mods.txt" | "shared") && !bundled_mod(package) {
                        continue;
                    }
                    if dest.exists() {
                        continue;
                    }
                }
            }
            Loader::RuneSchema => {
                if path.starts_with("mods/") || matches!(path, "disabled.txt" | "enabled.txt") {
                    continue;
                }
                if path.starts_with("settings/")
                    && dest.exists()
                    && !path.starts_with("settings/licenses/")
                {
                    continue;
                }
            }
            Loader::SettingsMenu => {
                if matches!(
                    path,
                    "disabled.txt" | "enabled.txt" | "sm.status.json" | "sm.ask.json" | "sm.answer.json"
                ) {
                    continue;
                }
            }
            Loader::ModMenu => {
                if matches!(path, "disabled.txt" | "enabled.txt")
                    || path.starts_with("example/")
                    || path.starts_with("examples/")
                {
                    continue;
                }
                let leaf = path.rsplit('/').next().unwrap_or(path);
                if dest.exists() && crate::install_manifest::is_protected_user_config(leaf) {
                    continue;
                }
            }
        }
        if path.ends_with(".log")
            || path.ends_with(".dmp")
            || path.ends_with(".ini") && dest.exists()
        {
            continue;
        }
        guard(root, &dest)?;
        if !seen.insert(path.to_owned()) || dest.is_dir() {
            return Err(bad("Conflicting paths in loader package."));
        }
        if managed
            .iter()
            .any(|m| key(Path::new(&m.target_path)) == key(&dest))
        {
            return Err(bad("A profile manages a file in this package. Update the profile’s master files instead."));
        }
        if dest.is_file() && hash(e.path())? == hash(&dest)? {
            continue;
        }
        plan.push((e.into_path(), dest));
    }
    let mut changes = crate::runtime::Changes::default();
    if let Some(dest) = remove_proxy {
        changes.take(&dest)?;
    }
    for (from, to) in plan {
        changes.replace_verified(&from, &to)?
    }
    if matches!(
        loader,
        Loader::RuneSchema | Loader::SettingsMenu | Loader::ModMenu
    ) {
        let mod_name = match loader {
            Loader::SettingsMenu => "SettingsMenu",
            Loader::ModMenu => "ModMenu",
            _ => "RuneSchema",
        };
        let list = Path::new(&g.ue4ss_mods_dir).join("mods.txt");
        guard(root, &list)?;
        let text = if list.exists() {
            fs::read_to_string(&list)?
        } else {
            String::new()
        };
        let registered = text.lines().any(|l| {
            l.trim_start_matches('\u{feff}')
                .split_once(':')
                .is_some_and(|(k, _)| k.trim().eq_ignore_ascii_case(mod_name))
        });
        let marker = target.join("enabled.txt");
        if !registered && !marker.exists() && !target.join("disabled.txt").exists() {
            guard(root, &marker)?;
            let enable = source.join("enabled.txt");
            if !enable.exists() {
                fs::File::create_new(&enable)?;
            }
            changes.replace_verified(&enable, &marker)?;
        }
    }
    let mut status = inspect_target(g, loader, db, data, server)?;
    if !status.ready() {
        return Err(bad(
            "The loader is incomplete. Sync rolled back the file changes.",
        ));
    }
    let digest = hex::encode(hash(&loader.dll(g))?);
    db.set_setting(&loader.record(g, server), &format!("{digest}|{version}"))?;
    if !version.is_empty() {
        status.version = Some(version.to_owned())
    }
    changes.commit();
    if loader == Loader::Ue4ss && !server {
        crate::companion::sync_after_ue4ss_install(g, db, data);
    }
    Ok(status)
}
#[tauri::command]
pub async fn install_setup_loader(
    state: State<'_, AppState>,
    platform: GamePlatform,
    folder: String,
    loader: Loader,
    release: Option<String>,
    archive: Option<String>,
) -> AppResult<Status> {
    crate::check_game_folder(platform, folder.clone()).await?;
    let work = tempfile::Builder::new()
        .prefix("loader-")
        .tempdir_in(&state.data_dir)?;
    let (file, version, trusted) = match (release, archive) {
        (Some(id), None) if id == "bundled-4.0.0" && loader == Loader::Ue4ss => (
            dedicated::bundled(platform, work.path())?,
            "4.0.0".to_owned(),
            true,
        ),
        (Some(id), None) => {
            let r = setup_loader_release(loader, platform, id.starts_with("github-"), Some(false))
                .await?;
            if r.id != id {
                return Err(bad("The release changed. Check the available files again."));
            }
            let file = download(&r, loader, platform, work.path()).await?;
            (file, r.version, true)
        }
        (None, Some(path)) => {
            let p = PathBuf::from(path);
            let name = p.file_name().unwrap_or_default().to_string_lossy();
            let version = regex::Regex::new(r"\b[vV]?(\d+\.\d+\.\d+(?:\.\d+)?)\b")
                .unwrap()
                .captures(&name)
                .map(|c| c[1].to_owned())
                .unwrap_or_default();
            (p, version, false)
        }
        _ => return Err(bad("Choose one source.")),
    };
    let (db, data, lock) = (
        state.db.clone(),
        state.data_dir.clone(),
        state.deployment.clone(),
    );
    tokio::task::spawn_blocking(move || {
        let dir = work.path().join("files");
        extract(&file, &dir)?;
        let source = package(
            &dir,
            file.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .as_ref(),
            loader,
            platform,
            trusted,
        )?;
        let version = if !trusted {
            match loader {
                Loader::ModMenu => mod_menu_version(&source).unwrap_or(version),
                _ => {
                    let dll = source.join(match loader {
                        Loader::Ue4ss => "ue4ss/UE4SS.dll",
                        Loader::RuneSchema | Loader::SettingsMenu => "dlls/main.dll",
                        Loader::ModMenu => unreachable!(),
                    });
                    file_version(&dll).unwrap_or(version)
                }
            }
        } else {
            version
        };
        let _guard = lock
            .try_lock()
            .map_err(|_| bad("Another game folder operation is in progress."))?;
        if game_detect::is_game_running() {
            return Err(AppError::GameRunning);
        }
        let g = game_detect::check_game_folder(platform, Path::new(&folder))?;
        apply(&g, loader, &source, &version, &db, &data)
    })
    .await
    .map_err(|e| bad(e.to_string()))?
}
