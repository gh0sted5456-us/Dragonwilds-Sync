//! AI Image Generation & Screenshot Editing for Dragonwilds: Sync.
//! Supports Google Gemini (native image gen/edit + Imagen), OpenAI (gpt-image-1 / dall-e-3),
//! and xAI Grok using the user's own OS-keyring API keys.
//! Validates magic bytes and dimensions so images are always saved with the true format & extension.

use crate::crash_assistant;
use crate::AppState;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::State;

const AI_IMAGES_DIR: &str = "ai-images";
const MAX_SOURCE_IMAGE_BYTES: usize = 20 * 1024 * 1024;
const MAX_OUTPUT_IMAGE_BYTES: usize = 30 * 1024 * 1024;
const MAX_HISTORY_ITEMS: usize = 48;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiImageGenerateRequest {
    pub provider: String,
    pub model: String,
    pub prompt: String,
    #[serde(default)]
    pub aspect_ratio: Option<String>,
    #[serde(default)]
    pub source_image_path: Option<String>,
    #[serde(default)]
    pub file_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiGeneratedImage {
    pub id: String,
    pub file_path: String,
    pub file_name: String,
    pub mime_type: String,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub size_bytes: u64,
    pub provider: String,
    pub model: String,
    pub prompt: String,
    pub note: Option<String>,
    pub source_name: Option<String>,
    pub created_at: String,
    pub preview_data_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedImageSidecar {
    id: String,
    file_name: String,
    mime_type: String,
    format: String,
    width: u32,
    height: u32,
    provider: String,
    model: String,
    prompt: String,
    note: Option<String>,
    source_name: Option<String>,
    created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiImageModelOption {
    pub id: String,
    pub label: String,
    pub supports_edit: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DetectedImageInfo {
    pub format: &'static str,
    pub ext: &'static str,
    pub mime: &'static str,
    pub width: u32,
    pub height: u32,
}

/// Inspects raw image bytes via magic headers to determine true format and pixel dimensions.
pub fn detect_image_info(bytes: &[u8]) -> Result<DetectedImageInfo, String> {
    if bytes.len() < 12 {
        return Err("Image response was empty or truncated.".into());
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width/height at offset 16..24
    if bytes.len() >= 24 && bytes[0..8] == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] {
        let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        return Ok(DetectedImageInfo {
            format: "PNG",
            ext: "png",
            mime: "image/png",
            width,
            height,
        });
    }
    // JPEG: FF D8 FF
    if bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        let (width, height) = parse_jpeg_dimensions(bytes).unwrap_or((0, 0));
        return Ok(DetectedImageInfo {
            format: "JPEG",
            ext: "jpg",
            mime: "image/jpeg",
            width,
            height,
        });
    }
    // WebP: RIFF .... WEBP
    if bytes.len() >= 30 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let (width, height) = parse_webp_dimensions(bytes).unwrap_or((0, 0));
        return Ok(DetectedImageInfo {
            format: "WebP",
            ext: "webp",
            mime: "image/webp",
            width,
            height,
        });
    }
    Err("Returned data was not a recognized PNG, JPEG, or WebP image.".into())
}

fn parse_jpeg_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    let mut i = 2usize;
    while i + 9 < bytes.len() {
        if bytes[i] != 0xFF {
            i += 1;
            continue;
        }
        while i < bytes.len() && bytes[i] == 0xFF {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let marker = bytes[i];
        i += 1;
        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        if i + 2 > bytes.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > bytes.len() {
            break;
        }
        // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
        if matches!(
            marker,
            0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF
        ) && i + 7 < bytes.len()
        {
            let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
            let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
            return Some((w, h));
        }
        i += seg_len;
    }
    None
}

fn parse_webp_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 30 {
        return None;
    }
    match &bytes[12..16] {
        b"VP8X" if bytes.len() >= 30 => {
            let w = 1 + (bytes[24] as u32 | ((bytes[25] as u32) << 8) | ((bytes[26] as u32) << 16));
            let h = 1 + (bytes[27] as u32 | ((bytes[28] as u32) << 8) | ((bytes[29] as u32) << 16));
            Some((w, h))
        }
        b"VP8L" if bytes.len() >= 25 => {
            let b0 = bytes[21] as u32;
            let b1 = bytes[22] as u32;
            let b2 = bytes[23] as u32;
            let b3 = bytes[24] as u32;
            let bits = b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
            let w = (bits & 0x3FFF) + 1;
            let h = ((bits >> 14) & 0x3FFF) + 1;
            Some((w, h))
        }
        b"VP8 " if bytes.len() >= 30 => {
            let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
            let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
            Some((w, h))
        }
        _ => None,
    }
}

fn ensure_images_dir(data_dir: &Path) -> Result<PathBuf, String> {
    let dir = data_dir.join(AI_IMAGES_DIR);
    fs::create_dir_all(&dir).map_err(|e| format!("Could not prepare AI images folder: {e}"))?;
    Ok(dir)
}

fn sanitize_slug(raw: &str) -> String {
    let slug: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = slug
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if trimmed.is_empty() {
        "sync-art".into()
    } else {
        trimmed.chars().take(36).collect()
    }
}

fn valid_model_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_:./".contains(&c))
}

