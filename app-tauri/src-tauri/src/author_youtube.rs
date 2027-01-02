//! Direct YouTube Data API v3 OAuth 2.0 (PKCE loopback) + Resumable Video Upload Suite.
//!
//! Security & privacy:
//! - Zero hardcoded Google OAuth client secrets: authors supply their own Google Cloud
//!   Desktop OAuth Client ID (and optional Client Secret), stored securely in the OS Keyring.
//! - Uses RFC 7636 PKCE (`S256`) + per-flow CSRF `state` over an ephemeral `127.0.0.1` loopback port.
//! - Streams video files in 4 MiB chunks via YouTube's official Resumable Upload protocol
//!   with live `youtube-upload-progress` events and optional custom thumbnail upload.

use crate::{AppError, AppResult};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    io::Read,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

const KEYRING_SERVICE: &str = "dragonwilds-sync";
const YT_CLIENT_ID_KEY: &str = "youtube_oauth_client_id";
const YT_CLIENT_SECRET_KEY: &str = "youtube_oauth_client_secret";
const YT_REFRESH_TOKEN_KEY: &str = "youtube_oauth_refresh_token";
const YT_ACCESS_TOKEN_KEY: &str = "youtube_oauth_access_token";
const YT_TOKEN_EXPIRY_KEY: &str = "youtube_oauth_expires_at";
const YT_CHANNEL_META_KEY: &str = "youtube_oauth_channel_meta";

const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const YT_API_BASE: &str = "https://www.googleapis.com/youtube/v3";
const YT_UPLOAD_BASE: &str = "https://www.googleapis.com/upload/youtube/v3";

const UPLOAD_CHUNK_BYTES: usize = 4 * 1024 * 1024; // 4 MiB (multiple of 256 KiB as required by YouTube)
const MAX_VIDEO_BYTES: u64 = 4 * 1024 * 1024 * 1024; // 4 GiB
const MAX_THUMBNAIL_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB (YouTube API limit)

fn bad(msg: impl Into<String>) -> AppError {
    AppError::Config(msg.into())
}

fn read_secret(user: &str) -> Option<String> {
    keyring::Entry::new(KEYRING_SERVICE, user)
        .ok()
        .and_then(|e| e.get_password().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn write_secret(user: &str, value: &str) -> AppResult<()> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, user)
        .map_err(|e| AppError::Other(format!("Keyring unavailable: {e}")))?;
    let trimmed = value.trim();
    if trimmed.is_empty() {
        let _ = entry.delete_credential();
    } else {
        entry
            .set_password(trimmed)
            .map_err(|e| AppError::Other(format!("Could not save credential: {e}")))?;
    }
    Ok(())
}

