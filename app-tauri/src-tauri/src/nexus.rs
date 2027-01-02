use crate::error::{AppError, AppResult};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;
use url::Url;

const LIVE_STATS_URL: &str = "https://staticstats.nexusmods.com/live_download_counts/mods/7597.csv";
const LIVE_STATS_TTL_SECS: u64 = 600;

struct CachedLiveStats {
    at: Instant,
    // mod_id -> (total_downloads, unique_downloads)
    map: HashMap<i64, (i64, i64)>,
}

static LIVE_STATS_CACHE: OnceLock<Mutex<Option<CachedLiveStats>>> = OnceLock::new();

fn parse_live_stats_csv(text: &str) -> HashMap<i64, (i64, i64)> {
    let mut map = HashMap::new();
    for line in text.lines() {
        let mut parts = line.split(',');
        let Some(id) = parts.next().and_then(|s| s.trim().parse::<i64>().ok()) else {
            continue;
        };
        let Some(total) = parts.next().and_then(|s| s.trim().parse::<i64>().ok()) else {
            continue;
        };
        let Some(unique) = parts.next().and_then(|s| s.trim().parse::<i64>().ok()) else {
            continue;
        };
        if id > 0 {
            map.insert(id, (total, unique));
        }
    }
    map
}

async fn get_live_download_stats(client: &reqwest::Client) -> HashMap<i64, (i64, i64)> {
    let lock = LIVE_STATS_CACHE.get_or_init(|| Mutex::new(None));
    {
        let guard = lock.lock().await;
        if let Some(ref cached) = *guard {
            if cached.at.elapsed() < Duration::from_secs(LIVE_STATS_TTL_SECS) {
                return cached.map.clone();
            }
        }
    }
    let fresh = match client
        .get(LIVE_STATS_URL)
        .timeout(Duration::from_secs(6))
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => match resp.text().await {
            Ok(text) => parse_live_stats_csv(&text),
            Err(_) => HashMap::new(),
        },
        _ => HashMap::new(),
    };
    if !fresh.is_empty() {
        let mut guard = lock.lock().await;
        *guard = Some(CachedLiveStats {
            at: Instant::now(),
            map: fresh.clone(),
        });
    }
    fresh
}

fn apply_live_stats(cards: &mut [NexusModCard], stats: &HashMap<i64, (i64, i64)>) {
    for card in cards.iter_mut() {
        if card.mod_id > 0 {
            if let Some(&(total, unique)) = stats.get(&card.mod_id) {
                if card.downloads == 0 {
                    card.downloads = total;
                }
                if card.unique_downloads.is_none() {
                    card.unique_downloads = Some(unique);
                }
            }
        }
    }
}

pub const NEXUS_GAME_DOMAIN: &str = "runescapedragonwilds";
pub const NEXUS_GAME_ID: i64 = 7597;
const KEYRING_SERVICE: &str = "dragonwilds-launcher";
const KEYRING_USER: &str = "nexus_api_key";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusCategory {
    pub id: i64,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusRequirement {
    pub mod_id: Option<i64>,
    pub name: String,
    pub url: Option<String>,
    pub notes: String,
    pub is_framework_hint: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModDonationLink {
    pub provider: String, // "kofi" | "patreon" | "buymeacoffee" | "paypal" | "github_sponsors" | "donate"
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusModCard {
    pub mod_id: i64,
    pub name: String,
    pub summary: String,
    pub author: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uploader_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uploader_member_id: Option<i64>,
    #[serde(default)]
    pub co_authors: Vec<String>,
    pub author_url: String,
    pub uploader_avatar: Option<String>,
    pub version: String,
    pub endorsements: i64,
    pub downloads: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unique_downloads: Option<i64>,
    pub picture_url: Option<String>,
    pub category: String,
    pub tags: Vec<String>,
    pub requirements: Vec<NexusRequirement>,
    pub created_at: String,
    pub updated_at: String,
    pub page_url: String,
    pub sources: Vec<String>,
    pub curseforge_mod_id: Option<i64>,
    pub curseforge_url: Option<String>,
    pub curseforge_downloads: Option<i64>,
    pub curseforge_updated_at: Option<String>,
    pub curseforge_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github_repo: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github_url: Option<String>,
    #[serde(default)]
    pub sync_compatible: bool,
    #[serde(default)]
    pub modding_community: bool,
    #[serde(default)]
    pub donation_links: Vec<ModDonationLink>,
    #[serde(default)]
    pub has_donation_mention: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusContentPreview {
    pub mod_id: i64,
    pub file_id: i64,
    pub detected_route: String,
    pub has_fomod: bool,
    pub entries: Vec<String>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusModDetail {
    pub mod_id: i64,
    pub name: String,
    pub summary: String,
    pub description: String,
    pub author: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uploader_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uploader_member_id: Option<i64>,
    pub author_url: String,
    pub uploader_avatar: Option<String>,
    pub version: String,
    pub endorsements: i64,
    pub downloads: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unique_downloads: Option<i64>,
    pub picture_url: Option<String>,
    pub category: String,
    pub tags: Vec<String>,
    pub requirements: Vec<NexusRequirement>,
    pub created_at: String,
    pub updated_at: String,
    pub page_url: String,
    pub files: Vec<NexusModFile>,
    pub sources: Vec<String>,
    pub curseforge_mod_id: Option<i64>,
    pub curseforge_url: Option<String>,
    pub curseforge_downloads: Option<i64>,
    pub curseforge_updated_at: Option<String>,
    pub curseforge_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusModFile {
    #[serde(default)]
    pub primary: bool,
    pub file_id: i64,
    pub name: String,
    pub version: String,
    pub category_name: String,
    pub file_name: String,
    pub size_kb: i64,
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uploaded_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NxmLink {
    pub game_domain: String,
    pub mod_id: i64,
    pub file_id: i64,
    pub key: Option<String>,
    pub expires: Option<String>,
    pub user_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgressEvent {
    pub mod_id: i64,
    pub file_id: i64,
    pub file_name: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files_done: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_files: Option<usize>,
}

fn verify_user_response(payload: &serde_json::Value) -> AppResult<()> {
    if payload.get("user_id").and_then(parse_json_i64).is_some_and(|id| id > 0) {
        Ok(())
    } else {
        Err(AppError::Nexus("Nexus did not return a valid account. Your saved key is unchanged.".into()))
    }
}

pub async fn verify_personal_key(key: &str) -> AppResult<String> {
    let mut header = reqwest::header::HeaderValue::from_str(key)
        .map_err(|_| AppError::Nexus("Paste the personal key on one line.".into()))?;
    header.set_sensitive(true);
    let response = build_http_client()?
        .get("https://api.nexusmods.com/v1/users/validate.json")
        .timeout(std::time::Duration::from_secs(12))
        .header("apikey", header)
        .header("accept", "application/json")
        .send().await.map_err(|_| AppError::Nexus("Could not reach Nexus Mods. Check your connection and retry.".into()))?;
    if !response.status().is_success() {
        let message = match response.status().as_u16() {
            401 | 403 => "Nexus rejected this key. Copy your personal API key and try again.",
            429 => "Nexus is limiting requests. Wait a few minutes and try again.",
            _ => "Nexus could not verify the key. Try again later.",
        };
        return Err(AppError::Nexus(message.into()));
    }
    // The response can contain account details and the key. Never log or return it.
    let payload = response.json().await.map_err(|_| AppError::Nexus("Unreadable Nexus response. Retry verification.".into()))?;
    account_summary(&payload)
}

#[derive(Debug, Clone, Default)]
pub struct VerifiedNexusAccount {
    pub username: Option<String>,
    pub user_id: Option<i64>,
    pub is_premium: bool,
}

/// Validates a Nexus personal API key via `/v1/users/validate.json` and returns
/// only the public account username, immutable member ID, and live `is_premium` flag.
pub async fn fetch_verified_account(key: &str) -> AppResult<VerifiedNexusAccount> {
    let mut header = reqwest::header::HeaderValue::from_str(key.trim())
        .map_err(|_| AppError::Nexus("Invalid Nexus API key format.".into()))?;
    header.set_sensitive(true);
    let response = build_http_client()?
        .get("https://api.nexusmods.com/v1/users/validate.json")
        .timeout(std::time::Duration::from_secs(12))
        .header("apikey", header)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|_| AppError::Nexus("Could not reach Nexus Mods to verify account membership.".into()))?;
    if !response.status().is_success() {
        let code = response.status().as_u16();
        let msg = match code {
            401 | 403 => "Nexus rejected this API key. Check it in Settings.",
            429 => "Nexus rate limit reached. Wait a moment and try again.",
            _ => "Could not verify Nexus account membership right now.",
        };
        return Err(AppError::Nexus(msg.into()));
    }
    let payload: serde_json::Value = response
        .json()
        .await
        .map_err(|_| AppError::Nexus("Unreadable Nexus validation response.".into()))?;
    verify_user_response(&payload)?;
    let username = payload
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 80)
        .map(str::to_owned);
    let user_id = payload.get("user_id").and_then(parse_json_i64);
    let is_premium = payload
        .get("is_premium")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    Ok(VerifiedNexusAccount {
        username,
        user_id,
        is_premium,
    })
}

/// Queries Nexus GraphQL v2 for all Dragonwilds mods uploaded by `member_id`,
/// returning `(owned_mod_ids, author_aliases)` so Sync associates any alternate
/// display name written by the modder with their real API owner account.
pub async fn fetch_owned_mods_and_aliases(
    key: &str,
    member_id: i64,
) -> AppResult<(Vec<i64>, Vec<String>)> {
    let mut header = reqwest::header::HeaderValue::from_str(key.trim())
        .map_err(|_| AppError::Nexus("Invalid Nexus API key format.".into()))?;
    header.set_sensitive(true);
    let query = r#"query OwnedMods($uploaderId: String!, $domain: String!) {
      mods(
        filter: {
          uploaderId: [{ value: $uploaderId, op: EQUALS }]
          gameDomainName: [{ value: $domain, op: EQUALS }]
        }
        count: 200
        offset: 0
      ) {
        nodes {
          modId
          author
          uploader { name }
        }
      }
    }"#;
    let body = serde_json::json!({
        "query": query,
        "variables": {
            "uploaderId": member_id.to_string(),
            "domain": NEXUS_GAME_DOMAIN,
        }
    });
    let resp = build_http_client()?
        .post("https://api.nexusmods.com/v2/graphql")
        .timeout(std::time::Duration::from_secs(12))
        .header("apikey", header)
        .header("accept", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|_| AppError::Nexus("Could not query Nexus owned mods.".into()))?;
    if !resp.status().is_success() {
        return Err(AppError::Nexus(format!(
            "Nexus GraphQL owned-mods lookup returned HTTP {}",
            resp.status().as_u16()
        )));
    }
    let payload: serde_json::Value = resp
        .json()
        .await
        .map_err(|_| AppError::Nexus("Unreadable Nexus GraphQL response.".into()))?;
    let nodes = payload
        .pointer("/data/mods/nodes")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut ids: Vec<i64> = Vec::new();
    let mut aliases: Vec<String> = Vec::new();
    let mut seen_alias = std::collections::HashSet::new();
    for node in nodes {
        if let Some(id) = node.get("modId").and_then(parse_json_i64) {
            if id > 0 && !ids.contains(&id) {
                ids.push(id);
            }
        }
        for raw in [
            node.get("author").and_then(|v| v.as_str()),
            node.pointer("/uploader/name").and_then(|v| v.as_str()),
        ] {
            if let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty() && s.len() <= 80) {
                let lower = s.to_ascii_lowercase();
                if seen_alias.insert(lower) {
                    aliases.push(s.to_string());
                }
            }
        }
    }
    Ok((ids, aliases))
}

/// Validates a Nexus personal API key and returns only the public account username
/// (never private fields or the key) so Sync can confirm mod authorship locally.
pub async fn fetch_verified_username(key: &str) -> AppResult<Option<String>> {
    Ok(fetch_verified_account(key).await?.username)
}

// Return only the account ID and download guidance. Validation also contains
// private fields, including the credential, that must stay out of the webview.
fn account_summary(payload: &serde_json::Value) -> AppResult<String> {
    verify_user_response(payload)?;
    let id = payload.get("user_id").and_then(parse_json_i64).unwrap();
    let access = match payload.get("is_premium").and_then(|v| v.as_bool()) {
        Some(true) => "Premium · Direct downloads available for eligible files.",
        Some(false) => "Use Mod Manager Download or Manual Download on the Files tab.",
        None => "Download access depends on the file and your membership.",
    };
    Ok(format!("Nexus account #{id} · {access}"))
}

pub fn save_api_key(api_key: &str) -> AppResult<()> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(|e| AppError::Nexus(format!("Keyring error: {e}")))?;
    if api_key.trim().is_empty() {
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(AppError::Nexus(format!("Could not remove the key: {e}"))),
        }
    } else {
        entry
            .set_password(api_key.trim())
            .map_err(|e| AppError::Nexus(format!("Failed to save API key: {e}")))?;
    }
    Ok(())
}

pub fn get_api_key() -> Option<String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .ok()
        .and_then(|e| e.get_password().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn parse_nxm_uri(raw: &str) -> AppResult<NxmLink> {
    let url = Url::parse(raw.trim())
        .map_err(|e| AppError::Nexus(format!("Invalid Nexus download link ({e})")))?;
    if url.scheme() != "nxm" {
        return Err(AppError::Nexus(format!(
            "Expected nxm:// scheme, got '{}'",
            url.scheme()
        )));
    }
    let game_domain = url
        .host_str()
        .ok_or_else(|| AppError::Nexus("Missing game domain in nxm:// link".into()))?
        .to_lowercase();

    let segs: Vec<&str> = url
        .path_segments()
        .map(|s| s.collect())
        .unwrap_or_default();
    // Expected: /mods/{mod_id}/files/{file_id}
    if segs.len() < 4 || segs[0] != "mods" || segs[2] != "files" {
        return Err(AppError::Nexus(format!(
            "Unexpected nxm:// path structure: {}",
            url.path()
        )));
    }
    let mod_id = segs[1]
        .parse::<i64>()
        .map_err(|_| AppError::Nexus(format!("Invalid mod_id '{}'", segs[1])))?;
    let file_id = segs[3]
        .parse::<i64>()
        .map_err(|_| AppError::Nexus(format!("Invalid file_id '{}'", segs[3])))?;

    let mut key = None;
    let mut expires = None;
    let mut user_id = None;
    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "key" => key = Some(v.into_owned()),
            "expires" => expires = Some(v.into_owned()),
            "user_id" => user_id = Some(v.into_owned()),
            _ => {}
        }
    }

    Ok(NxmLink {
        game_domain,
        mod_id,
        file_id,
        key,
        expires,
        user_id,
    })
}

pub async fn list_nexus_categories() -> AppResult<Vec<NexusCategory>> {
    let client = build_http_client()?;

    // 1. Try REST v1 game metadata if API key is present
    if let Some(api_key) = get_api_key() {
        let url = format!("https://api.nexusmods.com/v1/games/{NEXUS_GAME_DOMAIN}.json");
        if let Ok(resp) = client.get(&url).header("apikey", api_key).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    if let Some(arr) = json.get("categories").and_then(|c| c.as_array()) {
                        let cats: Vec<NexusCategory> = arr
                            .iter()
                            .filter_map(|c| {
                                Some(NexusCategory {
                                    id: c.get("category_id")?.as_i64()?,
                                    name: c.get("name")?.as_str()?.to_string(),
                                })
                            })
                            .collect();
                        if !cats.is_empty() {
                            return Ok(cats);
                        }
                    }
                }
            }
        }
    }

    // 2. Try GraphQL v2 public categories query
    let gql = r#"query GameCats($domain: String!) {
        game(domainName: $domain) {
            modCategories {
                id
                name
            }
        }
    }"#;
    if let Ok(resp) = client
        .post("https://api.nexusmods.com/v2/graphql")
        .json(&serde_json::json!({
            "query": gql,
            "variables": { "domain": NEXUS_GAME_DOMAIN }
        }))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                if let Some(arr) = json.pointer("/data/game/modCategories").and_then(|c| c.as_array()) {
                    let cats: Vec<NexusCategory> = arr
                        .iter()
                        .filter_map(|c| {
                            Some(NexusCategory {
                                id: c.get("id")?.as_i64()?,
                                name: c.get("name")?.as_str()?.to_string(),
                            })
                        })
                        .collect();
                    if !cats.is_empty() {
                        return Ok(cats);
                    }
                }
            }
        }
    }

    // 3. Fallback common Dragonwilds categories
    Ok(vec![
        NexusCategory { id: 1, name: "Gameplay".into() },
        NexusCategory { id: 2, name: "User Interface".into() },
        NexusCategory { id: 3, name: "Utilities".into() },
        NexusCategory { id: 4, name: "Visuals and Graphics".into() },
        NexusCategory { id: 5, name: "Audio".into() },
        NexusCategory { id: 6, name: "Crafting".into() },
        NexusCategory { id: 7, name: "Building".into() },
        NexusCategory { id: 8, name: "Cheats".into() },
        NexusCategory { id: 9, name: "Miscellaneous".into() },
    ])
}

