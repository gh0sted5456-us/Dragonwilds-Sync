use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::GameInstallation;
use chrono::Utc;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredSaveFile {
    pub id: String,
    pub name: String,
    pub save_type: String, // "world" | "player"
    pub format: String,    // "sav" | "wgs"
    pub scope: String,     // "singleplayer" | "gamepass" | "server"
    pub source_label: String,
    #[serde(default)]
    pub wgs_slot: Option<String>,
    pub server_world_id: Option<String>,
    pub path: String,
    pub size_bytes: u64,
    pub modified_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DedicatedServerIniConfig {
    pub ini_path: String,
    pub exists: bool,
    pub server_name: String,
    pub default_world_name: String,
    pub owner_id: String,
    pub world_password: String,
    pub platform_policy: String, // "Crossplay" | "SteamOnly" | "XboxOnly"
    pub server_guid: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavePlayTypeInfo {
    pub path: String,
    pub save_type: String,          // "world" | "player"
    pub container_format: String,   // "json" | "gvas" | "wgs_zlib" | "unknown"
    pub detected_play_type: String, // "Standard" | "Hard" | "Creative" | "Custom" | "Unknown"
    pub field_name: Option<String>,
    pub can_convert_play_type: bool,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveConversionResult {
    pub output_path: String,
    pub backup_path: Option<String>,
    pub input_bytes: u64,
    pub output_bytes: u64,
    pub summary: String,
}

pub(crate) fn server_saves_dir(root: &Path) -> PathBuf {
    let game = root.join("RSDragonwilds");
    (if game.exists() { game.as_path() } else { root })
        .join("Saved")
        .join("SaveGames")
}

/// Discovers all Singleplayer (.sav), Game Pass (WGS blobs), Dedicated Server (.sav) worlds,
/// and Player/Character saves across the system.
#[path="save_share.rs"]
pub mod save_share;

fn standard_dirs(inst:Option<&GameInstallation>)->(PathBuf,PathBuf){
    if let Some(game)=inst.filter(|i| i.platform!=crate::models::GamePlatform::GamePass) {
        if let Some(chars)=&game.character_saves_dir {
            return (PathBuf::from(&game.saves_dir),PathBuf::from(chars));
        }
    }
    let root=dirs::data_local_dir().unwrap_or_default().join("RSDragonwilds").join("Saved");
    (root.join("SaveGames"),root.join("SaveCharacters"))
}

pub fn discover_worlds_and_saves(
    inst: Option<&GameInstallation>,
    db: &Database,
) -> Vec<DiscoveredSaveFile> {
    let mut out = Vec::new();
    let local_app_data =
        dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("C:\\Users\\Public"));

    // 1. Standard Steam/Epic Singleplayer Worlds (SaveGames/*.sav)
    let (sp_worlds_dir, sp_chars_dir) = standard_dirs(inst);
    collect_sav_dir(
        &sp_worlds_dir,
        "world",
        "singleplayer",
        "Singleplayer (Steam/Epic)",
        None,
        &mut out,
    );

    // 2. Standard Steam/Epic Player / Character Saves (SaveCharacters/*.sav)
    collect_sav_dir(
        &sp_chars_dir,
        "player",
        "singleplayer",
        "Singleplayer Character",
        None,
        &mut out,
    );

    // 3. PC Game Pass WGS Container Blobs
    let gp_wgs_dir = local_app_data
        .join("Packages")
        .join(crate::game_detect::XBOX_PACKAGE_FAMILY)
        .join("SystemAppData")
        .join("wgs");
    let effective_wgs = inst
        .filter(|i| i.platform == crate::models::GamePlatform::GamePass)
        .map(|i| PathBuf::from(&i.saves_dir))
        .unwrap_or(gp_wgs_dir);
    collect_wgs_blobs(&effective_wgs, &mut out);

    // 4. Linked Dedicated Server Worlds
    if let Ok(worlds) = db.list_server_worlds() {
        for w in worlds {
            let srv_saves = server_saves_dir(Path::new(&w.install_dir));
            collect_sav_dir(
                &srv_saves,
                "world",
                "server",
                &format!("Server: {}", w.name),
                Some(w.id.clone()),
                &mut out,
            );
        }
    }

    out.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    out
}

fn collect_sav_dir(
    dir: &Path,
    save_type: &str,
    scope: &str,
    source_label: &str,
    server_world_id: Option<String>,
    out: &mut Vec<DiscoveredSaveFile>,
) {
    if !dir.is_dir() {
        return;
    }
    for entry in WalkDir::new(dir)
        .max_depth(2)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_file())
    {
        let p = entry.path();
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        let accepted = if save_type == "player" {
            ext == "json" || ext == "sav"
        } else {
            ext == "sav" || ext == "json"
        };
        if !accepted {
            continue;
        }
        let stem = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Save")
            .to_string();
        let meta = std::fs::metadata(p).ok();
        let modified = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .map(|t| {
                let dt: chrono::DateTime<chrono::Utc> = t.into();
                dt.to_rfc3339()
            })
            .unwrap_or_default();
        out.push(DiscoveredSaveFile {
            id: p.to_string_lossy().to_string(),
            name: if save_type == "player" {
                wgs::identify(p).filter(|(kind,_)| *kind=="player").map(|(_,name)|name).unwrap_or(stem)
            } else { stem },
            save_type: save_type.into(),
            format: ext,
            scope: scope.into(),
            source_label: source_label.into(),
            wgs_slot: None,
            server_world_id: server_world_id.clone(),
            path: p.to_string_lossy().to_string(),
            size_bytes: meta.map(|m| m.len()).unwrap_or(0),
            modified_at: modified,
        });
    }
}

#[path = "wgs.rs"]
mod wgs;

/// Read names from the save itself. Only use the WGS index to label copies.
fn collect_wgs_blobs(wgs_dir: &Path, out: &mut Vec<DiscoveredSaveFile>) {
    if !wgs_dir.is_dir() {
        return;
    }
    let mut indexes = wgs::Indexes::default();
    for entry in WalkDir::new(wgs_dir)
        .max_depth(4)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_file())
    {
        let p = entry.path();
        let fname = entry.file_name().to_string_lossy().to_string();
        let lower = fname.to_lowercase();
        if lower.contains("container") || p.extension().is_some() {
            continue;
        }
        let Ok(meta) = std::fs::metadata(p) else {
            continue;
        };
        let Some((kind, name)) = wgs::identify(p) else {
            continue;
        };
        let modified = meta
            .modified()
            .ok()
            .map(|t| {
                let dt: chrono::DateTime<chrono::Utc> = t.into();
                dt.to_rfc3339()
            })
            .unwrap_or_default();
        let slot = indexes.slot(p).unwrap_or("Unknown slot");
        let mut label = format!("Local Xbox save · {slot}");
        if let Ok(time) = meta.modified() {
            let when: chrono::DateTime<chrono::Local> = time.into();
            label.push_str(&format!(" · {}", when.format("%Y-%m-%d %H:%M:%S")));
        }
        out.push(DiscoveredSaveFile {
            id: p.to_string_lossy().to_string(),
            name,
            save_type: kind.into(),
            format: "wgs".into(),
            scope: "gamepass".into(),
            source_label: label,
            wgs_slot: Some(slot.into()),
            server_world_id: None,
            path: p.to_string_lossy().to_string(),
            size_bytes: meta.len(),
            modified_at: modified,
        });
    }
}

