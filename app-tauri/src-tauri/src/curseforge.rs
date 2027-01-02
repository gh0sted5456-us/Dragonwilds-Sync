use crate::error::{AppError, AppResult};
use crate::nexus::{NexusModCard, NexusModDetail, NexusModFile};

#[path = "curseforge_catalog.rs"]
pub mod catalog;

const CF_KEYRING_SERVICE: &str = "dragonwilds-launcher";
const CF_KEYRING_USER: &str = "curseforge_api_key";

// Confirmed by /v1/mods/1700528 (Mod Menu) and /v1/mods/search.
// /v1/games can omit accessible titles for the same API key.
const DRAGONWILDS_GAME_ID: i64 = 104924;

pub fn clean_api_key(api_key: &str) -> &str {
    api_key.trim().trim_matches('"').trim_matches('\'').trim()
}

pub fn save_curseforge_api_key(cleaned: &str) -> AppResult<()> {
    let entry = keyring::Entry::new(CF_KEYRING_SERVICE, CF_KEYRING_USER)
        .map_err(|e| AppError::CurseForge(format!("Keyring error: {e}")))?;
    if cleaned.is_empty() {
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(AppError::CurseForge(format!("Failed to remove saved key: {e}"))),
        }
    } else {
        entry
            .set_password(cleaned)
            .map_err(|e| AppError::CurseForge(format!("Failed to save CurseForge API key: {e}")))?;
    }
    Ok(())
}

pub fn get_curseforge_api_key() -> Option<String> {
    if std::env::var("RSDW_CF_BROWSER_ONLY").as_deref() == Ok("1") {
        return None;
    }
    keyring::Entry::new(CF_KEYRING_SERVICE, CF_KEYRING_USER)
        .ok()
        .and_then(|entry| entry.get_password().ok())
        .map(|key| clean_api_key(&key).to_owned())
        .filter(|key| !key.is_empty())
}

fn personal_key() -> AppResult<String> {
    get_curseforge_api_key().ok_or_else(|| AppError::CurseForge(
        "Open CurseForge in Sync’s browser or add your own key in Settings → Mod sources.".into(),
    ))
}

fn build_cf_client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(12))
        .user_agent(concat!("Dragonwilds-Sync/", env!("CARGO_PKG_VERSION"), " (Windows; Tauri)"))
        .build()
        .map_err(|e| AppError::CurseForge(e.to_string()))
}

/// Validates a key before replacing a saved credential.
pub async fn verify_curseforge_connection(api_key: &str) -> AppResult<String> {
    let client = build_cf_client()?;
    let game_id = DRAGONWILDS_GAME_ID;
    let mut value = reqwest::header::HeaderValue::from_str(api_key)
        .map_err(|_| AppError::CurseForge("Paste your key on one line.".into()))?;
    value.set_sensitive(true);
    let resp = client
        .get("https://api.curseforge.com/v1/mods/search")
        .header("x-api-key", value)
        .header("Accept", "application/json")
        .query(&[
            ("gameId", game_id.to_string()),
            ("pageSize", "1".to_string()),
        ])
        .send()
        .await
        .map_err(|e| AppError::CurseForge(format!("CurseForge test request failed: {e}")))?;
    if !resp.status().is_success() {
        let message = match resp.status().as_u16() {
            401 | 403 => "CurseForge rejected the key. Check that your key has Dragonwilds access.",
            429 => "CurseForge is limiting requests. Wait a few minutes and retry.",
            _ => "CurseForge could not verify this key. Try again later.",
        };
        return Err(AppError::CurseForge(message.into()));
    }
    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| AppError::CurseForge(e.to_string()))?;
    if json.pointer("/data/0/gameId").and_then(|v| v.as_i64()) != Some(game_id) {
        return Err(AppError::CurseForge("Could not verify Dragonwilds access. Your saved key is unchanged.".into()));
    }
    let total = json
        .pointer("/pagination/totalCount")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    Ok(format!(
        "CurseForge connected — RuneScape: Dragonwilds (Game ID {game_id}, {total} live mods found)."
    ))
}

pub async fn search_curseforge_mods(
    query: &str,
    sort_by: &str,
    page: i64,
) -> AppResult<Vec<NexusModCard>> {
    search_category(query, sort_by, page, "all").await
}
pub async fn search_category(
    query: &str,
    sort_by: &str,
    page: i64,
    category: &str,
) -> AppResult<Vec<NexusModCard>> {
    let api_key = personal_key()?;
    let client = build_cf_client()?;
    let cat_id = catalog::category_id(category);
    let trimmed_query = query.trim();

    // CurseForge's LastUpdated (3), ReleasedDate (11), and Popularity (2) feeds each
    // surface different subsets of recently published/updated mods. On page 1 of a
    // catalog browse (empty query), combine the relevant live feeds and deduplicate by
    // project ID so brand-new and newly updated CurseForge mods never slip through.
    if page <= 1 && trimmed_query.is_empty() {
        let mut combined: Vec<NexusModCard> = Vec::new();
        let mut seen = std::collections::HashSet::<i64>::new();
        let mut push_batch = |raw: Vec<serde_json::Value>| {
            for item in raw {
                if let Some(card) = parse_cf_mod_card(item) {
                    if let Some(cf_id) = card.curseforge_mod_id {
                        if seen.insert(cf_id) {
                            combined.push(card);
                        }
                    }
                }
            }
        };

        match sort_by {
            "updated" | "latest" | "all" => {
                let (updated_res, released_res) = tokio::join!(
                    live_page_with_sort(&client, &api_key, "", "3", 1, 40, cat_id),
                    live_page_with_sort(&client, &api_key, "", "11", 1, 40, cat_id),
                );
                match (updated_res, released_res) {
                    (Ok(upd), Ok(rel)) => {
                        if sort_by == "latest" {
                            push_batch(rel);
                            push_batch(upd);
                        } else {
                            push_batch(upd);
                            push_batch(rel);
                        }
                    }
                    (Ok(upd), Err(_)) => push_batch(upd),
                    (Err(_), Ok(rel)) => push_batch(rel),
                    (Err(err), Err(_)) => return Err(err),
                }
                sort_cards(&mut combined, if sort_by == "all" { "updated" } else { sort_by });
                combined.truncate(40);
                return Ok(combined);
            }
            "endorsements" => {
                let (pop_res, upd_res, rel_res) = tokio::join!(
                    live_page_with_sort(&client, &api_key, "", "2", 1, 40, cat_id),
                    live_page_with_sort(&client, &api_key, "", "3", 1, 20, cat_id),
                    live_page_with_sort(&client, &api_key, "", "11", 1, 20, cat_id),
                );
                match pop_res {
                    Ok(pop) => {
                        push_batch(pop);
                        if let Ok(upd) = upd_res {
                            push_batch(upd);
                        }
                        if let Ok(rel) = rel_res {
                            push_batch(rel);
                        }
                    }
                    Err(err) => {
                        let upd = upd_res.ok().unwrap_or_default();
                        let rel = rel_res.ok().unwrap_or_default();
                        if upd.is_empty() && rel.is_empty() {
                            return Err(err);
                        }
                        push_batch(upd);
                        push_batch(rel);
                    }
                }
                combined.truncate(40);
                return Ok(combined);
            }
            _ => {}
        }
    }

    let sort_field = cf_sort_field(sort_by);
    let batch = live_page_with_sort(&client, &api_key, trimmed_query, sort_field, page, 40, cat_id).await?;
    let mut cards: Vec<NexusModCard> = batch.into_iter().filter_map(parse_cf_mod_card).collect();
    if matches!(sort_by, "updated" | "latest" | "downloads" | "all") {
        sort_cards(&mut cards, if sort_by == "all" { "updated" } else { sort_by });
    }
    cards.truncate(40);
    Ok(cards)
}

