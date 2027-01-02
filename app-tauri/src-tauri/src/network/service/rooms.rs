//! LAN discovery is a hint only. Never advertise keys, names, paths or manifests.
use super::*;

pub(super) const MULTICAST: Ipv4Addr = Ipv4Addr::new(239, 255, 68, 87);
pub(super) const SEED: &str = "network_last_host";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Endpoint {
    pub(super) ip: Ipv4Addr,
    pub(super) index: u16,
    group: String,
}

impl Endpoint {
    pub(super) fn valid(&self, group: &str, nets: &[Interface]) -> bool {
        self.group == group && self.index < PAIRS && local(self.ip, nets)
    }
}

#[derive(Serialize, Debug)]
pub struct Room {
    #[serde(flatten)]
    target: Endpoint,
    role: String,
}

fn query(nonce: &str) -> String {
    format!("DWR2 find {nonce} ................................")
}
pub(super) fn answer(packet: &[u8], c: &Config) -> Option<String> {
    let nonce = std::str::from_utf8(packet)
        .ok()?
        .strip_prefix("DWR2 find ")?
        .split_once(' ')?
        .0;
    if nonce.len() != 32
        || !nonce.bytes().all(|b| b.is_ascii_hexdigit())
        || query(nonce).as_bytes() != packet
    {
        return None;
    }
    let role = if c.server {
        "server"
    } else {
        match c.creator {
            Some(true) => "coop",
            Some(false) => return None,
            None => "shared",
        }
    };
    Some(format!("DWR2 {nonce} {} {role}", c.group))
}

fn parse(
    packet: &[u8],
    addr: std::net::SocketAddr,
    nonce: &str,
    nets: &[Interface],
) -> Option<Room> {
    let IpAddr::V4(ip) = addr.ip() else {
        return None;
    };
    let index = offset(addr.port())?;
    if !local(ip, nets) {
        return None;
    }
    let mut parts = std::str::from_utf8(packet).ok()?.split(' ');
    if parts.next()? != "DWR2" || parts.next()? != nonce {
        return None;
    }
    let group = parts.next()?;
    let role = parts.next()?;
    if group.len() != 24
        || !group.bytes().all(|b| b.is_ascii_hexdigit())
        || !matches!(role, "server" | "coop" | "shared")
        || parts.next().is_some()
    {
        return None;
    }
    Some(Room {
        target: Endpoint {
            ip,
            index,
            group: group.into(),
        },
        role: role.into(),
    })
}

async fn browse(net: Interface, nets: Vec<Interface>) -> AppResult<Vec<Room>> {
    let socket = UdpSocket::bind((net.ip, 0)).await?;
    socket.set_broadcast(true)?;
    socket.set_multicast_ttl_v4(1)?;
    let nonce = Uuid::new_v4().simple().to_string();
    let packet = query(&nonce);
    let mut sent = false;
    for dest in net
        .broadcast
        .filter(Ipv4Addr::is_private)
        .into_iter()
        .chain([MULTICAST])
    {
        for n in 0..PAIRS {
            sent |= socket
                .send_to(packet.as_bytes(), (dest, UDP + n))
                .await
                .is_ok();
        }
    }
    if !sent {
        return Err(bad("Could not send LAN discovery requests."));
    }
    let mut buf = [0; 128];
    let mut rooms = BTreeMap::new();
    let deadline = tokio::time::Instant::now() + Duration::from_millis(850);
    while rooms.len() < 32 && tokio::time::Instant::now() < deadline {
        let Ok(Ok((len, addr))) =
            tokio::time::timeout_at(deadline, socket.recv_from(&mut buf)).await
        else {
            break;
        };
        if let Some(room) = parse(&buf[..len], addr, &nonce, &nets) {
            rooms.insert((room.target.ip, room.target.index), room);
        }
    }
    Ok(rooms.into_values().collect())
}