// Use the same 512 MiB ceiling as the host world reader, including decompression.
fn read_limited(input: impl Read) -> AppResult<Vec<u8>> {
    const MAX: u64 = 512 * 1024 * 1024;
    let mut out = Vec::new();
    input.take(MAX + 1).read_to_end(&mut out)?;
    if out.len() as u64 > MAX {
        return Err(AppError::Config("This save exceeds 512 MiB.".into()));
    }
    Ok(out)
}

fn read_save(path: &Path) -> AppResult<Vec<u8>> {
    read_limited(std::fs::File::open(path)?)
}

/// Decodes a Game Pass WGS blob (12-byte header + zlib stream, or raw GVAS) into raw save bytes.
pub fn decode_wgs_blob_to_sav_bytes(bytes: &[u8]) -> AppResult<Vec<u8>> {
    if bytes.starts_with(b"GVAS") {
        return Ok(bytes.to_vec());
    }
    if wrapped(bytes) {
        return read_limited(ZlibDecoder::new(&bytes[12..]));
    }
    if bytes.len() > 2 && bytes[0] == 0x78 && matches!(bytes[1], 1 | 94 | 156 | 218) {
        return read_limited(ZlibDecoder::new(bytes));
    }
    Err(AppError::Archive(
        "Unrecognized Game Pass save format.".into(),
    ))
}

/// Encodes raw `.sav` bytes into a Game Pass WGS blob (12-byte header + zlib stream).
/// Preserves the first 8 header bytes from `existing_wgs_prefix` if injecting over an existing dummy blob.
pub fn encode_sav_bytes_to_wgs_blob(
    sav_bytes: &[u8],
    existing_wgs_prefix: Option<&[u8]>,
) -> AppResult<Vec<u8>> {
    let mut header = [0u8; 12];
    if let Some(pref) = existing_wgs_prefix {
        if pref.len() >= 8 {
            header[0..8].copy_from_slice(&pref[0..8]);
        }
    }
    let len_u32 = u32::try_from(sav_bytes.len())
        .map_err(|_| AppError::Archive("Save file exceeds 4 GB WGS limit.".into()))?;
    header[8..12].copy_from_slice(&len_u32.to_le_bytes());

    let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
    enc.write_all(sav_bytes)?;
    let compressed = enc.finish()?;

    let mut out = Vec::with_capacity(12 + compressed.len());
    out.extend_from_slice(&header);
    out.extend_from_slice(&compressed);
    Ok(out)
}

pub(crate) fn current_slot(path: &Path) -> bool {
    wgs::Indexes::default().slot(path) == Some("Current")
}

fn filename(name: &str, ext: &str) -> AppResult<String> {
    let trimmed = name.trim();
    let stem = trimmed.strip_suffix(&format!(".{ext}")).unwrap_or(trimmed);
    if stem.is_empty()
        || stem.ends_with(['.', ' '])
        || stem.contains(['/', '\\', ':', '"', '<', '>', '|', '?', '*'])
        || stem.chars().any(char::is_control)
    {
        return Err(AppError::Config(
            "Enter a file name without a folder or special characters.".into(),
        ));
    }
    Ok(format!("{stem}.{ext}"))
}

fn write_conversion(
    path: &Path,
    data: &[u8],
    replace: Option<(&[u8], &Path)>,
) -> AppResult<Option<String>> {
    let dir = path
        .parent()
        .filter(|p| p.is_absolute())
        .ok_or_else(|| AppError::Config("Choose a destination folder.".into()))?;
    crate::server_install::guard(path.ancestors().last().unwrap(), path)?;
    std::fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(data)?;
    tmp.as_file().sync_all()?;
    if let Some((original, root)) = replace {
        let name = path.file_name().unwrap().to_string_lossy();
        let backup = root.join("converter_backups").join(format!(
            "{}_{}_{name}.bak",
            Utc::now().format("%Y%m%d_%H%M%S"),
            uuid::Uuid::new_v4()
        ));
        write_conversion(&backup, original, None)?;
        if std::fs::read(&backup)? != original || std::fs::read(path)? != original {
            return Err(AppError::Config(
                "The file changed or the backup could not be verified. Rescan and try again."
                    .into(),
            ));
        }
        tmp.persist(path).map_err(|e| e.error)?;
        Ok(Some(backup.to_string_lossy().into_owned()))
    } else {
        tmp.persist_noclobber(path)
            .map_err(|e| match e.error.kind() {
                std::io::ErrorKind::AlreadyExists => {
                    AppError::Config("That file already exists. Choose a different name.".into())
                }
                _ => e.error.into(),
            })?;
        Ok(None)
    }
}

