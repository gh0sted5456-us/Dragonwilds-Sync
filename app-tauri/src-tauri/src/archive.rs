use crate::error::{AppError, AppResult};
use crate::fomod::{
    apply_fomod_to_dir, copy_dir_recursive, copy_dir_recursive_with_progress, find_fomod_xml,
    parse_fomod, sanitize_relative_path, FomodConfig, FomodSelection,
};
use crate::models::{EndorseStatus, ModLane, ModRecord};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::path::{Path, PathBuf};
use uuid::Uuid;
use walkdir::WalkDir;

#[path = "mod_layout.rs"]
mod layout;

pub(crate) use layout::unwrap_redundant_mod_dir;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Payload {
    pub suggested_lane: ModLane,
    pub suggested_folder_name: String,
    pub content_root: String,
    pub relative_path: String,
    pub reason: String,
    pub suggest_master: bool,
    pub needs_confirmation: bool,
    pub identity: Option<crate::mod_identity::ModIdentity>,
    pub save_manifest: Option<crate::save_manifest::Summary>,
    pub detected_files_preview: Vec<String>,
    pub detected_store_variant: Option<String>,
    pub has_ue4ss_signatures: bool,
    pub is_signatures_pack: bool,
}

pub fn payloads(root: &Path, stem: &str, archive_name: &str) -> AppResult<Vec<Payload>> {
    let detected = layout::detect(root, stem);
    let single = detected.len() == 1;
    detected
        .into_iter()
        .map(|item| {
            let relative = item
                .root
                .strip_prefix(root)
                .unwrap_or(Path::new(""))
                .to_string_lossy()
                .into_owned();
            let identity = crate::mod_identity::read(&item.root)
                .or_else(|| single.then(|| crate::mod_identity::read(root)).flatten());
            let doc =
                crate::save_manifest::find(&item.root, if single { root } else { &item.root })?
                    .map(|d| d.summary());
            if let (Some(id), Some(doc)) = (&identity, &doc) {
                if !id.mod_id.eq_ignore_ascii_case(&doc.mod_id) {
                    return Err(AppError::Config(
                        "ID.txt and dragonwilds-sync.json identify different mods.".into(),
                    ));
                }
            }
            let (variant, sigs, pack) = if item.lane == ModLane::Ue4ssCore {
                detect_ue4ss_variant_and_sigs(&item.root, &format!("{archive_name} {relative}"))
            } else {
                (None, false, false)
            };
            let preview = WalkDir::new(&item.root)
                .into_iter()
                .flatten()
                .filter(|e| e.file_type().is_file())
                .take(25)
                .filter_map(|e| {
                    e.path()
                        .strip_prefix(&item.root)
                        .ok()
                        .map(|p| p.to_string_lossy().into_owned())
                })
                .collect();
            Ok(Payload {
                suggested_lane: item.lane,
                suggested_folder_name: item.folder,
                content_root: item.root.to_string_lossy().into_owned(),
                relative_path: relative,
                reason: item.reason.into(),
                suggest_master: matches!(item.lane, ModLane::Ue4ssCore | ModLane::RuneschemaCore),
                needs_confirmation: item.unsure,
                identity,
                save_manifest: doc,
                detected_files_preview: preview,
                detected_store_variant: variant,
                has_ue4ss_signatures: sigs,
                is_signatures_pack: pack,
            })
        })
        .collect()
}

pub fn session(staging: &Path, id: &str, folder: &Path) -> AppResult<()> {
    let expected = staging.join("tmp_extract").join(
        Uuid::parse_str(id)
            .map_err(|_| AppError::Archive("Invalid install session.".into()))?
            .to_string(),
    );
    if expected != folder || !folder.is_dir() {
        return Err(AppError::Archive(
            "Reopen the archive to start a new install.".into(),
        ));
    }
    crate::server_install::guard(staging, folder)
}

/// Resolve the chosen FOMOD files before presenting any route or master defaults.
/// A sibling workspace prevents a mapping of the entire package copying itself.
pub fn resolve_selection(
    staging: &Path,
    report: &ArchiveInspection,
    selection: &FomodSelection,
) -> AppResult<ArchiveInspection> {
    let source = Path::new(&report.temp_extract_dir);
    session(staging, &report.session_id, source)?;
    let (root, xml) = find_fomod_xml(source)
        .ok_or_else(|| AppError::Archive("Missing ModuleConfig.xml".into()))?;
    let config = parse_fomod(&root, &xml)?;
    let id = Uuid::new_v4().to_string();
    let output = tempfile::Builder::new()
        .prefix(&id)
        .rand_bytes(0)
        .tempdir_in(staging.join("tmp_extract"))?;
    if apply_fomod_to_dir(&config, selection, output.path())? == 0 {
        return Err(AppError::Archive(
            "No files matched these options. Check the FOMOD choices.".into(),
        ));
    }
    let mut next = report.clone();
    next.session_id = id;
    next.temp_extract_dir = output.path().to_string_lossy().into_owned();
    next.has_fomod = false;
    next.fomod = None;
    next.payloads = payloads(output.path(), &report.suggested_name, &report.archive_name)?;
    let first = &next.payloads[0];
    next.suggested_lane = first.suggested_lane;
    next.suggested_folder_name = first.suggested_folder_name.clone();
    next.content_root = first.content_root.clone();
    next.suggest_master = first.suggest_master;
    next.identity = first.identity.clone();
    next.save_manifest = first.save_manifest.clone();
    next.detected_files_preview = first.detected_files_preview.clone();
    next.detected_store_variant = first.detected_store_variant.clone();
    next.has_ue4ss_signatures = first.has_ue4ss_signatures;
    next.is_signatures_pack = first.is_signatures_pack;
    next.needs_confirmation = first.needs_confirmation;
    let _ = output.keep();
    Ok(next)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveInspection {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub saves: Vec<crate::world_manager::save_share::Entry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub save_source: Option<String>,
    pub payloads: Vec<Payload>,
    pub session_id: String,
    pub identity: Option<crate::mod_identity::ModIdentity>,
    pub save_manifest: Option<crate::save_manifest::Summary>,
    pub archive_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_archive_path: Option<String>,
    pub temp_extract_dir: String,
    pub suggested_name: String,
    pub suggested_folder_name: String,
    pub suggested_lane: ModLane,
    pub suggest_master: bool,
    pub content_root: String,
    pub detected_files_preview: Vec<String>,
    pub has_fomod: bool,
    pub fomod: Option<FomodConfig>,
    pub needs_confirmation: bool,
    pub nexus_mod_id: Option<i64>,
    pub nexus_file_id: Option<i64>,
    pub version: String,
    pub author: String,
    pub detected_store_variant: Option<String>, // "wingdk" | "win64" | None
    pub has_ue4ss_signatures: bool,
    pub is_signatures_pack: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallModRequest {
    pub session_id: String,
    pub temp_extract_dir: String,
    pub content_root: String,
    pub name: String,
    pub folder_name: String,
    pub version: String,
    pub author: String,
    pub lane: ModLane,
    pub is_master: bool,
    pub archive_name: Option<String>,
    pub nexus_mod_id: Option<i64>,
    pub nexus_file_id: Option<i64>,
    pub profile_id: Option<String>,
    pub fomod_config: Option<FomodConfig>,
    pub fomod_selection: Option<FomodSelection>,
    #[serde(default)]
    pub store_variant: Option<String>, // "wingdk" | "win64" | "universal" | None
    #[serde(default)]
    pub keep_extract: bool,
}

pub fn extract_archive_to_dir(archive_path: &Path, dest_dir: &Path) -> AppResult<()> {
    extract_archive_to_dir_with_progress(archive_path, dest_dir, "", |_| {})
}

pub fn detect_archive_magic(archive_path: &Path) -> Option<&'static str> {
    use std::io::Read;
    let mut head = [0u8; 8];
    let n = File::open(archive_path)
        .and_then(|mut f| f.read(&mut head))
        .unwrap_or(0);
    let sig = &head[..n];
    if sig.starts_with(b"PK\x03\x04") || sig.starts_with(b"PK\x05\x06") {
        Some("zip")
    } else if sig.starts_with(b"7z\xbc\xaf\x27\x1c") {
        Some("7z")
    } else if sig.starts_with(b"Rar!\x1a\x07") {
        Some("rar")
    } else {
        None
    }
}

pub fn extract_archive_to_dir_with_progress<F>(
    archive_path: &Path,
    dest_dir: &Path,
    display_name: &str,
    mut on_progress: F,
) -> AppResult<()>
where
    F: FnMut(crate::nexus::DownloadProgressEvent),
{
    std::fs::create_dir_all(dest_dir)?;
    let ext = archive_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let label = if display_name.trim().is_empty() {
        archive_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("archive")
            .to_string()
    } else {
        display_name.to_string()
    };

    // Detect true format from magic bytes first so disguised archives (e.g. a .7z or .rar
    // uploaded with a .zip filename) extract cleanly without failing on extension mismatch.
    let magic_format = detect_archive_magic(archive_path);

    match magic_format.unwrap_or(ext.as_str()) {
        "zip" => extract_zip(archive_path, dest_dir, &label, &mut on_progress),
        "7z" => extract_7z(archive_path, dest_dir, &label, &mut on_progress),
        "rar" => extract_rar(archive_path, dest_dir, &label, &mut on_progress),
        other => Err(AppError::Archive(format!(
            "Unsupported archive format '.{other}'. Please drop .zip, .7z, or .rar files."
        ))),
    }
}

fn extract_zip<F>(
    archive_path: &Path,
    dest_dir: &Path,
    label: &str,
    on_progress: &mut F,
) -> AppResult<()>
where
    F: FnMut(crate::nexus::DownloadProgressEvent),
{
    use std::io::{Read, Write};
    use std::time::{Duration, Instant};

    let file = File::open(archive_path)?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| AppError::Archive(format!("Invalid ZIP archive: {e}")))?;

    if archive.len() > 100_000 {return Err(AppError::Archive("Too many ZIP entries.".into()));}
    let mut total_files = 0usize;
    let mut total_bytes = 0u64;
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index_raw(i) {
            if !entry.is_dir() {
                total_files += 1;
                total_bytes = total_bytes.saturating_add(entry.size());
            }
        }
    }
    let emit = |on_p: &mut F, extracted: u64, done: usize, current_file: Option<String>| {
        on_p(crate::nexus::DownloadProgressEvent {
            mod_id: 0,
            file_id: 0,
            file_name: label.to_string(),
            downloaded_bytes: extracted,
            total_bytes: (total_bytes > 0).then_some(total_bytes),
            status: "extracting".into(),
            provider: Some("Archive".into()),
            current_file,
            files_done: Some(done),
            total_files: Some(total_files),
        });
    };
    if total_files > 0 {
        emit(on_progress, 0, 0, None);
    }

    let mut remaining = 8u64 * 1024 * 1024 * 1024;
    let mut extracted_bytes = 0u64;
    let mut files_done = 0usize;
    let mut last_emit = Instant::now();
    let mut buf = vec![0u8; 256 * 1024];

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| AppError::Archive(format!("ZIP entry error: {e}")))?;
        if entry.is_symlink() {
            return Err(AppError::Archive("Symlink entries in ZIP archives are not allowed.".into()));
        }
        let safe_rel = sanitize_relative_path(entry.name())?;
        if safe_rel.as_os_str().is_empty() {
            continue;
        }
        let rel_label = safe_rel.to_string_lossy().replace('\\', "/");
        let out_path = dest_dir.join(safe_rel);
        crate::server_install::guard(dest_dir, &out_path)?;
        if entry.is_dir() {
            std::fs::create_dir_all(&out_path)?;
        } else {
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            if out_path.is_file() {
                if let Ok(meta) = std::fs::metadata(&out_path) {
                    let mut perms = meta.permissions();
                    if perms.readonly() {
                        perms.set_readonly(false);
                        let _ = std::fs::set_permissions(&out_path, perms);
                    }
                }
            }
            let mut out_file = File::create(&out_path)?;
            let size = entry.size();
            remaining = remaining.checked_sub(size).ok_or_else(||AppError::Archive("Expanded ZIP exceeds 8 GB.".into()))?;
            let mut limited = (&mut entry).take(size + 1);
            let mut entry_written = 0u64;
            loop {
                let n = limited.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                out_file.write_all(&buf[..n])?;
                entry_written = entry_written.saturating_add(n as u64);
                extracted_bytes = extracted_bytes.saturating_add(n as u64);
                if last_emit.elapsed() >= Duration::from_millis(60) {
                    last_emit = Instant::now();
                    emit(on_progress, extracted_bytes, files_done, Some(rel_label.clone()));
                }
            }
            if entry_written != size {
                return Err(AppError::Archive("Incorrect ZIP entry size.".into()));
            }
            files_done += 1;
            if last_emit.elapsed() >= Duration::from_millis(60) || files_done == total_files {
                last_emit = Instant::now();
                emit(on_progress, extracted_bytes, files_done, Some(rel_label));
            }
        }
    }
    Ok(())
}