pub async fn search_nexus_mods(
    query: &str,
    category: &str,
    sort_by: &str,
    page: i64,
) -> AppResult<Vec<NexusModCard>> {
    let client = build_http_client()?;
    let count = 40i64;
    let offset = (page.max(1) - 1) * count;

    let sort_clause = match sort_by {
        "updated" | "all" => r#"[{ updatedAt: { direction: DESC } }]"#,
        "latest" => r#"[{ createdAt: { direction: DESC } }]"#,
        "downloads" => r#"[{ downloads: { direction: DESC } }]"#,
        _ => r#"[{ endorsements: { direction: DESC } }]"#,
    };

    let trimmed = query.trim();
    let cat_trimmed = category.trim();
    let mut filter_map = serde_json::Map::new();
    filter_map.insert(
        "gameDomainName".into(),
        serde_json::json!([{ "value": NEXUS_GAME_DOMAIN, "op": "EQUALS" }]),
    );
    if !trimmed.is_empty() {
        filter_map.insert(
            "name".into(),
            serde_json::json!([{ "value": trimmed, "op": "WILDCARD" }]),
        );
    }
    if !cat_trimmed.is_empty() && !cat_trimmed.eq_ignore_ascii_case("all") {
        filter_map.insert(
            "categoryName".into(),
            serde_json::json!([{ "value": cat_trimmed, "op": "EQUALS" }]),
        );
    }
    let filter_obj = serde_json::Value::Object(filter_map);

    let gql_with_reqs = format!(
        r#"query BrowseMods($filter: ModsFilter, $count: Int, $offset: Int) {{
            mods(filter: $filter, sort: {sort_clause}, count: $count, offset: $offset) {{
                nodes {{
                    modId
                    name
                    summary
                    description
                    author
                    version
                    endorsements
                    downloads
                    pictureUrl
                    createdAt
                    updatedAt
                    modCategory {{ name }}
                    tags {{ name }}
                    uploader {{
                        memberId
                        name
                        avatar
                    }}
                    modRequirements {{
                        nexusRequirements(count: 15, offset: 0) {{
                            nodes {{
                                modId
                                modName
                                notes
                                url
                                externalRequirement
                            }}
                        }}
                    }}
                }}
            }}
        }}"#
    );

    let gql_basic = format!(
        r#"query BrowseMods($filter: ModsFilter, $count: Int, $offset: Int) {{
            mods(filter: $filter, sort: {sort_clause}, count: $count, offset: $offset) {{
                nodes {{
                    modId
                    name
                    summary
                    author
                    version
                    endorsements
                    downloads
                    pictureUrl
                    createdAt
                    updatedAt
                    modCategory {{ name }}
                    uploader {{
                        memberId
                        name
                        avatar
                    }}
                }}
            }}
        }}"#
    );

    let mut json = send_nexus_gql(&client, &gql_with_reqs, &filter_obj, count, offset).await?;
    // If Nexus rejected modRequirements or categoryName filter, gracefully retry with basic query
    if json
        .get("errors")
        .and_then(|e| e.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false)
    {
        let fallback_filter = if trimmed.is_empty() {
            serde_json::json!({
                "gameDomainName": [{ "value": NEXUS_GAME_DOMAIN, "op": "EQUALS" }]
            })
        } else {
            serde_json::json!({
                "gameDomainName": [{ "value": NEXUS_GAME_DOMAIN, "op": "EQUALS" }],
                "name": [{ "value": trimmed, "op": "WILDCARD" }]
            })
        };
        json = send_nexus_gql(&client, &gql_basic, &fallback_filter, count, offset).await?;
    }

    if let Some(errors) = json.get("errors").and_then(|e| e.as_array()) {
        if !errors.is_empty() {
            if let Some(api_key) = get_api_key() {
                if let Ok(fallback) = fetch_rest_v1_list(&client, &api_key, sort_by, trimmed).await {
                    return Ok(fallback);
                }
            }
            let msg = errors[0]
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("GraphQL query error");
            return Err(AppError::Nexus(format!("Nexus API error: {msg}")));
        }
    }

    let nodes = json
        .pointer("/data/mods/nodes")
        .and_then(|n| n.as_array())
        .cloned()
        .unwrap_or_default();

    let mut cards = parse_nexus_mod_nodes(nodes);
    let stats = get_live_download_stats(&client).await;
    apply_live_stats(&mut cards, &stats);

    if !cat_trimmed.is_empty() && !cat_trimmed.eq_ignore_ascii_case("all") {
        let lower_cat = cat_trimmed.to_lowercase();
        cards.retain(|c| c.category.to_lowercase() == lower_cat);
    }

    Ok(cards)
}

/// Extracts a GitHub `owner/repo` slug from known official Dragonwilds mods or
/// from explicit `https://github.com/owner/repo` links inside mod text (ignoring `/sponsors/`).
pub(crate) fn extract_github_repo(mod_id: Option<i64>, texts: &[&str]) -> Option<String> {
    if let Some(id) = mod_id {
        let curated = match id {
            1092 => Some("gh0sted5456-us/Dragonwilds-Sync"),
            570 => Some("gh0sted5456-us/RuneSchema"),
            939 => Some("gh0sted5456-us/RSDW-SettingsMenu"),
            935 | 4 => Some("UE4SS-RE/RE-UE4SS"),
            _ => None,
        };
        if let Some(slug) = curated {
            return Some(slug.to_string());
        }
    }
    static GH_RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = GH_RE.get_or_init(|| {
        regex::Regex::new(
            r"(?i)https?://(?:www\.)?github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)",
        )
        .unwrap()
    });
    for t in texts {
        for cap in re.captures_iter(t) {
            let owner = cap.get(1).map(|m| m.as_str()).unwrap_or("");
            let repo_raw = cap.get(2).map(|m| m.as_str()).unwrap_or("");
            let repo = repo_raw
                .trim_end_matches(".git")
                .trim_end_matches(['.', ',', ')', ']', '"', '\'']);
            if owner.is_empty()
                || repo.is_empty()
                || owner.eq_ignore_ascii_case("sponsors")
                || owner.eq_ignore_ascii_case("topics")
                || owner.eq_ignore_ascii_case("features")
                || owner.eq_ignore_ascii_case("about")
                || owner.eq_ignore_ascii_case("marketplace")
            {
                continue;
            }
            return Some(format!("{owner}/{repo}"));
        }
    }
    None
}

/// Extracts additional co-authors / managers from multi-person author credits
/// (e.g. `"Alice and Bob"`, `"Alice & Bob"`, `"Alice, Bob"`, or CurseForge's `authors` array),
/// deduplicated case-insensitively against the primary uploader.
pub(crate) fn extract_co_authors(
    author: &str,
    uploader_name: Option<&str>,
    extra: &[String],
) -> Vec<String> {
    static SPLIT_RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let split_re = SPLIT_RE.get_or_init(|| {
        regex::Regex::new(r"(?i)\s*(?:,|&|\+|/|\band\b|\bwith\b|\bfeat\.?\b|\bx\b)\s*").unwrap()
    });
    let primary_norm = uploader_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(author)
        .trim()
        .to_ascii_lowercase();
    let mut out: Vec<String> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    if !primary_norm.is_empty() {
        seen.push(primary_norm);
    }

    let mut push_candidate = |raw: &str| {
        let cleaned = raw
            .trim()
            .trim_matches(['"', '\'', '(', ')', '-', '·', '•'])
            .trim();
        if cleaned.len() < 2 || cleaned.len() > 48 {
            return;
        }
        let low = cleaned.to_ascii_lowercase();
        if seen.iter().any(|s| s == &low) {
            return;
        }
        seen.push(low);
        out.push(cleaned.to_string());
    };

    let parts: Vec<&str> = split_re
        .split(author)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if parts.len() > 1 {
        for p in parts {
            push_candidate(p);
        }
    }
    for e in extra {
        push_candidate(e);
    }
    out
}

