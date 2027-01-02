//! Game activity is driven by window, process exit, and companion file events.
use std::sync::Mutex;

#[derive(Clone, Default, PartialEq, Debug)]
struct World {
    mode: &'static str,
    difficulty: Option<&'static str>,
    name: Option<String>,
}
fn world(text: &str, started: i64) -> Option<World> {
    let mut fields = text.lines();
    let session = fields.next()?.split_once('-')?.0.parse::<i64>().ok()?;
    if session < started || session > chrono::Utc::now().timestamp() + 2 {
        return None;
    }
    let mode = match fields.next()? {
        "solo" => "Single-player",
        "hosting" => "Hosting co-op",
        "client" => "Co-op",
        "dedicated" => "Dedicated server",
        _ => return None,
    };
    let difficulty = match fields.next()? {
        "0" => Some("Standard"),
        "1" => Some("Hard"),
        "2" => Some("Creative"),
        "3" => Some("Custom"),
        _ => None,
    };
    let name = fields
        .next()
        .filter(|name| {
            mode != "Single-player"
                && name.len() <= 48
                && name
                    .chars()
                    .all(|c| c.is_alphanumeric() || " _-'’()".contains(c))
                && name.chars().any(char::is_alphabetic)
        })
        .map(|s| s.trim().to_owned());
    Some(World {
        mode,
        difficulty,
        name,
    })
}
struct Game {
    pid: u32,
    started: i64,
    exe_name: String,
    storefront: Option<String>,
    world: Option<World>,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GamePidState {
    pub running: bool,
    pub pid: Option<u32>,
    pub exe_name: Option<String>,
    pub storefront: Option<String>,
}

static GAME: Mutex<Option<Game>> = Mutex::new(None);

pub fn current_pid_state() -> GamePidState {
    if let Ok(guard) = GAME.lock() {
        if let Some(g) = guard.as_ref() {
            return GamePidState {
                running: true,
                pid: Some(g.pid),
                exe_name: Some(g.exe_name.clone()),
                storefront: g.storefront.clone(),
            };
        }
    }
    GamePidState {
        running: false,
        pid: None,
        exe_name: None,
        storefront: None,
    }
}

#[tauri::command]
pub fn get_running_game_pid() -> GamePidState {
    current_pid_state()
}
pub fn activity(store: Option<&str>, details: bool, names: bool) -> Option<(String, String, i64)> {
    let game = GAME.lock().ok()?;
    let active = game.as_ref()?;
    let mut parts: Vec<&str> = store.into_iter().collect();
    if let Some(w) = active.world.as_ref().filter(|_| details) {
        parts.push(w.mode);
        parts.extend(w.difficulty);
        if names {
            parts.extend(w.name.as_deref());
        }
    }
    Some((
        "Playing RuneScape: Dragonwilds".into(),
        parts.join(" · "),
        active.started,
    ))
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{
        os::windows::ffi::OsStrExt,
        path::{Path, PathBuf},
        sync::OnceLock,
    };
    use tauri::{AppHandle, Emitter, Manager};
    use windows_capture::window::Window;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, HWND, INVALID_HANDLE_VALUE, WAIT_OBJECT_0},
        Storage::FileSystem::{
            FindCloseChangeNotification, FindFirstChangeNotificationW, FindNextChangeNotification,
            FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE,
        },
        System::Threading::{
            GetProcessTimes, OpenProcess, WaitForMultipleObjects, INFINITE,
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        },
        UI::{
            Accessibility::{SetWinEventHook, HWINEVENTHOOK},
            WindowsAndMessaging::{
                EVENT_SYSTEM_FOREGROUND, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
            },
        },
    };
    static APP: OnceLock<AppHandle> = OnceLock::new();

    fn folder(app: &AppHandle) -> Option<PathBuf> {
        let root = PathBuf::from(
            app.state::<crate::AppState>()
                .db
                .get_setting("companion_root")
                .ok()??,
        );
        let folder = root.join("Presence");
        if !root.is_absolute()
            || crate::companion::linked(&root).ok()?
            || !crate::companion::managed(&root)
            || !root.join("enabled.txt").is_file()
            || !folder.is_dir()
            || crate::companion::linked(&folder).ok()?
        {
            return None;
        }
        Some(folder)
    }
    fn read(folder: &Path, started: i64) -> Option<World> {
        use std::io::Read;
        let path = folder.join("current.txt");
        if crate::companion::linked(&path).ok()? {
            return None;
        }
        let mut text = String::new();
        std::fs::File::open(path)
            .ok()?
            .take(512)
            .read_to_string(&mut text)
            .ok()?;
        world(&text, started)
    }

    // The game thread never runs this code. Windows wakes one sleeping thread on
    // a session change or process exit, even when the launcher is minimized.
    fn watch(pid: u32, exe_name: String) {
        let Some(app) = APP.get() else { return };
        let storefront = {
            let low = exe_name.to_ascii_lowercase();
            if low.contains("wingdk") {
                Some("gamepass".to_string())
            } else if low.contains("win64") {
                Some("steam".to_string())
            } else {
                None
            }
        };
        unsafe {
            let process = OpenProcess(
                PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
                0,
                pid,
            );
            if process.is_null() {
                return;
            }
            let (mut created, mut exited, mut kernel, mut user) = (
                FILETIME::default(),
                FILETIME::default(),
                FILETIME::default(),
                FILETIME::default(),
            );
            let started =
                if GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) != 0
                {
                    (((created.dwHighDateTime as i64) << 32) | created.dwLowDateTime as i64)
                        / 10_000_000
                        - 11_644_473_600
                } else {
                    chrono::Utc::now().timestamp()
                };
            {
                let mut slot = GAME.lock().unwrap();
                if slot
                    .as_ref()
                    .is_some_and(|g| g.pid == pid || g.started > started)
                {
                    CloseHandle(process);
                    return;
                }
                *slot = Some(Game {
                    pid,
                    started,
                    exe_name: exe_name.clone(),
                    storefront: storefront.clone(),
                    world: None,
                });
            }
            let _ = app.emit(
                "game-pid-changed",
                GamePidState {
                    running: true,
                    pid: Some(pid),
                    exe_name: Some(exe_name.clone()),
                    storefront: storefront.clone(),
                },
            );
            let dir = folder(app);
            let event = dir
                .as_ref()
                .map(|p| {
                    let wide = p
                        .as_os_str()
                        .encode_wide()
                        .chain(Some(0))
                        .collect::<Vec<_>>();
                    FindFirstChangeNotificationW(
                        wide.as_ptr(),
                        0,
                        FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_FILE_NAME,
                    )
                })
                .unwrap_or(INVALID_HANDLE_VALUE);
            let handles = [process, event];
            let mut count = if event == INVALID_HANDLE_VALUE { 1 } else { 2 };
            let mut first = true;
            loop {
                let next = dir.as_deref().and_then(|p| read(p, started));
                let changed = {
                    let mut guard = GAME.lock().unwrap();
                    let Some(game) = guard.as_mut().filter(|g| g.pid == pid) else {
                        break;
                    };
                    let changed = game.world != next;
                    game.world = next;
                    changed
                };
                if first || changed {
                    let _ = app.emit("game-presence-changed", true);
                }
                first = false;
                if WaitForMultipleObjects(count, handles.as_ptr(), 0, INFINITE) != WAIT_OBJECT_0 + 1
                {
                    break;
                }
                if FindNextChangeNotification(event) == 0 {
                    count = 1
                }
            }
            if event != INVALID_HANDLE_VALUE {
                FindCloseChangeNotification(event);
            }
            CloseHandle(process);
            let mut guard = GAME.lock().unwrap();
            if guard.as_ref().is_some_and(|g| g.pid == pid) {
                *guard = None;
                drop(guard);
                let _ = app.emit("game-presence-changed", false);
                let _ = app.emit(
                    "game-pid-changed",
                    GamePidState {
                        running: false,
                        pid: None,
                        exe_name: None,
                        storefront: None,
                    },
                );
            }
        }
    }
    fn detect(window: Window) {
        let Ok(pid) = window.process_id() else { return };
        if GAME
            .lock()
            .is_ok_and(|g| g.as_ref().is_some_and(|game| game.pid == pid))
        {
            return;
        }
        if let Ok(name) = window.process_name() {
            if crate::captures::recorder::client(&name) {
                let _ = std::thread::Builder::new()
                    .name("game-presence".into())
                    .spawn(move || watch(pid, name));
            }
        }
    }
    unsafe extern "system" fn foreground(
        _: HWINEVENTHOOK,
        _: u32,
        _: HWND,
        _: i32,
        _: i32,
        _: u32,
        _: u32,
    ) {
        let _ = std::panic::catch_unwind(|| {
            if let Ok(w) = Window::foreground() {
                detect(w)
            }
        });
    }
    pub fn start(app: AppHandle) {
        if APP.set(app).is_err() {
            return;
        }
        // Tauri's main thread owns the Windows message loop and the hook.
        unsafe {
            SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_FOREGROUND,
                std::ptr::null_mut(),
                Some(foreground),
                0,
                0,
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
            );
        }
        if let Ok(windows) = Window::enumerate() {
            for window in windows {
                detect(window)
            }
        }
    }
}
#[cfg(windows)]
pub use windows::start;

#[cfg(test)]
#[test]
fn session_is_bounded_and_private() {
    let parse = |s: &str| world(&format!("12345-456\ndedicated\n1\n{s}"), 12340).unwrap();
    assert_eq!(parse("Camp").difficulty, Some("Hard"));
    assert_eq!(parse("Camp").name.as_deref(), Some("Camp"));
    for private in [
        "192.168.1.42",
        "https://host",
        "password=hello",
        "user@example.com",
        "[::1]",
    ] {
        assert_eq!(parse(private).name, None)
    }
    assert!(world("1-1\nsolo\n2\nMy save", 2).is_none());
    assert_eq!(world("1-1\nsolo\n2\nMy save", 1).unwrap().name, None);
    assert!(world("1-1\nunknown\n2\nHidden", 1).is_none());
}
