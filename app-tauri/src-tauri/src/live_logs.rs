//! Help Center follows one source at a time. Only the launcher resolves paths.
pub(crate) mod detect;
use crate::{crash_parser, loader_config, AppError, AppResult, AppState};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::State;
const LIMIT: usize = 128 * 1024;
fn bad(text: &str) -> AppError {
    AppError::Config(text.into())
}

#[derive(Clone)]
enum Source {
    Loader(PathBuf, bool),
    Linked(PathBuf),
    Eos(PathBuf, PathBuf),
    Game(PathBuf),
}

#[derive(Default)]
pub struct Reader(Mutex<std::collections::VecDeque<(String, Source)>>);

fn bin(state: &AppState, server: Option<&str>) -> AppResult<PathBuf> {
    if let Some(id) = server {
        let root = PathBuf::from(state.db.get_server_world(id)?.install_dir);
        if !root.is_absolute() {
            return Err(bad("Install this server first."));
        }
        let game = root.join("RSDragonwilds");
        return Ok((if game.is_dir() { game } else { root }).join("Binaries/Win64"));
    }
    Ok(state.active_installation()?.binaries_dir.into())
}
pub(crate) fn candidates(loader: &Path, rune: bool) -> Vec<PathBuf> {
    if rune {
        let rs = loader.join("Mods/RuneSchema");
        [
            "RuneSchema.log",
            "Logs/RuneSchema.log",
            "logs/RuneSchema.log",
            "runtime.log",
            "logs/runtime.log",
            "runtime/live/RuneSchema.log",
            "runtime/live/runtime.log",
            "RSDiagLog.jsonl",
        ]
        .iter()
        .map(|s| rs.join(s))
        .collect()
    } else {
        let mut paths = vec![loader.join("UE4SS.log")];
        if let Some(parent) = loader.parent() {
            paths.push(parent.join("UE4SS.log"))
        }
        paths
    }
}
fn has_helpy(bin: &Path) -> bool {
    let rs = bin.join("ue4ss/Mods/RuneSchema");
    [
        "Helpy/Helpy.exe",
        "Helpy/Helpy.dll",
        "mods/Helpy/dlls/main.dll",
        "mods/Helpy/Helpy.exe",
        "mods/Helpy/scripts/main.lua",
    ]
    .iter()
    .any(|f| rs.join(f).is_file())
}
fn text_log(p: &Path) -> bool {
    p.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|s| matches!(s.to_ascii_lowercase().as_str(), "txt" | "log" | "jsonl"))
}
fn newest(paths: impl Iterator<Item = PathBuf>) -> Option<PathBuf> {
    paths
        .filter_map(|p| {
            let m = p.symlink_metadata().ok()?;
            if !m.is_file() || !text_log(&p) {
                return None;
            }
            Some((m.modified().ok()?, p))
        })
        .max()
        .map(|(_, p)| p)
}
// Look only in the active game's own folders. Never mix a client's EOS log
// with one of the server instances or the system-wide EOS installer.
pub(crate) fn eos_paths(bin: &Path, logs: &Path) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for dir in [
        logs.to_owned(),
        logs.join("EOS"),
        bin.to_owned(),
        bin.join("ue4ss"),
        bin.join("ue4ss/Mods/SettingsMenu"),
        bin.join("ue4ss/Mods/SettingsMenu/Logs"),
    ] {
        paths.push(dir.join("Eos.log"));
        #[cfg(not(windows))]
        paths.extend([dir.join("EOS.log"), dir.join("eos.log")]);
    }
    paths
}
pub(crate) fn eos_embedded(p: &Path) -> bool {
    p.file_name().is_some_and(|s| {
        s.eq_ignore_ascii_case("RSDragonwilds.log")
            || s.eq_ignore_ascii_case("RSDragonwildsServer.log")
    })
}
pub(crate) fn eos_lines(text: &str) -> String {
    static PATTERN: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = PATTERN.get_or_init(|| {
        regex::Regex::new(r"(?i)\b(?:LogEOS\w*|EOSSDK\w*|EOS_\w+|EOS|EpicOnlineServices)\b")
            .unwrap()
    });
    text.lines()
        .filter(|s| re.is_match(s))
        .collect::<Vec<_>>()
        .join("\n")
}
pub(crate) fn game_logs(logs: &Path) -> [PathBuf; 2] {
    [
        logs.join("RSDragonwildsServer.log"),
        logs.join("RSDragonwilds.log"),
    ]
}
impl Source {
    fn path(&self) -> Option<PathBuf> {
        match self {
            Self::Game(logs) => newest(game_logs(logs).into_iter()),
            Self::Eos(dir, logs) => newest(eos_paths(dir, logs).into_iter())
                .or_else(|| newest(game_logs(logs).into_iter())),
            Self::Loader(loader, rune) => {
                let paths = candidates(loader, *rune);
                // RSDiagLog is auxiliary and can be newer than a live RuneSchema.log.
                newest(
                    paths
                        .iter()
                        .filter(|p| p.extension().is_some_and(|e| e == "log"))
                        .cloned(),
                )
                .or_else(|| {
                    newest(
                        paths
                            .into_iter()
                            .filter(|p| p.extension().is_some_and(|e| e == "jsonl")),
                    )
                })
            }
            Self::Linked(p) if p.is_dir() => newest(
                walkdir::WalkDir::new(p)
                    .max_depth(2)
                    .into_iter()
                    .flatten()
                    .filter(|e| e.file_type().is_file())
                    .map(|e| e.into_path()),
            ),
            Self::Linked(p) => newest(std::iter::once(p.clone())),
        }
    }
}

