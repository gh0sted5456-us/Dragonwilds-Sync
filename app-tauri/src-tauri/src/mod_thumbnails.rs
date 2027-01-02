//! Per-mod small thumbnail storage saved right alongside each mod.
//!
//! - Folder mods (UE4SS / RuneSchema / staged): `.sync-thumb.<ext>` + `.sync-thumb.url` inside the mod folder.
//! - Single-file PAK mods: `.<stem>.sync-thumb.<ext>` + `.<stem>.sync-thumb.url` beside the `.pak` file.
//!
//! None of these sidecar extensions (`.jpg`, `.png`, `.webp`, `.gif`, `.url`) are loaded by
//! Unreal Engine, UE4SS, or RuneSchema. Downloads happen once and are overwritten automatically
//! whenever the mod's online thumbnail URL changes or the user requests a refresh.

use crate::{curseforge, error::AppError, game_detect, nexus, server_install, AppResult, AppState};
use base64::Engine;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::State;

const MAX_THUMB_BYTES: usize = 2 * 1024 * 1024;
const EXTENSIONS: &[&str] = &["jpg", "png", "webp", "gif"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModThumbnailResult {
    pub data_url: String,
    pub source_url: Option<String>,
    pub file_path: String,
    pub updated: bool,
}

fn sniff_image_type(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some(("jpg", "image/jpeg"));
    }
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some(("png", "image/png"));
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("webp", "image/webp"));
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some(("gif", "image/gif"));
    }
    None
}

pub(crate) fn approved_image_url(raw: &str) -> Option<url::Url> {
    let url = url::Url::parse(raw.trim()).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    let ok = matches!(
        host.as_str(),
        "staticdelivery.nexusmods.com"
            | "media.forgecdn.net"
            | "edge.forgecdn.net"
            | "avatars.githubusercontent.com"
            | "raw.githubusercontent.com"
            | "opengraph.githubassets.com"
            | "user-images.githubusercontent.com"
    ) || host.ends_with(".nexusmods.com")
        || host.ends_with(".forgecdn.net");
    ok.then_some(url)
}

/// Computes the directory and filename prefix for a mod's thumbnail sidecars.
fn sidecar_location(mod_path: &Path) -> Option<(PathBuf, String)> {
    if mod_path.is_dir() {
        return Some((mod_path.to_path_buf(), ".sync-thumb".into()));
    }
    let parent = mod_path.parent()?;
    if !parent.is_dir() {
        return None;
    }
    let fname = mod_path.file_name()?.to_str()?;
    let lower = fname.to_ascii_lowercase();
    let stem = if let Some(stripped) = lower.strip_suffix(".pak.disabled") {
        &fname[..stripped.len()]
    } else if let Some(stripped) = lower.strip_suffix(".pak") {
        &fname[..stripped.len()]
    } else {
        mod_path.file_stem()?.to_str()?
    };
    let clean: String = stem
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    if clean.is_empty() {
        return None;
    }
    Some((parent.to_path_buf(), format!(".{clean}.sync-thumb")))
}

fn url_sidecar_path(dir: &Path, prefix: &str) -> PathBuf {
    dir.join(format!("{prefix}.url"))
}

