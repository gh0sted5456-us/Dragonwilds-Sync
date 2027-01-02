//! Local client console. No shell, remote listener, or background command queue.
use crate::{companion, AppError, AppResult, AppState};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::State;
fn bad(s: &str) -> AppError {
    AppError::Config(s.into())
}

fn command_valid(s: &str) -> bool {
    s.len() <= 256
        && s.as_bytes()
            .first()
            .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-+? /:=,'\"".contains(&c))
}
fn small(path: &Path) -> Option<String> {
    if companion::linked(path).ok()? {
        return None;
    }
    let mut buf = String::new();
    fs::File::open(path)
        .ok()?
        .take(128)
        .read_to_string(&mut buf)
        .ok()?;
    Some(buf)
}

fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::{
            Foundation::{CloseHandle, STILL_ACTIVE},
            System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        };
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return false;
            }
            let mut code: u32 = 0;
            let ok = GetExitCodeProcess(handle, &mut code) != 0;
            CloseHandle(handle);
            ok && code == STILL_ACTIVE as u32
        }
    }
    #[cfg(not(windows))]
    {
        use sysinfo::{Pid, ProcessesToUpdate, System};
        let mut sys = System::new();
        let target = Pid::from_u32(pid);
        sys.refresh_processes(ProcessesToUpdate::Some(&[target]), true);
        sys.process(target).is_some()
    }
}

pub(crate) fn session(root: &Path) -> Option<String> {
    let path = root.join("heartbeat");
    let beat = small(&path)?;
    let rest = beat.trim().strip_prefix("ready:")?;
    // v3.0.0+ zero-tick native DLL writes `ready:<session>:<pid>` ONCE on init
    // (no periodic heartbeat polling writes). Verify the game PID is still alive.
    if let Some((sid, pid_str)) = rest.split_once(':') {
        let pid: u32 = pid_str.parse().ok()?;
        if sid.len() < 8
            || sid.len() > 32
            || !sid.bytes().all(|c| c.is_ascii_digit() || c == b'-')
        {
            return None;
        }
        return is_pid_alive(pid).then(|| sid.into());
    }
    // Backwards compatibility with older v1/v2 polling companions (`ready:<session>`).
    if path.metadata().ok()?.modified().ok()?.elapsed().ok()? >= Duration::from_secs(10) {
        return None;
    }
    if rest.len() < 8 || rest.len() > 32 || !rest.bytes().all(|c| c.is_ascii_digit() || c == b'-') {
        return None;
    }
    Some(rest.into())
}
fn bridge(state: &AppState, bin: &Path) -> AppResult<(PathBuf, String)> {
    let status = companion::status(state)?;
    if !status.enabled {
        return Err(bad("Enable Game Integration to send commands."));
    }
    let root = bin.join("ue4ss/Mods/RSDWSync");
    if status.folder.as_deref().map(Path::new) != Some(&root) {
        return Err(bad("Game Integration is linked to another installation."));
    }
    crate::server_install::guard(bin, &root)?;
    if status.reload_pending {
        return Err(bad("Reload UE4SS or restart Dragonwilds to use the updated bridge."));
    }
    if status.needs_update {
        return Err(bad(
            "Update Game Integration and restart the game to enable commands.",
        ));
    }
    let sid = session(&root)
        .ok_or_else(|| bad("Waiting for the companion. Launch the game and enter a world."))?;
    Ok((root, sid))
}

#[tauri::command]
pub async fn local_console_status(
    state: State<'_, AppState>,
    installation: String,
) -> AppResult<()> {
    // Only compare the displayed path with the registered companion here.
    // Resolve the active installation independently before every dispatch.
    bridge(&state, Path::new(&installation)).map(|_| ())
}

