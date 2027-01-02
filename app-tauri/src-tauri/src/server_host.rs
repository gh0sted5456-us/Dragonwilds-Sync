use crate::db::Database;
use crate::deployer::DeploySummary;
use crate::error::{AppError, AppResult};
use crate::models::{GamePlatform, ServerWorldRecord};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const DRAGONWILDS_SERVER_APP_ID: &str = "4019830";
const MAX_RING_LINES: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerRuntimeStatus {
    pub world_id: String,
    pub running: bool,
    pub pid: Option<u32>,
    pub has_binary: bool,
    pub installing: bool,
    pub binary_path: String,
    pub log_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerLogEvent {
    pub world_id: String,
    pub line: String,
}

#[derive(Default)]
pub struct ServerManager {
    operation: std::sync::atomic::AtomicBool,
    installing: Mutex<Option<String>>,
    procs: Mutex<HashMap<String, Child>>,
    logs: Mutex<HashMap<String, VecDeque<String>>>,
}

pub struct Operation<'a>(&'a std::sync::atomic::AtomicBool);
impl Drop for Operation<'_> {
    fn drop(&mut self) {
        self.0.store(false, std::sync::atomic::Ordering::Release)
    }
}
pub struct InstallGuard<'a>(&'a Mutex<Option<String>>);
impl Drop for InstallGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut pending) = self.0.lock() { *pending = None; }
    }
}
impl ServerManager {
    pub fn installing(&self, id: &str) -> AppResult<InstallGuard<'_>> {
        *self.installing.lock().map_err(|e|AppError::Other(e.to_string()))? = Some(id.to_owned());
        Ok(InstallGuard(&self.installing))
    }
    pub fn exclusive(&self) -> AppResult<Operation<'_>> {
        self.operation
            .compare_exchange(
                false,
                true,
                std::sync::atomic::Ordering::AcqRel,
                std::sync::atomic::Ordering::Acquire,
            )
            .map_err(|_| {
                AppError::Config(
                    "Another server operation is in progress. Wait for the console to finish."
                        .into(),
                )
            })?;
        Ok(Operation(&self.operation))
    }
    pub fn require_stopped(&self, w: &ServerWorldRecord) -> AppResult<()> {
        let mut sys = sysinfo::System::new();
        sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
        let root = std::fs::canonicalize(&w.install_dir).ok();
        if self.is_running(&w.id)
            || sys.processes().values().any(|p| {
                let name = p.name().to_string_lossy().to_ascii_lowercase();
                (name == "rsdragonwildsserver.exe"
                    || name == "rsdragonwildsserver-win64-shipping.exe")
                    && p.exe()
                        .and_then(|exe| std::fs::canonicalize(exe).ok())
                        .is_none_or(|exe| root.as_ref().is_some_and(|dir| exe.starts_with(dir)))
            })
        {
            return Err(AppError::Config(
                "This server is already running. Stop it in the application that started it first."
                    .into(),
            ));
        }
        Ok(())
    }

    pub fn new() -> Self {
        Self::default()
    }

    pub fn push_log(&self, world_id: &str, line: &str) -> String {
        let stamped = format!("[{}] {}", Utc::now().format("%H:%M:%S"), line);
        if let Ok(mut map) = self.logs.lock() {
            let buf = map.entry(world_id.to_string()).or_default();
            buf.push_back(stamped.clone());
            while buf.len() > MAX_RING_LINES {
                buf.pop_front();
            }
        }
        stamped
    }

    pub fn get_logs(&self, world_id: &str) -> Vec<String> {
        self.logs
            .lock()
            .ok()
            .and_then(|m| m.get(world_id).map(|b| b.iter().cloned().collect()))
            .unwrap_or_default()
    }

    pub fn status(&self, world: &ServerWorldRecord) -> ServerRuntimeStatus {
        let bin = server_binary_path(Path::new(&world.install_dir));
        let (running, pid) = if let Ok(mut map) = self.procs.lock() {
            if let Some(child) = map.get_mut(&world.id) {
                match child.try_wait() {
                    Ok(None) => (true, Some(child.id())),
                    _ => {
                        map.remove(&world.id);
                        (false, None)
                    }
                }
            } else {
                (false, None)
            }
        } else {
            (false, None)
        };

        let log_count = self
            .logs
            .lock()
            .ok()
            .and_then(|m| m.get(&world.id).map(|b| b.len()))
            .unwrap_or(0);

        ServerRuntimeStatus {
            world_id: world.id.clone(),
            running,
            pid,
            has_binary: bin.is_file(),
            installing: self.installing.lock().is_ok_and(|pending| pending.as_deref() == Some(world.id.as_str())),
            binary_path: bin.to_string_lossy().to_string(),
            log_count,
        }
    }

    #[cfg(windows)]
    pub fn any_running(&self) -> bool {
        self.procs.lock().is_ok_and(|mut children|
            children.values_mut().any(|child| matches!(child.try_wait(), Ok(None))))
    }

    pub fn is_running(&self, world_id: &str) -> bool {
        if let Ok(mut map) = self.procs.lock() {
            if let Some(child) = map.get_mut(world_id) {
                if let Ok(None) = child.try_wait() {
                    return true;
                }
                map.remove(world_id);
            }
        }
        false
    }

    pub fn start_server<F>(
        self: &Arc<Self>,
        db: &Database,
        world: &ServerWorldRecord,
        on_log: F,
    ) -> AppResult<ServerRuntimeStatus>
    where
        F: Fn(ServerLogEvent) + Send + Sync + 'static,
    {
        let _guard = self.exclusive()?;
        if self.is_running(&world.id) {
            return Ok(self.status(world));
        }
        self.require_stopped(world)?;

        let bin = server_binary_path(Path::new(&world.install_dir));
        if !bin.is_file() {
            return Err(AppError::NotFound(format!(
                "Dedicated server binary not found at {}. Install via SteamCMD or select the server folder first.",
                bin.display()
            )));
        }

        // Deploy earmarked server profile mods cleanly before launch (preserving server version.dll!)
        if world.mods_enabled && (!world.inherited || crate::network::receives_into(db,&world.profile_id)?) {
            let deployed_count = deploy_mods_to_server(db, world)?;
            let msg = self.push_log(
                &world.id,
                &format!("Synced {deployed_count} mod item(s) from earmarked profile into server."),
            );
            on_log(ServerLogEvent {
                world_id: world.id.clone(),
                line: msg,
            });
        } else {
            // Unpaired inherited installations keep their own mods.
            deploy_server_settings(db,world)?;
        }

        if world.mods_enabled {crate::server_roles::apply(db,world)?;}
        let args = build_server_args(world);
        let start_msg = self.push_log(&world.id, &format!("Starting {}", bin.display()));
        on_log(ServerLogEvent {
            world_id: world.id.clone(),
            line: start_msg,
        });

        let mut cmd = Command::new(&bin);
        cmd.args(&args)
            .current_dir(&world.install_dir)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| AppError::Other(format!("Failed to start dedicated server: {e}")))?;

        let _ = db.record_launch_session(&world.profile_id, &format!("Server: {}", world.name), GamePlatform::Steam);
        let on_log = Arc::new(on_log);
        if let Some(stdout) = child.stdout.take() {
            let mgr = Arc::clone(self);
            let wid = world.id.clone();
            let cb = Arc::clone(&on_log);
            std::thread::spawn(move || {
                let reader = BufReader::new(stdout);
                for bytes in reader.split(b'\n') {
                    let Ok(bytes) = bytes else { break };
                    let line = String::from_utf8_lossy(&bytes);
                    let trimmed = line.trim_end_matches(['\r', '\n']);
                    let stamped = mgr.push_log(&wid, trimmed);
                    cb(ServerLogEvent {
                        world_id: wid.clone(),
                        line: stamped,
                    });
                }
            });
        }
        if let Some(stderr) = child.stderr.take() {
            let mgr = Arc::clone(self);
            let wid = world.id.clone();
            let cb = Arc::clone(&on_log);
            std::thread::spawn(move || {
                let reader = BufReader::new(stderr);
                for bytes in reader.split(b'\n') {
                    let Ok(bytes) = bytes else { break };
                    let line = String::from_utf8_lossy(&bytes);
                    let trimmed = line.trim_end_matches(['\r', '\n']);
                    let stamped = mgr.push_log(&wid, &format!("[stderr] {trimmed}"));
                    cb(ServerLogEvent {
                        world_id: wid.clone(),
                        line: stamped,
                    });
                }
            });
        }

        match self.procs.lock() {
            Ok(mut map) => {
                map.insert(world.id.clone(), child);
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(AppError::Other(
                    "Internal server process lock error; terminated started server.".into(),
                ));
            }
        }

        Ok(self.status(world))
    }

    pub fn stop_server(&self, world: &ServerWorldRecord) -> AppResult<ServerRuntimeStatus> {
        let child = {
            let mut map = self.procs.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&world.id)
        };
        if let Some(mut child) = child {
            let pid = child.id();
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/T", "/F"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .output();
            }
            let _ = child.kill();
            let _ = child.wait();
            self.push_log(&world.id, &format!("Stopped dedicated server (PID {pid})."));
        }
        Ok(self.status(world))
    }

    pub fn stop_all(&self) {
        let running: Vec<(String, Child)> = {
            let mut map = self.procs.lock().unwrap_or_else(|e| e.into_inner());
            map.drain().collect()
        };
        for (id, mut child) in running {
            let pid = child.id();
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/T", "/F"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .output();
            }
            let _ = child.kill();
            let _ = child.wait();
            self.push_log(&id, &format!("Stopped dedicated server on exit (PID {pid})."));
        }
    }
}

