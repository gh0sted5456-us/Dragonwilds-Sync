use crate::curseforge;
use crate::error::{AppError, AppResult};
use crate::nexus::{self, NexusModCard};
use crate::{host_rules, sync_service, AppState};
use chrono::{DateTime, Utc};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

pub const STEAM_APP_ID: u32 = 1374490;
pub const DISCORD_INVITE_CODE: &str = "bQrVAbA7UC";
pub const DISCORD_INVITE_URL: &str = "https://discord.gg/bQrVAbA7UC";
pub const DISCORD_DEFAULT_NAME: &str = "Dragonwilds Creative and Sharing Hub";
pub const GITHUB_REPO: &str = "gh0sted5456-us/Dragonwilds-Sync";
pub const CACHE_TTL_SECS: u64 = 300; // 5 minutes

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamNewsItem {
    pub gid: String,
    pub title: String,
    pub url: String,
    pub author: String,
    pub summary: String,
    pub feed_label: String,
    pub feed_name: String,
    pub is_official: bool,
    pub published_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LauncherReleaseItem {
    pub tag: String,
    pub title: String,
    pub summary: String,
    pub url: String,
    pub published_at: String,
    pub prerelease: bool,
    pub kind: String, // "release" | "commit"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordActiveMember {
    pub id: String,
    pub name: String,
    pub avatar: Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordCommunityInfo {
    pub invite_url: String,
    pub guild_id: Option<String>,
    pub guild_name: String,
    #[serde(default)]
    pub guild_description: Option<String>,
    pub guild_icon: Option<String>,
    pub online_count: u64,
    pub member_count: u64,
    pub widget_enabled: bool,
    pub active_members: Vec<DiscordActiveMember>,
    pub live: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityNoteItem {
    pub id: String,
    /// "server_live" | "server_lan" | "server_local" | "discord" | "feed"
    pub source: String,
    pub server_name: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub world_name: Option<String>,
    #[serde(default)]
    pub game_mode: Option<String>,
    #[serde(default)]
    pub mod_count: Option<usize>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    pub published_at: String,
    #[serde(default)]
    pub rules: Vec<String>,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityNoteFeed {
    pub id: String,
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeDashboardData {
    pub fetched_at: String,
    pub current_version: String,
    pub latest_release_tag: Option<String>,
    pub update_available: bool,
    pub steam_news: Vec<SteamNewsItem>,
    pub launcher_updates: Vec<LauncherReleaseItem>,
    pub mod_updates: Vec<NexusModCard>,
    #[serde(default)]
    pub top_mods: Vec<NexusModCard>,
    pub discord: DiscordCommunityInfo,
    pub curseforge_connected: bool,
}

struct CachedDashboard {
    at: Instant,
    data: HomeDashboardData,
}

static DASHBOARD_CACHE: OnceLock<Mutex<Option<CachedDashboard>>> = OnceLock::new();

fn build_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(9))
        .user_agent(concat!("Dragonwilds-Sync/", env!("CARGO_PKG_VERSION"), " (Windows; Tauri)"))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

/// Cleans Steam BBCode / basic HTML markup into crisp plain-text summaries.
pub fn clean_news_text(raw: &str, max_chars: usize) -> String {
    let bb_img = Regex::new(r"(?is)\[img\][^\[]*\[/img\]").unwrap();
    let bb_url = Regex::new(r"(?is)\[url=[^\]]*\](.*?)\[/url\]").unwrap();
    let bb_tag = Regex::new(r"(?is)\[/?[a-z0-9*=_:\-#]+(?:=[^\]]*)?\]").unwrap();
    let html_tag = Regex::new(r"(?is)<[^>]+>").unwrap();
    let ws = Regex::new(r"\s+").unwrap();

    let s = bb_img.replace_all(raw, " ");
    let s = bb_url.replace_all(&s, "$1");
    let s = bb_tag.replace_all(&s, " ");
    let s = html_tag.replace_all(&s, " ");
    let s = s
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("{STEAM_CLAN_IMAGE}", "");
    let cleaned = ws.replace_all(s.trim(), " ").to_string();

    if cleaned.chars().count() <= max_chars {
        cleaned
    } else {
        let mut out: String = cleaned.chars().take(max_chars).collect();
        if let Some(pos) = out.rfind(' ') {
            if pos > max_chars / 2 {
                out.truncate(pos);
            }
        }
        format!("{}…", out.trim_end_matches(|c: char| c.is_whitespace() || c == ','))
    }
}

fn unix_to_iso(ts: i64) -> String {
    DateTime::<Utc>::from_timestamp(ts, 0)
        .map(|dt| dt.to_rfc3339())
        .unwrap_or_default()
}

pub fn parse_steam_news_json(val: &serde_json::Value) -> Vec<SteamNewsItem> {
    let Some(arr) = val.pointer("/appnews/newsitems").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    let mut items: Vec<SteamNewsItem> = arr
        .iter()
        .filter_map(|item| {
            let title = item.get("title")?.as_str()?.trim().to_string();
            if title.is_empty() {
                return None;
            }
            let gid = item
                .get("gid")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let url = item
                .get("url")
                .and_then(|v| v.as_str())
                .unwrap_or("https://store.steampowered.com/news/app/1374490")
                .to_string();
            let author = item
                .get("author")
                .and_then(|v| v.as_str())
                .unwrap_or("Jagex")
                .trim()
                .to_string();
            let raw_contents = item
                .get("contents")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let summary = clean_news_text(raw_contents, 240);
            let feed_label = item
                .get("feedlabel")
                .and_then(|v| v.as_str())
                .unwrap_or("Steam News")
                .to_string();
            let feed_name = item
                .get("feedname")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let feed_type = item.get("feed_type").and_then(|v| v.as_i64()).unwrap_or(0);
            let is_official = feed_name == "steam_community_announcements" || feed_type == 1;
            let date = item.get("date").and_then(|v| v.as_i64()).unwrap_or(0);

            Some(SteamNewsItem {
                gid,
                title,
                url,
                author: if author.is_empty() {
                    "Jagex".into()
                } else {
                    author
                },
                summary,
                feed_label,
                feed_name,
                is_official,
                published_at: unix_to_iso(date),
            })
        })
        .collect();

    // Prioritize official Steam Community Announcements / Patch Notes, newest first
    items.sort_by(|a, b| {
        b.is_official
            .cmp(&a.is_official)
            .then_with(|| b.published_at.cmp(&a.published_at))
    });
    items.truncate(6);
    items
}

async fn fetch_steam_news(client: &reqwest::Client) -> Vec<SteamNewsItem> {
    let url = format!(
        "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid={STEAM_APP_ID}&count=14&maxlength=600&format=json"
    );
    let Ok(resp) = client.get(&url).send().await else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(json) = resp.json::<serde_json::Value>().await else {
        return Vec::new();
    };
    parse_steam_news_json(&json)
}

/// Parses numeric semver tuple `(major, minor, patch)` from tags like `"v0.3.1-beta"` or `"0.2.0"`.
pub fn parse_semver_tuple(tag: &str) -> Option<(u64, u64, u64)> {
    let stripped = tag.trim().trim_start_matches(['v', 'V']);
    let core = stripped.split(['-', '+']).next().unwrap_or(stripped);
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub fn is_newer_version(latest_tag: &str, current_version: &str) -> bool {
    match (
        parse_semver_tuple(latest_tag),
        parse_semver_tuple(current_version),
    ) {
        (Some(latest), Some(cur)) => latest > cur,
        _ => false,
    }
}

pub fn parse_github_releases_json(val: &serde_json::Value) -> Vec<LauncherReleaseItem> {
    let Some(arr) = val.as_array() else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|rel| {
            let tag = rel.get("tag_name")?.as_str()?.trim().to_string();
            if tag.is_empty() {
                return None;
            }
            let title = rel
                .get("name")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&tag)
                .to_string();
            let body = rel.get("body").and_then(|v| v.as_str()).unwrap_or("");
            let summary = clean_news_text(body, 220);
            let url = rel
                .get("html_url")
                .and_then(|v| v.as_str())
                .unwrap_or("https://github.com/gh0sted5456-us/Dragonwilds-Sync/releases")
                .to_string();
            let published_at = rel
                .get("published_at")
                .or_else(|| rel.get("created_at"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let prerelease = rel
                .get("prerelease")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

            Some(LauncherReleaseItem {
                tag,
                title,
                summary: if summary.is_empty() {
                    "View full release changelog and installers on GitHub.".into()
                } else {
                    summary
                },
                url,
                published_at,
                prerelease,
                kind: "release".into(),
            })
        })
        .take(5)
        .collect()
}

async fn fetch_launcher_updates(client: &reqwest::Client) -> Vec<LauncherReleaseItem> {
    let rel_url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases?per_page=5");
    if let Ok(resp) = client
        .get(&rel_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                let releases = parse_github_releases_json(&json);
                if !releases.is_empty() {
                    return releases;
                }
            }
        }
    }

    // Graceful fallback: show recent repo commits if no formal GitHub releases exist yet
    let commits_url = format!("https://api.github.com/repos/{GITHUB_REPO}/commits?per_page=5");
    let Ok(resp) = client
        .get(&commits_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(json) = resp.json::<serde_json::Value>().await else {
        return Vec::new();
    };
    let Some(arr) = json.as_array() else {
        return Vec::new();
    };

    arr.iter()
        .filter_map(|c| {
            let sha = c.get("sha")?.as_str()?;
            let short_sha: String = sha.chars().take(7).collect();
            let msg = c.pointer("/commit/message").and_then(|v| v.as_str())?;
            let mut lines = msg.lines();
            let title = lines.next().unwrap_or("Update").trim().to_string();
            let rest: String = lines.collect::<Vec<_>>().join(" ");
            let summary = clean_news_text(&rest, 180);
            let url = c
                .get("html_url")
                .and_then(|v| v.as_str())
                .unwrap_or("https://github.com/gh0sted5456-us/Dragonwilds-Sync")
                .to_string();
            let published_at = c
                .pointer("/commit/author/date")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            Some(LauncherReleaseItem {
                tag: short_sha,
                title,
                summary,
                url,
                published_at,
                prerelease: false,
                kind: "commit".into(),
            })
        })
        .take(5)
        .collect()
}

pub fn parse_discord_invite_json(
    invite: &serde_json::Value,
    widget: Option<&serde_json::Value>,
) -> DiscordCommunityInfo {
    let guild_id = invite
        .pointer("/guild/id")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let guild_name = invite
        .pointer("/guild/name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DISCORD_DEFAULT_NAME)
        .to_string();
    let guild_description = invite
        .pointer("/guild/description")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let guild_icon = match (
        guild_id.as_deref(),
        invite.pointer("/guild/icon").and_then(|v| v.as_str()),
    ) {
        (Some(gid), Some(icon)) if !gid.is_empty() && !icon.is_empty() => {
            Some(format!("https://cdn.discordapp.com/icons/{gid}/{icon}.png?size=128"))
        }
        _ => None,
    };

    let active_members: Vec<DiscordActiveMember> = widget
        .and_then(|w| w.get("members"))
        .and_then(|m| m.as_array())
        .map(|arr| {
            arr.iter()
                .take(8)
                .map(|m| {
                    let id = m
                        .get("id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let name = m
                        .get("nick")
                        .or_else(|| m.get("username"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("Member")
                        .chars()
                        .take(40)
                        .collect();
                    let avatar = m
                        .get("avatar_url")
                        .and_then(|v| v.as_str())
                        .map(str::to_string);
                    let status = m
                        .get("status")
                        .and_then(|v| v.as_str())
                        .map(str::to_string);
                    DiscordActiveMember {
                        id,
                        name,
                        avatar,
                        status,
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    let online_count = invite
        .get("approximate_presence_count")
        .and_then(|v| v.as_u64())
        .unwrap_or(active_members.len() as u64);
    let member_count = invite
        .get("approximate_member_count")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    DiscordCommunityInfo {
        invite_url: DISCORD_INVITE_URL.into(),
        guild_id,
        guild_name,
        guild_description,
        guild_icon,
        online_count,
        member_count,
        widget_enabled: widget.is_some(),
        active_members,
        live: true,
    }
}

fn default_discord_info() -> DiscordCommunityInfo {
    DiscordCommunityInfo {
        invite_url: DISCORD_INVITE_URL.into(),
        guild_id: None,
        guild_name: DISCORD_DEFAULT_NAME.into(),
        guild_description: None,
        guild_icon: None,
        online_count: 0,
        member_count: 0,
        widget_enabled: false,
        active_members: Vec::new(),
        live: false,
    }
}

async fn fetch_discord_community(client: &reqwest::Client) -> DiscordCommunityInfo {
    let invite_url = format!(
        "https://discord.com/api/v10/invites/{DISCORD_INVITE_CODE}?with_counts=true&with_expiration=true"
    );
    let Ok(resp) = client.get(&invite_url).send().await else {
        return default_discord_info();
    };
    if !resp.status().is_success() {
        return default_discord_info();
    }
    let Ok(invite_json) = resp.json::<serde_json::Value>().await else {
        return default_discord_info();
    };

    let mut widget_json = None;
    if let Some(gid) = invite_json.pointer("/guild/id").and_then(|v| v.as_str()) {
        if !gid.is_empty() {
            let widget_url = format!("https://discord.com/api/guilds/{gid}/widget.json");
            if let Ok(w_resp) = client.get(&widget_url).send().await {
                if w_resp.status().is_success() {
                    widget_json = w_resp.json::<serde_json::Value>().await.ok();
                }
            }
        }
    }

    parse_discord_invite_json(&invite_json, widget_json.as_ref())
}

fn combined_total_downloads(card: &NexusModCard) -> i64 {
    if card.mod_id < 0 {
        card.curseforge_downloads.unwrap_or(card.downloads)
    } else {
        card.downloads + card.curseforge_downloads.unwrap_or(0)
    }
}

async fn fetch_mod_news() -> Vec<NexusModCard> {
    let (nx_res, cf_res) = tokio::join!(
        nexus::search_nexus_mods("", "all", "updated", 1),
        curseforge::search_curseforge_mods("", "updated", 1)
    );
    let nx_cards = nx_res.unwrap_or_default();
    let cf_cards = cf_res.unwrap_or_default();
    let mut merged =
        curseforge::merge_nexus_and_curseforge_sorted(nx_cards, cf_cards, "all", "updated");
    merged.truncate(8);
    merged
}

async fn fetch_top_mods() -> Vec<NexusModCard> {
    let (nx_res, cf_res) = tokio::join!(
        nexus::search_nexus_mods("", "all", "downloads", 1),
        curseforge::search_curseforge_mods("", "downloads", 1)
    );
    let nx_cards = nx_res.unwrap_or_default();
    let cf_cards = cf_res.unwrap_or_default();
    let mut merged = curseforge::merge_nexus_and_curseforge(nx_cards, cf_cards, "all");
    merged.sort_by(|a, b| {
        combined_total_downloads(b)
            .cmp(&combined_total_downloads(a))
            .then_with(|| b.endorsements.cmp(&a.endorsements))
    });
    merged.truncate(10);
    merged
}

/// Fetches the aggregated Home Dashboard payload (Steam patch notes, launcher updates,
/// Nexus/CurseForge fresh mod highlights, Top 10 popular mods, and RSDW Modding Community Discord live counts).
/// Results are cached in memory for 5 minutes unless `force_refresh` is true.
pub async fn get_home_dashboard(force_refresh: bool) -> AppResult<HomeDashboardData> {
    let lock = DASHBOARD_CACHE.get_or_init(|| Mutex::new(None));
    if !force_refresh {
        let guard = lock.lock().await;
        if let Some(cached) = guard.as_ref() {
            if cached.at.elapsed() < Duration::from_secs(CACHE_TTL_SECS) {
                return Ok(cached.data.clone());
            }
        }
    }

    let client = build_http_client();
    let (steam_news, launcher_updates, discord, mod_updates, top_mods) = tokio::join!(
        fetch_steam_news(&client),
        fetch_launcher_updates(&client),
        fetch_discord_community(&client),
        fetch_mod_news(),
        fetch_top_mods()
    );

    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let latest_release_tag = launcher_updates
        .iter()
        .find(|r| r.kind == "release" && !r.prerelease)
        .map(|r| r.tag.clone());
    let update_available = latest_release_tag
        .as_deref()
        .map(|tag| is_newer_version(tag, &current_version))
        .unwrap_or(false);

    let data = HomeDashboardData {
        fetched_at: Utc::now().to_rfc3339(),
        current_version,
        latest_release_tag,
        update_available,
        steam_news,
        launcher_updates,
        mod_updates,
        top_mods,
        discord,
        curseforge_connected: curseforge::get_curseforge_api_key().is_some(),
    };

    let mut guard = lock.lock().await;
    *guard = Some(CachedDashboard {
        at: Instant::now(),
        data: data.clone(),
    });

    Ok(data)
}

const COMMUNITY_FEEDS_KEY: &str = "community_note_feeds";
const MAX_COMMUNITY_FEEDS: usize = 8;
const MAX_FEED_BYTES: usize = 256 * 1024;

pub fn load_community_note_feeds(state: &AppState) -> AppResult<Vec<CommunityNoteFeed>> {
    let raw = state.db.get_setting(COMMUNITY_FEEDS_KEY)?;
    let Some(text) = raw else {
        return Ok(Vec::new());
    };
    Ok(serde_json::from_str::<Vec<CommunityNoteFeed>>(&text).unwrap_or_default())
}

pub fn store_community_note_feeds(
    state: &AppState,
    feeds: Vec<CommunityNoteFeed>,
) -> AppResult<Vec<CommunityNoteFeed>> {
    if feeds.len() > MAX_COMMUNITY_FEEDS {
        return Err(AppError::Config(format!(
            "You can subscribe to up to {MAX_COMMUNITY_FEEDS} community note feeds."
        )));
    }
    let mut cleaned = Vec::with_capacity(feeds.len());
    let mut seen = HashSet::new();
    for f in feeds {
        let url_str = f.url.trim();
        let parsed = url::Url::parse(url_str).map_err(|_| {
            AppError::Config("Enter a valid public HTTPS URL for the community notes feed.".into())
        })?;
        if parsed.scheme() != "https"
            || parsed.host().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
        {
            return Err(AppError::Config(
                "Community note feeds must use a public HTTPS URL without credentials.".into(),
            ));
        }
        let href = parsed.to_string();
        if !seen.insert(href.to_lowercase()) {
            continue;
        }
        let label = f.label.trim();
        let final_label = if label.is_empty() {
            parsed.host_str().unwrap_or("Server Feed").to_owned()
        } else {
            label.chars().take(80).collect()
        };
        let id = if f.id.trim().is_empty() {
            uuid::Uuid::new_v4().to_string()
        } else {
            f.id.trim().chars().take(64).collect()
        };
        cleaned.push(CommunityNoteFeed {
            id,
            label: final_label,
            url: href,
        });
    }
    state
        .db
        .set_setting(COMMUNITY_FEEDS_KEY, &serde_json::to_string(&cleaned)?)?;
    Ok(cleaned)
}

fn note_from_listing(
    listing: &sync_service::PublicWorldListing,
    source: &str,
    endpoint: Option<String>,
) -> Option<CommunityNoteItem> {
    let notes = listing.card.community_notes.trim();
    let about = listing.card.about.trim();
    let body = if !notes.is_empty() && !about.is_empty() && notes != about {
        format!("{about}\n\n{notes}")
    } else if !notes.is_empty() {
        notes.to_owned()
    } else if !about.is_empty() {
        about.to_owned()
    } else {
        return None;
    };
    let world_name = (!listing.card.active_world.trim().is_empty())
        .then(|| listing.card.active_world.clone());
    let game_mode = (!listing.card.game_mode.trim().is_empty())
        .then(|| listing.card.game_mode.clone());
    let url = (!listing.card.community.trim().is_empty()).then(|| listing.card.community.clone());
    let title = if !notes.is_empty() {
        "Server Community Notes".to_owned()
    } else {
        "Server Notice".to_owned()
    };
    Some(CommunityNoteItem {
        id: format!("{source}:{}", listing.world_id),
        source: source.to_owned(),
        server_name: listing.name.clone(),
        title,
        body,
        world_name,
        game_mode,
        mod_count: Some(listing.mod_count),
        endpoint,
        url,
        published_at: listing.card.notes_updated_at.clone(),
        rules: listing.card.rules.clone(),
        pinned: !notes.is_empty(),
    })
}

pub fn parse_community_feed_payload(
    feed: &CommunityNoteFeed,
    raw: &str,
) -> Vec<CommunityNoteItem> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    // 1. JSON format: either { "notes": [...] } / { "announcements": [...] } / [...] or single note object
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
            let arr_opt = val
                .as_array()
                .or_else(|| val.get("notes").and_then(|v| v.as_array()))
                .or_else(|| val.get("announcements").and_then(|v| v.as_array()))
                .or_else(|| val.get("items").and_then(|v| v.as_array()));
            let default_server = val
                .get("server")
                .or_else(|| val.get("serverName"))
                .or_else(|| val.get("name"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&feed.label);
            let mut out = Vec::new();
            let iter_items: Vec<&serde_json::Value> = match arr_opt {
                Some(arr) => arr.iter().take(6).collect(),
                None => vec![&val],
            };
            for (idx, item) in iter_items.into_iter().enumerate() {
                let body = item
                    .get("body")
                    .or_else(|| item.get("content"))
                    .or_else(|| item.get("notes"))
                    .or_else(|| item.get("message"))
                    .or_else(|| item.get("description"))
                    .and_then(|v| v.as_str())
                    .map(|s| clean_news_text(s, 900))
                    .unwrap_or_default();
                if body.is_empty() {
                    continue;
                }
                let title = item
                    .get("title")
                    .or_else(|| item.get("heading"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Community Note")
                    .to_owned();
                let server = item
                    .get("server")
                    .or_else(|| item.get("serverName"))
                    .or_else(|| item.get("author"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(default_server)
                    .to_owned();
                let url = item
                    .get("url")
                    .or_else(|| item.get("link"))
                    .and_then(|v| v.as_str())
                    .filter(|s| s.starts_with("https://"))
                    .map(str::to_owned)
                    .or_else(|| Some(feed.url.clone()));
                let published_at = item
                    .get("publishedAt")
                    .or_else(|| item.get("updatedAt"))
                    .or_else(|| item.get("date"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_owned();
                let pinned = item.get("pinned").and_then(|v| v.as_bool()).unwrap_or(false);
                out.push(CommunityNoteItem {
                    id: format!("feed:{}:{idx}", feed.id),
                    source: "feed".into(),
                    server_name: server,
                    title,
                    body,
                    world_name: None,
                    game_mode: None,
                    mod_count: None,
                    endpoint: None,
                    url,
                    published_at,
                    rules: Vec::new(),
                    pinned,
                });
            }
            if !out.is_empty() {
                return out;
            }
        }
    }

    // 2. RSS / Atom XML
    if trimmed.starts_with('<') && (trimmed.contains("<item") || trimmed.contains("<entry")) {
        let item_re = Regex::new(r"(?is)<(?:item|entry)\b[^>]*>(.*?)</(?:item|entry)>").unwrap();
        let title_re = Regex::new(r"(?is)<title[^>]*>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</title>").unwrap();
        let body_re = Regex::new(r"(?is)<(?:description|summary|content)[^>]*>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</(?:description|summary|content)>").unwrap();
        let link_re = Regex::new(r#"(?is)<link[^>]*href=["'](https://[^"']+)["']|<link[^>]*>(https://[^<]+)</link>"#).unwrap();
        let date_re = Regex::new(r"(?is)<(?:pubDate|updated|published)[^>]*>(.*?)</(?:pubDate|updated|published)>").unwrap();
        let mut out = Vec::new();
        for (idx, cap) in item_re.captures_iter(trimmed).take(5).enumerate() {
            let block = &cap[1];
            let title = title_re
                .captures(block)
                .and_then(|c| c.get(1))
                .map(|m| clean_news_text(m.as_str(), 120))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Announcement".into());
            let body = body_re
                .captures(block)
                .and_then(|c| c.get(1))
                .map(|m| clean_news_text(m.as_str(), 600))
                .unwrap_or_default();
            if body.is_empty() && title == "Announcement" {
                continue;
            }
            let url = link_re
                .captures(block)
                .and_then(|c| c.get(1).or_else(|| c.get(2)))
                .map(|m| m.as_str().trim().to_owned())
                .or_else(|| Some(feed.url.clone()));
            let published_at = date_re
                .captures(block)
                .and_then(|c| c.get(1))
                .map(|m| m.as_str().trim().to_owned())
                .unwrap_or_default();
            out.push(CommunityNoteItem {
                id: format!("feed:{}:{idx}", feed.id),
                source: "feed".into(),
                server_name: feed.label.clone(),
                title,
                body: if body.is_empty() { "Open feed for details.".into() } else { body },
                world_name: None,
                game_mode: None,
                mod_count: None,
                endpoint: None,
                url,
                published_at,
                rules: Vec::new(),
                pinned: false,
            });
        }
        if !out.is_empty() {
            return out;
        }
    }

    // 3. Plain Markdown / Text note file (e.g., raw GitHub community-notes.md)
    let mut lines = trimmed.lines().map(str::trim).filter(|l| !l.is_empty());
    let first = lines.next().unwrap_or("Community Notes");
    let (title, body_raw) = if let Some(h) = first.strip_prefix('#') {
        let heading = h.trim_start_matches('#').trim().to_owned();
        let rest: String = lines.collect::<Vec<_>>().join("\n");
        (
            if heading.is_empty() { "Community Notes".into() } else { heading },
            if rest.is_empty() { trimmed.to_owned() } else { rest },
        )
    } else {
        ("Community Notes".into(), trimmed.to_owned())
    };
    let body: String = body_raw.chars().take(1200).collect();
    vec![CommunityNoteItem {
        id: format!("feed:{}:0", feed.id),
        source: "feed".into(),
        server_name: feed.label.clone(),
        title,
        body,
        world_name: None,
        game_mode: None,
        mod_count: None,
        endpoint: None,
        url: Some(feed.url.clone()),
        published_at: String::new(),
        rules: Vec::new(),
        pinned: false,
    }]
}

async fn fetch_discord_community_notes(client: &reqwest::Client) -> Vec<CommunityNoteItem> {
    let invite_url = format!(
        "https://discord.com/api/v10/invites/{DISCORD_INVITE_CODE}?with_counts=true&with_expiration=true"
    );
    let Ok(resp) = client.get(&invite_url).send().await else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(invite) = resp.json::<serde_json::Value>().await else {
        return Vec::new();
    };
    let guild_name = invite
        .pointer("/guild/name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DISCORD_DEFAULT_NAME)
        .to_owned();
    let mut notes = Vec::new();

    if let Some(ev) = invite.get("guild_scheduled_event").filter(|v| v.is_object()) {
        if let Some(name) = ev.get("name").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
            let desc = ev
                .get("description")
                .and_then(|v| v.as_str())
                .map(|s| clean_news_text(s, 450))
                .unwrap_or_else(|| "Upcoming Discord community event.".into());
            let start = ev
                .get("scheduled_start_time")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            notes.push(CommunityNoteItem {
                id: format!("discord:event:{}", ev.get("id").and_then(|v| v.as_str()).unwrap_or("0")),
                source: "discord".into(),
                server_name: guild_name.clone(),
                title: format!("Event · {}", name.trim()),
                body: desc,
                world_name: None,
                game_mode: None,
                mod_count: None,
                endpoint: None,
                url: Some(DISCORD_INVITE_URL.into()),
                published_at: start,
                rules: Vec::new(),
                pinned: true,
            });
        }
    }

    if let Some(desc) = invite
        .pointer("/guild/description")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        notes.push(CommunityNoteItem {
            id: "discord:guild-desc".into(),
            source: "discord".into(),
            server_name: guild_name,
            title: "Community Server Notice".into(),
            body: desc.chars().take(600).collect(),
            world_name: None,
            game_mode: None,
            mod_count: None,
            endpoint: None,
            url: Some(DISCORD_INVITE_URL.into()),
            published_at: String::new(),
            rules: Vec::new(),
            pinned: false,
        });
    }

    notes
}

pub async fn fetch_community_notes(state: &AppState) -> Vec<CommunityNoteItem> {
    let client = build_http_client();
    let feeds = load_community_note_feeds(state).unwrap_or_default();
    let profiles = state.db.list_profiles().unwrap_or_default();
    let local_worlds = state.db.list_server_worlds().unwrap_or_default();

    // 1. Collect unique remote Sync endpoints from joined server profiles
    let mut remote_endpoints: Vec<String> = Vec::new();
    let mut seen_ep = HashSet::new();
    for p in &profiles {
        if let Some(ref ep) = p.sync_endpoint {
            let trimmed = ep.trim();
            if !trimmed.is_empty() && seen_ep.insert(trimmed.to_lowercase()) {
                remote_endpoints.push(trimmed.to_owned());
            }
        }
    }

    // 2. Local hosted server world notes
    let mut local_notes = Vec::new();
    let mut seen_worlds = HashSet::new();
    for w in &local_worlds {
        let card = host_rules::placard(&state.db, w);
        let c_notes = card.community_notes.trim();
        let about = card.about.trim();
        let body = if !c_notes.is_empty() {
            if !about.is_empty() && about != c_notes {
                format!("{about}\n\n{c_notes}")
            } else {
                c_notes.to_owned()
            }
        } else if !about.is_empty() {
            about.to_owned()
        } else {
            continue;
        };
        seen_worlds.insert(w.id.clone());
        local_notes.push(CommunityNoteItem {
            id: format!("server_local:{}", w.id),
            source: "server_local".into(),
            server_name: w.name.clone(),
            title: if !c_notes.is_empty() {
                "Hosted Server Community Notes".into()
            } else {
                "Hosted Server Notice".into()
            },
            body,
            world_name: (!card.active_world.trim().is_empty()).then(|| card.active_world),
            game_mode: (!card.game_mode.trim().is_empty()).then(|| card.game_mode),
            mod_count: None,
            endpoint: None,
            url: (!card.community.trim().is_empty()).then(|| card.community),
            published_at: if !card.notes_updated_at.is_empty() {
                card.notes_updated_at
            } else {
                w.updated_at.clone()
            },
            rules: card.rules,
            pinned: !c_notes.is_empty(),
        });
    }

    // 3. Probe joined remote servers, LAN hosts, Discord, and subscribed feeds concurrently
    let remote_fut = async {
        let mut out = Vec::new();
        for ep in remote_endpoints.into_iter().take(6) {
            if let Ok(Ok(listings)) =
                tokio::time::timeout(Duration::from_secs(3), sync_service::probe_direct_host(&ep))
                    .await
            {
                for listing in listings {
                    if let Some(note) = note_from_listing(&listing, "server_live", Some(ep.clone())) {
                        out.push((listing.world_id, note));
                    }
                }
            }
        }
        out
    };

    let lan_fut = async {
        let mut out = Vec::new();
        if let Ok(Ok(listings)) =
            tokio::time::timeout(Duration::from_secs(2), sync_service::probe_lan_hosts()).await
        {
            for listing in listings {
                let ep = listing.queried_ip.clone();
                if let Some(note) = note_from_listing(&listing, "server_lan", ep) {
                    out.push((listing.world_id, note));
                }
            }
        }
        out
    };

    let feeds_fut = async {
        let mut out = Vec::new();
        for feed in feeds {
            if let Ok(Ok(resp)) = tokio::time::timeout(
                Duration::from_secs(4),
                client.get(&feed.url).send(),
            )
            .await
            {
                if resp.status().is_success() {
                    if resp
                        .content_length()
                        .is_none_or(|len| (len as usize) <= MAX_FEED_BYTES)
                    {
                        if let Ok(text) = resp.text().await {
                            if text.len() <= MAX_FEED_BYTES {
                                out.extend(parse_community_feed_payload(&feed, &text));
                            }
                        }
                    }
                }
            }
        }
        out
    };

    let (remote_notes, lan_notes, discord_notes, feed_notes) = tokio::join!(
        remote_fut,
        lan_fut,
        fetch_discord_community_notes(&client),
        feeds_fut
    );

    let mut all = Vec::new();
    for (wid, note) in remote_notes {
        seen_worlds.insert(wid);
        all.push(note);
    }
    for (wid, note) in lan_notes {
        if seen_worlds.insert(wid) {
            all.push(note);
        }
    }
    all.extend(local_notes);
    all.extend(feed_notes);
    all.extend(discord_notes);

    all.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| {
                curseforge::parse_timestamp_ms(&b.published_at)
                    .cmp(&curseforge::parse_timestamp_ms(&a.published_at))
            })
            .then_with(|| a.server_name.cmp(&b.server_name))
    });
    all.truncate(16);
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_steam_news_and_prioritizes_official() {
        let sample = serde_json::json!({
            "appnews": {
                "newsitems": [
                    {
                        "gid": "1",
                        "title": "Third-party article",
                        "url": "https://example.com/1",
                        "author": "Press",
                        "contents": "<p>Hello &amp; welcome!</p>",
                        "feedlabel": "PC Gamer",
                        "feedname": "pcgamer",
                        "feed_type": 0,
                        "date": 1760000000
                    },
                    {
                        "gid": "2",
                        "title": "RuneScape: Dragonwilds Patch 0.9.2",
                        "url": "https://store.steampowered.com/news/app/1374490/view/2",
                        "author": "Jagex",
                        "contents": "[h2]Patch Highlights[/h2] [url=https://example.com]Read more[/url] [img]foo.png[/img] Fixed crafting crash.",
                        "feedlabel": "Community Announcements",
                        "feedname": "steam_community_announcements",
                        "feed_type": 1,
                        "date": 1759000000
                    }
                ]
            }
        });
        let items = parse_steam_news_json(&sample);
        assert_eq!(items.len(), 2);
        assert!(items[0].is_official);
        assert_eq!(items[0].title, "RuneScape: Dragonwilds Patch 0.9.2");
        assert!(items[0].summary.contains("Fixed crafting crash."));
        assert!(!items[0].summary.contains("[img]"));
    }

    #[test]
    fn compares_semver_tags_correctly() {
        assert!(is_newer_version("v0.3.0", "0.2.0-experimental"));
        assert!(is_newer_version("v1.0.0", "0.2.0-experimental"));
        assert!(!is_newer_version("v0.2.0", "0.2.0-experimental"));
        assert!(!is_newer_version("v0.1.9", "0.2.0-experimental"));
    }

    #[test]
    fn parses_discord_invite_and_widget() {
        let invite = serde_json::json!({
            "guild": {
                "id": "123456789",
                "name": "Dragonwilds Creative and Sharing Hub",
                "icon": "abc123"
            },
            "approximate_presence_count": 42,
            "approximate_member_count": 512
        });
        let widget = serde_json::json!({
            "members": [
                { "id": "1", "username": "ModderOne", "status": "online" }
            ]
        });
        let info = parse_discord_invite_json(&invite, Some(&widget));
        assert_eq!(info.guild_name, "Dragonwilds Creative and Sharing Hub");
        assert_eq!(info.online_count, 42);
        assert_eq!(info.member_count, 512);
        assert!(info.widget_enabled);
        assert_eq!(info.active_members.len(), 1);
        assert_eq!(
            info.guild_icon.as_deref(),
            Some("https://cdn.discordapp.com/icons/123456789/abc123.png?size=128")
        );
    }

    #[test]
    fn parses_json_markdown_and_rss_community_note_feeds() {
        let feed = CommunityNoteFeed {
            id: "f1".into(),
            label: "Horny Goblin Server".into(),
            url: "https://example.com/community-notes.json".into(),
        };
        let json_body = r#"{
            "serverName": "Horny Goblin Dedicated",
            "notes": [
                { "title": "Weekend Wipe Notice", "body": "Fresh RuneSchema kits installed.", "pinned": true, "publishedAt": "2026-12-29T10:00:00Z" }
            ]
        }"#;
        let parsed = parse_community_feed_payload(&feed, json_body);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].server_name, "Horny Goblin Dedicated");
        assert_eq!(parsed[0].title, "Weekend Wipe Notice");
        assert!(parsed[0].pinned);

        let md = "# Server Maintenance\nUpdating Building Essentials to v0.5 tonight at 9 PM.";
        let md_parsed = parse_community_feed_payload(&feed, md);
        assert_eq!(md_parsed.len(), 1);
        assert_eq!(md_parsed[0].title, "Server Maintenance");
        assert!(md_parsed[0].body.contains("Building Essentials"));
    }
}