fn extract_7z<F>(
    archive_path: &Path,
    dest_dir: &Path,
    label: &str,
    on_progress: &mut F,
) -> AppResult<()>
where
    F: FnMut(crate::nexus::DownloadProgressEvent),
{
    use std::io::{Read, Write};
    use std::time::{Duration, Instant};

    const MAX_ENTRIES: usize = 100_000;
    let mut entries = 0usize;
    let mut files_done = 0usize;
    let mut extracted_bytes = 0u64;
    let mut remaining = 8u64 * 1024 * 1024 * 1024;
    let mut last_emit = Instant::now();
    let mut buf = vec![0u8; 256 * 1024];

    on_progress(crate::nexus::DownloadProgressEvent {
        mod_id: 0,
        file_id: 0,
        file_name: label.to_string(),
        downloaded_bytes: 0,
        total_bytes: None,
        status: "extracting".into(),
        provider: Some("Archive".into()),
        current_file: None,
        files_done: Some(0),
        total_files: None,
    });

    sevenz_rust::decompress_file_with_extract_fn(archive_path, dest_dir, |entry, reader, _| {
        entries += 1;
        if entries > MAX_ENTRIES {
            return Err(sevenz_rust::Error::other("Too many 7z entries."));
        }
        // Reject UNIX symlink mode bits (0o120000) or Windows reparse attribute (0x400) if present.
        if entry.has_windows_attributes && (entry.windows_attributes & 0x400 != 0) {
            return Err(sevenz_rust::Error::other("Symlink entries in 7z archives are not allowed."));
        }
        let safe_rel = sanitize_relative_path(entry.name())
            .map_err(|e| sevenz_rust::Error::other(e.to_string()))?;
        if safe_rel.as_os_str().is_empty() {
            return Ok(true);
        }
        let rel_label = safe_rel.to_string_lossy().replace('\\', "/");
        let out_path = dest_dir.join(&safe_rel);
        crate::server_install::guard(dest_dir, &out_path)
            .map_err(|e| sevenz_rust::Error::other(e.to_string()))?;
        if entry.is_directory() {
            std::fs::create_dir_all(&out_path)?;
            return Ok(true);
        }
        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let size = entry.size();
        remaining = remaining
            .checked_sub(size)
            .ok_or_else(|| sevenz_rust::Error::other("Expanded 7z exceeds 8 GB."))?;
        let mut out_file = File::create(&out_path)?;
        let mut limited = reader.take(size.saturating_add(1));
        let mut copied = 0u64;
        loop {
            let n = limited.read(&mut buf)?;
            if n == 0 {
                break;
            }
            out_file.write_all(&buf[..n])?;
            copied = copied.saturating_add(n as u64);
            extracted_bytes = extracted_bytes.saturating_add(n as u64);
            if last_emit.elapsed() >= Duration::from_millis(60) {
                last_emit = Instant::now();
                on_progress(crate::nexus::DownloadProgressEvent {
                    mod_id: 0,
                    file_id: 0,
                    file_name: label.to_string(),
                    downloaded_bytes: extracted_bytes,
                    total_bytes: None,
                    status: "extracting".into(),
                    provider: Some("Archive".into()),
                    current_file: Some(rel_label.clone()),
                    files_done: Some(files_done),
                    total_files: None,
                });
            }
        }
        if copied != size {
            return Err(sevenz_rust::Error::other("Incorrect 7z entry size."));
        }
        files_done += 1;
        if last_emit.elapsed() >= Duration::from_millis(60) {
            last_emit = Instant::now();
            on_progress(crate::nexus::DownloadProgressEvent {
                mod_id: 0,
                file_id: 0,
                file_name: label.to_string(),
                downloaded_bytes: extracted_bytes,
                total_bytes: None,
                status: "extracting".into(),
                provider: Some("Archive".into()),
                current_file: Some(rel_label),
                files_done: Some(files_done),
                total_files: None,
            });
        }
        Ok(true)
    })
    .map_err(|e| AppError::Archive(format!("Failed to extract 7z archive: {e}")))?;
    Ok(())
}