fn wrapped(raw: &[u8]) -> bool {
    !raw.starts_with(b"SAVE")
        && !raw.starts_with(b"GVAS")
        && !matches!(raw.first(), Some(b'{' | 0xff | 0xef))
        && raw.len() > 14
        && raw[12] == 0x78
        && matches!(raw[13], 1 | 94 | 156 | 218)
}

fn unpack_save(raw: &[u8]) -> AppResult<Vec<u8>> {
    if wrapped(raw) {
        decode_wgs_blob_to_sav_bytes(raw)
    } else {
        Ok(raw.to_vec())
    }
}

fn character(data: &[u8]) -> AppResult<(serde_json::Value, crate::clean_save::Encoding)> {
    let (doc, enc) = crate::clean_save::decode(data)?;
    let meta = &doc["meta_data"];
    if !matches!(
        meta.get("char_secure"),
        None | Some(serde_json::Value::Bool(false))
    ) || !meta["char_guid"]
        .as_str()
        .is_some_and(|g| uuid::Uuid::parse_str(g).is_ok())
        || !meta["char_name"]
            .as_str()
            .is_some_and(|n| !n.trim().is_empty())
    {
        return Err(AppError::Config(
            "Protected or incomplete character. Choose another save.".into(),
        ));
    }
    Ok((doc, enc))
}

fn world_payload(data: &[u8]) -> bool {
    data.starts_with(b"GVAS")
        || (data.starts_with(b"SAVE")
            && data.len() >= 16
            && &data[8..12] == b"INFO"
            && u32::from_le_bytes(data[4..8].try_into().unwrap()) as usize == data.len() - 8)
}

/// Export a standalone file. Never overwrite a similarly named local character or world.
pub fn convert_wgs_to_sav(
    wgs_blob_path: &Path,
    dest_dir: &Path,
    world_name: &str,
    _backups_root: &Path,
) -> AppResult<SaveConversionResult> {
    let raw = read_save(wgs_blob_path)?;
    let decoded = unpack_save(&raw)?;
    let ext = if world_payload(&decoded) {
        if wgs::identify(wgs_blob_path).is_some_and(|(k, _)| k == "player") {
            return Err(AppError::Config(
                "This character uses an unsupported binary format.".into(),
            ));
        }
        "sav"
    } else {
        character(&decoded)?;
        "json"
    };
    let name = filename(world_name, ext)?;
    let out_path = dest_dir.join(&name);
    write_conversion(&out_path, &decoded, None)?;
    Ok(SaveConversionResult {
        output_path: out_path.to_string_lossy().into_owned(),
        backup_path: None,
        input_bytes: raw.len() as u64,
        output_bytes: decoded.len() as u64,
        summary: format!("Exported {name} for Steam / Epic."),
    })
}

/// Retain the target's encoding and character slot identity. Never edit the Xbox index.
pub fn convert_sav_to_wgs(
    sav_path: &Path,
    target_wgs_blob: &Path,
    backups_root: &Path,
) -> AppResult<SaveConversionResult> {
    let source = read_save(sav_path)?;
    let target = read_save(target_wgs_blob)?;
    let slot = unpack_save(&target)?;
    if wgs::identify(sav_path).is_some_and(|(k, _)| k == "player") && world_payload(&source)
        || wgs::identify(target_wgs_blob).is_some_and(|(k, _)| k == "player")
            && world_payload(&slot)
    {
        return Err(AppError::Config(
            "This character uses an unsupported binary format.".into(),
        ));
    }
    let (kind, payload) = if world_payload(&source) {
        if !world_payload(&slot) {
            return Err(AppError::Config(
                "Choose a matching Game Pass world slot.".into(),
            ));
        }
        ("world", source.clone())
    } else {
        let (mut doc, _) = character(&source)?;
        let (dest, encoding) = character(&slot)
            .map_err(|_| AppError::Config("Choose a matching Game Pass character slot.".into()))?;
        doc["meta_data"]["char_guid"] = dest["meta_data"]["char_guid"].clone();
        ("character", crate::clean_save::encode(&doc, encoding)?)
    };
    let output = if wrapped(&target) {
        encode_sav_bytes_to_wgs_blob(&payload, Some(&target))?
    } else {
        payload
    };
    let backup_path = write_conversion(target_wgs_blob, &output, Some((&target, backups_root)))?;
    Ok(SaveConversionResult {
        output_path: target_wgs_blob.to_string_lossy().into_owned(),
        backup_path,
        input_bytes: source.len() as u64,
        output_bytes: output.len() as u64,
        summary: format!("Updated the local Game Pass {kind}. The original slot was backed up."),
    })
}

/// Copies a `.sav` world file to another save directory (Singleplayer <-> Dedicated Server)
/// and optionally updates `DefaultWorldName` in the target server's `DedicatedServer.ini`.
pub fn copy_sav_world(
    source_sav: &Path,
    dest_dir: &Path,
    new_world_name: &str,
    server_install_dir_for_ini: Option<&Path>,
    _backups_root: &Path,
) -> AppResult<SaveConversionResult> {
    if !source_sav.is_file() {
        return Err(AppError::NotFound(format!(
            "Source save not found: {}",
            source_sav.display()
        )));
    }
    let name = filename(new_world_name, "sav")?;
    let clean_name = name.strip_suffix(".sav").unwrap();
    let out_path = dest_dir.join(&name);
    let bytes = read_save(source_sav)?;
    if !world_payload(&bytes) || wgs::identify(source_sav).is_some_and(|(k, _)| k == "player") {
        return Err(AppError::Config("Choose a world save.".into()));
    }
    let backup_path = write_conversion(&out_path, &bytes, None)?;

    if let Some(srv_dir) = server_install_dir_for_ini {
        crate::host_rules::set_default_world(srv_dir, &clean_name)?;
    }

    Ok(SaveConversionResult {
        output_path: out_path.to_string_lossy().to_string(),
        backup_path,
        input_bytes: bytes.len() as u64,
        output_bytes: bytes.len() as u64,
        summary: format!("Copied world save as '{clean_name}.sav'."),
    })
}

const PLAY_TYPE_JSON_KEYS: &[&str] = &[
    "CharacterType",
    "characterType",
    "WorldType",
    "worldType",
    "GameMode",
    "gameMode",
    "SaveType",
    "saveType",
    "PlayType",
    "playType",
    "DifficultyMode",
    "difficultyMode",
];