/// Scans mod summary/description text for Dragonwilds: Sync verbiage, RSDW Modding Community
/// mentions, and verified author donation links (Ko-fi, Patreon, Buy Me a Coffee, PayPal, etc.).
pub(crate) fn extract_mod_verbiage_signals(texts: &[&str]) -> (bool, bool, Vec<ModDonationLink>, bool) {
    use std::sync::OnceLock;
    static SYNC_RE: OnceLock<regex::Regex> = OnceLock::new();
    static COMMUNITY_RE: OnceLock<regex::Regex> = OnceLock::new();
    static DONATION_MENTION_RE: OnceLock<regex::Regex> = OnceLock::new();
    static DONATION_URL_SPECS: OnceLock<Vec<(&'static str, &'static str, regex::Regex)>> =
        OnceLock::new();

    let combined = texts
        .iter()
        .copied()
        .filter(|s| !s.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    if combined.is_empty() {
        return (false, false, Vec::new(), false);
    }

    let sync_re = SYNC_RE.get_or_init(|| {
        regex::Regex::new(
            r"(?i)\bdragonwilds\s*[:\-]?\s*sync\b|gh0sted5456-us/dragonwilds-sync|\brsdw[\s-]?sync\b|\bsync-manifest\.json\b",
        )
        .unwrap()
    });
    let community_re = COMMUNITY_RE.get_or_init(|| {
        regex::Regex::new(
            r"(?i)\brsdw\s+modding\s+community\b|\b(?:runescape\s*[:\-]?\s*)?dragonwilds\s+modding\s+(?:community|discord|server)\b|\brsdw\s+modding\s+discord\b",
        )
        .unwrap()
    });
    let mention_re = DONATION_MENTION_RE.get_or_init(|| {
        regex::Regex::new(
            r"(?i)\bko-?fi\b|\bbuy\s+me\s+a\s+coffee\b|\bpatreon\b|\bpaypal\.me\b|\btip\s*jar\b|\bgithub\s+sponsors\b|\bsupport\s+(?:me|this\s+mod|the\s+author)\s+(?:on|via|with)\b|\bdonat(?:e|ions?)\b",
        )
        .unwrap()
    });
    let specs = DONATION_URL_SPECS.get_or_init(|| {
        vec![
            (
                "kofi",
                "Ko-fi",
                regex::Regex::new(
                    r"(?i)https?://(?:www\.)?ko-fi\.com/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_/?=&%-]*)?",
                )
                .unwrap(),
            ),
            (
                "patreon",
                "Patreon",
                regex::Regex::new(
                    r"(?i)https?://(?:www\.)?patreon\.com/(?:c/|cw/|join/|user\?u=\d+|[A-Za-z0-9_.-]+)(?:/[A-Za-z0-9_/?=&%-]*)?",
                )
                .unwrap(),
            ),
            (
                "buymeacoffee",
                "Buy Me a Coffee",
                regex::Regex::new(
                    r"(?i)https?://(?:www\.)?buymeacoffee\.com/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_/?=&%-]*)?",
                )
                .unwrap(),
            ),
            (
                "paypal",
                "PayPal",
                regex::Regex::new(
                    r#"(?i)https?://(?:www\.)?(?:paypal\.me/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]*)?|paypal\.com/(?:donate|cgi-bin/webscr)[^\s"'<>\]\)]*)"#,
                )
                .unwrap(),
            ),
            (
                "github_sponsors",
                "GitHub Sponsors",
                regex::Regex::new(r"(?i)https?://(?:www\.)?github\.com/sponsors/[A-Za-z0-9_.-]+")
                    .unwrap(),
            ),
            (
                "donate",
                "Donate",
                regex::Regex::new(
                    r"(?i)https?://(?:www\.)?(?:streamelements\.com/[A-Za-z0-9_.-]+/tip|streamlabs\.com/[A-Za-z0-9_.-]+/tip|throne\.com/[A-Za-z0-9_.-]+|liberapay\.com/[A-Za-z0-9_.-]+|cash\.app/\$[A-Za-z0-9_.-]+)",
                )
                .unwrap(),
            ),
        ]
    });

    let sync_compatible = sync_re.is_match(&combined);
    let modding_community = community_re.is_match(&combined);
    let mut donation_links = Vec::new();
    let mut seen_providers = std::collections::HashSet::new();
    for (provider, label, re) in specs {
        for mat in re.find_iter(&combined) {
            if seen_providers.contains(*provider) {
                break;
            }
            let cleaned = mat
                .as_str()
                .trim()
                .trim_end_matches(|c: char| matches!(c, '[' | ']' | '"' | '\'' | '<' | '>' | ')' | ',' | '.' | ';' | ':' | '!' | '?'));
            let https_url = if let Some(rest) = cleaned.strip_prefix("http://") {
                format!("https://{rest}")
            } else if let Some(rest) = cleaned.strip_prefix("HTTP://") {
                format!("https://{rest}")
            } else {
                cleaned.to_string()
            };
            if !https_url.starts_with("https://") {
                continue;
            }
            let after_host = https_url
                .strip_prefix("https://")
                .and_then(|s| s.find('/').map(|idx| s[idx + 1..].trim_matches('/')))
                .unwrap_or("");
            if after_host.is_empty() || after_host.eq_ignore_ascii_case("home") {
                continue;
            }
            seen_providers.insert(*provider);
            donation_links.push(ModDonationLink {
                provider: (*provider).to_string(),
                label: (*label).to_string(),
                url: https_url,
            });
        }
    }
    let has_donation_mention = !donation_links.is_empty() || mention_re.is_match(&combined);
    (sync_compatible, modding_community, donation_links, has_donation_mention)
}

fn parse_nexus_mod_nodes(nodes: Vec<serde_json::Value>) -> Vec<NexusModCard> {
    nodes
        .into_iter()
        .filter_map(|n| {
            let mod_id = n.get("modId")?.as_i64()?;
            let uploader_name = n
                .pointer("/uploader/name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty());
            let author = n
                .get("author")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .or(uploader_name)
                .unwrap_or("Unknown")
                .to_string();
            let member_id = n.pointer("/uploader/memberId").and_then(|v| v.as_i64());
            let author_url = match member_id {
                Some(id) => format!("https://www.nexusmods.com/users/{id}"),
                None => format!(
                    "https://www.nexusmods.com/profile/{}",
                    uploader_name.unwrap_or(&author)
                ),
            };
            let name = n
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("Untitled Mod")
                .to_string();
            let summary = n
                .get("summary")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let description = n
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let (sync_compatible, modding_community, donation_links, has_donation_mention) =
                extract_mod_verbiage_signals(&[&summary, description]);
            let github_repo = extract_github_repo(Some(mod_id), &[&summary, description]);
            let github_url = github_repo.as_ref().map(|r| format!("https://github.com/{r}"));
            let co_authors = extract_co_authors(&author, uploader_name, &[]);
            let mut sources = vec!["nexus".to_string()];
            if github_repo.is_some() {
                sources.push("github".to_string());
            }
            let mut requirements = parse_nexus_requirements(&n);

            append_framework_hints(&name, &summary, &mut requirements);
            let category = n
                .pointer("/modCategory/name")
                .and_then(|v| v.as_str())
                .unwrap_or("Mod")
                .to_string();
            let mut tags = extract_nexus_tags(&n);
            for t in infer_mod_tags(&name, &summary, &category, &requirements) {
                if !tags.iter().any(|x| x.eq_ignore_ascii_case(&t)) {
                    tags.push(t);
                }
            }

            Some(NexusModCard {
                mod_id,
                name,
                summary,
                author,
                uploader_name: uploader_name.map(str::to_string),
                uploader_member_id: member_id,
                co_authors,
                author_url,
                uploader_avatar: n
                    .pointer("/uploader/avatar")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                version: n
                    .get("version")
                    .and_then(|v| v.as_str())
                    .unwrap_or("1.0")
                    .to_string(),
                endorsements: n
                    .get("endorsements")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0),
                downloads: n.get("downloads").and_then(|v| v.as_i64()).unwrap_or(0),
                unique_downloads: None,
                picture_url: n
                    .get("pictureUrl")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                category,
                tags,
                requirements,
                created_at: n
                    .get("createdAt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                updated_at: n
                    .get("updatedAt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                page_url: format!(
                    "https://www.nexusmods.com/{NEXUS_GAME_DOMAIN}/mods/{mod_id}"
                ),
                sources,
                curseforge_mod_id: None,
                curseforge_url: None,
                curseforge_downloads: None,
                curseforge_updated_at: None,
                curseforge_summary: None,
                github_repo,
                github_url,
                sync_compatible,
                modding_community,
                donation_links,
                has_donation_mention,
            })
        })
        .collect()
}

/// Searches Nexus Mods for RuneScape: Dragonwilds mods by a specific author or uploader.
pub async fn search_nexus_mods_by_author(author: &str, page: i64) -> AppResult<Vec<NexusModCard>> {
    let trimmed = author.trim();
    if trimmed.len() < 2 {
        return Ok(Vec::new());
    }
    let client = build_http_client()?;
    let count = 40i64;
    let offset = (page.max(1) - 1) * count;
    let gql = r#"query BrowseModsByAuthor($filter: ModsFilter, $count: Int, $offset: Int) {
        mods(filter: $filter, sort: [{ updatedAt: { direction: DESC } }], count: $count, offset: $offset) {
            nodes {
                modId
                name
                summary
                author
                version
                endorsements
                downloads
                pictureUrl
                createdAt
                updatedAt
                modCategory { name }
                tags { name }
                uploader {
                    memberId
                    name
                    avatar
                }
            }
        }
    }"#;

    let mut seen = std::collections::HashSet::new();
    let mut cards = Vec::new();
    for field in ["author", "uploader"] {
        let filter = serde_json::json!({
            "gameDomainName": [{ "value": NEXUS_GAME_DOMAIN, "op": "EQUALS" }],
            field: [{ "value": trimmed, "op": "WILDCARD" }]
        });
        if let Ok(json) = send_nexus_gql(&client, gql, &filter, count, offset).await {
            if json
                .get("errors")
                .and_then(|e| e.as_array())
                .map(|a| !a.is_empty())
                .unwrap_or(false)
            {
                continue;
            }
            let nodes = json
                .pointer("/data/mods/nodes")
                .and_then(|n| n.as_array())
                .cloned()
                .unwrap_or_default();
            for card in parse_nexus_mod_nodes(nodes) {
                if seen.insert(card.mod_id) {
                    cards.push(card);
                }
            }
            if cards.len() >= 12 {
                break;
            }
        }
    }
    let stats = get_live_download_stats(&client).await;
    apply_live_stats(&mut cards, &stats);
    Ok(cards)
}

async fn send_nexus_gql(
    client: &reqwest::Client,
    gql: &str,
    filter_obj: &serde_json::Value,
    count: i64,
    offset: i64,
) -> AppResult<serde_json::Value> {
    let mut req = client
        .post("https://api.nexusmods.com/v2/graphql")
        .json(&serde_json::json!({
            "query": gql,
            "variables": {
                "filter": filter_obj,
                "count": count,
                "offset": offset
            }
        }));
    if let Some(api_key) = get_api_key() {
        req = req.header("apikey", api_key);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Failed to reach Nexus Mods API: {e}")))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::Nexus(format!(
            "Nexus GraphQL returned {status}: {}",
            &body[..body.len().min(300)]
        )));
    }
    resp.json()
        .await
        .map_err(|e| AppError::Nexus(format!("Invalid JSON from Nexus API: {e}")))
}

fn append_framework_hints(name: &str, summary: &str, reqs: &mut Vec<NexusRequirement>) {
    let blob = format!("{name} {summary}").to_lowercase();
    let has_runeschema = reqs
        .iter()
        .any(|r| r.name.to_lowercase().contains("runeschema"));
    let has_ue4ss = reqs.iter().any(|r| r.name.to_lowercase().contains("ue4ss"));
    if blob.contains("runeschema") && !name.to_lowercase().contains("runeschema") && !has_runeschema {
        reqs.push(NexusRequirement {
            mod_id: None,
            name: "RuneSchema".into(),
            url: None,
            notes: "Detected from mod description".into(),
            is_framework_hint: true,
        });
    }
    if (blob.contains("ue4ss") || blob.contains("lua mod"))
        && !name.to_lowercase().contains("ue4ss")
        && !has_ue4ss
    {
        reqs.push(NexusRequirement {
            mod_id: None,
            name: "UE4SS".into(),
            url: None,
            notes: "Detected from mod description".into(),
            is_framework_hint: true,
        });
    }
}

async fn fetch_rest_v1_list(
    client: &reqwest::Client,
    api_key: &str,
    sort_by: &str,
    query: &str,
) -> AppResult<Vec<NexusModCard>> {
    let endpoint = match sort_by {
        "updated" => "latest_updated",
        "latest" => "latest_added",
        _ => "trending",
    };
    let url = format!(
        "https://api.nexusmods.com/v1/games/{NEXUS_GAME_DOMAIN}/mods/{endpoint}.json"
    );
    let resp = client
        .get(&url)
        .header("apikey", api_key)
        .send()
        .await
        .map_err(|e| AppError::Nexus(e.to_string()))?;
    let arr: Vec<serde_json::Value> = resp
        .json()
        .await
        .map_err(|e| AppError::Nexus(e.to_string()))?;

    let q_lower = query.to_lowercase();
    let cards = arr
        .into_iter()
        .filter_map(|n| {
            let mod_id = n.get("mod_id")?.as_i64()?;
            let name = n
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("Untitled")
                .to_string();
            let summary = n
                .get("summary")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if !q_lower.is_empty()
                && !name.to_lowercase().contains(&q_lower)
                && !summary.to_lowercase().contains(&q_lower)
            {
                return None;
            }
            let author = n
                .get("author")
                .and_then(|v| v.as_str())
                .unwrap_or("Unknown")
                .to_string();
            let member_id = n.pointer("/user/member_id").and_then(|v| v.as_i64());
            let uploaded_by = n
                .get("uploaded_by")
                .and_then(|v| v.as_str())
                .unwrap_or(&author)
                .to_string();
            let author_url = match member_id {
                Some(id) => format!("https://www.nexusmods.com/users/{id}"),
                None => format!("https://www.nexusmods.com/profile/{uploaded_by}"),
            };
            let description = n
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let (sync_compatible, modding_community, donation_links, has_donation_mention) =
                extract_mod_verbiage_signals(&[&summary, description]);
            let github_repo = extract_github_repo(Some(mod_id), &[&summary, description]);
            let github_url = github_repo.as_ref().map(|r| format!("https://github.com/{r}"));
            let co_authors = extract_co_authors(&author, Some(&uploaded_by), &[]);
            let mut sources = vec!["nexus".to_string()];
            if github_repo.is_some() {
                sources.push("github".to_string());
            }
            let mut requirements = Vec::new();
            append_framework_hints(&name, &summary, &mut requirements);
            let tags = infer_mod_tags(&name, &summary, "Mod", &requirements);
            Some(NexusModCard {
                mod_id,
                name,
                summary,
                author,
                uploader_name: Some(uploaded_by),
                uploader_member_id: member_id,
                co_authors,
                author_url,
                uploader_avatar: None,
                version: n
                    .get("version")
                    .and_then(|v| v.as_str())
                    .unwrap_or("1.0")
                    .to_string(),
                endorsements: n
                    .get("endorsement_count")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0),
                downloads: n
                    .get("mod_downloads")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0),
                unique_downloads: n.get("mod_unique_downloads").and_then(|v| v.as_i64()),
                picture_url: n
                    .get("picture_url")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                category: "Mod".into(),
                tags,
                requirements,
                created_at: n
                    .get("created_time")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                updated_at: n
                    .get("updated_time")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                page_url: format!(
                    "https://www.nexusmods.com/{NEXUS_GAME_DOMAIN}/mods/{mod_id}"
                ),
                sources,
                curseforge_mod_id: None,
                curseforge_url: None,
                curseforge_downloads: None,
                curseforge_updated_at: None,
                curseforge_summary: None,
                github_repo,
                github_url,
                sync_compatible,
                modding_community,
                donation_links,
                has_donation_mention,
            })
        })
        .collect();
    Ok(cards)
}

