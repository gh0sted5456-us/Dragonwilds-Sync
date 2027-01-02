//! Transfer only recognized save payloads. The UI never supplies paths inside an archive.
use super::{character, read_save, unpack_save, wgs, world_payload, DiscoveredSaveFile};
use crate::{
    archive::{self, ArchiveInspection},
    AppError, AppResult, AppState,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::State;
use uuid::Uuid;
use walkdir::WalkDir;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    hash: String,
    kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mode: Option<String>,
    name: String,
    size: u64,
}
const MAX_FILES: usize = 256;
fn invalid(s: &str) -> AppError {
    AppError::Config(s.into())
}
fn count(n: usize) -> AppResult<()> {
    if !(1..=MAX_FILES).contains(&n) {
        return Err(invalid("Select between 1 and 256 saves."));
    }
    Ok(())
}
fn extension(p: &Path) -> String {
    p.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}
fn stem(s: &str) -> String {
    let name: String = s
        .chars()
        .filter(|c| c.is_alphanumeric() || " -_".contains(*c))
        .take(60)
        .collect();
    let name = name.trim();
    if name.is_empty() {
        "Save".into()
    } else {
        name.into()
    }
}
pub(crate) fn data_at(path: &Path) -> AppResult<Vec<u8>> {
    let before = fs::metadata(path)?;
    let raw = read_save(path)?;
    let after = fs::metadata(path)?;
    if before.modified()? != after.modified()? || raw.len() as u64 != after.len() {
        return Err(invalid("Save changed while reading. Please rescan."));
    }
    unpack_save(&raw)
}
pub(crate) fn describe(path: &Path, data: &[u8]) -> AppResult<Entry> {
    let (kind, name, mode) = if world_payload(data) {
        if data.starts_with(b"SAVE") {
            let len = u32::from_le_bytes(data[12..16].try_into().unwrap()) as usize;
            if len == 0 || len > data.len() - 16 {
                return Err(invalid("Incomplete world header."));
            }
        }
        let Some(("world", mut name)) = wgs::identify(path) else {
            return Err(invalid("Unsupported binary save."));
        };
        if name == "Unnamed world" {
            name = path
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        }
        let mode = if data.starts_with(b"SAVE") {
            crate::host_world::mode(data).map(str::to_owned)
        } else {
            super::detect_gvas_play_type(data).map(|(_, m)| m)
        };
        ("world", name, mode)
    } else {
        let (doc, _) = character(data)?;
        (
            "player",
            doc["meta_data"]["char_name"].as_str().unwrap().to_owned(),
            super::find_json_play_type(&doc).map(|(_, m)| m),
        )
    };
    Ok(Entry {
        hash: format!("{:x}", Sha256::digest(data)),
        kind: kind.into(),
        mode,
        name: name.chars().filter(|c| !c.is_control()).take(120).collect(),
        size: data.len() as u64,
    })
}
pub fn stage(path: &Path, dir: &Path) -> AppResult<bool> {
    stage_with_progress(path, dir, "", |_| {})
}

pub fn stage_with_progress<F>(
    path: &Path,
    dir: &Path,
    display_name: &str,
    on_progress: F,
) -> AppResult<bool>
where
    F: FnMut(crate::nexus::DownloadProgressEvent),
{
    let ext = extension(path);
    if matches!(ext.as_str(), "zip" | "7z" | "rar") || archive::detect_archive_magic(path).is_some()
    {
        archive::extract_archive_to_dir_with_progress(path, dir, display_name, on_progress)?;
        return Ok(false);
    }
    if matches!(ext.as_str(), "pak" | "jsonc") {
        fs::create_dir_all(dir)?;
        let leaf = path
            .file_name()
            .ok_or_else(|| invalid("Choose a valid mod file."))?;
        fs::copy(path, dir.join(leaf))?;
        return Ok(false);
    }
    if !matches!(
        ext.as_str(),
        "sav" | "json" | "wgs" | "bak" | "backup"
    ) && !is_blob(path)
    {
        return Err(invalid("Choose a save, .pak/.jsonc mod, or ZIP, 7z or RAR archive."));
    }
    fs::create_dir_all(dir)?;
    let leaf = path
        .file_name()
        .ok_or_else(|| invalid("Choose a save file."))?;
    fs::write(dir.join(leaf), read_save(path)?)?;
    Ok(true)
}
fn is_blob(p: &Path) -> bool {
    p.file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}
