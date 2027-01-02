#[cfg(windows)]
pub mod recorder;
#[cfg(windows)]
pub mod session;
use crate::{AppError, AppResult, AppState};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Emitter, Manager, State,
};

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    since: Option<u64>,
    source: Option<PathBuf>,
    drive: Option<PathBuf>,
    pictures: Option<PathBuf>,
    videos: Option<PathBuf>,
    #[serde(default)]
    hud: bool,
    #[serde(default)]
    game_capture: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSettings {
    directory: PathBuf,
    preferences: Preferences,
    discord: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Capture {
    name: String,
    path: PathBuf,
    video: bool,
    modified: u64,
    bytes: u64,
}

fn seconds(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn directory(state: &AppState) -> PathBuf {
    let mut base = state.data_dir.clone();
    #[cfg(windows)]
    if base
        .to_string_lossy()
        .to_ascii_lowercase()
        .starts_with("c:")
    {
        if let Some(drive) = [r"F:\", r"D:\"]
            .iter()
            .map(Path::new)
            .find(|path| path.is_dir())
        {
            base = drive.to_owned();
        }
    }
    base.join("RSDW Launcher").join("Captures")
}

impl Preferences {
    fn folder<'a>(&'a self, default: &'a Path, movie: bool) -> &'a Path {
        let custom = if movie { &self.videos } else { &self.pictures };
        custom.as_deref().unwrap_or(default)
    }
}

fn preferences(state: &AppState) -> AppResult<Preferences> {
    Ok(match state.db.get_setting("captures")? {
        Some(value) => serde_json::from_str(&value)?,
        None => Preferences::default(),
    })
}

fn webhook_entry() -> AppResult<keyring::Entry> {
    keyring::Entry::new("dragonwilds-launcher", "capture_discord_webhook")
        .map_err(|_| AppError::Config("Credential storage is unavailable.".into()))
}

fn valid_webhook(value: &str) -> bool {
    let Some(rest) = value.strip_prefix("https://discord.com/api/webhooks/") else {
        return false;
    };
    let Some((id, token)) = rest.split_once('/') else {
        return false;
    };
    !id.is_empty()
        && id.bytes().all(|b| b.is_ascii_digit())
        && !token.is_empty()
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

#[tauri::command]
pub fn capture_settings(state: State<'_, AppState>) -> AppResult<CaptureSettings> {
    Ok(CaptureSettings {
        directory: directory(&state),
        preferences: preferences(&state)?,
        discord: webhook_entry().is_ok_and(|entry| entry.get_password().is_ok()),
    })
}

#[tauri::command]
pub fn configure_captures(
    app: AppHandle,
    game_capture: Option<bool>,
    state: State<'_, AppState>,
    auto_import: bool,
    source: Option<PathBuf>,
    drive: Option<PathBuf>,
    pictures: Option<PathBuf>,
    videos: Option<PathBuf>,
    hud: bool,
    webhook: Option<String>,
) -> AppResult<CaptureSettings> {
    let old = preferences(&state)?;
    let root = directory(&state);
    for path in [&source, &drive, &pictures, &videos].into_iter().flatten() {
        if !path.is_absolute() || !path.is_dir() {
            return Err(AppError::Config(
                "Choose a separate, available folder.".into(),
            ));
        }
    }
    for target in [
        pictures.as_ref().unwrap_or(&root),
        videos.as_ref().unwrap_or(&root),
    ] {
        if source
            .as_ref()
            .is_some_and(|watch| target.starts_with(watch) || watch.starts_with(target))
            || drive
                .as_ref()
                .is_some_and(|share| share == target || Some(share) == source.as_ref())
        {
            return Err(AppError::Config(
                "Choose separate capture, watch and sharing folders.".into(),
            ));
        }
    }
    if let Some(url) = webhook {
        let entry = webhook_entry()?;
        if url.is_empty() {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(_) => return Err(AppError::Config("Unable to disconnect Discord.".into())),
            }
        } else if valid_webhook(&url) {
            entry
                .set_password(&url)
                .map_err(|_| AppError::Config("Could not store the Discord channel.".into()))?;
        } else {
            return Err(AppError::Config(
                "Paste the channel webhook URL from Discord.".into(),
            ));
        }
    }
    let since = auto_import.then(|| {
        old.since
            .filter(|_| old.source == source)
            .unwrap_or_else(|| seconds(SystemTime::now()))
    });
    let game_capture = game_capture.unwrap_or(old.game_capture);
    #[cfg(windows)]
    recorder::configure(&app,game_capture)?;
    let stored=state.db.set_setting(
        "captures",
        &serde_json::to_string(&Preferences {
            since,
            source,
            drive,
            pictures,
            videos,
            hud,
            game_capture,
        })?,
    );
    if let Err(e)=stored {
        #[cfg(windows)]
        let _=recorder::configure(&app,old.game_capture);
        return Err(e);
    }
    capture_settings(state)
}

fn video(path: &Path) -> Option<bool> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" => Some(false),
        "mp4" | "webm" | "mov" | "m4v" => Some(true),
        _ => None,
    }
}

fn regular(path: &Path) -> bool {
    let Ok(meta) = path.symlink_metadata() else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    meta.is_file()
}

fn library_file(root: &Path, name: &str) -> AppResult<PathBuf> {
    let file = root.join(name);
    if file.parent() != Some(root)
        || name.contains(['/', '\\', ':'])
        || video(&file).is_none()
        || !regular(&file)
    {
        return Err(AppError::Config(
            "Choose a capture from this library.".into(),
        ));
    }
    Ok(file)
}

fn allow_preview(app: &AppHandle, path: &Path) -> AppResult<()> {
    app.asset_protocol_scope()
        .allow_file(path)
        .map_err(|e| AppError::Other(e.to_string()))
}

#[tauri::command]
pub fn list_captures(app: AppHandle, state: State<'_, AppState>) -> AppResult<Vec<Capture>> {
    let root = directory(&state);
    let settings = preferences(&state)?;
    let mut list = Vec::new();
    for movie in [false, true] {
        let folder = settings.folder(&root, movie);
        if !folder.exists() {
            continue;
        }
        for entry in fs::read_dir(folder)? {
            let path = entry?.path();
            let Some(video) = video(&path) else { continue };
            if video != movie || !regular(&path) {
                continue;
            }
            let meta = path.metadata()?;
            allow_preview(&app, &path)?;
            list.push(Capture {
                name: path.file_name().unwrap().to_string_lossy().to_string(),
                video,
                path,
                bytes: meta.len(),
                modified: seconds(meta.modified()?),
            });
        }
    }
    list.sort_by_key(|item| std::cmp::Reverse(item.modified));
    Ok(list)
}

fn media_name(input: &str, extension: &str) -> AppResult<String> {
    let input = input.trim();
    let stem = input
        .rsplit_once('.')
        .filter(|(_, suffix)| suffix.eq_ignore_ascii_case(extension))
        .map_or(input, |(base, _)| base);
    let base = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let reserved = matches!(
        base.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        base.strip_prefix(prefix)
            .is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
    });
    if stem.is_empty()
        || stem.ends_with(['.', ' '])
        || reserved
        || stem.encode_utf16().count() > 120
        || stem
            .chars()
            .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
    {
        return Err(AppError::Config(
            "Use a valid Windows file name of up to 120 characters.".into(),
        ));
    }
    Ok(format!("{stem}.{extension}"))
}