fn delete_secret(user: &str) {
    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, user) {
        let _ = entry.delete_credential();
    }
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn yt_http_client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent("Dragonwilds-Sync-YouTubeSuite/1.0")
        .https_only(true)
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| AppError::Other(format!("HTTP client init failed: {e}")))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeOAuthStatus {
    pub client_configured: bool,
    pub client_id_hint: Option<String>,
    pub connected: bool,
    pub channel_id: Option<String>,
    pub channel_title: Option<String>,
    pub expires_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeUploadRequest {
    pub video_path: String,
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub privacy_status: String, // "private" | "unlisted" | "public"
    pub category_id: Option<String>,
    pub made_for_kids: bool,
    pub thumbnail_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeUploadProgressEvent {
    pub stage: String,
    pub detail: String,
    pub bytes_uploaded: u64,
    pub total_bytes: u64,
    pub percent: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeUploadResult {
    pub video_id: String,
    pub url: String,
    pub studio_edit_url: String,
    pub privacy_status: String,
    pub thumbnail_applied: bool,
    pub thumbnail_warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeMyVideoItem {
    pub video_id: String,
    pub title: String,
    pub url: String,
    pub thumbnail_url: String,
    pub published_at: String,
    pub privacy_status: String,
}

fn generate_pkce_pair() -> (String, String) {
    let mut raw = Vec::with_capacity(48);
    for _ in 0..3 {
        raw.extend_from_slice(uuid::Uuid::new_v4().as_bytes());
    }
    let verifier = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&raw);
    let digest = Sha256::digest(verifier.as_bytes());
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest);
    (verifier, challenge)
}

fn build_google_auth_url(
    client_id: &str,
    redirect_uri: &str,
    state: &str,
    code_challenge: &str,
) -> AppResult<String> {
    let mut url = url::Url::parse(GOOGLE_AUTH_URL).map_err(|e| bad(e.to_string()))?;
    url.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("response_type", "code")
        .append_pair(
            "scope",
            "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
        )
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent")
        .append_pair("state", state)
        .append_pair("code_challenge", code_challenge)
        .append_pair("code_challenge_method", "S256");
    Ok(url.to_string())
}

fn parse_oauth_callback_query(http_request_head: &str) -> HashMap<String, String> {
    let first_line = http_request_head.lines().next().unwrap_or("");
    let path = first_line.split_whitespace().nth(1).unwrap_or("/");
    let dummy = format!("http://127.0.0.1{path}");
    let Ok(parsed) = url::Url::parse(&dummy) else {
        return HashMap::new();
    };
    parsed
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect()
}

fn build_resumable_metadata(req: &YouTubeUploadRequest) -> AppResult<serde_json::Value> {
    let title = req.title.trim();
    if title.is_empty() {
        return Err(bad("Video title cannot be empty."));
    }
    if title.chars().count() > 100 {
        return Err(bad("YouTube video titles must be 100 characters or fewer."));
    }
    let privacy = match req.privacy_status.trim().to_ascii_lowercase().as_str() {
        "public" => "public",
        "unlisted" => "unlisted",
        "private" => "private",
        _ => return Err(bad("Privacy must be private, unlisted, or public.")),
    };
    let clean_tags: Vec<String> = req
        .tags
        .iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .take(30)
        .collect();
    let category_id = req
        .category_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        .unwrap_or("20"); // 20 = Gaming

    Ok(serde_json::json!({
        "snippet": {
            "title": title,
            "description": req.description,
            "tags": clean_tags,
            "categoryId": category_id
        },
        "status": {
            "privacyStatus": privacy,
            "selfDeclaredMadeForKids": req.made_for_kids
        }
    }))
}

fn video_mime_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        _ => "application/octet-stream",
    }
}

fn image_mime_for_path(path: &Path) -> AppResult<&'static str> {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" => Ok("image/jpeg"),
        "png" => Ok("image/png"),
        "webp" => Ok("image/webp"),
        _ => Err(bad("YouTube thumbnails must be JPG, PNG, or WebP.")),
    }
}

fn load_channel_meta() -> (Option<String>, Option<String>) {
    let Some(raw) = read_secret(YT_CHANNEL_META_KEY) else {
        return (None, None);
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return (None, None);
    };
    (
        val.get("id").and_then(|v| v.as_str()).map(String::from),
        val.get("title").and_then(|v| v.as_str()).map(String::from),
    )
}

fn read_oauth_status() -> YouTubeOAuthStatus {
    let client_id = read_secret(YT_CLIENT_ID_KEY);
    let hint = client_id.as_ref().map(|id| {
        if id.len() > 20 {
            format!("{}…{}", &id[..10], &id[id.len() - 8..])
        } else {
            id.clone()
        }
    });
    let has_refresh = read_secret(YT_REFRESH_TOKEN_KEY).is_some();
    let has_access = read_secret(YT_ACCESS_TOKEN_KEY).is_some();
    let expires_at = read_secret(YT_TOKEN_EXPIRY_KEY).and_then(|s| s.parse::<u64>().ok());
    let (channel_id, channel_title) = load_channel_meta();
    YouTubeOAuthStatus {
        client_configured: client_id.is_some(),
        client_id_hint: hint,
        connected: client_id.is_some() && (has_refresh || has_access),
        channel_id,
        channel_title,
        expires_at,
    }
}