fn cf_sort_field(sort_by: &str) -> &'static str {
    // CurseForge sortField: 2 = Popularity, 3 = LastUpdated, 6 = TotalDownloads, 11 = ReleasedDate
    match sort_by {
        "updated" | "all" => "3",
        "latest" => "11",
        "downloads" => "6",
        _ => "2",
    }
}

async fn live_page_with_sort(
    client: &reqwest::Client,
    api_key: &str,
    query: &str,
    sort_field: &str,
    page: i64,
    page_size: i64,
    category: Option<i64>,
) -> AppResult<Vec<serde_json::Value>> {
    let game_id = DRAGONWILDS_GAME_ID;
    let clamped_size = page_size.clamp(1, 50);
    let index = (page.clamp(1, 10000) - 1) * clamped_size;

    let mut req = client
        .get("https://api.curseforge.com/v1/mods/search")
        .header("x-api-key", api_key)
        .header("Accept", "application/json")
        .query(&[
            ("gameId", game_id.to_string()),
            ("sortField", sort_field.to_string()),
            ("sortOrder", "desc".to_string()),
            ("pageSize", clamped_size.to_string()),
            ("index", index.to_string()),
        ]);
    if let Some(id) = category {
        req = req.query(&[("categoryId", id)]);
    }
    if !query.trim().is_empty() {
        req = req.query(&[("searchFilter", query.trim().to_string())]);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| AppError::CurseForge(format!("CurseForge search failed: {e}")))?;
    if !resp.status().is_success() {
        return Err(AppError::CurseForge(format!(
            "CurseForge search returned HTTP {}",
            resp.status()
        )));
    }
    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| AppError::CurseForge(e.to_string()))?;

    let arr = json
        .get("data")
        .and_then(|d| d.as_array())
        .cloned()
        .unwrap_or_default();

    Ok(arr)
}

#[tauri::command]
pub async fn curseforge_project_for_slug(slug:String) -> AppResult<i64> {
    if slug.is_empty() || slug.len()>200 || !slug.bytes().all(|b|b.is_ascii_alphanumeric() || b==b'-' || b==b'_'){
        return Err(AppError::CurseForge("Invalid Dragonwilds project link.".into()));
    }
    let key=personal_key()?;
    let value:serde_json::Value=build_cf_client()?.get("https://api.curseforge.com/v1/mods/search")
        .header("x-api-key",key)
        .query(&[("gameId",DRAGONWILDS_GAME_ID.to_string()),("slug",slug.clone())])
        .send().await.map_err(|_|AppError::CurseForge("CurseForge is unavailable.".into()))?
        .json().await.map_err(|_|AppError::CurseForge("Unreadable CurseForge response.".into()))?;
    value["data"].as_array().into_iter().flatten().find(|m|m["gameId"]==DRAGONWILDS_GAME_ID && m["slug"]==slug)
        .and_then(|m|m["id"].as_i64()).filter(|id|*id>0)
        .ok_or_else(||AppError::CurseForge("No exact Dragonwilds project found. Check the link and your API key.".into()))
}

pub async fn get_curseforge_mod_detail(cf_mod_id: i64) -> AppResult<NexusModDetail> {
    let api_key = personal_key()?;
    let client = build_cf_client()?;

    let mod_resp = client
        .get(format!("https://api.curseforge.com/v1/mods/{cf_mod_id}"))
        .header("x-api-key", &api_key)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| AppError::CurseForge(e.to_string()))?;
    let mod_json: serde_json::Value = mod_resp
        .json()
        .await
        .map_err(|e| AppError::CurseForge(e.to_string()))?;
    let data = mod_json
        .get("data")
        .cloned()
        .ok_or_else(|| AppError::CurseForge(format!("CurseForge mod #{cf_mod_id} not found")))?;

    let card = parse_cf_mod_card(data.clone())
        .ok_or_else(|| AppError::CurseForge("Invalid CurseForge mod payload".into()))?;

    // Fetch full HTML description
    let desc_html = match client
        .get(format!(
            "https://api.curseforge.com/v1/mods/{cf_mod_id}/description"
        ))
        .header("x-api-key", &api_key)
        .header("Accept", "application/json")
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|v| v.get("data").and_then(|d| d.as_str()).map(str::to_string))
            .unwrap_or_else(|| card.summary.clone()),
        _ => card.summary.clone(),
    };

    // Fetch files
    let mut files = match client
        .get(format!(
            "https://api.curseforge.com/v1/mods/{cf_mod_id}/files"
        ))
        .header("x-api-key", &api_key)
        .header("Accept", "application/json")
        .query(&[("pageSize", "20")])
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|v| v.get("data").and_then(|d| d.as_array()).cloned())
            .map(|arr| files_from_json(arr, cf_mod_id))
            .unwrap_or_default(),
        _ => Vec::new(),
    };

    for file in &mut files {
        file.primary = data["mainFileId"].as_i64() == Some(file.file_id);
    }
    let allow_dist = data["allowModDistribution"].as_bool();
    if allow_dist == Some(false) {
        for file in &mut files {
            file.description.clear()
        }
    }
    let cf_license = match allow_dist {
        Some(false) => Some("CurseForge · Distribution restricted (website downloads only)".into()),
        Some(true) => Some("CurseForge · Direct distribution allowed".into()),
        None => None,
    };
    let perms_url = card.curseforge_url.clone().or_else(|| Some(card.page_url.clone()));
    Ok(NexusModDetail {
        mod_id: -cf_mod_id,
        name: card.name,
        summary: card.summary,
        description: desc_html,
        author: card.author,
        uploader_name: card.uploader_name,
        uploader_member_id: card.uploader_member_id,
        author_url: card.author_url,
        uploader_avatar: card.uploader_avatar,
        version: card.version,
        endorsements: card.endorsements,
        downloads: card.downloads,
        unique_downloads: card.unique_downloads,
        picture_url: card.picture_url,
        category: card.category,
        tags: card.tags,
        requirements: card.requirements,
        created_at: card.created_at,
        updated_at: card.updated_at,
        page_url: card.page_url,
        files,
        sources: card.sources,
        curseforge_mod_id: Some(cf_mod_id),
        curseforge_url: card.curseforge_url,
        curseforge_downloads: card.curseforge_downloads,
        curseforge_updated_at: card.curseforge_updated_at,
        curseforge_summary: card.curseforge_summary,
        license: cf_license,
        permissions_url: perms_url,
    })
}