#[derive(Serialize)]
pub struct Opened {
    token: String,
    helpy: bool,
}
#[tauri::command]
pub async fn open_runtime_log(
    state: State<'_, AppState>,
    reader: State<'_, Reader>,
    kind: String,
    server: Option<String>,
) -> AppResult<Opened> {
    let (source, helpy) = if let Some(id) = kind.strip_prefix("mod:") {
        let sources = if id.starts_with("auto-") {
            detect::detect_mod_logs(state, server).await?
        } else {
            state.db.list_mod_log_sources()?
        };
        let entry = sources
            .into_iter()
            .find(|s| s.id == id)
            .ok_or_else(|| bad("That log is no longer linked."))?;
        let path = PathBuf::from(entry.path);
        if !path.is_absolute() || path.is_file() && !text_log(&path) {
            return Err(bad(
                "Select a text log or a folder. Inspect binary dumps in Crashes & Dumps.",
            ));
        }
        (Source::Linked(path), false)
    } else if kind == "eos" || kind == "game" {
        let dir = bin(&state, server.as_deref())?;
        let logs = if server.is_some() {
            dir.parent()
                .and_then(Path::parent)
                .ok_or_else(|| bad("Missing game directory."))?
                .join("Saved/Logs")
        } else {
            PathBuf::from(state.active_installation()?.logs_dir)
        };
        (
            if kind == "game" {
                Source::Game(logs)
            } else {
                Source::Eos(dir, logs)
            },
            false,
        )
    } else {
        if !matches!(kind.as_str(), "ue4ss" | "runeschema") {
            return Err(bad("Unknown loader."));
        }
        let dir = bin(&state, server.as_deref())?;
        (
            Source::Loader(dir.join("ue4ss"), kind == "runeschema"),
            has_helpy(&dir),
        )
    };
    let token = uuid::Uuid::new_v4().to_string();
    // Concurrent tab opens may finish out of order. Polling belongs only to
    // the visible tab, and old handles never hold open files.
    let mut recent = reader
        .inner()
        .0
        .lock()
        .map_err(|_| bad("Log reader busy."))?;
    recent.push_front((token.clone(), source));
    recent.truncate(8);
    Ok(Opened { token, helpy })
}