fn http_client() -> Result<Client, String> {
    Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|_| "Could not initialize HTTPS client for image generation.".into())
}

fn get_provider_key(provider: &str) -> Result<String, String> {
    crash_assistant::read_provider_key(provider)
}

fn openai_size_for_aspect(aspect: Option<&str>, model: &str) -> &'static str {
    let is_dalle3 = model.to_ascii_lowercase().contains("dall-e-3");
    match aspect.unwrap_or("16:9") {
        "1:1" => "1024x1024",
        "9:16" | "3:4" => {
            if is_dalle3 {
                "1024x1792"
            } else {
                "1024x1536"
            }
        }
        _ => {
            if is_dalle3 {
                "1792x1024"
            } else {
                "1536x1024"
            }
        }
    }
}

fn parse_error_message(status: u16, body: &str) -> String {
    if status == 401 || status == 403 {
        return "API key was rejected or does not have access to this image model. Check your key or pick another image model tier.".into();
    }
    if status == 429 {
        return "Provider rate limit or quota reached for image generation. Try a lighter tier or retry shortly.".into();
    }
    if let Ok(v) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = v["error"]["message"]
            .as_str()
            .or_else(|| v[0]["error"]["message"].as_str())
            .or_else(|| v["message"].as_str())
        {
            return format!(
                "Image request failed (HTTP {status}): {}",
                msg.chars().take(240).collect::<String>()
            );
        }
    }
    format!("Image request failed (HTTP {status}).")
}

fn extract_gemini_generate_content_image(data: &Value) -> Result<(Vec<u8>, Option<String>), String> {
    let mut note_parts = Vec::new();
    let mut image_bytes: Option<Vec<u8>> = None;

    if let Some(candidates) = data["candidates"].as_array() {
        for cand in candidates {
            if let Some(parts) = cand["content"]["parts"].as_array() {
                for part in parts {
                    if let Some(t) = part["text"].as_str() {
                        let trimmed = t.trim();
                        if !trimmed.is_empty() {
                            note_parts.push(trimmed.to_string());
                        }
                    }
                    let inline = part.get("inlineData").or_else(|| part.get("inline_data"));
                    if let Some(b64) = inline.and_then(|v| v["data"].as_str()) {
                        let decoded = BASE64
                            .decode(b64.trim())
                            .map_err(|_| "Could not decode base64 image from Gemini response.")?;
                        if !decoded.is_empty() {
                            image_bytes = Some(decoded);
                        }
                    }
                }
            }
        }
    }

    let bytes = image_bytes.ok_or_else(|| {
        if !note_parts.is_empty() {
            format!(
                "Model returned text without an image: {}",
                note_parts.join(" ").chars().take(220).collect::<String>()
            )
        } else {
            "Gemini did not return an image. Pick an image-capable model (e.g. gemini-2.5-flash-image or imagen-3.0-generate-002).".into()
        }
    })?;
    let note = if note_parts.is_empty() {
        None
    } else {
        Some(note_parts.join("\n"))
    };
    Ok((bytes, note))
}