pub fn server_binary_path(install_dir: &Path) -> PathBuf {
    let direct = install_dir.join("RSDragonwildsServer.exe");
    if direct.is_file() {
        return direct;
    }
    let shipping = install_dir
        .join("RSDragonwilds")
        .join("Binaries")
        .join("Win64")
        .join("RSDragonwildsServer-Win64-Shipping.exe");
    if shipping.is_file() {
        return shipping;
    }
    direct
}

pub fn build_server_args(world: &ServerWorldRecord) -> Vec<String> {
    let mut args = vec![
        "-server".into(),
        "-log".into(),
        "-stdout".into(),
        "-FullStdOutLogOutput".into(),
        format!("-port={}", world.game_port),
        format!("-queryport={}", world.query_port),
        format!("-RESTAPIPort={}", world.rest_api_port),
    ];
    if world.rest_api_enabled {
        args.push("-RESTAPIEnabled=true".into());
    }
    if !world.mods_enabled {
        args.push("-NoMods".into());
    }
    for tok in world.extra_args.split_whitespace() {
        args.push(tok.to_string());
    }
    args.push(format!(
        "-ini:Game:[/Script/Engine.GameSession]:MaxPlayers={}",
        world.max_players.clamp(1, 128)
    ));
    args
}

fn deploy_server_settings(db:&Database,world:&ServerWorldRecord)->AppResult<()> {
    let key=format!("server-deployment:{}",world.id);
    let entries:Vec<crate::models::DeploymentRecord>=db.get_setting(&key)?
        .map(|s|serde_json::from_str(&s)).transpose()?.unwrap_or_default();
    if !entries.iter().any(|e|e.link_type=="profile_ini")&&
        db.loader_configs(&world.profile_id,GamePlatform::Steam)?.is_none(){return Ok(())}
    let root=Path::new(&world.install_dir);
    let bin=if root.join("RSDragonwilds").exists(){root.join("RSDragonwilds")}else{root.to_owned()}.join("Binaries/Win64");
    let (configs,mut rest):(Vec<_>,Vec<_>)=entries.into_iter().partition(|e|e.link_type=="profile_ini");
    let mut plan=crate::runtime::Plan::default();
    plan.configure(db,&world.profile_id,GamePlatform::Steam,&bin)?;
    plan.apply(root,configs,&mut DeploySummary::default(),|updated|{
        rest.extend(updated);
        db.set_setting(&key,&serde_json::to_string(&rest)?)
    })
}