fn scan(root: &Path) -> AppResult<Vec<(Entry, PathBuf)>> {
    let mut found = Vec::new();
    let mut save_candidate = false;
    let mut total = 0u64;
    for file in WalkDir::new(root).sort_by_file_name().into_iter() {
        let file = file.map_err(|e| AppError::Archive(e.to_string()))?;
        if !file.file_type().is_file() {
            continue;
        }
        let path = file.path();
        if !matches!(
            extension(path).as_str(),
            "json" | "sav" | "wgs" | "backup" | "bak"
        ) && !is_blob(path)
        {
            continue;
        }
        crate::server_install::guard(root, path)?;
        let explicit = matches!(extension(path).as_str(), "sav" | "wgs");
        save_candidate |= explicit;
        if fs::metadata(path)?.len() > 512 * 1024 * 1024 || wgs::identify(path).is_none() {
            continue;
        }
        save_candidate = true;
        let data = data_at(path)?;
        let Ok(entry) = describe(path, &data) else {
            continue;
        };
        if found
            .iter()
            .any(|(e, _): &(Entry, PathBuf)| e.hash == entry.hash)
        {
            continue;
        }
        total += entry.size;
        if total > 1024 * 1024 * 1024 {
            return Err(invalid("Import up to 1 GB of saves at a time."));
        }
        found.push((entry, path.to_owned()));
        count(found.len())?;
    }
    if save_candidate && found.is_empty() {
        return Err(invalid("This package contains save data, but no supported worlds or characters. Check for damaged or protected saves."));
    }
    Ok(found)
}
pub fn preview(dir: &Path, required: bool) -> AppResult<Vec<Entry>> {
    let entries = scan(dir)?;
    if entries.is_empty() && required {
        return Err(invalid("No supported Dragonwilds saves found. Incomplete or protected characters cannot be imported."));
    }
    Ok(entries.into_iter().map(|(e, _)| e).collect())
}
pub fn package(
    owned: tempfile::TempDir,
    session_id: String,
    archive_name: String,
    saves: Vec<Entry>,
    nexus_mod_id: Option<i64>,
    nexus_file_id: Option<i64>,
) -> ArchiveInspection {
    let temp_extract_dir = owned.keep().to_string_lossy().into_owned();
    ArchiveInspection {
        save_source: None,
        saves,
        session_id,
        archive_name,
        source_archive_path: None,
        temp_extract_dir,
        nexus_mod_id,
        nexus_file_id,
        payloads: vec![],
        identity: None,
        save_manifest: None,
        suggested_name: "Save import".into(),
        suggested_folder_name: String::new(),
        suggested_lane: crate::models::ModLane::LooseConfig,
        suggest_master: false,
        content_root: String::new(),
        detected_files_preview: vec![],
        has_fomod: false,
        fomod: None,
        needs_confirmation: true,
        version: String::new(),
        author: String::new(),
        detected_store_variant: None,
        has_ue4ss_signatures: false,
        is_signatures_pack: false,
    }
}