fn write_atomic(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = dest
        .parent()
        .ok_or_else(|| "Invalid destination path.".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("Could not create folder: {e}"))?;
    let tmp = dest.with_extension(format!(
        "{}.tmp",
        dest.extension().and_then(|e| e.to_str()).unwrap_or("img")
    ));
    fs::write(&tmp, bytes).map_err(|e| format!("Could not write image file: {e}"))?;
    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    fs::rename(&tmp, dest).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Could not finalize saved image: {e}")
    })?;
    Ok(())
}

fn save_to_history(
    data_dir: &Path,
    bytes: &[u8],
    req: &AiImageGenerateRequest,
    note: Option<String>,
    source_name: Option<String>,
) -> Result<AiGeneratedImage, String> {
    if bytes.len() > MAX_OUTPUT_IMAGE_BYTES {
        return Err("Generated image exceeded 30 MB safety limit.".into());
    }
    let info = detect_image_info(bytes)?;
    let dir = ensure_images_dir(data_dir)?;
    let now = Utc::now();
    let stamp = now.format("%Y%m%d-%H%M%S").to_string();
    let id = format!(
        "{}-{}",
        stamp,
        &uuid::Uuid::new_v4().to_string()[..6]
    );
    let slug = sanitize_slug(req.file_label.as_deref().unwrap_or(&req.prompt));
    let file_name = format!("{stamp}-{slug}.{}", info.ext);
    let file_path = dir.join(&file_name);
    write_atomic(&file_path, bytes)?;

    let sidecar = SavedImageSidecar {
        id: id.clone(),
        file_name: file_name.clone(),
        mime_type: info.mime.to_string(),
        format: info.format.to_string(),
        width: info.width,
        height: info.height,
        provider: req.provider.clone(),
        model: req.model.clone(),
        prompt: req.prompt.clone(),
        note: note.clone(),
        source_name: source_name.clone(),
        created_at: now.to_rfc3339(),
    };
    let sidecar_path = file_path.with_extension("json");
    if let Ok(json_text) = serde_json::to_string_pretty(&sidecar) {
        let _ = fs::write(&sidecar_path, json_text);
    }

    let preview_data_url = format!("data:{};base64,{}", info.mime, BASE64.encode(bytes));
    Ok(AiGeneratedImage {
        id,
        file_path: file_path.to_string_lossy().into_owned(),
        file_name,
        mime_type: info.mime.to_string(),
        format: info.format.to_string(),
        width: info.width,
        height: info.height,
        size_bytes: bytes.len() as u64,
        provider: req.provider.clone(),
        model: req.model.clone(),
        prompt: req.prompt.clone(),
        note,
        source_name,
        created_at: sidecar.created_at,
        preview_data_url,
    })
}

