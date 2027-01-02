//! Derive tabs from the deployed mod trees only. Never register paths from mod metadata.
use crate::{models::ModLogSourceRecord, AppResult, AppState};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::State;

fn plain(p: &Path) -> bool {
    crate::companion::linked(p).is_ok_and(|link| !link)
}

fn label(root: &Path, folder: &str) -> String {
    let file = root.join("ID.txt");
    if plain(&file)
        && file
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() < 32768)
    {
        if let Ok(txt) = fs::read_to_string(file) {
            for line in txt.trim_start_matches('\u{feff}').lines() {
                if let Some((k, v)) = line.split_once([':', '=']) {
                    let name = v.trim();
                    if k.trim().eq_ignore_ascii_case("name")
                        && !name.is_empty()
                        && name.len() <= 80
                        && !name.chars().any(char::is_control)
                    {
                        return name.into();
                    }
                }
            }
        }
    }
    folder.into()
}

fn priority(file: &Path, folder: &str) -> Option<u8> {
    let ext = file.extension()?.to_str()?.to_ascii_lowercase();
    let stem = file.file_stem()?.to_str()?.to_ascii_lowercase();
    if stem.starts_with('.')
        || stem.split(['.', '-', '_', ' ']).any(|s| {
            matches!(
                s,
                "old"
                    | "previous"
                    | "prev"
                    | "backup"
                    | "bak"
                    | "archived"
                    | "changes"
                    | "crash"
                    | "history"
                    | "disabled"
            ) || (!s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
        })
    {
        return None;
    }
    if !matches!(ext.as_str(), "log" | "jsonl")
        && !(ext == "txt" && (stem == "log" || stem.ends_with("_log") || stem.ends_with(".log")))
    {
        return None;
    }
    Some(if stem.eq_ignore_ascii_case(folder) {
        3
    } else if matches!(
        stem.as_str(),
        "runtime" | "main" | "nativebridge" | "latest" | "current"
    ) {
        2
    } else {
        1
    })
}

fn primary(root: &Path, folder: &str) -> Option<PathBuf> {
    if folder.eq_ignore_ascii_case("SettingsMenu") {
        let log = root.join("SettingsMenu.log");
        return (log.is_file() && plain(&log) && crate::server_install::guard(root, &log).is_ok()).then_some(log);
    }
    let mut choices = Vec::new();
    let mut locations=vec!["", "logs", "log", "runtime/logs", "runtime/live"];
    if !cfg!(windows) {locations.extend(["Logs","Log","runtime/Logs","Runtime/Logs","Runtime/Live"]);}
    for sub in locations {
        let dir = root.join(sub);
        if !dir.is_dir() || crate::server_install::guard(root, &dir).is_err() {
            continue;
        }
        let Ok(files) = fs::read_dir(dir) else {
            continue;
        };
        for entry in files.flatten().take(512) {
            let p = entry.path();
            let Some(rank) = priority(&p, folder) else {
                continue;
            };
            if !entry.file_type().is_ok_and(|t| t.is_file()) || !plain(&p) {
                continue;
            }
            if let Ok(time) = entry.metadata().and_then(|m| m.modified()) {
                choices.push((rank, time, p));
            }
        }
    }
    choices.into_iter().max().map(|(_, _, p)| p)
}

type Links = std::collections::HashMap<PathBuf, (PathBuf, Option<String>)>;
fn scan(bin: &Path, links: &Links) -> Vec<ModLogSourceRecord> {
    let mods = bin.join("ue4ss/Mods");
    let mut result = Vec::new();
    for base in [mods.clone(), mods.join("RuneSchema/mods")] {
        if crate::server_install::guard(bin, &base).is_err() {
            continue;
        }
        let Ok(entries) = fs::read_dir(base) else {
            continue;
        };
        for e in entries.flatten().take(1024) {
            let dir = e.path();
            let folder = e.file_name().to_string_lossy().to_string();
            let lower = folder.to_ascii_lowercase();
            if lower.starts_with('.')
                || lower.ends_with(".disabled")
                || matches!(
                    lower.as_str(),
                    "runeschema" | "rsdwsync" | "shared" | "logs" | "backups" | "disabled"
                )
            {
                continue;
            }
            // Sync deploys managed mods as junctions. Resolve only the exact
            // links we own; nested links and arbitrary targets stay off limits.
            let (root, mod_id) = if plain(&dir) && e.file_type().is_ok_and(|t| t.is_dir()) {
                (dir.as_path(), None)
            } else if let Some((src, id)) = links.get(&dir) {
                if !src.is_absolute() || !plain(src) || !crate::runtime::same_link(src, &dir) {
                    continue;
                }
                (src.as_path(), id.clone())
            } else {
                continue;
            };
            let Some(p) = primary(root, &folder) else {
                continue;
            };
            let name = label(root, &folder);
            let id = format!(
                "auto-{}",
                hex::encode(Sha256::digest(
                    dir.to_string_lossy().to_lowercase().as_bytes()
                ))
            );
            result.push(ModLogSourceRecord {
                id,
                mod_name: folder,
                mod_id,
                label: name,
                notes: String::new(),
                path: p.to_string_lossy().into_owned(),
                created_at: String::new(),
            });
        }
    }
    result.sort_by_cached_key(|s| (s.label.to_lowercase(), s.path.to_lowercase()));
    result
}

#[tauri::command]
pub async fn detect_mod_logs(
    state: State<'_, AppState>,
    server: Option<String>,
) -> AppResult<Vec<ModLogSourceRecord>> {
    let (bin, platform) = if server.is_some() {
        (super::bin(&state, server.as_deref())?, None)
    } else {
        let game = state.active_installation()?;
        (PathBuf::from(game.binaries_dir), Some(game.platform))
    };
    let data = state.data_dir.clone();
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let entries: Vec<crate::models::DeploymentRecord> = if let Some(id) = server {
            db.get_setting(&format!("server-deployment:{id}"))
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default()
        } else {
            platform
                .and_then(|p| {
                    crate::deployer::read_manifest_for_platform(&data, p)
                        .ok()
                        .flatten()
                })
                .map(|m| m.entries)
                .unwrap_or_default()
        };
        let links = entries
            .into_iter()
            .filter(|e| e.link_type == "junction")
            .map(|e| {
                (
                    PathBuf::from(e.target_path),
                    (PathBuf::from(e.source_path), e.mod_id),
                )
            })
            .collect();
        scan(&bin, &links)
    })
    .await
    .map_err(|e| crate::AppError::Other(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn managed_mod_junction_must_still_match_the_deployment() {
        let dir = tempfile::tempdir().unwrap();
        let stage = dir.path().join("stage");
        let mods = dir.path().join("ue4ss/Mods");
        fs::create_dir_all(&mods).unwrap();
        fs::create_dir(&stage).unwrap();
        fs::write(stage.join("runtime.log"), "hello").unwrap();
        let target = mods.join("Example");
        crate::deployer::create_dir_link(&stage, &target).unwrap();
        assert!(scan(dir.path(), &Links::new()).is_empty());
        let links = Links::from([(target.clone(), (stage.clone(), Some("managed".into())))]);
        let found = scan(dir.path(), &links);
        assert_eq!(found[0].mod_id.as_deref(), Some("managed"));
        assert_eq!(Path::new(&found[0].path), stage.join("runtime.log"));
        crate::deployer::remove_dir_link(&target).unwrap();
        let other = dir.path().join("unrelated");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("runtime.log"), "other").unwrap();
        crate::deployer::create_dir_link(&other, &target).unwrap();
        assert!(scan(dir.path(), &links).is_empty());
        crate::deployer::remove_dir_link(&target).unwrap();
    }
    #[test]
    fn settings_menu_only_tracks_its_consolidated_log() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::write(root.join("NativeBridge.log"), "legacy").unwrap();
        assert!(primary(root, "SettingsMenu").is_none());
        let log = root.join("SettingsMenu.log");
        fs::write(&log, "current").unwrap();
        assert_eq!(primary(root, "SettingsMenu"), Some(log));
    }

    #[test]
    fn finds_both_loaders_skips_rotations_and_tracks_uninstall() {
        let dir = tempfile::tempdir().unwrap();
        let mods = dir.path().join("ue4ss/Mods");
        let put = |s: &str, text: &str| {
            let p = mods.join(s);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, text).unwrap()
        };
        for f in [
            "JBM/NativeBridge.log",
            "JBM/NativeBridge.prev.log",
            "RuneSchema/RuneSchema.log",
            "RuneSchema/RSDiagLog.jsonl",
            "Shared/inactive.log",
            "Menu/Menu.log",
            "Menu/changes.log",
            "Some/old.log",
            "Some/Foo.2.log",
            "Some/config.txt",
            "Some/crash.dmp",
            "RuneSchema/mods/Example/Logs/runtime.log",
        ] {
            put(f, "")
        }
        put("RuneSchema/mods/Example/ID.txt", "Name: Example mod");
        let a = scan(dir.path(), &Links::new());
        assert_eq!(a.len(), 3);
        assert_eq!(a[0].label, "Example mod");
        assert!(a[1].path.ends_with("NativeBridge.log"));
        assert!(a[2].path.ends_with("Menu.log"));
        fs::remove_file(mods.join("JBM/NativeBridge.log")).unwrap();
        assert_eq!(scan(dir.path(), &Links::new()).len(), 2);
        put("JBM/Logs/main.log", "ready");
        let b = scan(dir.path(), &Links::new());
        assert_eq!(a[1].id, b[1].id);
        assert!(b[1].path.ends_with("main.log"));
    }
}
