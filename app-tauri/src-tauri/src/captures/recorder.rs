//! Capture only the foreground Dragonwilds client, on explicit user input.
//! Frames go directly to the Windows encoder. No desktop or audio input.
use super::{directory, preferences};
use crate::{AppError, AppResult, AppState};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering::SeqCst},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use windows_capture::{
    capture::{Context, GraphicsCaptureApiHandler},
    encoder::{
        AudioSettingsBuilder, ContainerSettingsBuilder, ImageFormat, VideoEncoder,
        VideoSettingsBuilder, VideoSettingsSubType,
    },
    frame::Frame,
    graphics_capture_api::InternalCaptureControl,
    settings::{
        ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
        MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
    },
    window::Window,
};

type Failure = Box<dyn std::error::Error + Send + Sync>;
static VIDEO: AtomicBool = AtomicBool::new(false);
static PHOTO: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);
static REGISTERED: AtomicBool = AtomicBool::new(false);
const SHOT_KEY: &str = "Ctrl+Shift+F10";
const VIDEO_KEY: &str = "Ctrl+Shift+F11";

pub(super) fn shortcuts() -> bool {
    REGISTERED.load(SeqCst)
}

pub(crate) fn client(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "rsdragonwilds-win64-shipping.exe"
            | "rsdragonwilds-wingdk-shipping.exe"
            | "rsdragonwilds.exe"
    )
}

struct Writer {
    path: PathBuf,
    movie: bool,
    encoder: Option<VideoEncoder>,
    frames: u64,
    last: Option<Instant>,
}

impl GraphicsCaptureApiHandler for Writer {
    type Flags = (PathBuf, bool);
    type Error = Failure;
    fn new(ctx: Context<Self::Flags>) -> Result<Self, Failure> {
        Ok(Self {
            path: ctx.flags.0,
            movie: ctx.flags.1,
            encoder: None,
            frames: 0,
            last: None,
        })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        control: InternalCaptureControl,
    ) -> Result<(), Failure> {
        if !self.movie {
            frame.save_as_image(&self.path, ImageFormat::Png)?;
            self.frames = 1;
            control.stop();
            return Ok(());
        }
        if self
            .last
            .is_some_and(|t| t.elapsed() < Duration::from_millis(30))
        {
            return Ok(());
        }
        if self.encoder.is_none() {
            let (w, h) = (frame.width() & !1, frame.height() & !1);
            if w < 2 || h < 2 {
                return Ok(());
            }
            self.encoder = Some(VideoEncoder::new(
                VideoSettingsBuilder::new(w, h)
                    .sub_type(VideoSettingsSubType::H264)
                    .frame_rate(30)
                    .bitrate(10_000_000),
                AudioSettingsBuilder::default().disabled(true),
                ContainerSettingsBuilder::default(),
                &self.path,
            )?);
        }
        self.encoder.as_mut().unwrap().send_frame(frame)?;
        self.frames += 1;
        self.last = Some(Instant::now());
        Ok(())
    }
}

// Only publish complete output to the library. A failed session cannot overwrite an existing file.
fn record(
    window: Window,
    dir: &Path,
    movie: bool,
    mut stop: impl FnMut() -> bool,
    mut started: impl FnMut(),
) -> Result<PathBuf, Failure> {
    fs::create_dir_all(dir)?;
    let extension = if movie { "mp4" } else { "png" };
    let name = format!(
        "Dragonwilds {} {}-{}.{}",
        if movie { "clip" } else { "screenshot" },
        chrono::Local::now().format("%Y-%m-%d %H-%M-%S"),
        &uuid::Uuid::new_v4().simple().to_string()[..8],
        extension
    );
    let output = dir.join(&name);
    let staging = tempfile::Builder::new()
        .prefix(".sync-capture-")
        .tempdir_in(dir)?;
    let file = staging.path().join(name);
    let control = Writer::start_free_threaded(Settings::new(
        window,
        CursorCaptureSettings::Default,
        DrawBorderSettings::Default,
        SecondaryWindowSettings::Default,
        MinimumUpdateIntervalSettings::Default,
        DirtyRegionSettings::Default,
        ColorFormat::Bgra8,
        (file.clone(), movie),
    ))?;
    let writer = control.callback();
    let begin = Instant::now();
    let mut signalled = false;
    while !control.is_finished() {
        if stop() || (!signalled && begin.elapsed() > Duration::from_secs(8)) {
            break;
        }
        if !signalled && writer.lock().frames > 0 {
            signalled = true;
            if movie {
                started();
            }
        }
        thread::sleep(Duration::from_millis(65));
    }
    let stopped = if control.is_finished() {
        control.wait()
    } else {
        control.stop()
    };
    let mut writer = writer.lock();
    if let Some(encoder) = writer.encoder.take() {
        encoder.finish()?
    }
    stopped?;
    #[cfg(test)]
    println!(
        "Frames {}, bytes {}",
        writer.frames,
        fs::metadata(&file).map_or(0, |s| s.len())
    );
    if writer.frames < if movie { 2 } else { 1 } || fs::metadata(&file)?.len() == 0 {
        return Err(
            "No usable frames. Try windowed or borderless mode and keep Dragonwilds in focus."
                .into(),
        );
    }
    if output.try_exists()? {
        return Err("A capture with that name already exists.".into());
    }
    fs::rename(&file, &output)?;
    Ok(output)
}