async fn ensure_valid_access_token(client: &reqwest::Client) -> AppResult<String> {
    let access = read_secret(YT_ACCESS_TOKEN_KEY);
    let expires_at = read_secret(YT_TOKEN_EXPIRY_KEY)
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    if let Some(tok) = access {
        if expires_at > now_unix() + 90 {
            return Ok(tok);
        }
    }
    let client_id = read_secret(YT_CLIENT_ID_KEY)
        .ok_or_else(|| bad("Google OAuth Client ID is not configured."))?;
    let refresh_token = read_secret(YT_REFRESH_TOKEN_KEY)
        .ok_or_else(|| bad("YouTube OAuth session expired. Sign in with Google again."))?;
    let client_secret = read_secret(YT_CLIENT_SECRET_KEY);

    let mut form = vec![
        ("client_id", client_id.as_str()),
        ("refresh_token", refresh_token.as_str()),
        ("grant_type", "refresh_token"),
    ];
    let secret_owned;
    if let Some(sec) = client_secret {
        secret_owned = sec;
        form.push(("client_secret", secret_owned.as_str()));
    }

    let resp = client
        .post(GOOGLE_TOKEN_URL)
        .form(&form)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("Google token refresh failed: {}", e.without_url())))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::Other(format!(
            "Google token refresh rejected (HTTP {}): {}",
            status.as_u16(),
            body.chars().take(240).collect::<String>()
        )));
    }
    let doc: serde_json::Value = serde_json::from_str(&body)?;
    let new_access = doc
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| bad("Google token response missing access_token."))?
        .to_string();
    let expires_in = doc.get("expires_in").and_then(|v| v.as_u64()).unwrap_or(3500);
    write_secret(YT_ACCESS_TOKEN_KEY, &new_access)?;
    write_secret(YT_TOKEN_EXPIRY_KEY, &(now_unix() + expires_in).to_string())?;
    Ok(new_access)
}

#[tauri::command]
pub fn author_youtube_oauth_status() -> YouTubeOAuthStatus {
    read_oauth_status()
}

#[tauri::command]
pub fn author_youtube_save_oauth_client(
    client_id: String,
    client_secret: Option<String>,
) -> AppResult<YouTubeOAuthStatus> {
    let id = client_id.trim();
    if id.is_empty() {
        delete_secret(YT_CLIENT_ID_KEY);
        delete_secret(YT_CLIENT_SECRET_KEY);
        delete_secret(YT_REFRESH_TOKEN_KEY);
        delete_secret(YT_ACCESS_TOKEN_KEY);
        delete_secret(YT_TOKEN_EXPIRY_KEY);
        delete_secret(YT_CHANNEL_META_KEY);
        return Ok(read_oauth_status());
    }
    if !id.ends_with(".apps.googleusercontent.com") {
        return Err(bad(
            "Enter a valid Google OAuth Desktop Client ID ending in .apps.googleusercontent.com.",
        ));
    }
    write_secret(YT_CLIENT_ID_KEY, id)?;
    if let Some(sec) = client_secret {
        write_secret(YT_CLIENT_SECRET_KEY, sec.trim())?;
    }
    Ok(read_oauth_status())
}

#[tauri::command]
pub fn author_youtube_oauth_disconnect() -> YouTubeOAuthStatus {
    delete_secret(YT_REFRESH_TOKEN_KEY);
    delete_secret(YT_ACCESS_TOKEN_KEY);
    delete_secret(YT_TOKEN_EXPIRY_KEY);
    delete_secret(YT_CHANNEL_META_KEY);
    read_oauth_status()
}