fn extract_rar<F>(
    archive_path: &Path,
    dest_dir: &Path,
    label: &str,
    on_progress: &mut F,
) -> AppResult<()>
where
    F: FnMut(crate::nexus::DownloadProgressEvent),
{
    use std::time::{Duration, Instant};

    const MAX_ENTRIES: usize = 100_000;
    let mut entries = 0usize;
    let mut files_done = 0usize;
    let mut extracted_bytes = 0u64;
    let mut remaining = 8u64 * 1024 * 1024 * 1024;
    let mut last_emit = Instant::now();

    on_progress(crate::nexus::DownloadProgressEvent {
        mod_id: 0,
        file_id: 0,
        file_name: label.to_string(),
        downloaded_bytes: 0,
        total_bytes: None,
        status: "extracting".into(),
        provider: Some("Archive".into()),
        current_file: None,
        files_done: Some(0),
        total_files: None,
    });

    let mut open = unrar::Archive::new(archive_path)
        .open_for_processing()
        .map_err(|e| AppError::Archive(format!("Failed to open RAR archive: {e:?}")))?;

    while let Some(header) = open
        .read_header()
        .map_err(|e| AppError::Archive(format!("RAR header error: {e:?}")))?
    {
        entries += 1;
        if entries > MAX_ENTRIES {
            return Err(AppError::Archive("Too many RAR entries.".into()));
        }
        let filename = header.entry().filename.to_string_lossy().to_string();
        let safe_rel = sanitize_relative_path(&filename)?;
        if safe_rel.as_os_str().is_empty() {
            open = header
                .skip()
                .map_err(|e| AppError::Archive(format!("RAR skip error: {e:?}")))?;
            continue;
        }
        let rel_label = safe_rel.to_string_lossy().replace('\\', "/");
        let out_path = dest_dir.join(&safe_rel);
        crate::server_install::guard(dest_dir, &out_path)?;
        if header.entry().is_directory() {
            std::fs::create_dir_all(&out_path)?;
            open = header
                .skip()
                .map_err(|e| AppError::Archive(format!("RAR skip error: {e:?}")))?;
        } else {
            let size = header.entry().unpacked_size;
            remaining = remaining
                .checked_sub(size)
                .ok_or_else(|| AppError::Archive("Expanded RAR exceeds 8 GB.".into()))?;
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            open = header
                .extract_to(&out_path)
                .map_err(|e| AppError::Archive(format!("RAR extract error: {e:?}")))?;
            if let Ok(meta) = std::fs::symlink_metadata(&out_path) {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if meta.file_attributes() & 0x400 != 0 {
                        let _ = std::fs::remove_file(&out_path);
                        return Err(AppError::Archive("Symlink entries in RAR archives are not allowed.".into()));
                    }
                }
                if meta.is_symlink() {
                    let _ = std::fs::remove_file(&out_path);
                    return Err(AppError::Archive("Symlink entries in RAR archives are not allowed.".into()));
                }
            }
            extracted_bytes = extracted_bytes.saturating_add(size);
            files_done += 1;
            if last_emit.elapsed() >= Duration::from_millis(60) {
                last_emit = Instant::now();
                on_progress(crate::nexus::DownloadProgressEvent {
                    mod_id: 0,
                    file_id: 0,
                    file_name: label.to_string(),
                    downloaded_bytes: extracted_bytes,
                    total_bytes: None,
                    status: "extracting".into(),
                    provider: Some("Archive".into()),
                    current_file: Some(rel_label),
                    files_done: Some(files_done),
                    total_files: None,
                });
            }
        }
    }
    Ok(())
}

pub fn inspect_archive(
    archive_path: &Path,
    temp_root: &Path,
    nexus_mod_id: Option<i64>,
    nexus_file_id: Option<i64>,
    override_name: Option<String>,
    override_version: Option<String>,
    override_author: Option<String>,
) -> AppResult<ArchiveInspection> {
    inspect_archive_with_progress(
        archive_path,
        temp_root,
        nexus_mod_id,
        nexus_file_id,
        override_name,
        override_version,
        override_author,
        |_| {},
    )
}

pub fn inspect_archive_with_progress<F>(
    archive_path: &Path,
    temp_root: &Path,
    nexus_mod_id: Option<i64>,
    nexus_file_id: Option<i64>,
    override_name: Option<String>,
    override_version: Option<String>,
    override_author: Option<String>,
    on_progress: F,
) -> AppResult<ArchiveInspection>
where
    F: FnMut(crate::nexus::DownloadProgressEvent),
{
    let session_id = Uuid::new_v4().to_string();
    std::fs::create_dir_all(temp_root)?;
    let owned = tempfile::Builder::new()
        .prefix(&session_id)
        .rand_bytes(0)
        .tempdir_in(temp_root)?;
    let extract_dir = owned.path().to_owned();
    use crate::world_manager::save_share;
    let display_label = override_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| archive_path.file_name().and_then(|n| n.to_str()))
        .unwrap_or("archive");
    let loose = save_share::stage_with_progress(archive_path, &extract_dir, display_label, on_progress)?;

    // Provider downloads get a private UUID prefix for collision-free staging.
    // Never expose that prefix in the saved profile or infer Nexus IDs from it.
    let curseforge = archive_path
        .parent()
        .is_some_and(|dir| dir.ends_with("downloads/curseforge"));
    let original = archive_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("mod_archive");
    let from_browser = curseforge
        || archive_path
            .parent()
            .is_some_and(|dir| dir.ends_with("downloads/nexus"));
    let archive_name = if from_browser
        && original
            .get(..36)
            .is_some_and(|s| Uuid::parse_str(s).is_ok())
    {
        original
            .get(36..)
            .and_then(|s| s.strip_prefix('-'))
            .unwrap_or(original)
    } else {
        original
    }
    .to_owned();
    let saves = save_share::preview(&extract_dir, loose)?;
    if !saves.is_empty() {
        let mut report = save_share::package(owned, session_id, archive_name, saves, nexus_mod_id, nexus_file_id);
        if from_browser {
            report.save_source = Some(if curseforge {"CurseForge"} else {"Nexus Mods"}.into());
        }
        return Ok(report);
    }
    let raw_stem = Path::new(&archive_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("NewMod");
    let (stem, file_version) = if curseforge {
        raw_stem
            .rsplit_once('-')
            .and_then(|(title, version)| {
                let value = version.trim_start_matches(['v', 'V']);
                if !title.is_empty()
                    && value.contains('.')
                    && value.split('.').all(|n| n.parse::<u32>().is_ok())
                {
                    Some((title, Some(value.to_owned())))
                } else {
                    None
                }
            })
            .unwrap_or((raw_stem, None))
    } else {
        (raw_stem, None)
    };

    let fomod_opt = if let Some((fomod_root, xml_path)) = find_fomod_xml(&extract_dir) {
        Some(parse_fomod(&fomod_root, &xml_path)?)
    } else {
        None
    };

    let payloads = payloads(&extract_dir, stem, &archive_name)?;
    let first = &payloads[0];
    let identity = if fomod_opt.is_some() {
        crate::mod_identity::read(&extract_dir)
    } else {
        first.identity.clone()
    };
    let save_manifest = first.save_manifest.clone();
    let lane = first.suggested_lane;
    let suggest_master = first.suggest_master;
    let content_root = PathBuf::from(&first.content_root);
    let folder_name = first.suggested_folder_name.clone();
    let needs_confirmation = first.needs_confirmation;
    let detected_store_variant = first.detected_store_variant.clone();
    let has_ue4ss_signatures = first.has_ue4ss_signatures;
    let is_signatures_pack = first.is_signatures_pack;
    let inferred_nexus_id = nexus_mod_id.or_else(|| match &identity {
        Some(marker) if marker.provider.is_some() => marker.nexus_id(),
        _ if curseforge => None,
        _ => infer_nexus_mod_id_from_filename(stem),
    });
    let inferred_file_id = nexus_file_id.or_else(|| {
        identity
            .as_ref()
            .filter(|marker| marker.nexus_id().is_some() && marker.nexus_id() == inferred_nexus_id)
            .and_then(|marker| marker.file_id)
    });
    let suggested_name = identity
        .as_ref()
        .and_then(|marker| marker.name.clone())
        .or_else(|| save_manifest.as_ref().map(|m| m.name.clone()))
        .or(override_name)
        .or_else(|| {
            fomod_opt
                .as_ref()
                .map(|f| f.module_name.clone())
                .filter(|s| !s.trim().is_empty())
        })
        .unwrap_or_else(|| clean_mod_display_name(stem));

    let preview = first.detected_files_preview.clone();

    let version = identity
        .as_ref()
        .and_then(|marker| marker.version.clone())
        .or_else(|| save_manifest.as_ref().map(|m| m.version.clone()))
        .or(file_version)
        .or(override_version)
        .unwrap_or_else(|| "1.0.0".into());
    let author = identity
        .as_ref()
        .and_then(|marker| marker.author.clone())
        .or(override_author)
        .unwrap_or_default();
    let _ = owned.keep();
    Ok(ArchiveInspection {
        saves: vec![],
        save_source: None,
        payloads,
        session_id,
        identity,
        save_manifest,
        archive_name,
        source_archive_path: Some(archive_path.to_string_lossy().into_owned()),
        temp_extract_dir: extract_dir.to_string_lossy().to_string(),
        suggested_name,
        suggested_folder_name: folder_name,
        suggested_lane: lane,
        suggest_master,
        content_root: content_root.to_string_lossy().to_string(),
        detected_files_preview: preview,
        has_fomod: fomod_opt.is_some(),
        fomod: fomod_opt,
        needs_confirmation,
        nexus_mod_id: inferred_nexus_id,
        nexus_file_id: inferred_file_id,
        version,
        author,
        detected_store_variant,
        has_ue4ss_signatures,
        is_signatures_pack,
    })
}

