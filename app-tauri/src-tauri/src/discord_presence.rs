use crate::{AppError, AppResult, AppState};
use discord_rich_presence::{
    activity::{Activity, Timestamps},
    DiscordIpc, DiscordIpcClient,
};
use tauri::{AppHandle, Manager, State};

const SETTING: &str = "discord_presence_application";
const DEFAULT_APPLICATION_ID: &str = "1537292761303097364";

fn configured_application_id(state: &AppState) -> AppResult<String> {
    Ok(state
        .db
        .get_setting(SETTING)?
        .unwrap_or_else(|| DEFAULT_APPLICATION_ID.to_owned()))
}

pub struct Presence {
    id: String,
    client: DiscordIpcClient,
    started: i64,
}

impl Drop for Presence {
    fn drop(&mut self) {
        let _ = self.client.clear_activity();
        let _ = self.client.close();
    }
}

fn application_id(input: &str) -> AppResult<&str> {
    let id = input.trim();
    if id.is_empty()
        || (id.bytes().all(|c| c.is_ascii_digit())
            && id.parse::<u64>().is_ok_and(|value| value > 0))
    {
        return Ok(id);
    }
    Err(AppError::Config(
        "Use the numeric Discord Application ID, or leave it blank to disable presence.".into(),
    ))
}

#[tauri::command]
pub fn get_discord_presence(state: State<'_, AppState>) -> AppResult<String> {
    configured_application_id(&state)
}

#[tauri::command]
pub fn save_discord_presence(
    state: State<'_, AppState>,
    application: Option<String>,
) -> AppResult<String> {
    let id = application_id(application.as_deref().unwrap_or(DEFAULT_APPLICATION_ID))?;
    state.db.set_setting(SETTING, id)?;
    Ok(id.to_owned())
}