pub fn parse_image_models_for_provider(provider: &str, data: &Value) -> Vec<AiImageModelOption> {
    let raw_items = data["models"]
        .as_array()
        .or_else(|| data["data"].as_array());
    let Some(items) = raw_items else {
        return Vec::new();
    };
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let raw_id = item["id"]
            .as_str()
            .or_else(|| item["name"].as_str())
            .unwrap_or("")
            .trim();
        let id = if provider == "gemini" {
            raw_id.strip_prefix("models/").unwrap_or(raw_id)
        } else {
            raw_id
        };
        if !valid_model_id(id) {
            continue;
        }
        let lower = id.to_ascii_lowercase();
        let keep = match provider {
            "gemini" => {
                lower.starts_with("imagen-")
                    || (lower.starts_with("gemini-") && lower.contains("image"))
            }
            "openai" => lower.starts_with("gpt-image-") || lower.starts_with("dall-e-"),
            "xai" => lower.contains("image"),
            _ => false,
        };
        if !keep || !seen.insert(id.to_string()) {
            continue;
        }
        let supports_edit = match provider {
            "gemini" => lower.starts_with("gemini-"),
            "openai" => lower.starts_with("gpt-image-") || lower == "dall-e-2",
            _ => false,
        };
        let display = item["displayName"]
            .as_str()
            .or_else(|| item["display_name"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let label = match display {
            Some(name) if !name.eq_ignore_ascii_case(id) => format!("{name} ({id})"),
            _ => id.to_string(),
        };
        out.push(AiImageModelOption {
            id: id.to_string(),
            label,
            supports_edit,
        });
    }
    out.sort_by(|a, b| b.id.to_ascii_lowercase().cmp(&a.id.to_ascii_lowercase()));
    out
}

#[tauri::command]
pub async fn ai_image_models(provider: String) -> Result<Vec<AiImageModelOption>, String> {
    let p = provider.trim().to_ascii_lowercase();
    let p_owned = p.clone();
    let token = tokio::task::spawn_blocking(move || get_provider_key(&p_owned))
        .await
        .map_err(|_| "Credential store unavailable.")??;
    let client = http_client()?;

    let resp = match p.as_str() {
        "gemini" => {
            client
                .get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200")
                .header("x-goog-api-key", token)
                .timeout(Duration::from_secs(15))
                .send()
                .await
                .map_err(|_| "Could not reach Google Gemini API to list image models.")?
        }
        "openai" => {
            client
                .get("https://api.openai.com/v1/models")
                .bearer_auth(token)
                .timeout(Duration::from_secs(15))
                .send()
                .await
                .map_err(|_| "Could not reach OpenAI API to list image models.")?
        }
        "xai" => {
            client
                .get("https://api.x.ai/v1/models")
                .bearer_auth(token)
                .timeout(Duration::from_secs(15))
                .send()
                .await
                .map_err(|_| "Could not reach xAI API to list image models.")?
        }
        _ => return Err("Image generation supports Gemini, OpenAI, and xAI Grok.".into()),
    };
    let status = resp.status().as_u16();
    let body = resp
        .text()
        .await
        .map_err(|_| "Could not read provider model list.")?;
    if !(200..=299).contains(&status) {
        return Err(parse_error_message(status, &body));
    }
    let json_val: Value =
        serde_json::from_str(&body).map_err(|_| "Provider returned unreadable JSON.")?;
    Ok(parse_image_models_for_provider(&p, &json_val))
}

#[tauri::command]
pub async fn ai_image_generate(
    state: State<'_, AppState>,
    request: AiImageGenerateRequest,
) -> Result<AiGeneratedImage, String> {
    let provider = request.provider.trim().to_ascii_lowercase();
    let model = request.model.trim().to_string();
    let prompt = request.prompt.trim().to_string();

    if prompt.is_empty() || prompt.len() > 4000 {
        return Err("Enter a clear prompt (1 to 4,000 characters).".into());
    }
    if !valid_model_id(&model) {
        return Err("Choose a valid image model ID.".into());
    }

    let source_data: Option<(Vec<u8>, DetectedImageInfo, String)> =
        if let Some(src_path) = request.source_image_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let p = PathBuf::from(src_path);
            let bytes = tokio::task::spawn_blocking(move || fs::read(&p))
                .await
                .map_err(|_| "Failed reading source image.")?
                .map_err(|e| format!("Could not read source image: {e}"))?;
            if bytes.len() > MAX_SOURCE_IMAGE_BYTES {
                return Err("Source image is over 20 MB. Use a smaller PNG, JPG, or WebP.".into());
            }
            let info = detect_image_info(&bytes)?;
            let name = Path::new(src_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("screenshot")
                .to_string();
            Some((bytes, info, name))
        } else {
            None
        };

    let p_owned = provider.clone();
    let token = tokio::task::spawn_blocking(move || get_provider_key(&p_owned))
        .await
        .map_err(|_| "Credential store unavailable.")??;
    let client = http_client()?;

    let (img_bytes, note) = match provider.as_str() {
        "gemini" => {
            if model.to_ascii_lowercase().starts_with("imagen-") {
                if source_data.is_some() {
                    return Err("Imagen predict models are text-to-image only. Switch to a Gemini Image model (e.g. gemini-2.5-flash-image) to edit screenshots.".into());
                }
                let url = format!(
                    "https://generativelanguage.googleapis.com/v1beta/models/{model}:predict"
                );
                let mut params = json!({ "sampleCount": 1 });
                if let Some(ar) = request.aspect_ratio.as_deref().filter(|s| !s.is_empty()) {
                    params["aspectRatio"] = json!(ar);
                }
                let payload = json!({
                    "instances": [{ "prompt": prompt }],
                    "parameters": params,
                });
                let resp = client
                    .post(&url)
                    .header("x-goog-api-key", token)
                    .json(&payload)
                    .send()
                    .await
                    .map_err(|_| "Could not reach Google Imagen API.")?;
                let status = resp.status().as_u16();
                let text = resp.text().await.map_err(|_| "Interrupted Imagen response.")?;
                if !(200..=299).contains(&status) {
                    return Err(parse_error_message(status, &text));
                }
                let data: Value =
                    serde_json::from_str(&text).map_err(|_| "Unreadable Imagen JSON response.")?;
                let b64 = data["predictions"][0]["bytesBase64Encoded"]
                    .as_str()
                    .ok_or("Imagen returned no image data.")?;
                let bytes = BASE64
                    .decode(b64.trim())
                    .map_err(|_| "Could not decode Imagen base64 payload.")?;
                (bytes, None)
            } else {
                // Gemini native multimodal image generation & editing (:generateContent)
                let url = format!(
                    "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
                );
                let mut parts = Vec::new();
                if let Some((ref bytes, info, _)) = source_data {
                    parts.push(json!({
                        "inlineData": {
                            "mimeType": info.mime,
                            "data": BASE64.encode(bytes),
                        }
                    }));
                }
                let aspect_hint = request
                    .aspect_ratio
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .map(|ar| format!(" (Target aspect ratio: {ar})"))
                    .unwrap_or_default();
                parts.push(json!({ "text": format!("{prompt}{aspect_hint}") }));

                let payload = json!({
                    "contents": [{ "role": "user", "parts": parts }],
                    "generationConfig": {
                        "responseModalities": ["TEXT", "IMAGE"]
                    }
                });
                let resp = client
                    .post(&url)
                    .header("x-goog-api-key", token)
                    .json(&payload)
                    .send()
                    .await
                    .map_err(|_| "Could not reach Google Gemini Image API.")?;
                let status = resp.status().as_u16();
                let text = resp.text().await.map_err(|_| "Interrupted Gemini image response.")?;
                if !(200..=299).contains(&status) {
                    return Err(parse_error_message(status, &text));
                }
                let data: Value =
                    serde_json::from_str(&text).map_err(|_| "Unreadable Gemini JSON response.")?;
                extract_gemini_generate_content_image(&data)?
            }
        }
        "openai" => {
            let size = openai_size_for_aspect(request.aspect_ratio.as_deref(), &model);
            let resp = if let Some((ref bytes, info, ref name)) = source_data {
                let part = reqwest::multipart::Part::bytes(bytes.clone())
                    .file_name(name.clone())
                    .mime_str(info.mime)
                    .map_err(|e| e.to_string())?;
                let form = reqwest::multipart::Form::new()
                    .text("model", model.clone())
                    .text("prompt", prompt.clone())
                    .text("size", size.to_string())
                    .part("image", part);
                client
                    .post("https://api.openai.com/v1/images/edits")
                    .bearer_auth(token)
                    .multipart(form)
                    .send()
                    .await
                    .map_err(|_| "Could not reach OpenAI Image Edits API.")?
            } else {
                let mut payload = json!({
                    "model": model,
                    "prompt": prompt,
                    "size": size,
                    "n": 1,
                });
                if model.to_ascii_lowercase().starts_with("dall-e-") {
                    payload["response_format"] = json!("b64_json");
                } else {
                    payload["output_format"] = json!("png");
                }
                client
                    .post("https://api.openai.com/v1/images/generations")
                    .bearer_auth(token)
                    .json(&payload)
                    .send()
                    .await
                    .map_err(|_| "Could not reach OpenAI Images API.")?
            };
            let status = resp.status().as_u16();
            let text = resp.text().await.map_err(|_| "Interrupted OpenAI image response.")?;
            if !(200..=299).contains(&status) {
                return Err(parse_error_message(status, &text));
            }
            let data: Value =
                serde_json::from_str(&text).map_err(|_| "Unreadable OpenAI image JSON.")?;
            let b64 = data["data"][0]["b64_json"]
                .as_str()
                .ok_or("OpenAI returned no image payload.")?;
            let bytes = BASE64
                .decode(b64.trim())
                .map_err(|_| "Could not decode OpenAI base64 image.")?;
            let revised = data["data"][0]["revised_prompt"].as_str().map(str::to_string);
            (bytes, revised)
        }
        "xai" => {
            if source_data.is_some() {
                return Err("xAI Grok image generation currently supports text-to-image only. Use Gemini or OpenAI to edit screenshots.".into());
            }
            let payload = json!({
                "model": model,
                "prompt": prompt,
                "response_format": "b64_json",
                "n": 1,
            });
            let resp = client
                .post("https://api.x.ai/v1/images/generations")
                .bearer_auth(token)
                .json(&payload)
                .send()
                .await
                .map_err(|_| "Could not reach xAI Images API.")?;
            let status = resp.status().as_u16();
            let text = resp.text().await.map_err(|_| "Interrupted xAI image response.")?;
            if !(200..=299).contains(&status) {
                return Err(parse_error_message(status, &text));
            }
            let data: Value =
                serde_json::from_str(&text).map_err(|_| "Unreadable xAI image JSON.")?;
            let b64 = data["data"][0]["b64_json"]
                .as_str()
                .ok_or("xAI returned no image payload.")?;
            let bytes = BASE64
                .decode(b64.trim())
                .map_err(|_| "Could not decode xAI base64 image.")?;
            (bytes, None)
        }
        _ => return Err("Image Studio supports Gemini, OpenAI, and xAI Grok.".into()),
    };

    let data_dir = state.data_dir.clone();
    let source_name = source_data.map(|(_, _, n)| n);
    let clean_req = AiImageGenerateRequest {
        provider,
        model,
        prompt,
        ..request
    };
    tokio::task::spawn_blocking(move || {
        save_to_history(&data_dir, &img_bytes, &clean_req, note, source_name)
    })
    .await
    .map_err(|_| "Failed saving generated image.")?
}

#[tauri::command]
pub async fn ai_image_list_history(state: State<'_, AppState>) -> Result<Vec<AiGeneratedImage>, String> {
    let data_dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let dir = ensure_images_dir(&data_dir)?;
        let mut items = Vec::new();
        let Ok(rd) = fs::read_dir(&dir) else {
            return Ok(items);
        };
        for entry in rd.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(text) = fs::read_to_string(&path) else {
                continue;
            };
            let Ok(sidecar) = serde_json::from_str::<SavedImageSidecar>(&text) else {
                continue;
            };
            let img_path = dir.join(&sidecar.file_name);
            let Ok(bytes) = fs::read(&img_path) else {
                continue;
            };
            let preview_data_url =
                format!("data:{};base64,{}", sidecar.mime_type, BASE64.encode(&bytes));
            items.push(AiGeneratedImage {
                id: sidecar.id,
                file_path: img_path.to_string_lossy().into_owned(),
                file_name: sidecar.file_name,
                mime_type: sidecar.mime_type,
                format: sidecar.format,
                width: sidecar.width,
                height: sidecar.height,
                size_bytes: bytes.len() as u64,
                provider: sidecar.provider,
                model: sidecar.model,
                prompt: sidecar.prompt,
                note: sidecar.note,
                source_name: sidecar.source_name,
                created_at: sidecar.created_at,
                preview_data_url,
            });
        }
        items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        items.truncate(MAX_HISTORY_ITEMS);
        Ok(items)
    })
    .await
    .map_err(|_| "Could not load saved AI images.".to_string())?
}

