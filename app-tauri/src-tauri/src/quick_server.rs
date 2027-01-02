//! One-click setup uses the normal managed profile and SteamCMD paths.
use crate::{
    db::Database, models::ServerWorldRecord, profile_scan, server_install, AppError, AppResult,
};
use std::{
    fs,
    io::Write,
    net::{TcpListener, UdpSocket},
    path::Path,
};

fn choose_ports(
    worlds: &[ServerWorldRecord],
    available: impl Fn(u16, u16, u16) -> bool,
) -> AppResult<(u16, u16, u16)> {
    let used = |port| {
        worlds
            .iter()
            .any(|w| [w.game_port, w.query_port, w.rest_api_port].contains(&port))
    };
    (0..512)
        .map(|i| (7777 + i * 10, 27015 + i, 7779 + i * 10))
        .find(|&(game, query, rest)| {
            !used(game) && !used(query) && !used(rest) && available(game, query, rest)
        })
        .ok_or_else(|| {
            AppError::Config("No free server ports. Use Custom setup to choose ports.".into())
        })
}

pub(crate) fn create(db: &Database, data: &Path) -> AppResult<ServerWorldRecord> {
    let worlds = db.list_server_worlds()?;
    let (game, query, rest) = choose_ports(&worlds, |game, query, rest| {
        UdpSocket::bind(("0.0.0.0", game)).is_ok()
            && UdpSocket::bind(("0.0.0.0", query)).is_ok()
            && TcpListener::bind(("127.0.0.1", rest)).is_ok()
    })?;
    let folder = data
        .join("RSDW/Profiles")
        .join(uuid::Uuid::new_v4().to_string());
    server_install::guard(data, &folder)?;
    profile_scan::validate_folder(db, &folder)?;
    let mut w = profile_scan::profile(&folder);
    w.inherited = false;
    w.name = (1..)
        .map(|i| format!("Dragonwilds {i}"))
        .find(|name| !worlds.iter().any(|w| w.name.eq_ignore_ascii_case(name)))
        .unwrap();
    w.game_port = game;
    w.query_port = query;
    w.rest_api_port = rest;
    // A new local profile never opts a player in to remote access or file sharing.
    w.rest_api_enabled = false;
    w.sync_enabled = false;
    if !db.insert_server_pair(&w, false)? {
        return Err(AppError::Config(
            "This server profile already exists.".into(),
        ));
    }
    db.get_server_world(&w.id)
}

/// Only seed a new managed server. A second SteamCMD run must preserve all user edits.
pub(crate) fn initialize(w: &ServerWorldRecord) -> AppResult<()> {
    if w.inherited {
        return Ok(());
    }
    let root = Path::new(&w.install_dir);
    let target = root.join("RSDragonwilds/Saved/Config/WindowsServer/DedicatedServer.ini");
    server_install::guard(root, &target)?;
    if target.try_exists()? {
        return Ok(());
    }
    let template = root.join("DefaultDedicatedServer.ini");
    server_install::guard(root, &template)?;
    let contents = match fs::read_to_string(template) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.into()),
    };
    let name = w.name.replace(['\r', '\n', '"'], " ");
    let settings = [
        ("ServerName", name),
        ("PublicPort", w.game_port.to_string()),
        ("RESTAPIPort", w.rest_api_port.to_string()),
        (
            "RESTAPIEnabled",
            if w.rest_api_enabled { "True" } else { "False" }.into(),
        ),
        ("RCONEnabled", "False".to_string()),
    ];
    let header = "[/Script/Dominion.DedicatedServerSettings]";
    let mut lines: Vec<_> = contents
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::to_owned)
        .collect();
    let mut start = lines
        .iter()
        .position(|l| l.trim().eq_ignore_ascii_case(header))
        .unwrap_or_else(|| {
            lines.push(header.into());
            lines.len() - 1
        })
        + 1;
    while start < lines.len() && !lines[start].trim_start().starts_with('[') {
        if lines[start].split_once('=').is_some_and(|(key, _)| {
            settings
                .iter()
                .any(|(k, _)| key.trim().eq_ignore_ascii_case(k))
        }) {
            lines.remove(start);
        } else {
            start += 1;
        }
    }
    lines.splice(
        start..start,
        settings.into_iter().map(|(k, v)| format!("{k}={v}")),
    );
    let dir = target.parent().unwrap();
    fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    write!(tmp, "{}\r\n", lines.join("\r\n"))?;
    tmp.persist_noclobber(target)
        .map_err(|e| AppError::Io(e.error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn private_profiles_are_distinct_and_do_not_replace_settings() {
        let tmp = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let a = create(&db, tmp.path()).unwrap();
        let b = create(&db, tmp.path()).unwrap();
        assert!(!a.inherited && !a.rest_api_enabled && !a.sync_enabled);
        assert_ne!(a.name, b.name);
        assert_ne!(a.game_port, b.game_port);
        assert_ne!(a.query_port, b.query_port);
        assert_ne!(a.profile_id, b.profile_id);
        let profile = db.get_profile(&a.profile_id).unwrap();
        assert_eq!(profile.server_world_id.as_ref(), Some(&a.id));
        assert!(profile.is_server_profile && !profile.exclude_masters);
        let root = Path::new(&a.install_dir);
        fs::create_dir_all(root).unwrap();
        fs::write(root.join("DefaultDedicatedServer.ini"),"[/Script/Dominion.DedicatedServerSettings]\nPublicPort=42\nRESTAPIEnabled=True\nExtra=keep\n[Other]\nPublicPort=42\n").unwrap();
        initialize(&a).unwrap();
        let cfg = crate::world_manager::dedicated_server_ini_path(root);
        let text = fs::read_to_string(&cfg).unwrap();
        assert!(
            text.contains("Extra=keep")
                && text.contains("RESTAPIEnabled=False")
                && !text.contains("RESTAPIEnabled=True")
        );
        assert_eq!(text.matches("PublicPort=42").count(), 1);
        assert!(text.contains(&format!("PublicPort={}", a.game_port)));
        assert!(text.contains(&format!("ServerName={}", a.name)));
        fs::write(&cfg, "custom").unwrap();
        initialize(&a).unwrap();
        assert_eq!(fs::read_to_string(&cfg).unwrap(), "custom");
        assert!(choose_ports(&[a, b], |_, _, _| false).is_err());
    }
}