#[test]
fn inherited_settings_leave_private_mods_untouched(){
    let temp=tempfile::tempdir().unwrap();
    let db=Database::open_in_memory().unwrap();
    let mut world=crate::quick_server::create(&db,temp.path()).unwrap();
    world.inherited=true;
    let mods=Path::new(&world.install_dir).join("RSDragonwilds/Binaries/Win64/ue4ss/Mods");
    let dir=mods.join("RuneSchema/settings");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(mods.join("mods.txt"),"Private : 1").unwrap();
    std::fs::write(dir.join("settings.ini"),"key=off").unwrap();
    for (value,expected) in [(r#"{"runeschema":"key=on"}"#,"key=on"),("{}","key=off")]{
        db.save_loader_configs(&world.profile_id,GamePlatform::Steam,value).unwrap();
        deploy_server_settings(&db,&world).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("settings.ini")).unwrap(),expected);
        assert_eq!(std::fs::read_to_string(mods.join("mods.txt")).unwrap(),"Private : 1");
    }
}

/// Deploys the server's earmarked profile mods into `<install_dir>\RSDragonwilds\` (Win64).
/// Explicitly preserves server `version.dll` and skips client `dwmapi.dll` per RSDW Sync rules.
pub fn deploy_mods_to_server(db: &Database, world: &ServerWorldRecord) -> AppResult<usize> {
    let install_root = Path::new(&world.install_dir);
    let game_root = if install_root.join("RSDragonwilds").exists() {
        install_root.join("RSDragonwilds")
    } else {
        install_root.to_path_buf()
    };

    let bin_dir = game_root.join("Binaries").join("Win64");
    let pak_mods = game_root.join("Content/Paks/~mods");
    let ownership = format!("server-deployment:{}", world.id);
    let previous = db.get_setting(&ownership)?.map(|data| serde_json::from_str(&data))
        .transpose()?.unwrap_or_default();
    let mut summary = DeploySummary::default();
    let plan = crate::runtime::build(
        db, &world.profile_id, GamePlatform::Steam, &bin_dir, &pak_mods, Some(world), &mut summary,
    )?;
    plan.apply(install_root, previous, &mut summary, |entries| {
        db.set_setting(&ownership, &serde_json::to_string(&entries)?)
    })?;
    Ok(summary.junctions_created + summary.hardlinks_created + summary.copies_created)
}