#[tauri::command]
pub async fn author_youtube_oauth_connect(app: AppHandle) -> AppResult<YouTubeOAuthStatus> {
    use tauri_plugin_opener::OpenerExt;
    let client_id = read_secret(YT_CLIENT_ID_KEY).ok_or_else(|| {
        bad("Save your Google Cloud Desktop OAuth Client ID first before signing in.")
    })?;
    let client_secret = read_secret(YT_CLIENT_SECRET_KEY);

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| AppError::Other(format!("Could not bind local OAuth callback port: {e}")))?;
    let port = listener
        .local_addr()
        .map_err(|e| AppError::Other(e.to_string()))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");

    let (code_verifier, code_challenge) = generate_pkce_pair();
    let expected_state = uuid::Uuid::new_v4().to_string();
    let auth_url = build_google_auth_url(&client_id, &redirect_uri, &expected_state, &code_challenge)?;

    // Open system browser for Google OAuth consent
    app.opener()
        .open_url(&auth_url, None::<&str>)
        .map_err(|e| AppError::Other(format!("Could not open browser for Google sign-in: {e}")))?;

    // Wait up to 180 seconds for the loopback redirect
    let (mut socket, _) = tokio::time::timeout(Duration::from_secs(180), listener.accept())
        .await
        .map_err(|_| bad("Google sign-in timed out after 3 minutes. Please try again."))?
        .map_err(|e| AppError::Other(format!("OAuth callback accept failed: {e}")))?;

    let mut req_buf = vec![0u8; 8192];
    let n = socket
        .read(&mut req_buf)
        .await
        .map_err(|e| AppError::Other(format!("OAuth callback read failed: {e}")))?;
    let head = String::from_utf8_lossy(&req_buf[..n]);
    let params = parse_oauth_callback_query(&head);

    let html_reply = if params.contains_key("error") {
        "<!doctype html><html><body style='font-family:system-ui;background:#111;color:#eee;padding:2rem'><h2>YouTube Sign-In Cancelled</h2><p>You can close this tab and return to Dragonwilds: Sync.</p></body></html>"
    } else {
        "<!doctype html><html><body style='font-family:system-ui;background:#111;color:#eee;padding:2rem'><h2>YouTube Connected!</h2><p>You can close this browser tab and return to Dragonwilds: Sync.</p></body></html>"
    };
    let http_resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        html_reply.len(),
        html_reply
    );
    let _ = socket.write_all(http_resp.as_bytes()).await;
    let _ = socket.shutdown().await;

    if let Some(err) = params.get("error") {
        return Err(bad(format!("Google sign-in declined: {err}")));
    }
    if params.get("state").map(String::as_str) != Some(expected_state.as_str()) {
        return Err(bad("OAuth state mismatch. Please retry sign-in."));
    }
    let code = params
        .get("code")
        .filter(|s| !s.is_empty())
        .ok_or_else(|| bad("Google did not return an authorization code."))?;

    let client = yt_http_client()?;
    let mut form = vec![
        ("code", code.as_str()),
        ("client_id", client_id.as_str()),
        ("redirect_uri", redirect_uri.as_str()),
        ("grant_type", "authorization_code"),
        ("code_verifier", code_verifier.as_str()),
    ];
    let sec_owned;
    if let Some(sec) = client_secret {
        sec_owned = sec;
        form.push(("client_secret", sec_owned.as_str()));
    }

    let token_resp = client
        .post(GOOGLE_TOKEN_URL)
        .form(&form)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("Token exchange failed: {}", e.without_url())))?;
    let t_status = token_resp.status();
    let t_body = token_resp.text().await.unwrap_or_default();
    if !t_status.is_success() {
        return Err(AppError::Other(format!(
            "Google token exchange rejected (HTTP {}): {}",
            t_status.as_u16(),
            t_body.chars().take(260).collect::<String>()
        )));
    }
    let doc: serde_json::Value = serde_json::from_str(&t_body)?;
    let access_token = doc
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| bad("Google response missing access_token."))?;
    let expires_in = doc.get("expires_in").and_then(|v| v.as_u64()).unwrap_or(3500);

    write_secret(YT_ACCESS_TOKEN_KEY, access_token)?;
    write_secret(YT_TOKEN_EXPIRY_KEY, &(now_unix() + expires_in).to_string())?;
    if let Some(rt) = doc.get("refresh_token").and_then(|v| v.as_str()) {
        write_secret(YT_REFRESH_TOKEN_KEY, rt)?;
    }

    // Fetch channel title & ID
    let ch_resp = client
        .get(format!("{YT_API_BASE}/channels?part=snippet&mine=true"))
        .bearer_auth(access_token)
        .send()
        .await;
    if let Ok(resp) = ch_resp {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<serde_json::Value>().await {
                if let Some(item) = val.pointer("/items/0") {
                    let cid = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let title = item
                        .pointer("/snippet/title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("My YouTube Channel");
                    let meta = serde_json::json!({ "id": cid, "title": title });
                    let _ = write_secret(YT_CHANNEL_META_KEY, &meta.to_string());
                }
            }
        }
    }

    Ok(read_oauth_status())
}