fn files_from_json(arr: Vec<serde_json::Value>, id: i64) -> Vec<NexusModFile> {
    arr.into_iter()
        .filter_map(|f| {
            if f["gameId"] != DRAGONWILDS_GAME_ID || f["modId"] != id || f["isAvailable"] == false {
                return None;
            }
            let file_id = f.get("id")?.as_i64()?;
            let fname = f
                .get("fileName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let display = f
                .get("displayName")
                .and_then(|v| v.as_str())
                .unwrap_or(&fname)
                .to_string();
            let size_bytes = f.get("fileLength").and_then(|v| v.as_i64()).unwrap_or(0);
            let uploaded_at = f
                .get("fileDate")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string);
            Some(NexusModFile {
                primary: false,
                file_id,
                name: display,
                version: f
                    .get("fileDate")
                    .and_then(|v| v.as_str())
                    .map(|s| s.chars().take(10).collect())
                    .unwrap_or_else(|| "1.0".into()),
                category_name: "CURSEFORGE".into(),
                file_name: fname,
                size_kb: (size_bytes / 1024).max(1),
                description: f
                    .get("downloadUrl")
                    .and_then(|v| v.as_str())
                    .filter(|s| url::Url::parse(s).is_ok_and(|u| approved_download_url(&u)))
                    .unwrap_or("")
                    .to_string(),
                uploaded_at,
            })
        })
        .collect()
}

