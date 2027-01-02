//! A single outgoing subscription. Credentials never enter the profile database.
use crate::{
    models::{GamePlatform, ProfileRecord},
    sync_service::{self, SyncResult},
    AppError, AppResult, AppState,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{Mutex as Gate, Notify};

const KEY: &str = "follow_world_v1";
#[derive(Default)]
pub struct Follow {
    pub gate: Gate<()>,
    interrupt: Notify,
    pub check: Notify,
    status: Mutex<String>,
}

#[derive(Deserialize, Serialize)]
struct Choice {
    profile: String,
    platform: GamePlatform,
    locked: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    profile_id: Option<String>,
    message: String,
    local: bool,
}
fn selection(s: &AppState) -> AppResult<Option<Choice>> {
    let value = s.db.get_setting(KEY)?.unwrap_or_default();
    if value.is_empty() {
        return Ok(None);
    }
    Ok(Some(serde_json::from_str(&value)?))
}

fn vault(s: &AppState, p: &ProfileRecord) -> AppResult<keyring::Entry> {
    let scope = format!(
        "{}\0{}\0{}\0{}",
        s.data_dir.display(),
        p.id,
        p.sync_endpoint.as_deref().unwrap_or(""),
        p.server_world_id.as_deref().unwrap_or("")
    );
    keyring::Entry::new(
        "dragonwilds-sync-follow",
        &hex::encode(Sha256::digest(scope)),
    )
    .map_err(|_| AppError::Other("Windows Credential Manager unavailable.".into()))
}

fn forget(s: &AppState, choice: &Choice) {
    if choice.locked {
        if let Ok(p) = s.db.get_profile(&choice.profile) {
            if let Ok(v) = vault(s, &p) {
                let _ = v.delete_credential();
            }
        }
    }
}
fn ready() -> String {
    format!(
        "Up to date · Checked {} · Every 30 seconds",
        chrono::Local::now().format("%H:%M:%S")
    )
}
pub fn remember(
    s: &AppState,
    f: &Follow,
    p: &ProfileRecord,
    platform: GamePlatform,
    password: &str,
) -> AppResult<()> {
    let old = selection(s)?;
    let choice = Choice {
        profile: p.id.clone(),
        platform,
        locked: !password.is_empty(),
    };
    if choice.locked {
        vault(s, p)?.set_password(password).map_err(|_| {
            AppError::Other(
                "Files synced, but Windows could not save this connection. Reconnect to retry."
                    .into(),
            )
        })?;
    }
    s.db.set_setting(KEY, &serde_json::to_string(&choice)?)?;
    if let Some(previous) = old.filter(|old| old.profile != p.id || !choice.locked) {
        forget(s, &previous)
    }
    *f.status.lock().unwrap() = ready();
    Ok(())
}
#[tauri::command]
pub fn follow_status(state: State<'_, AppState>, follow: State<'_, Follow>) -> AppResult<Status> {
    let profile_id = selection(&state)?.map(|c| c.profile);
    let local = profile_id
        .as_ref()
        .and_then(|id| state.db.get_profile(id).ok())
        .and_then(|p| p.sync_endpoint)
        .and_then(|ep| url::Url::parse(&ep).ok())
        .is_some_and(|url| sync_service::private_host(&url));
    let message = follow.status.lock().unwrap().clone();
    Ok(Status {
        profile_id,
        message,
        local,
    })
}
#[tauri::command]
pub async fn follow_control(
    state: State<'_, AppState>,
    follow: State<'_, Follow>,
    disconnect: bool,
) -> AppResult<()> {
    if disconnect {
        follow.interrupt.notify_one();
        let _lock = follow.gate.lock().await;
        let old = selection(&state)?;
        state.db.set_setting(KEY, "")?;
        if let Some(old) = old {
            forget(&state, &old)
        }
        follow.status.lock().unwrap().clear();
    } else {
        follow.check.notify_one();
    }
    Ok(())
}

pub(crate) fn current(s: &AppState, id: &str) -> AppResult<ProfileRecord> {
    if !selection(s)?.is_some_and(|c| c.profile == id) {
        return Err(AppError::Other("Reconnect to this profile first.".into()));
    }
    let p = s.db.get_profile(id)?;
    if !p.is_server_profile || p.sync_endpoint.is_none() || p.server_world_id.is_none() {
        return Err(AppError::Other("Choose a synced server profile.".into()));
    }
    Ok(p)
}
async fn refresh(s: &AppState, c: &Choice) -> AppResult<(SyncResult, bool)> {
    let p = current(s, &c.profile)?;
    let password = if c.locked {
        vault(s, &p)?
            .get_password()
            .map_err(|_| AppError::Other("Reconnect with the server password.".into()))?
    } else {
        String::new()
    };
    let result = sync_service::sync_remote_world_to_profile(
        &s.db,
        Path::new(&s.staging_root()?),
        p.sync_endpoint.as_deref().unwrap(),
        p.server_world_id.as_deref().unwrap(),
        &password,
        c.platform,
        None,
        |_| {},
    )
    .await?;
    let changed = result.profile.updated_at != p.updated_at;
    Ok((result, changed))
}
pub fn start(app: &AppHandle) {
    app.manage(Follow::default());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let s = app.state::<AppState>();
        let f = app.state::<Follow>();
        loop {
            {
                let _lock = f.gate.lock().await;
                if let Ok(Some(c)) = selection(&s) {
                    *f.status.lock().unwrap() = "Checking for changes…".into();
                    tokio::select! {
                        _=f.interrupt.notified()=>{},
                        result=refresh(&s,&c)=>{
                            let msg=match result {
                                Ok((result,changed))=>{
                                    if changed {let _=app.emit("network-profile-changed",result.profile.id);}
                                    ready()
                                }
                                Err(e)=>format!("{e} · Retrying in 30 seconds")
                            };
                            *f.status.lock().unwrap()=msg;
                        }
                    }
                }
            }
            tokio::select! {
                _=tokio::time::sleep(Duration::from_secs(30))=>{},
                _=f.check.notified()=>{},
                _=f.interrupt.notified()=>{},
            }
        }
    });
}