pub async fn get_nexus_mod_files(mod_id: i64) -> AppResult<Vec<NexusModFile>> {
    files_for_project(mod_id, false).await
}

// Archived names identify which variant an older installed file belongs to.
// They are only used for matching and never offered as update targets.
pub(crate) async fn files_for_project(mod_id: i64, include_archived: bool) -> AppResult<Vec<NexusModFile>> {
    let client = build_http_client()?;

    // 1. Public Nexus GraphQL v2 modFiles (works WITHOUT an API key — expects ID! string vars)
    let gql = r#"query GetModFiles($gameId: ID!, $modId: ID!) {
        modFiles(gameId: $gameId, modId: $modId) {
            fileId
            name
            version
            category
            description
            size
            uri
            date
        }
    }"#;
    let mut gql_req = client
        .post("https://api.nexusmods.com/v2/graphql")
        .json(&serde_json::json!({
            "query": gql,
            "variables": {
                "gameId": NEXUS_GAME_ID.to_string(),
                "modId": mod_id.to_string()
            }
        }));
    if let Some(api_key) = get_api_key() {
        gql_req = gql_req.header("apikey", api_key);
    }

    if let Ok(resp) = gql_req.send().await {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                if let Some(arr) = json.pointer("/data/modFiles").and_then(|v| v.as_array()) {
                    let mut parsed: Vec<NexusModFile> = arr
                        .iter()
                        .filter_map(|f| {
                            let file_id = f.get("fileId").and_then(parse_json_i64)?;
                            let cat = f
                                .get("category")
                                .and_then(|v| v.as_str())
                                .unwrap_or("UNKNOWN")
                                .to_string();
                            if (!include_archived && cat.eq_ignore_ascii_case("ARCHIVED"))
                                || cat.eq_ignore_ascii_case("REMOVED")
                            {
                                return None;
                            }
                            let uploaded_at = f
                                .get("date")
                                .and_then(parse_json_i64)
                                .and_then(|secs| chrono::DateTime::<chrono::Utc>::from_timestamp(secs, 0))
                                .map(|dt| dt.to_rfc3339());
                            Some(NexusModFile {
                                primary: false,
                                file_id,
                                name: f
                                    .get("name")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("File")
                                    .to_string(),
                                version: f
                                    .get("version")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("1.0")
                                    .to_string(),
                                category_name: cat,
                                file_name: f
                                    .get("uri")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                                size_kb: f.get("size").and_then(parse_json_i64).unwrap_or(0),
                                description: f
                                    .get("description")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                                uploaded_at,
                            })
                        })
                        .collect();
                    // Sort MAIN files first, then OPTIONAL/UPDATE/MISC, newest fileId first within each category
                    parsed.sort_by(|a, b| {
                        file_category_rank(&a.category_name)
                            .cmp(&file_category_rank(&b.category_name))
                            .then_with(|| b.file_id.cmp(&a.file_id))
                    });
                    if !parsed.is_empty() {
                        return Ok(parsed);
                    }
                }
            }
        }
    }

    // 2. Fallback to REST v1 if API key is configured
    let api_key = get_api_key().ok_or_else(|| {
        AppError::Nexus(
            "Could not load public file list from Nexus GraphQL. Open the mod page in your browser or configure a Nexus API key in Settings.".into(),
        )
    })?;
    rest_project_files(&client, mod_id, &api_key, include_archived).await
}

// The REST listing carries the author’s primary-file flag, which the public query lacks.
pub async fn picker_files(mod_id: i64) -> AppResult<Vec<NexusModFile>> {
    if let Some(key) = get_api_key() {
        if let Ok(files) = rest_project_files(&build_http_client()?, mod_id, &key, false).await {
            if !files.is_empty() { return Ok(files); }
        }
    }
    get_nexus_mod_files(mod_id).await
}

async fn rest_project_files(client: &reqwest::Client, mod_id: i64, api_key: &str, include_archived: bool) -> AppResult<Vec<NexusModFile>> {
    let url = format!(
        "https://api.nexusmods.com/v1/games/{NEXUS_GAME_DOMAIN}/mods/{mod_id}/files.json"
    );
    let resp = client
        .get(&url)
        .header("apikey", api_key)
        .send()
        .await
        .map_err(|e| AppError::Nexus(e.to_string()))?;
    if !resp.status().is_success() {
        return Err(AppError::Nexus(format!(
            "Failed to fetch mod files (HTTP {})",
            resp.status()
        )));
    }
    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| AppError::Nexus(e.to_string()))?;
    let files = json
        .get("files")
        .and_then(|f| f.as_array())
        .cloned()
        .unwrap_or_default();

    Ok(files
        .into_iter()
        .filter_map(|f| {
            let file_id = f.get("file_id")?.as_i64()?;
            let uploaded_at = f
                .get("uploaded_time")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string)
                .or_else(|| {
                    f.get("uploaded_timestamp")
                        .and_then(parse_json_i64)
                        .and_then(|secs| chrono::DateTime::<chrono::Utc>::from_timestamp(secs, 0))
                        .map(|dt| dt.to_rfc3339())
                });
            Some(NexusModFile {
                primary: f.get("is_primary").and_then(|v| v.as_bool()).unwrap_or(false),
                file_id,
                name: f
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("File")
                    .to_string(),
                version: f
                    .get("version")
                    .and_then(|v| v.as_str())
                    .unwrap_or("1.0")
                    .to_string(),
                category_name: f
                    .get("category_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("UNKNOWN")
                    .to_string(),
                file_name: f
                    .get("file_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                size_kb: f.get("size_kb").and_then(|v| v.as_i64()).unwrap_or(0),
                description: f
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                uploaded_at,
            })
        })
        .filter(|file| !file.category_name.eq_ignore_ascii_case("REMOVED")
            && (include_archived || !file.category_name.eq_ignore_ascii_case("ARCHIVED")))
        .collect())
}

/// Fetches full in-app mod detail (description, instructions, requirements, tags, dates, and files)
/// WITHOUT requiring an API key via Nexus's public GraphQL v2 `legacyModsByDomain` endpoint,
/// falling back to `mods(filter: { gameId, modId })` and REST v1 (if an API key is configured).
pub async fn get_nexus_mod_detail(mod_id: i64) -> AppResult<NexusModDetail> {
    let client = build_http_client()?;

    // Primary public query (no API key needed): legacyModsByDomain
    let gql_legacy_full = r#"query GetModDetailLegacy($ids: [CompositeDomainWithIdInput!]!) {
        legacyModsByDomain(ids: $ids) {
            nodes {
                modId
                name
                summary
                description
                author
                version
                endorsements
                downloads
                pictureUrl
                createdAt
                updatedAt
                modCategory { name }
                tags { name }
                uploader {
                    memberId
                    name
                    avatar
                }
                modRequirements {
                    nexusRequirements(count: 25, offset: 0) {
                        nodes {
                            modId
                            modName
                            notes
                            url
                            externalRequirement
                        }
                    }
                }
            }
        }
    }"#;

    // Fallback public query: mods filter MUST include gameId when filtering by modId
    let gql_mods_filter = r#"query GetModDetailFilter($filter: ModsFilter, $count: Int, $offset: Int) {
        mods(filter: $filter, count: $count, offset: $offset) {
            nodes {
                modId
                name
                summary
                description
                author
                version
                endorsements
                downloads
                pictureUrl
                createdAt
                updatedAt
                modCategory { name }
                tags { name }
                uploader {
                    memberId
                    name
                    avatar
                }
                modRequirements {
                    nexusRequirements(count: 25, offset: 0) {
                        nodes {
                            modId
                            modName
                            notes
                            url
                            externalRequirement
                        }
                    }
                }
            }
        }
    }"#;

    let files_fut = get_nexus_mod_files(mod_id);

    let legacy_vars = serde_json::json!({
        "ids": [{ "gameDomain": NEXUS_GAME_DOMAIN, "modId": mod_id }]
    });
    let mut node_opt: Option<serde_json::Value> = send_nexus_gql_raw(&client, gql_legacy_full, legacy_vars)
        .await
        .ok()
        .and_then(|j| j.pointer("/data/legacyModsByDomain/nodes/0").cloned());

    if node_opt.is_none() {
        let filter_obj = serde_json::json!({
            "gameId": [{ "value": NEXUS_GAME_ID.to_string(), "op": "EQUALS" }],
            "modId": [{ "value": mod_id.to_string(), "op": "EQUALS" }]
        });
        node_opt = send_nexus_gql(&client, gql_mods_filter, &filter_obj, 1, 0)
            .await
            .ok()
            .and_then(|j| j.pointer("/data/mods/nodes/0").cloned());
    }

    let files = files_fut.await.unwrap_or_default();

    if let Some(ref n) = node_opt {
        let mut detail = parse_gql_mod_detail(mod_id, n, files);
        let stats = get_live_download_stats(&client).await;
        if let Some(&(total, unique)) = stats.get(&mod_id) {
            if detail.downloads == 0 {
                detail.downloads = total;
            }
            detail.unique_downloads = Some(unique);
        }
        return Ok(detail);
    }

    // Fallback to REST v1 if API key is configured
    if let Some(api_key) = get_api_key() {
        let url = format!("https://api.nexusmods.com/v1/games/{NEXUS_GAME_DOMAIN}/mods/{mod_id}.json");
        let resp = client
            .get(&url)
            .header("apikey", api_key)
            .send()
            .await
            .map_err(|e| AppError::Nexus(e.to_string()))?;
        if resp.status().is_success() {
            let n: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| AppError::Nexus(e.to_string()))?;
            let name = n.get("name").and_then(|v| v.as_str()).unwrap_or("Mod").to_string();
            let summary = n.get("summary").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let description = n.get("description").and_then(|v| v.as_str()).unwrap_or(&summary).to_string();
            let author = n.get("author").and_then(|v| v.as_str()).unwrap_or("Unknown").to_string();
            let member_id = n.pointer("/user/member_id").and_then(|v| v.as_i64());
            let uploaded_by = n.get("uploaded_by").and_then(|v| v.as_str()).map(str::to_string);
            let author_url = match member_id {
                Some(id) => format!("https://www.nexusmods.com/users/{id}"),
                None => format!("https://www.nexusmods.com/profile/{author}"),
            };
            let mut requirements = Vec::new();
            append_framework_hints(&name, &format!("{summary}\n{description}"), &mut requirements);
            let tags = infer_mod_tags(&name, &format!("{summary}\n{description}"), "Mod", &requirements);
            return Ok(NexusModDetail {
                mod_id,
                name,
                summary,
                description,
                author,
                uploader_name: uploaded_by,
                uploader_member_id: member_id,
                author_url,
                uploader_avatar: None,
                version: n.get("version").and_then(|v| v.as_str()).unwrap_or("1.0").to_string(),
                endorsements: n.get("endorsement_count").and_then(|v| v.as_i64()).unwrap_or(0),
                downloads: n.get("mod_downloads").and_then(|v| v.as_i64()).unwrap_or(0),
                unique_downloads: n.get("mod_unique_downloads").and_then(|v| v.as_i64()),
                picture_url: n.get("picture_url").and_then(|v| v.as_str()).map(str::to_string),
                category: "Mod".into(),
                tags,
                requirements,
                created_at: n.get("created_time").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                updated_at: n.get("updated_time").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                page_url: format!("https://www.nexusmods.com/{NEXUS_GAME_DOMAIN}/mods/{mod_id}"),
                files,
                sources: vec!["nexus".into()],
                curseforge_mod_id: None,
                curseforge_url: None,
                curseforge_downloads: None,
                curseforge_updated_at: None,
                curseforge_summary: None,
                license: None,
                permissions_url: Some(format!("https://www.nexusmods.com/{NEXUS_GAME_DOMAIN}/mods/{mod_id}?tab=description#permissions")),
            });
        }
    }

    Err(AppError::Nexus(format!(
        "Could not load details for Nexus mod #{mod_id}."
    )))
}