#[tauri::command]
pub async fn author_youtube_list_my_videos(
    max_results: Option<u8>,
) -> AppResult<Vec<YouTubeMyVideoItem>> {
    let client = yt_http_client()?;
    let token = ensure_valid_access_token(&client).await?;
    let max = max_results.unwrap_or(20).clamp(1, 50);

    // 1. Get the user's uploads playlist ID
    let ch_val: serde_json::Value = client
        .get(format!("{YT_API_BASE}/channels?part=contentDetails&mine=true"))
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| AppError::Other(e.without_url().to_string()))?
        .error_for_status()
        .map_err(|e| AppError::Other(format!("YouTube channel query failed: {e}")))?
        .json()
        .await
        .map_err(|e| AppError::Other(format!("YouTube channel JSON error: {e}")))?;

    let Some(uploads_playlist) = ch_val
        .pointer("/items/0/contentDetails/relatedPlaylists/uploads")
        .and_then(|v| v.as_str())
    else {
        return Ok(Vec::new());
    };

    // 2. Fetch recent playlist items (includes public, unlisted, and private!)
    let items_val: serde_json::Value = client
        .get(format!(
            "{YT_API_BASE}/playlistItems?part=snippet,status&playlistId={uploads_playlist}&maxResults={max}"
        ))
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| AppError::Other(e.without_url().to_string()))?
        .error_for_status()
        .map_err(|e| AppError::Other(format!("YouTube uploads query failed: {e}")))?
        .json()
        .await
        .map_err(|e| AppError::Other(format!("YouTube uploads JSON error: {e}")))?;

    let mut out = Vec::new();
    if let Some(arr) = items_val.get("items").and_then(|v| v.as_array()) {
        for item in arr {
            let Some(vid) = item
                .pointer("/snippet/resourceId/videoId")
                .and_then(|v| v.as_str())
            else {
                continue;
            };
            let title = item
                .pointer("/snippet/title")
                .and_then(|v| v.as_str())
                .unwrap_or("Untitled video")
                .to_string();
            let published_at = item
                .pointer("/snippet/publishedAt")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let thumb = item
                .pointer("/snippet/thumbnails/medium/url")
                .or_else(|| item.pointer("/snippet/thumbnails/high/url"))
                .or_else(|| item.pointer("/snippet/thumbnails/default/url"))
                .and_then(|v| v.as_str())
                .map(String::from)
                .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg"));
            let privacy = item
                .pointer("/status/privacyStatus")
                .and_then(|v| v.as_str())
                .unwrap_or("public")
                .to_string();
            out.push(YouTubeMyVideoItem {
                video_id: vid.to_string(),
                title,
                url: format!("https://www.youtube.com/watch?v={vid}"),
                thumbnail_url: thumb,
                published_at,
                privacy_status: privacy,
            });
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn author_youtube_upload_video(
    app: AppHandle,
    request: YouTubeUploadRequest,
) -> AppResult<YouTubeUploadResult> {
    let video_path = Path::new(&request.video_path);
    if !video_path.is_file() {
        return Err(bad("Selected video file does not exist."));
    }
    let total_bytes = std::fs::metadata(video_path)?.len();
    if total_bytes == 0 || total_bytes > MAX_VIDEO_BYTES {
        return Err(bad("Video file must be between 1 byte and 4 GiB."));
    }

    let metadata = build_resumable_metadata(&request)?;
    let privacy = metadata["status"]["privacyStatus"]
        .as_str()
        .unwrap_or("unlisted")
        .to_string();
    let mime = video_mime_for_path(video_path);

    let emit_prog = |stage: &str, detail: &str, uploaded: u64| {
        let pct = if total_bytes > 0 {
            ((uploaded.saturating_mul(100)) / total_bytes).min(100) as u8
        } else {
            0
        };
        let _ = app.emit_to(
            "main",
            "youtube-upload-progress",
            YouTubeUploadProgressEvent {
                stage: stage.to_string(),
                detail: detail.to_string(),
                bytes_uploaded: uploaded,
                total_bytes,
                percent: pct,
            },
        );
    };

    emit_prog("auth", "Authenticating with YouTube Data API…", 0);
    let client = yt_http_client()?;
    let token = ensure_valid_access_token(&client).await?;

    // Step 1: Initiate resumable upload session
    emit_prog("init", "Starting resumable YouTube upload session…", 0);
    let init_resp = client
        .post(format!(
            "{YT_UPLOAD_BASE}/videos?uploadType=resumable&part=snippet,status"
        ))
        .bearer_auth(&token)
        .header("X-Upload-Content-Length", total_bytes.to_string())
        .header("X-Upload-Content-Type", mime)
        .json(&metadata)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("Failed to start YouTube upload: {}", e.without_url())))?;

    if !init_resp.status().is_success() {
        let status = init_resp.status().as_u16();
        let body = init_resp.text().await.unwrap_or_default();
        return Err(AppError::Other(format!(
            "YouTube rejected upload init (HTTP {status}): {}",
            body.chars().take(280).collect::<String>()
        )));
    }

    let upload_uri = init_resp
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| bad("YouTube did not return a resumable upload Location header."))?
        .to_string();

    // Step 2: Stream file in 4 MiB chunks
    let mut file = File::open(video_path)?;
    let mut offset: u64 = 0;
    let mut buf = vec![0u8; UPLOAD_CHUNK_BYTES];
    let mut final_body = String::new();

    while offset < total_bytes {
        let to_read = (total_bytes - offset).min(UPLOAD_CHUNK_BYTES as u64) as usize;
        let mut filled = 0;
        while filled < to_read {
            let n = file.read(&mut buf[filled..to_read])?;
            if n == 0 {
                break;
            }
            filled += n;
        }
        if filled == 0 {
            break;
        }
        let end = offset + filled as u64 - 1;
        let range = format!("bytes {offset}-{end}/{total_bytes}");
        emit_prog(
            "uploading",
            &format!(
                "Uploading {:.1} / {:.1} MB…",
                (offset + filled as u64) as f64 / 1_048_576.0,
                total_bytes as f64 / 1_048_576.0
            ),
            offset,
        );

        let chunk_resp = client
            .put(&upload_uri)
            .bearer_auth(&token)
            .header(reqwest::header::CONTENT_TYPE, mime)
            .header(reqwest::header::CONTENT_RANGE, range)
            .body(buf[..filled].to_vec())
            .timeout(Duration::from_secs(300))
            .send()
            .await
            .map_err(|e| {
                AppError::Other(format!(
                    "YouTube upload interrupted at {offset} bytes: {}",
                    e.without_url()
                ))
            })?;

        let status = chunk_resp.status();
        let text = chunk_resp.text().await.unwrap_or_default();
        offset += filled as u64;

        if status.as_u16() == 308 {
            // Resume incomplete — continue with next chunk
            continue;
        } else if status.is_success() {
            final_body = text;
            break;
        } else {
            return Err(AppError::Other(format!(
                "YouTube chunk upload failed (HTTP {}): {}",
                status.as_u16(),
                text.chars().take(280).collect::<String>()
            )));
        }
    }

    let created: serde_json::Value = serde_json::from_str(&final_body)
        .map_err(|_| bad("Upload finished, but YouTube returned an unexpected response."))?;
    let video_id = created
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| bad("YouTube response did not contain a video ID."))?
        .to_string();

    // Step 3: Optional custom thumbnail upload
    let mut thumbnail_applied = false;
    let mut thumbnail_warning = None;
    if let Some(ref thumb_str) = request.thumbnail_path {
        let trimmed = thumb_str.trim();
        if !trimmed.is_empty() {
            let thumb_path = Path::new(trimmed);
            if thumb_path.is_file() {
                let thumb_len = std::fs::metadata(thumb_path)?.len();
                if thumb_len > MAX_THUMBNAIL_BYTES {
                    thumbnail_warning =
                        Some("Thumbnail skipped: exceeds YouTube's 2 MB limit.".into());
                } else if let Ok(thumb_mime) = image_mime_for_path(thumb_path) {
                    emit_prog("thumbnail", "Uploading custom thumbnail…", total_bytes);
                    let img_bytes = std::fs::read(thumb_path)?;
                    let t_resp = client
                        .post(format!(
                            "{YT_UPLOAD_BASE}/thumbnails/set?videoId={video_id}"
                        ))
                        .bearer_auth(&token)
                        .header(reqwest::header::CONTENT_TYPE, thumb_mime)
                        .body(img_bytes)
                        .send()
                        .await;
                    match t_resp {
                        Ok(r) if r.status().is_success() => thumbnail_applied = true,
                        Ok(r) => {
                            thumbnail_warning = Some(format!(
                                "Video uploaded, but thumbnail returned HTTP {} (custom thumbnails require a phone-verified YouTube channel).",
                                r.status().as_u16()
                            ));
                        }
                        Err(e) => {
                            thumbnail_warning = Some(format!(
                                "Video uploaded, but thumbnail upload failed: {}",
                                e.without_url()
                            ));
                        }
                    }
                }
            }
        }
    }

    emit_prog("complete", "Video uploaded to YouTube!", total_bytes);
    Ok(YouTubeUploadResult {
        url: format!("https://www.youtube.com/watch?v={video_id}"),
        studio_edit_url: format!("https://studio.youtube.com/video/{video_id}/edit"),
        video_id,
        privacy_status: privacy,
        thumbnail_applied,
        thumbnail_warning,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_pkce_and_google_oauth_url() {
        let (verifier, challenge) = generate_pkce_pair();
        assert!(verifier.len() >= 43);
        assert_ne!(verifier, challenge);
        let url = build_google_auth_url(
            "123.apps.googleusercontent.com",
            "http://127.0.0.1:45678/callback",
            "csrf-state-1",
            &challenge,
        )
        .unwrap();
        assert!(url.contains("code_challenge_method=S256"));
        assert!(url.contains("youtube.upload"));
        assert!(url.contains("access_type=offline"));
    }

    #[test]
    fn parses_oauth_loopback_query_and_builds_upload_metadata() {
        let head = "GET /callback?state=abc123&code=4%2F0AQlEd HTTP/1.1\r\nHost: 127.0.0.1\r\n";
        let params = parse_oauth_callback_query(head);
        assert_eq!(params.get("state").map(String::as_str), Some("abc123"));
        assert_eq!(params.get("code").map(String::as_str), Some("4/0AQlEd"));

        let req = YouTubeUploadRequest {
            video_path: "showcase.mp4".into(),
            title: "Northrend Building Kit Showcase".into(),
            description: "Download on Nexus!".into(),
            tags: vec!["Dragonwilds".into(), "  ".into(), "Mods".into()],
            privacy_status: "unlisted".into(),
            category_id: None,
            made_for_kids: false,
            thumbnail_path: None,
        };
        let meta = build_resumable_metadata(&req).unwrap();
        assert_eq!(meta["snippet"]["categoryId"], "20");
        assert_eq!(meta["snippet"]["tags"], serde_json::json!(["Dragonwilds", "Mods"]));
        assert_eq!(meta["status"]["privacyStatus"], "unlisted");
        assert_eq!(meta["status"]["selfDeclaredMadeForKids"], false);

        let mut bad_req = req.clone();
        bad_req.privacy_status = "secret".into();
        assert!(build_resumable_metadata(&bad_req).is_err());
    }
}