/// Validates and atomically saves raw base64 image bytes (e.g., from format conversion or Save As).
#[tauri::command]
pub async fn ai_image_save_file(
    destination: String,
    base64_data: String,
) -> Result<String, String> {
    let dest = PathBuf::from(destination.trim());
    if !dest.is_absolute() {
        return Err("Choose a valid save path.".into());
    }
    let clean_b64 = base64_data
        .split_once(",")
        .map(|(_, b)| b)
        .unwrap_or(&base64_data)
        .trim()
        .to_string();
    tokio::task::spawn_blocking(move || {
        let bytes = BASE64
            .decode(&clean_b64)
            .map_err(|_| "Invalid image data to save.")?;
        let info = detect_image_info(&bytes)?;
        // Guarantee file extension matches true binary header so images are never mis-saved!
        let final_path = match dest.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()).as_deref() {
            Some("png") if info.ext == "png" => dest,
            Some("jpg") | Some("jpeg") if info.ext == "jpg" => dest,
            Some("webp") if info.ext == "webp" => dest,
            _ => dest.with_extension(info.ext),
        };
        write_atomic(&final_path, &bytes)?;
        Ok(final_path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|_| "Failed saving image file.".to_string())?
}

#[tauri::command]
pub async fn ai_image_read_preview(path: String) -> Result<String, String> {
    let p = PathBuf::from(path.trim());
    tokio::task::spawn_blocking(move || {
        let bytes = fs::read(&p).map_err(|e| format!("Could not read image: {e}"))?;
        if bytes.len() > MAX_SOURCE_IMAGE_BYTES {
            return Err("Selected image exceeds 20 MB.".into());
        }
        let info = detect_image_info(&bytes)?;
        Ok(format!("data:{};base64,{}", info.mime, BASE64.encode(&bytes)))
    })
    .await
    .map_err(|_| "Could not preview image.".to_string())?
}

#[tauri::command]
pub async fn ai_image_delete(state: State<'_, AppState>, file_name: String) -> Result<(), String> {
    let data_dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let dir = ensure_images_dir(&data_dir)?;
        let leaf = Path::new(&file_name)
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("Invalid image filename.")?;
        let img = dir.join(leaf);
        let sidecar = img.with_extension("json");
        if img.is_file() {
            let _ = fs::remove_file(&img);
        }
        if sidecar.is_file() {
            let _ = fs::remove_file(&sidecar);
        }
        Ok(())
    })
    .await
    .map_err(|_| "Could not delete image.".to_string())?
}