fn clean_title(input: &str) -> Option<String> {
    if input.contains(['\\', '@']) || input.contains("://") || input.contains("www.") {
        return None;
    }
    let mut out = String::new();
    for ch in input
        .trim()
        .chars()
        .filter(|c| !c.is_control() && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
    {
        if out.len() + ch.len_utf8() > 94 {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    (!out.trim().is_empty()).then_some(out)
}

fn lines(
    view: &str,
    store: Option<&str>,
    provider: Option<&str>,
    title: Option<&str>,
    count: Option<u32>,
) -> (String, String) {
    let provider = match provider {
        Some("nexus") => Some("Nexus Mods"),
        Some("curseforge") => Some("CurseForge"),
        Some("github") => Some("GitHub"),
        _ => None,
    };
    let activity = match view {
        "launching" => "Launching RuneScape: Dragonwilds",
        "catalog" | "nexus" => "Browsing mods",
        "files" => "Choosing mod files",
        "web" => "Browsing mod sites",
        "profiles" => "Managing load order",
        "servers" => "Managing dedicated servers",
        "sync" => "Joining and syncing",
        "network" => "Managing local sharing",
        "saves" => "Managing saves and worlds",
        "builder" => "Building a character",
        "convert" => "Converting saves",
        "clean" | "cleanup" => "Cleaning saves",
        "backups" => "Reviewing backups",
        "captures" => "Reviewing captures",
        "author" => "Creating mods",
        "crashes" => "In Help Center",
        "settings" => "Configuring Sync",
        "home" => "At home in Sync",
        "community" => "Exploring community picks",
        _ => "In Dragonwilds: Sync",
    };
    let mut context = Vec::new();
    if let Some(s) = store {
        context.push(s.to_owned())
    }
    let mut details = activity.to_owned();
    if matches!(view, "nexus" | "profiles" | "files" | "catalog" | "web") {
        if let Some(source) = provider {
            context.push(source.to_owned());
            if matches!(view, "nexus" | "profiles" | "files") {
                if let Some(name) = title.and_then(clean_title) {
                    details = if view == "files" {
                        format!("Files for {name}")
                    } else {
                        format!("Viewing {name}")
                    };
                }
            }
        }
    }
    if matches!(view, "home" | "profiles") && provider.is_none() {
        if let Some(n) = count {
            context.push(format!("{n} mod{} enabled", if n == 1 { "" } else { "s" }))
        }
    }
    (details, context.join(" · "))
}

#[tauri::command]
pub async fn refresh_discord_presence(
    app: AppHandle,
    view: String,
    show_store: Option<bool>,
    provider: Option<String>,
    title: Option<String>,
    count: Option<u32>,
    world_details: Option<bool>,
    world_names: Option<bool>,
) -> AppResult<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let mut active = state
            .discord_presence
            .lock()
            .map_err(|_| AppError::Other("Discord presence state unavailable.".into()))?;
        let id = configured_application_id(&state)?;
        let store = if show_store.unwrap_or(true) {
            use crate::models::GamePlatform;
            Some(match state.active_platform()? {
                GamePlatform::Steam => "Steam",
                GamePlatform::Epic => "Epic Games",
                GamePlatform::GamePass => "Game Pass",
            })
        } else {
            None
        };
        if active
            .as_ref()
            .is_some_and(|connection| connection.id != id)
        {
            *active = None;
        }
        if id.is_empty() {
            return Ok(false);
        }
        if active.is_none() {
            let Ok(mut client) = DiscordIpcClient::new(&id) else {
                return Ok(false);
            };
            if client.connect().is_err() {
                return Ok(false);
            }
            *active = Some(Presence {
                id,
                client,
                started: chrono::Utc::now().timestamp(),
            });
        }
        let playing = crate::game_presence::activity(store,world_details==Some(true),world_names==Some(true));
        let (details,context,started) = if let Some((details,context,start))=playing {
            (details,context,Some(start))
        }else{
            let (details,context)=lines(&view, store, provider.as_deref(), title.as_deref(), count);
            (details,context,None)
        };
        let connected = active.as_mut().is_some_and(|connection| {
            let mut activity = Activity::new()
                .details(&details)
                .timestamps(Timestamps::new().start(started.unwrap_or(connection.started)));
            if !context.is_empty() {
                activity = activity.state(&context);
            }
            connection.client.set_activity(activity).is_ok()
        });
        if !connected {
            *active = None;
        }
        Ok(connected)
    })
    .await
    .map_err(|_| AppError::Other("Discord presence could not be refreshed.".into()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_activity_is_scoped_and_bounded() {
        let (a, b) = lines(
            "nexus",
            Some("Game Pass"),
            Some("nexus"),
            Some("RSDW Dev Kit"),
            None,
        );
        assert_eq!(a, "Viewing RSDW Dev Kit");
        assert_eq!(b, "Game Pass · Nexus Mods");
        let (a, b) = lines("files", None, Some("curseforge"), Some("Mod Menu"), None);
        assert_eq!(a, "Files for Mod Menu");
        assert_eq!(b, "CurseForge");
        assert_eq!(
            lines("profiles", Some("Steam"), None, None, Some(1)).1,
            "Steam · 1 mod enabled"
        );
        for view in ["servers", "saves", "web", "settings", "other"] {
            assert!(!lines(view, None, Some("nexus"), Some("secret"), None)
                .0
                .contains("secret"));
        }
        assert!(clean_title("https://example.com/?token=123").is_none());
        assert!(clean_title(r"D:\Mods\My mod").is_none());
        assert!(clean_title(&"世界".repeat(100)).unwrap().len() < 100);
    }

    #[test]
    fn accepts_application_ids_and_explicit_disable() {
        assert_eq!(
            application_id(" 123456789012345678 ").unwrap(),
            "123456789012345678"
        );
        assert_eq!(application_id(" ").unwrap(), "");
        assert!(application_id("https://discord.gg/example").is_err());
        assert!(application_id("0").is_err());
    }
}