// Reserve the destination before renaming so a collision cannot overwrite another capture.
fn move_to_available(source: &Path, target: &Path) -> AppResult<()> {
    match fs::File::create_new(target) {
        Ok(reservation) => drop(reservation),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(AppError::Config(
                "That name already exists. Choose another name.".into(),
            ));
        }
        Err(e) => return Err(e.into()),
    }
    if let Err(error) = fs::rename(source, target) {
        let _ = fs::remove_file(target);
        return Err(error.into());
    }
    Ok(())
}

#[tauri::command]
pub fn rename_capture(
    state: State<'_, AppState>,
    name: String,
    new_name: String,
) -> AppResult<String> {
    let prefs = preferences(&state)?;
    let base = directory(&state);
    let root = prefs.folder(&base, video(Path::new(&name)) == Some(true));
    let source = library_file(root, &name)?;
    let extension = source
        .extension()
        .and_then(|ext| ext.to_str())
        .ok_or_else(|| AppError::Config("This file has no extension.".into()))?;
    let renamed = media_name(&new_name, extension)?;
    if renamed == name {
        return Ok(name);
    }
    let target = root.join(&renamed);
    // A collected copy may be renamed more than once. Remember the original fingerprint
    // so its source file in a watched folder cannot reappear at the next scan.
    if name.split_once('-').is_some_and(|(prefix, _)| {
        prefix.len() == 16 && prefix.bytes().all(|b| b.is_ascii_hexdigit())
    }) {
        state.db.set_setting(&import_marker(&source), "renamed")?;
    }
    move_to_available(&source, &target)?;
    Ok(renamed)
}