/// Fetches the public archive contents tree — NO API KEY NEEDED!
/// 1. Primary: Nexus GraphQL v2 `modFileContents` (live-indexed file trees).
/// 2. Secondary fallback: Nexus `file-metadata.nexusmods.com` S3 JSON metadata.
pub async fn preview_nexus_file_contents(
    mod_id: i64,
    file_id: i64,
    file_name: Option<&str>,
) -> AppResult<NexusContentPreview> {
    let client = build_http_client()?;

    // 1. Primary: Nexus GraphQL v2 modFileContents (works without an API key!)
    let gql = r#"query GetFileContents($filter: ModFileContentSearchFilter, $count: Int) {
        modFileContents(filter: $filter, count: $count) {
            nodes {
                filePath
                fileName
                fileSize
            }
        }
    }"#;
    let vars = serde_json::json!({
        "filter": {
            "gameId": [{ "value": NEXUS_GAME_ID, "op": "EQUALS" }],
            "modId": [{ "value": mod_id, "op": "EQUALS" }],
            "fileId": [{ "value": file_id, "op": "EQUALS" }]
        },
        "count": 200
    });
    if let Ok(json) = send_nexus_gql_raw(&client, gql, vars).await {
        if let Some(arr) = json
            .pointer("/data/modFileContents/nodes")
            .and_then(|v| v.as_array())
        {
            let mut entries: Vec<String> = arr
                .iter()
                .filter_map(|n| {
                    n.get("filePath")
                        .and_then(|v| v.as_str())
                        .or_else(|| n.get("fileName").and_then(|v| v.as_str()))
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                })
                .collect();
            entries.sort();
            if !entries.is_empty() {
                let (detected_route, has_fomod) = classify_preview_paths(&entries);
                return Ok(NexusContentPreview {
                    mod_id,
                    file_id,
                    detected_route,
                    has_fomod,
                    entries: entries.into_iter().take(200).collect(),
                    note: None,
                });
            }
        }
    }

    // 2. Fallback: Nexus file-metadata CDN
    let mut candidate_urls = vec![format!(
        "https://file-metadata.nexusmods.com/file/nexus-files-s3-meta/{NEXUS_GAME_ID}/{mod_id}/{file_id}.json"
    )];
    if let Some(fname) = file_name.filter(|s| !s.trim().is_empty()) {
        let encoded = url::form_urlencoded::byte_serialize(fname.as_bytes()).collect::<String>();
        candidate_urls.push(format!(
            "https://file-metadata.nexusmods.com/file/nexus-files-s3-meta/{NEXUS_GAME_ID}/{mod_id}/{encoded}.json"
        ));
    }

    for url in candidate_urls {
        if let Ok(resp) = client.get(&url).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    let mut entries = Vec::new();
                    collect_meta_tree(&json, "", &mut entries);
                    let (detected_route, has_fomod) = classify_preview_paths(&entries);
                    return Ok(NexusContentPreview {
                        mod_id,
                        file_id,
                        detected_route,
                        has_fomod,
                        entries: entries.into_iter().take(200).collect(),
                        note: None,
                    });
                }
            }
        }
    }

    Ok(NexusContentPreview {
        mod_id,
        file_id,
        detected_route: "Unknown".into(),
        has_fomod: false,
        entries: Vec::new(),
        note: Some(
            "Nexus has not indexed the archive file tree for this upload yet (newly uploaded or very large archives may take a while). You can still inspect it on the Nexus mod page.".into(),
        ),
    })
}

async fn send_nexus_gql_raw(
    client: &reqwest::Client,
    gql: &str,
    variables: serde_json::Value,
) -> AppResult<serde_json::Value> {
    let mut req = client
        .post("https://api.nexusmods.com/v2/graphql")
        .json(&serde_json::json!({
            "query": gql,
            "variables": variables
        }));
    if let Some(api_key) = get_api_key() {
        req = req.header("apikey", api_key);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| AppError::Nexus(format!("Failed to reach Nexus Mods API: {e}")))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::Nexus(format!(
            "Nexus GraphQL returned {status}: {}",
            &body[..body.len().min(300)]
        )));
    }
    resp.json()
        .await
        .map_err(|e| AppError::Nexus(format!("Invalid JSON from Nexus API: {e}")))
}

fn parse_json_i64(v: &serde_json::Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
}

fn file_category_rank(cat: &str) -> u8 {
    match cat.to_uppercase().as_str() {
        "MAIN" => 0,
        "UPDATE" => 1,
        "OPTIONAL" => 2,
        "MISCELLANEOUS" => 3,
        "OLD_VERSION" => 4,
        _ => 5,
    }
}

