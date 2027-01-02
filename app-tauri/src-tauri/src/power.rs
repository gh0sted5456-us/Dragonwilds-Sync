//! A Windows power request belongs to the calling thread. Keep it off the async pool.
use crate::{AppResult, AppState};
use serde::Serialize;
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::{Manager, State};

const KEY: &str = "server_stay_awake";
#[derive(Default)]
pub struct Power(AtomicU8);

#[derive(Serialize)]
pub struct Mode {
    supported: bool,
    enabled: bool,
    files: bool,
    active: bool,
    failed: bool,
}

#[tauri::command]
pub fn server_power(
    state: State<'_, AppState>,
    power: State<'_, Power>,
    enabled: Option<bool>,
    files: Option<bool>,
) -> AppResult<Mode> {
    if let Some(on) = enabled {
        state.db.set_setting(KEY, if on { "1" } else { "0" })?;
    }
    if let Some(on) = files {
        state
            .db
            .set_setting("awake_file_sync", if on { "1" } else { "0" })?;
    }
    let actual = power.0.load(Ordering::Relaxed);
    Ok(Mode {
        supported: cfg!(windows),
        enabled: state.db.get_setting(KEY)?.as_deref() == Some("1"),
        files: state.db.get_setting("awake_file_sync")?.as_deref() == Some("1"),
        active: actual == 1,
        failed: actual == 2,
    })
}

#[cfg(windows)]
fn request(keep: bool) -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn SetThreadExecutionState(flags: u32) -> u32;
    }
    const ES_CONTINUOUS: u32 = 0x80000000;
    const ES_SYSTEM_REQUIRED: u32 = 1;
    // No display requirement, and no changes to the machine's power plan.
    unsafe {
        SetThreadExecutionState(if keep {
            ES_CONTINUOUS | ES_SYSTEM_REQUIRED
        } else {
            ES_CONTINUOUS
        }) != 0
    }
}

pub fn start(app: &tauri::AppHandle) {
    app.manage(Power::default());
    #[cfg(windows)]
    {
        let app = app.clone();
        std::thread::spawn(move || {
            let state = app.state::<AppState>();
            let power = app.state::<Power>();
            let mut held = false;
            loop {
                let wanted = state.db.get_setting(KEY).ok().flatten().as_deref() == Some("1")
                    && (state.servers.any_running()
                        || (state
                            .db
                            .get_setting("awake_file_sync")
                            .ok()
                            .flatten()
                            .as_deref()
                            == Some("1")
                            && state.sync_service.is_hosting()));
                if held != wanted {
                    let ok = request(wanted);
                    if ok {
                        held = wanted;
                    }
                    power
                        .0
                        .store(if ok { u8::from(held) } else { 2 }, Ordering::Relaxed);
                }
                std::thread::sleep(std::time::Duration::from_secs(3));
            }
        });
    }
}

#[cfg(all(test, windows))]
#[test]
fn windows_accepts_and_releases_system_only_request_on_same_thread() {
    assert!(request(true));
    assert!(request(false));
}