fn play_type_from_int(v: i64) -> &'static str {
    match v {
        0 => "Standard",
        1 => "Hard",
        2 => "Creative",
        3 => "Custom",
        _ => "Unknown",
    }
}

fn play_type_to_int(mode: &str) -> i64 {
    match mode.to_lowercase().as_str() {
        "hard" => 1,
        "creative" => 2,
        "custom" => 3,
        _ => 0, // Standard
    }
}

fn canonical_play_type(raw: &str) -> &'static str {
    let l = raw.to_lowercase();
    if l.contains("creative") {
        "Creative"
    } else if l.contains("custom") {
        "Custom"
    } else if l.contains("hard") {
        "Hard"
    } else if l.contains("standard") || l.contains("normal") || l.contains("survival") {
        "Standard"
    } else {
        "Unknown"
    }
}

fn find_json_play_type(val: &serde_json::Value) -> Option<(String, String)> {
    if let Some(meta) = val.get("meta_data") {
        let mode = play_type_from_int(meta.get("char_type")?.as_i64()?);
        return (mode != "Unknown").then(|| ("meta_data.char_type".into(), mode.into()));
    }
    match val {
        serde_json::Value::Object(map) => {
            for &key in PLAY_TYPE_JSON_KEYS {
                if let Some(v) = map.get(key) {
                    if let Some(i) = v.as_i64() {
                        let pt = play_type_from_int(i);
                        if pt != "Unknown" {
                            return Some((key.to_string(), pt.to_string()));
                        }
                    } else if let Some(s) = v.as_str() {
                        let pt = canonical_play_type(s);
                        if pt != "Unknown" {
                            return Some((key.to_string(), pt.to_string()));
                        }
                    }
                }
            }
            for v in map.values() {
                if let Some(found) = find_json_play_type(v) {
                    return Some(found);
                }
            }
            None
        }
        serde_json::Value::Array(arr) => {
            for item in arr {
                if let Some(found) = find_json_play_type(item) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

fn set_json_play_type(val: &mut serde_json::Value, target_mode: &str) -> Option<String> {
    let target_canon = canonical_play_type(target_mode);
    let target_int = play_type_to_int(target_canon);
    if val.get("meta_data").is_some() {
        let (field, _) = find_json_play_type(val)?;
        val["meta_data"]["char_type"] = serde_json::json!(target_int);
        return Some(field);
    }
    match val {
        serde_json::Value::Object(map) => {
            for &key in PLAY_TYPE_JSON_KEYS {
                if let Some(v) = map.get_mut(key) {
                    if v.is_i64() || v.is_u64() {
                        *v = serde_json::Value::Number(target_int.into());
                        return Some(key.to_string());
                    } else if let Some(old_s) = v.as_str() {
                        if canonical_play_type(old_s) != "Unknown" {
                            let new_str = if let Some((prefix, _)) = old_s.rsplit_once("::") {
                                format!("{prefix}::{target_canon}")
                            } else {
                                target_canon.to_string()
                            };
                            *v = serde_json::Value::String(new_str);
                            return Some(key.to_string());
                        }
                    }
                }
            }
            for v in map.values_mut() {
                if let Some(found) = set_json_play_type(v, target_mode) {
                    return Some(found);
                }
            }
            None
        }
        serde_json::Value::Array(arr) => {
            for item in arr {
                if let Some(found) = set_json_play_type(item, target_mode) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

/// Scans raw binary UE5 GVAS bytes for a known play-type enum or integer property
/// (`EWorldType::Standard|Hard|Creative|Custom`, `EGameMode::...`, or `WorldType`/`GameMode` Int/Byte property).
fn detect_gvas_play_type(bytes: &[u8]) -> Option<(String, String)> {
    // 1. Check ASCII enum tokens like EWorldType::Standard, EGameMode::Creative, EDifficulty::Hard
    let text_lossy = String::from_utf8_lossy(bytes);
    for prefix in [
        "EWorldType::",
        "EGameMode::",
        "EDifficulty::",
        "EWorldMode::",
        "EPlayMode::",
        "ESaveType::",
    ] {
        if let Some(pos) = text_lossy.find(prefix) {
            let after = &text_lossy[pos + prefix.len()..];
            let token: String = after
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();
            let pt = canonical_play_type(&token);
            if pt != "Unknown" {
                return Some((prefix.trim_end_matches("::").to_string(), pt.to_string()));
            }
        }
    }

    // 2. Check UE5 IntProperty / ByteProperty named WorldType / GameMode / DifficultyMode / CharacterType
    for prop_name in [
        "WorldType",
        "GameMode",
        "DifficultyMode",
        "CharacterType",
        "SaveType",
    ] {
        if let Some(offset) = find_gvas_int_property_value_offset(bytes, prop_name) {
            if offset + 4 <= bytes.len() {
                let v = i32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap()) as i64;
                let pt = play_type_from_int(v);
                if pt != "Unknown" {
                    return Some((prop_name.to_string(), pt.to_string()));
                }
            }
        }
    }
    None
}

/// Locates the 4-byte value offset of a UE5 `IntProperty` (or `UInt32Property`) named `prop_name` in GVAS.
/// UE5 GVAS layout: [FString name] [FString "IntProperty\0"] [u64 size=4] [u8 has_guid=0] [i32 value]
fn find_gvas_int_property_value_offset(bytes: &[u8], prop_name: &str) -> Option<usize> {
    let mut needle = Vec::new();
    let name_len = (prop_name.len() + 1) as u32;
    needle.extend_from_slice(&name_len.to_le_bytes());
    needle.extend_from_slice(prop_name.as_bytes());
    needle.push(0);

    let type_tag = b"IntProperty\0";
    let mut type_needle = Vec::new();
    type_needle.extend_from_slice(&(type_tag.len() as u32).to_le_bytes());
    type_needle.extend_from_slice(type_tag);

    let mut pos = 0usize;
    while pos + needle.len() + type_needle.len() + 13 <= bytes.len() {
        if let Some(rel) = bytes[pos..]
            .windows(needle.len())
            .position(|w| w == needle.as_slice())
        {
            let start = pos + rel;
            let after_name = start + needle.len();
            if bytes[after_name..].starts_with(&type_needle) {
                let after_type = after_name + type_needle.len();
                if after_type.checked_add(13).is_some_and(|end| end <= bytes.len()) {
                    let size_le = u64::from_le_bytes(
                        bytes[after_type..after_type + 8]
                            .try_into()
                            .unwrap_or([0; 8]),
                    );
                    if size_le == 4 && bytes[after_type + 8] == 0 {
                        return Some(after_type + 9);
                    }
                }
            }
            pos = start + 1;
        } else {
            break;
        }
    }
    None
}

/// Safely patches a UE5 GVAS play-type value (either FString enum with updated length prefix or IntProperty).
fn patch_gvas_play_type(bytes: &[u8], target_mode: &str) -> Option<(Vec<u8>, String)> {
    let target_canon = canonical_play_type(target_mode);
    let target_int = play_type_to_int(target_canon) as i32;

    // 1. Try IntProperty patch (fixed 4-byte in-place update — zero offset shifts!)
    for prop_name in [
        "WorldType",
        "GameMode",
        "DifficultyMode",
        "CharacterType",
        "SaveType",
    ] {
        if let Some(offset) = find_gvas_int_property_value_offset(bytes, prop_name) {
            if offset + 4 <= bytes.len() {
                let mut out = bytes.to_vec();
                out[offset..offset + 4].copy_from_slice(&target_int.to_le_bytes());
                return Some((out, prop_name.to_string()));
            }
        }
    }

    // 2. Try FString Enum value replacement (`[u32 len_with_nul] EWorldType::<Old>\0`)
    for prefix in [
        "EWorldType::",
        "EGameMode::",
        "EDifficulty::",
        "EWorldMode::",
        "EPlayMode::",
        "ESaveType::",
    ] {
        for old_mode in ["Standard", "Normal", "Hard", "Creative", "Custom"] {
            let old_full = format!("{prefix}{old_mode}");
            let new_full = format!("{prefix}{target_canon}");
            let mut old_fstr = Vec::new();
            old_fstr.extend_from_slice(&((old_full.len() + 1) as u32).to_le_bytes());
            old_fstr.extend_from_slice(old_full.as_bytes());
            old_fstr.push(0);

            if let Some(pos) = bytes
                .windows(old_fstr.len())
                .position(|w| w == old_fstr.as_slice())
            {
                let mut new_fstr = Vec::new();
                new_fstr.extend_from_slice(&((new_full.len() + 1) as u32).to_le_bytes());
                new_fstr.extend_from_slice(new_full.as_bytes());
                new_fstr.push(0);

                let delta = new_fstr.len() as i64 - old_fstr.len() as i64;
                let mut out = Vec::with_capacity((bytes.len() as i64 + delta).max(0) as usize);
                out.extend_from_slice(&bytes[..pos]);
                out.extend_from_slice(&new_fstr);
                out.extend_from_slice(&bytes[pos + old_fstr.len()..]);

                // If preceded by a GVAS EnumProperty/ByteProperty u64 payload size header (pos >= 9 and old size == old_fstr.len()), update that size!
                if delta != 0 && pos >= 9 {
                    let size_off = pos - 9;
                    let old_prop_size = u64::from_le_bytes(
                        bytes[size_off..size_off + 8].try_into().unwrap_or([0; 8]),
                    );
                    if old_prop_size == old_fstr.len() as u64 {
                        let new_prop_size = new_fstr.len() as u64;
                        out[size_off..size_off + 8].copy_from_slice(&new_prop_size.to_le_bytes());
                    }
                }
                return Some((out, prefix.trim_end_matches("::").to_string()));
            }
        }
    }
    None
}

/// Inspects any World (`.sav` / WGS) or Player (`.json` / `.sav`) save to detect its Play Type
/// (`Standard`, `Hard`, `Creative`, `Custom`).
pub fn inspect_save_play_type(save_path: &Path) -> AppResult<SavePlayTypeInfo> {
    if !save_path.is_file() {
        return Err(AppError::NotFound(format!(
            "Save file not found: {}",
            save_path.display()
        )));
    }
    let raw = read_save(save_path)?;
    let lower = save_path.to_string_lossy().to_lowercase();
    let payload = unpack_save(&raw)?;
    let mut kind = if lower.ends_with(".json") || lower.contains("savecharacters") {
        "player"
    } else {
        "world"
    };
    let mut note = "Sync could not verify the type in this save. Choose another file.";
    let mut detected = None;
    let format = if payload.starts_with(b"SAVE") {
        detected = crate::host_world::mode(&payload).map(|m| ("World type".into(), m.to_string()));
        "save"
    } else if payload.starts_with(b"GVAS") {
        detected = detect_gvas_play_type(&payload);
        "gvas"
    } else if wgs::character_name(&payload).is_some() {
        kind = "player";
        match character(&payload) {
            Ok((doc, _)) => detected = find_json_play_type(&doc),
            Err(_) => note = "This character is protected or incomplete. Choose another save.",
        }
        "json"
    } else if let Ok(doc) = serde_json::from_slice::<serde_json::Value>(&payload) {
        detected = find_json_play_type(&doc);
        "json"
    } else {
        "unknown"
    };
    let can_convert = detected.is_some();
    let (field, mode) = detected.unzip();
    Ok(SavePlayTypeInfo {
        path: save_path.to_string_lossy().into_owned(),
        save_type: kind.into(),
        container_format: if wrapped(&raw) { "wgs_zlib" } else { format }.into(),
        detected_play_type: mode.unwrap_or_else(|| "Unknown".into()),
        field_name: field,
        can_convert_play_type: can_convert,
        note: if can_convert {
            "Choose a new type."
        } else {
            note
        }
        .into(),
    })
}

/// Converts a World or Player save's Play Type (`Standard`, `Hard`, `Creative`, `Custom`),
/// always creating a backup (or writing to a new duplicate file if `save_as_copy_name` is set).
pub fn convert_save_play_type(
    save_path: &Path,
    target_play_type: &str,
    save_as_copy_name: Option<&str>,
    backups_root: &Path,
) -> AppResult<SaveConversionResult> {
    if !save_path.is_file() {
        return Err(AppError::NotFound(format!(
            "Save file not found: {}",
            save_path.display()
        )));
    }
    let target_canon = canonical_play_type(target_play_type);
    if target_canon == "Unknown" {
        return Err(AppError::Config(format!(
            "Unsupported play type '{target_play_type}'. Choose Standard, Hard, Creative, or Custom."
        )));
    }

    let raw = read_save(save_path)?;
    let mut payload = unpack_save(&raw)?;
    let copy_path = save_as_copy_name
        .map(|name| -> AppResult<PathBuf> {
            let ext = save_path
                .extension()
                .and_then(|e| e.to_str())
                .filter(|s| matches!(s.to_lowercase().as_str(), "sav" | "json"))
                .ok_or_else(|| AppError::Config("Export this Game Pass save first.".into()))?;
            Ok(save_path.with_file_name(filename(name, ext)?))
        })
        .transpose()?;
    let unsupported = || {
        AppError::Config("The save type could not be verified. The original is unchanged.".into())
    };
    let modified = if payload.starts_with(b"SAVE") {
        crate::host_world::convert(&mut payload, target_canon)?;
        payload
    } else if payload.starts_with(b"GVAS") {
        patch_gvas_play_type(&payload, target_canon)
            .ok_or_else(unsupported)?
            .0
    } else if wgs::character_name(&payload).is_some() {
        let (mut doc, enc) = character(&payload)?;
        set_json_play_type(&mut doc, target_canon).ok_or_else(unsupported)?;
        if let Some(path) = &copy_path {
            if path.file_stem().unwrap().to_string_lossy().chars().count() > 48 {
                return Err(AppError::Config(
                    "Use up to 48 characters for the new character name.".into(),
                ));
            }
            doc["meta_data"]["char_guid"] =
                serde_json::json!(uuid::Uuid::new_v4().simple().to_string().to_uppercase());
            doc["meta_data"]["char_name"] =
                serde_json::json!(path.file_stem().unwrap().to_string_lossy());
        }
        crate::clean_save::encode(&doc, enc)?
    } else {
        let mut doc: serde_json::Value =
            serde_json::from_slice(&payload).map_err(|_| unsupported())?;
        if doc.get("meta_data").is_some() {
            return Err(unsupported());
        }
        set_json_play_type(&mut doc, target_canon).ok_or_else(unsupported)?;
        serde_json::to_vec_pretty(&doc)?
    };
    let final_bytes = if wrapped(&raw) {
        encode_sav_bytes_to_wgs_blob(&modified, Some(&raw))?
    } else {
        modified
    };
    let out_path = copy_path.as_deref().unwrap_or(save_path);
    let backup_path = write_conversion(
        out_path,
        &final_bytes,
        copy_path.is_none().then_some((&raw[..], backups_root)),
    )?;

    Ok(SaveConversionResult {
        output_path: out_path.to_string_lossy().into_owned(),
        backup_path,
        input_bytes: raw.len() as u64,
        output_bytes: final_bytes.len() as u64,
        summary: format!("Changed the type to {target_canon}."),
    })
}

pub fn dedicated_server_ini_path(server_install_dir: &Path) -> PathBuf {
    let game_root = if server_install_dir.join("RSDragonwilds").exists() {
        server_install_dir.join("RSDragonwilds")
    } else {
        server_install_dir.to_path_buf()
    };
    game_root
        .join("Saved")
        .join("Config")
        .join("WindowsServer")
        .join("DedicatedServer.ini")
}

pub fn read_dedicated_server_ini(server_install_dir: &Path) -> DedicatedServerIniConfig {
    let path = dedicated_server_ini_path(server_install_dir);
    let mut cfg = DedicatedServerIniConfig {
        ini_path: path.to_string_lossy().to_string(),
        exists: path.is_file(),
        server_name: String::new(),
        default_world_name: String::new(),
        owner_id: String::new(),
        world_password: String::new(),
        platform_policy: "Crossplay".into(),
        server_guid: String::new(),
    };
    let Ok(text) = std::fs::read_to_string(&path) else {
        return cfg;
    };
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with(';') || trimmed.starts_with('[') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let val = v.trim().to_string();
            match k.trim() {
                "ServerName" => cfg.server_name = val,
                "DefaultWorldName" => cfg.default_world_name = val,
                "OwnerId" => cfg.owner_id = val,
                "WorldPassword" => cfg.world_password = val,
                "PlatformPolicy" => cfg.platform_policy = val,
                "ServerGuid" => cfg.server_guid = val,
                _ => {}
            }
        }
    }
    cfg
}

pub fn write_dedicated_server_ini(cfg: &DedicatedServerIniConfig) -> AppResult<()> {
    let check_field = |label: &str, value: &str| -> AppResult<()> {
        if value.contains(['\r', '\n', '\0']) {
            return Err(AppError::Config(format!(
                "Invalid control character in {label}."
            )));
        }
        Ok(())
    };
    check_field("ServerName", &cfg.server_name)?;
    check_field("DefaultWorldName", &cfg.default_world_name)?;
    check_field("OwnerId", &cfg.owner_id)?;
    check_field("WorldPassword", &cfg.world_password)?;
    check_field("PlatformPolicy", &cfg.platform_policy)?;
    check_field("ServerGuid", &cfg.server_guid)?;

    let path = Path::new(&cfg.ini_path);
    if let Ok(meta) = std::fs::symlink_metadata(path) {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(AppError::Config("Refusing to write to a linked INI path.".into()));
            }
        }
        if meta.is_symlink() {
            return Err(AppError::Config("Refusing to write to a linked INI path.".into()));
        }
    }
    let parent = path
        .parent()
        .ok_or_else(|| AppError::Config("Invalid DedicatedServer.ini path.".into()))?;
    std::fs::create_dir_all(parent)?;
    let content = format!(
        "[/Script/Dominion.DedicatedServerSettings]\r\n\
         ServerName={}\r\n\
         DefaultWorldName={}\r\n\
         OwnerId={}\r\n\
         WorldPassword={}\r\n\
         PlatformPolicy={}\r\n\
         ServerGuid={}\r\n",
        cfg.server_name.trim(),
        cfg.default_world_name.trim(),
        cfg.owner_id.trim(),
        cfg.world_password.trim(),
        if cfg.platform_policy.trim().is_empty() {
            "Crossplay"
        } else {
            cfg.platform_policy.trim()
        },
        cfg.server_guid.trim()
    );
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    use std::io::Write;
    temp.write_all(content.as_bytes())?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|e| AppError::Io(e.error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn hero(name: &str, mode: i64) -> serde_json::Value {
        serde_json::json!({
            "Version": 93, "Customization": {}, "GameProgress": {"Inventory":{"Type":1}},
            "meta_data": {"char_guid":uuid::Uuid::new_v4().simple().to_string(), "char_name": name,
                          "char_type":mode, "char_secure":false, "bound_world_guid":"unchanged"}
        })
    }

    #[test]
    fn converts_only_character_metadata_and_prevents_copy_collisions() {
        let temp = tempdir().unwrap();
        let file = temp.path().join("A.json");
        let mut original = hero("A", 0);
        let write =
            |j: &serde_json::Value| std::fs::write(&file, serde_json::to_vec(j).unwrap()).unwrap();
        write(&original);
        assert_eq!(
            inspect_save_play_type(&file).unwrap().detected_play_type,
            "Standard"
        );
        let copy = |n| convert_save_play_type(&file, "Creative", Some(n), temp.path());
        assert!(copy("A").is_err());
        assert!(copy("../oops").is_err());
        assert!(copy("other:stream").is_err());
        let result = copy("New").unwrap();
        let new = character(&std::fs::read(result.output_path).unwrap())
            .unwrap()
            .0;
        assert_eq!(new["GameProgress"], original["GameProgress"]);
        assert_ne!(
            new["meta_data"]["char_guid"],
            original["meta_data"]["char_guid"]
        );
        assert_eq!(new["meta_data"]["bound_world_guid"], "unchanged");
        assert_eq!(new["meta_data"]["char_name"], "New");
        assert_eq!(new["meta_data"]["char_type"], 2);
        assert_eq!(
            character(&std::fs::read(&file).unwrap()).unwrap().0,
            original
        );
        original["meta_data"]["char_secure"] = true.into();
        write(&original);
        assert!(copy("Protected").is_err());
        original["meta_data"]["char_secure"] = false.into();
        original["meta_data"]["char_type"] = 99.into();
        original["other"] = serde_json::json!({"GameMode":1});
        write(&original);
        assert!(!inspect_save_play_type(&file).unwrap().can_convert_play_type);
        assert!(copy("Unknown").is_err());
    }

    #[test]
    fn moves_characters_between_stores_and_rejects_cross_kind_overwrites() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let dest = root.join("slot");
        let pc = root.join("PC.json");
        let a = hero("Slot", 1);
        let b = hero("Hero", 2);
        let original = crate::clean_save::encode(&a, crate::clean_save::Encoding::Wide).unwrap();
        std::fs::write(&dest, &original).unwrap();
        std::fs::write(&pc, serde_json::to_vec(&b).unwrap()).unwrap();
        let world = root.join("World.sav");
        std::fs::write(&world, b"GVASworld").unwrap();
        assert!(convert_sav_to_wgs(&world, &dest, root).is_err());
        assert!(convert_sav_to_wgs(&pc, &world, root).is_err());
        assert_eq!(std::fs::read(&dest).unwrap(), original);
        assert_eq!(std::fs::read(&world).unwrap(), b"GVASworld");
        let result = convert_sav_to_wgs(&pc, &dest, root).unwrap();
        assert_eq!(
            std::fs::read(result.backup_path.unwrap()).unwrap(),
            original
        );
        assert_eq!(
            inspect_save_play_type(&dest).unwrap().detected_play_type,
            "Creative"
        );
        let result = convert_wgs_to_sav(&dest, root, "From Xbox", root).unwrap();
        assert!(result.output_path.ends_with("From Xbox.json"));
        let (doc, enc) = character(&std::fs::read(result.output_path).unwrap()).unwrap();
        assert!(matches!(enc, crate::clean_save::Encoding::Wide));
        assert_eq!(doc["meta_data"]["char_name"], "Hero");
        assert_eq!(doc["meta_data"]["char_guid"], a["meta_data"]["char_guid"]);
    }

    #[test]
    #[ignore = "read-only local world samples"]
    fn verified_world_types_round_trip_on_disposable_files() {
        let Some(dir) = std::env::var_os("SYNC_QA_WORLDS") else {
            return;
        };
        let tmp = tempdir().unwrap();
        let file = tmp.path().join("world.sav");
        let mut count = 0;
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if !path.extension().is_some_and(|e| e == "sav") {
                continue;
            }
            let data = std::fs::read(&path).unwrap();
            let Some(mode) = crate::host_world::mode(&data) else {
                continue;
            };
            let new = if mode == "Creative" {
                "Standard"
            } else {
                "Creative"
            };
            std::fs::write(&file, encode_sav_bytes_to_wgs_blob(&data, None).unwrap()).unwrap();
            assert_eq!(
                inspect_save_play_type(&file).unwrap().detected_play_type,
                mode
            );
            convert_save_play_type(&file, new, None, tmp.path()).unwrap();
            assert_eq!(
                inspect_save_play_type(&file).unwrap().detected_play_type,
                new
            );
            convert_save_play_type(&file, mode, None, tmp.path()).unwrap();
            assert_eq!(unpack_save(&std::fs::read(&file).unwrap()).unwrap(), data);
            count += 1;
        }
        assert!(count > 0);
    }

    #[test]
    fn round_trips_sav_to_wgs_and_back_byte_for_byte() {
        let tmp = tempdir().unwrap();
        let original_sav = b"GVAS\x03\x00\x00\x00DragonwildsWorldDataPayload1234567890".to_vec();
        let sav_path = tmp.path().join("Ashenfall.sav");
        std::fs::write(&sav_path, &original_sav).unwrap();

        let wgs_path = tmp.path().join("wgs_dummy_blob");
        let dummy_prefix = [1u8, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0, 0];
        std::fs::write(
            &wgs_path,
            encode_sav_bytes_to_wgs_blob(b"GVASold", Some(&dummy_prefix)).unwrap(),
        )
        .unwrap();

        let backups = tmp.path().join("backups");
        let to_wgs = convert_sav_to_wgs(&sav_path, &wgs_path, &backups).unwrap();
        assert!(to_wgs.backup_path.is_some());
        let wrapped = std::fs::read(&wgs_path).unwrap();
        // First 8 bytes preserved, bytes 8..12 = uncompressed length LE, byte 12 = zlib 0x78
        assert_eq!(&wrapped[0..8], &dummy_prefix[0..8]);
        assert_eq!(
            u32::from_le_bytes(wrapped[8..12].try_into().unwrap()) as usize,
            original_sav.len()
        );
        assert_eq!(wrapped[12], 0x78);

        let export_dir = tmp.path().join("exported");
        let back = convert_wgs_to_sav(&wgs_path, &export_dir, "Ashenfall", &backups).unwrap();
        let restored = std::fs::read(&back.output_path).unwrap();
        assert_eq!(restored, original_sav);
    }

    #[test]
    fn reads_and_writes_dedicated_server_ini() {
        let tmp = tempdir().unwrap();
        let srv = tmp.path().join("MyServer");
        std::fs::create_dir_all(srv.join("RSDragonwilds")).unwrap();

        let mut cfg = read_dedicated_server_ini(&srv);
        assert!(!cfg.exists);
        cfg.server_name = "Ashenfall Co-op".into();
        cfg.default_world_name = "MainWorld".into();
        cfg.owner_id = "123456789".into();
        cfg.platform_policy = "Crossplay".into();
        write_dedicated_server_ini(&cfg).unwrap();

        let loaded = read_dedicated_server_ini(&srv);
        assert!(loaded.exists);
        assert_eq!(loaded.server_name, "Ashenfall Co-op");
        assert_eq!(loaded.default_world_name, "MainWorld");
        assert_eq!(loaded.owner_id, "123456789");
        assert_eq!(loaded.platform_policy, "Crossplay");
    }

    #[test]
    fn converts_character_json_and_gvas_world_play_types() {
        let tmp = tempdir().unwrap();
        let backups = tmp.path().join("backups");

        // 1. Character .json (Standard=0 -> Creative=2 -> Custom=3)
        let char_path = tmp.path().join("Hero.json");
        std::fs::write(
            &char_path,
            r#"{"CharacterName":"Hero","CharacterType":0,"Level":15}"#,
        )
        .unwrap();
        let info = inspect_save_play_type(&char_path).unwrap();
        assert_eq!(info.detected_play_type, "Standard");
        assert!(info.can_convert_play_type);

        let res = convert_save_play_type(&char_path, "Creative", None, &backups).unwrap();
        assert!(res.backup_path.is_some());
        let info2 = inspect_save_play_type(&char_path).unwrap();
        assert_eq!(info2.detected_play_type, "Creative");

        // 2. Binary GVAS world with EWorldType::Standard -> EWorldType::Custom (as copy!)
        let mut gvas = b"GVAS\x03\x00\x00\x00".to_vec();
        let old_enum = b"EWorldType::Standard\0";
        let old_fstr_len = (4 + old_enum.len()) as u64;
        gvas.extend_from_slice(&old_fstr_len.to_le_bytes());
        gvas.push(0); // has_guid = 0
        gvas.extend_from_slice(&(old_enum.len() as u32).to_le_bytes());
        gvas.extend_from_slice(old_enum);
        gvas.extend_from_slice(b"TRAILING_DATA");

        let world_path = tmp.path().join("MyWorld.sav");
        std::fs::write(&world_path, &gvas).unwrap();

        let winfo = inspect_save_play_type(&world_path).unwrap();
        assert_eq!(winfo.detected_play_type, "Standard");
        assert!(winfo.can_convert_play_type);

        let wres = convert_save_play_type(&world_path, "Custom", Some("MyWorld_Custom"), &backups)
            .unwrap();
        let copy_path = Path::new(&wres.output_path);
        assert!(copy_path.is_file());
        let winfo2 = inspect_save_play_type(copy_path).unwrap();
        assert_eq!(winfo2.detected_play_type, "Custom");
        // Verify trailing data wasn't corrupted
        let copy_bytes = std::fs::read(copy_path).unwrap();
        assert!(copy_bytes.ends_with(b"TRAILING_DATA"));
    }

    #[test]
    fn gvas_eof_and_ini_newline_injection_are_safe() {
        // Property match near EOF must return None instead of panicking on out-of-bounds slice
        let mut truncated = vec![0u8; 32];
        let prop = b"WorldType\0";
        truncated.extend_from_slice(&(prop.len() as u32).to_le_bytes());
        truncated.extend_from_slice(prop);
        let ty = b"IntProperty\0";
        truncated.extend_from_slice(&(ty.len() as u32).to_le_bytes());
        truncated.extend_from_slice(ty);
        truncated.extend_from_slice(&[4, 0, 0]); // shorter than 13 trailing bytes
        assert_eq!(find_gvas_int_property_value_offset(&truncated, "WorldType"), None);

        // Newline injection in DedicatedServer.ini fields must be rejected
        let tmp = tempdir().unwrap();
        let ini = tmp.path().join("DedicatedServer.ini");
        let bad = DedicatedServerIniConfig {
            ini_path: ini.to_string_lossy().to_string(),
            exists: false,
            server_name: "Normal\r\n[Evil]\r\nExec=bad".into(),
            default_world_name: "World".into(),
            owner_id: String::new(),
            world_password: String::new(),
            platform_policy: "Crossplay".into(),
            server_guid: String::new(),
        };
        assert!(write_dedicated_server_ini(&bad).is_err());
        assert!(!ini.exists());
    }
}