pub fn stage_file_to_manual_dir(
    staging_dir: &Path,
    archive_path: &Path,
    preferred_name: Option<&str>,
) -> AppResult<PathBuf> {
    if !archive_path.is_file() {
        return Err(AppError::Archive(
            "Downloaded archive is no longer on disk.".into(),
        ));
    }
    let manual_dir = staging_dir.join("downloads").join("manual");
    std::fs::create_dir_all(&manual_dir)?;
    let raw_name = preferred_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| archive_path.file_name().and_then(|n| n.to_str()))
        .unwrap_or("mod-download.zip");
    let stripped = if raw_name
        .get(..36)
        .is_some_and(|s| Uuid::parse_str(s).is_ok())
    {
        raw_name
            .get(36..)
            .and_then(|s| s.strip_prefix('-'))
            .unwrap_or(raw_name)
    } else {
        raw_name
    };
    let clean_name: String = stripped
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            other => other,
        })
        .collect::<String>()
        .trim_matches(|c: char| c == '.' || c.is_whitespace())
        .to_string();
    let final_name = if clean_name.is_empty() {
        "mod-download.zip".to_string()
    } else {
        clean_name
    };
    let dest = manual_dir.join(&final_name);
    if !same_file::is_same_file(archive_path, &dest).unwrap_or(false) {
        let tmp = manual_dir.join(format!(".sync-manual-tmp-{}-{final_name}", Uuid::new_v4()));
        std::fs::copy(archive_path, &tmp)?;
        if dest.exists() {
            let _ = std::fs::remove_file(&dest);
        }
        std::fs::rename(&tmp, &dest)?;
    }
    Ok(dest)
}

pub fn stage_dir_to_manual_zip(
    staging_dir: &Path,
    source_dir: &Path,
    archive_name: &str,
) -> AppResult<PathBuf> {
    use std::io::Write;
    let manual_dir = staging_dir.join("downloads").join("manual");
    std::fs::create_dir_all(&manual_dir)?;
    let stem = Path::new(archive_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("mod-download");
    let clean_stem: String = stem
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            other => other,
        })
        .collect::<String>()
        .trim_matches(|c: char| c == '.' || c.is_whitespace())
        .to_string();
    let file_name = if clean_stem.is_empty() {
        "mod-download.zip".to_string()
    } else {
        format!("{clean_stem}.zip")
    };
    let dest = manual_dir.join(&file_name);
    let tmp = manual_dir.join(format!(".sync-manual-tmp-{}-{file_name}", Uuid::new_v4()));
    let file = File::create(&tmp)?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for entry in WalkDir::new(source_dir).into_iter().flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        if let Ok(rel) = entry.path().strip_prefix(source_dir) {
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            zip.start_file(rel_str, opts)
                .map_err(|e| AppError::Archive(e.to_string()))?;
            let mut src = File::open(entry.path())?;
            std::io::copy(&mut src, &mut zip)?;
        }
    }
    zip.finish()
        .map_err(|e| AppError::Archive(e.to_string()))?
        .flush()?;
    if dest.exists() {
        let _ = std::fs::remove_file(&dest);
    }
    std::fs::rename(&tmp, &dest)?;
    Ok(dest)
}

pub fn classify_directory(
    root: &Path,
    fallback_stem: &str,
) -> (ModLane, bool, PathBuf, String, bool) {
    let item = layout::detect(root, fallback_stem).remove(0);
    (
        item.lane,
        matches!(item.lane, ModLane::Ue4ssCore | ModLane::RuneschemaCore),
        item.root,
        item.folder,
        item.unsure,
    )
}

/// Inspects an extracted archive + its filename for UE4SS binary variant (`wingdk` vs `win64`)
/// and whether it bundles a `UE4SS_Signatures/*.lua` folder (required on PC Game Pass WinGDK).
pub fn detect_ue4ss_variant_and_sigs(
    root: &Path,
    archive_name: &str,
) -> (Option<String>, bool, bool) {
    let mut has_sigs = false;
    let mut has_core_dll = false;
    let mut mentions_wingdk = false;
    let mut mentions_win64 = false;

    let name_lower = archive_name.to_lowercase();
    if name_lower.contains("wingdk")
        || name_lower.contains("gamepass")
        || name_lower.contains("game pass")
        || name_lower.contains("game_pass")
        || name_lower.contains("game-pass")
        || name_lower.contains("xbox")
    {
        mentions_wingdk = true;
    }
    if name_lower.contains("win64") || name_lower.contains("steam") || name_lower.contains("epic") {
        mentions_win64 = true;
    }

    for entry in WalkDir::new(root).into_iter().flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let relative = entry.path().strip_prefix(root).unwrap_or(entry.path());
        let lower = format!(
            "\\{}",
            relative.to_string_lossy().to_lowercase().replace('/', "\\")
        );
        let fname = entry.file_name().to_string_lossy().to_lowercase();
        if fname == "dwmapi.dll" || fname == "ue4ss.dll" || fname == "xinput1_3.dll" {
            has_core_dll = true;
        }
        if lower.contains("\\ue4ss_signatures\\") && fname.ends_with(".lua") {
            has_sigs = true;
        }
        if lower.contains("\\wingdk\\") || lower.contains("gamepass") {
            mentions_wingdk = true;
        }
        if lower.contains("\\win64\\") {
            mentions_win64 = true;
        }
    }

    let is_sigs_pack = has_sigs && !has_core_dll;
    let variant = if mentions_wingdk && !mentions_win64 {
        Some("wingdk".to_string())
    } else if mentions_win64 && !mentions_wingdk {
        Some("win64".to_string())
    } else {
        None
    };

    (variant, has_sigs, is_sigs_pack)
}

fn find_ue4ss_core_root(extract_root: &Path, marker_file: &Path) -> PathBuf {
    // If dwmapi.dll or xinput1_3.dll is in <dir>, <dir> is the Win64/WinGDK root (containing proxy + ue4ss/)
    if marker_file
        .file_name()
        .map(|n| {
            let l = n.to_string_lossy().to_lowercase();
            l == "dwmapi.dll" || l == "xinput1_3.dll"
        })
        .unwrap_or(false)
    {
        return marker_file.parent().unwrap_or(extract_root).to_path_buf();
    }
    // If UE4SS.dll is inside ue4ss/, step up one level if ue4ss/ exists
    if let Some(parent) = marker_file.parent() {
        if parent
            .file_name()
            .map(|n| n.to_string_lossy().eq_ignore_ascii_case("ue4ss"))
            .unwrap_or(false)
        {
            return parent.parent().unwrap_or(extract_root).to_path_buf();
        }
        return parent.to_path_buf();
    }
    extract_root.to_path_buf()
}

pub fn commit_install(req: &InstallModRequest, staging_root: &Path) -> AppResult<ModRecord> {
    let record = prepare_install(req, staging_root)?;
    let _ = std::fs::remove_dir_all(&req.temp_extract_dir);
    Ok(record)
}