#[derive(Serialize)]
pub struct Frame {
    path: String,
    text: String,
    version: String,
    truncated: bool,
}
fn tail(source: &Source, previous: Option<&str>) -> AppResult<Option<Frame>> {
    let Some(p) = source.path() else {
        if previous == Some("waiting") {
            return Ok(None);
        }
        return Ok(Some(Frame {
            path: String::new(),
            text: String::new(),
            version: "waiting".into(),
            truncated: false,
        }));
    };
    // Windows can defer modified timestamps until close. Compare the bounded
    // tail itself, including on same-length rewrites or rotation.
    let len = p.metadata()?.len();
    let text = crash_parser::read_tail_text(&p, LIMIT)?;
    let text = if matches!(source, Source::Eos(..)) && eos_embedded(&p) {
        eos_lines(&text)
    } else {
        text
    };
    let path = p.to_string_lossy().into_owned();
    let version = hex::encode(
        Sha256::new()
            .chain_update(&path)
            .chain_update(len.to_be_bytes())
            .chain_update(&text)
            .finalize(),
    );
    if previous == Some(&version) {
        return Ok(None);
    }
    Ok(Some(Frame {
        path,
        text,
        version,
        truncated: len > LIMIT as u64,
    }))
}
#[tauri::command]
pub async fn read_runtime_log(
    reader: State<'_, Reader>,
    token: String,
    previous: Option<String>,
) -> AppResult<Option<Frame>> {
    let source = reader
        .inner()
        .0
        .lock()
        .map_err(|_| bad("Log reader busy."))?
        .iter()
        .find(|(id, _)| id == &token)
        .map(|(_, s)| s.clone())
        .ok_or_else(|| bad("Reopen this log to reconnect."))?;
    tokio::task::spawn_blocking(move || tail(&source, previous.as_deref()))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
}

fn config_path(bin: &Path, local: Option<&Path>, kind: &str) -> AppResult<(PathBuf, PathBuf)> {
    let rs = "ue4ss/Mods/RuneSchema";
    let files: Vec<PathBuf> = match kind {
        "ue4ss" | "runeschema" => {
            let [(ue, _), (rs, _)] = loader_config::paths(bin, |_| false);
            vec![if kind == "ue4ss" { ue } else { rs }]
        }
        "helpy" if has_helpy(bin) => [
            "Helpy/Helpy.ini",
            "Helpy/settings/Helpy.ini",
            "settings/Helpy.ini",
            "Helpy/settings/settings.ini",
            "Helpy/settings/settings.jsonc",
            "mods/Helpy/Helpy.ini",
        ]
        .iter()
        .map(|s| bin.join(rs).join(s))
        .collect(),
        _ => return Err(bad("This component is not installed.")),
    };
    if let Some(p) = files.into_iter().find(|p| p.is_file()) {
        return Ok((bin.to_owned(), p));
    }
    if kind == "helpy" {
        if let Some(root) = local {
            for name in ["Helpy.ini", "settings.ini", "settings.jsonc"] {
                let path = root.join("RSDragonwilds/RuneSchema/core/HELPY").join(name);
                if path.is_file() {
                    return Ok((root.to_owned(), path));
                }
            }
        }
    }
    Err(bad(
        "Settings file not found. Start this component once, then reload.",
    ))
}