#[tauri::command]
pub async fn network_rooms(network: State<'_, NetworkShare>) -> AppResult<Vec<Room>> {
    let ctx = network.0.lock().unwrap().ctx.clone();
    if !ctx.status.lock().unwrap().enabled {
        return Ok(vec![]);
    }
    let nets = interfaces()?;
    let mut jobs = JoinSet::new();
    for net in nets.iter().filter(|i| i.prefixlen < 31).take(16) {
        jobs.spawn(browse(net.clone(), nets.clone()));
    }
    let mut result = BTreeMap::new();
    let mut ok = false;
    while let Some(reply) = jobs.join_next().await {
        if let Ok(Ok(rooms)) = reply {
            ok = true;
            for room in rooms {
                result.insert((room.target.ip, room.target.index), room);
            }
        }
    }
    if !ok {
        return Err(bad(
            "No usable private IPv4 connection. Check Wi-Fi or Ethernet.",
        ));
    }
    // A paired room found on an adapter missed by the default route can
    // trigger a comparison. Only an encrypted pull marks it connected.
    let group = ctx.status.lock().unwrap().group.clone();
    if !group.is_empty() {
        let mut peers = ctx.peers.lock().unwrap();
        for room in result.values() {
            let dest = &room.target;
            if dest.group == group && (peers.len() < 32 || peers.contains_key(&dest.ip))
                && peers.insert(dest.ip, (Instant::now(), dest.index)).is_none_or(|old|old.1!=dest.index) {
                ctx.pulse.notify_one();
            }
        }
    }
    Ok(result.into_values().take(32).collect())
}

pub(super) fn decode(code: &str) -> AppResult<[u8; 32]> {
    code.trim()
        .strip_prefix("DW1-")
        .and_then(|s| URL_SAFE_NO_PAD.decode(s).ok())
        .and_then(|v| v.try_into().ok())
        .ok_or_else(|| bad("Paste the complete pairing code from another computer."))
}

#[tauri::command]
pub async fn verify_room(
    state: State<'_, AppState>,
    address: String,
    code: Option<String>,
    room: Option<Endpoint>,
) -> AppResult<Endpoint> {
    if !enabled(&state.db)? {
        return Err(bad("Enable Local share first."));
    }
    let ip = address
        .trim()
        .parse::<Ipv4Addr>()
        .map_err(|_| bad("Enter a private IPv4 address."))?;
    let nets = interfaces()?;
    if !local(ip, &nets) {
        return Err(bad("Choose another computer on your private subnet."));
    }
    let cfg = configured(&state.db)?;
    let key = match code {
        Some(code) => decode(&code)?,
        None if cfg.is_some() => saved_key(&state.data_dir)?,
        _ => return Err(bad("Enter the room pairing code.")),
    };
    let group = group(&key);
    if room
        .as_ref()
        .is_some_and(|r| r.ip != ip || !r.valid(&group, &nets))
    {
        return Err(bad(
            "That code doesn’t match the selected room. Copy its code from the host.",
        ));
    }
    let node = cfg.map_or(Uuid::nil(), |c| c.node);
    let mut answered = false;
    // Steam or another running instance may have taken the advertised pair
    // between discovery and join. Authenticate the advertised pair first.
    let first = room.as_ref().map_or(0,|r|r.index);
    for index in std::iter::once(first).chain((0..PAIRS).filter(|n|*n!=first)) {
        if let Ok(Ok(socket)) = timeout(
            Duration::from_millis(1200),
            TcpStream::connect((ip, TCP + index)),
        )
        .await
        {
            answered = true;
            if let Ok(Ok(_)) =
                timeout(Duration::from_secs(3), wire::verify(socket, &key, node)).await
            {
                return Ok(Endpoint { ip, index, group });
            }
        }
    }
    Err(bad(if answered {
        "Could not verify this room. Check the host’s code and that its profile is ready."
    } else {
        "Host unreachable. Keep Sync open and allow it on the private network on both PCs."
    }))
}