fn extract_nexus_tags(n: &serde_json::Value) -> Vec<String> {
    n.get("tags")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|t| {
                    t.get("name")
                        .and_then(|v| v.as_str())
                        .or_else(|| t.as_str())
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_nexus_requirements(n: &serde_json::Value) -> Vec<NexusRequirement> {
    n.pointer("/modRequirements/nexusRequirements/nodes")
        .and_then(|r| r.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|r| {
                    let req_name = r.get("modName").and_then(|v| v.as_str())?.trim();
                    if req_name.is_empty() {
                        return None;
                    }
                    let req_mod_id = r.get("modId").and_then(parse_json_i64);
                    let url = r
                        .get("url")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.trim().is_empty())
                        .map(str::to_string)
                        .or_else(|| {
                            req_mod_id.map(|id| {
                                format!(
                                    "https://www.nexusmods.com/{NEXUS_GAME_DOMAIN}/mods/{id}"
                                )
                            })
                        });
                    Some(NexusRequirement {
                        mod_id: req_mod_id,
                        name: req_name.to_string(),
                        url,
                        notes: r
                            .get("notes")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        is_framework_hint: false,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_gql_mod_detail(
    mod_id: i64,
    n: &serde_json::Value,
    files: Vec<NexusModFile>,
) -> NexusModDetail {
    let uploader_name = n
        .pointer("/uploader/name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty());
    let author = n
        .get("author")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .or(uploader_name)
        .unwrap_or("Unknown")
        .to_string();
    let member_id = n.pointer("/uploader/memberId").and_then(parse_json_i64);
    let author_url = match member_id {
        Some(id) => format!("https://www.nexusmods.com/users/{id}"),
        None => format!(
            "https://www.nexusmods.com/profile/{}",
            uploader_name.unwrap_or(&author)
        ),
    };
    let name = n
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Untitled Mod")
        .to_string();
    let summary = n
        .get("summary")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let description = n
        .get("description")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&summary)
        .to_string();
    let category = n
        .pointer("/modCategory/name")
        .and_then(|v| v.as_str())
        .unwrap_or("Mod")
        .to_string();

    let mut requirements = parse_nexus_requirements(n);
    append_framework_hints(&name, &format!("{summary}\n{description}"), &mut requirements);

    let mut tags = extract_nexus_tags(n);
    for t in infer_mod_tags(&name, &format!("{summary}\n{description}"), &category, &requirements) {
        if !tags.iter().any(|x| x.eq_ignore_ascii_case(&t)) {
            tags.push(t);
        }
    }

    NexusModDetail {
        mod_id,
        name,
        summary,
        description,
        author,
        uploader_name: uploader_name.map(str::to_string),
        uploader_member_id: member_id,
        author_url,
        uploader_avatar: n
            .pointer("/uploader/avatar")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        version: n
            .get("version")
            .and_then(|v| v.as_str())
            .unwrap_or("1.0")
            .to_string(),
        endorsements: n.get("endorsements").and_then(parse_json_i64).unwrap_or(0),
        downloads: n.get("downloads").and_then(parse_json_i64).unwrap_or(0),
        unique_downloads: None,
        picture_url: n
            .get("pictureUrl")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        category,
        tags,
        requirements,
        created_at: n
            .get("createdAt")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        updated_at: n
            .get("updatedAt")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        page_url: format!("https://www.nexusmods.com/{NEXUS_GAME_DOMAIN}/mods/{mod_id}"),
        files,
        sources: vec!["nexus".into()],
        curseforge_mod_id: None,
        curseforge_url: None,
        curseforge_downloads: None,
        curseforge_updated_at: None,
        curseforge_summary: None,
        license: None,
        permissions_url: Some(format!("https://www.nexusmods.com/{NEXUS_GAME_DOMAIN}/mods/{mod_id}?tab=description#permissions")),
    }
}

fn collect_meta_tree(node: &serde_json::Value, prefix: &str, out: &mut Vec<String>) {
    if out.len() >= 250 {
        return;
    }
    if let Some(children) = node.get("children").and_then(|c| c.as_array()) {
        for child in children {
            let name = child
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let path = child
                .get("path")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| {
                    if prefix.is_empty() {
                        name.to_string()
                    } else {
                        format!("{prefix}/{name}")
                    }
                });
            let kind = child.get("type").and_then(|v| v.as_str()).unwrap_or("file");
            if kind == "directory" {
                collect_meta_tree(child, &path, out);
            } else if !path.is_empty() {
                out.push(path);
            }
        }
    }
}

fn classify_preview_paths(entries: &[String]) -> (String, bool) {
    let lower: Vec<String> = entries.iter().map(|e| e.to_lowercase().replace('\\', "/")).collect();
    let has_fomod = lower.iter().any(|p| p.ends_with("fomod/moduleconfig.xml"));
    if lower.iter().any(|p| p.ends_with("dwmapi.dll") || p.ends_with("ue4ss.dll")) {
        return ("UE4SS Core (Master)".into(), has_fomod);
    }
    if lower.iter().any(|p| p.contains("runeschema") && p.ends_with("runeschema.txt")) {
        return ("RuneSchema Core (Master)".into(), has_fomod);
    }
    if lower.iter().any(|p| p.ends_with("scripts/main.lua") || p.ends_with("dlls/main.dll")) {
        return ("UE4SS Mod".into(), has_fomod);
    }
    if lower.iter().any(|p| p.ends_with(".pak")) {
        return ("Vanilla Pak (~mods)".into(), has_fomod);
    }
    if lower.iter().any(|p| p.ends_with(".json") || p.ends_with(".jsonc")) {
        return ("RuneSchema Sub-Mod".into(), has_fomod);
    }
    ("Loose / Archive".into(), has_fomod)
}

fn infer_mod_tags(
    name: &str,
    summary: &str,
    category: &str,
    reqs: &[NexusRequirement],
) -> Vec<String> {
    let mut tags = Vec::new();
    let blob = format!("{name} {summary} {category}").to_lowercase();
    let mut push = |t: &str| {
        if !tags.iter().any(|x: &String| x.eq_ignore_ascii_case(t)) {
            tags.push(t.to_string());
        }
    };
    if !category.is_empty() && category != "Mod" {
        push(category);
    }
    if blob.contains("runeschema") || reqs.iter().any(|r| r.name.to_lowercase().contains("runeschema")) {
        push("RuneSchema");
    }
    if blob.contains("ue4ss") || blob.contains("lua") || reqs.iter().any(|r| r.name.to_lowercase().contains("ue4ss")) {
        push("UE4SS");
    }
    if blob.contains(".pak") || blob.contains("pak mod") || blob.contains("~mods") {
        push("Pak");
    }
    if blob.contains("co-op") || blob.contains("coop") || blob.contains("multiplayer") || blob.contains("server") {
        push("Co-op / Server");
    }
    if blob.contains("qol") || blob.contains("quality of life") || blob.contains("stack") || blob.contains("weight") {
        push("QoL");
    }
    if blob.contains("ui") || blob.contains("hud") || blob.contains("map") {
        push("UI");
    }
    tags
}

pub async fn endorse_nexus_mod(mod_id: i64, version: &str) -> AppResult<String> {
    if mod_id <= 0 {
        return Err(AppError::Nexus("Only Nexus Mods projects can be endorsed here.".into()));
    }
    let api_key = get_api_key().ok_or_else(|| {
        AppError::Nexus(
            "No Nexus API Key configured. Please open the mod page to endorse in your browser, or add your API key in Settings.".into(),
        )
    })?;
    let client = build_http_client()?;
    let url = format!(
        "https://api.nexusmods.com/v1/games/{NEXUS_GAME_DOMAIN}/mods/{mod_id}/endorse.json"
    );
    let resp = client
        .post(&url)
        .header("apikey", api_key)
        .form(&[("version", version)])
        .send()
        .await
        .map_err(|e| AppError::Nexus(e.to_string()))?;

    let status = resp.status();
    let body: serde_json::Value = resp.json().await.unwrap_or_default();
    let msg = body
        .get("message")
        .and_then(|m| m.as_str())
        .unwrap_or("Endorsement processed")
        .to_string();

    if status.is_success() {
        Ok(msg)
    } else {
        Err(AppError::Nexus(format!(
            "Could not endorse yet (HTTP {status}): {msg}"
        )))
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusUserEndorsement {
    pub mod_id: i64,
    pub status: String,
    pub timestamp: i64,
    pub version: Option<String>,
}

/// Fetches the signed-in user's Nexus Mods endorsements for RuneScape: Dragonwilds.
pub async fn get_nexus_user_endorsements() -> AppResult<Vec<NexusUserEndorsement>> {
    let api_key = get_api_key().ok_or_else(|| {
        AppError::Nexus("No Nexus API Key configured.".into())
    })?;
    let client = build_http_client()?;
    let resp = client
        .get("https://api.nexusmods.com/v1/user/endorsements.json")
        .header("apikey", api_key)
        .send()
        .await
        .map_err(|e| AppError::Nexus(e.to_string()))?;
    if !resp.status().is_success() {
        return Err(AppError::Nexus(format!(
            "Could not read Nexus endorsements (HTTP {}).",
            resp.status()
        )));
    }
    let items: Vec<serde_json::Value> = resp.json().await.unwrap_or_default();
    let mut out = Vec::new();
    for item in items {
        let domain = item
            .get("domain_name")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if !domain.eq_ignore_ascii_case(NEXUS_GAME_DOMAIN) {
            continue;
        }
        let Some(mod_id) = item.get("mod_id").and_then(|v| v.as_i64()) else {
            continue;
        };
        let status = item
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("Undecided")
            .to_string();
        let timestamp = item
            .get("timestamp")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let version = item
            .get("version")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        out.push(NexusUserEndorsement {
            mod_id,
            status,
            timestamp,
            version,
        });
    }
    Ok(out)
}

// Nexus mirror paths can be opaque. Use the response's suggested name when
// available, but never use a remote directory or guess the format from a token.
fn archive_leaf(value: &str) -> Option<String> {
    let name = value.trim();
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    if !matches!(ext.as_str(), "zip" | "7z" | "rar" | "sav" | "json" | "wgs")
        || name.starts_with('.')
        || name.len() > 190
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(char::is_control)
    {
        return None;
    }
    Some(name.to_owned())
}

fn decoded_leaf(value: &str) -> Option<String> {
    archive_leaf(&percent_encoding::percent_decode_str(value).decode_utf8().ok()?)
}

fn suggested_archive(disposition: Option<&str>, url: &Url) -> Option<String> {
    let mut plain = None;
    for param in disposition.unwrap_or_default().split(';').skip(1) {
        let Some((field, value)) = param.trim().split_once('=') else { continue };
        let value = value.trim().trim_matches('"');
        if field.trim().eq_ignore_ascii_case("filename*") {
            // RFC 8187 extended value, e.g. UTF-8'en'My%20Mod.7z
            let mut parts = value.splitn(3, '\'');
            if parts.next().is_some_and(|s| s.eq_ignore_ascii_case("utf-8")) {
                if let Some(name) = parts.nth(1).and_then(decoded_leaf) {
                    return Some(name);
                }
            }
        } else if field.trim().eq_ignore_ascii_case("filename") {
            plain = archive_leaf(value);
        }
    }
    plain.or_else(|| decoded_leaf(url.path_segments()?.next_back()?))
}

fn confirmed_archive(name: &str, signature: &[u8]) -> AppResult<String> {
    let extension = if signature.starts_with(b"PK\x03\x04") || signature.starts_with(b"PK\x05\x06") {
        "zip"
    } else if signature.starts_with(b"7z\xbc\xaf\x27\x1c") {
        "7z"
    } else if signature.starts_with(b"Rar!\x1a\x07\x00") || signature.starts_with(b"Rar!\x1a\x07\x01\x00") {
        "rar"
    } else if signature.starts_with(b"SAVE") || signature.starts_with(b"GVAS") {
        "sav"
    } else if signature.starts_with(&[255,254]) || signature.starts_with(&[239,187,191]) ||
        signature.iter().find(|b|!b.is_ascii_whitespace())==Some(&b'{') {
        "json"
    } else if name.to_ascii_lowercase().ends_with(".wgs") {
        "wgs"
    } else {
        return Err(AppError::Archive(
            "Nexus did not return a supported save or archive. Reopen the file page and retry the download.".into()
        ));
    };
    // Keep the provider's version and platform labels even if the suffix was wrong.
    Ok(Path::new(name).with_extension(extension).to_string_lossy().into_owned())
}

fn validate_nxm_signed_token<'a>(
    nxm: &'a NxmLink,
    now_ts: i64,
) -> AppResult<Option<(&'a str, &'a str)>> {
    match (&nxm.key, &nxm.expires) {
        (Some(k), Some(exp)) => {
            let kt = k.trim();
            let et = exp.trim();
            let exp_ts = et.parse::<i64>().ok().filter(|v| *v > 0);
            if kt.is_empty() || exp_ts.is_none() {
                return Err(AppError::Nexus(
                    "Invalid Nexus download link token. Click 'Mod Manager Download' on Nexus Mods for a fresh link."
                        .into(),
                ));
            }
            if let Some(ts) = exp_ts {
                if ts < now_ts {
                    return Err(AppError::Nexus(
                        "This Nexus download link has expired. Open the mod's Files tab and click 'Mod Manager Download' again."
                            .into(),
                    ));
                }
            }
            Ok(Some((kt, et)))
        }
        (None, None) => Ok(None),
        _ => Err(AppError::Nexus(
            "Incomplete Nexus download link token. Click 'Mod Manager Download' on Nexus Mods for a fresh link."
                .into(),
        )),
    }
}

pub async fn download_nxm_file<F>(
    nxm: &NxmLink,
    downloads_dir: &Path,
    mut on_progress: F,
) -> AppResult<(PathBuf, Option<String>, Option<String>, Option<String>)>
where
    F: FnMut(DownloadProgressEvent),
{
    let api_key = get_api_key().ok_or_else(|| {
        AppError::Nexus(
            "Please configure your Nexus Personal API Key in Settings to download nxm:// links automatically.".into(),
        )
    })?;
    let client = build_http_client()?;

    // 0. Validate any web-issued nxm:// signed token (key & expires).
    // If absent (direct in-app API request), Nexus Mods enforces account membership
    // server-side on /download_link.json (returning HTTP 401/403 for ineligible accounts).
    let signed_token = validate_nxm_signed_token(nxm, chrono::Utc::now().timestamp())?;

    // 1. Fetch mod metadata (best-effort)
    let meta_url = format!(
        "https://api.nexusmods.com/v1/games/{}/mods/{}.json",
        nxm.game_domain, nxm.mod_id
    );
    let (mod_name, mod_version, mod_author) = match client
        .get(&meta_url)
        .header("apikey", &api_key)
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => {
            let v: serde_json::Value = r.json().await.unwrap_or_default();
            (
                v.get("name").and_then(|s| s.as_str()).map(str::to_string),
                v.get("version").and_then(|s| s.as_str()).map(str::to_string),
                v.get("author").and_then(|s| s.as_str()).map(str::to_string),
            )
        }
        _ => (None, None, None),
    };

    // 2. Resolve CDN download link
    let dl_url = format!(
        "https://api.nexusmods.com/v1/games/{}/mods/{}/files/{}/download_link.json",
        nxm.game_domain, nxm.mod_id, nxm.file_id
    );
    let mut request = client.get(&dl_url).header("apikey", &api_key);
    if let Some((key, expires)) = signed_token {
        request = request.query(&[("key", key), ("expires", expires)]);
    }
    let resp = request.send().await.map_err(|e| {
        AppError::Nexus(format!("Failed to resolve Nexus download URL: {}", e.without_url()))
    })?;

    if !resp.status().is_success() {
        let status = resp.status();
        if matches!(status.as_u16(), 401 | 403) && nxm.key.is_none() {
            return Err(AppError::Nexus("Direct Nexus downloads require an eligible account. Open the provider page and choose Mod Manager Download to send the file to the launcher.".into()));
        }
        return Err(AppError::Nexus(format!("Nexus download link request failed (HTTP {status}).")));
    }

    let links: Vec<serde_json::Value> = resp
        .json()
        .await
        .map_err(|e| AppError::Nexus(format!("Invalid download_link response: {e}")))?;

    let is_trusted_nexus_cdn = |url: &url::Url| -> bool {
        url.scheme() == "https"
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.host_str().is_some_and(|host| {
                matches!(
                    host,
                    "www.nexusmods.com" | "nexusmods.com" | "nexus-cdn.com"
                ) || host.ends_with(".nexus-cdn.com")
                    || host
                        .strip_suffix(".nexusmods.com")
                        .is_some_and(|sub| sub == "files" || sub.ends_with("-files"))
            })
    };
    let mut mirror_urls: Vec<url::Url> = Vec::new();
    for entry in links.iter().take(4) {
        if let Some(uri) = entry.get("URI").and_then(|u| u.as_str()) {
            if let Ok(parsed) = url::Url::parse(uri) {
                if is_trusted_nexus_cdn(&parsed) {
                    mirror_urls.push(parsed);
                }
            }
        }
    }
    if mirror_urls.is_empty() {
        return Err(AppError::Nexus(if links.is_empty() {
            "No CDN download mirror returned by Nexus.".into()
        } else {
            "Nexus returned no trusted download mirror URL.".into()
        }));
    }

    std::fs::create_dir_all(downloads_dir)?;
    // The CDN can redirect within trusted Nexus hosts. Keep this client separate from credentialed API requests.
    let dl_client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(std::time::Duration::from_secs(30))
        .timeout(std::time::Duration::from_secs(1200))
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() >= 5 {
                attempt.error("Too many Nexus CDN redirects.")
            } else if !is_trusted_nexus_cdn(attempt.url()) {
                attempt.error("Blocked redirect to untrusted download host.")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|e| AppError::Nexus(format!("Failed to initialize download client: {e}")))?;

    const MAX_NEXUS_ARCHIVE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
    let mut last_mirror_err = None;
    let mut dl_resp_opt = None;
    for mirror in mirror_urls {
        match dl_client.get(mirror).send().await {
            Ok(r) if r.status().is_success() => {
                dl_resp_opt = Some(r);
                break;
            }
            Ok(r) => {
                last_mirror_err = Some(format!("Nexus CDN mirror returned HTTP {}.", r.status()));
            }
            Err(e) => {
                last_mirror_err = Some(format!("Failed to connect to Nexus mirror: {}", e.without_url()));
            }
        }
    }
    let dl_resp = dl_resp_opt.ok_or_else(|| {
        AppError::Nexus(
            last_mirror_err.unwrap_or_else(|| "All Nexus CDN download mirrors failed.".into()),
        )
    })?;
    let total_bytes = dl_resp.content_length();
    if total_bytes.is_some_and(|n| n > MAX_NEXUS_ARCHIVE_BYTES) {
        return Err(AppError::Nexus("Nexus archive exceeds 4 GB download limit.".into()));
    }
    let disposition = dl_resp.headers().get(reqwest::header::CONTENT_DISPOSITION)
        .and_then(|value| std::str::from_utf8(value.as_bytes()).ok());
    let file_name = suggested_archive(disposition, dl_resp.url())
        .unwrap_or_else(|| format!("nexus_{}_{}", nxm.mod_id, nxm.file_id));
    let mut signature = Vec::with_capacity(8);

    let pending = tempfile::Builder::new().suffix(".part").tempfile_in(downloads_dir)?;
    let mut file = tokio::fs::File::from_std(pending.reopen()?);
    let mut stream = dl_resp.bytes_stream();
    let mut downloaded = 0u64;
    let display_name = mod_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&file_name)
        .to_string();

    on_progress(DownloadProgressEvent {
        mod_id: nxm.mod_id,
        file_id: nxm.file_id,
        file_name: display_name.clone(),
        downloaded_bytes: 0,
        total_bytes,
        status: "downloading".into(),
        provider: Some("Nexus Mods".into()),
        current_file: Some(file_name.clone()),
        files_done: None,
        total_files: None,
    });

    let mut last_emit = Instant::now();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| AppError::Nexus(format!("Download interrupted: {}", e.without_url())))?;
        downloaded = downloaded.saturating_add(bytes.len() as u64);
        if downloaded > MAX_NEXUS_ARCHIVE_BYTES {
            return Err(AppError::Nexus("Nexus archive exceeded 4 GB download limit.".into()));
        }
        if signature.len() < 8 {
            signature.extend_from_slice(&bytes[..bytes.len().min(8 - signature.len())]);
        }
        file.write_all(&bytes).await?;
        if last_emit.elapsed() >= Duration::from_millis(60)
            || total_bytes.is_some_and(|total| downloaded >= total)
        {
            last_emit = Instant::now();
            on_progress(DownloadProgressEvent {
                mod_id: nxm.mod_id,
                file_id: nxm.file_id,
                file_name: display_name.clone(),
                downloaded_bytes: downloaded,
                total_bytes,
                status: "downloading".into(),
                provider: Some("Nexus Mods".into()),
                current_file: Some(file_name.clone()),
                files_done: None,
                total_files: None,
            });
        }
    }
    file.flush().await?;
    drop(file);
    if total_bytes.is_some_and(|size| size != downloaded) {
        return Err(AppError::Nexus("The Nexus download was incomplete. Please retry.".into()));
    }
    let file_name = confirmed_archive(&file_name, &signature)?;
    let out_path = downloads_dir.join(format!("{}-{file_name}", uuid::Uuid::new_v4()));
    pending.persist_noclobber(&out_path).map_err(|e| AppError::Io(e.error))?;

    on_progress(DownloadProgressEvent {
        mod_id: nxm.mod_id,
        file_id: nxm.file_id,
        file_name: display_name,
        downloaded_bytes: downloaded,
        total_bytes: total_bytes.or(Some(downloaded)),
        status: "extracting".into(),
        provider: Some("Nexus Mods".into()),
        current_file: Some(file_name),
        files_done: None,
        total_files: None,
    });

    Ok((out_path, mod_name, mod_version, mod_author))
}

fn is_trusted_nexus_cdn_url(url: &url::Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|host| {
            matches!(
                host,
                "www.nexusmods.com" | "nexusmods.com" | "nexus-cdn.com"
            ) || host.ends_with(".nexus-cdn.com")
                || host
                    .strip_suffix(".nexusmods.com")
                    .is_some_and(|sub| sub == "files" || sub.ends_with("-files"))
        })
}

/// Fetch a live RuneScape: Dragonwilds Nexus Collection by slug or URL.
///
/// 1. Queries Nexus GraphQL v2 `collectionRevision` (works for both Free & Premium accounts,
///    even without an API key).
/// 2. If a Nexus API key is configured and `downloadLink` is returned, fetches the official
///    Vortex `.7z` collection archive and extracts its `collection.json` manifest for full
///    Vortex fidelity (`modRules`, phases, FOMOD `choices`, `md5` hashes, `hashes[]`, `patches`).
/// 3. Seamlessly falls back to synthesizing a Vortex-compatible manifest from the live GraphQL
///    `modFiles` and `externalResources` if no API key is configured or `.7z` access is unavailable.
pub async fn fetch_nexus_collection(
    slug_or_url: &str,
    revision: Option<i64>,
) -> AppResult<serde_json::Value> {
    use sha2::{Digest, Sha256};
    use std::io::Read;

    let (slug, url_rev) = crate::collection::parse_collection_slug(slug_or_url).ok_or_else(|| {
        AppError::Nexus(
            "Enter a valid Nexus Collection URL or slug (for example: dxdk3y).".into(),
        )
    })?;
    let target_rev = revision.or(url_rev);
    let client = build_http_client()?;
    let api_key = get_api_key();

    const QUERY: &str = r#"query($slug: String!, $domain: String!, $revision: Int) {
      collectionRevision(slug: $slug, domainName: $domain, revision: $revision) {
        id
        revisionNumber
        downloadLink
        installationInfo
        collection {
          name
          slug
          summary
          user { name }
        }
        modFiles {
          fileId
          optional
          file {
            fileId
            name
            version
            sizeInBytes
            uri
            mod {
              modId
              name
              author
              summary
            }
          }
        }
        externalResources {
          id
          name
          resourceType
          resourceUrl
          instructions
          optional
          version
        }
      }
    }"#;

    let mut vars = serde_json::json!({
        "slug": slug,
        "domain": NEXUS_GAME_DOMAIN,
    });
    if let Some(rev) = target_rev {
        vars["revision"] = serde_json::json!(rev);
    }

    let mut req = client
        .post("https://api.nexusmods.com/v2/graphql")
        .timeout(Duration::from_secs(20))
        .json(&serde_json::json!({
            "query": QUERY,
            "variables": vars,
        }));
    if let Some(ref key) = api_key {
        if let Ok(mut hv) = reqwest::header::HeaderValue::from_str(key) {
            hv.set_sensitive(true);
            req = req.header("apikey", hv);
        }
    }

    let resp = req.send().await.map_err(|e| {
        AppError::Nexus(format!(
            "Could not reach Nexus Mods to load collection: {}",
            e.without_url()
        ))
    })?;
    if !resp.status().is_success() {
        return Err(AppError::Nexus(format!(
            "Nexus Mods returned HTTP {} while loading collection '{slug}'.",
            resp.status()
        )));
    }
    let payload: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| AppError::Nexus(format!("Unreadable Nexus collection response: {e}")))?;

    if let Some(errors) = payload.get("errors").and_then(|v| v.as_array()) {
        if !errors.is_empty() && payload["data"]["collectionRevision"].is_null() {
            let msg = errors[0]
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("Collection lookup failed.");
            return Err(AppError::Nexus(format!("Nexus Mods: {msg}")));
        }
    }

    let rev_obj = &payload["data"]["collectionRevision"];
    if rev_obj.is_null() || !rev_obj.is_object() {
        return Err(AppError::Nexus(format!(
            "Collection '{slug}' was not found for RuneScape: Dragonwilds on Nexus Mods."
        )));
    }

    let rev_number = rev_obj["revisionNumber"].as_i64();
    let col_info = &rev_obj["collection"];
    let col_name = col_info["name"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Dragonwilds collection")
        .to_string();
    let col_author = col_info["user"]["name"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let col_summary = col_info["summary"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let col_slug = col_info["slug"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&slug)
        .to_string();
    let source_url = format!(
        "https://www.nexusmods.com/games/{NEXUS_GAME_DOMAIN}/collections/{col_slug}"
    );

    // Attempt 1: If API key is configured and downloadLink is provided, fetch the official
    // Vortex collection .7z archive and extract collection.json for 100% Vortex manifest fidelity.
    let mut vortex_manifest: Option<(serde_json::Value, String)> = None;
    if let (Some(key), Some(dl_path)) = (
        api_key.as_deref(),
        rev_obj["downloadLink"]
            .as_str()
            .filter(|s| s.starts_with('/') && !s.starts_with("//")),
    ) {
        let dl_endpoint = format!("https://api.nexusmods.com{dl_path}");
        if let Ok(link_resp) = client
            .get(&dl_endpoint)
            .timeout(Duration::from_secs(15))
            .header("apikey", key)
            .header("accept", "application/json")
            .send()
            .await
        {
            if link_resp.status().is_success() {
                if let Ok(link_json) = link_resp.json::<serde_json::Value>().await {
                    let cdn_urls: Vec<url::Url> = link_json
                        .get("download_links")
                        .and_then(|v| v.as_array())
                        .into_iter()
                        .flatten()
                        .filter_map(|entry| entry.get("URI").and_then(|u| u.as_str()))
                        .filter_map(|uri| url::Url::parse(uri).ok())
                        .filter(is_trusted_nexus_cdn_url)
                        .take(3)
                        .collect();

                    if !cdn_urls.is_empty() {
                        if let Ok(dl_client) = reqwest::Client::builder()
                            .https_only(true)
                            .connect_timeout(Duration::from_secs(15))
                            .timeout(Duration::from_secs(45))
                            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                                if attempt.previous().len() >= 5 {
                                    attempt.error("Too many redirects")
                                } else if !is_trusted_nexus_cdn_url(attempt.url()) {
                                    attempt.error("Untrusted redirect")
                                } else {
                                    attempt.follow()
                                }
                            }))
                            .build()
                        {
                            const MAX_ARCHIVE_BYTES: usize = 16 * 1024 * 1024;
                            const MAX_MANIFEST_BYTES: u64 = 8 * 1024 * 1024;
                            for mirror in cdn_urls {
                                let Ok(r) = dl_client.get(mirror).send().await else {
                                    continue;
                                };
                                if !r.status().is_success() {
                                    continue;
                                }
                                if r.content_length()
                                    .is_some_and(|n| n > MAX_ARCHIVE_BYTES as u64)
                                {
                                    continue;
                                }
                                let Ok(archive_bytes) = r.bytes().await else {
                                    continue;
                                };
                                if archive_bytes.is_empty()
                                    || archive_bytes.len() > MAX_ARCHIVE_BYTES
                                {
                                    continue;
                                }
                                let extracted = tokio::task::spawn_blocking(move || {
                                    let tmp = tempfile::tempdir().ok()?;
                                    let archive_path = tmp.path().join("collection.7z");
                                    std::fs::write(&archive_path, &archive_bytes).ok()?;
                                    let mut manifest_bytes = Vec::new();
                                    let is_manifest = |n: &str| {
                                        n.rsplit(['/', '\\'])
                                            .next()
                                            .is_some_and(|s| {
                                                s.eq_ignore_ascii_case("collection.json")
                                            })
                                    };
                                    let _ = sevenz_rust::decompress_file_with_extract_fn(
                                        &archive_path,
                                        tmp.path(),
                                        |entry, mut reader, _| {
                                            if is_manifest(entry.name())
                                                && manifest_bytes.is_empty()
                                            {
                                                std::io::Read::by_ref(&mut reader)
                                                    .take(MAX_MANIFEST_BYTES + 1)
                                                    .read_to_end(&mut manifest_bytes)
                                                    .map_err(sevenz_rust::Error::io)?;
                                                return Ok(false);
                                            }
                                            std::io::copy(reader, &mut std::io::sink())
                                                .map_err(sevenz_rust::Error::io)?;
                                            Ok(true)
                                        },
                                    );
                                    if manifest_bytes.is_empty()
                                        || manifest_bytes.len() as u64 > MAX_MANIFEST_BYTES
                                    {
                                        return None;
                                    }
                                    let doc: serde_json::Value = serde_json::from_slice(
                                        manifest_bytes
                                            .strip_prefix(&[239, 187, 191])
                                            .unwrap_or(&manifest_bytes),
                                    )
                                    .ok()?;
                                    let stamp = hex::encode(Sha256::digest(&manifest_bytes));
                                    Some((doc, stamp))
                                })
                                .await
                                .ok()
                                .flatten();

                                if let Some((doc, stamp)) = extracted {
                                    vortex_manifest = Some((doc, stamp));
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let (mut planned, manifest_source) = if let Some((doc, stamp)) = vortex_manifest {
        match crate::collection::plan(&doc, stamp) {
            Ok(p) => (p, "vortex_archive"),
            Err(_) => {
                let (synth, stamp) =
                    synthesize_collection_doc(rev_obj, &col_name, col_author.as_deref(), col_summary.as_deref(), &source_url)?;
                (crate::collection::plan(&synth, stamp)?, "nexus_graphql")
            }
        }
    } else {
        let (synth, stamp) =
            synthesize_collection_doc(rev_obj, &col_name, col_author.as_deref(), col_summary.as_deref(), &source_url)?;
        (crate::collection::plan(&synth, stamp)?, "nexus_graphql")
    };

    if let Some(obj) = planned.as_object_mut() {
        obj.insert("slug".into(), serde_json::json!(col_slug));
        if let Some(rev) = rev_number {
            obj.insert("revision".into(), serde_json::json!(rev));
        }
        obj.insert("sourceUrl".into(), serde_json::json!(source_url));
        obj.insert("manifestSource".into(), serde_json::json!(manifest_source));
        if obj.get("summary").is_none_or(|v| v.is_null()) {
            if let Some(summary) = col_summary {
                obj.insert("summary".into(), serde_json::json!(summary));
            }
        }
        if obj.get("author").is_none_or(|v| v.is_null()) {
            if let Some(author) = col_author {
                obj.insert("author".into(), serde_json::json!(author));
            }
        }
    }
    Ok(planned)
}

fn synthesize_collection_doc(
    rev_obj: &serde_json::Value,
    name: &str,
    author: Option<&str>,
    summary: Option<&str>,
    source_url: &str,
) -> AppResult<(serde_json::Value, String)> {
    use sha2::{Digest, Sha256};

    let mut mods = Vec::new();
    if let Some(files) = rev_obj["modFiles"].as_array() {
        for entry in files {
            let optional = entry["optional"].as_bool().unwrap_or(false);
            let f = &entry["file"];
            let m = &f["mod"];
            let mod_id = parse_json_i64(&m["modId"]);
            let file_id = parse_json_i64(&f["fileId"]).or_else(|| parse_json_i64(&entry["fileId"]));
            let mod_name = m["name"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| f["name"].as_str().map(str::trim).filter(|s| !s.is_empty()))
                .unwrap_or("Unnamed mod");
            let version = f["version"].as_str().map(str::trim).filter(|s| !s.is_empty());
            let size_bytes = parse_json_i64(&f["sizeInBytes"]).filter(|&n| n > 0);
            let uri = f["uri"].as_str().map(str::trim).filter(|s| !s.is_empty());
            mods.push(serde_json::json!({
                "name": mod_name,
                "version": version,
                "optional": optional,
                "domainName": NEXUS_GAME_DOMAIN,
                "phase": 0,
                "source": {
                    "type": "nexus",
                    "modId": mod_id,
                    "fileId": file_id,
                    "fileSize": size_bytes,
                    "logicalFilename": uri.or_else(|| f["name"].as_str()),
                }
            }));
        }
    }
    if let Some(externals) = rev_obj["externalResources"].as_array() {
        for ext in externals {
            let ext_name = ext["name"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("External resource");
            let rtype = ext["resourceType"]
                .as_str()
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_else(|| "manual".into());
            let kind = match rtype.as_str() {
                "direct" => "direct",
                "browse" => "browse",
                _ => "manual",
            };
            mods.push(serde_json::json!({
                "name": ext_name,
                "version": ext["version"].as_str(),
                "optional": ext["optional"].as_bool().unwrap_or(false),
                "domainName": NEXUS_GAME_DOMAIN,
                "phase": 0,
                "instructions": ext["instructions"].as_str(),
                "source": {
                    "type": kind,
                    "url": ext["resourceUrl"].as_str(),
                }
            }));
        }
    }
    let doc = serde_json::json!({
        "info": {
            "name": name,
            "author": author,
            "summary": summary,
            "domainName": NEXUS_GAME_DOMAIN,
            "sourceUrl": source_url,
            "installInstructions": rev_obj["installationInfo"].as_str(),
        },
        "mods": mods,
        "modRules": []
    });
    let bytes = serde_json::to_vec(&doc)?;
    let stamp = hex::encode(Sha256::digest(&bytes));
    Ok((doc, stamp))
}

fn build_http_client() -> AppResult<reqwest::Client> {
    use reqwest::header::{HeaderMap, HeaderValue};
    let mut identity = HeaderMap::new();
    identity.insert("application-name", HeaderValue::from_static("Dragonwilds Sync"));
    identity.insert("application-version", HeaderValue::from_static(env!("CARGO_PKG_VERSION")));
    reqwest::Client::builder()
        .default_headers(identity)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("Dragonwilds-Sync/", env!("CARGO_PKG_VERSION"), " (Windows; Tauri)"))
        .build()
        .map_err(|e| AppError::Nexus(e.to_string()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModChangelogVersion {
    pub version: String,
    pub entries: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
    /// "nexus" | "curseforge" | "file_notes"
    pub source: String,
}

static MOD_CHANGELOG_CACHE: OnceLock<
    std::sync::Mutex<HashMap<String, (std::time::Instant, Vec<ModChangelogVersion>)>>,
> = OnceLock::new();

fn compare_version_desc(a: &str, b: &str) -> std::cmp::Ordering {
    let parse = |s: &str| -> Vec<u64> {
        s.trim()
            .trim_start_matches(['v', 'V'])
            .split(|c: char| !c.is_ascii_digit())
            .filter(|p| !p.is_empty())
            .filter_map(|p| p.parse::<u64>().ok())
            .collect()
    };
    let va = parse(a);
    let vb = parse(b);
    for i in 0..va.len().max(vb.len()) {
        let da = *va.get(i).unwrap_or(&0);
        let db = *vb.get(i).unwrap_or(&0);
        if da != db {
            return db.cmp(&da);
        }
    }
    b.cmp(a)
}

pub(crate) fn parse_nexus_changelogs_json(val: &serde_json::Value) -> Vec<ModChangelogVersion> {
    let Some(map) = val.as_object() else {
        return Vec::new();
    };
    let mut out: Vec<ModChangelogVersion> = map
        .iter()
        .filter_map(|(ver, raw)| {
            let entries: Vec<String> = match raw {
                serde_json::Value::Array(arr) => arr
                    .iter()
                    .filter_map(|v| v.as_str().map(str::trim))
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect(),
                serde_json::Value::String(s) if !s.trim().is_empty() => s
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .map(str::to_string)
                    .collect(),
                _ => Vec::new(),
            };
            if entries.is_empty() {
                return None;
            }
            Some(ModChangelogVersion {
                version: ver.trim().to_string(),
                entries,
                html: None,
                source: "nexus".into(),
            })
        })
        .collect();
    out.sort_by(|a, b| compare_version_desc(&a.version, &b.version));
    out
}

pub async fn get_mod_changelogs(
    nexus_mod_id: Option<i64>,
    curseforge_mod_id: Option<i64>,
) -> AppResult<Vec<ModChangelogVersion>> {
    let nx_id = nexus_mod_id.filter(|id| *id > 0);
    let cf_id = curseforge_mod_id.filter(|id| *id > 0);
    if nx_id.is_none() && cf_id.is_none() {
        return Ok(Vec::new());
    }

    let cache_key = format!("nx:{}:cf:{}", nx_id.unwrap_or(0), cf_id.unwrap_or(0));
    let cache = MOD_CHANGELOG_CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some((at, list)) = guard.get(&cache_key) {
            if at.elapsed() < std::time::Duration::from_secs(600) {
                return Ok(list.clone());
            }
        }
    }

    let client = build_http_client()?;
    let mut results: Vec<ModChangelogVersion> = Vec::new();

    // 1. Nexus Mods REST v1 changelogs.json (when API key is configured)
    if let (Some(mod_id), Some(api_key)) = (nx_id, get_api_key()) {
        let url = format!(
            "https://api.nexusmods.com/v1/games/{NEXUS_GAME_DOMAIN}/mods/{mod_id}/changelogs.json"
        );
        if let Ok(resp) = client.get(&url).header("apikey", &api_key).send().await {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<serde_json::Value>().await {
                    results = parse_nexus_changelogs_json(&val);
                }
            }
        }
    }

    // 2. CurseForge file changelogs (when CF mod ID & CF API key are available and Nexus had none)
    if results.is_empty() {
        if let (Some(project_id), Some(cf_key)) = (cf_id, crate::curseforge::get_curseforge_api_key()) {
            let files_url = format!(
                "https://api.curseforge.com/v1/mods/{project_id}/files?pageSize=4"
            );
            if let Ok(resp) = client
                .get(&files_url)
                .header("x-api-key", &cf_key)
                .header("Accept", "application/json")
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        if let Some(files) = json.get("data").and_then(|v| v.as_array()) {
                            for f in files.iter().take(3) {
                                let Some(fid) = f.get("id").and_then(|v| v.as_i64()) else {
                                    continue;
                                };
                                let label = f
                                    .get("displayName")
                                    .and_then(|v| v.as_str())
                                    .filter(|s| !s.trim().is_empty())
                                    .unwrap_or("Latest Release")
                                    .to_string();
                                let cl_url = format!(
                                    "https://api.curseforge.com/v1/mods/{project_id}/files/{fid}/changelog"
                                );
                                if let Ok(cl_resp) = client
                                    .get(&cl_url)
                                    .header("x-api-key", &cf_key)
                                    .header("Accept", "application/json")
                                    .send()
                                    .await
                                {
                                    if cl_resp.status().is_success() {
                                        if let Ok(cl_json) = cl_resp.json::<serde_json::Value>().await {
                                            if let Some(html) = cl_json
                                                .get("data")
                                                .and_then(|v| v.as_str())
                                                .map(str::trim)
                                                .filter(|s| !s.is_empty())
                                            {
                                                results.push(ModChangelogVersion {
                                                    version: label,
                                                    entries: Vec::new(),
                                                    html: Some(html.to_string()),
                                                    source: "curseforge".into(),
                                                });
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 3. Fallback to latest active Nexus file description (works even WITHOUT an API key!)
    if results.is_empty() {
        if let Some(mod_id) = nx_id {
            if let Ok(files) = files_for_project(mod_id, false).await {
                if let Some(latest) = files.iter().find(|f| !f.description.trim().is_empty()) {
                    let lines: Vec<String> = latest
                        .description
                        .lines()
                        .map(str::trim)
                        .filter(|l| !l.is_empty())
                        .map(str::to_string)
                        .collect();
                    if !lines.is_empty() {
                        results.push(ModChangelogVersion {
                            version: if latest.version.trim().is_empty() {
                                latest.name.clone()
                            } else {
                                latest.version.clone()
                            },
                            entries: lines,
                            html: None,
                            source: "file_notes".into(),
                        });
                    }
                }
            }
        }
    }

    if let Ok(mut guard) = cache.lock() {
        guard.insert(cache_key, (std::time::Instant::now(), results.clone()));
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nexus_uses_response_filename_on_opaque_mirrors() {
        let url = Url::parse("https://cf-files.nexusmods.com/opaque?token=ignored").unwrap();
        let cd = r#"attachment; filename="UE4SS Steam-935.zip""#;
        assert_eq!(suggested_archive(Some(cd), &url).as_deref(), Some("UE4SS Steam-935.zip"));
        let utf8 = "attachment; filename=old.zip; FILENAME*=UTF-8'en'New%20Mod%2B.7z";
        assert_eq!(suggested_archive(Some(utf8), &url).as_deref(), Some("New Mod+.7z"));
        let path = Url::parse("https://example.org/mods/Server%20Pack.rar?key=ignored").unwrap();
        assert_eq!(suggested_archive(None, &path).as_deref(), Some("Server Pack.rar"));
        assert!(suggested_archive(None, &url).is_none());
    }

    #[test]
    fn nexus_rejects_remote_paths_and_detects_all_three_archive_types() {
        let url = Url::parse("https://example.org/download").unwrap();
        for field in ["filename=../bad.zip", r"filename=C:\bad.zip", "filename=x.exe",
                      "filename*=utf-8''..%2Fbad.7z", "filename=x:ads.rar"] {
            assert!(suggested_archive(Some(&format!("attachment; {field}")), &url).is_none());
        }
        assert_eq!(confirmed_archive("nexus_1_2", b"PK\x03\x04").unwrap(), "nexus_1_2.zip");
        assert_eq!(confirmed_archive("Mod.zip", b"7z\xbc\xaf\x27\x1c").unwrap(), "Mod.7z");
        assert_eq!(confirmed_archive("Mod", b"Rar!\x1a\x07\x00").unwrap(), "Mod.rar");
        assert_eq!(confirmed_archive("Mod", b"Rar!\x1a\x07\x01\x00").unwrap(), "Mod.rar");
        assert_eq!(confirmed_archive("World",b"SAVE").unwrap(),"World.sav");
        assert_eq!(confirmed_archive("Player",br#"{"meta""#).unwrap(),"Player.json");
        assert!(confirmed_archive("Mod.zip", b"<html>").is_err());
        assert!(confirmed_archive("Mod.zip", b"").is_err());
    }

    #[test]
    fn summaries_exclude_credentials_and_personal_fields() {
        let mut value = serde_json::json!({"user_id":12,"email":"private","key":"private","is_premium":true});
        let summary = account_summary(&value).unwrap();
        assert!(summary.contains("Premium") && summary.contains("#12") && !summary.contains("private"));
        value["is_premium"] = false.into();
        assert!(account_summary(&value).unwrap().contains("Manual Download"));
        value["user_id"] = 0.into();
        assert!(account_summary(&value).is_err());
    }

    #[tokio::test]
    async fn never_endorse_a_curseforge_project() {
        for id in [-123, 0] {
            assert!(endorse_nexus_mod(id, "1").await.unwrap_err().to_string().contains("Only Nexus"));
        }
    }

    #[test]
    fn verification_requires_a_real_account_id() {
        assert!(verify_user_response(&serde_json::json!({"user_id":123})).is_ok());
        assert!(verify_user_response(&serde_json::json!({"user_id":0})).is_err());
        assert!(verify_user_response(&serde_json::json!({"key":"ignored"})).is_err());
    }

    #[test]
    fn parses_free_and_premium_nxm_links() {
        let uri = "nxm://runescapedragonwilds/mods/142/files/987?key=abc123&expires=1900000000&user_id=55";
        let parsed = parse_nxm_uri(uri).unwrap();
        assert_eq!(parsed.game_domain, "runescapedragonwilds");
        assert_eq!(parsed.mod_id, 142);
        assert_eq!(parsed.file_id, 987);
        assert_eq!(parsed.key.as_deref(), Some("abc123"));
        assert_eq!(parsed.expires.as_deref(), Some("1900000000"));
        assert_eq!(parsed.user_id.as_deref(), Some("55"));
    }

    #[test]
    fn parses_graphql_detail_with_string_req_ids_and_tags() {
        let sample = serde_json::json!({
            "modId": 548,
            "name": "Mod Menu",
            "summary": "In-game settings",
            "description": "[b]Install[/b] via UE4SS",
            "author": "AuthorA",
            "version": "2.0.3",
            "endorsements": 120,
            "downloads": 4500,
            "modCategory": { "name": "User Interface" },
            "tags": [{ "name": "AI Assisted" }],
            "uploader": { "memberId": 999, "name": "AuthorA" },
            "modRequirements": {
                "nexusRequirements": {
                    "nodes": [
                        {
                            "modId": "935",
                            "modName": "UE4SS Latest Version",
                            "notes": "Required",
                            "url": "",
                            "externalRequirement": false
                        }
                    ]
                }
            }
        });
        let detail = parse_gql_mod_detail(548, &sample, vec![]);
        assert_eq!(detail.name, "Mod Menu");
        assert!(detail.tags.iter().any(|t| t == "AI Assisted"));
        assert_eq!(detail.requirements.len(), 1);
        assert_eq!(detail.requirements[0].mod_id, Some(935));
        assert_eq!(
            detail.requirements[0].url.as_deref(),
            Some("https://www.nexusmods.com/runescapedragonwilds/mods/935")
        );
        let stats = parse_live_stats_csv("4,95342,50811,171388\n548,4500,3120,9000\n");
        assert_eq!(stats.get(&4), Some(&(95342, 50811)));
        assert_eq!(stats.get(&548), Some(&(4500, 3120)));
    }

    #[tokio::test]
    async fn blocks_non_premium_keyless_and_expired_or_partial_nxm_tokens() {
        let now = 1_800_000_000i64;
        // 1. Partial token (key without expires) must fail immediately
        let partial = parse_nxm_uri("nxm://runescapedragonwilds/mods/142/files/987?key=abc123").unwrap();
        let err = validate_nxm_signed_token(&partial, now)
            .unwrap_err()
            .to_string();
        assert!(err.contains("Incomplete"), "unexpected error: {err}");

        // 2. Expired token must fail immediately
        let expired = parse_nxm_uri("nxm://runescapedragonwilds/mods/142/files/987?key=abc123&expires=1000").unwrap();
        let err2 = validate_nxm_signed_token(&expired, now)
            .unwrap_err()
            .to_string();
        assert!(err2.contains("expired"), "unexpected error: {err2}");

        // 3. Valid future web-signed nxm:// token passes token validation
        let valid = parse_nxm_uri("nxm://runescapedragonwilds/mods/142/files/987?key=abc123&expires=1900000000").unwrap();
        assert_eq!(
            validate_nxm_signed_token(&valid, now).unwrap(),
            Some(("abc123", "1900000000"))
        );

        // 4. Keyless link returns None (deferred to Nexus /download_link.json server-side membership check)
        let keyless = parse_nxm_uri("nxm://runescapedragonwilds/mods/142/files/987").unwrap();
        assert_eq!(validate_nxm_signed_token(&keyless, now).unwrap(), None);
    }

    #[test]
    fn parses_and_sorts_nexus_changelogs_newest_first() {
        let sample = serde_json::json!({
            "1.0.7.2": ["Minor fix"],
            "1.0.7.3": ["Added LogicMods loader", "Fixed startup crash"],
            "1.0.6": []
        });
        let parsed = parse_nexus_changelogs_json(&sample);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].version, "1.0.7.3");
        assert_eq!(parsed[0].entries.len(), 2);
        assert_eq!(parsed[1].version, "1.0.7.2");
    }

    #[test]
    fn extracts_dragonwilds_sync_and_donation_links_from_mod_text() {
        let desc = "Install cleanly with Dragonwilds: Sync! Join the RSDW Modding Community! Support development on [url=https://ko-fi.com/jonesing4space]Ko-fi[/url] or https://www.patreon.com/jonesing4space.";
        let (sync_ok, community_ok, links, has_mention) = extract_mod_verbiage_signals(&[desc]);
        assert!(sync_ok);
        assert!(community_ok);
        assert!(has_mention);
        assert_eq!(links.len(), 2);
        assert_eq!(links[0].provider, "kofi");
        assert_eq!(links[0].url, "https://ko-fi.com/jonesing4space");
        assert_eq!(links[1].provider, "patreon");
        assert_eq!(links[1].url, "https://www.patreon.com/jonesing4space");
    }
}