// Keep removed media recoverable beside its original folder, including on cloud drives.
#[tauri::command]
pub fn remove_capture(state: State<'_, AppState>, capture: Capture) -> AppResult<PathBuf> {
    let prefs = preferences(&state)?;
    let base = directory(&state);
    let root = prefs.folder(&base, video(Path::new(&capture.name)) == Some(true));
    move_capture_to_deleted(root, &capture, &state.db)
}

fn move_capture_to_deleted(root: &Path, capture: &Capture, db: &crate::db::Database) -> AppResult<PathBuf> {
    let source = library_file(root, &capture.name)?;
    let metadata = source.metadata()?;
    if source != capture.path || metadata.len() != capture.bytes || seconds(metadata.modified()?) != capture.modified {
        return Err(AppError::Config("This capture has changed. Reopen Captures first.".into()));
    }
    let deleted = root.join("Recently Deleted");
    crate::server_install::guard(root, &deleted)?;
    fs::create_dir_all(&deleted)?;
    let mut target = deleted.join(&capture.name);
    if target.try_exists()? {
        target = deleted.join(format!("{}-{}", uuid::Uuid::new_v4(), capture.name));
    }
    if capture.name.split_once('-').is_some_and(|(prefix, _)| {
        prefix.len() == 16 && prefix.bytes().all(|b| b.is_ascii_hexdigit())
    }) {
        db.set_setting(&import_marker(&source), "removed")?;
    }
    move_to_available(&source, &target)?;
    Ok(target)
}

#[test]
fn removed_captures_are_recoverable_without_overwriting_other_media() {
    let dir = tempfile::tempdir().unwrap();
    let db = crate::db::Database::open_in_memory().unwrap();
    let path = dir.path().join("clip.mp4");
    fs::write(&path, b"clip").unwrap();
    let mut item = Capture { name: "clip.mp4".into(), path: path.clone(), video: true,
        bytes: 99, modified: seconds(path.metadata().unwrap().modified().unwrap()) };
    assert!(move_capture_to_deleted(dir.path(), &item, &db).is_err());
    item.bytes = 4;
    let saved = move_capture_to_deleted(dir.path(), &item, &db).unwrap();
    assert!(!path.exists());
    fs::write(&path, b"next").unwrap();
    item.modified = seconds(path.metadata().unwrap().modified().unwrap());
    let next = move_capture_to_deleted(dir.path(), &item, &db).unwrap();
    assert_ne!(saved, next);
    assert_eq!(fs::read(saved).unwrap(), b"clip");
    assert_eq!(fs::read(next).unwrap(), b"next");
}

fn import_marker(path: &Path) -> String {
    format!("capture-alias:{}", path.display())
}

fn collect_file(source: &Path, root: &Path, db: Option<&crate::db::Database>) -> AppResult<bool> {
    use sha2::{Digest, Sha256};
    if !source.is_absolute()
        || video(source).is_none()
        || !regular(source)
        || source.starts_with(root)
    {
        return Ok(false);
    }
    let before = source.metadata()?;
    let identity = format!(
        "{}:{}:{:?}",
        source.display(),
        before.len(),
        before.modified()?
    );
    let hash = hex::encode(Sha256::digest(identity.as_bytes()));
    let name = source.file_name().unwrap().to_string_lossy();
    let destination = root.join(format!("{}-{name}", &hash[..16]));
    if destination.try_exists()?
        || db
            .map(|db| db.get_setting(&import_marker(&destination)))
            .transpose()?
            .flatten()
            .is_some()
    {
        return Ok(false);
    }
    fs::create_dir_all(root)?;
    let pending = root.join(format!("{}.partial", uuid::Uuid::new_v4()));
    let result = (|| {
        let copied = fs::copy(source, &pending)?;
        let after = source.metadata()?;
        if copied != before.len()
            || after.len() != before.len()
            || before.modified()? != after.modified()?
        {
            return Err(AppError::Other(
                "The clip is still being written. Try again after recording ends.".into(),
            ));
        }
        fs::rename(&pending, &destination)?;
        Ok(true)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&pending);
    }
    result
}