pub(super) fn hud(
    app: &AppHandle,
    kind: &str,
    window: Option<Window>,
) -> Option<tauri::WebviewWindow> {
    let label = if kind == "record" {
        "sync-recording".to_owned()
    } else {
        format!("sync-photo-{}", uuid::Uuid::new_v4())
    };
    let overlay = tauri::WebviewWindowBuilder::new(
        app,
        label,
        tauri::WebviewUrl::App("capture-hud.html".into()),
    )
    .initialization_script(format!(
        "window.captureKind={};",
        serde_json::to_string(kind).ok()?
    ))
    .title("Dragonwilds: Sync · Capture")
    .inner_size(298.0, 60.0)
    .visible(false)
    .always_on_top(true)
    .focused(false)
    .focusable(false)
    .decorations(false)
    .skip_taskbar(true)
    .resizable(false)
    .build()
    .ok()?;
    let _ = overlay.set_ignore_cursor_events(true);
    let (x, y) = window
        .and_then(|w| w.rect().ok())
        .map(|r| (r.left + 24, r.top + 24))
        .unwrap_or((24, 24));
    let _ = overlay.set_position(tauri::PhysicalPosition::new(
        x,
        y + if kind != "record" && VIDEO.load(SeqCst) {
            90
        } else {
            0
        },
    ));
    let _ = overlay.show();
    if kind != "record" {
        let popup = overlay.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(2500)).await;
            let _ = popup.destroy();
        });
    }
    Some(overlay)
}

fn trigger(app: &AppHandle, movie: bool) {
    if movie && VIDEO.load(SeqCst) {
        STOP.store(true, SeqCst);
        return;
    }
    let Ok(window) = Window::foreground() else {
        return;
    };
    if !window.process_name().is_ok_and(|n| client(&n)) {
        return;
    }
    let Ok(prefs) = preferences(&app.state::<AppState>()) else {
        return;
    };
    if !prefs.game_capture {
        return;
    }
    let busy = if movie { &VIDEO } else { &PHOTO };
    if busy.swap(true, SeqCst) {
        return;
    }
    if movie {
        STOP.store(false, SeqCst);
    }
    let handle = app.clone();
    let dir = prefs
        .folder(&directory(&app.state::<AppState>()), movie)
        .to_owned();
    thread::spawn(move || {
        let mut overlay = None;
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            record(
                window,
                &dir,
                movie,
                || (movie && STOP.load(SeqCst)) || Window::foreground().ok() != Some(window),
                || {
                    overlay = hud(&handle, "record", Some(window));
                },
            )
        }))
        .unwrap_or_else(|_| Err("Windows could not complete the capture.".into()));
        if let Some(view) = overlay {
            let _ = view.destroy();
        }
        busy.store(false, SeqCst);
        let visible = Window::foreground().ok() == Some(window);
        match outcome {
            Ok(_) => {
                let _ = handle.emit_to("main", "captures-added", 1);
                if visible && prefs.hud {
                    hud(&handle, if movie { "video" } else { "photo" }, Some(window));
                }
            }
            Err(err) => {
                let _ = handle.emit_to("main", "capture-error", format!("Capture failed. {err}"));
                if visible {
                    hud(&handle, "error", Some(window));
                }
            }
        }
    });
}