// Validate JSON with comments without rewriting its comments or whitespace.
fn validate_jsonc(text: &str) -> AppResult<()> {
    let mut result = String::new();
    let mut chars = text.trim_start_matches('\u{feff}').chars().peekable();
    let mut string = false;
    while let Some(c) = chars.next() {
        match (string, c, chars.peek().copied()) {
            (true, '\\', Some(next)) => {
                result.push(c);
                result.push(next);
                chars.next();
            }
            (_, '"', _) => {
                string = !string;
                result.push(c)
            }
            (false, '/', Some('/')) => {
                for x in chars.by_ref() {
                    if x == '\n' {
                        break;
                    }
                }
                result.push('\n')
            }
            (false, '/', Some('*')) => {
                chars.next();
                loop {
                    match chars.next() {
                        None => return Err(bad("Unclosed JSON comment.")),
                        Some('*') if chars.peek() == Some(&'/') => {
                            chars.next();
                            break;
                        }
                        _ => {}
                    }
                }
                result.push(' ');
            }
            _ => result.push(c),
        }
    }
    serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&result).map_err(|e| {
        bad(&format!(
            "Invalid Helpy settings at line {}, column {}.",
            e.line(),
            e.column()
        ))
    })?;
    Ok(())
}
#[derive(Serialize)]
pub struct Config {
    path: String,
    text: String,
    version: String,
}
fn config(root: &Path, p: &Path, change: Option<(String, String)>) -> AppResult<Config> {
    crate::server_install::guard(root, p)?;
    let mut text = loader_config::read(p)?
        .ok_or_else(|| bad("Configuration disappeared. Reload the file."))?;
    let path = p.to_string_lossy().into_owned();
    let version =
        |s: &str| hex::encode(Sha256::new().chain_update(&path).chain_update(s).finalize());
    if let Some((expected, mut next)) = change {
        if expected != version(&text) {
            return Err(bad("Settings changed outside Sync. Reload before saving."));
        }
        if text.contains("\r\n") {
            next = next.replace("\r\n", "\n").replace('\n', "\r\n")
        }
        if text.starts_with('\u{feff}') && !next.starts_with('\u{feff}') {
            next.insert(0, '\u{feff}')
        }
        if next.len() > 512 * 1024 || next.contains('\0') {
            return Err(bad("Use a text file under 512 KB."));
        }
        if p.extension()
            .is_some_and(|x| x.eq_ignore_ascii_case("jsonc"))
        {
            validate_jsonc(&next)?
        } else {
            loader_config::validate(&next)?
        }
        if p.metadata()?.permissions().readonly() {
            return Err(bad("Settings file is read-only."));
        }
        let mut temp = tempfile::NamedTempFile::new_in(p.parent().unwrap())?;
        temp.write_all(next.as_bytes())?;
        temp.as_file().sync_all()?;
        crate::server_install::guard(root, p)?;
        if loader_config::read(p)?.as_ref() != Some(&text) {
            return Err(bad("File changed. Reload before saving."));
        }
        temp.persist(p).map_err(|e| e.error)?;
        text = next;
    }
    Ok(Config {
        version: version(&text),
        path,
        text,
    })
}
#[tauri::command]
pub async fn runtime_config(
    state: State<'_, AppState>,
    kind: String,
    server: Option<String>,
    expected: Option<String>,
    value: Option<String>,
) -> AppResult<Config> {
    let _lock = state
        .deployment
        .try_lock()
        .map_err(|_| bad("Wait for deployment to finish."))?;
    let _server = state.servers.exclusive()?;
    let local = if server.is_none() {
        dirs::data_local_dir()
    } else {
        None
    };
    let (root, path) = config_path(&bin(&state, server.as_deref())?, local.as_deref(), &kind)?;
    let change = match (expected, value) {
        (None, None) => None,
        (Some(v), Some(s)) => {
            if server
                .as_deref()
                .map(|id| state.servers.is_running(id))
                .unwrap_or_else(crate::game_detect::is_game_running)
            {
                return Err(bad(
                    "Close the game or server before changing installed settings.",
                ));
            }
            Some((v, s))
        }
        _ => return Err(bad("Reload the settings first.")),
    };
    config(&root, &path, change)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    fn put(p: &Path, text: &str) {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap()
    }
    #[test]
    fn watch_creation_append_replacement_truncation_and_rotation() {
        let d = tempfile::tempdir().unwrap();
        let loader = d.path().join("ue4ss");
        let s = Source::Loader(loader.clone(), true);
        let file = loader.join("Mods/RuneSchema/logs/runtime.log");
        assert!(tail(&s, None).unwrap().unwrap().path.is_empty());
        put(&file, "original");
        let old = tail(&s, None).unwrap().unwrap();
        assert_eq!(old.text, "original");
        assert!(tail(&s, Some(&old.version)).unwrap().is_none());
        put(&file, "replaced");
        assert_eq!(
            tail(&s, Some(&old.version)).unwrap().unwrap().text,
            "replaced"
        );
        fs::OpenOptions::new()
            .append(true)
            .open(&file)
            .unwrap()
            .write_all(b" line")
            .unwrap();
        assert_eq!(tail(&s, None).unwrap().unwrap().text, "replaced line");
        put(&file, "");
        assert_eq!(tail(&s, None).unwrap().unwrap().text, "");
        let json = loader.join("Mods/RuneSchema/RSDiagLog.jsonl");
        put(&file, "runtime");
        put(&json, "diagnostic");
        assert_eq!(tail(&s, None).unwrap().unwrap().text, "runtime");
        fs::remove_file(file).unwrap();
        assert_eq!(tail(&s, None).unwrap().unwrap().text, "diagnostic");
        let ue = Source::Loader(loader.clone(), false);
        put(&loader.join("UE4SS.log"), &"x".repeat(LIMIT * 2));
        let frame = tail(&ue, None).unwrap().unwrap();
        assert!(frame.truncated && frame.text.len() <= LIMIT + 1);
    }
    #[test]
    fn eos_prefers_separate_log_and_isolates_the_selected_installation() {
        let d = tempfile::tempdir().unwrap();
        for side in ["client", "server"] {
            let logs = d.path().join(side).join("Saved/Logs");
            let stream = Source::Eos(d.path().join(side).join("Binaries/Win64"), logs.clone());
            put(
                &logs.join("RSDragonwilds.log"),
                &format!("unrelated\nLogEOSHTTP: {side}\nLogEOS: Ping 190 ms\n"),
            );
            let first = tail(&stream, None).unwrap().unwrap();
            assert_eq!(
                first.text,
                format!("LogEOSHTTP: {side}\nLogEOS: Ping 190 ms")
            );
            put(&logs.join("Eos.log"), side);
            let next = tail(&stream, Some(&first.version)).unwrap().unwrap();
            assert_eq!(next.text, side);
            assert!(tail(&stream, Some(&next.version)).unwrap().is_none());
        }
    }
    #[test]
    fn folder_tracks_new_logs_but_never_reads_dumps() {
        let d = tempfile::tempdir().unwrap();
        let s = Source::Linked(d.path().into());
        put(&d.path().join("crash.dmp"), "binary");
        assert!(s.path().is_none());
        let p = d.path().join("JBM/NativeBridge.log");
        put(&p, "hello");
        assert_eq!(s.path().unwrap(), p);
        std::thread::sleep(std::time::Duration::from_millis(30));
        put(&d.path().join("more.log"), "second");
        assert_eq!(tail(&s, None).unwrap().unwrap().text, "second");
    }
    #[test]
    fn edits_preserve_bom_and_crlf_and_refuse_changes_outside_sync() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("ue4ss/UE4SS-settings.ini");
        put(&p, "\u{feff}[Test]\r\nValue=0\r\n");
        let (base, path) = config_path(d.path(), None, "ue4ss").unwrap();
        let first = config(&base, &path, None).unwrap();
        assert!(config(&base, &path, Some((first.version.clone(), "bad".into()))).is_err());
        config(
            &base,
            &path,
            Some((first.version.clone(), "[Test]\nValue=1\n".into())),
        )
        .unwrap();
        assert!(config(&base, &path, Some((first.version, "Value=2".into()))).is_err());
        assert_eq!(
            fs::read_to_string(p).unwrap(),
            "\u{feff}[Test]\r\nValue=1\r\n"
        );
    }
    #[test]
    fn helpy_requires_runtime_and_supports_independent_ini_and_jsonc() {
        let d = tempfile::tempdir().unwrap();
        let bin = d.path();
        let app = bin.join("RSDragonwilds/RuneSchema/core/HELPY/settings.jsonc");
        put(&app, "{}");
        assert!(!has_helpy(bin));
        assert!(config_path(bin, Some(bin), "helpy").is_err());
        let h = bin.join("ue4ss/Mods/RuneSchema/Helpy");
        put(&h.join("Helpy.dll"), "fixture");
        assert!(has_helpy(bin));
        assert_eq!(config_path(bin, Some(bin), "helpy").unwrap().1, app);
        let v = config(bin, &app, None).unwrap().version;
        let text = "{// local\n\"url\":\"https://site/\",/*debug*/\"enabled\":false}";
        config(bin, &app, Some((v, text.into()))).unwrap();
        assert_eq!(fs::read_to_string(&app).unwrap(), text);
        assert!(validate_jsonc("{/*").is_err());
        put(&h.join("Helpy.ini"), "Value=2");
        assert_eq!(
            config_path(bin, Some(bin), "helpy").unwrap().1,
            h.join("Helpy.ini")
        );
    }
}