#[tauri::command]
pub async fn import_captures(state: State<'_, AppState>, paths: Vec<PathBuf>) -> AppResult<usize> {
    let root = directory(&state);
    let settings = preferences(&state)?;
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let mut count = 0;
        for path in paths {
            let Some(movie) = video(&path) else { continue };
            if collect_file(&path, settings.folder(&root, movie), Some(&db))? {
                count += 1;
            }
        }
        Ok(count)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

fn capture_sources(custom: Option<PathBuf>) -> Vec<(PathBuf, bool)> {
    let mut sources = Vec::new();
    if let Some(folder) = custom {
        sources.push((folder, false));
    }
    if let Some(local) = dirs::data_local_dir() {
        sources.push((local.join("RSDragonwilds/Saved/Screenshots"), false));
    }
    if let Some(videos) = dirs::video_dir() {
        sources.push((videos.join("Captures"), true));
    }
    #[cfg(windows)]
    if let Ok(key) = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .open_subkey("Software\\Valve\\Steam")
    {
        if let Ok(steam) = key.get_value::<String, _>("SteamPath") {
            if let Ok(accounts) = fs::read_dir(Path::new(&steam).join("userdata")) {
                for account in accounts
                    .flatten()
                    .filter(|item| item.file_type().is_ok_and(|ty| ty.is_dir()))
                {
                    sources.push((account.path().join("760/remote/1374490/screenshots"), false));
                }
            }
        }
    }
    sources
}

fn scan(app: &AppHandle) -> AppResult<usize> {
    let state = app.state::<AppState>();
    let settings = preferences(&state)?;
    let Some(since) = settings.since else {
        return Ok(0);
    };
    let root = directory(&state);
    let mut count = 0;
    for (folder, game_only) in capture_sources(settings.source.clone()) {
        for entry in walkdir::WalkDir::new(folder)
            .follow_root_links(false)
            .max_depth(2)
            .into_iter()
            .flatten()
            .filter(|e| e.file_type().is_file())
        {
            let path = entry.path();
            if video(path).is_none() || path.parent().is_some_and(|p| p.ends_with("thumbnails")) {
                continue;
            }
            if game_only
                && !entry
                    .file_name()
                    .to_string_lossy()
                    .to_ascii_lowercase()
                    .contains("dragonwilds")
            {
                continue;
            }
            let Ok(modified) = path.metadata().and_then(|m| m.modified()) else {
                continue;
            };
            if seconds(modified) >= since
                && seconds(SystemTime::now()) >= seconds(modified) + 10
                && collect_file(
                    path,
                    settings.folder(&root, video(path) == Some(true)),
                    Some(&state.db),
                )?
            {
                count += 1;
            }
        }
    }
    Ok(count)
}

pub fn watch(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut previous_error = String::new();
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            let handle = app.clone();
            match tokio::task::spawn_blocking(move || scan(&handle)).await {
                Ok(Ok(count)) => {
                    previous_error.clear();
                    if count > 0 {
                        let _ = app.emit_to("main", "captures-added", count);
                        if preferences(&app.state::<AppState>()).is_ok_and(|settings| settings.hud)
                        {
                            #[cfg(windows)]
                            recorder::hud(&app,"import",None);
                            #[cfg(not(windows))]
                            crate::companion::capture_notice(&app);
                        }
                    }
                }
                Ok(Err(error)) if previous_error != error.to_string() => {
                    previous_error = error.to_string();
                    let _ = app.emit_to("main", "capture-error", &previous_error);
                }
                _ => {}
            }
        }
    });
}

#[tauri::command]
pub fn capture_background(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
) -> AppResult<PathBuf> {
    let path = library_file(
        preferences(&state)?.folder(&directory(&state), false),
        &name,
    )?;
    if video(&path) != Some(false) {
        return Err(AppError::Config("Choose a screenshot.".into()));
    }
    allow_preview(&app, &path)?;
    Ok(path)
}

#[tauri::command]
pub fn save_capture_edit(state: State<'_, AppState>, request: Request<'_>) -> AppResult<String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::Config("Invalid media.".into()));
    };
    let ext = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if bytes.starts_with(b"\x1a\x45\xdf\xa3") {
        "webm"
    } else if bytes.starts_with(b"GIF89a") || bytes.starts_with(b"GIF87a") {
        "gif"
    } else {
        return Err(AppError::Config("Unsupported media format.".into()));
    };
    let root = preferences(&state)?
        .folder(&directory(&state), ext == "webm")
        .to_owned();
    fs::create_dir_all(&root)?;
    let kind = match ext {
        "webm" => "Clip",
        "gif" => "GIF",
        _ => "Image",
    };
    let timestamp = chrono::Local::now().format("%Y-%m-%d %H-%M-%S");
    let name = match request
        .headers()
        .get("x-capture-name")
        .and_then(|header| header.to_str().ok())
    {
        Some(encoded) => {
            let requested = url::form_urlencoded::parse(encoded.as_bytes())
                .find(|(key, _)| key == "name")
                .ok_or_else(|| AppError::Config("Invalid output name.".into()))?
                .1;
            media_name(&requested, ext)?
        }
        None => format!(
            "{kind} {timestamp}-{}.{ext}",
            &uuid::Uuid::new_v4().simple().to_string()[..8]
        ),
    };
    let pending = root.join(format!("{}.partial", uuid::Uuid::new_v4()));
    let result = fs::write(&pending, bytes)
        .map_err(AppError::from)
        .and_then(|_| move_to_available(&pending, &root.join(&name)));
    if result.is_err() {
        let _ = fs::remove_file(pending);
    }
    result?;
    Ok(name)
}