#[tauri::command]
pub async fn join_lan_room(
    app: AppHandle,
    network: State<'_, NetworkShare>,
    state: State<'_, AppState>,
    room: Endpoint,
    profile_id: String,
    server: Option<bool>,
    receiver: Option<bool>,
    replace_group: Option<String>,
) -> AppResult<Status> {
    if !enabled(&state.db)? {
        return Err(bad("Turn on Local LAN Share first."));
    }
    let nets = interfaces()?;
    if room.index >= PAIRS || !local(room.ip, &nets) {
        return Err(bad("Choose a computer on your local private network."));
    }
    let server = server.unwrap_or(false);
    let receiver = server && receiver.unwrap_or(true);
    {
        let service = network.0.lock().unwrap();
        let previous = configured(&state.db)?;
        if previous.as_ref().map(|c| &c.group) != replace_group.as_ref()
            || service.status().incoming.is_some()
        {
            return Err(bad(
                "Lobby busy or changed. Check the current lobby and retry.",
            ));
        }
    }
    target(&state.db, &profile_id, server, receiver)?;

    let computer_name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if server {
                "Dedicated Server".into()
            } else {
                "Gaming PC".into()
            }
        });
    let pair_req = wire::PairRequest {
        name: computer_name,
        role: if server {
            "server".into()
        } else {
            "client".into()
        },
    };

    let mut socket = None;
    let first = room.index;
    let mut connected_index = first;
    for index in std::iter::once(first).chain((0..PAIRS).filter(|n| *n != first)) {
        if let Ok(Ok(stream)) = timeout(
            Duration::from_millis(1500),
            TcpStream::connect((room.ip, TCP + index)),
        )
        .await
        {
            socket = Some(stream);
            connected_index = index;
            break;
        }
    }
    let socket = socket.ok_or_else(|| {
        bad("Host unreachable. Keep Sync open and allow it on the private network on both PCs.")
    })?;
    let secret = wire::request_lan_pair(socket, &pair_req).await?;
    if group(&secret) != room.group {
        return Err(bad(
            "Host room changed while connecting. Refresh LAN rooms and try again.",
        ));
    }

    let mut service = network.0.lock().unwrap();
    if !enabled(&state.db)? {
        return Err(bad("Local LAN Share was disabled while connecting."));
    }
    let previous = configured(&state.db)?;
    if previous.as_ref().map(|c| &c.group) != replace_group.as_ref()
        || service.status().incoming.is_some()
    {
        return Err(bad(
            "Lobby changed while connecting. Check the current lobby and try again.",
        ));
    }
    target(&state.db, &profile_id, server, receiver)?;
    let config = Config {
        creator: Some(false),
        profile: profile_id,
        server,
        receiver,
        group: group(&secret),
        node: Uuid::new_v4(),
    };
    let dest = Endpoint {
        ip: room.ip,
        index: connected_index,
        group: config.group.clone(),
    };
    let seed = serde_json::to_string(&dest)?;
    let serialized = serde_json::to_string(&config)?;
    let previous_seed = state.db.get_setting(SEED)?.unwrap_or_default();
    let previous_key = previous.map(|_| saved_key(&state.data_dir)).transpose()?;
    let credential = entry(&state.data_dir)?;
    credential
        .set_secret(&secret)
        .map_err(|_| bad("Could not store the network pairing key."))?;
    if let Err(e) = state
        .db
        .set_setting(SEED, &seed)
        .and_then(|_| state.db.set_setting(PROFILE, &serialized))
    {
        if let Some(key) = previous_key {
            let _ = credential.set_secret(&key);
        } else {
            let _ = credential.delete_credential();
        }
        let _ = state.db.set_setting(SEED, &previous_seed);
        return Err(e);
    }
    if let Err(e) = resume(&app, &mut service) {
        service.ctx.update(|s| s.error = e.to_string());
    }
    Ok(service.status())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn discovery_handles_alternate_ports_and_does_not_list_self_or_another_subnet() {
        let nonce = "0123456789abcdef0123456789abcdef";
        let config = Config {
            creator: Some(true),
            profile: "private-name".into(),
            node: Uuid::new_v4(),
            server: true,
            receiver: true,
            group: group(&[5; 32]),
        };
        let nets = [Interface {
            ip: "192.168.1.11".parse().unwrap(),
            netmask: "255.255.255.0".parse().unwrap(),
            prefixlen: 24,
            broadcast: Some("192.168.1.255".parse().unwrap()),
        }];
        let packet = answer(query(nonce).as_bytes(), &config).unwrap();
        assert!(!packet.contains(&config.profile));
        assert!(!packet.contains(&config.node.to_string()));
        let from = "192.168.1.42:27055".parse().unwrap();
        let room = parse(packet.as_bytes(), from, nonce, &nets).unwrap();
        assert_eq!(room.target.index, 3);
        assert_eq!(room.role, "server");
        assert!(room.target.valid(&config.group, &nets));
        assert!(!room.target.valid("another group", &nets));
        for addr in [
            "192.168.1.11:27052",
            "192.168.1.42:27056",
            "192.168.1.255:27053",
            "192.168.2.42:27052",
            "203.0.113.1:27052",
        ] {
            assert!(parse(packet.as_bytes(), addr.parse().unwrap(), nonce, &nets).is_none());
        }
        assert!(parse(packet.as_bytes(), from, "stale", &nets).is_none());
        let mut pc = Config {
            server: false,
            receiver: false,
            ..config
        };
        assert!(answer(query(nonce).as_bytes(), &pc)
            .unwrap()
            .ends_with(" coop"));
        pc.creator = Some(false);
        assert!(answer(query(nonce).as_bytes(), &pc).is_none());
    }
}