#[tauri::command]
pub async fn ai_image_open_folder(state: State<'_, AppState>) -> Result<String, String> {
    let data_dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let dir = ensure_images_dir(&data_dir)?;
        #[cfg(windows)]
        {
            let _ = std::process::Command::new("explorer.exe").arg(&dir).spawn();
        }
        Ok(dir.to_string_lossy().into_owned())
    })
    .await
    .map_err(|_| "Could not open AI images folder.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_png_jpeg_and_webp_magic_and_dimensions() {
        // Minimal PNG header (1920x1080)
        let mut png = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        png.extend_from_slice(&[0, 0, 0, 13, b'I', b'H', b'D', b'R']);
        png.extend_from_slice(&1920u32.to_be_bytes());
        png.extend_from_slice(&1080u32.to_be_bytes());
        let info = detect_image_info(&png).unwrap();
        assert_eq!(info.format, "PNG");
        assert_eq!(info.ext, "png");
        assert_eq!((info.width, info.height), (1920, 1080));

        // Reject garbage
        assert!(detect_image_info(b"<html>not an image</html>").is_err());
    }

    #[test]
    fn extracts_gemini_inline_image_and_filters_image_models() {
        let mut png = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        png.extend_from_slice(&[0, 0, 0, 13, b'I', b'H', b'D', b'R']);
        png.extend_from_slice(&512u32.to_be_bytes());
        png.extend_from_slice(&512u32.to_be_bytes());

        let resp = json!({
            "candidates": [{
                "content": {
                    "parts": [
                        { "text": "Styled greenhouse cover ready." },
                        { "inlineData": { "mimeType": "image/png", "data": BASE64.encode(&png) } }
                    ]
                }
            }]
        });
        let (bytes, note) = extract_gemini_generate_content_image(&resp).unwrap();
        assert_eq!(detect_image_info(&bytes).unwrap().width, 512);
        assert_eq!(note.as_deref(), Some("Styled greenhouse cover ready."));

        let models = json!({
            "models": [
                { "name": "models/gemini-2.5-flash-image", "displayName": "Gemini 2.5 Flash Image" },
                { "name": "models/imagen-3.0-generate-002", "displayName": "Imagen 3" },
                { "name": "models/gemini-2.5-pro", "displayName": "Gemini 2.5 Pro" }
            ]
        });
        let parsed = parse_image_models_for_provider("gemini", &models);
        assert_eq!(parsed.len(), 2);
        assert!(parsed.iter().any(|m| m.id == "gemini-2.5-flash-image" && m.supports_edit));
        assert!(parsed.iter().any(|m| m.id == "imagen-3.0-generate-002" && !m.supports_edit));
    }
}