fn parse_cf_mod_card(n: serde_json::Value) -> Option<NexusModCard> {
    if n.get("gameId")?.as_i64()? != DRAGONWILDS_GAME_ID {
        return None;
    }
    let cf_id = n.get("id")?.as_i64()?;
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
    let authors_arr = n.get("authors").and_then(|a| a.as_array());
    let first_author = authors_arr.and_then(|arr| arr.first());
    let author = first_author
        .and_then(|a| a.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown")
        .to_string();
    let extra_cf_authors: Vec<String> = authors_arr
        .map(|arr| {
            arr.iter()
                .skip(1)
                .filter_map(|a| a.get("name").and_then(|v| v.as_str()))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let co_authors = crate::nexus::extract_co_authors(&author, Some(&author), &extra_cf_authors);
    let author_url = first_author
        .and_then(|a| a.get("url"))
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| format!("https://www.curseforge.com/members/{author}"));
    let page_url = n
        .pointer("/links/websiteUrl")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| {
            let slug = n.get("slug").and_then(|v| v.as_str()).unwrap_or("");
            format!("https://www.curseforge.com/runescape-dragonwilds/ue4ss-mods/{slug}")
        });
    let downloads = n.get("downloadCount").and_then(|v| v.as_i64()).unwrap_or(0);
    let picture_url = n
        .pointer("/logo/thumbnailUrl")
        .or_else(|| n.pointer("/logo/url"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let category = n
        .get("categories")
        .and_then(|c| c.as_array())
        .and_then(|arr| arr.first())
        .and_then(|c| c.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("Mod")
        .to_string();
    let created_at = n
        .get("dateCreated")
        .or_else(|| n.get("dateReleased"))
        .or_else(|| n.get("dateModified"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut update_candidates: Vec<&str> = Vec::new();
    for field in ["dateModified", "dateReleased", "dateCreated"] {
        if let Some(ts) = n.get(field).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            update_candidates.push(ts);
        }
    }
    if let Some(files) = n.get("latestFiles").and_then(|f| f.as_array()) {
        for f in files {
            if let Some(ts) = f.get("fileDate").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                update_candidates.push(ts);
            }
        }
    }
    let updated_at = newest_timestamp(&update_candidates).unwrap_or_default();
    let version = n
        .get("latestFiles")
        .and_then(|f| f.as_array())
        .and_then(|arr| arr.first())
        .and_then(|f| f.get("displayName"))
        .and_then(|v| v.as_str())
        .map(|s| s.chars().take(18).collect())
        .unwrap_or_else(|| "Latest".into());

    let (sync_compatible, modding_community, donation_links, has_donation_mention) =
        crate::nexus::extract_mod_verbiage_signals(&[&summary]);
    let cf_source_url = n
        .pointer("/links/sourceUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let github_repo = crate::nexus::extract_github_repo(None, &[cf_source_url, &summary]);
    let github_url = github_repo.as_ref().map(|r| format!("https://github.com/{r}"));
    let mut sources = vec!["curseforge".to_string()];
    if github_repo.is_some() {
        sources.push("github".to_string());
    }

    Some(NexusModCard {
        mod_id: -cf_id, // Negative synthetic key when CurseForge-only (Nexus IDs are always positive)
        name,
        summary: summary.clone(),
        author: author.clone(),
        uploader_name: Some(author),
        uploader_member_id: first_author.and_then(|a| a.get("id")).and_then(|v| v.as_i64()),
        co_authors,
        author_url,
        uploader_avatar: None,
        version,
        endorsements: n.get("thumbsUpCount").and_then(|v| v.as_i64()).unwrap_or(0),
        downloads,
        unique_downloads: None,
        picture_url,
        category,
        tags: Vec::new(),
        requirements: Vec::new(),
        created_at,
        updated_at: updated_at.clone(),
        page_url: page_url.clone(),
        sources,
        curseforge_mod_id: Some(cf_id),
        curseforge_url: Some(page_url),
        curseforge_downloads: Some(downloads),
        curseforge_updated_at: Some(updated_at),
        curseforge_summary: Some(summary),
        github_repo,
        github_url,
        sync_compatible,
        modding_community,
        donation_links,
        has_donation_mention,
    })
}

pub fn parse_timestamp_ms(raw: &str) -> i64 {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return i64::MIN;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
        return dt.timestamp_millis();
    }
    if let Ok(date) = chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        if let Some(dt) = date.and_hms_opt(0, 0, 0) {
            return dt.and_utc().timestamp_millis();
        }
    }
    i64::MIN
}

fn newest_timestamp(candidates: &[&str]) -> Option<String> {
    candidates
        .iter()
        .copied()
        .filter(|s| !s.trim().is_empty())
        .max_by(|a, b| parse_timestamp_ms(a).cmp(&parse_timestamp_ms(b)).then_with(|| a.cmp(b)))
        .map(str::to_string)
}

fn combined_downloads(card: &NexusModCard) -> i64 {
    if card.mod_id < 0 {
        card.curseforge_downloads.unwrap_or(card.downloads)
    } else {
        card.downloads + card.curseforge_downloads.unwrap_or(0)
    }
}

pub fn sort_cards(cards: &mut [NexusModCard], sort_by: &str) {
    match sort_by {
        "updated" => {
            cards.sort_by(|a, b| {
                parse_timestamp_ms(&b.updated_at)
                    .cmp(&parse_timestamp_ms(&a.updated_at))
                    .then_with(|| parse_timestamp_ms(&b.created_at).cmp(&parse_timestamp_ms(&a.created_at)))
                    .then_with(|| combined_downloads(b).cmp(&combined_downloads(a)))
            });
        }
        "latest" => {
            cards.sort_by(|a, b| {
                let b_key = if b.created_at.trim().is_empty() { &b.updated_at } else { &b.created_at };
                let a_key = if a.created_at.trim().is_empty() { &a.updated_at } else { &a.created_at };
                parse_timestamp_ms(b_key)
                    .cmp(&parse_timestamp_ms(a_key))
                    .then_with(|| parse_timestamp_ms(&b.updated_at).cmp(&parse_timestamp_ms(&a.updated_at)))
                    .then_with(|| combined_downloads(b).cmp(&combined_downloads(a)))
            });
        }
        "downloads" => {
            cards.sort_by(|a, b| {
                combined_downloads(b)
                    .cmp(&combined_downloads(a))
                    .then_with(|| b.endorsements.cmp(&a.endorsements))
            });
        }
        _ => {
            // Popularity sort across mixed providers: CurseForge thumbsUpCount is usually
            // near-zero compared to Nexus endorsements, so rank by combined downloads +
            // endorsements with a freshness tiebreak rather than burying CurseForge mods
            // at the end of the page.
            let now_ms = chrono::Utc::now().timestamp_millis();
            let recent_window_ms = 7 * 24 * 60 * 60 * 1000i64;
            let score = |c: &NexusModCard| -> i64 {
                let dl = combined_downloads(c);
                let endorse_weight = c.endorsements.saturating_mul(25);
                let newest_ms = parse_timestamp_ms(&c.updated_at)
                    .max(parse_timestamp_ms(&c.created_at));
                let fresh_boost = if newest_ms > i64::MIN && now_ms.saturating_sub(newest_ms) <= recent_window_ms {
                    150
                } else {
                    0
                };
                dl.saturating_add(endorse_weight).saturating_add(fresh_boost)
            };
            cards.sort_by(|a, b| {
                score(b)
                    .cmp(&score(a))
                    .then_with(|| parse_timestamp_ms(&b.updated_at).cmp(&parse_timestamp_ms(&a.updated_at)))
            });
        }
    }
}

/// Normalizes a mod title by stripping bracketed/parenthesized loader/version tags,
/// game name prefixes, and trailing version numbers so similar Nexus & CurseForge
/// listings resolve cleanly to the same canonical key.
pub fn normalize_mod_key(name: &str) -> String {
    let cleaned_title = clean_title_for_match(name);
    let mut cleaned = String::with_capacity(cleaned_title.len());
    for ch in cleaned_title.chars() {
        if ch.is_ascii_alphanumeric() {
            cleaned.push(ch);
        }
    }
    cleaned
}

fn clean_title_for_match(name: &str) -> String {
    let mut s = name.to_ascii_lowercase();
    // Strip parenthesized / bracketed loader, storefront, or version qualifiers like (UE4SS), [RuneSchema], (v1.2), (Updated)
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '(' || c == '[' {
            let close = if c == '(' { ')' } else { ']' };
            let mut inner = String::new();
            let mut closed = false;
            for next in chars.by_ref() {
                if next == close {
                    closed = true;
                    break;
                }
                inner.push(next);
            }
            let inner_trim = inner.trim();
            let is_noise = closed
                && (inner_trim.is_empty()
                    || inner_trim.starts_with('v')
                        && inner_trim[1..].chars().all(|ch| ch.is_ascii_digit() || ch == '.')
                    || [
                        "ue4ss",
                        "runeschema",
                        "rune schema",
                        "steam",
                        "gamepass",
                        "game pass",
                        "wingdk",
                        "win64",
                        "client",
                        "server",
                        "mod menu",
                        "settings menu",
                        "rsdw",
                        "updated",
                        "beta",
                        "alpha",
                        "wip",
                        "new",
                        "fixed",
                        "pak",
                    ]
                    .iter()
                    .any(|tag| inner_trim.contains(tag)));
            if is_noise {
                out.push(' ');
            } else {
                out.push(' ');
                out.push_str(inner_trim);
                out.push(' ');
            }
        } else {
            out.push(c);
        }
    }
    s = out;
    // Strip common leading game prefixes ("rsdw - ", "runescape dragonwilds: ", "dragonwilds - ")
    for prefix in [
        "runescape: dragonwilds -",
        "runescape: dragonwilds:",
        "runescape dragonwilds -",
        "runescape dragonwilds:",
        "rsdragonwilds -",
        "rsdragonwilds:",
        "dragonwilds -",
        "dragonwilds:",
        "rsdw -",
        "rsdw:",
    ] {
        if let Some(rest) = s.trim_start().strip_prefix(prefix) {
            s = rest.to_string();
            break;
        }
    }
    // Strip trailing version tokens like " - v1.2.3" or " v2.0"
    let tokens: Vec<&str> = s.split_whitespace().collect();
    let mut end = tokens.len();
    while end > 1 {
        let last = tokens[end - 1].trim_matches(|c: char| c == '-' || c == ':' || c == '|');
        let is_ver = last
            .strip_prefix('v')
            .unwrap_or(last)
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.')
            && last.chars().any(|c| c.is_ascii_digit());
        if is_ver || last.is_empty() {
            end -= 1;
        } else {
            break;
        }
    }
    tokens[..end].join(" ")
}

fn meaningful_tokens(name: &str) -> Vec<String> {
    let clean = clean_title_for_match(name);
    clean
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|tok| {
            tok.len() >= 2
                && !matches!(
                    *tok,
                    "the" | "for" | "and" | "of" | "in" | "to" | "with" | "mod" | "mods" | "rsdw" | "dragonwilds" | "runescape"
                )
        })
        .map(|s| s.to_string())
        .collect()
}

fn primary_title_and_subtitle(name: &str) -> (String, Option<String>) {
    let clean = clean_title_for_match(name);
    for sep in [" | ", " - ", " – ", " — ", ": "] {
        if let Some((left, right)) = clean.split_once(sep) {
            let l_key: String = left.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
            let r_key: String = right.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
            if l_key.len() >= 4 {
                return (l_key, (!r_key.is_empty()).then_some(r_key));
            }
        }
    }
    (
        clean.chars().filter(|c| c.is_ascii_alphanumeric()).collect(),
        None,
    )
}

fn levenshtein_distance(a: &str, b: &str) -> usize {
    let a_bytes = a.as_bytes();
    let b_bytes = b.as_bytes();
    if a_bytes.is_empty() {
        return b_bytes.len();
    }
    if b_bytes.is_empty() {
        return a_bytes.len();
    }
    let mut prev: Vec<usize> = (0..=b_bytes.len()).collect();
    let mut curr = vec![0usize; b_bytes.len() + 1];
    for (i, &ac) in a_bytes.iter().enumerate() {
        curr[0] = i + 1;
        for (j, &bc) in b_bytes.iter().enumerate() {
            let cost = usize::from(ac != bc);
            curr[j + 1] = (prev[j + 1] + 1).min(curr[j] + 1).min(prev[j] + cost);
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    prev[b_bytes.len()]
}

fn normalized_similarity(a: &str, b: &str) -> f64 {
    let max_len = a.len().max(b.len());
    if max_len == 0 {
        return 0.0;
    }
    1.0 - (levenshtein_distance(a, b) as f64 / max_len as f64)
}

fn authors_look_similar(a: &str, b: &str) -> bool {
    let ak: String = a
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    let bk: String = b
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    if ak.is_empty() || bk.is_empty() {
        return false;
    }
    if ak == bk {
        return true;
    }
    // Catch minor store handle variants like Mathayus <-> Mathayuss
    if ak.len() >= 5 && bk.len() >= 5 && levenshtein_distance(&ak, &bk) <= 2 {
        return true;
    }
    // Catch credit strings like "xxiLLWiLLxx and Claude AI" vs "xxiLLWiLLxx"
    let min_len = ak.len().min(bk.len());
    if min_len >= 5 && (ak.contains(&bk) || bk.contains(&ak)) {
        return true;
    }
    false
}

/// High-precision similar-name matcher for auto-linking Nexus Mods and CurseForge cards.
/// Avoids false positives on distinct sibling modules (e.g. "Stained Glass | Roofs" vs "Stained Glass | Doors").
pub fn mods_match_by_similar_name(nx: &NexusModCard, cf: &NexusModCard) -> bool {
    let nx_key = normalize_mod_key(&nx.name);
    let cf_key = normalize_mod_key(&cf.name);
    if nx_key.is_empty() || cf_key.is_empty() {
        return false;
    }
    // 1. Exact cleaned key match (ignores "(UE4SS)", "[RuneSchema]", "- v1.2", etc.)
    if nx_key == cf_key {
        return true;
    }

    let (nx_prim, nx_sub) = primary_title_and_subtitle(&nx.name);
    let (cf_prim, cf_sub) = primary_title_and_subtitle(&cf.name);

    // Guard against distinct sibling modules that share a series prefix but have different subtitles
    // (e.g. "Stained Glass | Roofs" vs "Stained Glass | Doors", "Aurelian Expansion - Doric" vs "Aurelian Expansion - Spirit")
    if nx_prim == cf_prim {
        match (&nx_sub, &cf_sub) {
            (Some(a), Some(b)) if a != b && normalized_similarity(a, b) < 0.72 => {
                return false;
            }
            (Some(_), None) | (None, Some(_)) if nx_prim.len() >= 7 => {
                return true;
            }
            _ => {}
        }
    }

    let same_author = authors_look_similar(&nx.author, &cf.author);
    let nx_tokens = meaningful_tokens(&nx.name);
    let cf_tokens = meaningful_tokens(&cf.name);
    let shared_tokens = nx_tokens
        .iter()
        .filter(|t| cf_tokens.iter().any(|o| o == *t))
        .count();
    let union_tokens = nx_tokens.len() + cf_tokens.len() - shared_tokens;
    let jaccard = if union_tokens > 0 {
        shared_tokens as f64 / union_tokens as f64
    } else {
        0.0
    };

    // 2. Similar author + clean title containment or strong token overlap
    if same_author {
        if nx_key.len() >= 5
            && cf_key.len() >= 5
            && (nx_key.contains(&cf_key) || cf_key.contains(&nx_key))
        {
            return true;
        }
        if shared_tokens >= 2 && jaccard >= 0.65 {
            return true;
        }
    }

    // 3. Cross-author high similarity (catches minor spelling/plural diffs like "Dragon Mount" <-> "Dragon Mounts")
    if nx_key.len() >= 6 && cf_key.len() >= 6 && normalized_similarity(&nx_key, &cf_key) >= 0.88 {
        return true;
    }
    if shared_tokens >= 2 && jaccard >= 0.80 {
        return true;
    }

    false
}

fn normalize_cf_url_str(url: Option<&str>) -> Option<String> {
    let s = url?.trim().to_ascii_lowercase();
    if s.is_empty() {
        return None;
    }
    let stripped = s
        .strip_prefix("https://")
        .or_else(|| s.strip_prefix("http://"))
        .unwrap_or(&s);
    let stripped = stripped.strip_prefix("www.").unwrap_or(stripped);
    let base = stripped.split(['?', '#']).next().unwrap_or(stripped).trim_end_matches('/');
    (!base.is_empty()).then(|| base.to_string())
}

/// Merges Nexus Mods and CurseForge results into one unified catalog.
/// Checks saved user cross-store links first, then auto-links similar titles cleanly.
pub fn merge_nexus_and_curseforge(
    nexus_cards: Vec<NexusModCard>,
    cf_cards: Vec<NexusModCard>,
    source_filter: &str,
) -> Vec<NexusModCard> {
    merge_nexus_and_curseforge_with_links(nexus_cards, cf_cards, source_filter, "", &[])
}

pub fn merge_nexus_and_curseforge_sorted(
    nexus_cards: Vec<NexusModCard>,
    cf_cards: Vec<NexusModCard>,
    source_filter: &str,
    sort_by: &str,
) -> Vec<NexusModCard> {
    merge_nexus_and_curseforge_with_links(nexus_cards, cf_cards, source_filter, sort_by, &[])
}

pub fn merge_nexus_and_curseforge_with_links(
    mut nexus_cards: Vec<NexusModCard>,
    cf_cards: Vec<NexusModCard>,
    source_filter: &str,
    sort_by: &str,
    saved_links: &[crate::sync_profile::CrossStoreLinkRecord],
) -> Vec<NexusModCard> {
    let filter_lower = source_filter.to_lowercase();
    if filter_lower == "nexus" {
        return nexus_cards;
    }
    if filter_lower == "curseforge" {
        let mut out = cf_cards;
        if !sort_by.is_empty() {
            sort_cards(&mut out, sort_by);
        }
        return out;
    }

    let mut unmatched_cf = Vec::new();
    for cf in cf_cards {
        let cf_id = cf
            .curseforge_mod_id
            .or_else(|| (cf.mod_id < 0).then_some(-cf.mod_id));
        let cf_url_norm = normalize_cf_url_str(
            cf.curseforge_url
                .as_deref()
                .or_else(|| (cf.mod_id < 0).then_some(cf.page_url.as_str())),
        );

        // 1. Saved AppData / Profile links ALWAYS take priority
        let saved_target_nx_id = saved_links.iter().find_map(|link| {
            let cf_matches = (cf_id.is_some() && link.curseforge_mod_id == cf_id)
                || (cf_url_norm.is_some()
                    && normalize_cf_url_str(link.curseforge_url.as_deref()) == cf_url_norm);
            if cf_matches {
                link.nexus_mod_id
            } else {
                None
            }
        });

        let match_idx = saved_target_nx_id
            .and_then(|nx_id| nexus_cards.iter().position(|nx| nx.mod_id == nx_id))
            .or_else(|| {
                nexus_cards
                    .iter()
                    .position(|nx| mods_match_by_similar_name(nx, &cf))
            });

        if let Some(idx) = match_idx {
            let target = &mut nexus_cards[idx];
            if !target.sources.iter().any(|s| s == "curseforge") {
                target.sources.push("curseforge".into());
            }
            target.curseforge_mod_id = cf.curseforge_mod_id.or(cf_id);
            target.curseforge_url = cf.curseforge_url.or_else(|| {
                (cf.mod_id < 0 && !cf.page_url.is_empty()).then_some(cf.page_url)
            });
            target.curseforge_downloads = cf.curseforge_downloads;
            target.curseforge_updated_at = cf.curseforge_updated_at.clone();
            target.curseforge_summary = cf.curseforge_summary;
            for co in cf.co_authors {
                if !target.co_authors.iter().any(|x| x.eq_ignore_ascii_case(&co))
                    && !target.author.eq_ignore_ascii_case(&co)
                    && !target
                        .uploader_name
                        .as_deref()
                        .is_some_and(|u| u.eq_ignore_ascii_case(&co))
                {
                    target.co_authors.push(co);
                }
            }
            if target.github_repo.is_none() && cf.github_repo.is_some() {
                target.github_repo = cf.github_repo;
                target.github_url = cf.github_url;
                if !target.sources.iter().any(|s| s == "github") {
                    target.sources.push("github".into());
                }
            }
            target.sync_compatible = target.sync_compatible || cf.sync_compatible;
            target.modding_community = target.modding_community || cf.modding_community;
            target.has_donation_mention = target.has_donation_mention || cf.has_donation_mention;
            for link in cf.donation_links {
                if !target.donation_links.iter().any(|x| x.provider == link.provider) {
                    target.donation_links.push(link);
                }
            }
            if parse_timestamp_ms(&cf.updated_at) > parse_timestamp_ms(&target.updated_at) {
                target.updated_at = cf.updated_at;
            }
            if target.created_at.trim().is_empty() && !cf.created_at.trim().is_empty() {
                target.created_at = cf.created_at;
            }
            if target.picture_url.is_none() {
                target.picture_url = cf.picture_url;
            }
        } else {
            unmatched_cf.push(cf);
        }
    }

    nexus_cards.extend(unmatched_cf);
    if !sort_by.is_empty() {
        sort_cards(&mut nexus_cards, sort_by);
    }
    nexus_cards
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_duplicate_mods_across_nexus_and_curseforge() {
        let nx = NexusModCard {
            mod_id: 548,
            name: "Mod Menu - In-Game Settings".into(),
            summary: "Nexus summary".into(),
            author: "CoolModder".into(),
            uploader_name: Some("CoolModder".into()),
            uploader_member_id: None,
            co_authors: Vec::new(),
            author_url: "https://nexusmods.com/users/1".into(),
            uploader_avatar: None,
            version: "2.0.3".into(),
            endorsements: 120,
            downloads: 4000,
            unique_downloads: Some(2800),
            picture_url: None,
            category: "UI".into(),
            tags: Vec::new(),
            requirements: Vec::new(),
            created_at: "2026-01-01".into(),
            updated_at: "2026-12-20".into(),
            page_url: "https://www.nexusmods.com/runescapedragonwilds/mods/548".into(),
            sources: vec!["nexus".into()],
            curseforge_mod_id: None,
            curseforge_url: None,
            curseforge_downloads: None,
            curseforge_updated_at: None,
            curseforge_summary: None,
            github_repo: None,
            github_url: None,
            sync_compatible: false,
            modding_community: false,
            donation_links: Vec::new(),
            has_donation_mention: false,
        };
        let cf = NexusModCard {
            mod_id: -9001,
            name: "Mod Menu".into(),
            summary: "CF summary".into(),
            author: "CoolModder".into(),
            uploader_name: Some("CoolModder".into()),
            uploader_member_id: None,
            co_authors: Vec::new(),
            author_url: "https://curseforge.com/members/CoolModder".into(),
            uploader_avatar: None,
            version: "2.0.3".into(),
            endorsements: 30,
            downloads: 1500,
            unique_downloads: None,
            picture_url: Some("https://cf.example/img.png".into()),
            category: "UI".into(),
            tags: Vec::new(),
            requirements: Vec::new(),
            created_at: "2026-01-02".into(),
            updated_at: "2026-12-21".into(),
            page_url: "https://www.curseforge.com/runescape-dragonwilds/mods/mod-menu".into(),
            sources: vec!["curseforge".into()],
            curseforge_mod_id: Some(9001),
            curseforge_url: Some(
                "https://www.curseforge.com/runescape-dragonwilds/mods/mod-menu".into(),
            ),
            curseforge_downloads: Some(1500),
            curseforge_updated_at: Some("2026-12-21".into()),
            curseforge_summary: Some("CF summary".into()),
            github_repo: None,
            github_url: None,
            sync_compatible: false,
            modding_community: false,
            donation_links: Vec::new(),
            has_donation_mention: false,
        };

        let merged = merge_nexus_and_curseforge(vec![nx], vec![cf], "all");
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].sources, vec!["nexus", "curseforge"]);
        assert_eq!(merged[0].curseforge_mod_id, Some(9001));
        assert_eq!(merged[0].curseforge_downloads, Some(1500));
        assert_eq!(
            merged[0].picture_url.as_deref(),
            Some("https://cf.example/img.png")
        );
    }

    #[test]
    fn recognizes_dragonwilds_projects_independently_of_the_games_list() {
        let mut project = serde_json::json!({
            "id": 1700528, "gameId": 104924, "name": "Mod Menu", "slug": "mod-menu",
            "dateCreated": "2026-12-01T10:00:00Z",
            "dateModified": "2026-12-20T10:00:00Z",
            "dateReleased": "2026-12-28T15:30:00Z",
            "latestFiles": [
                { "fileDate": "2026-12-29T08:45:00Z", "displayName": "v1.4" }
            ]
        });
        let card = parse_cf_mod_card(project.clone()).unwrap();
        assert_eq!(card.mod_id, -1700528);
        assert_eq!(card.updated_at, "2026-12-29T08:45:00Z");
        assert!(card
            .page_url
            .ends_with("/runescape-dragonwilds/ue4ss-mods/mod-menu"));
        project["gameId"] = serde_json::json!(432);
        assert!(parse_cf_mod_card(project).is_none());
    }

    #[test]
    fn sorts_merged_roster_with_newest_and_recently_updated_curseforge_mods_on_top() {
        let older_nx = NexusModCard {
            mod_id: 100,
            name: "Older Nexus Mod".into(),
            summary: "".into(),
            author: "AuthorA".into(),
            uploader_name: None,
            uploader_member_id: None,
            co_authors: Vec::new(),
            author_url: "".into(),
            uploader_avatar: None,
            version: "1.0".into(),
            endorsements: 200,
            downloads: 5000,
            unique_downloads: None,
            picture_url: None,
            category: "Gameplay".into(),
            tags: Vec::new(),
            requirements: Vec::new(),
            created_at: "2026-11-01T00:00:00Z".into(),
            updated_at: "2026-12-20T12:00:00Z".into(),
            page_url: "https://www.nexusmods.com/runescapedragonwilds/mods/100".into(),
            sources: vec!["nexus".into()],
            curseforge_mod_id: None,
            curseforge_url: None,
            curseforge_downloads: None,
            curseforge_updated_at: None,
            curseforge_summary: None,
            github_repo: None,
            github_url: None,
            sync_compatible: false,
            modding_community: false,
            donation_links: Vec::new(),
            has_donation_mention: false,
        };
        let fresh_cf = NexusModCard {
            mod_id: -7777,
            name: "Brand New CurseForge Mod".into(),
            summary: "".into(),
            author: "AuthorB".into(),
            uploader_name: None,
            uploader_member_id: None,
            co_authors: Vec::new(),
            author_url: "".into(),
            uploader_avatar: None,
            version: "0.1".into(),
            endorsements: 0,
            downloads: 12,
            unique_downloads: None,
            picture_url: None,
            category: "Gameplay".into(),
            tags: Vec::new(),
            requirements: Vec::new(),
            created_at: "2026-12-29T16:00:00Z".into(),
            updated_at: "2026-12-29T16:30:00Z".into(),
            page_url: "https://www.curseforge.com/runescape-dragonwilds/mods/brand-new".into(),
            sources: vec!["curseforge".into()],
            curseforge_mod_id: Some(7777),
            curseforge_url: Some("https://www.curseforge.com/runescape-dragonwilds/mods/brand-new".into()),
            curseforge_downloads: Some(12),
            curseforge_updated_at: Some("2026-12-29T16:30:00Z".into()),
            curseforge_summary: Some("".into()),
            github_repo: None,
            github_url: None,
            sync_compatible: false,
            modding_community: false,
            donation_links: Vec::new(),
            has_donation_mention: false,
        };

        let by_updated = merge_nexus_and_curseforge_sorted(
            vec![older_nx.clone()],
            vec![fresh_cf.clone()],
            "all",
            "updated",
        );
        assert_eq!(by_updated[0].mod_id, -7777);

        let by_latest = merge_nexus_and_curseforge_sorted(
            vec![older_nx],
            vec![fresh_cf],
            "all",
            "latest",
        );
        assert_eq!(by_latest[0].mod_id, -7777);
    }
}

#[test]
fn download_url_requires_the_https_provider_cdn() {
    let allowed = |value| approved_download_url(&url::Url::parse(value).unwrap());
    assert!(allowed("https://edge.forgecdn.net/files/100/file.zip"));
    assert!(!allowed("http://edge.forgecdn.net/files/100/file.zip"));
    assert!(!allowed(
        "https://edge.forgecdn.net.example.com/files/100/file.zip"
    ));
    assert!(!allowed(
        "https://user@edge.forgecdn.net/files/100/file.zip"
    ));
}

pub(crate) fn approved_download_url(url: &url::Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url
            .host_str()
            .is_some_and(|host| host.ends_with(".forgecdn.net"))
}

pub async fn download_file<F>(
    mod_id: i64,
    file_id: i64,
    downloads: &std::path::Path,
    on_progress: F,
) -> AppResult<(std::path::PathBuf, NexusModDetail)>
where
    F: Fn(crate::nexus::DownloadProgressEvent),
{
    use futures_util::StreamExt;
    use std::time::{Duration, Instant};
    use tokio::io::AsyncWriteExt;

    let detail = get_curseforge_mod_detail(mod_id).await?;
    if detail
        .license
        .as_deref()
        .is_some_and(|l| l.contains("Distribution restricted"))
    {
        return Err(AppError::CurseForge(
            "This CurseForge author opted out of third-party API downloads. Download it from the CurseForge website."
                .into(),
        ));
    }
    let file = detail
        .files
        .iter()
        .find(|file| file.file_id == file_id)
        .ok_or_else(|| AppError::NotFound("The selected CurseForge file is unavailable.".into()))?;
    let url = url::Url::parse(&file.description).map_err(|_| {
        AppError::CurseForge(
            "This CurseForge author requires downloads through the website.".into(),
        )
    })?;
    if !approved_download_url(&url) {
        return Err(AppError::CurseForge(
            "CurseForge did not provide an approved download link.".into(),
        ));
    }
    let filename = std::path::Path::new(&file.file_name);
    let extension = filename
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(extension.as_str(), "zip" | "7z" | "rar" | "pak" | "sav" | "json" | "jsonc" | "wgs") {
        return Err(AppError::Archive(
            "This download is not a supported mod archive.".into(),
        ));
    }

    const MAX_ARCHIVE: u64 = 4 * 1024 * 1024 * 1024;
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(1200))
        .redirect(reqwest::redirect::Policy::custom(|redirect| {
            if redirect.previous().len() < 5 && approved_download_url(redirect.url()) {
                redirect.follow()
            } else {
                redirect.error("Unexpected CurseForge CDN redirect")
            }
        }))
        .build()
        .map_err(|_| {
            AppError::CurseForge("Could not initialize the CurseForge download.".into())
        })?;
    let response = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| {
            AppError::CurseForge(
                "The CurseForge download failed. Try again or open the provider page.".into(),
            )
        })?;
    let total_bytes = response.content_length();
    if total_bytes.is_some_and(|size| size > MAX_ARCHIVE) {
        return Err(AppError::Archive(
            "The download exceeds the 4 GiB archive limit.".into(),
        ));
    }
    tokio::fs::create_dir_all(downloads).await?;
    let name = filename
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.contains([':', '/', '\\']) && name.len() <= 160)
        .map(str::to_owned)
        .unwrap_or_else(|| format!("mod-{mod_id}-{file_id}.{extension}"));
    let display_name = if detail.name.trim().is_empty() {
        name.clone()
    } else {
        detail.name.clone()
    };
    let output = downloads.join(format!("{}-{name}", uuid::Uuid::new_v4()));
    let pending = tempfile::Builder::new()
        .suffix(".part")
        .tempfile_in(downloads)?;

    on_progress(crate::nexus::DownloadProgressEvent {
        mod_id: -mod_id,
        file_id,
        file_name: display_name.clone(),
        downloaded_bytes: 0,
        total_bytes,
        status: "downloading".into(),
        provider: Some("CurseForge".into()),
        current_file: Some(name.clone()),
        files_done: None,
        total_files: None,
    });

    let written_total = {
        let mut archive = tokio::fs::File::from_std(pending.reopen()?);
        let mut chunks = response.bytes_stream();
        let mut written = 0u64;
        let mut last_emit = Instant::now();
        while let Some(chunk) = chunks.next().await {
            let bytes = chunk.map_err(|_| {
                AppError::CurseForge("The CurseForge download was interrupted.".into())
            })?;
            written += bytes.len() as u64;
            if written > MAX_ARCHIVE {
                return Err(AppError::Archive(
                    "The download exceeds the 4 GiB archive limit.".into(),
                ));
            }
            archive.write_all(&bytes).await?;
            if last_emit.elapsed() >= Duration::from_millis(60)
                || total_bytes.is_some_and(|total| written >= total)
            {
                last_emit = Instant::now();
                on_progress(crate::nexus::DownloadProgressEvent {
                    mod_id: -mod_id,
                    file_id,
                    file_name: display_name.clone(),
                    downloaded_bytes: written,
                    total_bytes,
                    status: "downloading".into(),
                    provider: Some("CurseForge".into()),
                    current_file: Some(name.clone()),
                    files_done: None,
                    total_files: None,
                });
            }
        }
        archive.flush().await?;
        written
    };
    if total_bytes.is_some_and(|size| size != written_total) {
        return Err(AppError::CurseForge(
            "The CurseForge download was incomplete. Please retry.".into(),
        ));
    }
    if written_total == 0 {
        return Err(AppError::CurseForge(
            "CurseForge returned an empty file. Please retry.".into(),
        ));
    }
    pending
        .persist_noclobber(&output)
        .map_err(|e| AppError::Io(e.error))?;

    on_progress(crate::nexus::DownloadProgressEvent {
        mod_id: -mod_id,
        file_id,
        file_name: display_name,
        downloaded_bytes: written_total,
        total_bytes: total_bytes.or(Some(written_total)),
        status: "extracting".into(),
        provider: Some("CurseForge".into()),
        current_file: Some(name),
        files_done: None,
        total_files: None,
    });

    Ok((output, detail))
}

