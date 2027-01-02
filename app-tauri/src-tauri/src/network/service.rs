use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use std::{
    net::{IpAddr, Ipv4Addr},
    sync::{Arc, Mutex, RwLock},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    net::{TcpListener, TcpStream, UdpSocket},
    sync::Notify,
    task::JoinSet,
    time::timeout,
};

const UDP: u16 = 27052;
const TCP: u16 = 4319;
pub(super) const PAIRS: u16 = 4;
mod review;
mod rooms;
use review::{Decision, Incoming, JoinRequest};
pub use rooms::*;
// The source UDP port identifies a known pair. Discovery data cannot nominate arbitrary ports.
fn offset(port: u16) -> Option<u16> {
    port.checked_sub(UDP).filter(|n| *n < PAIRS)
}
async fn bind_pair(ip: Ipv4Addr, udp: u16, tcp: u16) -> AppResult<(UdpSocket, TcpListener, u16)> {
    let mut errors = Vec::new();
    for i in 0..PAIRS {
        let socket = match UdpSocket::bind((ip, udp + i)).await {
            Ok(s) => s,
            Err(e) => {
                errors.push(format!("UDP {}: {e}", udp + i));
                continue;
            }
        };
        match TcpListener::bind((ip, tcp + i)).await {
            Ok(listener) => {
                socket.set_broadcast(true)?;
                return Ok((socket, listener, i));
            }
            Err(e) => errors.push(format!("TCP {}: {e}", tcp + i)),
        }
    }
    Err(bad(format!(
        "Local share cannot listen. Check for another running copy of Sync. {}",
        errors.join(" · ")
    )))
}
#[tokio::test]
async fn occupied_port_falls_back_without_stealing_the_listener() {
    let ip = Ipv4Addr::LOCALHOST;
    let held = TcpListener::bind((ip, 0)).await.unwrap();
    let start = held.local_addr().unwrap().port();
    let udp = UdpSocket::bind((ip, 0))
        .await
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let (s, l, n) = bind_pair(ip, udp.min(65531), start.min(65531))
        .await
        .unwrap();
    if start <= 65531 {
        assert!(n > 0)
    }
    assert_eq!(s.local_addr().unwrap().port(), udp.min(65531) + n);
    assert_eq!(l.local_addr().unwrap().port(), start.min(65531) + n);
    assert_eq!(offset(UDP + n), Some(n));
    assert_eq!(offset(UDP + PAIRS), None);
}
const ENABLED: &str = "network_enabled";
const PROFILE: &str = "network_profile";

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    enabled: bool,
    profile_id: Option<String>,
    server: bool,
    receiver: bool,
    push_status: String,
    incoming: Option<Incoming>,
    join_request: Option<JoinRequest>,
    group: String,
    revision: String,
    message: String,
    error: String,
    conflicts: Vec<String>,
    mods: Vec<Row>,
    excluded: usize,
    peers: Vec<Connected>,
    local_ips: Vec<Ipv4Addr>,
    creator: Option<bool>,
    udp_port: u16,
    tcp_port: u16,
    last_sync: Option<String>,
    received: u64,
    changes: usize,
    busy: bool,
}
#[derive(Clone, Serialize)]
struct Row {
    name: String,
    folder: String,
    version: String,
    enabled: bool,
    bytes: u64,
    files: usize,
    #[serde(rename = "serverReady")]
    server_ready: bool,
    lane: ModLane,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Connected {
    ip: Ipv4Addr,
    ping_ms: u64,
    server: bool,
    receiver: bool,
    creator: Option<bool>,
    legacy: bool,
}
type Peers = Arc<Mutex<HashMap<Ipv4Addr, (Instant, u16)>>>;
#[derive(Default)]
struct Context {
    status: Mutex<Status>,
    active: Mutex<bool>,
    pulse: Notify,
    announce: Notify,
    changed: Notify,
    push: Mutex<Option<(Ipv4Addr, Option<String>)>>,
    decision: Mutex<Option<Decision>>,
    join_decision: Mutex<Option<Decision>>,
    rehash: std::sync::atomic::AtomicBool,
    peers: Peers,
    seed: Mutex<Option<Endpoint>>,
    snapshot: RwLock<Option<Arc<Snapshot>>>,
}
impl Context {
    fn update(&self, f: impl FnOnce(&mut Status)) {
        f(&mut self.status.lock().unwrap())
    }
    fn publish(&self, snap: Arc<Snapshot>) {
        self.update(|s| {
            s.revision = snap.revision.clone();
            s.excluded = snap.excluded;
            s.mods = snap
                .manifest
                .values()
                .filter(|u| !u.removed)
                .map(|u| Row {
                    name: u.name.clone(),
                    folder: u.folder.clone(),
                    version: u.version.clone(),
                    enabled: u.enabled,
                    server_ready: u.compatible(true, false),
                    lane: u.lane,
                    bytes: u.files.iter().map(|p| p.size).sum(),
                    files: u.files.len(),
                })
                .collect();
        });
        let mut current = self.snapshot.write().unwrap();
        let changed = current.as_ref().is_none_or(|s| s.revision != snap.revision);
        *current = Some(snap);
        if changed {
            self.changed.notify_one();
        }
    }
}
#[derive(Default)]
struct Service {
    ctx: Arc<Context>,
    job: Option<tauri::async_runtime::JoinHandle<()>>,
}
impl Service {
    fn stop(&mut self) {
        *self.ctx.active.lock().unwrap() = false;
        if let Some(job) = self.job.take() {
            job.abort()
        }
        self.ctx = Arc::default();
    }
    fn status(&self) -> Status {
        self.ctx.status.lock().unwrap().clone()
    }
}
#[derive(Default)]
pub struct NetworkShare(Mutex<Service>);

fn entry(data: &Path) -> AppResult<keyring::Entry> {
    keyring::Entry::new(
        "dragonwilds-sync-lan",
        &hash(data.to_string_lossy().as_bytes())[..24],
    )
    .map_err(|_| bad("Could not access the local credential store."))
}
fn saved_key(data: &Path) -> AppResult<[u8; 32]> {
    entry(data)?
        .get_secret()
        .ok()
        .and_then(|v| v.try_into().ok())
        .ok_or_else(|| bad("Pair again to restore the network profile key."))
}
fn group(key: &[u8; 32]) -> String {
    hash(key)[..24].to_owned()
}
fn configured(db: &Database) -> AppResult<Option<Config>> {
    db.get_setting(PROFILE)?
        .filter(|v| !v.is_empty())
        .map(|s| Ok(serde_json::from_str(&s)?))
        .transpose()
}
fn enabled(db: &Database) -> AppResult<bool> {
    Ok(db.get_setting(ENABLED)?.as_deref() == Some("1"))
}

pub(crate) fn receives_into(db: &Database, profile: &str) -> AppResult<bool> {
    Ok(enabled(db)?
        && configured(db)?.is_some_and(|c| c.server && c.receiver && c.profile == profile))
}

#[tauri::command]
pub async fn deploy_network_server(
    state: State<'_, AppState>,
    world_id: String,
    revision: String,
) -> AppResult<usize> {
    let (db, servers, lock, stage) = (
        state.db.clone(),
        state.servers.clone(),
        state.deployment.clone(),
        PathBuf::from(state.staging_root()?),
    );
    tokio::task::spawn_blocking(move || {
        let _deployment = lock
            .try_lock()
            .map_err(|_| bad("Waiting for profile deployment."))?;
        let _guard = servers.exclusive()?;
        let world = db.get_server_world(&world_id)?;
        if !receives_into(&db, &world.profile_id)? {
            return Err(bad("Join a share on this server first."));
        }
        let cfg = configured(&db)?.ok_or_else(|| bad("Pair the server again."))?;
        if cfg.profile != world.profile_id || !cfg.receiver {
            return Err(bad("The network profile changed."));
        }
        crate::loader_setup::dedicated::installation(&world)?;
        servers.require_stopped(&world)?;
        let fresh = scan(&db, &cfg, &stage, &mut Cache::new())?;
        if fresh.revision != revision || !receives_into(&db, &world.profile_id)? {
            return Err(bad(
                "The server profile changed. Review the latest manifest before deploying.",
            ));
        }
        crate::server_host::deploy_mods_to_server(&db, &world)
    })
    .await
    .map_err(|e| bad(e.to_string()))?
}

fn resume(app: &AppHandle, service: &mut Service) -> AppResult<()> {
    let state = app.state::<AppState>();
    service.stop();
    if !enabled(&state.db)? {
        return Ok(());
    }
    let ctx = service.ctx.clone();
    ctx.update(|s| s.enabled = true);
    let Some(config) = configured(&state.db)? else {
        return Ok(());
    };
    ctx.update(|s| {
        s.profile_id = Some(config.profile.clone());
        s.server = config.server;
        s.receiver = config.receiver;
        s.group = config.group.clone();
        s.creator = config.creator;
        s.message = "Starting local network share…".into();
    });
    *ctx.seed.lock().unwrap() = state
        .db
        .get_setting(rooms::SEED)?
        .and_then(|s| serde_json::from_str(&s).ok());
    let key = saved_key(&state.data_dir)?;
    if group(&key) != config.group {
        return Err(bad("Pairing code changed. Leave and rejoin the profile."));
    }
    *ctx.active.lock().unwrap() = true;
    let app = app.clone();
    service.job = Some(tauri::async_runtime::spawn(async move {
        loop {
            if let Err(e) = run(&app, &config, key, ctx.clone()).await {
                ctx.update(|s| {
                    s.error = e.to_string();
                    s.message = "Retrying LAN connection…".into();
                    s.udp_port = 0;
                    s.tcp_port = 0;
                    s.local_ips.clear();
                    s.peers.clear();
                    s.busy = false;
                });
                tokio::time::sleep(Duration::from_secs(8)).await;
            }
        }
    }));
    Ok(())
}
pub fn start(app: &AppHandle) {
    let network = app.state::<NetworkShare>();
    let mut service = network.0.lock().unwrap();
    if let Err(e) = resume(app, &mut service) {
        service.ctx.update(|s| s.error = e.to_string())
    }
}
#[tauri::command]
pub async fn push_followed_lan(
    network: State<'_, NetworkShare>,
    state: State<'_, AppState>,
    follow: State<'_, crate::follow::Follow>,
    destination: String,
) -> AppResult<()> {
    let _lock = follow.gate.lock().await;
    let profile = crate::follow::current(&state, &destination)?;
    let world = profile.server_world_id.unwrap();
    let ip = url::Url::parse(&profile.sync_endpoint.unwrap())
        .ok()
        .and_then(|u| u.host_str()?.parse::<Ipv4Addr>().ok())
        .ok_or_else(|| bad("Select the server's private LAN address."))?;
    if !local(ip, &interfaces()?) {
        return Err(bad("Choose a server on this subnet."));
    }
    let _cfg = configured(&state.db)?
        .filter(|c| !c.server)
        .ok_or_else(|| bad("Pair a gaming profile with the server under Local share first."))?;
    let ctx = {
        let service = network.0.lock().unwrap();
        if service.job.is_none() || !enabled(&state.db)? {
            return Err(bad("Enable Local share first."));
        }
        service.ctx.clone()
    };
    drop(_lock);
    review::queue(&ctx, ip, Some(world))
}

#[tauri::command]
pub fn network_status(network: State<'_, NetworkShare>) -> Status {
    network.0.lock().unwrap().status()
}
#[tauri::command]
pub fn network_invite(
    network: State<'_, NetworkShare>,
    state: State<'_, AppState>,
) -> AppResult<String> {
    let status = network.0.lock().unwrap().status();
    if !status.enabled || status.profile_id.is_none() {
        return Err(bad("Set up a network profile first."));
    }
    let secret = saved_key(&state.data_dir)?;
    if group(&secret) != status.group {
        return Err(bad("Pairing key unavailable."));
    }
    Ok(format!("DW1-{}", URL_SAFE_NO_PAD.encode(secret)))
}

#[tauri::command]
pub fn network_control(
    app: AppHandle,
    network: State<'_, NetworkShare>,
    state: State<'_, AppState>,
    action: String,
    request_id: Option<String>,
    replace_group: Option<String>,
    profile_id: Option<String>,
    server: Option<bool>,
    receiver: Option<bool>,
    code: Option<String>,
    address: Option<String>,
    endpoint: Option<Endpoint>,
) -> AppResult<Status> {
    let mut service = network.0.lock().unwrap();
    let db = &state.db;
    match action.as_str() {
        "approve" | "decline" if enabled(db)? => {
            review::decide(&service.ctx, request_id.as_deref(), action == "approve")?;
            return Ok(service.status());
        }
        "approve_join" | "decline_join" if enabled(db)? => {
            review::decide_join(
                &service.ctx,
                request_id.as_deref(),
                action == "approve_join",
            )?;
            return Ok(service.status());
        }
        "enable" | "disable" => {
            db.set_setting(ENABLED, if action == "enable" { "1" } else { "0" })?;
        }
        "leave" => {
            service.stop();
            db.set_setting(PROFILE, "")?;
            db.set_setting(rooms::SEED, "")?;
            if let Ok(e) = entry(&state.data_dir) {
                let _ = e.delete_credential();
            }
        }
        "receive" if enabled(db)? => {
            let mut config = configured(db)?.ok_or_else(|| bad("Join a lobby first."))?;
            if service.status().busy
                || replace_group.as_ref() != Some(&config.group)
                || group(&saved_key(&state.data_dir)?) != config.group
            {
                return Err(bad(
                    "Lobby busy or changed. Check the current lobby and retry.",
                ));
            }
            let profile = profile_id.ok_or_else(|| bad("Choose a server."))?;
            target(db, &profile, true, true)?;
            config.profile = profile;
            config.server = true;
            config.receiver = true;
            db.set_setting(PROFILE, &serde_json::to_string(&config)?)?;
        }
        "create" | "join" if enabled(db)? => {
            let previous = configured(db)?;
            if previous.as_ref().map(|c| &c.group) != replace_group.as_ref()
                || service.status().incoming.is_some()
            {
                return Err(bad(
                    "Lobby busy or changed. Check the current lobby and retry.",
                ));
            }
            let profile = profile_id.ok_or_else(|| bad("Choose a profile."))?;
            let server = server.unwrap_or(false);
            let receiver = server && receiver.unwrap_or(true);
            target(db, &profile, server, receiver)?;
            let secret = if action == "join" {
                rooms::decode(code.as_deref().unwrap_or_default())?
            } else {
                let mut key = [0; 32];
                getrandom::fill(&mut key).map_err(|_| bad("Could not create a pairing code."))?;
                key
            };
            let config = Config {
                creator: Some(action == "create"),
                profile,
                server,
                receiver,
                group: group(&secret),
                node: Uuid::new_v4(),
            };
            let seed = if let Some(dest) = endpoint {
                if action != "join" || !dest.valid(&config.group, &interfaces()?) {
                    return Err(bad("Invalid LAN room."));
                }
                serde_json::to_string(&dest)?
            } else {
                String::new()
            };
            let serialized = serde_json::to_string(&config)?;
            let previous_seed = db.get_setting(rooms::SEED)?.unwrap_or_default();
            let previous_key = previous.map(|_| saved_key(&state.data_dir)).transpose()?;
            let credential = entry(&state.data_dir)?;
            credential
                .set_secret(&secret)
                .map_err(|_| bad("Could not store the network pairing key."))?;
            if let Err(e) = db
                .set_setting(rooms::SEED, &seed)
                .and_then(|_| db.set_setting(PROFILE, &serialized))
            {
                if let Some(key) = previous_key {
                    let _ = credential.set_secret(&key);
                } else {
                    let _ = credential.delete_credential();
                }
                let _ = db.set_setting(rooms::SEED, &previous_seed);
                return Err(e);
            }
        }
        "sync" | "push" if enabled(db)? && service.job.is_some() => {
            if action == "push" {
                let ip = address
                    .as_deref()
                    .and_then(|a| a.parse::<Ipv4Addr>().ok())
                    .ok_or_else(|| bad("Choose a connected server."))?;
                review::queue(&service.ctx, ip, None)?;
                return Ok(service.status());
            }
            if let Some(dest) = endpoint {
                if !dest.valid(&service.status().group, &interfaces()?) {
                    return Err(bad("Choose a host from this room."));
                }
                db.set_setting(rooms::SEED, &serde_json::to_string(&dest)?)?;
                service
                    .ctx
                    .peers
                    .lock()
                    .unwrap()
                    .insert(dest.ip, (Instant::now(), dest.index));
                *service.ctx.seed.lock().unwrap() = Some(dest);
            } else if let Some(address) = address.filter(|a| !a.trim().is_empty()) {
                let ip = address
                    .trim()
                    .parse::<Ipv4Addr>()
                    .map_err(|_| bad("Enter a private IPv4 address."))?;
                if !local(ip, &interfaces()?) {
                    return Err(bad("Choose a different computer on your private subnet."));
                }
                service
                    .ctx
                    .peers
                    .lock()
                    .unwrap()
                    .entry(ip)
                    .and_modify(|v| v.0 = Instant::now())
                    .or_insert((Instant::now(), 0));
                service.ctx.announce.notify_one();
            }
            service
                .ctx
                .rehash
                .store(true, std::sync::atomic::Ordering::Relaxed);
            service.ctx.announce.notify_one();
            service.ctx.pulse.notify_one();
            return Ok(service.status());
        }
        _ => return Err(bad("Enable Local network share and pair a profile first.")),
    }
    if let Err(e) = resume(&app, &mut service) {
        service.ctx.update(|s| s.error = e.to_string())
    }
    Ok(service.status())
}

#[test]
fn only_other_private_addresses_on_this_subnet_are_eligible() {
    let networks = [Interface {
        ip: Ipv4Addr::new(192, 168, 11, 44),
        netmask: Ipv4Addr::new(255, 255, 255, 0),
        prefixlen: 24,
        broadcast: Some(Ipv4Addr::new(192, 168, 11, 255)),
    }];
    assert!(local(Ipv4Addr::new(192, 168, 11, 12), &networks));
    for address in [
        "192.168.11.44",
        "192.168.11.0",
        "192.168.11.255",
        "192.168.10.3",
        "127.0.0.1",
        "203.0.113.4",
        "10.1.2.3",
    ] {
        assert!(!local(address.parse().unwrap(), &networks));
    }
}

type Interface = if_addrs::Ifv4Addr;
pub(super) fn interfaces() -> AppResult<Vec<Interface>> {
    Ok(if_addrs::get_if_addrs()?
        .into_iter()
        .filter_map(|i| match i.addr {
            if_addrs::IfAddr::V4(a) if a.ip.is_private() && a.netmask != Ipv4Addr::UNSPECIFIED => {
                Some(a)
            }
            _ => None,
        })
        .collect())
}
pub(super) fn local(ip: Ipv4Addr, interfaces: &[Interface]) -> bool {
    ip.is_private()
        && !interfaces.iter().any(|i| i.ip == ip)
        && interfaces.iter().any(|i| {
            let mask = u32::from(i.netmask);
            i.prefixlen < 31
                && u32::from(ip) & mask == u32::from(i.ip) & mask
                && Some(ip) != i.broadcast
                && u32::from(ip) & !mask != 0
        })
}
async fn run(app: &AppHandle, c: &Config, key: [u8; 32], ctx: Arc<Context>) -> AppResult<()> {
    let mut nets = interfaces()?;
    if nets.is_empty() {
        return Err(bad("Waiting for a private IPv4 network."));
    }
    let (udp, tcp, index) = bind_pair(Ipv4Addr::UNSPECIFIED, UDP, TCP).await?;
    let mut memberships = HashSet::new();
    let mut refresh_routes = |nets: &[Interface]| {
        let local_ips = nets
            .iter()
            .filter(|net| net.prefixlen < 31)
            .map(|net| net.ip)
            .collect::<Vec<_>>();
        memberships.retain(|ip| {
            if local_ips.contains(ip) {
                return true;
            }
            let _ = udp.leave_multicast_v4(rooms::MULTICAST, *ip);
            false
        });
        for &ip in &local_ips {
            if !memberships.contains(&ip) && udp.join_multicast_v4(rooms::MULTICAST, ip).is_ok() {
                memberships.insert(ip);
            }
        }
        ctx.update(|s| s.local_ips = local_ips);
        if let Some(seed) = ctx
            .seed
            .lock()
            .unwrap()
            .as_ref()
            .filter(|v| v.valid(&c.group, nets))
        {
            ctx.peers
                .lock()
                .unwrap()
                .entry(seed.ip)
                .or_insert((Instant::now(), seed.index));
        }
    };
    refresh_routes(&nets);
    ctx.update(|s| {
        s.udp_port = UDP + index;
        s.tcp_port = TCP + index;
        s.error.clear()
    });
    let mut clients = JoinSet::new();
    let hello = format!("DWS1 {} hello", c.group);
    let reply = format!("DWS1 {} here", c.group);
    let changed = format!("DWS1 {} changed", c.group);
    let mut buf = [0; 128];
    let mut announce = tokio::time::interval(Duration::from_secs(6));
    let mut answers = HashMap::<Ipv4Addr, Instant>::new();
    let mut worker = JoinSet::new();
    let app_handle = app.clone();
    let (app, config) = (app.clone(), c.clone());
    let work = ctx.clone();
    worker.spawn(async move { replicate(&app, &config, key, work).await });
    loop {
        tokio::select! {
            _=worker.join_next()=>return Err(bad("Network profile check interrupted.")),
            _=clients.join_next(),if !clients.is_empty()=>{},
            _=announce.tick()=>ctx.announce.notify_one(),
            _=ctx.announce.notified()=>{
                nets=interfaces()?;
                if nets.is_empty(){return Err(bad("Waiting for a private IPv4 network."))}
                refresh_routes(&nets);
                answers.clear();
                let known=ctx.peers.lock().unwrap().keys().copied().collect::<Vec<_>>();
                let broadcasts=nets.iter().filter_map(|net|net.broadcast.filter(Ipv4Addr::is_private));
                for dest in broadcasts.chain(known.into_iter().filter(|ip|local(*ip,&nets))){
                    for n in 0..PAIRS {let _=udp.send_to(hello.as_bytes(),(dest,UDP+n)).await;}
                }
            },
            _=ctx.changed.notified()=>{
                // A notification only prompts a fresh authenticated comparison.
                let addresses=ctx.peers.lock().unwrap().iter().map(|(ip,(_,n))|(*ip,*n)).collect::<Vec<_>>();
                for (ip,n) in addresses.into_iter().filter(|(ip,_)|local(*ip,&nets)){
                    let _=udp.send_to(changed.as_bytes(),(ip,UDP+n)).await;
                }
            },
            result=udp.recv_from(&mut buf)=>{
                let Ok((len,addr))=result else{continue};
                let IpAddr::V4(ip)=addr.ip() else{continue};
                if !local(ip,&nets){continue}
                let packet=&buf[..len];
                if let Some(reply)=rooms::answer(packet,c){
                    if ctx.snapshot.read().unwrap().is_some() && addr.port()>=1024 && answers.len()<128 && answers.get(&ip).is_none_or(|t|t.elapsed()>=Duration::from_millis(500)){
                        answers.insert(ip,Instant::now());
                        let _=udp.send_to(reply.as_bytes(),addr).await;
                    }
                    continue;
                }
                let Some(n)=offset(addr.port()) else{continue};
                if packet!=hello.as_bytes() && packet!=reply.as_bytes() && packet!=changed.as_bytes(){continue}
                let new={
                    let mut peers=ctx.peers.lock().unwrap();
                    if peers.len()>=32&&!peers.contains_key(&ip){continue}
                    peers.insert(ip,(Instant::now(),n)).is_none_or(|old|old.1!=n)
                };
                if packet==hello.as_bytes(){let _=udp.send_to(reply.as_bytes(),addr).await;}
                if new || packet==changed.as_bytes(){ctx.pulse.notify_one();}
            },
            result=tcp.accept()=>{
                let (socket,addr)=result?;
                let IpAddr::V4(ip)=addr.ip() else{continue};
                if !local(ip,&nets)||clients.len()>=6{continue}
                let Some(snap)=ctx.snapshot.read().unwrap().clone() else{continue};
                let ctx=ctx.clone();
                let handle=app_handle.clone();
                let config=c.clone();
                clients.spawn(async move{
                    let mut magic = [0u8; 4];
                    if matches!(timeout(Duration::from_secs(3), socket.peek(&mut magic)).await, Ok(Ok(4)))
                        && magic == wire::LAN_PAIR_MAGIC
                    {
                        if let Ok(offer) = wire::accept_lan_pair(socket).await {
                            review::incoming_join(&handle, &ctx, ip, key, offer).await;
                        }
                        return;
                    }
                    let mut incoming=None;
                    if let Ok(Ok((requested,reverse)))=timeout(Duration::from_secs(600),wire::session(socket,&key,snap.clone(),&mut incoming)).await{
                        if !requested && reverse.is_none(){return}
                        {
                            let mut peers=ctx.peers.lock().unwrap();
                            let n=reverse.unwrap_or_else(||peers.get(&ip).map_or(0,|v|v.1));
                            if (peers.len()<32 || peers.contains_key(&ip)) && peers.insert(ip,(Instant::now(),n)).is_none_or(|old|old.1!=n){
                                ctx.pulse.notify_one();
                            }
                        }
                        if let Some(offer)=incoming {
                            review::incoming(&handle,&config,&ctx,ip,snap,offer).await;
                        }
                    }
                });
            }
        }
    }
}

async fn refresh(
    app: &AppHandle,
    c: &Config,
    ctx: &Context,
    cache: &mut Cache,
) -> AppResult<(Arc<Snapshot>, PathBuf)> {
    let state = app.state::<AppState>();
    let db = state.db.clone();
    let stage = PathBuf::from(state.staging_root()?);
    let cfg = c.clone();
    let mut old = std::mem::take(cache);
    let path = stage.clone();
    let (snap, next) = tokio::task::spawn_blocking(move || {
        scan(&db, &cfg, &path, &mut old).map(|s| (Arc::new(s), old))
    })
    .await
    .map_err(|e| bad(e.to_string()))??;
    *cache = next;
    ctx.publish(snap.clone());
    Ok((snap, stage))
}
async fn check(
    app: &AppHandle,
    c: &Config,
    key: [u8; 32],
    ctx: &Context,
    cache: &mut Cache,
) -> AppResult<()> {
    let (mut snap, stage) = refresh(app, c, ctx, cache).await?;
    let nets = interfaces()?;
    let peers = {
        let mut peers = ctx.peers.lock().unwrap_or_else(|e| e.into_inner());
        peers.retain(|ip, (t, _)| t.elapsed().as_secs() < 75 && local(*ip, &nets));
        peers
            .iter()
            .map(|(ip, (_, n))| (*ip, TCP + *n))
            .collect::<Vec<_>>()
    };
    let request = ctx.push.lock().unwrap_or_else(|e| e.into_inner()).take();
    let current_pair = || {
        ctx.status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .udp_port
            .checked_sub(UDP)
            .filter(|n| *n < PAIRS)
    };
    if let Some((ip, world)) = request {
        let result = async {
            let port = peers
                .iter()
                .find(|p| p.0 == ip)
                .ok_or_else(|| bad("Server disconnected. Reconnect and retry."))?
                .1;
            let socket = timeout(Duration::from_secs(4), TcpStream::connect((ip, port)))
                .await
                .map_err(|_| bad("Server connection timed out."))??;
            let pair = current_pair()
                .ok_or_else(|| bad("LAN share port is not active. Restart Local share and retry."))?;
            wire::push(socket, &key, &snap, pair, world.as_deref(), |msg| {
                ctx.update(|s| s.push_status = msg.into())
            })
            .await
        }
        .await;
        ctx.update(|s| {
            s.push_status = match result {
                Ok(count) => format!(
                    "{ip} verified and staged {count} mods. Deploy from the server when stopped."
                ),
                Err(error) => format!("Push to {ip} failed. {error}"),
            }
        });
    }
    let mut online = vec![];
    let mut nodes = HashSet::new();
    let Some(pair) = current_pair() else {
        return Ok(());
    };
    let mut conflicts = vec![];
    let mut errors = vec![];
    let mut changed = 0;
    let mut transferred = 0;
    for (ip, port) in peers {
        ctx.update(|s| s.message = format!("Comparing with {ip}…"));
        let link = match timeout(Duration::from_secs(3), TcpStream::connect((ip, port))).await {
            Ok(Ok(link)) => link,
            _ => {
                errors.push(format!("{ip} did not respond on TCP {port}."));
                continue;
            }
        };
        // Dedicated servers never import a peer's files on a heartbeat.
        let result = if c.server {
            wire::verify(link, &key, snap.node)
                .await
                .map(|peer| (Plan::default(), PreparedMods::default(), peer))
        } else {
            wire::pull(link, &key, &snap, pair, &stage, |bytes| {
                ctx.update(|s| s.received = transferred + bytes)
            })
            .await
        };
        let (plan, prepared, peer) = match result {
            Ok(r) => r,
            Err(e) => {
                if matches!(&e,AppError::Io(io) if matches!(io.kind(),std::io::ErrorKind::UnexpectedEof|std::io::ErrorKind::ConnectionReset))
                {
                    errors.push(format!("{ip} closed the connection. Refresh LAN rooms and join using the current host code."));
                } else {
                    errors.push(format!("{ip} · {e}"));
                }
                continue;
            }
        };
        transferred = ctx.status.lock().unwrap().received;
        if peer.node.is_nil() || nodes.insert(peer.node) {
            online.push(Connected {
                ip,
                ping_ms: peer.ping_ms,
                server: peer.server,
                receiver: peer.receiver,
                creator: peer.creator,
                legacy: peer.node.is_nil(),
            });
        }
        conflicts.extend(plan.conflicts);
        if plan.changes.is_empty() {
            continue;
        }
        let state = app.state::<AppState>();
        {
            let active = ctx.active.lock().unwrap();
            if !*active {
                return Ok(());
            }
            if Path::new(&state.staging_root()?) != stage {
                return Err(bad("Staging changed. Retrying."));
            }
            let _deployment = state
                .deployment
                .try_lock()
                .map_err(|_| bad("Waiting for profile deployment."))?;
            let _server = if c.server {
                Some(state.servers.exclusive()?)
            } else {
                None
            };
            commit(&state.db, c, &snap, &plan.changes, prepared)?;
        }
        let _ = app.emit("network-profile-changed", &c.profile);
        changed += plan.changes.len();
        snap = refresh(app, c, ctx, cache).await?.0;
    }
    online.sort_by_key(|p| (!p.server, p.creator != Some(true), p.ip));
    conflicts.sort();
    conflicts.dedup();
    ctx.update(|s| {
        s.peers = online;
        s.conflicts = conflicts;
        s.error = errors.join(" · ");
        if changed > 0 {
            s.changes = changed;
        }
        if !s.peers.is_empty() {
            s.last_sync = Some(chrono::Utc::now().to_rfc3339());
        }
        s.message = if s.peers.is_empty() {
            "Waiting for a paired computer…"
        } else if s.conflicts.is_empty() {
            "Profile checked"
        } else {
            "Review conflicting mods"
        }
        .into();
    });
    Ok(())
}
async fn replicate(app: &AppHandle, c: &Config, key: [u8; 32], ctx: Arc<Context>) {
    let mut cache = Cache::new();
    let mut full = Instant::now();
    loop {
        ctx.update(|s| {
            s.busy = true;
            s.received = 0;
            s.message = "Checking staged files…".into()
        });
        if full.elapsed().as_secs() > 300
            || ctx.rehash.swap(false, std::sync::atomic::Ordering::Relaxed)
        {
            cache.clear();
            full = Instant::now();
        }
        if let Err(e) = check(app, c, key, &ctx, &mut cache).await {
            *ctx.snapshot.write().unwrap() = None;
            ctx.update(|s| {
                s.error = e.to_string();
                s.message = "Check paused. Retrying automatically.".into();
                s.peers.clear();
            });
        }
        ctx.update(|s| s.busy = false);
        tokio::select! {
            _=tokio::time::sleep(Duration::from_secs(10))=>{},
            _=ctx.pulse.notified()=>{tokio::time::sleep(Duration::from_millis(750)).await;}
        }
    }
}