fn existing_image_path(dir: &Path, prefix: &str) -> Option<PathBuf> {
    for ext in EXTENSIONS {
        let p = dir.join(format!("{prefix}.{ext}"));
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn bundled_fallback_image(mod_path: &Path) -> Option<PathBuf> {
    if !mod_path.is_dir() {
        return None;
    }
    for name in [
        "thumbnail.webp",
        "thumbnail.png",
        "thumbnail.jpg",
        "thumbnail.jpeg",
        "icon.webp",
        "icon.png",
        "icon.jpg",
        "icon.jpeg",
    ] {
        let p = mod_path.join(name);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn read_image_as_result(
    image_path: &Path,
    source_url: Option<String>,
    updated: bool,
) -> Option<ModThumbnailResult> {
    let meta = std::fs::metadata(image_path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() as usize > MAX_THUMB_BYTES {
        return None;
    }
    let bytes = std::fs::read(image_path).ok()?;
    let (_, mime) = sniff_image_type(&bytes)?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(ModThumbnailResult {
        data_url: format!("data:{mime};base64,{encoded}"),
        source_url,
        file_path: image_path.to_string_lossy().into_owned(),
        updated,
    })
}

fn read_stored_url(dir: &Path, prefix: &str) -> Option<String> {
    let p = url_sidecar_path(dir, prefix);
    std::fs::read_to_string(p)
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

/// Reads cached mod thumbnail bytes + MIME type directly from disk for fast serving
/// (e.g. Desktop Mobile Companion Bridge icon cache). Never performs network I/O.
pub fn read_raw_thumbnail_bytes(mod_path: &Path) -> Option<(Vec<u8>, &'static str)> {
    let img = if let Some((dir, prefix)) = sidecar_location(mod_path) {
        existing_image_path(&dir, &prefix).or_else(|| bundled_fallback_image(mod_path))
    } else {
        bundled_fallback_image(mod_path)
    }?;
    let meta = std::fs::metadata(&img).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() as usize > MAX_THUMB_BYTES {
        return None;
    }
    let bytes = std::fs::read(&img).ok()?;
    let (_, mime) = sniff_image_type(&bytes)?;
    Some((bytes, mime))
}

fn read_existing_thumbnail(mod_path: &Path) -> Option<ModThumbnailResult> {
    let (dir, prefix) = sidecar_location(mod_path)?;
    if let Some(img) = existing_image_path(&dir, &prefix) {
        let source_url = read_stored_url(&dir, &prefix);
        if let Some(res) = read_image_as_result(&img, source_url, false) {
            return Some(res);
        }
    }
    if let Some(bundled) = bundled_fallback_image(mod_path) {
        return read_image_as_result(&bundled, None, false);
    }
    None
}

fn write_thumbnail(
    mod_path: &Path,
    bytes: &[u8],
    source_url: &str,
) -> AppResult<ModThumbnailResult> {
    let (ext, mime) = sniff_image_type(bytes).ok_or_else(|| {
        AppError::Other("Downloaded thumbnail is not a valid JPEG, PNG, WebP, or GIF image.".into())
    })?;
    let (dir, prefix) = sidecar_location(mod_path)
        .ok_or_else(|| AppError::Config("Could not resolve mod folder for thumbnail.".into()))?;
    for old_ext in EXTENSIONS {
        let old = dir.join(format!("{prefix}.{old_ext}"));
        if old.is_file() {
            let _ = std::fs::remove_file(&old);
        }
    }
    let target = dir.join(format!("{prefix}.{ext}"));
    server_install::guard(&dir, &target)?;
    let tmp = dir.join(format!("{prefix}.{ext}.part"));
    std::fs::write(&tmp, bytes)?;
    if let Err(err) = std::fs::rename(&tmp, &target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err.into());
    }
    let url_path = url_sidecar_path(&dir, &prefix);
    let _ = std::fs::write(&url_path, format!("{source_url}\n"));

    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(ModThumbnailResult {
        data_url: format!("data:{mime};base64,{encoded}"),
        source_url: Some(source_url.to_owned()),
        file_path: target.to_string_lossy().into_owned(),
        updated: true,
    })
}

/// Removes sidecar thumbnail files when uninstalling a single-file `.pak` mod.
pub fn cleanup_sidecars(mod_path: &Path) {
    if mod_path.is_dir() {
        return;
    }
    let Some((dir, prefix)) = sidecar_location(mod_path) else {
        return;
    };
    for ext in EXTENSIONS {
        let _ = std::fs::remove_file(dir.join(format!("{prefix}.{ext}")));
    }
    let _ = std::fs::remove_file(url_sidecar_path(&dir, &prefix));
}

fn validate_mod_path(state: &AppState, raw: &str) -> AppResult<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Config("Missing mod path.".into()));
    }
    let path = PathBuf::from(trimmed);
    let canonical = path
        .canonicalize()
        .map_err(|_| AppError::NotFound("Mod path not found on disk.".into()))?;

    let mut allowed_roots: Vec<PathBuf> = Vec::new();
    if let Ok(settings) = state.get_settings() {
        if !settings.staging_dir.trim().is_empty() {
            allowed_roots.push(PathBuf::from(&settings.staging_dir));
        }
        for inst in game_detect::detect_installations(
            settings.steam_root_override.as_deref(),
            settings.epic_root_override.as_deref(),
            settings.gamepass_root_override.as_deref(),
        ) {
            if !inst.root_path.trim().is_empty() {
                allowed_roots.push(PathBuf::from(&inst.root_path));
            }
            if !inst.ue4ss_mods_dir.trim().is_empty() {
                allowed_roots.push(PathBuf::from(&inst.ue4ss_mods_dir));
            }
            if !inst.paks_dir.trim().is_empty() {
                allowed_roots.push(PathBuf::from(&inst.paks_dir));
            }
        }
    }
    if let Ok(worlds) = state.db.list_server_worlds() {
        for w in worlds {
            if !w.install_dir.trim().is_empty() {
                allowed_roots.push(PathBuf::from(&w.install_dir));
            }
        }
    }

    for root in allowed_roots {
        if let Ok(canon_root) = root.canonicalize() {
            if canonical.starts_with(&canon_root) && canonical != canon_root {
                return Ok(canonical);
            }
        }
    }

    Err(AppError::Config(
        "Thumbnails can only be saved inside recognized game, staging, or server mod folders."
            .into(),
    ))
}

fn build_thumb_client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent(concat!(
            "Dragonwilds-Sync/",
            env!("CARGO_PKG_VERSION"),
            " (Windows; Tauri)"
        ))
        .build()
        .map_err(|e| AppError::Other(e.to_string()))
}

async fn resolve_remote_thumbnail_url(project: i64) -> Option<String> {
    let client = build_thumb_client().ok()?;
    if project > 0 {
        let gql = r#"query ModThumb($ids: [CompositeDomainWithIdInput!]!) {
            legacyModsByDomain(ids: $ids) {
                nodes { pictureUrl }
            }
        }"#;
        let mut req = client
            .post("https://api.nexusmods.com/v2/graphql")
            .json(&serde_json::json!({
                "query": gql,
                "variables": {
                    "ids": [{ "gameDomain": nexus::NEXUS_GAME_DOMAIN, "modId": project }]
                }
            }));
        if let Some(key) = nexus::get_api_key() {
            req = req.header("apikey", key);
        }
        if let Ok(resp) = req.send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    if let Some(url) = json
                        .pointer("/data/legacyModsByDomain/nodes/0/pictureUrl")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.trim().is_empty())
                    {
                        return Some(url.to_owned());
                    }
                }
            }
        }
        return None;
    }

    let cf_id = -project;
    let api_key = curseforge::get_curseforge_api_key()?;
    let resp = client
        .get(format!("https://api.curseforge.com/v1/mods/{cf_id}"))
        .header("x-api-key", api_key)
        .header("Accept", "application/json")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: serde_json::Value = resp.json().await.ok()?;
    json.pointer("/data/logo/thumbnailUrl")
        .or_else(|| json.pointer("/data/logo/url"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned)
}