#[tauri::command]
pub async fn inspect_save_files(
    state: State<'_, AppState>,
    paths: Vec<PathBuf>,
) -> AppResult<ArchiveInspection> {
    count(paths.len())?;
    let temp = PathBuf::from(state.get_settings()?.staging_dir).join("tmp_extract");
    tokio::task::spawn_blocking(move || {
        fs::create_dir_all(&temp)?;
        let id = Uuid::new_v4().to_string();
        let owned = tempfile::Builder::new()
            .prefix(&id)
            .rand_bytes(0)
            .tempdir_in(temp)?;
        let label = if paths.len() == 1 {
            paths[0]
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        } else {
            format!("{} files", paths.len())
        };
        for (i, path) in paths.iter().enumerate() {
            stage(path, &owned.path().join(i.to_string()))?;
        }
        let entries = preview(owned.path(), true)?;
        Ok(package(owned, id, label, entries, None, None))
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

fn zip_saves(output: &Path, saves: &[DiscoveredSaveFile]) -> AppResult<()> {
    if !output.is_absolute() || extension(output) != "zip" || output.exists() {
        return Err(invalid(
            "Choose a new ZIP filename. Existing files are kept.",
        ));
    }
    let mut file = tempfile::NamedTempFile::new_in(
        output.parent().ok_or_else(|| invalid("Choose a folder."))?,
    )?;
    let mut zip = zip::ZipWriter::new(file.as_file_mut());
    let mut total = 0;
    for (i, s) in saves.iter().enumerate() {
        let path = Path::new(&s.path);
        let data = data_at(path)?;
        let entry = describe(path, &data).map_err(|_| {
            invalid(&format!(
                "{} is incomplete, protected or unsupported.",
                s.name
            ))
        })?;
        if entry.kind != s.save_type {
            return Err(invalid("Save type changed. Rescan and try again."));
        }
        total += entry.size;
        if total > 1024 * 1024 * 1024 {
            return Err(invalid("Export up to 1 GB at a time."));
        }
        let (folder, ext) = if entry.kind == "world" {
            ("SaveGames", "sav")
        } else {
            ("SaveCharacters", "json")
        };
        zip.start_file(
            format!("{folder}/{:03}-{}.{ext}", i + 1, stem(&entry.name)),
            zip::write::SimpleFileOptions::default(),
        )
        .map_err(|e| AppError::Archive(e.to_string()))?;
        zip.write_all(&data)?;
    }
    zip.finish()
        .map_err(|e| AppError::Archive(e.to_string()))?
        .sync_all()?;
    file.persist_noclobber(output).map_err(|e| e.error)?;
    Ok(())
}
#[tauri::command]
pub async fn export_save_pack(
    state: State<'_, AppState>,
    saves: Vec<DiscoveredSaveFile>,
    output: PathBuf,
) -> AppResult<()> {
    count(saves.len())?;
    let db = state.db.clone();
    let inst = state.active_installation().ok();
    tokio::task::spawn_blocking(move || {
        let current = super::discover_worlds_and_saves(inst.as_ref(), &db);
        for s in &saves {
            if !current.iter().any(|f| {
                f.path == s.path
                    && f.size_bytes == s.size_bytes
                    && f.modified_at == s.modified_at
                    && f.save_type == s.save_type
            }) {
                return Err(invalid("A selected save changed. Rescan and try again."));
            }
            let path = Path::new(&s.path);
            crate::server_install::guard(path.ancestors().last().unwrap(), path)?;
        }
        zip_saves(&output, &saves)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

fn new_copy(dir: &Path, entry: &Entry, data: &[u8]) -> AppResult<()> {
    if entry.kind == "player" {
        let (mut doc, encoding) = character(data)?;
        let id = Uuid::new_v4().simple().to_string().to_uppercase();
        doc["meta_data"]["char_guid"] = serde_json::json!(id);
        let output = crate::clean_save::encode(&doc, encoding)?;
        super::write_conversion(&dir.join(format!("{id}.json")), &output, None)?;
    } else {
        let name = stem(&entry.name);
        let path = (1..10000)
            .map(|n| {
                dir.join(if n == 1 {
                    format!("{name}.sav")
                } else {
                    format!("{name} ({n}).sav")
                })
            })
            .find(|p| !p.exists())
            .ok_or_else(|| invalid("Choose another save name."))?;
        super::write_conversion(&path, data, None)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn import_save_pack(
    state: State<'_, AppState>,
    session_id: String,
    hashes: Vec<String>,
    server_id: Option<String>,
    target: Option<DiscoveredSaveFile>,
) -> AppResult<usize> {
    count(hashes.len())?;
    let settings = state.get_settings()?;
    let staging = PathBuf::from(settings.staging_dir);
    let servers = state.servers.clone();
    let db = state.db.clone();
    let deployment = state.deployment.clone();
    let inst = state.active_installation().ok();
    tokio::task::spawn_blocking(move || {
        let _lock = deployment
            .try_lock()
            .map_err(|_| invalid("Wait for the current operation."))?;
        let _operation = servers.exclusive()?;
        let dir = staging.join("tmp_extract").join(&session_id);
        archive::session(&staging, &session_id, &dir)?;
        let selected: Vec<_> = scan(&dir)?
            .into_iter()
            .filter(|(e, _)| hashes.contains(&e.hash))
            .collect();
        if selected.len() != hashes.len() {
            return Err(invalid("The package changed. Review the files again."));
        }
        let (mut worlds, chars) = super::standard_dirs(inst.as_ref());
        if let Some(id) = server_id {
            if target.is_some() || selected.iter().any(|(e, _)| e.kind != "world") {
                return Err(invalid("Select only worlds for a server."));
            }
            let world = db
                .list_server_worlds()?
                .into_iter()
                .find(|s| s.id == id)
                .ok_or_else(|| invalid("Choose a server profile."))?;
            servers.require_stopped(&world)?;
            worlds = super::server_saves_dir(Path::new(&world.install_dir));
        } else if crate::game_detect::is_game_running() {
            return Err(invalid("Close Dragonwilds before importing saves."));
        }
        if let Some(slot) = target {
            let (entry, path) = &selected[0];
            if selected.len() != 1 || slot.format != "wgs" || slot.save_type != entry.kind {
                return Err(invalid("Choose a single matching Game Pass slot."));
            }
            crate::save_actions::validate_conversion(&db, &servers, &slot)?;
            let mut normalized = tempfile::NamedTempFile::new_in(&dir)?;
            normalized.write_all(&verified(entry, path)?)?;
            super::convert_sav_to_wgs(
                normalized.path(),
                Path::new(&slot.path),
                Path::new(&settings.backups_dir),
            )?;
        } else {
            for (i, (entry, path)) in selected.iter().enumerate() {
                let dest = if entry.kind == "world" {
                    &worlds
                } else {
                    &chars
                };
                verified(entry, path)
                    .and_then(|bytes| new_copy(dest, entry, &bytes))
                    .map_err(|e| {
                        invalid(&format!(
                            "Imported {i} of {}. {} failed. {e}",
                            selected.len(),
                            entry.name
                        ))
                    })?;
            }
        }
        Ok(selected.len())
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}
fn verified(entry: &Entry, path: &Path) -> AppResult<Vec<u8>> {
    let bytes = data_at(path)?;
    if format!("{:x}", Sha256::digest(&bytes)) != entry.hash {
        return Err(invalid("Save changed since review."));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    const PLAYER:&[u8]=br#"{"meta_data":{"char_name":"Mira","char_guid":"de305d54-75b4-431b-adb2-eb6b9e546014","char_secure":false},"Version":93,"GameProgress":{"Inventory":{}},"Customization":{}}"#;
    fn chunk(tag: &[u8], bytes: &[u8]) -> Vec<u8> {
        [tag, &(bytes.len() as u32).to_le_bytes(), bytes].concat()
    }
    fn world() -> Vec<u8> {
        let mut t = 2u32.to_le_bytes().to_vec();
        t.extend(chunk(b"", b"WorldNameOwner\0"));
        t.extend(chunk(b"", b"WorldName\0"));
        for n in [2u32, 0, 10, 20] {
            t.extend(n.to_le_bytes());
        }
        t.extend(chunk(b"", b"Owner\0"));
        t.extend(chunk(b"", b"Marsh\0"));
        chunk(b"SAVE", &chunk(b"INFO", &chunk(b"CINF", &t)))
    }
    fn source(path: &Path, kind: &str) -> DiscoveredSaveFile {
        DiscoveredSaveFile {
            id: "private".into(),
            name: "private".into(),
            save_type: kind.into(),
            format: "wgs".into(),
            scope: "gamepass".into(),
            source_label: "private".into(),
            wgs_slot: None,
            server_world_id: None,
            path: path.to_string_lossy().into_owned(),
            size_bytes: 0,
            modified_at: String::new(),
        }
    }
    #[test]
    fn share_round_trip_and_provider_review() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let (p, w) = (root.join("player"), root.join("world"));
        fs::write(
            &p,
            super::super::encode_sav_bytes_to_wgs_blob(PLAYER, None).unwrap(),
        )
        .unwrap();
        fs::write(
            &w,
            super::super::encode_sav_bytes_to_wgs_blob(&world(), None).unwrap(),
        )
        .unwrap();
        for provider in ["curseforge", "nexus"] {
            let dir = root.join("downloads").join(provider);
            fs::create_dir_all(&dir).unwrap();
            let zip = dir.join(format!("{}-Pair.zip", Uuid::new_v4()));
            let files = [source(&p, "player"), source(&w, "world")];
            zip_saves(&zip, &files).unwrap();
            assert!(zip_saves(&zip, &files).is_err());
            let report = archive::inspect_archive(
                &zip,
                &root.join("tmp_extract"),
                None,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            assert_eq!(report.archive_name, "Pair.zip");
            assert_eq!(
                report.save_source.as_deref(),
                Some(if provider == "nexus" {
                    "Nexus Mods"
                } else {
                    "CurseForge"
                })
            );
            assert_eq!(report.saves.len(), 2);
            assert!(report.payloads.is_empty() && !report.has_fomod);
            let session = Path::new(&report.temp_extract_dir);
            archive::session(root, &report.session_id, session).unwrap();
            assert_eq!(
                fs::read(session.join("SaveCharacters/001-Mira.json")).unwrap(),
                PLAYER
            );
            assert_eq!(
                fs::read(session.join("SaveGames/002-Marsh.sav")).unwrap(),
                world()
            );
            let dest = root.join(provider);
            fs::create_dir(&dest).unwrap();
            fs::write(dest.join("Marsh.sav"), "original").unwrap();
            for (e, path) in scan(session).unwrap() {
                let data = verified(&e, &path).unwrap();
                new_copy(&dest, &e, &data).unwrap();
                fs::write(&path, "changed").unwrap();
                assert!(verified(&e, &path).is_err());
            }
            assert_eq!(fs::read(dest.join("Marsh.sav")).unwrap(), b"original");
            assert_eq!(fs::read(dest.join("Marsh (2).sav")).unwrap(), world());
            let player = fs::read_dir(dest)
                .unwrap()
                .flatten()
                .map(|f| f.path())
                .find(|p| extension(p) == "json")
                .unwrap();
            let (doc, _) = character(&fs::read(player).unwrap()).unwrap();
            assert_ne!(
                doc["meta_data"]["char_guid"],
                character(PLAYER).unwrap().0["meta_data"]["char_guid"]
            );
            assert_eq!(doc["meta_data"]["char_name"], "Mira");
        }
    }
    #[test]
    fn import_ignores_mod_json_duplicates_and_invalid_saves() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("config.json"), br#"{"name":"Settings"}"#).unwrap();
        fs::write(root.join("bad.sav"), b"SAVE\x08\0\0\0INFO\xff\xff\xff\xff").unwrap();
        fs::write(
            root.join("locked.json"),
            String::from_utf8_lossy(PLAYER).replace("false", "true"),
        )
        .unwrap();
        assert!(preview(root, true).is_err());
        assert!(
            preview(root, false).is_err(),
            "invalid saves must not go to the mod installer"
        );
        fs::write(root.join("character.json"), PLAYER).unwrap();
        fs::write(root.join("copy.bak"), PLAYER).unwrap();
        assert_eq!(preview(root, true).unwrap().len(), 1);
    }
}