#[tauri::command]
pub async fn share_capture(
    state: State<'_, AppState>,
    name: String,
    target: String,
) -> AppResult<()> {
    let movie = video(Path::new(&name)) == Some(true);
    let path = library_file(
        preferences(&state)?.folder(&directory(&state), movie),
        &name,
    )?;
    if target == "drive" {
        let folder = preferences(&state)?
            .drive
            .filter(|p| p.is_dir())
            .ok_or_else(|| AppError::Config("Link your Google Drive folder in Settings.".into()))?;
        let destination = folder.join(&name);
        let mut source = tokio::fs::File::open(path).await?;
        let mut file = tokio::fs::File::create_new(&destination).await?;
        if let Err(err) = tokio::io::copy(&mut source, &mut file).await {
            drop(file);
            let _ = tokio::fs::remove_file(destination).await;
            return Err(err.into());
        }
        return Ok(());
    }
    if target != "discord" {
        return Err(AppError::Config("Unknown sharing destination.".into()));
    }
    let url = webhook_entry()?
        .get_password()
        .map_err(|_| AppError::Config("Link a Discord channel in Settings.".into()))?;
    if !valid_webhook(&url) {
        return Err(AppError::Config("Link a valid Discord channel.".into()));
    }
    if path.metadata()?.len() > 10 * 1024 * 1024 {
        return Err(AppError::Config(
            "Trim this file to 10 MiB or less for Discord, or use Google Drive.".into(),
        ));
    }
    let part = reqwest::multipart::Part::bytes(tokio::fs::read(path).await?).file_name(name);
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|_| AppError::Other("Could not initialize Discord sharing.".into()))?;
    let result = client
        .post(url)
        .query(&[("wait", "true")])
        .multipart(reqwest::multipart::Form::new().part("files[0]", part))
        .send()
        .await
        .map_err(|_| {
            AppError::Other("Could not reach Discord. Check the channel before retrying.".into())
        })?;
    if !result.status().is_success() {
        return Err(AppError::Other(format!(
            "Discord rejected the file (HTTP {}). Check the channel and upload size.",
            result.status()
        )));
    }
    Ok(())
}

#[test]
fn named_captures_preserve_extensions_and_do_not_replace_files() {
    for bad in [
        "", "aux", "NUL.abc", "COM1", "bad:", "bad.", "../up", "a/b", "x?",
    ] {
        assert!(media_name(bad, "mp4").is_err());
    }
    assert_eq!(
        media_name("Dragon fight.MP4", "mp4").unwrap(),
        "Dragon fight.mp4"
    );
    assert_eq!(media_name("Résumé", "gif").unwrap(), "Résumé.gif");
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("Clip.mp4");
    let other = dir.path().join("Dragon.mp4");
    fs::write(&source, b"original").unwrap();
    fs::write(&other, b"existing").unwrap();
    assert!(move_to_available(&source, &other).is_err());
    assert_eq!(fs::read(&other).unwrap(), b"existing");
    let dest = dir.path().join("New name.mp4");
    move_to_available(&source, &dest).unwrap();
    assert!(!source.exists());
    assert_eq!(fs::read(dest).unwrap(), b"original");
}

#[test]
fn imports_once_and_only_shares_library_media() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("RSDW Launcher/Captures");
    let input = temp.path().join("World.png");
    fs::write(&input, b"fixture").unwrap();
    assert!(collect_file(&input, &root, None).unwrap());
    assert!(!collect_file(&input, &root, None).unwrap());
    assert_eq!(fs::read(&input).unwrap(), b"fixture");
    assert!(library_file(&root, "../World.png").is_err());
    assert!(valid_webhook(
        "https://discord.com/api/webhooks/100/test_token"
    ));
    assert!(!valid_webhook(
        "https://discord.com.example.org/api/webhooks/100/test_token"
    ));
}