fn exchange(root: &Path, sid: &str, line: &str) -> AppResult<()> {
    use std::sync::atomic::{AtomicBool, Ordering};
    static BUSY: AtomicBool = AtomicBool::new(false);
    struct BusyGuard(&'static AtomicBool);
    impl Drop for BusyGuard {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }
    if BUSY
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err(bad("Wait for the pending command."));
    }
    let _guard = BusyGuard(&BUSY);
    let request = root.join("console.request");
    let reply = root.join("console.reply");
    for p in [&request, &reply] {
        crate::server_install::guard(root, p)?;
    }
    if session(root).as_deref() != Some(sid) || !root.join("enabled.txt").is_file() {
        return Err(bad("The game session changed."));
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let expiry = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        + 4;
    let mut f = tempfile::NamedTempFile::new_in(root)?;
    write!(f, "{sid} {id} {expiry} {line}")?;
    drop(f.persist(&request).map_err(|e| e.error)?);
    let start = std::time::Instant::now();
    let result = loop {
        if let Some(response) = small(&reply) {
            if let Some((key, answer)) = response.split_once(' ') {
                if key == id {
                    break match answer {
                        "dispatched" => Ok(()),
                        "no-player" => Err(bad("Join a world with a local player first.")),
                        "no-library" => Err(bad("Unreal's console service is not ready.")),
                        "invalid" => Err(bad("Use a single console command.")),
                        _ => Err(bad(
                            "The companion could not dispatch this command. Check UE4SS.log.",
                        )),
                    };
                }
            }
        }
        if start.elapsed() >= Duration::from_secs(5) {
            break Err(bad(
                "No confirmation from the game. Check the log before retrying.",
            ));
        }
        std::thread::sleep(Duration::from_millis(80));
    };
    let _ = fs::remove_file(request);
    let _ = fs::remove_file(reply);
    result
}
fn selected_bin(state: &AppState, installation: &str) -> AppResult<PathBuf> {
    let active = state.active_installation()?;
    if !active.is_valid || Path::new(&active.binaries_dir) != Path::new(installation) {
        return Err(bad(
            "The selected installation changed. Reopen the console.",
        ));
    }
    Ok(active.binaries_dir.into())
}
#[tauri::command]
pub async fn local_console_send(
    state: State<'_, AppState>,
    installation: String,
    line: String,
) -> AppResult<()> {
    if !command_valid(&line) {
        return Err(bad(
            "Enter one command of up to 256 characters. Chaining and scripts are unsupported.",
        ));
    }
    let bin = selected_bin(&state, &installation)?;
    let (root, sid) = bridge(&state, &bin)?;
    tokio::task::spawn_blocking(move || exchange(&root, &sid, &line))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
}

#[cfg(windows)]
fn focus_console(bin: &Path) -> bool {
    // Match the selected client's PID and the UE4SS window title. Never send keystrokes.
    type Hwnd = *mut std::ffi::c_void;
    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(callback: unsafe extern "system" fn(Hwnd, isize) -> i32, data: isize)
            -> i32;
        fn GetWindowThreadProcessId(hwnd: Hwnd, pid: *mut u32) -> u32;
        fn GetWindowTextW(hwnd: Hwnd, buf: *mut u16, cap: i32) -> i32;
        fn IsIconic(hwnd: Hwnd) -> i32;
        fn ShowWindow(hwnd: Hwnd, cmd: i32) -> i32;
        fn SetForegroundWindow(hwnd: Hwnd) -> i32;
    }
    struct Target {
        pids: Vec<u32>,
        found: bool,
    }
    // SAFETY: `EnumWindows` invokes `visit` synchronously on the current thread with
    // `data` pointing to the stack-allocated `Target` below. `catch_unwind` prevents
    // any Rust panic from unwinding across the Win32 FFI boundary.
    unsafe extern "system" fn visit(hwnd: Hwnd, data: isize) -> i32 {
        std::panic::catch_unwind(|| {
            if data == 0 {
                return 0;
            }
            let target = &mut *(data as *mut Target);
            let mut pid = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if !target.pids.contains(&pid) {
                return 1;
            }
            let mut title = [0u16; 256];
            let n = GetWindowTextW(hwnd, title.as_mut_ptr(), 256);
            if n <= 0
                || !String::from_utf16_lossy(&title[..n as usize])
                    .to_uppercase()
                    .contains("UE4SS")
            {
                return 1;
            }
            ShowWindow(hwnd, if IsIconic(hwnd) != 0 { 9 } else { 5 });
            target.found = SetForegroundWindow(hwnd) != 0;
            0
        })
        .unwrap_or(0)
    }
    let mut sys = sysinfo::System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let pids = sys
        .processes()
        .values()
        .filter(|p| {
            let name = p.name().to_string_lossy().to_ascii_lowercase();
            name.contains("rsdragonwilds")
                && !name.contains("server")
                && p.exe().and_then(Path::parent).is_some_and(|p| {
                    p.to_string_lossy()
                        .eq_ignore_ascii_case(&bin.to_string_lossy())
                })
        })
        .map(|p| p.pid().as_u32())
        .collect::<Vec<_>>();
    if pids.is_empty() {
        return false;
    }
    let mut target = Target { pids, found: false };
    unsafe {
        EnumWindows(visit, &mut target as *mut Target as isize);
    }
    target.found
}
#[tauri::command]
pub async fn show_ue4ss_console(state: State<'_, AppState>, installation: String) -> AppResult<()> {
    let bin = selected_bin(&state, &installation)?;
    #[cfg(windows)]
    if focus_console(&bin) {
        return Ok(());
    }
    let [(path, _), _] = crate::loader_config::paths(&bin, |_| false);
    let ini = crate::loader_config::read(&path)?.unwrap_or_default();
    let val = |key: &str| {
        ini.lines()
            .filter_map(|s| s.split_once('='))
            .find(|(k, _)| k.trim().eq_ignore_ascii_case(key))
            .map(|(_, v)| v.trim())
    };
    if matches!(val("GuiConsoleEnabled"), Some("0" | "false" | "False")) {
        return Err(bad(
            "Enable GuiConsoleEnabled in UE4SS settings, then restart the game.",
        ));
    }
    Err(bad(&format!(
        "No native UE4SS window available. With the game focused, try Ctrl+{}.",
        val("ToggleGuiKey").unwrap_or("O")
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn console_only_accepts_single_lines() {
        for line in [
            "stat fps",
            "r.ScreenPercentage 100",
            "settingsmenu open CharacterEditor",
            "t.MaxFPS 60",
        ] {
            assert!(command_valid(line))
        }
        for line in [
            "",
            "a\nb",
            "stat fps | quit",
            "foo;bar",
            "bad&more",
            "\0hello",
            &"x".repeat(257),
        ] {
            assert!(!command_valid(line))
        }
    }
    #[test]
    fn session_bound_console_expects_matching_ack() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("heartbeat"), "ready:123456789-222222").unwrap();
        fs::write(root.join("enabled.txt"), "").unwrap();
        assert!(exchange(root, "other", "stat fps").is_err());
        let request = root.join("console.request");
        let reply = root.join("console.reply");
        fs::write(&reply, "unrelated dispatched").unwrap();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                for _ in 0..100 {
                    if let Ok(s) = fs::read_to_string(&request) {
                        let parts: Vec<_> = s.splitn(4, ' ').collect();
                        assert_eq!(parts[3], "stat fps");
                        assert_eq!(parts[0], "123456789-222222");
                        fs::write(&reply, format!("{} no-player", parts[1])).unwrap();
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(20))
                }
                panic!("missing request")
            });
            assert!(exchange(root, "123456789-222222", "stat fps")
                .unwrap_err()
                .to_string()
                .contains("Join a world"));
        });
        assert!(!request.exists() && !reply.exists());
    }
}