/// Reads a child process pipe in chunks and flushes every `\r` or `\n` terminated line immediately.
/// SteamCMD writes progress updates with `\r` without a trailing `\n`, so splitting on both ensures
/// real-time streaming without appearing frozen during multi-GB downloads or verification.
pub(crate) fn stream_pipe_lines<R: Read, F: FnMut(String)>(mut reader: R, mut on_line: F) {
    let mut buf = [0u8; 1024];
    let mut pending = Vec::with_capacity(256);
    loop {
        match reader.read(&mut buf) {
            Ok(0) => {
                if !pending.is_empty() {
                    let text = String::from_utf8_lossy(&pending).trim().to_string();
                    if !text.is_empty() {
                        on_line(text);
                    }
                    pending.clear();
                }
                break;
            }
            Ok(n) => {
                for &b in &buf[..n] {
                    if b == b'\r' || b == b'\n' {
                        if !pending.is_empty() {
                            let text = String::from_utf8_lossy(&pending).trim().to_string();
                            if !text.is_empty() {
                                on_line(text);
                            }
                            pending.clear();
                        }
                    } else {
                        pending.push(b);
                        if pending.len() >= 4096 {
                            let text = String::from_utf8_lossy(&pending).trim().to_string();
                            if !text.is_empty() {
                                on_line(text);
                            }
                            pending.clear();
                        }
                    }
                }
            }
            Err(_) => break,
        }
    }
}