pub(crate) fn prepare_install(
    req: &InstallModRequest,
    staging_root: &Path,
) -> AppResult<ModRecord> {
    prepare_install_with_progress(req, staging_root, "", |_| {})
}

pub(crate) fn prepare_install_with_progress<F>(
    req: &InstallModRequest,
    staging_root: &Path,
    provider: &str,
    mut on_progress: F,
) -> AppResult<ModRecord>
where
    F: FnMut(crate::nexus::DownloadProgressEvent),
{
    let mod_id = Uuid::new_v4().to_string();
    let mods_dir = staging_root.join("mods");
    std::fs::create_dir_all(&mods_dir)?;
    let pending = tempfile::Builder::new()
        .prefix(&mod_id)
        .rand_bytes(0)
        .tempdir_in(&mods_dir)?;
    let dest_dir = pending.path().to_owned();

    let mut effective_lane = req.lane;
    let mut effective_folder = sanitize_folder_name(&req.folder_name);
    let mut fomod_choices_json = req
        .fomod_selection
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;

    if let (Some(ref cfg), Some(ref sel)) = (&req.fomod_config, &req.fomod_selection) {
        let fomod_tmp = Path::new(&req.temp_extract_dir).join(format!("__fomod_resolved_{mod_id}"));
        apply_fomod_to_dir(cfg, sel, &fomod_tmp)?;
        let (detected_lane, _, content_root, detected_folder, _) =
            classify_directory(&fomod_tmp, &req.name);
        // Respect user lane if explicitly chosen, else use classified FOMOD result
        if req.lane == ModLane::LooseConfig {
            effective_lane = detected_lane;
        }
        if effective_folder.is_empty() {
            effective_folder = detected_folder;
        }
        let resolved_root =
            unwrap_redundant_mod_dir(&content_root, &effective_folder, effective_lane);
        copy_dir_recursive_with_progress(
            &resolved_root,
            &dest_dir,
            &req.name,
            provider,
            &mut on_progress,
        )?;
        fomod_choices_json = Some(serde_json::to_string(sel)?);
    } else {
        let raw_src = Path::new(&req.content_root);
        if !raw_src.exists() {
            return Err(AppError::NotFound(format!(
                "Extracted content folder missing: {}",
                req.content_root
            )));
        }
        let src_buf = unwrap_redundant_mod_dir(raw_src, &effective_folder, effective_lane);
        let src = src_buf.as_path();
        if copy_dir_recursive_with_progress(src, &dest_dir, &req.name, provider, &mut on_progress)?
            == 0
        {
            return Err(AppError::Archive(
                "The selected mod folder is empty.".into(),
            ));
        }
        // Wrapped packages may place ID.txt or dragonwilds-sync.json next to the game/mod folder.
        let wrapper = Path::new(&req.temp_extract_dir);
        if src != wrapper {
            let has_dest_id = std::fs::read_dir(&dest_dir)
                .ok()
                .into_iter()
                .flatten()
                .flatten()
                .any(|e| {
                    e.file_type().is_ok_and(|t| t.is_file())
                        && e.file_name().eq_ignore_ascii_case("ID.txt")
                });
            if !has_dest_id {
                if let Some(wrapper_id) = std::fs::read_dir(wrapper)
                    .ok()
                    .into_iter()
                    .flatten()
                    .flatten()
                    .find(|e| {
                        e.file_type().is_ok_and(|t| t.is_file())
                            && e.file_name().eq_ignore_ascii_case("ID.txt")
                    })
                    .map(|e| e.path())
                {
                    if crate::mod_identity::read(wrapper).is_some() {
                        std::fs::copy(&wrapper_id, dest_dir.join("ID.txt"))?;
                    }
                }
            }
            let wrapper_sync = wrapper.join(crate::sync_manifest::FILE);
            let dest_sync = dest_dir.join(crate::sync_manifest::FILE);
            if !dest_sync.exists()
                && wrapper_sync.is_file()
                && !wrapper_sync
                    .symlink_metadata()
                    .map(|m| m.file_type().is_symlink())
                    .unwrap_or(true)
                && crate::sync_manifest::read_from_dir(wrapper).is_some()
            {
                std::fs::copy(&wrapper_sync, &dest_sync)?;
            }
        }
    }

    // If installing UE4SS Core and the archive placed `UE4SS_Signatures/` or `CustomGameConfigs/`
    // at top-level instead of under `ue4ss/`, normalize into `ue4ss/` so UE4SS v3 always finds them!
    if effective_lane == ModLane::Ue4ssCore {
        for sub_name in ["UE4SS_Signatures", "CustomGameConfigs"] {
            let flat_dir = dest_dir.join(sub_name);
            let nested_dir = dest_dir.join("ue4ss").join(sub_name);
            if flat_dir.is_dir() && !nested_dir.exists() {
                std::fs::create_dir_all(dest_dir.join("ue4ss"))?;
                if std::fs::rename(&flat_dir, &nested_dir).is_err() {
                    copy_dir_recursive(&flat_dir, &nested_dir)?;
                    let _ = std::fs::remove_dir_all(&flat_dir);
                }
            }
        }
    }

    let (auto_variant, has_sigs, is_sigs_pack) = if effective_lane == ModLane::Ue4ssCore {
        detect_ue4ss_variant_and_sigs(&dest_dir, req.archive_name.as_deref().unwrap_or(&req.name))
    } else {
        (None, false, false)
    };
    let requested_variant = req
        .store_variant
        .as_deref()
        .filter(|s| matches!(*s, "win64" | "wingdk"));
    if effective_lane == ModLane::Ue4ssCore {
        if has_sigs && requested_variant.is_none() && auto_variant.is_none() {
            return Err(AppError::Archive(
                "Choose Win64 or WinGDK for these UE4SS signatures.".into(),
            ));
        }
        if requested_variant.is_some()
            && auto_variant.is_some()
            && requested_variant != auto_variant.as_deref()
        {
            return Err(AppError::Archive(
                "This UE4SS package is marked for a different platform.".into(),
            ));
        }
    }
    let effective_variant = requested_variant.map(str::to_owned).or(auto_variant);

    let nexus_url = req
        .nexus_mod_id
        .filter(|id| *id > 0)
        .map(|id| format!("https://www.nexusmods.com/runescapedragonwilds/mods/{id}"));
    let endorse_status = if nexus_url.is_some() {
        EndorseStatus::Unendorsed
    } else {
        EndorseStatus::Unknown
    };

    // Stamp Vortex/MO2-style per-mod file ownership manifest so subsequent updates
    // know which files this archive originally shipped (safe obsolete-file pruning).
    if matches!(
        effective_lane,
        ModLane::Ue4ssMod | ModLane::RuneschemaMod
    ) {
        let _ = crate::install_manifest::write_manifest_for_dir(&dest_dir);
    }

    let _ = pending.keep();
    Ok(ModRecord {
        id: mod_id,
        name: req.name.trim().to_string(),
        folder_name: effective_folder,
        version: if req.version.trim().is_empty() {
            "1.0.0".into()
        } else {
            req.version.trim().to_string()
        },
        author: req.author.trim().to_string(),
        lane: effective_lane,
        is_master: req.is_master,
        staging_path: dest_dir.to_string_lossy().to_string(),
        archive_name: req.archive_name.clone(),
        nexus_mod_id: req.nexus_mod_id,
        nexus_file_id: req.nexus_file_id,
        nexus_url,
        endorse_status,
        launched_with_mod: false,
        fomod_choices_json,
        tags: {
            let mut t = Vec::new();
            if req.is_master {
                t.push("Master".into());
            }
            if req.fomod_selection.is_some() {
                t.push("FOMOD".into());
            }
            if effective_lane == ModLane::VanillaPak
                && Path::new(&req.content_root)
                    .strip_prefix(Path::new(&req.temp_extract_dir))
                    .ok()
                    .is_some_and(|rel| {
                        rel.components()
                            .any(|c| c.as_os_str().eq_ignore_ascii_case("LogicMods"))
                    })
            {
                t.push("LogicMods".into());
            }
            if effective_lane == ModLane::RuneschemaMod
                && WalkDir::new(&dest_dir)
                    .max_depth(3)
                    .into_iter()
                    .flatten()
                    .any(|e| {
                        e.file_type().is_file()
                            && e.path()
                                .extension()
                                .is_some_and(|ext| ext.eq_ignore_ascii_case("pak"))
                            && e.path()
                                .strip_prefix(&dest_dir)
                                .ok()
                                .is_some_and(|rel| {
                                    rel.components()
                                        .any(|c| c.as_os_str().eq_ignore_ascii_case("LogicMods"))
                                })
                    })
            {
                t.push("RuneSchema LogicMods".into());
            }
            if effective_lane == ModLane::Ue4ssCore {
                t.push("UE4SS".into());
                if has_sigs {
                    t.push("Signatures".into());
                }
                if is_sigs_pack {
                    t.push("SigPack".into());
                }
                if let Some(ref v) = effective_variant {
                    if v == "wingdk" {
                        t.push("WinGDK".into());
                        t.push("GamePass".into());
                    } else if v == "win64" {
                        t.push("Win64".into());
                    }
                }
            }
            t
        },
        installed_at: Utc::now().to_rfc3339(),
    })
}

