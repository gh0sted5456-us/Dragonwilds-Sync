//! Discover installed Settings Menu panels. A local launch URL is private.
//! Only the mod's separate, paired browser port can be announced on the LAN.
use crate::{
    db::Database,
    host_rules,
    models::{ModLane, ServerWorldRecord},
    server_install::guard,
    AppError, AppResult, AppState,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{AppHandle, Manager, State};

const SHARE: &str = "settings_menu_broadcast_world";
const HTML: &str = "Open Server Settings.html";
const URL: &str = "panel-url.txt";
const INI: &str = "settings.ini";

fn bad(message: &str) -> AppError {
    AppError::Config(message.to_owned())
}

// Allow an in-place installation or a link that Sync deployed for this exact profile.
fn folder(db: &Database, w: &ServerWorldRecord, stage: &Path) -> AppResult<Option<PathBuf>> {
    let root = Path::new(&w.install_dir);
    if !root.is_absolute() {
        return Ok(None);
    }
    let game = if root.join("RSDragonwilds").is_dir() {
        root.join("RSDragonwilds")
    } else {
        root.to_owned()
    };
    let parent = game.join("Binaries/Win64/ue4ss/Mods");
    if !parent.is_dir() {
        return Ok(None);
    }
    guard(root.ancestors().last().unwrap(), &parent)?;
    let Some(entry) = fs::read_dir(&parent)?.flatten().find(|e| {
        e.file_name()
            .to_string_lossy()
            .replace(' ', "")
            .eq_ignore_ascii_case("SettingsMenu")
    }) else {
        return Ok(None);
    };
    let mut dir = entry.path();
    if crate::deployer::is_dir_link(&dir) {
        let mut roots = crate::staging::previous(db)?;
        roots.push(stage.to_owned());
        let source=db.list_profile_mods(&w.profile_id)?.into_iter().map(|r|r.mod_record).find(|m|{
            let p=Path::new(&m.staging_path);
            m.lane==ModLane::Ue4ssMod && uuid::Uuid::parse_str(&m.id).is_ok() &&
                m.folder_name.eq_ignore_ascii_case(&entry.file_name().to_string_lossy()) &&
                roots.iter().any(|r|p==r.join("mods").join(&m.id)) && crate::runtime::same_link(p,&dir)
        }).ok_or_else(||bad("Settings Menu is linked outside this server profile. Review its installation in Host."))?;
        dir = source.staging_path.into();
    }
    guard(dir.ancestors().last().unwrap(), &dir)?;
    if !dir.is_dir() {
        return Ok(None);
    }
    for name in [HTML, URL, INI, "dlls/main.dll"] {
        guard(&dir, &dir.join(name))?;
    }
    Ok([HTML, URL, INI, "dlls/main.dll"]
        .iter()
        .any(|n| dir.join(n).is_file())
        .then_some(dir))
}

fn read(dir: &Path, file: &str) -> AppResult<String> {
    let path = dir.join(file);
    guard(dir, &path)?;
    if !path.try_exists()? {
        return Ok(String::new());
    }
    let mut buf = Vec::new();
    fs::File::open(path)?
        .take(256 * 1024 + 1)
        .read_to_end(&mut buf)?;
    if buf.len() > 256 * 1024 {
        return Err(bad("Unexpectedly large Settings Menu file."));
    }
    String::from_utf8(buf).map_err(|_| bad("Settings Menu files must be UTF-8."))
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Presentation {
    server_name: String,
    message: String,
    share_server_details: bool,
    lan: String,
    lan_port: u16,
    server_open_browser: bool,
}
fn parse(text: &str) -> Presentation {
    let panel = host_rules::section(text, "[Panel]");
    let mp = host_rules::section(text, "[Multiplayer]");
    let value = |map: &BTreeMap<String, String>, key: &str, default: &str| {
        map.iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.clone())
            .unwrap_or_else(|| default.into())
    };
    let yes = |v: String| matches!(v.to_lowercase().as_str(), "1" | "true" | "on" | "yes");
    let lan = value(&panel, "Lan", "auto").to_lowercase();
    Presentation {
        server_name: value(&mp, "ServerName", ""),
        message: value(&mp, "Message", ""),
        share_server_details: yes(value(&mp, "ShareServerDetails", "1")),
        lan: if lan == "auto" {
            "auto"
        } else if yes(lan) {
            "1"
        } else {
            "0"
        }
        .into(),
        lan_port: value(&panel, "LanPort", "27080").parse().unwrap_or(0),
        server_open_browser: yes(value(&panel, "ServerOpenBrowser", "0")),
    }
}

fn updated(text: &str, p: &Presentation) -> AppResult<String> {
    if p.server_name.chars().count() > 120
        || p.message.chars().count() > 300
        || [&p.server_name, &p.message]
            .iter()
            .any(|v| v.chars().any(char::is_control) || v.contains('"'))
        || !matches!(p.lan.as_str(), "0" | "1" | "auto")
        || p.lan_port == 0
    {
        return Err(bad(
            "Use a single line for the name and message, and a valid browser port.",
        ));
    }
    let on = |b: bool| if b { "1".to_string() } else { "0".to_string() };
    let next = host_rules::patch(
        text,
        "[Multiplayer]",
        &BTreeMap::from([
            ("ServerName".into(), p.server_name.trim().into()),
            ("Message".into(), p.message.trim().into()),
            ("ShareServerDetails".into(), on(p.share_server_details)),
        ]),
    )?;
    host_rules::patch(
        &next,
        "[Panel]",
        &BTreeMap::from([
            ("Lan".into(), p.lan.clone()),
            ("LanPort".into(), p.lan_port.to_string()),
            ("ServerOpenBrowser".into(), on(p.server_open_browser)),
        ]),
    )
}

// Parse the mod's text record or its HTML redirect without executing local HTML.
fn local_link(text: &str) -> Option<url::Url> {
    static REDIRECT: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = REDIRECT.get_or_init(|| {
        regex::Regex::new(
            r#"(?i)http://(?:127\.0\.0\.1|localhost|0\.0\.0\.0):[0-9]{1,5}(?:/[^"'\s<>]*)?"#,
        )
        .unwrap()
    });
    let found = re.find_iter(text).find_map(|m| {
        let mut url = url::Url::parse(&m.as_str().replace("&amp;", "&")).ok()?;
        if url.port_or_known_default()? == 0 || url.path() != "/" || url.fragment().is_some() {
            return None;
        }
        if let Some(q) = url.query() {
            let token = q.strip_prefix("token=")?;
            if token.is_empty()
                || token.len() > 256
                || !token
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
            {
                return None;
            }
        }
        url.set_host(Some("127.0.0.1")).ok()?;
        Some(url)
    });
    found
}

fn address(dir: &Path) -> Option<url::Url> {
    [URL, HTML]
        .iter()
        .find_map(|file| local_link(&read(dir, file).ok()?))
}

// Check a known local port only. Never send the private URL, follow a redirect,
// or contact an address from the contents of the HTML.
async fn live(port: u16) -> bool {
    if port == 0 {
        return false;
    }
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_millis(900))
        .build()
    else {
        return false;
    };
    let Ok(mut res) = client.get(format!("http://127.0.0.1:{port}/")).send().await else {
        return false;
    };
    if !res.status().is_success() {
        return false;
    }
    let mut buf = Vec::new();
    while buf.len() < 65536 {
        let Ok(Some(chunk)) = res.chunk().await else {
            break;
        };
        buf.extend_from_slice(&chunk[..chunk.len().min(65536 - buf.len())]);
        let s = String::from_utf8_lossy(&buf).to_lowercase();
        if s.contains("<title") && (s.contains("settings menu") || s.contains("settingsmenu")) {
            return true;
        }
    }
    false
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Panel {
    world_id: String,
    world_name: String,
    settings: Presentation,
    ready: bool,
    lan_ready: bool,
    sharing: bool,
    advertised: bool,
    has_html: bool,
}
fn paired_port(dir: &Path, p: &Presentation, local: Option<&url::Url>) -> Option<u16> {
    let ini = read(dir, INI).ok()?;
    let panel = host_rules::section(&ini, "[Panel]");
    if !panel.keys().any(|k| k.eq_ignore_ascii_case("LanPort"))
        || p.lan == "0"
        || p.lan_port == 0
        || panel.iter().any(|(k, v)| {
            k.eq_ignore_ascii_case("ServerPort") && v.parse::<u16>().ok() == Some(p.lan_port)
        })
        || local.and_then(url::Url::port_or_known_default) == Some(p.lan_port)
    {
        return None;
    }
    Some(p.lan_port)
}
async fn check(dir: &Path, p: &Presentation) -> (Option<url::Url>, bool) {
    let link = address(dir);
    let local = link
        .as_ref()
        .and_then(url::Url::port_or_known_default)
        .unwrap_or_default();
    let lan = paired_port(dir, p, link.as_ref()).unwrap_or_default();
    let (ready, lan_ready) = tokio::join!(live(local), live(lan));
    if ready {
        return (link, lan_ready);
    }
    // A restart can rewrite the two records at slightly different times.
    if let Some(alternate) = read(dir, HTML).ok().and_then(|s| local_link(&s)) {
        let port = alternate.port_or_known_default().unwrap_or_default();
        if port != local && live(port).await {
            return (Some(alternate), lan_ready);
        }
    }
    (None, lan_ready)
}

#[tauri::command]
pub async fn installed_panels(state: State<'_, AppState>) -> AppResult<serde_json::Value> {
    let stage = PathBuf::from(state.staging_root()?);
    let shared = state.db.get_setting(SHARE)?.unwrap_or_default();
    let mut panels = Vec::new();
    let mut issues = Vec::new();
    for w in state.db.list_server_worlds()? {
        let dir = match folder(&state.db, &w, &stage) {
            Ok(Some(d)) => d,
            Ok(None) => continue,
            Err(e) => {
                issues.push(format!("{} · {e}", w.name));
                continue;
            }
        };
        let settings = match read(&dir, INI) {
            Ok(text) => parse(&text),
            Err(e) => {
                issues.push(format!("{} · {e}", w.name));
                continue;
            }
        };
        let (ready, lan_ready) = check(&dir, &settings).await;
        let sharing = shared == w.id;
        panels.push(Panel {
            world_id: w.id,
            world_name: w.name,
            sharing,
            advertised: sharing && state.sync_service.panel_active(settings.lan_port),
            settings,
            ready: ready.is_some(),
            lan_ready,
            has_html: dir.join(HTML).is_file(),
        });
    }
    Ok(serde_json::json!({"panels":panels,"issues":issues,"selected":shared}))
}

#[tauri::command]
pub async fn open_installed_panel(
    app: AppHandle,
    state: State<'_, AppState>,
    world_id: String,
) -> AppResult<()> {
    let w = state.db.get_server_world(&world_id)?;
    let dir = folder(&state.db, &w, Path::new(&state.staging_root()?))?
        .ok_or_else(|| bad("Settings Menu is missing."))?;
    let settings = parse(&read(&dir, INI)?);
    let (ready, lan) = check(&dir, &settings).await;
    let link = ready
        .map(String::from)
        .or_else(|| lan.then(|| format!("http://127.0.0.1:{}/", settings.lan_port)));
    let page = link.ok_or_else(|| {
        bad("Waiting for Settings Menu. Start the dedicated server and check SettingsMenu.log.")
    })?;
    crate::curseforge_browser::browse_server_panel(app, state, page)
        .await
        .map(|_| ())
        .map_err(|_| bad("Could not open the local Settings Menu tab. Refresh and try again."))
}

#[tauri::command]
pub fn save_panel_settings(
    state: State<'_, AppState>,
    world_id: String,
    settings: Presentation,
    previous: Presentation,
) -> AppResult<()> {
    let _guard = state.servers.exclusive()?;
    let w = state.db.get_server_world(&world_id)?;
    let dir = folder(&state.db, &w, Path::new(&state.staging_root()?))?
        .ok_or_else(|| bad("Settings Menu is missing."))?;
    let text = read(&dir, INI)?;
    if parse(&text) != previous {
        return Err(bad(
            "Settings Menu changed. Reopen the editor to review the current values.",
        ));
    }
    let next = updated(&text, &settings)?;
    if read(&dir, INI)? != text {
        return Err(bad("Settings Menu is writing changes. Try again."));
    }
    host_rules::write(&dir.join(INI), Some(&next))?;
    if settings.lan == "0" && state.db.get_setting(SHARE)?.as_deref() == Some(world_id.as_str()) {
        state.db.set_setting(SHARE, "")?;
        state.sync_service.panel_port(None, state.db.clone())?;
    }
    Ok(())
}

#[tauri::command]
pub fn broadcast_panel(state: State<'_, AppState>, world_id: Option<String>) -> AppResult<()> {
    let _guard = state.servers.exclusive()?;
    if let Some(id) = world_id.as_deref() {
        let w = state.db.get_server_world(id)?;
        let dir = folder(&state.db, &w, Path::new(&state.staging_root()?))?
            .ok_or_else(|| bad("Settings Menu is missing."))?;
        let prefs = parse(&read(&dir, INI)?);
        if paired_port(&dir, &prefs, address(&dir).as_ref()).is_none() {
            return Err(bad(
                "Enable Phones & browsers with a separate LAN port in Settings Menu first.",
            ));
        }
    }
    state
        .db
        .set_setting(SHARE, world_id.as_deref().unwrap_or(""))?;
    state.sync_service.panel_port(None, state.db.clone())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_settings_preserve_unrelated_and_private_fields() {
        let ini="\u{feff}; test\r\n[Panel]\r\nLan=auto\r\nLanPort=27080\r\nHotkey=F7\r\n[Multiplayer]\r\nServerName=Original\r\nPin=example\r\nMessage=Hi\r\n[Other]\r\nMessage=Other\r\n";
        let mut settings = parse(ini);
        assert_eq!(settings.server_name, "Original");
        assert_eq!(settings.lan_port, 27080);
        settings.message = "Welcome".into();
        settings.share_server_details = false;
        settings.lan_port = 27084;
        let output = updated(ini, &settings).unwrap();
        assert!(output.starts_with("\u{feff}; test\r\n"));
        for line in [
            "Pin=example",
            "Hotkey=F7",
            "Message=Other",
            "LanPort=27084",
            "Message=Welcome",
        ] {
            assert!(output.contains(line))
        }
        assert_eq!(parse(&output), settings);
        assert!(!serde_json::to_string(&settings)
            .unwrap()
            .contains("example"));
        settings.message = "Welcome\nPin=bad".into();
        assert!(updated(ini, &settings).is_err())
    }
    #[test]
    fn discover_stub_then_redirect_and_never_share_the_private_port() {
        let tmp = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let w = crate::profile_scan::profile(tmp.path());
        let dir = tmp
            .path()
            .join("RSDragonwilds/Binaries/Win64/ue4ss/Mods/SettingsMenu");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join(HTML),
            "<title>Settings Menu</title>Waiting for server...",
        )
        .unwrap();
        assert_eq!(folder(&db, &w, tmp.path()).unwrap(), Some(dir.clone()));
        assert!(address(&dir).is_none());
        assert!(local_link("https://example.com/").is_none());
        assert!(local_link("http://192.168.1.4:80/?token=test").is_none());
        fs::write(
            dir.join(HTML),
            r#"<meta http-equiv="refresh" content="0; url=http://127.0.0.1:51500/?token=fake">"#,
        )
        .unwrap();
        let link = address(&dir).unwrap();
        assert_eq!(link.port(), Some(51500));
        fs::write(dir.join(URL), "http://127.0.0.1:51501/?token=test").unwrap();
        let link = address(&dir).unwrap();
        assert_eq!(link.port(), Some(51501));
        let ini = "[Panel]\nLan=auto\nLanPort=27080\n";
        fs::write(dir.join(INI), ini).unwrap();
        let mut p = parse(ini);
        assert_eq!(paired_port(&dir, &p, Some(&link)), Some(27080));
        p.lan_port = 51501;
        assert_eq!(paired_port(&dir, &p, Some(&link)), None);
        p.lan_port = 27080;
        p.lan = "0".into();
        assert_eq!(paired_port(&dir, &p, Some(&link)), None);
    }
    #[tokio::test]
    async fn local_health_check_uses_only_root_and_rejects_other_websites() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let mock = tokio::spawn(async move {
            for title in ["Settings Menu", "Other website"] {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buf = [0; 2048];
                let size = stream.read(&mut buf).await.unwrap();
                assert!(buf[..size].starts_with(b"GET / HTTP/"));
                let body = format!("<title>{title}</title>");
                let msg = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(msg.as_bytes()).await.unwrap();
            }
        });
        assert!(live(port).await);
        assert!(!live(port).await);
        mock.await.unwrap();
    }
}

pub fn watch(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            let state = app.state::<AppState>();
            if let Ok(Some(id)) = state.db.get_setting(SHARE) {
                if !id.is_empty() {
                    let port = (|| -> Option<u16> {
                        let w = state.db.get_server_world(&id).ok()?;
                        if !w.mods_enabled {
                            return None;
                        }
                        let dir = folder(&state.db, &w, Path::new(&state.staging_root().ok()?))
                            .ok()??;
                        let prefs = parse(&read(&dir, INI).ok()?);
                        paired_port(&dir, &prefs, address(&dir).as_ref())
                    })();
                    let ready = live(port.unwrap_or_default()).await;
                    if let Ok(_guard) = state.servers.exclusive() {
                        if state.db.get_setting(SHARE).ok().flatten().as_deref()
                            == Some(id.as_str())
                        {
                            let _ = state
                                .sync_service
                                .panel_port(port.filter(|_| ready), state.db.clone());
                        }
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(4)).await;
        }
    });
}
