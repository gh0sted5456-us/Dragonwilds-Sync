use crate::{browser_privacy, AppError, AppResult, AppState};
use std::path::{Path, PathBuf};
use tauri::{
    webview::{DownloadEvent, NewWindowResponse, WebviewBuilder},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewUrl,
};
use url::Url;

const NEXUS_PERMS_CACHE_FILE: &str = "nexus_permissions_cache.json";

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NexusPermissionItem {
    pub title: String,
    pub status: String, // "allowed" | "ask" | "denied" | "info"
    pub description: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NexusStickyPost {
    pub author: String,
    pub snippet: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NexusPagePermissions {
    pub mod_id: i64,
    #[serde(default)]
    pub items: Vec<NexusPermissionItem>,
    #[serde(default)]
    pub author_notes: Option<String>,
    #[serde(default)]
    pub file_credits: Option<String>,
    #[serde(default)]
    pub donation_points: Option<String>,
    #[serde(default)]
    pub ai_disclosure: Option<String>,
    #[serde(default)]
    pub posts_count: Option<u64>,
    #[serde(default)]
    pub has_forum_tab: Option<bool>,
    #[serde(default)]
    pub bugs_count: Option<u64>,
    #[serde(default)]
    pub images_count: Option<u64>,
    #[serde(default)]
    pub videos_count: Option<u64>,
    #[serde(default)]
    pub sticky_posts: Vec<NexusStickyPost>,
    #[serde(default)]
    pub captured_at: i64,
}

fn parse_nexus_mod_id_from_url(raw: &str) -> Option<i64> {
    let url = Url::parse(raw).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    if !matches!(url.host_str(), Some("www.nexusmods.com" | "nexusmods.com")) {
        return None;
    }
    let segs: Vec<&str> = url.path_segments()?.collect();
    // /runescapedragonwilds/mods/<id> or /games/runescapedragonwilds/mods/<id>
    for w in segs.windows(3) {
        if w[0].eq_ignore_ascii_case("runescapedragonwilds") && w[1].eq_ignore_ascii_case("mods") {
            if let Ok(id) = w[2].parse::<i64>() {
                if id > 0 {
                    return Some(id);
                }
            }
        }
    }
    None
}

fn sanitize_opt_text(raw: Option<String>, max_len: usize) -> Option<String> {
    let s = raw?.trim().to_string();
    if s.is_empty() {
        return None;
    }
    Some(s.chars().take(max_len).collect())
}

pub(crate) fn parse_captured_nexus_permissions(
    source_url: &str,
    payload_json: &str,
) -> Option<NexusPagePermissions> {
    let url_mod_id = parse_nexus_mod_id_from_url(source_url)?;
    let val: serde_json::Value = serde_json::from_str(payload_json).ok()?;
    if val["type"].as_str() != Some("sync-nexus-permissions") {
        return None;
    }
    let items: Vec<NexusPermissionItem> = val["items"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .take(20)
                .filter_map(|row| {
                    let title = row["title"].as_str()?.trim();
                    if title.is_empty() {
                        return None;
                    }
                    let status = match row["status"].as_str().unwrap_or("info") {
                        "allowed" => "allowed",
                        "ask" => "ask",
                        "denied" => "denied",
                        _ => "info",
                    };
                    let description = row["description"]
                        .as_str()
                        .unwrap_or("")
                        .trim()
                        .chars()
                        .take(500)
                        .collect();
                    Some(NexusPermissionItem {
                        title: title.chars().take(160).collect(),
                        status: status.to_string(),
                        description,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let author_notes = sanitize_opt_text(val["authorNotes"].as_str().map(String::from), 4000);
    let file_credits = sanitize_opt_text(val["fileCredits"].as_str().map(String::from), 4000);
    let donation_points = sanitize_opt_text(val["donationPoints"].as_str().map(String::from), 300);
    let ai_disclosure = sanitize_opt_text(val["aiDisclosure"].as_str().map(String::from), 2000);
    let posts_count = val["postsCount"].as_u64();
    let has_forum_tab = val["hasForumTab"].as_bool();
    let bugs_count = val["bugsCount"].as_u64();
    let images_count = val["imagesCount"].as_u64();
    let videos_count = val["videosCount"].as_u64();
    let sticky_posts: Vec<NexusStickyPost> = val["stickyPosts"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .take(3)
                .filter_map(|p| {
                    let snippet = p["snippet"].as_str()?.trim();
                    if snippet.is_empty() {
                        return None;
                    }
                    let author = p["author"].as_str().unwrap_or("Author").trim();
                    Some(NexusStickyPost {
                        author: if author.is_empty() {
                            "Author".to_string()
                        } else {
                            author.chars().take(80).collect()
                        },
                        snippet: snippet.chars().take(420).collect(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    if items.is_empty()
        && author_notes.is_none()
        && file_credits.is_none()
        && donation_points.is_none()
        && ai_disclosure.is_none()
        && posts_count.is_none()
        && has_forum_tab.is_none()
        && bugs_count.is_none()
        && images_count.is_none()
        && videos_count.is_none()
        && sticky_posts.is_empty()
    {
        return None;
    }

    Some(NexusPagePermissions {
        mod_id: url_mod_id,
        items,
        author_notes,
        file_credits,
        donation_points,
        ai_disclosure,
        posts_count,
        has_forum_tab,
        bugs_count,
        images_count,
        videos_count,
        sticky_posts,
        captured_at: chrono::Utc::now().timestamp_millis(),
    })
}

static NEXUS_PERMS_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn read_nexus_perms_cache_map(data_dir: &Path) -> std::collections::BTreeMap<String, NexusPagePermissions> {
    let path = data_dir.join(NEXUS_PERMS_CACHE_FILE);
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_nexus_perms_cache_entry(data_dir: &Path, entry: &NexusPagePermissions) -> NexusPagePermissions {
    let _guard = NEXUS_PERMS_LOCK.lock();
    let mut map = read_nexus_perms_cache_map(data_dir);
    let key = entry.mod_id.to_string();
    // Merge with existing cached entry so visiting `?tab=posts` (sticky posts/counts) never wipes
    // previously captured `?tab=description` permissions, and vice versa!
    let merged = if let Some(prev) = map.get(&key) {
        NexusPagePermissions {
            mod_id: entry.mod_id,
            items: if entry.items.is_empty() { prev.items.clone() } else { entry.items.clone() },
            author_notes: entry.author_notes.clone().or_else(|| prev.author_notes.clone()),
            file_credits: entry.file_credits.clone().or_else(|| prev.file_credits.clone()),
            donation_points: entry.donation_points.clone().or_else(|| prev.donation_points.clone()),
            ai_disclosure: entry.ai_disclosure.clone().or_else(|| prev.ai_disclosure.clone()),
            posts_count: entry.posts_count.or(prev.posts_count),
            has_forum_tab: entry.has_forum_tab.or(prev.has_forum_tab),
            bugs_count: entry.bugs_count.or(prev.bugs_count),
            images_count: entry.images_count.or(prev.images_count),
            videos_count: entry.videos_count.or(prev.videos_count),
            sticky_posts: if entry.sticky_posts.is_empty() {
                prev.sticky_posts.clone()
            } else {
                entry.sticky_posts.clone()
            },
            captured_at: entry.captured_at,
        }
    } else {
        entry.clone()
    };
    map.insert(key, merged.clone());
    // Keep cache bounded to 500 most recently captured mods
    if map.len() > 500 {
        let mut pairs: Vec<(String, i64)> = map
            .iter()
            .map(|(k, v)| (k.clone(), v.captured_at))
            .collect();
        pairs.sort_by_key(|(_, ts)| *ts);
        for (k, _) in pairs.into_iter().take(map.len() - 500) {
            map.remove(&k);
        }
    }
    let _ = std::fs::create_dir_all(data_dir);
    let path = data_dir.join(NEXUS_PERMS_CACHE_FILE);
    let tmp = data_dir.join(format!("{NEXUS_PERMS_CACHE_FILE}.tmp"));
    if let Ok(json) = serde_json::to_string_pretty(&map) {
        if std::fs::write(&tmp, json).is_ok() {
            let _ = std::fs::remove_file(&path);
            let _ = std::fs::rename(&tmp, &path);
        }
    }
    merged
}

#[tauri::command]
pub fn get_cached_nexus_permissions(
    state: State<'_, AppState>,
    mod_id: i64,
) -> AppResult<Option<NexusPagePermissions>> {
    if mod_id <= 0 {
        return Ok(None);
    }
    let _guard = NEXUS_PERMS_LOCK.lock();
    let map = read_nexus_perms_cache_map(&state.data_dir);
    Ok(map.get(&mod_id.to_string()).cloned())
}

fn game_page(url: &Url) -> bool {
    let path = url.path();
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && matches!(
            url.host_str(),
            Some("www.curseforge.com" | "curseforge.com")
        )
        && (path == "/runescape-dragonwilds"
            || path.starts_with("/runescape-dragonwilds/")
            || path == "/games/runescape-dragonwilds"
            || path.starts_with("/games/runescape-dragonwilds/"))
}

fn download_route(url: &Url) -> bool {
    if crate::curseforge::approved_download_url(url) {
        return true;
    }
    if url.scheme() != "https"
        || url.host_str() != Some("www.curseforge.com")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    let parts: Vec<_> = url.path().split('/').collect();
    matches!(parts.as_slice(), ["", "api", "v1", "mods", project, "files", file, "download"]
        if project.parse::<u64>().is_ok() && file.parse::<u64>().is_ok())
}

#[derive(Clone, Copy, PartialEq)]
enum Provider {
    CurseForge,
    Nexus,
    Kofi,
    Panel,
}

fn kofi_entry_url(url: &Url) -> bool {
    secure(url) && matches!(url.host_str(), Some("ko-fi.com" | "www.ko-fi.com"))
}

impl Provider {
    fn label(self) -> &'static str {
        match self {
            Self::CurseForge => "curseforge",
            Self::Nexus => "nexus",
            Self::Kofi => "kofi",
            Self::Panel => "panel",
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::CurseForge => "CurseForge",
            Self::Nexus => "Nexus Mods",
            Self::Kofi => "Ko-fi",
            Self::Panel => "Settings Menu",
        }
    }

    fn page(self, url: &Url) -> bool {
        match self {
            Self::Panel => panel_url(url),
            Self::Kofi => {
                secure(url)
                    && matches!(
                        url.host_str(),
                        Some(
                            "ko-fi.com"
                                | "www.ko-fi.com"
                                | "storage.ko-fi.com"
                                | "checkout.stripe.com"
                                | "js.stripe.com"
                                | "hooks.stripe.com"
                                | "www.paypal.com"
                                | "paypal.com"
                                | "checkout.paypal.com"
                        )
                    )
            }
            Self::CurseForge => {
                game_page(url)
                    || (secure(url)
                        && (matches!(
                            url.host_str(),
                            Some(
                                "accounts.overwolf.com"
                                    | "login.curseforge.com"
                                    | "auth.curseforge.com"
                            )
                        ) || (url.host_str() == Some("www.curseforge.com")
                            && matches!(
                                url.path().split('/').nth(1),
                                Some("auth" | "login" | "sign-in" | "oauth" | "account")
                            )) || (url.host_str() == Some("www.curseforge.com")
                                && (url.path() == "/" || url.path().starts_with("/api/auth/")))))
            }
            Self::Nexus => {
                secure(url)
                    && matches!(
                        url.host_str(),
                        Some(
                            "www.nexusmods.com"
                                | "nexusmods.com"
                                | "next.nexusmods.com"
                                | "users.nexusmods.com"
                                | "auth.nexusmods.com"
                                | "forums.nexusmods.com"
                                | "account.nexusmods.com"
                        )
                    )
            }
        }
    }

    fn download(self, url: &Url) -> bool {
        match self {
            Self::Panel | Self::Kofi => false,
            Self::CurseForge => game_page(url) || download_route(url),
            Self::Nexus => {
                secure(url)
                    && url.host_str().is_some_and(|host| {
                        matches!(
                            host,
                            "www.nexusmods.com" | "nexusmods.com" | "nexus-cdn.com"
                        ) || host.ends_with(".nexus-cdn.com")
                            || host.strip_suffix(".nexusmods.com").is_some_and(|sub| sub == "files" || sub.ends_with("-files"))
                    })
            }
        }
    }

    fn navigate(self, app: &AppHandle, url: &Url) -> bool {
        if self == Self::Nexus && url.scheme() == "nxm" {
            if let Some(main) = app.get_window("main") {
                let _ = main.show();
                let _ = main.unminimize();
                let _ = main.set_focus();
                if dragonwilds_download(url) {
                    // Signed links stay in the trusted launcher. Do not log the URL.
                    let _ = app.emit_to("main", "nxm-link", url.as_str());
                } else {
                    let _ = app.emit_to(
                        "main",
                        "provider-status",
                        "Choose a Dragonwilds mod file on Nexus Mods.",
                    );
                }
            }
            return false;
        }
        if self == Self::CurseForge && url.scheme() == "curseforge" {
            if let Some(main) = app.get_window("main") {
                let _ = main.show();
                let _ = main.unminimize();
                let _ = main.set_focus();
                if crate::curseforge::parse_curseforge_uri(url.as_str()).is_ok() {
                    let _ = app.emit_to("main", "curseforge-link", url.as_str());
                } else {
                    let _ = app.emit_to(
                        "main",
                        "provider-status",
                        "Choose a Dragonwilds mod file on CurseForge.",
                    );
                }
            }
            return false;
        }
        let allowed = self.page(url) || self.download(url);
        if !allowed && matches!(url.scheme(), "https" | "http") {
            // Do not forward login redirects, query parameters or authorization codes.
            let _ = app.emit_to("main", "provider-status",
                "This destination is outside the supported browser. Try another sign-in option or use Accounts to set up an API key.");
        }
        allowed
    }
}

fn secure(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}

fn dragonwilds_download(url: &Url) -> bool {
    url.scheme() == "nxm"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path_segments().is_some_and(|parts| parts.count() == 4)
        && crate::nexus::parse_nxm_uri(url.as_str()).is_ok_and(|link| {
            link.game_domain == crate::nexus::NEXUS_GAME_DOMAIN
                && link.mod_id > 0
                && link.file_id > 0
        })
}

fn destination_for(
    provider: Provider,
    url: &Url,
    suggested: &Path,
    root: &Path,
) -> Option<PathBuf> {
    if !provider.download(url) {
        return None;
    }
    let extension = suggested.extension()?.to_str()?.to_ascii_lowercase();
    if !matches!(extension.as_str(), "zip" | "7z" | "rar" | "sav" | "json" | "wgs") {
        return None;
    }
    let name = suggested.file_name()?.to_str()?;
    if name.contains(':') {
        return None;
    }
    Some(root.join(format!("{}-{name}", uuid::Uuid::new_v4())))
}

fn web_filename(path: &Path) -> Option<&str> {
    let file = path.file_name()?.to_str()?;
    let (id, name) = (file.get(..36)?, file.get(36..)?.strip_prefix('-')?);
    uuid::Uuid::parse_str(id).ok()?;
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    matches!(ext.as_str(), "zip" | "rar" | "7z" | "sav" | "json" | "wgs").then_some(name)
}

// Only completed archives from Sync's own provider folders appear in WWW.
#[derive(serde::Serialize)]
pub struct WebDownload {
    path: PathBuf,
    name: String,
    provider: &'static str,
    size: u64,
    modified: u64,
}

fn downloads(root: &Path) -> AppResult<Vec<WebDownload>> {
    let mut rows = Vec::new();
    for provider in [Provider::Nexus, Provider::CurseForge] {
        let dir = root.join(provider.label());
        if !dir.is_dir() { continue; }
        crate::server_install::guard(root, &dir)?;
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            let Some(name) = web_filename(&path) else { continue };
            let Ok(meta) = entry.metadata() else { continue };
            if !meta.is_file() || meta.len() == 0 || crate::server_install::guard(root, &path).is_err() {
                continue;
            }
            rows.push(WebDownload {
                provider: provider.name(),
                size: meta.len(),
                modified: meta.modified()?.duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default().as_millis() as u64,
                name: name.to_owned(),
                path,
            });
        }
    }
    rows.sort_by_key(|r| std::cmp::Reverse(r.modified));
    Ok(rows)
}

#[tauri::command]
pub async fn web_downloads(state: State<'_, AppState>) -> AppResult<Vec<WebDownload>> {
    let root = PathBuf::from(state.get_settings()?.staging_dir).join("downloads");
    let previous = crate::staging::previous(&state.db)?;
    tokio::task::spawn_blocking(move || {
        let mut rows = downloads(&root)?;
        for old in previous {
            let folder = old.join("downloads");
            if folder != root && crate::server_install::guard(old.ancestors().last().unwrap(), &folder).is_ok() {
                rows.extend(downloads(&folder).unwrap_or_default());
            }
        }
        rows.sort_by_key(|r| std::cmp::Reverse(r.modified));
        Ok(rows)
    }).await
        .map_err(|_| AppError::Other("Failed to read downloaded mods.".into()))?
}

fn finish_download(root: &Path, path: &Path) -> AppResult<PathBuf> {
    let final_path = path.with_extension("");
    if path.extension().is_none_or(|s| s != "part") || web_filename(&final_path).is_none()
        || path.parent().and_then(|p| p.canonicalize().ok()) != Some(root.canonicalize()?)
        || !path.is_file() || path.metadata()?.len() == 0 || final_path.try_exists()? {
        return Err(AppError::Archive("The browser did not finish saving this archive.".into()));
    }
    crate::server_install::guard(path.parent().unwrap(), path)?;
    std::fs::rename(path, &final_path)?;
    Ok(final_path)
}

fn local_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v) => v.is_loopback() || v.is_private() || v.is_link_local(),
        std::net::IpAddr::V6(v) => {
            v.is_loopback() || v.is_unique_local() || v.is_unicast_link_local()
        }
    }
}

fn panel_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.port() != Some(0)
        && url.username().is_empty()
        && url.password().is_none()
        && match url.host() {
            Some(url::Host::Ipv4(v)) => local_ip(v.into()),
            Some(url::Host::Ipv6(v)) => local_ip(v.into()),
            Some(url::Host::Domain(name)) => !name.contains('.') || name.ends_with(".local"),
            None => false,
        }
}

fn panel_navigation(origin: &url::Origin, url: &Url) -> bool {
    panel_url(url) && url.origin() == *origin
}

#[tauri::command]
pub async fn browse_server_panel(
    app: AppHandle,
    state: State<'_, AppState>,
    page: String,
) -> AppResult<String> {
    let bad = || {
        AppError::Config(
            "Enter the Settings Menu HTTP or HTTPS address on your LAN, including its port.".into(),
        )
    };
    let input = page.trim();
    if input.is_empty()
        || input.len() > 4096
        || input.contains('\\')
        || input.chars().any(char::is_control)
    {
        return Err(bad());
    }
    let address = if input.contains("://") {
        input.to_owned()
    } else {
        format!("http://{input}")
    };
    let mut url = Url::parse(&address).map_err(|_| bad())?;
    if !panel_url(&url) {
        return Err(bad());
    }
    if let Some(name) = url.domain() {
        let endpoints = tokio::time::timeout(
            std::time::Duration::from_secs(4),
            tokio::net::lookup_host((name, url.port_or_known_default().ok_or_else(bad)?)),
        )
        .await
        .map_err(|_| bad())?
        .map_err(|_| bad())?
        .collect::<Vec<_>>();
        if endpoints.is_empty() || !endpoints.iter().all(|a| local_ip(a.ip())) {
            return Err(bad());
        }
    }
    browse(app, &state, url.as_str(), Provider::Panel).await?;
    // The tab may need the one-time token. Never include it in the bookmark.
    url.set_query(None);
    url.set_fragment(None);
    Ok(url.into())
}

#[tauri::command]
pub async fn browse_curseforge(
    app: AppHandle,
    state: State<'_, AppState>,
    page: String,
) -> AppResult<()> {
    browse(app, &state, &page, Provider::CurseForge).await
}

#[tauri::command]
pub async fn browse_nexus(
    app: AppHandle,
    state: State<'_, AppState>,
    page: String,
) -> AppResult<()> {
    browse(app, &state, &page, Provider::Nexus).await
}

#[tauri::command]
pub async fn browse_kofi(
    app: AppHandle,
    state: State<'_, AppState>,
    page: String,
) -> AppResult<()> {
    let url = Url::parse(&page).map_err(|_| AppError::Config("Invalid Ko-fi link.".into()))?;
    if !kofi_entry_url(&url) {
        return Err(AppError::Config("Choose a valid Ko-fi page.".into()));
    }
    browse(app, &state, url.as_str(), Provider::Kofi).await
}

async fn browse(app: AppHandle, state: &AppState, page: &str, provider: Provider) -> AppResult<()> {
    let _guard = browser_privacy::BROWSER_LOCK.lock().await;
    let label = provider.label();
    let name = provider.name();
    let url = Url::parse(page).map_err(|_| AppError::Config(format!("Invalid {name} link.")))?;
    if !provider.page(&url) {
        return Err(AppError::Config(format!("Choose a valid {name} page.")));
    }
    let fail = |err: tauri::Error| AppError::Other(err.to_string());
    let main = app.get_window("main").ok_or_else(missing_tab)?;
    if app.webviews().keys().filter(|key| is_tab(key)).count() >= 8 {
        return Err(AppError::Config(
            "Close a WWW tab before opening another (8 tabs maximum).".into(),
        ));
    }
    let id = format!("www-{label}-{}", uuid::Uuid::new_v4());
    let origin = id.clone();
    let panel = provider == Provider::Panel;
    let allowed = url.origin();
    let popup_origin = allowed.clone();
    let initial_host = if panel {
        allowed.ascii_serialization()
    } else {
        url.host_str().unwrap_or_default().to_owned()
    };
    // A tab may outlive a staging change. Bind each transfer to its requested
    // destination, including while other downloads in the same tab are running.
    let pending = std::sync::Mutex::new(std::collections::HashMap::<PathBuf, PathBuf>::new());
    let host = app.clone();
    let navigation = app.clone();
    let privacy = browser_privacy::preferences(state)?;
    let dir = browser_privacy::profile_dir(state, label);
    let mut mode = privacy.mode(label);
    if panel || provider == Provider::Kofi {
        mode.filter = false;
    }
    let wants_permissions = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(
        provider == Provider::Nexus && url.fragment() == Some("permissions"),
    ));
    let wants_report = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(
        provider == Provider::Nexus && url.fragment() == Some("report-abuse"),
    ));
    let blank = WebviewUrl::External("about:blank".parse().unwrap());
    let builder = WebviewBuilder::new(&id, blank)
        .focused(false)
        .data_directory(dir.clone())
        .incognito(mode.private);
    if let Some(filter)=browser_privacy::live_filter(label) {
        filter.store(mode.filter, std::sync::atomic::Ordering::Relaxed);
    }
    let builder =
        builder
            .on_document_title_changed(move |view, title| {
                if panel {return;}
                // Never display an address or a signed URL as a page title.
                if !title.contains("://") && !title.contains('?') && !title.starts_with("about:") {
                    let _ = view.emit_to(
                        "main",
                        "provider-tab-info",
                        serde_json::json!({
                            "id": view.label(), "title": title.chars().take(96).collect::<String>()
                        }),
                    );
                }
            })
            .on_page_load(move |view, payload| {
                if !panel && matches!(payload.event(),tauri::webview::PageLoadEvent::Finished) {
                    browser_privacy::apply_slots(&view,label);
                    let loaded_url = payload.url();
                    let on_nexus_mod_page =
                        label == "nexus" && loaded_url.path().contains("/mods/");
                    let expand_permissions = on_nexus_mod_page
                        && (loaded_url.fragment() == Some("permissions")
                            || wants_permissions
                                .swap(false, std::sync::atomic::Ordering::Relaxed));
                    let highlight_report = on_nexus_mod_page
                        && (loaded_url.fragment() == Some("report-abuse")
                            || wants_report
                                .swap(false, std::sync::atomic::Ordering::Relaxed));
                    if on_nexus_mod_page {
                        let _ = view.eval(
                            r#"(function(){
  if (!window.chrome || !window.chrome.webview || !window.chrome.webview.postMessage) return;
  function inferStatus(li, descText) {
    var cls = ((li.className || '') + ' ' + ((li.querySelector('svg,i,span') || {}).className || '')).toLowerCase();
    var svgHtml = (li.innerHTML || '').toLowerCase();
    if (cls.indexOf('perm-yes') >= 0 || cls.indexOf('permission-yes') >= 0 || svgHtml.indexOf('icon-perm-yes') >= 0 || svgHtml.indexOf('perm-yes') >= 0) return 'allowed';
    if (cls.indexOf('perm-maybe') >= 0 || cls.indexOf('permission-maybe') >= 0 || svgHtml.indexOf('icon-perm-maybe') >= 0 || svgHtml.indexOf('perm-maybe') >= 0) return 'ask';
    if (cls.indexOf('perm-no') >= 0 || cls.indexOf('permission-no') >= 0 || svgHtml.indexOf('icon-perm-no') >= 0 || svgHtml.indexOf('perm-no') >= 0) return 'denied';
    var d = (descText || '').toLowerCase();
    if (d.indexOf('not allowed') >= 0 || d.indexOf('under any circumstances') >= 0) return 'denied';
    if (d.indexOf('must get permission') >= 0 || d.indexOf('must ask me') >= 0 || d.indexOf('ask me before') >= 0 || d.indexOf('some assets in this file belong') >= 0) return 'ask';
    if (d.indexOf('are allowed') >= 0 || d.indexOf('belong to the author') >= 0 || d.indexOf('free-to-use') >= 0 || d.indexOf('without asking') >= 0) return 'allowed';
    return 'info';
  }
  function extractAndPost() {
    try {
      var dts = document.querySelectorAll('dl.accordion dt, dt, button, summary');
      var permPanel = null;
      var aiPanel = null;
      for (var i = 0; i < dts.length; i++) {
        var t = (dts[i].textContent || '').replace(/\s+/g, ' ').trim();
        if (!permPanel && /^permissions\s*(?:&|and)\s*credits$/i.test(t)) {
          permPanel = dts[i].nextElementSibling;
        } else if (!aiPanel && /^ai\s*disclosure$/i.test(t)) {
          aiPanel = dts[i].nextElementSibling;
        }
      }
      if (!permPanel) return false;
      var items = [];
      var lis = permPanel.querySelectorAll('ul.permissions li, .permissions-list li, li');
      for (var j = 0; j < lis.length; j++) {
        var li = lis[j];
        var titleEl = li.querySelector('.permission-title, strong, b, h4, h5, p:first-child');
        var descEl = li.querySelector('.permission-desc, p:nth-of-type(2), span');
        var title = titleEl ? (titleEl.textContent || '').replace(/\s+/g, ' ').trim() : '';
        var desc = descEl && descEl !== titleEl ? (descEl.textContent || '').replace(/\s+/g, ' ').trim() : '';
        if (!desc) {
          var full = (li.textContent || '').replace(/\s+/g, ' ').trim();
          if (title && full.length > title.length) desc = full.slice(title.length).trim();
        }
        if (title && /permission|asset|fork|ai modification|other user/i.test(title)) {
          items.push({ title: title, status: inferStatus(li, desc), description: desc });
        }
      }
      var authorNotes = '';
      var fileCredits = '';
      var donationPoints = '';
      var heads = permPanel.querySelectorAll('h3, h4, dt, strong, .permission-subtitle');
      for (var k = 0; k < heads.length; k++) {
        var hText = (heads[k].textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
        var sib = heads[k].nextElementSibling;
        var val = sib ? (sib.innerText || sib.textContent || '').trim() : '';
        if (hText === 'author notes' && val && !authorNotes) authorNotes = val;
        if (hText === 'file credits' && val && !fileCredits) fileCredits = val;
        if (hText.indexOf('donation points') >= 0 && val && !donationPoints) donationPoints = val;
      }
      var aiDisclosure = aiPanel ? (aiPanel.innerText || aiPanel.textContent || '').trim() : '';

      // Also capture Nexus mod tab counters (Posts/Forum, Bugs, Images, Videos) and any pinned sticky posts
      function findTabLink(tabKey) {
        var links = document.querySelectorAll('ul.modtabs a, nav a, li[id^="mod-page-tab-"] a');
        for (var t = 0; t < links.length; t++) {
          var href = (links[t].getAttribute('href') || '').toLowerCase();
          var text = (links[t].textContent || '').replace(/\s+/g, ' ').trim();
          if (href.indexOf('tab=' + tabKey) >= 0 || new RegExp('^' + tabKey + '\\b', 'i').test(text)) {
            return links[t];
          }
        }
        return null;
      }
      function parseTabNum(tabKey) {
        var link = findTabLink(tabKey);
        if (!link) return null;
        var text = (link.textContent || '').replace(/\s+/g, ' ').trim();
        var m = text.match(/([\d,]+)\s*$/);
        if (m) {
          var n = parseInt(m[1].replace(/,/g, ''), 10);
          if (!isNaN(n)) return n;
        }
        return null;
      }
      var hasForumTab = !!findTabLink('forum');
      var hasPostsTab = !!findTabLink('posts');
      // If a user opened ?tab=posts on a mod that uses Nexus Forums (?tab=forum) instead,
      // automatically jump to the Forum tab so it doesn't silently fall back to Description.
      if (hasForumTab && !hasPostsTab && /[?&]tab=posts(?:&|$)/i.test(location.search || '') && !window.__syncRedirectedForum) {
        window.__syncRedirectedForum = true;
        var forumLink = findTabLink('forum');
        if (forumLink && forumLink.href) {
          location.replace(forumLink.href);
        }
      }
      var postsCount = parseTabNum('posts');
      if (postsCount === null) postsCount = parseTabNum('forum');
      var bugsCount = parseTabNum('bugs');
      var imagesCount = parseTabNum('images');
      var videosCount = parseTabNum('videos');

      var stickyPosts = [];
      var stickies = document.querySelectorAll('li.comment-sticky, .comment.sticky, [class*="sticky-post"]');
      for (var s = 0; s < stickies.length && stickyPosts.length < 3; s++) {
        var stEl = stickies[s];
        var authEl = stEl.querySelector('.comment-user a, .author, strong');
        var bodyEl = stEl.querySelector('.comment-content-text, .comment-content, p');
        var snippet = bodyEl ? (bodyEl.innerText || bodyEl.textContent || '').replace(/\s+/g, ' ').trim() : '';
        if (snippet) {
          stickyPosts.push({
            author: authEl ? (authEl.textContent || '').trim() : 'Author',
            snippet: snippet.slice(0, 420)
          });
        }
      }

      if (items.length > 0 || authorNotes || fileCredits || donationPoints || aiDisclosure || postsCount !== null || hasForumTab || bugsCount !== null || imagesCount !== null || videosCount !== null || stickyPosts.length > 0) {
        window.chrome.webview.postMessage(JSON.stringify({
          type: 'sync-nexus-permissions',
          items: items,
          authorNotes: authorNotes || null,
          fileCredits: fileCredits || null,
          donationPoints: donationPoints || null,
          aiDisclosure: aiDisclosure || null,
          postsCount: postsCount,
          hasForumTab: hasForumTab ? true : null,
          bugsCount: bugsCount,
          imagesCount: imagesCount,
          videosCount: videosCount,
          stickyPosts: stickyPosts
        }));
        return true;
      }
    } catch (e) {}
    return false;
  }
  if (!extractAndPost()) {
    setTimeout(extractAndPost, 600);
    setTimeout(extractAndPost, 1800);
  }
})();"#,
                        );
                    }
                    if highlight_report {
                        let _ = view.eval(
                            r#"(function(){
  function findReportBtn() {
    var nodes = document.querySelectorAll('a, button');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (/^report\s*abuse$/i.test(txt)) {
        try {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.style.outline = '3px solid #fb7185';
          el.style.outlineOffset = '3px';
          el.style.boxShadow = '0 0 0 6px rgba(244,63,94,0.32)';
          el.style.borderRadius = '6px';
        } catch(e) {}
        return true;
      }
    }
    return false;
  }
  if (!findReportBtn()) {
    setTimeout(findReportBtn, 500);
    setTimeout(findReportBtn, 1500);
    setTimeout(findReportBtn, 3000);
  }
})();"#,
                        );
                    }
                    if expand_permissions {
                        let _ = view.eval(
                            r#"(function(){
  function jump(){
    var selectors = [
      'div.accordionitems dl.accordion dt',
      'dl.accordion dt',
      'dt, button, h2, h3, summary, a'
    ];
    for (var s = 0; s < selectors.length; s++) {
      var nodes = document.querySelectorAll(selectors[s]);
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        var txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (/^permissions\s*(?:&|and)\s*credits$/i.test(txt)) {
          try {
            if (el.tagName === 'DT') {
              if (!el.classList.contains('accopen')) { el.click(); }
            } else if (el.getAttribute('aria-expanded') === 'false') {
              el.click();
            }
            el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          } catch(e) {}
          return true;
        }
      }
    }
    return false;
  }
  if (!jump()) {
    var done = false;
    var tryJump = function() {
      if (done) return;
      if (jump()) { done = true; if (obs) obs.disconnect(); }
    };
    var obs = typeof MutationObserver !== 'undefined' && document.body
      ? new MutationObserver(tryJump)
      : null;
    if (obs && document.body) {
      obs.observe(document.body, { childList: true, subtree: true });
      setTimeout(function() { if (obs) obs.disconnect(); }, 4500);
    }
    setTimeout(tryJump, 350);
    setTimeout(tryJump, 950);
    setTimeout(tryJump, 1800);
    setTimeout(tryJump, 3200);
  }
})();"#,
                        );
                    }
                }
                if let Some(host) = payload.url().host_str() {
                    let current_url = if panel {
                        payload.url().origin().ascii_serialization()
                    } else {
                        payload.url().as_str().to_owned()
                    };
                    let _ = view.emit_to("main", "provider-tab-info", serde_json::json!({
                    "id": view.label(), "host": if panel {payload.url().origin().ascii_serialization()} else {host.to_owned()},
                    "url": current_url,
                    "loading": matches!(payload.event(),tauri::webview::PageLoadEvent::Started)
                }));
                }
            })
            .on_navigation(move |url| {
                if panel {
                    return url.as_str()=="about:blank" || panel_navigation(&allowed,url);
                }
                url.as_str() == "about:blank" || provider.navigate(&navigation, url)
            })
            .on_new_window(move |url, _| {
                if panel {
                    if panel_navigation(&popup_origin,&url) {
                        if let Some(tab)=host.get_webview(&origin){ let _=tab.navigate(url); }
                    }
                    return NewWindowResponse::Deny;
                }
                if provider.navigate(&host, &url) {
                    if provider.page(&url)
                        && matches!(
                            url.host_str(),
                            Some("www.nexusmods.com" | "www.curseforge.com")
                        )
                        && !url.path().contains("/download")
                        && url.path().contains("runescapedragonwilds")
                        || (game_page(&url) && !url.path().contains("/download"))
                    {
                        open_popup(host.clone(), url, provider);
                    } else if let Some(window) = host.get_webview(&origin) {
                        let _ = window.navigate(url);
                    }
                }
                NewWindowResponse::Deny
            })
            .on_download(move |webview, event| {
                if panel {return false;}
                let Some(main) = webview.app_handle().get_window("main") else {
                    return false;
                };
                match event {
                    DownloadEvent::Requested { url, destination } => {
                        let state = webview.app_handle().state::<AppState>();
                        let Ok(settings) = state.get_settings() else { return false };
                        let staging = PathBuf::from(settings.staging_dir);
                        let root = staging.join("downloads").join(label);
                        if crate::server_install::guard(&staging, &root).is_err() || std::fs::create_dir_all(&root).is_err() {
                            let _ = main.emit_to("main", "provider-status", "Cannot write to the staging folder. Check Storage & backups.");
                            return false;
                        }
                        let Some(path) = destination_for(provider, &url, destination, &root) else {
                            let _ = main.emit_to("main",
                                "provider-status",
                                format!("Choose a save or ZIP, 7z or RAR archive from {name}."),
                            );
                            return false;
                        };
                        *destination = PathBuf::from(format!("{}.part", path.display()));
                        let Ok(mut transfers) = pending.lock() else { return false };
                        transfers.insert(destination.clone(), root);
                        let _ = main.emit_to("main", "provider-status", format!("Downloading from {name}…"));
                    }
                    DownloadEvent::Finished { path, success, .. } => {
                        match path.and_then(|p| {
                            let root = pending.lock().ok()?.remove(&p)?;
                            success.then(|| finish_download(&root, &p))
                        }) {
                            Some(Ok(path)) => {
                                let _ = main.emit_to("main", "provider-status", format!("{name} archive saved to Downloads."));
                                let _ = main.emit_to("main", "provider-archive", path);
                            }
                            Some(Err(err)) => { let _ = main.emit_to("main", "provider-status", err.to_string()); }
                            None => { let _ = main.emit_to("main", "provider-status", format!("The {name} download was cancelled or interrupted.")); }
                        }
                    }
                    _ => {}
                }
                true
            });
    // Child webviews paint above the shell. Keep them offscreen until the
    // trusted Mod Browser has measured its content area.
    let window = main
        .add_child(
            builder,
            LogicalPosition::new(-2000., -2000.),
            LogicalSize::new(2., 2.),
        )
        .map_err(fail)?;
    if let Err(error) = window.hide() {
        let _ = window.close();
        return Err(fail(error));
    }
    if let Err(error) = browser_privacy::configure(&window, dir, mode, false).await {
        let _ = window.close();
        return Err(error);
    }
    if provider == Provider::Nexus {
        let app_for_perms = app.clone();
        let data_dir_for_perms = state.data_dir.clone();
        browser_privacy::attach_nexus_message_listener(&window, move |source_url, payload| {
            if let Some(parsed) = parse_captured_nexus_permissions(&source_url, &payload) {
                let merged = save_nexus_perms_cache_entry(&data_dir_for_perms, &parsed);
                let _ = app_for_perms.emit_to("main", "nexus-permissions-captured", &merged);
            }
        });
    }
    let opened = serde_json::json!({
        "id": id, "provider": label, "host": initial_host,
        "url": if panel { initial_host.clone() } else { url.as_str().to_owned() },
        "filter": mode.filter, "private": mode.private, "webkitgtk":cfg!(target_os="linux")
    });
    if let Err(error) = window
        .navigate(url)
        .and_then(|_| app.emit_to("main", "provider-tab-opened", opened))
    {
        let _ = window.close();
        return Err(fail(error));
    }
    Ok(())
}

