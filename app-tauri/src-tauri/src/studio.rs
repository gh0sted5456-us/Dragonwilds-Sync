//! Route .fomodproj activation into the inline editor.
//! Editing in Sync never starts a window or takes a native editor lock.
use std::{path::Path, sync::Mutex};
use tauri::{Emitter, Manager, State};

#[derive(Default)]
pub struct Studio {
    pending: Mutex<Option<String>>,
}

pub fn forward(app: &tauri::AppHandle, args: &[String]) {
    if let Some(file) = args
        .windows(2)
        .find(|pair| pair[0] == "--builder-project")
        .map(|pair| &pair[1])
    {
        let path = Path::new(file);
        if path.is_absolute() && file.to_ascii_lowercase().ends_with(".fomodproj") && path.is_file()
        {
            *app.state::<Studio>().pending.lock().unwrap() = Some(file.clone());
            let _ = app.emit_to("main", "builder-project", ());
        }
    }
}

#[tauri::command]
pub fn take_builder_project(studio: State<'_, Studio>) -> Option<String> {
    studio.pending.lock().unwrap().take()
}