async fn download_image_bytes(url: url::Url) -> AppResult<Vec<u8>> {
    use futures_util::StreamExt;
    let client = build_thumb_client()?;
    let resp = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| AppError::Other(format!("Thumbnail download failed: {e}")))?;
    if resp
        .content_length()
        .is_some_and(|len| len as usize > MAX_THUMB_BYTES)
    {
        return Err(AppError::Other("Thumbnail image exceeds 2 MiB limit.".into()));
    }
    let mut out = Vec::with_capacity(32 * 1024);
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| AppError::Other(format!("Thumbnail download failed: {e}")))?;
        if out.len().saturating_add(bytes.len()) > MAX_THUMB_BYTES {
            return Err(AppError::Other("Thumbnail image exceeds 2 MiB limit.".into()));
        }
        out.extend_from_slice(&bytes);
    }
    Ok(out)
}

#[tauri::command]
pub async fn mod_thumbnail_read(
    state: State<'_, AppState>,
    mod_path: String,
) -> AppResult<Option<ModThumbnailResult>> {
    let valid = validate_mod_path(&state, &mod_path)?;
    tokio::task::spawn_blocking(move || Ok(read_existing_thumbnail(&valid)))
        .await
        .map_err(|_| AppError::Other("Failed to read mod thumbnail.".into()))?
}