/// Parses a `curseforge://install?addonId=<id>&fileId=<id>` deep link.
pub fn parse_curseforge_uri(raw: &str) -> AppResult<(i64, Option<i64>)> {
    let url = url::Url::parse(raw.trim())
        .map_err(|e| AppError::CurseForge(format!("Invalid CurseForge download link ({e})")))?;
    if !url.scheme().eq_ignore_ascii_case("curseforge") {
        return Err(AppError::CurseForge(format!(
            "Expected curseforge:// scheme, got '{}'",
            url.scheme()
        )));
    }
    let mut addon_id: Option<i64> = None;
    let mut file_id: Option<i64> = None;
    for (k, v) in url.query_pairs() {
        let key = k.to_ascii_lowercase();
        if matches!(key.as_str(), "addonid" | "addon_id" | "modid" | "mod_id") {
            if let Ok(id) = v.trim().parse::<i64>() {
                if id > 0 {
                    addon_id = Some(id);
                }
            }
        } else if matches!(key.as_str(), "fileid" | "file_id") {
            if let Ok(id) = v.trim().parse::<i64>() {
                if id > 0 {
                    file_id = Some(id);
                }
            }
        }
    }
    let mod_id = addon_id.ok_or_else(|| {
        AppError::CurseForge("Missing addonId in curseforge:// link.".into())
    })?;
    Ok((mod_id, file_id))
}