fn open_popup(app: AppHandle, url: Url, provider: Provider) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        if let Err(error) = browse(app.clone(), &state, url.as_str(), provider).await {
            let _ = app.emit_to("main", "provider-status", error.to_string());
        }
    });
}

fn is_tab(id: &str) -> bool {
    ["www-nexus-", "www-curseforge-", "www-kofi-", "www-panel-"]
        .iter()
        .any(|prefix| {
            id.strip_prefix(prefix)
                .is_some_and(|s| uuid::Uuid::parse_str(s).is_ok())
        })
}

fn missing_tab() -> AppError {
    AppError::Config("This browser tab is closed.".into())
}

#[tauri::command]
pub async fn layout_provider_tab(
    app: AppHandle,
    id: Option<String>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> AppResult<()> {
    let _guard = browser_privacy::BROWSER_LOCK.lock().await;
    let fail = |err: tauri::Error| AppError::Other(err.to_string());
    for (key, view) in app.webviews() {
        if is_tab(&key) && id.as_ref() != Some(&key) {
            view.hide().map_err(fail)?;
        }
    }
    if let Some(id) = id {
        let view = app
            .get_webview(&id)
            .filter(|_| is_tab(&id))
            .ok_or_else(missing_tab)?;
        if ![x, y, width, height]
            .iter()
            .all(|v| v.is_finite() && (1.0..=32768.0).contains(v))
        {
            return view.hide().map_err(fail);
        }
        view.set_bounds(tauri::Rect {
            position: LogicalPosition::new(x, y).into(),
            size: LogicalSize::new(width, height).into(),
        })
        .map_err(fail)?;
        view.show().map_err(fail)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn provider_tab_action(app: AppHandle, id: String, action: String) -> AppResult<()> {
    let _guard = browser_privacy::BROWSER_LOCK.lock().await;
    let view = app
        .get_webview(&id)
        .filter(|_| is_tab(&id))
        .ok_or_else(missing_tab)?;
    match action.as_str() {
        "back" => view.eval("history.back()"),
        "forward" => view.eval("history.forward()"),
        "reload" => view.reload(),
        "close" => view.close(),
        _ => return Err(AppError::Config("Unknown browser action.".into())),
    }
    .map_err(|err| AppError::Other(err.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn server_panel_is_local_and_origin_bound() {
        let u = |s| Url::parse(s).unwrap();
        let panel = u("http://192.168.1.75:7778/server.html?token=synthetic");
        assert!(panel_url(&panel));
        assert!(panel_navigation(
            &panel.origin(),
            &u("http://192.168.1.75:7778/login")
        ));
        assert!(!panel_navigation(
            &panel.origin(),
            &u("http://192.168.1.75:7779/")
        ));
        assert!(!panel_navigation(
            &panel.origin(),
            &u("http://192.168.1.76:7778/")
        ));
        for link in [
            "https://host.local:8787/",
            "http://desktop:8080/",
            "http://127.0.0.1:5555/",
            "http://[::1]/",
        ] {
            assert!(panel_url(&u(link)));
        }
        for link in [
            "https://example.com",
            "http://192.168.1.3.example.com/",
            "http://8.8.8.8/",
            "file:///path",
            "http://a:b@10.0.0.3/",
            "https://tauri.localhost/",
            "javascript:alert(1)",
        ] {
            assert!(!panel_url(&u(link)));
        }
        assert!(!Provider::Panel.download(&panel));
        assert!(is_tab(&format!("www-panel-{}", uuid::Uuid::new_v4())));
    }

    #[test]
    fn only_provider_tabs_accept_browser_actions() {
        for id in [
            "main",
            "provider-clear",
            "www-nexus-main",
            "www-curseforge-",
        ] {
            assert!(!is_tab(id));
        }
        assert!(is_tab(&format!("www-nexus-{}", uuid::Uuid::new_v4())));
        assert!(is_tab(&format!("www-curseforge-{}", uuid::Uuid::new_v4())));
        assert!(is_tab(&format!("www-kofi-{}", uuid::Uuid::new_v4())));
    }

    #[test]
    fn kofi_routes_only_kofi_and_checkout_hosts_without_downloads() {
        let u = |s| Url::parse(s).unwrap();
        let page = u("https://ko-fi.com/jonesing4space");
        assert!(kofi_entry_url(&page));
        assert!(Provider::Kofi.page(&page));
        assert!(Provider::Kofi.page(&u("https://www.ko-fi.com/jonesing4space")));
        assert!(Provider::Kofi.page(&u("https://checkout.stripe.com/c/pay/cs_test")));
        assert!(!kofi_entry_url(&u("https://checkout.stripe.com/c/pay/cs_test")));
        assert!(!kofi_entry_url(&u("https://ko-fi.com.evil.example/jonesing4space")));
        assert!(!Provider::Kofi.page(&u("http://ko-fi.com/jonesing4space")));
        assert!(!Provider::Kofi.page(&u("https://example.com/")));
        assert!(!Provider::Kofi.download(&page));
    }

    #[test]
    fn parses_captured_nexus_permissions_only_from_valid_dragonwilds_mod_urls() {
        let payload = serde_json::json!({
            "type": "sync-nexus-permissions",
            "items": [
                { "title": "Upload permission", "status": "denied", "description": "You are not allowed to upload this file to other sites under any circumstances" },
                { "title": "Modification permission", "status": "ask", "description": "You must get permission from me before you are allowed to modify my files to improve it" },
                { "title": "Other user's assets", "status": "allowed", "description": "All the assets in this file belong to the author" }
            ],
            "authorNotes": "Please ask before re-uploading.",
            "fileCredits": "Inspired by Sim Settlements.",
            "donationPoints": "This mod is opted-in to receive Donation Points",
            "aiDisclosure": "No AI used.",
            "postsCount": 42,
            "bugsCount": 3,
            "imagesCount": 18,
            "videosCount": 2,
            "stickyPosts": [{ "author": "Author", "snippet": "Read the FAQ before posting!" }]
        }).to_string();

        let parsed = parse_captured_nexus_permissions(
            "https://www.nexusmods.com/runescapedragonwilds/mods/1042?tab=description#permissions",
            &payload,
        )
        .unwrap();
        assert_eq!(parsed.mod_id, 1042);
        assert_eq!(parsed.items.len(), 3);
        assert_eq!(parsed.items[0].status, "denied");
        assert_eq!(parsed.items[1].status, "ask");
        assert_eq!(parsed.items[2].status, "allowed");
        assert_eq!(parsed.file_credits.as_deref(), Some("Inspired by Sim Settlements."));
        assert_eq!(parsed.posts_count, Some(42));
        assert_eq!(parsed.bugs_count, Some(3));
        assert_eq!(parsed.sticky_posts.len(), 1);

        // Reject spoofed hosts or non-Dragonwilds URLs
        assert!(parse_captured_nexus_permissions("https://evil.example.com/runescapedragonwilds/mods/1042", &payload).is_none());
        assert!(parse_captured_nexus_permissions("https://www.nexusmods.com/skyrimspecialedition/mods/1042", &payload).is_none());
    }

    #[test]
    fn account_pages_are_provider_bound_and_cannot_supply_archives() {
        for (provider, page) in [
            (Provider::Nexus, "https://users.nexusmods.com/login"),
            (Provider::Nexus, "https://auth.nexusmods.com/"),
            (Provider::CurseForge, "https://accounts.overwolf.com/"),
            (Provider::CurseForge, "https://www.curseforge.com/api/auth/callback"),
            (Provider::CurseForge, "https://www.curseforge.com/"),
        ] {
            let url = Url::parse(page).unwrap();
            assert!(provider.page(&url));
            assert!(!provider.download(&url));
            assert_ne!(Provider::Nexus.page(&url), Provider::CurseForge.page(&url));
        }
        for page in [
            "https://accounts.overwolf.com.example.org/",
            "https://www.curseforge.com:9000/login",
            "https://www.curseforge.com@other.test/login",
            "http://users.nexusmods.com/login",
            "https://unrelated.nexusmods.com/login",
        ] {
            let url = Url::parse(page).unwrap();
            for provider in [Provider::Nexus, Provider::CurseForge] {
                assert!(!provider.page(&url) && !provider.download(&url));
            }
        }
    }

    #[test]
    fn nexus_links_keep_their_provider_and_game() {
        let url = |s| Url::parse(s).unwrap();
        let project = url("https://www.nexusmods.com/runescapedragonwilds/mods/1092");
        assert!(Provider::Nexus.page(&project));
        assert!(!Provider::CurseForge.page(&project));
        let permissions = url(
            "https://www.nexusmods.com/runescapedragonwilds/mods/643?tab=description#permissions",
        );
        assert!(Provider::Nexus.page(&permissions));
        assert_eq!(permissions.fragment(), Some("permissions"));
        assert!(!Provider::Nexus.page(&url(
            "https://help.nexusmods.com/article/28-file-submission-guidelines"
        )));
        assert!(Provider::Nexus.page(&url("https://users.nexusmods.com/login")));
        assert!(!Provider::Nexus.page(&url("https://www.nexusmods.com.example.org/")));
        assert!(!Provider::Nexus.page(&url("http://www.nexusmods.com/")));
        assert!(dragonwilds_download(&url(
            "nxm://runescapedragonwilds/mods/1092/files/12?expires=100"
        )));
        assert!(!dragonwilds_download(&url(
            "nxm://othergame/mods/1092/files/12"
        )));
        assert!(!dragonwilds_download(&url(
            "nxm://runescapedragonwilds/mods/1092/files/0"
        )));
        let cdn = url("https://premium-files.nexus-cdn.com/files/123.zip");
        assert!(destination_for(
            Provider::Nexus,
            &cdn,
            Path::new("mod.zip"),
            Path::new("test")
        )
        .is_some());
        assert!(destination_for(
            Provider::Nexus,
            &cdn,
            Path::new("setup.exe"),
            Path::new("test")
        )
        .is_none());
        assert!(!Provider::Nexus.download(&url("https://example.com/mod.zip")));
    }

    #[test]
    fn only_completed_archives_reach_downloads_and_keep_original_names() {
        let tmp = tempfile::tempdir().unwrap();
        for provider in [Provider::Nexus, Provider::CurseForge] {
            let dir = tmp.path().join(provider.label());
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("untracked.zip"), b"skip").unwrap();
            for _ in 0..2 {
                let path = dir.join(format!("{}-Toolkit.7z.part", uuid::Uuid::new_v4()));
                let count = downloads(tmp.path()).unwrap().len();
                std::fs::write(&path, b"archive").unwrap();
                assert_eq!(downloads(tmp.path()).unwrap().len(), count);
                assert!(finish_download(tmp.path(), &path).is_err());
                let output = finish_download(&dir, &path).unwrap();
                assert_eq!(web_filename(&output), Some("Toolkit.7z"));
                assert!(finish_download(&dir, &path).is_err());
            }
        }
        let rows = downloads(tmp.path()).unwrap();
        assert_eq!(rows.len(), 4);
        assert!(rows.iter().all(|row| row.size == 7 && row.name == "Toolkit.7z"));
    }

    #[test]
    fn web_downloads_stay_in_staging_and_require_a_supported_file() {
        let page = Url::parse(
            "https://www.curseforge.com/runescape-dragonwilds/ue4ss-mods/runeschema/download/12",
        )
        .unwrap();
        assert!(game_page(&page));
        assert!(download_route(
            &Url::parse("https://www.curseforge.com/api/v1/mods/1700528/files/9455223/download")
                .unwrap()
        ));
        assert!(!download_route(
            &Url::parse("https://www.curseforge.com/api/v1/mods/1700528/files/9455223/delete")
                .unwrap()
        ));
        assert!(!game_page(
            &Url::parse("https://www.curseforge.com/runescape-dragonwilds-fake").unwrap()
        ));
        let root = Path::new("staging");
        let cdn = Url::parse("https://edge.forgecdn.net/files/10/mod.zip").unwrap();
        for name in ["World.sav","Character.json","Slot.wgs"] {
            let file=destination_for(Provider::CurseForge,&cdn,Path::new(name),root).unwrap();
            assert_eq!(web_filename(&file),Some(name));
        }
        assert_eq!(
            destination_for(Provider::CurseForge, &cdn, Path::new("../mod.zip"), root)
                .unwrap()
                .parent(),
            Some(root)
        );
        assert!(
            destination_for(Provider::CurseForge, &cdn, Path::new("launcher.exe"), root).is_none()
        );
        assert!(destination_for(
            Provider::CurseForge,
            &Url::parse("https://example.com/").unwrap(),
            Path::new("mod.zip"),
            root
        )
        .is_none());
    }
}