pub fn clean_mod_display_name(stem: &str) -> String {
    // Strip trailing Nexus "-123-1-0-1700000000" suffix if present
    let re = regex::Regex::new(r"-\d+-[\dA-Za-z._-]+-\d{9,}$").unwrap();
    let stripped = re.replace(stem, "");
    stripped.replace('_', " ").trim().to_string()
}

pub fn infer_nexus_mod_id_from_filename(stem: &str) -> Option<i64> {
    let re = regex::Regex::new(r"-(\d+)-[\dA-Za-z._-]+-\d{9,}$").ok()?;
    re.captures(stem)?.get(1)?.as_str().parse::<i64>().ok()
}

pub fn sanitize_folder_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "CustomMod".into()
    } else {
        trimmed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;

    #[test]
    fn schema_plugins_and_settings_are_not_load_order_entries(){
        let tmp=tempdir().unwrap();
        let dir=tmp.path().join("ue4ss/Mods/RuneSchema");
        for name in ["dlls/plugins/RSSaves/scripts/main.lua","dlls/plugins/RSNetworking/paks/P.pak","Helpy/plugins/Tools/items/example.json","settings/settings.jsonc"]{
            let path=dir.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path,"{}").unwrap();
        }
        let standalone=layout::detect(tmp.path(),"Plugin");
        assert!(standalone.iter().all(|c|c.lane==ModLane::LooseConfig));
        for name in ["MoDs/Actual/items/one.json","MoDs/Actual/scripts/main.lua","MoDs/Actual/paks/Second.pak"]{
            let path=dir.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path,"{}").unwrap();
        }
        let found=layout::detect(tmp.path(),"Bundle");
        assert_eq!(found.len(),1);
        assert_eq!(found[0].lane,ModLane::RuneschemaMod);
        assert_eq!(found[0].folder,"Actual");
    }

    #[test]
    fn provider_wrappers_keep_data_folders_and_do_not_promote_random_json() {
        let tmp = tempdir().unwrap();
        let dir = tmp.path().join("downloads/curseforge");
        std::fs::create_dir_all(&dir).unwrap();
        let input = dir.join("Frost-1.2.3.zip");
        let mut zip = zip::ZipWriter::new(File::create(&input).unwrap());
        for (name, data) in [
            ("README.txt", "install"),
            (
                "RSDragonwilds/Binaries/Win64/ue4ss/Mods/RuneSchema/mods/Frost/items/a.jsonc",
                "{}",
            ),
            (
                "RSDragonwilds/Binaries/Win64/ue4ss/Mods/RuneSchema/mods/Frost/ID.txt",
                "ModID: Frost\nProvider: CurseForge\nProjectID: 5544",
            ),
            (
                "RSDragonwilds/Binaries/Win64/ue4ss/Mods/RuneSchema/mods/runeschema.txt",
                "Frost : 1",
            ),
        ] {
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(data.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        let report = inspect_archive(
            &input,
            &tmp.path().join("tmp_extract"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(report.suggested_lane, ModLane::RuneschemaMod);
        assert_eq!(report.suggested_folder_name, "Frost");
        assert_eq!(report.version, "1.2.3");
        assert_eq!(report.nexus_mod_id, None);
        assert!(!report.needs_confirmation);
        assert!(Path::new(&report.content_root)
            .join("items/a.jsonc")
            .is_file());
        let dir = tmp.path().join("mystery");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("settings.json"), "{}").unwrap();
        let (lane, _, _, _, unsure) = classify_directory(&dir, "unrelated");
        assert!(unsure && lane == ModLane::LooseConfig);
        std::fs::create_dir_all(dir.join("Town/items")).unwrap();
        std::fs::write(dir.join("Town/items/data.json"), "{}").unwrap();
        let (lane, _, _, name, unsure) = classify_directory(&dir, "Town");
        assert!(!unsure && lane == ModLane::RuneschemaMod && name == "Town");
    }

    #[test]
    fn fomod_reclassifies_only_the_selected_runtime_and_preserves_source() {
        let tmp = tempdir().unwrap();
        let input = tmp.path().join("Choices_FOMOD.zip");
        let xml = r#"<config><moduleName>Choices</moduleName>
            <installSteps><installStep name="Choose"><optionalFileGroups><group name="Format" type="SelectExactlyOne"><plugins>
            <plugin name="Lua"><files><folder source="lua" destination="Mods/Hill"/></files></plugin>
            <plugin name="RuneSchema"><files><folder source="schema" destination="RuneSchema/mods/Valley"/></files></plugin>
            </plugins></group></optionalFileGroups></installStep></installSteps></config>"#;
        let mut zip = zip::ZipWriter::new(File::create(&input).unwrap());
        for (name, data) in [
            ("bundle/Fomod/ModuleConfig.xml", xml),
            ("bundle/lua/Scripts/main.lua", "-- test"),
            ("bundle/schema/items/data.json", "{}"),
        ] {
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(data.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        let source = inspect_archive(
            &input,
            &tmp.path().join("tmp_extract"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        for (choice, lane, folder) in [
            (0, ModLane::Ue4ssMod, "Hill"),
            (1, ModLane::RuneschemaMod, "Valley"),
        ] {
            let selection = FomodSelection {
                selected: [(0, [(0, vec![choice])].into_iter().collect())]
                    .into_iter()
                    .collect(),
            };
            let result = resolve_selection(tmp.path(), &source, &selection).unwrap();
            assert_eq!(result.suggested_lane, lane);
            assert_eq!(result.suggested_folder_name, folder);
            assert_eq!(result.payloads.len(), 1);
            assert!(!result.has_fomod && !result.suggest_master);
        }
    }

    #[test]
    fn classifies_ue4ss_runeschema_and_pak_mods() {
        let tmp = tempdir().unwrap();

        // UE4SS Mod
        let ue_dir = tmp.path().join("ue_mod");
        std::fs::create_dir_all(ue_dir.join("BetterCarry/Scripts")).unwrap();
        std::fs::write(ue_dir.join("BetterCarry/Scripts/main.lua"), "print('hi')").unwrap();
        let (lane, is_master, _, folder, _) =
            classify_directory(&ue_dir, "BetterCarry-42-1-0-1710000000");
        assert_eq!(lane, ModLane::Ue4ssMod);
        assert!(!is_master);
        assert_eq!(folder, "BetterCarry");

        // RuneSchema Core
        let rs_dir = tmp.path().join("rs_core");
        std::fs::create_dir_all(rs_dir.join("RuneSchema/mods")).unwrap();
        std::fs::write(rs_dir.join("RuneSchema/mods/runeschema.txt"), "").unwrap();
        let (lane, is_master, _, folder, _) = classify_directory(&rs_dir, "RuneSchema");
        assert_eq!(lane, ModLane::RuneschemaCore);
        assert!(is_master);
        assert_eq!(folder, "RuneSchema");

        // Vanilla Pak
        let pak_dir = tmp.path().join("pak_mod");
        std::fs::create_dir_all(pak_dir.join("Content/Paks/~mods")).unwrap();
        std::fs::write(
            pak_dir.join("Content/Paks/~mods/BiggerStacks_P.pak"),
            b"PAK",
        )
        .unwrap();
        let (lane, is_master, _, _, _) = classify_directory(&pak_dir, "BiggerStacks");
        assert_eq!(lane, ModLane::VanillaPak);
        assert!(!is_master);
    }

    #[test]
    fn wrapped_mod_preview_shows_the_runtime_instead_of_its_example() {
        let tmp = tempdir().unwrap();
        let downloads = tmp.path().join("downloads/curseforge");
        std::fs::create_dir_all(&downloads).unwrap();
        let zip_path = downloads.join(format!("{}-ModMenu-2.0.3.zip", Uuid::new_v4()));
        let mut writer = zip::ZipWriter::new(File::create(&zip_path).unwrap());
        for script in ["example/Sample/Scripts/main.lua", "Scripts/main.lua"] {
            writer
                .start_file(
                    format!("RSDragonwilds/Binaries/Win64/ue4ss/Mods/ModMenu/{script}"),
                    zip::write::SimpleFileOptions::default(),
                )
                .unwrap();
            writer.write_all(b"-- fixture").unwrap();
        }
        writer.finish().unwrap();
        let inspection =
            inspect_archive(&zip_path, tmp.path(), None, None, None, None, None).unwrap();
        assert_eq!(inspection.suggested_folder_name, "ModMenu");
        assert_eq!(inspection.suggested_name, "ModMenu");
        assert_eq!(inspection.archive_name, "ModMenu-2.0.3.zip");
        assert_eq!(inspection.version, "2.0.3");
        assert_eq!(inspection.nexus_mod_id, None);
        assert_eq!(inspection.suggested_lane, ModLane::Ue4ssMod);
        assert!(inspection
            .detected_files_preview
            .iter()
            .any(|file| Path::new(file) == Path::new("Scripts/main.lua")));
    }

    #[test]
    fn extracts_zip_and_infers_nexus_id() {
        let tmp = tempdir().unwrap();
        let zip_path = tmp.path().join("CoolMod-77-1-2-1715000000.zip");
        {
            let f = File::create(&zip_path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("CoolMod/Scripts/main.lua", opts).unwrap();
            zw.write_all(b"print('cool')").unwrap();
            zw.finish().unwrap();
        }
        let insp = inspect_archive(
            &zip_path,
            &tmp.path().join("tmp"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(insp.suggested_lane, ModLane::Ue4ssMod);
        assert_eq!(insp.nexus_mod_id, Some(77));
        assert_eq!(insp.suggested_name, "CoolMod");
    }

    #[test]
    fn reads_id_metadata_from_a_wrapped_archive() {
        let root = tempdir().unwrap();
        let archive = root.path().join("archive-77-1-2-1715000000.zip");
        let mut zip = zip::ZipWriter::new(File::create(&archive).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file("Example/Scripts/main.lua", options).unwrap();
        zip.write_all(b"print('fixture')").unwrap();
        zip.start_file("Example/id.TXT", options).unwrap();
        zip.write_all(b"ModId: Example\nName: ID Card Name\nVersion: 2.1\nAuthor: Mod team\nProvider: CurseForge\nProjectID: 42").unwrap();
        zip.finish().unwrap();

        let report = inspect_archive(
            &archive,
            &root.path().join("extract"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(report.suggested_name, "ID Card Name");
        assert_eq!(report.version, "2.1");
        assert_eq!(report.author, "Mod team");
        assert_eq!(report.nexus_mod_id, None);
        assert_eq!(report.identity.unwrap().project_id, Some(42));
    }

    #[test]
    fn classifies_gamepass_ue4ss_signatures_pack_and_normalizes_layout() {
        let tmp = tempdir().unwrap();
        let sig_zip = tmp.path().join("Dragonwilds_GamePass_UE4SS_Signatures.zip");
        {
            let f = File::create(&sig_zip).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("UE4SS_Signatures/FName_Constructor.lua", opts)
                .unwrap();
            zw.write_all(b"function Register() return '48 89' end")
                .unwrap();
            zw.start_file("UE4SS_Signatures/GUObjectArray.lua", opts)
                .unwrap();
            zw.write_all(b"function Register() return '48 8B' end")
                .unwrap();
            zw.finish().unwrap();
        }
        let insp = inspect_archive(
            &sig_zip,
            &tmp.path().join("tmp"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(insp.suggested_lane, ModLane::Ue4ssCore);
        assert!(insp.suggest_master);
        assert!(insp.has_ue4ss_signatures);
        assert!(insp.is_signatures_pack);
        assert_eq!(insp.detected_store_variant.as_deref(), Some("wingdk"));

        let staging = tmp.path().join("staging");
        let rec = commit_install(
            &InstallModRequest {
                session_id: insp.session_id,
                temp_extract_dir: insp.temp_extract_dir,
                content_root: insp.content_root,
                name: insp.suggested_name,
                folder_name: insp.suggested_folder_name,
                version: insp.version,
                author: insp.author,
                lane: insp.suggested_lane,
                is_master: insp.suggest_master,
                archive_name: Some(insp.archive_name),
                nexus_mod_id: None,
                nexus_file_id: None,
                profile_id: None,
                fomod_config: None,
                fomod_selection: None,
                store_variant: insp.detected_store_variant,
                keep_extract: false,
            },
            &staging,
        )
        .unwrap();
        // Flat UE4SS_Signatures/ must be normalized under ue4ss/UE4SS_Signatures/
        assert!(Path::new(&rec.staging_path)
            .join("ue4ss/UE4SS_Signatures/FName_Constructor.lua")
            .is_file());
        assert!(rec.tags.iter().any(|t| t == "WinGDK"));
        assert!(rec.tags.iter().any(|t| t == "Signatures"));
    }

    #[test]
    fn wrapped_mod_with_root_readme_or_license_without_id_txt_installs_cleanly() {
        let tmp = tempdir().unwrap();
        let mod_zip = tmp.path().join("DesertSands_0.2.2.zip");
        {
            let f = File::create(&mod_zip).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            // Root README / license makes mod_identity::read(wrapper) return Some(...) without ID.txt existing!
            zw.start_file("README.txt", opts).unwrap();
            zw.write_all(b"Author: DotingDavid\nEnjoy Desert Sands!\n")
                .unwrap();
            zw.start_file("DesertSands/mod.json", opts).unwrap();
            zw.write_all(
                br#"{"id":"DesertSands","name":"Desert Sands","version":"0.2.2","author":"DotingDavid"}"#,
            )
            .unwrap();
            zw.start_file("DesertSands/buildings/20-pieces.jsonc", opts)
                .unwrap();
            zw.write_all(b"{}").unwrap();
            zw.start_file("DesertSands/paks/DesertSands/DesertSands.pak", opts)
                .unwrap();
            zw.write_all(b"FAKEPAK").unwrap();
            zw.finish().unwrap();
        }
        let insp = inspect_archive(
            &mod_zip,
            &tmp.path().join("tmp"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(insp.suggested_lane, ModLane::RuneschemaMod);
        assert_eq!(insp.suggested_folder_name, "DesertSands");

        let staging = tmp.path().join("staging");
        let rec = prepare_install(
            &InstallModRequest {
                session_id: insp.session_id,
                temp_extract_dir: insp.temp_extract_dir,
                content_root: insp.content_root,
                name: insp.suggested_name,
                folder_name: insp.suggested_folder_name,
                version: insp.version,
                author: insp.author,
                lane: insp.suggested_lane,
                is_master: false,
                archive_name: Some(insp.archive_name),
                nexus_mod_id: Some(1100),
                nexus_file_id: None,
                profile_id: None,
                fomod_config: None,
                fomod_selection: None,
                store_variant: None,
                keep_extract: false,
            },
            &staging,
        )
        .unwrap();
        assert!(Path::new(&rec.staging_path).join("mod.json").is_file());
        assert!(Path::new(&rec.staging_path)
            .join("buildings/20-pieces.jsonc")
            .is_file());
    }

    #[test]
    fn extracts_disguised_zip_trailing_spaces_and_tags_logic_mods() {
        let tmp = tempdir().unwrap();
        // Create a real ZIP but give it a wrong/missing extension (.dat) and trailing spaces in folder names.
        let disguised = tmp.path().join("MyLogicMod.dat");
        {
            let f = File::create(&disguised).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("Content/Paks/LogicMods /MyLogicMod.pak", opts)
                .unwrap();
            zw.write_all(b"LOGICPAK").unwrap();
            zw.finish().unwrap();
        }
        let insp = inspect_archive(
            &disguised,
            &tmp.path().join("tmp"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(insp.suggested_lane, ModLane::VanillaPak);
        let staging = tmp.path().join("staging");
        let rec = prepare_install(
            &InstallModRequest {
                session_id: insp.session_id,
                temp_extract_dir: insp.temp_extract_dir,
                content_root: insp.content_root,
                name: insp.suggested_name,
                folder_name: insp.suggested_folder_name,
                version: insp.version,
                author: insp.author,
                lane: insp.suggested_lane,
                is_master: false,
                archive_name: Some(insp.archive_name),
                nexus_mod_id: None,
                nexus_file_id: None,
                profile_id: None,
                fomod_config: None,
                fomod_selection: None,
                store_variant: None,
                keep_extract: false,
            },
            &staging,
        )
        .unwrap();
        assert!(rec.tags.iter().any(|t| t == "LogicMods"));
        assert!(Path::new(&rec.staging_path)
            .join("MyLogicMod.pak")
            .is_file());
    }

    #[test]
    fn runeschema_logicmods_uses_runeschema_loader_not_vanilla_pak() {
        let tmp = tempdir().unwrap();
        let mod_zip = tmp.path().join("MySchemaLogic_1.0.0.zip");
        {
            let f = File::create(&mod_zip).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("MySchemaLogic/mod.json", opts).unwrap();
            zw.write_all(
                br#"{"id":"MySchemaLogic","name":"My Schema Logic","version":"1.0.0","author":"Tester"}"#,
            )
            .unwrap();
            zw.start_file("MySchemaLogic/LogicMods/MySchemaLogic.pak", opts)
                .unwrap();
            zw.write_all(b"RSLOGICPAK").unwrap();
            zw.finish().unwrap();
        }
        let insp = inspect_archive(
            &mod_zip,
            &tmp.path().join("tmp"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(insp.suggested_lane, ModLane::RuneschemaMod);
        assert_eq!(insp.suggested_folder_name, "MySchemaLogic");

        let staging = tmp.path().join("staging");
        let rec = prepare_install(
            &InstallModRequest {
                session_id: insp.session_id,
                temp_extract_dir: insp.temp_extract_dir,
                content_root: insp.content_root,
                name: insp.suggested_name,
                folder_name: insp.suggested_folder_name,
                version: insp.version,
                author: insp.author,
                lane: insp.suggested_lane,
                is_master: false,
                archive_name: Some(insp.archive_name),
                nexus_mod_id: None,
                nexus_file_id: None,
                profile_id: None,
                fomod_config: None,
                fomod_selection: None,
                store_variant: None,
                keep_extract: false,
            },
            &staging,
        )
        .unwrap();
        assert_eq!(rec.lane, ModLane::RuneschemaMod);
        assert!(rec.tags.iter().any(|t| t == "RuneSchema LogicMods"));
        assert!(!rec.tags.iter().any(|t| t == "LogicMods"));
        assert!(Path::new(&rec.staging_path)
            .join("LogicMods/MySchemaLogic.pak")
            .is_file());
    }

    #[test]
    fn mounts_mod_named_like_data_dir_never_double_nests() {
        let tmp = tempdir().unwrap();

        // Case 1: Archive containing `Mounts/` with UTF-8 BOM mod.json, sibling data dirs
        // (`mounts/`, `buildings/`, `recipes/`, `spawns/`, `paks/`), and an alphabetically earlier JSON.
        let mounts_zip = tmp.path().join("Mounts-1.2.0.zip");
        {
            let f = File::create(&mounts_zip).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("Mounts/a_extra.json", opts).unwrap();
            zw.write_all(br#"{"enabled":true}"#).unwrap();
            zw.start_file("Mounts/mod.json", opts).unwrap();
            // Include UTF-8 BOM to verify BOM-prefixed mod.json is handled cleanly too
            zw.write_all(b"\xEF\xBB\xBF{\"id\":\"Mounts\",\"name\":\"Mounts\",\"version\":\"1.2.0\"}")
                .unwrap();
            zw.start_file("Mounts/mounts/horse.json", opts).unwrap();
            zw.write_all(br#"{"id":"horse"}"#).unwrap();
            zw.start_file("Mounts/recipes/saddle.json", opts).unwrap();
            zw.write_all(br#"{"id":"saddle"}"#).unwrap();
            zw.start_file("Mounts/license-jonesing4space.txt", opts)
                .unwrap();
            zw.write_all(b"Jonesing4Space").unwrap();
            zw.finish().unwrap();
        }
        let insp = inspect_archive(
            &mounts_zip,
            &tmp.path().join("tmp1"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(insp.suggested_lane, ModLane::RuneschemaMod);
        assert_eq!(insp.suggested_folder_name, "Mounts");
        let rec = prepare_install(
            &InstallModRequest {
                session_id: insp.session_id,
                temp_extract_dir: insp.temp_extract_dir,
                content_root: insp.content_root,
                name: insp.suggested_name,
                folder_name: insp.suggested_folder_name,
                version: insp.version,
                author: insp.author,
                lane: insp.suggested_lane,
                is_master: false,
                archive_name: Some(insp.archive_name),
                nexus_mod_id: None,
                nexus_file_id: None,
                profile_id: None,
                fomod_config: None,
                fomod_selection: None,
                store_variant: None,
                keep_extract: false,
            },
            &tmp.path().join("staging1"),
        )
        .unwrap();
        let staged = Path::new(&rec.staging_path);
        assert!(staged.join("mod.json").is_file(), "mod.json must sit at root, not Mounts/Mounts/mod.json");
        assert!(staged.join("mounts/horse.json").is_file());
        assert!(staged.join("recipes/saddle.json").is_file());
        assert!(!staged.join("Mounts/mod.json").exists());

        // Case 2: Accidentally double-wrapped `Mounts/Mounts/mod.json` archive must unwrap cleanly.
        let double_zip = tmp.path().join("Mounts-Double-1.3.0.zip");
        {
            let f = File::create(&double_zip).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("Mounts/Mounts/mod.json", opts).unwrap();
            zw.write_all(br#"{"id":"Mounts","version":"1.3.0"}"#).unwrap();
            zw.start_file("Mounts/Mounts/mounts/cow.json", opts).unwrap();
            zw.write_all(br#"{"id":"cow"}"#).unwrap();
            zw.start_file("Mounts/Mounts/recipes/bridle.json", opts)
                .unwrap();
            zw.write_all(br#"{"id":"bridle"}"#).unwrap();
            zw.finish().unwrap();
        }
        let insp2 = inspect_archive(
            &double_zip,
            &tmp.path().join("tmp2"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(insp2.suggested_lane, ModLane::RuneschemaMod);
        assert_eq!(insp2.suggested_folder_name, "Mounts");
        let rec2 = prepare_install(
            &InstallModRequest {
                session_id: insp2.session_id,
                temp_extract_dir: insp2.temp_extract_dir,
                content_root: insp2.content_root,
                name: insp2.suggested_name,
                folder_name: insp2.suggested_folder_name,
                version: insp2.version,
                author: insp2.author,
                lane: insp2.suggested_lane,
                is_master: false,
                archive_name: Some(insp2.archive_name),
                nexus_mod_id: None,
                nexus_file_id: None,
                profile_id: None,
                fomod_config: None,
                fomod_selection: None,
                store_variant: None,
                keep_extract: false,
            },
            &tmp.path().join("staging2"),
        )
        .unwrap();
        let staged2 = Path::new(&rec2.staging_path);
        assert!(staged2.join("mod.json").is_file());
        assert!(staged2.join("mounts/cow.json").is_file());
        assert!(!staged2.join("Mounts/mod.json").exists());

        // Case 3: Mod named `Recipes` whose ONLY folder is the real `recipes/` data dir must NOT unwrap `recipes/`.
        let recipes_zip = tmp.path().join("Recipes-1.0.0.zip");
        {
            let f = File::create(&recipes_zip).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("Recipes/recipes/my_soup.json", opts).unwrap();
            zw.write_all(br#"{"id":"soup"}"#).unwrap();
            zw.finish().unwrap();
        }
        let insp3 = inspect_archive(
            &recipes_zip,
            &tmp.path().join("tmp3"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(insp3.suggested_lane, ModLane::RuneschemaMod);
        assert_eq!(insp3.suggested_folder_name, "Recipes");
        let rec3 = prepare_install(
            &InstallModRequest {
                session_id: insp3.session_id,
                temp_extract_dir: insp3.temp_extract_dir,
                content_root: insp3.content_root,
                name: insp3.suggested_name,
                folder_name: insp3.suggested_folder_name,
                version: insp3.version,
                author: insp3.author,
                lane: insp3.suggested_lane,
                is_master: false,
                archive_name: Some(insp3.archive_name),
                nexus_mod_id: None,
                nexus_file_id: None,
                profile_id: None,
                fomod_config: None,
                fomod_selection: None,
                store_variant: None,
                keep_extract: false,
            },
            &tmp.path().join("staging3"),
        )
        .unwrap();
        let staged3 = Path::new(&rec3.staging_path);
        assert!(staged3.join("recipes/my_soup.json").is_file());
        assert!(!staged3.join("my_soup.json").exists());
    }
}