#[test]
fn parses_curseforge_protocol_links() {
    assert_eq!(
        parse_curseforge_uri("curseforge://install?addonId=1700528&fileId=98765").unwrap(),
        (1700528, Some(98765))
    );
    assert_eq!(
        parse_curseforge_uri("curseforge://install?addon_id=42").unwrap(),
        (42, None)
    );
    assert!(parse_curseforge_uri("https://curseforge.com/install?addonId=1").is_err());
    assert!(parse_curseforge_uri("curseforge://install?addonId=0").is_err());
}

#[test]
fn auto_links_similar_nexus_and_curseforge_names_without_merging_distinct_siblings() {
    let mk = |id: i64, name: &str, author: &str, cf_id: Option<i64>| NexusModCard {
        mod_id: id,
        name: name.into(),
        summary: String::new(),
        author: author.into(),
        uploader_name: None,
        uploader_member_id: None,
        co_authors: Vec::new(),
        author_url: String::new(),
        uploader_avatar: None,
        version: "1.0".into(),
        endorsements: 10,
        downloads: 100,
        unique_downloads: Some(50),
        picture_url: None,
        category: "Gameplay".into(),
        tags: vec![],
        requirements: vec![],
        created_at: String::new(),
        updated_at: "2027-01-01T00:00:00Z".into(),
        page_url: if id > 0 {
            format!("https://www.nexusmods.com/runescapedragonwilds/mods/{id}")
        } else {
            format!("https://www.curseforge.com/runescape-dragonwilds/mods/cf-{}", -id)
        },
        sources: vec![if id > 0 { "nexus" } else { "curseforge" }.into()],
        curseforge_mod_id: cf_id,
        curseforge_url: cf_id.map(|c| format!("https://www.curseforge.com/runescape-dragonwilds/mods/cf-{c}")),
        curseforge_downloads: cf_id.map(|_| 50),
        curseforge_updated_at: None,
        curseforge_summary: None,
        github_repo: None,
        github_url: None,
        sync_compatible: false,
        modding_community: false,
        donation_links: vec![],
        has_donation_mention: false,
    };

    // 1. Tag/framework differences + different author handles ("Dragon Mounts" <-> "Dragon Mounts (RuneSchema)")
    let nx_dm = mk(712, "Dragon Mounts", "AuthorA", None);
    let cf_dm = mk(-99100, "Dragon Mounts (RuneSchema)", "DifferentCFHandle", Some(99100));
    assert!(mods_match_by_similar_name(&nx_dm, &cf_dm));

    // 2. Subtitle + slight author typo ("Mini Map" by Mathayus <-> "MiniMap" by Mathayuss)
    let nx_mm = mk(120, "Mini Map", "Mathayus", None);
    let cf_mm = mk(-88100, "MiniMap - Live Radar", "Mathayuss", Some(88100));
    assert!(mods_match_by_similar_name(&nx_mm, &cf_mm));

    // 3. Distinct sibling mods sharing a series prefix MUST NOT falsely merge!
    let nx_roofs = mk(1101, "Stained Glass | Roofs", "jonesing4space", None);
    let cf_doors = mk(-77100, "Stained Glass | Doors", "jonesing4space", Some(77100));
    assert!(!mods_match_by_similar_name(&nx_roofs, &cf_doors));

    // 4. Saved AppData link merges even completely different titles
    let nx_custom = mk(501, "Alpha One", "CreatorX", None);
    let cf_custom = mk(-55555, "Totally Renamed Port", "CreatorY", Some(55555));
    let saved = vec![crate::sync_profile::CrossStoreLinkRecord {
        id: "link-501".into(),
        label: "Alpha One".into(),
        nexus_mod_id: Some(501),
        nexus_url: Some("https://www.nexusmods.com/runescapedragonwilds/mods/501".into()),
        curseforge_mod_id: Some(55555),
        curseforge_url: None,
        github_repo: None,
        updated_at: 1,
    }];
    let merged = merge_nexus_and_curseforge_with_links(
        vec![nx_custom, nx_dm, nx_roofs],
        vec![cf_custom, cf_dm, cf_doors],
        "all",
        "",
        &saved,
    );
    // 3 nexus + 3 cf -> 2 merged (custom + dragon mounts), 2 unmerged (roofs + doors) = 4 cards!
    assert_eq!(merged.len(), 4);
    assert_eq!(merged[0].curseforge_mod_id, Some(55555));
    assert_eq!(merged[1].curseforge_mod_id, Some(99100));
}