#[tauri::command]
pub async fn mod_thumbnail_sync(
    state: State<'_, AppState>,
    mod_path: String,
    project: Option<i64>,
    image_url: Option<String>,
    force: Option<bool>,
) -> AppResult<Option<ModThumbnailResult>> {
    let valid = validate_mod_path(&state, &mod_path)?;
    let force = force.unwrap_or(false);
    let cleaned_hint = image_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    let (existing, stored_url) = {
        let p = valid.clone();
        tokio::task::spawn_blocking(move || {
            let existing = read_existing_thumbnail(&p);
            let stored = sidecar_location(&p).and_then(|(d, pref)| read_stored_url(&d, &pref));
            (existing, stored)
        })
        .await
        .map_err(|_| AppError::Other("Failed to inspect mod thumbnail.".into()))?
    };

    // Fast path: already saved with the mod, not forcing overwrite, and no newer URL provided.
    if !force {
        if let Some(ref saved) = existing {
            let url_changed = match (&cleaned_hint, &stored_url) {
                (Some(next), Some(prev)) => next != prev,
                (Some(_), None) => true,
                (None, _) => false,
            };
            if !url_changed {
                return Ok(Some(saved.clone()));
            }
        }
    }

    // Resolve the URL to download (prefer explicit hint unless forcing a fresh lookup by project).
    let remote_url = if force {
        if let Some(proj) = project.filter(|&id| id != 0) {
            resolve_remote_thumbnail_url(proj).await.or(cleaned_hint)
        } else {
            cleaned_hint
        }
    } else if let Some(hint) = cleaned_hint {
        Some(hint)
    } else if let Some(proj) = project.filter(|&id| id != 0) {
        resolve_remote_thumbnail_url(proj).await
    } else {
        None
    };

    let Some(target_url_str) = remote_url else {
        return Ok(existing);
    };

    // If not forcing and the resolved URL matches what we already saved on disk, skip downloading.
    if !force {
        if let (Some(ref saved), Some(ref prev)) = (&existing, &stored_url) {
            if prev == &target_url_str {
                return Ok(Some(saved.clone()));
            }
        }
    }

    let Some(parsed_url) = approved_image_url(&target_url_str) else {
        return Ok(existing);
    };

    let bytes = match download_image_bytes(parsed_url).await {
        Ok(b) => b,
        Err(_) if existing.is_some() => return Ok(existing),
        Err(err) => return Err(err),
    };

    let saved = tokio::task::spawn_blocking(move || write_thumbnail(&valid, &bytes, &target_url_str))
        .await
        .map_err(|_| AppError::Other("Failed to save mod thumbnail.".into()))??;

    Ok(Some(saved))
}

#[cfg(test)]
mod tests {
    use super::*;

    const TINY_PNG: &[u8] = &[
        0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H', b'D',
        b'R',
    ];
    const TINY_JPG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F'];

    #[test]
    fn saves_reads_and_overwrites_folder_and_pak_thumbnails() {
        let tmp = tempfile::tempdir().unwrap();
        let mod_dir = tmp.path().join("GrandExchange");
        std::fs::create_dir_all(&mod_dir).unwrap();

        let first = write_thumbnail(
            &mod_dir,
            TINY_PNG,
            "https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/1.png",
        )
        .unwrap();
        assert!(first.data_url.starts_with("data:image/png;base64,"));
        assert!(mod_dir.join(".sync-thumb.png").is_file());
        assert!(mod_dir.join(".sync-thumb.url").is_file());

        let read_back = read_existing_thumbnail(&mod_dir).unwrap();
        assert_eq!(read_back.data_url, first.data_url);
        assert_eq!(read_back.source_url, first.source_url);

        // Overwrite with updated thumbnail in a different format -> removes old .png
        let second = write_thumbnail(
            &mod_dir,
            TINY_JPG,
            "https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/2.jpg",
        )
        .unwrap();
        assert!(second.data_url.starts_with("data:image/jpeg;base64,"));
        assert!(!mod_dir.join(".sync-thumb.png").exists());
        assert!(mod_dir.join(".sync-thumb.jpg").is_file());

        // Single-file PAK mod sidecars + cleanup
        let pak = tmp.path().join("CustomLighting_P.pak.disabled");
        std::fs::write(&pak, b"pak").unwrap();
        let pak_thumb = write_thumbnail(
            &pak,
            TINY_PNG,
            "https://media.forgecdn.net/avatars/thumbnails/1/2/3.png",
        )
        .unwrap();
        assert!(pak_thumb.file_path.ends_with(".CustomLighting_P.sync-thumb.png"));
        cleanup_sidecars(&pak);
        assert!(!tmp.path().join(".CustomLighting_P.sync-thumb.png").exists());
        assert!(!tmp.path().join(".CustomLighting_P.sync-thumb.url").exists());
    }

    #[test]
    fn validates_image_cdn_urls_and_rejects_non_image_payloads() {
        assert!(approved_image_url(
            "https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/123.jpg"
        )
        .is_some());
        assert!(approved_image_url("https://media.forgecdn.net/avatars/1/2/thumb.webp").is_some());
        assert!(approved_image_url("http://staticdelivery.nexusmods.com/x.jpg").is_none());
        assert!(approved_image_url("https://evil.example.com/x.jpg").is_none());

        let tmp = tempfile::tempdir().unwrap();
        assert!(write_thumbnail(tmp.path(), b"<html>not an image</html>", "https://staticdelivery.nexusmods.com/x.jpg").is_err());
    }
}