pub fn configure(app: &AppHandle, enabled: bool) -> AppResult<()> {
    let keys = app.global_shortcut();
    if !enabled {
        STOP.store(true, SeqCst);
        if REGISTERED.swap(false, SeqCst) {
            let _ = keys.unregister(SHOT_KEY);
            let _ = keys.unregister(VIDEO_KEY);
        }
    } else if !REGISTERED.load(SeqCst) {
        for (shortcut, movie) in [(SHOT_KEY, false), (VIDEO_KEY, true)] {
            if keys
                .on_shortcut(shortcut, move |app, _, ev| {
                    if ev.state == ShortcutState::Pressed {
                        trigger(app, movie);
                    }
                })
                .is_err()
            {
                if movie {
                    let _ = keys.unregister(SHOT_KEY);
                }
                return Err(AppError::Config(format!(
                    "{shortcut} is in use. Release this shortcut and retry."
                )));
            }
        }
        REGISTERED.store(true, SeqCst);
    }
    Ok(())
}

pub fn start(app: &AppHandle) {
    if preferences(&app.state::<AppState>()).is_ok_and(|p| p.game_capture) {
        if let Err(e) = configure(app, true) {
            let _ = app.emit_to("main", "capture-error", e.to_string());
        }
    }
}

pub fn active() -> bool { VIDEO.load(SeqCst) || PHOTO.load(SeqCst) }

pub fn finishing() -> bool {
    STOP.store(true, SeqCst);
    VIDEO.load(SeqCst) || PHOTO.load(SeqCst)
}

#[test]
fn only_client_windows_are_supported() {
    assert!(client("RSDragonwilds-WinGDK-Shipping.exe"));
    assert!(client("RSDragonwilds-Win64-Shipping.exe"));
    for exe in [
        "RSDragonwildsServer.exe",
        "Dragonwilds Sync.exe",
        "chrome.exe",
        "RSDragonwilds-helper.exe",
    ] {
        assert!(!client(exe));
    }
}

#[test]
#[ignore = "Windows desktop smoke test with a synthetic window only"]
fn test_private_window_capture() {
    let Some(output) = std::env::var_os("SYNC_QA_CAPTURE") else {
        return;
    };
    use std::ffi::c_void;
    type Handle = *mut c_void;
    #[link(name = "user32")]
    extern "system" {
        fn CreateWindowExW(
            ex: u32,
            class: *const u16,
            name: *const u16,
            style: u32,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            parent: Handle,
            menu: Handle,
            instance: Handle,
            param: Handle,
        ) -> Handle;
        fn SetWindowTextW(hwnd: Handle, text: *const u16) -> i32;
        fn ShowWindow(hwnd: Handle, mode: i32) -> i32;
        fn UpdateWindow(hwnd: Handle) -> i32;
        fn SetWindowPos(
            hwnd: Handle,
            after: Handle,
            x: i32,
            y: i32,
            w: i32,
            h: i32,
            flags: u32,
        ) -> i32;
        fn InvalidateRect(hwnd: Handle, area: Handle, erase: i32) -> i32;
        fn DestroyWindow(hwnd: Handle) -> i32;
    }
    struct Sample(Handle);
    impl Drop for Sample {
        fn drop(&mut self) {
            unsafe {
                DestroyWindow(self.0);
            }
        }
    }
    let class: Vec<_> = "STATIC\0".encode_utf16().collect();
    let title: Vec<_> = "Sync capture test\0".encode_utf16().collect();
    let null = std::ptr::null_mut();
    let sample = Sample(unsafe {
        CreateWindowExW(
            0x08000080,
            class.as_ptr(),
            title.as_ptr(),
            0x80000001,
            30,
            40,
            480,
            270,
            null,
            null,
            null,
            null,
        )
    });
    assert!(!sample.0.is_null());
    unsafe {
        SetWindowPos(sample.0, 1usize as Handle, 0, 0, 0, 0, 0x13);
        ShowWindow(sample.0, 8);
        InvalidateRect(sample.0, null, 1);
        UpdateWindow(sample.0);
        thread::sleep(Duration::from_millis(350));
    }
    let window = Window::from_raw_hwnd(sample.0);
    for movie in [false, true] {
        let start = Instant::now();
        let file = record(
            window,
            Path::new(&output),
            movie,
            || {
                let label: Vec<_> =
                    format!("Sync recording test {}\0", start.elapsed().as_millis())
                        .encode_utf16()
                        .collect();
                unsafe {
                    SetWindowTextW(sample.0, label.as_ptr());
                    InvalidateRect(sample.0, null, 1);
                    UpdateWindow(sample.0);
                }
                start.elapsed() > Duration::from_secs(4)
            },
            || {},
        )
        .unwrap();
        let bytes = fs::read(&file).unwrap();
        if movie {
            assert!(bytes.windows(4).any(|s| s == b"moov"));
        } else {
            assert!(bytes.starts_with(b"\x89PNG"));
        }
        println!("Generated test {} bytes at {}", bytes.len(), file.display());
    }
}
