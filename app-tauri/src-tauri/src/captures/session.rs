//! Optional, click-through session HUD. Observe the client window separately
//! from store launch requests: store login, cancelled launches and servers do not count.
use crate::{AppError, AppResult, AppState};
use serde::{Deserialize, Serialize};
use std::{
    sync::atomic::{AtomicBool, Ordering::SeqCst},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use windows_capture::window::Window;

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Behavior {
    hud: bool,
    minimize: bool,
    restore: bool,
    disable_game_pass_log: bool,
}
static ENABLED: AtomicBool = AtomicBool::new(false);
static MINIMIZE: AtomicBool = AtomicBool::new(false);
static RESTORE: AtomicBool = AtomicBool::new(false);
pub(crate) static GAME_PASS_LOG: AtomicBool = AtomicBool::new(true);
static HIDDEN: AtomicBool = AtomicBool::new(false);
const KEY: &str = "Ctrl+Shift+F3";

fn configure(app: &AppHandle, options: Behavior) -> AppResult<()> {
    if options.hud != ENABLED.load(SeqCst) {
        if options.hud {
            app.global_shortcut()
                .on_shortcut(KEY, |_, _, event| {
                    if event.state == ShortcutState::Pressed && foreground().is_some() {
                        toggle();
                    }
                })
                .map_err(|_| {
                    AppError::Config(format!(
                        "{KEY} is in use. Choose another shortcut in the conflicting application."
                    ))
                })?;
        } else {
            let _ = app.global_shortcut().unregister(KEY);
        }
        HIDDEN.store(false, SeqCst);
        ENABLED.store(options.hud, SeqCst);
    }
    MINIMIZE.store(options.minimize, SeqCst);
    RESTORE.store(options.restore, SeqCst);
    GAME_PASS_LOG.store(!options.disable_game_pass_log, SeqCst);
    Ok(())
}

pub fn toggle() {
    if ENABLED.load(SeqCst) {
        HIDDEN.fetch_xor(true, SeqCst);
    }
}

fn current() -> Behavior {
    Behavior {
        hud: ENABLED.load(SeqCst),
        minimize: MINIMIZE.load(SeqCst),
        restore: RESTORE.load(SeqCst),
        disable_game_pass_log: !GAME_PASS_LOG.load(SeqCst),
    }
}

#[tauri::command]
pub fn launch_behavior(app: AppHandle, options: Option<Behavior>) -> AppResult<Behavior> {
    if let Some(options) = options {
        let old = current();
        configure(&app, options)?;
        if let Err(err) = app
            .state::<AppState>()
            .db
            .set_setting("launch_behavior", &serde_json::to_string(&options)?)
        {
            let _ = configure(&app, old);
            return Err(err);
        }
    }
    Ok(current())
}

fn foreground() -> Option<Window> {
    let window = Window::foreground().ok()?;
    window
        .process_name()
        .ok()
        .is_some_and(|name| super::recorder::client(&name))
        .then_some(window)
}

// The Unreal splash and game can be separate windows in the same process.
// Keep one timer and minimize only once as focus moves between them.
struct Session<W> {
    game: W,
    pid: u32,
    begin: Instant,
    minimized_by_sync: bool,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Phase {
    Playing,
    Away,
    Ended,
}

impl<W: Copy> Session<W> {
    fn begin(game: W, pid: u32, options: Behavior, minimize: impl FnOnce() -> bool) -> Self {
        Self {
            game,
            pid,
            begin: Instant::now(),
            minimized_by_sync: options.minimize && minimize(),
        }
    }

    fn observe(&mut self, active: Option<W>, owner: impl Fn(W) -> Option<u32>) -> Phase {
        if let Some(window) = active.filter(|w| owner(*w) == Some(self.pid)) {
            self.game = window;
            Phase::Playing
        } else if owner(self.game) == Some(self.pid) {
            Phase::Away
        } else {
            Phase::Ended
        }
    }

    fn restore(&self, options: Behavior) -> bool {
        self.minimized_by_sync && options.restore
    }
}

impl Behavior {
    fn show_hud(self, phase: Phase, hidden: bool) -> bool {
        self.hud && phase == Phase::Playing && !hidden
    }
}

pub fn start(app: AppHandle) {
    if let Ok(Some(raw)) = app.state::<AppState>().db.get_setting("launch_behavior") {
        if let Ok(options) = serde_json::from_str::<Behavior>(&raw) {
            if configure(&app, options).is_err() {
                let _ = configure(
                    &app,
                    Behavior {
                        hud: false,
                        ..options
                    },
                );
            }
        }
    }
    thread::spawn(move || {
        let mut session: Option<Session<Window>> = None;
        let mut overlay: Option<tauri::WebviewWindow> = None;
        let mut visible = false;
        let mut capture = false;
        let mut position = None;
        loop {
            thread::sleep(Duration::from_millis(if session.is_some() {
                220
            } else {
                900
            }));
            let options = current();
            if session.is_none() {
                if !options.hud && !options.minimize {
                    continue;
                }
                let Some(game) = foreground() else { continue };
                let Ok(pid) = game.process_id() else { continue };
                session = Some(Session::begin(game, pid, options, || {
                    app.get_window("main").is_some_and(|w| {
                        w.is_visible().unwrap_or(false)
                            && !w.is_minimized().unwrap_or(true)
                            && w.minimize().is_ok()
                    })
                }));
                HIDDEN.store(false, SeqCst);
            }
            let active = session.as_mut().unwrap();
            let phase = active.observe(Window::foreground().ok(), |w| w.process_id().ok());
            let ended = phase == Phase::Ended;
            let game = active.game;
            let shortcuts = super::recorder::shortcuts();
            if ended || !options.hud || capture != shortcuts {
                if let Some(view) = overlay.take() {
                    let _ = view.destroy();
                }
                visible = false;
                position = None;
                capture = shortcuts;
            }
            if ended {
                if active.restore(options) {
                    if let Some(w) = app
                        .get_window("main")
                        .filter(|w| w.is_minimized().unwrap_or(false))
                    {
                        let _ = w.unminimize();
                    }
                }
                session = None;
                continue;
            }
            if !options.show_hud(phase, HIDDEN.load(SeqCst)) {
                if visible {
                    if let Some(w) = &overlay {
                        let _ = w.hide();
                    }
                    visible = false;
                }
                continue;
            }
            let Ok(rect) = game.rect() else { continue };
            if overlay.is_none() {
                let script = format!(
                    "window.captureKind='session';window.seconds={};window.shortcuts={};",
                    active.begin.elapsed().as_secs(),
                    shortcuts
                );
                overlay = tauri::WebviewWindowBuilder::new(
                    &app,
                    "sync-session",
                    tauri::WebviewUrl::App("capture-hud.html".into()),
                )
                .initialization_script(script)
                .title("Dragonwilds: Sync · HUD")
                .inner_size(340.0, 78.0)
                .visible(false)
                .focused(false)
                .focusable(false)
                .always_on_top(true)
                .decorations(false)
                .skip_taskbar(true)
                .resizable(false)
                .build()
                .ok();
                if let Some(w) = &overlay {
                    let _ = w.set_ignore_cursor_events(true);
                } else {
                    thread::sleep(Duration::from_secs(3));
                    continue;
                }
            }
            let w = overlay.as_ref().unwrap();
            let width = w.outer_size().map(|s| s.width as i32).unwrap_or(340);
            let next = ((rect.right - width - 24).max(rect.left + 4), rect.top + 24);
            if position != Some(next) {
                let _ = w.set_position(tauri::PhysicalPosition::new(next.0, next.1));
                position = Some(next);
            }
            if !visible {
                visible = w.show().is_ok();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_is_opt_in_and_manual_minimization_is_respected() {
        let defaults: Behavior = serde_json::from_str("{}").unwrap();
        let untouched = Session::begin(1, 7, defaults, || panic!("unexpected minimize"));
        assert!(!defaults.show_hud(Phase::Playing, false));
        let options = Behavior {
            hud: true,
            minimize: true,
            restore: true,
            ..Default::default()
        };
        assert!(!untouched.restore(options));
        let already_minimized = Session::begin(1, 7, options, || false);
        assert!(!already_minimized.restore(options));
    }

    #[test]
    fn session_follows_game_handoff_and_hides_when_focus_changes() {
        let options = Behavior {
            hud: true,
            minimize: true,
            restore: true,
            ..Default::default()
        };
        let mut session = Session::begin("splash", 7, options, || true);
        let pid = |window| match window {
            "game" => Some(7),
            "other" => Some(9),
            _ => None,
        };
        let phase = session.observe(Some("game"), pid);
        assert!(options.show_hud(phase, false));
        assert!(!options.show_hud(phase, true));
        let away = session.observe(Some("other"), pid);
        assert_eq!(away, Phase::Away);
        assert!(!options.show_hud(away, false));
        assert_eq!(session.observe(None, pid), Phase::Away);
        assert_eq!(session.observe(Some("game"), pid), Phase::Playing);
        assert_eq!(session.observe(None, |_| None), Phase::Ended);
        assert!(session.restore(options));
        assert!(!session.restore(Behavior {
            restore: false,
            ..options
        }));
    }
}