fn format_steam_bytes(bytes: u64) -> String {
    if bytes >= 1024 * 1024 * 1024 {
        format!("{:.2} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    } else if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else if bytes >= 1024 {
        format!("{:.0} KB", bytes as f64 / 1024.0)
    } else {
        format!("{bytes} B")
    }
}

fn parse_progress_bytes(line: &str) -> Option<(f32, Option<(u64, u64)>)> {
    let lower = line.to_ascii_lowercase();
    let idx = lower.find("progress:")?;
    let rest = line[idx + "progress:".len()..].trim();
    let pct_str = rest
        .split(|c: char| !c.is_ascii_digit() && c != '.')
        .next()
        .filter(|s| !s.is_empty())?;
    let pct = pct_str.parse::<f32>().ok()?;
    let bytes_pair = rest
        .find('(')
        .and_then(|s| rest[s + 1..].find(')').map(|e| &rest[s + 1..s + 1 + e]))
        .and_then(|inside| {
            let mut parts = inside.split('/');
            let a = parts.next()?.trim().parse::<u64>().ok()?;
            let b = parts.next()?.trim().parse::<u64>().ok()?;
            if b > 0 { Some((a, b)) } else { None }
        });
    Some((pct.clamp(0.0, 100.0), bytes_pair))
}

/// Converts terse SteamCMD console lines into clear, human-readable `[Sync]` phase verbiage.
/// Returns `(phase_key, pct_bucket, friendly_line)` when a notable milestone or progress tick occurs.
pub(crate) fn describe_steamcmd_line(line: &str) -> Option<(&'static str, Option<u32>, String)> {
    let lower = line.to_ascii_lowercase();
    if lower.contains("redirecting stderr") || lower.contains("checking for available updates") {
        return Some((
            "self-update",
            None,
            "[Sync] Step 1/5: SteamCMD is checking for and applying its own client runtime updates…".into(),
        ));
    }
    if lower.contains("downloading update") && lower.contains("kb") {
        return Some((
            "self-update-dl",
            None,
            format!("[Sync] Step 1/5: SteamCMD is updating its runtime ({line})…"),
        ));
    }
    if lower.contains("loading steam api") || lower.contains("logging in user") || lower.contains("connecting anonymously") {
        return Some((
            "login",
            None,
            "[Sync] Step 2/5: Connecting anonymously to Steam servers (no Steam account required)…".into(),
        ));
    }
    if lower.contains("update state (0x3)") || lower.contains("reconfiguring") {
        return Some((
            "reconfig",
            None,
            "[Sync] Step 3/5: Preparing server folders and requesting AppID 4019830 manifest from Steam…".into(),
        ));
    }
    if lower.contains("update state (0x11)") || lower.contains("preallocating") {
        let extra = parse_progress_bytes(line)
            .map(|(pct, _)| format!(" ({pct:.0}%)"))
            .unwrap_or_default();
        return Some((
            "prealloc",
            parse_progress_bytes(line).map(|(p, _)| (p as u32) / 10),
            format!("[Sync] Step 3/5: Pre-allocating disk space for Dedicated Server files{extra}…"),
        ));
    }
    if lower.contains("update state (0x61)") || lower.contains("downloading, progress:") {
        let (pct, bytes) = parse_progress_bytes(line)?;
        let bucket = (pct as u32) / 5;
        let size_note = bytes
            .map(|(a, b)| format!(" ({} / {})", format_steam_bytes(a), format_steam_bytes(b)))
            .unwrap_or_default();
        return Some((
            "downloading",
            Some(bucket),
            format!(
                "[Sync] Step 3/5: Downloading RuneScape: Dragonwilds Dedicated Server (AppID {DRAGONWILDS_SERVER_APP_ID}) — {pct:.1}%{size_note}"
            ),
        ));
    }
    if lower.contains("update state (0x5)") || lower.contains("verifying update") {
        let (pct, bytes) = parse_progress_bytes(line)
            .map(|(p, b)| (Some(p), b))
            .unwrap_or((None, None));
        let bucket = pct.map(|p| (p as u32) / 10);
        let pct_note = pct.map(|p| format!(" — {p:.1}%")).unwrap_or_default();
        let size_note = bytes
            .map(|(a, b)| format!(" ({} / {})", format_steam_bytes(a), format_steam_bytes(b)))
            .unwrap_or_default();
        return Some((
            "verifying",
            bucket,
            format!("[Sync] Step 4/5: Validating server file integrity{pct_note}{size_note}"),
        ));
    }
    if lower.contains("update state (0x81)") || lower.contains("committing") {
        let pct = parse_progress_bytes(line).map(|(p, _)| p);
        let pct_note = pct.map(|p| format!(" — {p:.1}%")).unwrap_or_default();
        return Some((
            "committing",
            pct.map(|p| (p as u32) / 10),
            format!("[Sync] Step 4/5: Writing & committing downloaded server files to disk{pct_note}…"),
        ));
    }
    if lower.contains(DRAGONWILDS_SERVER_APP_ID)
        && (lower.contains("success!") || lower.contains("already up to date"))
    {
        return Some((
            "steam-done",
            None,
            format!(
                "[Sync] Step 5/5: SteamCMD finished AppID {DRAGONWILDS_SERVER_APP_ID}! Verifying server executable, PAKs & Steam build manifest…"
            ),
        ));
    }
    None
}

/// Downloads SteamCMD if absent and installs/updates RuneScape: Dragonwilds Dedicated Server (AppID 4019830).
pub async fn install_or_update_server_steamcmd<F>(
    data_dir: &Path,
    install_dir: &Path,
    world_id: &str,
    on_log: F,
) -> AppResult<String>
where
    F: Fn(ServerLogEvent) + Send + Sync + 'static,
{
    let on_log: Arc<dyn Fn(ServerLogEvent) + Send + Sync> = Arc::new(on_log);
    let emit = |wid: &str, msg: String| {
        on_log(ServerLogEvent {
            world_id: wid.to_string(),
            line: msg,
        });
    };

    let steamcmd_dir = data_dir.join("steamcmd");
    std::fs::create_dir_all(&steamcmd_dir)?;
    std::fs::create_dir_all(install_dir)?;
    let steamcmd_exe = steamcmd_dir.join("steamcmd.exe");

    if !steamcmd_exe.is_file() {
        emit(
            world_id,
            format!(
                "[Sync] Step 1/5: SteamCMD not found at {}. Downloading official Windows SteamCMD from Valve CDN…",
                steamcmd_exe.display()
            ),
        );
        let is_steam_host = |url: &url::Url| -> bool {
            url.scheme() == "https"
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
                && url.host_str().is_some_and(|h| {
                    matches!(
                        h,
                        "steamcdn-a.akamaihd.net"
                            | "media.steampowered.com"
                            | "cdn.akamai.steamstatic.com"
                            | "shared.akamai.steamstatic.com"
                    )
                })
        };
        let client = reqwest::Client::builder()
            .https_only(true)
            .connect_timeout(Duration::from_secs(30))
            .timeout(Duration::from_secs(120))
            .redirect(reqwest::redirect::Policy::custom(move |attempt| {
                if attempt.previous().len() >= 3 {
                    attempt.error("Too many SteamCMD redirects.")
                } else if !is_steam_host(attempt.url()) {
                    attempt.error("Blocked redirect to untrusted SteamCMD host.")
                } else {
                    attempt.follow()
                }
            }))
            .build()
            .map_err(|e| AppError::Other(format!("Failed to initialize SteamCMD client: {e}")))?;
        let resp = client
            .get("https://steamcdn-a.akamaihd.net/client/installer/steamcmd.zip")
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| AppError::Other(format!("Failed to download SteamCMD: {e}")))?;
        if resp.content_length().is_some_and(|n| n > 64 * 1024 * 1024) {
            return Err(AppError::Other("SteamCMD archive exceeded expected size limit.".into()));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| AppError::Other(e.to_string()))?;
        if bytes.len() > 64 * 1024 * 1024 {
            return Err(AppError::Other("SteamCMD archive exceeded expected size limit.".into()));
        }
        emit(
            world_id,
            format!(
                "[Sync] Step 1/5: Downloaded steamcmd.zip ({}). Extracting to {}…",
                format_steam_bytes(bytes.len() as u64),
                steamcmd_dir.display()
            ),
        );
        let steamcmd_dir_clone = steamcmd_dir.clone();
        tokio::task::spawn_blocking(move || -> AppResult<()> {
            let zip_path = steamcmd_dir_clone.join("steamcmd.zip");
            std::fs::write(&zip_path, &bytes)?;
            crate::archive::extract_archive_to_dir(&zip_path, &steamcmd_dir_clone)?;
            let _ = std::fs::remove_file(&zip_path);
            Ok(())
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()))??;
        emit(
            world_id,
            "[Sync] Step 1/5: SteamCMD extracted and ready. First launch will self-update SteamCMD automatically (~30–60s).".into(),
        );
    } else {
        emit(
            world_id,
            format!(
                "[Sync] Step 1/5: Using installed SteamCMD at {}",
                steamcmd_exe.display()
            ),
        );
    }

    let install_str = install_dir.to_string_lossy().to_string();
    let wid = world_id.to_string();
    let exe_clone = steamcmd_exe.clone();
    let cwd_clone = steamcmd_dir.clone();
    let logger = Arc::clone(&on_log);

    let status_msg = tokio::task::spawn_blocking(move || -> AppResult<String> {
        for attempt in 1..=2 {
            logger(ServerLogEvent {
                world_id: wid.clone(),
                line: format!(
                    "[Sync] Step 2/5: Launching SteamCMD (attempt {attempt}/2) -> AppID {DRAGONWILDS_SERVER_APP_ID} (Windows 64-bit, anonymous login, validate) -> {install_str}"
                ),
            });

            let mut cmd = Command::new(&exe_clone);
            cmd.args([
                "+@sSteamCmdForcePlatformType",
                "windows",
                "+@sSteamCmdForcePlatformBitness",
                "64",
                "+force_install_dir",
                &install_str,
                "+login",
                "anonymous",
                "+app_update",
                DRAGONWILDS_SERVER_APP_ID,
                "validate",
                "+quit",
            ])
            .current_dir(&cwd_clone)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }

            let mut child = cmd.spawn()?;

            struct StreamState {
                tail: VecDeque<String>,
                success: bool,
                last_output: Instant,
                started_at: Instant,
                last_phase: Option<(&'static str, Option<u32>)>,
            }
            let shared = Arc::new(Mutex::new(StreamState {
                tail: VecDeque::with_capacity(48),
                success: false,
                last_output: Instant::now(),
                started_at: Instant::now(),
                last_phase: None,
            }));
            let done_flag = Arc::new(AtomicBool::new(false));

            let handle_line = {
                let shared = Arc::clone(&shared);
                let logger = Arc::clone(&logger);
                let wid = wid.clone();
                Arc::new(move |line: String| {
                    let lower = line.to_ascii_lowercase();
                    let friendly = describe_steamcmd_line(&line);
                    let mut emit_friendly: Option<String> = None;
                    if let Ok(mut st) = shared.lock() {
                        st.last_output = Instant::now();
                        if lower.contains(DRAGONWILDS_SERVER_APP_ID)
                            && (lower.contains("success!") || lower.contains("already up to date"))
                        {
                            st.success = true;
                        }
                        if st.tail.len() >= 48 {
                            st.tail.pop_front();
                        }
                        st.tail.push_back(line.clone());
                        if let Some((phase, bucket, msg)) = friendly {
                            if st.last_phase != Some((phase, bucket)) {
                                st.last_phase = Some((phase, bucket));
                                emit_friendly = Some(msg);
                            }
                        }
                    }
                    logger(ServerLogEvent {
                        world_id: wid.clone(),
                        line,
                    });
                    if let Some(msg) = emit_friendly {
                        logger(ServerLogEvent {
                            world_id: wid.clone(),
                            line: msg,
                        });
                    }
                })
            };

            let heartbeat_handle = {
                let shared = Arc::clone(&shared);
                let done_flag = Arc::clone(&done_flag);
                let logger = Arc::clone(&logger);
                let wid = wid.clone();
                std::thread::spawn(move || {
                    let mut last_ping = Instant::now();
                    while !done_flag.load(Ordering::Relaxed) {
                        std::thread::sleep(Duration::from_millis(500));
                        if done_flag.load(Ordering::Relaxed) {
                            break;
                        }
                        let should_ping = shared.lock().ok().and_then(|st| {
                            if st.last_output.elapsed() >= Duration::from_secs(10)
                                && last_ping.elapsed() >= Duration::from_secs(10)
                            {
                                Some((st.started_at.elapsed().as_secs(), st.last_phase.map(|(p, _)| p)))
                            } else {
                                None
                            }
                        });
                        if let Some((elapsed, phase)) = should_ping {
                            last_ping = Instant::now();
                            let activity = match phase {
                                Some("downloading") => "downloading server chunks from Steam CDN",
                                Some("verifying") => "verifying local server files",
                                Some("committing") => "writing files to disk",
                                Some("login") => "waiting for Steam server handshake",
                                _ => "updating its SteamCMD runtime or waiting on Steam CDN",
                            };
                            logger(ServerLogEvent {
                                world_id: wid.clone(),
                                line: format!(
                                    "[Sync] Still working: SteamCMD is {activity}… ({elapsed}s elapsed)"
                                ),
                            });
                        }
                    }
                })
            };

            let stderr_handle = child.stderr.take().map(|pipe| {
                let handle_line = Arc::clone(&handle_line);
                std::thread::spawn(move || {
                    stream_pipe_lines(pipe, |line| handle_line(line));
                })
            });

            if let Some(stdout) = child.stdout.take() {
                stream_pipe_lines(stdout, |line| handle_line(line));
            }

            let exit = child.wait()?;
            done_flag.store(true, Ordering::Relaxed);
            if let Some(h) = stderr_handle {
                let _ = h.join();
            }
            let _ = heartbeat_handle.join();

            let (success, tail) = {
                let st = shared.lock().unwrap_or_else(|e| e.into_inner());
                (st.success, st.tail.clone())
            };

            let detail = tail.iter().rev().find(|s| {
                let s = s.to_lowercase();
                [
                    "error!",
                    "failed",
                    "denied",
                    "not enough",
                    "no subscription",
                    "timed out",
                    "disk write",
                ]
                .iter()
                .any(|k| s.contains(k))
            });
            if exit.success() && success {
                match crate::server_storage::verify(Path::new(&install_str)) {
                    Ok(build) => {
                        logger(ServerLogEvent {
                            world_id: wid.clone(),
                            line: format!(
                                "[Sync] Step 5/5: Server build {build} passed executable, PAK & manifest verification."
                            ),
                        });
                        return Ok(build);
                    }
                    Err(e) if attempt == 2 => return Err(e),
                    Err(e) => logger(ServerLogEvent {
                        world_id: wid.clone(),
                        line: format!("[Sync] Post-download check notice: {e}"),
                    }),
                }
            }
            let code = exit
                .code()
                .map(|n| n.to_string())
                .unwrap_or_else(|| "interrupted".into());
            let reason = detail
                .or_else(|| tail.back())
                .map(String::as_str)
                .unwrap_or("No completion message from SteamCMD.");
            let message = format!("[Sync] SteamCMD app {DRAGONWILDS_SERVER_APP_ID} exited with code {code}: {reason}");
            logger(ServerLogEvent {
                world_id: wid.clone(),
                line: message.clone(),
            });
            if attempt == 2 {
                return Err(AppError::Other(format!(
                    "{message}. No server files were replaced. See Console."
                )));
            }
            logger(ServerLogEvent {
                world_id: wid.clone(),
                line: "[Sync] SteamCMD commonly exits after its initial self-update — automatically retrying validation (attempt 2/2) in 3s…".into(),
            });
            std::thread::sleep(Duration::from_secs(3));
        }
        unreachable!()
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;

    Ok(status_msg)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{EndorseStatus, ModLane, ModRecord};
    use tempfile::tempdir;

    #[test]
    fn builds_server_args_and_preserves_version_dll() {
        let tmp = tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let srv_dir = tmp.path().join("server");
        let bin_dir = srv_dir.join("RSDragonwilds/Binaries/Win64");
        std::fs::create_dir_all(&bin_dir).unwrap();
        std::fs::write(bin_dir.join("version.dll"), b"ORIGINAL_SERVER_VERSION_DLL").unwrap();

        let world = db
            .create_server_world(
                "Ashenfall Co-op",
                &srv_dir.to_string_lossy(),
                None,
                7777,
                8,
                "secret",
            )
            .unwrap();
        let args = build_server_args(&world);
        assert!(args.contains(&"-server".to_string()));
        assert!(args.contains(&"-port=7777".to_string()));
        assert!(args.contains(&"-ini:Game:[/Script/Engine.GameSession]:MaxPlayers=8".to_string()));

        // Stage a UE4SS Core containing both dwmapi.dll (client) and version.dll (should NOT overwrite existing!)
        let ue_stage = tmp.path().join("ue_stage");
        std::fs::create_dir_all(ue_stage.join("ue4ss")).unwrap();
        std::fs::write(ue_stage.join("dwmapi.dll"), b"CLIENT_ONLY").unwrap();
        std::fs::write(ue_stage.join("version.dll"), b"NEW_VERSION_DLL").unwrap();
        std::fs::write(ue_stage.join("ue4ss/UE4SS.dll"), b"UE4SS").unwrap();

        let ue_mod = ModRecord {
            id: "ue-core".into(),
            name: "UE4SS".into(),
            folder_name: "UE4SS".into(),
            version: "3.0".into(),
            author: "RE-UE4SS".into(),
            lane: ModLane::Ue4ssCore,
            is_master: true,
            staging_path: ue_stage.to_string_lossy().to_string(),
            archive_name: None,
            nexus_mod_id: None,
            nexus_file_id: None,
            nexus_url: None,
            endorse_status: EndorseStatus::Unknown,
            launched_with_mod: false,
            fomod_choices_json: None,
            tags: Vec::new(),
            installed_at: Utc::now().to_rfc3339(),
        };
        db.insert_mod(&ue_mod, Some(&world.profile_id)).unwrap();

        let count = deploy_mods_to_server(&db, &world).unwrap();
        assert_eq!(count, 1); // Only UE4SS.dll deployed
        assert!(!bin_dir.join("dwmapi.dll").exists());
        assert_eq!(
            std::fs::read(bin_dir.join("version.dll")).unwrap(),
            b"ORIGINAL_SERVER_VERSION_DLL"
        );
    }

    #[test]
    fn steamcmd_pipe_splitter_flushes_carriage_returns_and_describes_phases() {
        let sample = b"Loading Steam API...OK\rUpdate state (0x61) downloading, progress: 42.50 (1073741824 / 2147483648)\rSuccess! App '4019830' fully installed.\n";
        let mut collected = Vec::new();
        stream_pipe_lines(&sample[..], |line| collected.push(line));
        assert_eq!(collected.len(), 3);
        assert!(collected[0].contains("Loading Steam API"));
        assert!(collected[1].contains("42.50"));
        assert!(collected[2].contains("Success!"));

        let (phase, bucket, msg) = describe_steamcmd_line(&collected[1]).unwrap();
        assert_eq!(phase, "downloading");
        assert_eq!(bucket, Some(8));
        assert!(msg.contains("42.5%"));
        assert!(msg.contains("1.00 GB / 2.00 GB"));

        let (done_phase, _, done_msg) = describe_steamcmd_line(&collected[2]).unwrap();
        assert_eq!(done_phase, "steam-done");
        assert!(done_msg.contains("4019830"));
    }
}
