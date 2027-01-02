use super::*;
use std::sync::Arc;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

const CHUNK: usize = 60 * 1024;
const PROTOCOL: &str = "Dragonwilds Sync / LAN profile / 1";
pub(super) const LAN_PAIR_MAGIC: [u8; 4] = *b"DWP1";
const LAN_PAIR_PROTOCOL: &str = "Dragonwilds Sync / LAN pair / 1";
fn channel_error(_: snow::Error) -> AppError {
    bad("Network profile handshake or encrypted transfer failed. Check the pairing code.")
}
async fn frame(s: &mut TcpStream, buffer: &mut [u8]) -> AppResult<usize> {
    let n = tokio::time::timeout(std::time::Duration::from_secs(10), s.read_u16())
        .await
        .map_err(|_| bad("LAN transfer timed out."))?? as usize;
    if n == 0 || n > buffer.len() {
        return Err(bad("Invalid LAN frame."));
    }
    tokio::time::timeout(
        std::time::Duration::from_secs(15),
        s.read_exact(&mut buffer[..n]),
    )
    .await
    .map_err(|_| bad("Incomplete LAN frame."))??;
    Ok(n)
}
async fn send(s: &mut TcpStream, bytes: &[u8]) -> AppResult<()> {
    s.write_u16(bytes.len() as u16).await?;
    s.write_all(bytes).await?;
    Ok(())
}
struct Channel {
    stream: TcpStream,
    noise: snow::TransportState,
    buffer: Vec<u8>,
    plain: Vec<u8>,
}
impl Channel {
    async fn open(mut stream: TcpStream, key: &[u8; 32], initiator: bool) -> AppResult<Self> {
        stream.set_nodelay(true)?;
        let builder = snow::Builder::new(
            "Noise_NNpsk0_25519_ChaChaPoly_BLAKE2s"
                .parse()
                .map_err(channel_error)?,
        )
        .psk(0, key)
        .map_err(channel_error)?;
        let mut handshake = if initiator {
            builder.build_initiator()
        } else {
            builder.build_responder()
        }
        .map_err(channel_error)?;
        let mut buffer = vec![0; 65535];
        let mut plain = vec![0; 65535];
        for writing in [initiator, !initiator] {
            if writing {
                let size = handshake
                    .write_message(PROTOCOL.as_bytes(), &mut buffer)
                    .map_err(channel_error)?;
                send(&mut stream, &buffer[..size]).await?;
            } else {
                let n = frame(&mut stream, &mut buffer).await?;
                let size = handshake
                    .read_message(&buffer[..n], &mut plain)
                    .map_err(channel_error)?;
                if &plain[..size] != PROTOCOL.as_bytes() {
                    return Err(bad("Incompatible Sync profile protocol."));
                }
            }
        }
        Ok(Self {
            stream,
            noise: handshake.into_transport_mode().map_err(channel_error)?,
            buffer,
            plain,
        })
    }
    async fn open_ephemeral(mut stream: TcpStream, initiator: bool) -> AppResult<Self> {
        stream.set_nodelay(true)?;
        let builder = snow::Builder::new(
            "Noise_NN_25519_ChaChaPoly_BLAKE2s"
                .parse()
                .map_err(channel_error)?,
        );
        let mut handshake = if initiator {
            builder.build_initiator()
        } else {
            builder.build_responder()
        }
        .map_err(channel_error)?;
        let mut buffer = vec![0; 65535];
        let mut plain = vec![0; 65535];
        for writing in [initiator, !initiator] {
            if writing {
                let size = handshake
                    .write_message(LAN_PAIR_PROTOCOL.as_bytes(), &mut buffer)
                    .map_err(channel_error)?;
                send(&mut stream, &buffer[..size]).await?;
            } else {
                let n = frame(&mut stream, &mut buffer).await?;
                let size = handshake
                    .read_message(&buffer[..n], &mut plain)
                    .map_err(channel_error)?;
                if &plain[..size] != LAN_PAIR_PROTOCOL.as_bytes() {
                    return Err(bad("Incompatible LAN pairing protocol."));
                }
            }
        }
        Ok(Self {
            stream,
            noise: handshake.into_transport_mode().map_err(channel_error)?,
            buffer,
            plain,
        })
    }
    async fn put(&mut self, bytes: &[u8]) -> AppResult<()> {
        let n = self
            .noise
            .write_message(bytes, &mut self.buffer)
            .map_err(channel_error)?;
        send(&mut self.stream, &self.buffer[..n]).await
    }
    async fn wait(&mut self, seconds: u64) -> AppResult<&[u8]> {
        // Wait for a human decision or for the peer to finish staging a large file.
        let mut byte = [0];
        if tokio::time::timeout(
            std::time::Duration::from_secs(seconds),
            self.stream.peek(&mut byte),
        )
        .await
        .map_err(|_| bad("Server confirmation timed out."))??
            == 0
        {
            return Err(bad(
                "The lobby closed the connection. Recheck the pairing code and update both PCs.",
            ));
        }
        self.get().await
    }
    async fn get(&mut self) -> AppResult<&[u8]> {
        let n = frame(&mut self.stream, &mut self.buffer).await?;
        let size = self
            .noise
            .read_message(&self.buffer[..n], &mut self.plain)
            .map_err(channel_error)?;
        Ok(&self.plain[..size])
    }
    // New clients ask over the authenticated channel. Older hosts interpret the
    // query as a different revision and immediately return their manifest.
    async fn identify(
        &mut self,
        node: Uuid,
        pair: Option<u16>,
    ) -> AppResult<(Peer, Option<String>)> {
        let hello = format!(
            "peer-v2 {node} {}",
            pair.map_or("-".into(), |v| v.to_string())
        );
        let start = std::time::Instant::now();
        self.put(hello.as_bytes()).await?;
        let response = self.get().await?;
        let ping_ms = start.elapsed().as_millis().max(1) as u64;
        if response.len() == 64 && response.iter().all(u8::is_ascii_hexdigit) {
            return Ok((
                Peer {
                    ping_ms,
                    ..Default::default()
                },
                Some(String::from_utf8_lossy(response).into_owned()),
            ));
        }
        let mut peer: Peer =
            serde_json::from_slice(response).map_err(|_| bad("Invalid LAN peer response."))?;
        if peer.node.is_nil() || peer.node == node {
            return Err(bad("This is the same Sync profile on this PC."));
        }
        peer.ping_ms = ping_ms;
        Ok((peer, None))
    }

    async fn request(
        &mut self,
        previous: Option<String>,
        our_rev: &str,
    ) -> AppResult<Option<Manifest>> {
        let rev = if let Some(rev) = previous {
            rev
        } else {
            self.put(our_rev.as_bytes()).await?;
            String::from_utf8(self.get().await?.to_vec()).map_err(|_| bad("Invalid revision."))?
        };
        if rev == our_rev {
            return Ok(None);
        }
        let mut json = vec![];
        loop {
            let chunk = self.get().await?;
            if chunk.is_empty() {
                break;
            }
            if json.len() + chunk.len() > MAX_MANIFEST {
                return Err(bad("Oversized network manifest."));
            }
            json.extend_from_slice(chunk);
        }
        if hash(&json) != rev {
            return Err(bad("Manifest checksum did not match."));
        }
        let remote = serde_json::from_slice(&json)?;
        validate(&remote)?;
        Ok(Some(remote))
    }
    async fn receive(
        &mut self,
        snap: &Snapshot,
        stage: &Path,
        changes: &Manifest,
        progress: impl Fn(u64),
    ) -> AppResult<PreparedMods> {
        let mut staged = PreparedMods::new();
        let root = stage.join("mods");
        if !stage.is_absolute() {
            return Err(bad("Select an absolute staging folder."));
        }
        guard(stage.ancestors().last().unwrap(), &root)?;
        fs::create_dir_all(&root)?;
        let mut received = 0;
        let mut reused = HashMap::new();
        for (key, unit) in changes {
            if unit.removed
                || snap.manifest.get(key).is_some_and(|old| {
                    old.files == unit.files
                        && old.version == unit.version
                        && old.source == unit.source
                        && old.name == unit.name
                        && old.folder == unit.folder
                })
            {
                continue;
            }
            let id = Uuid::new_v4().to_string();
            let dir = tempfile::Builder::new()
                .prefix(&id)
                .rand_bytes(0)
                .tempdir_in(&root)?;
            for part in &unit.files {
                let to = dir.path().join(&part.path);
                guard(dir.path(), &to)?;
                tokio::fs::create_dir_all(to.parent().unwrap()).await?;
                let mut dest = tokio::fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&to)
                    .await?;
                let mut remaining = part.size;
                let mut digest = Sha256::new();
                if let Some(local) = snap.paths.get(&part.sha).or_else(|| reused.get(&part.sha)) {
                    regular(local)?;
                    let mut input = tokio::fs::File::open(local).await?;
                    let mut buf = vec![0; CHUNK];
                    while remaining > 0 {
                        let n = input.read(&mut buf).await?;
                        if n == 0 || n as u64 > remaining {
                            return Err(bad("A local mod changed during sync."));
                        }
                        digest.update(&buf[..n]);
                        dest.write_all(&buf[..n]).await?;
                        remaining -= n as u64;
                    }
                } else if remaining > 0 {
                    self.put(part.sha.as_bytes()).await?;
                    while remaining > 0 {
                        let bytes = self.get().await?;
                        if bytes.is_empty() || bytes.len() as u64 > remaining {
                            return Err(bad("Unexpected file size."));
                        }
                        digest.update(bytes);
                        dest.write_all(bytes).await?;
                        remaining -= bytes.len() as u64;
                        received += bytes.len() as u64;
                        progress(received);
                    }
                }
                dest.flush().await?;
                if hex::encode(digest.finalize()) != part.sha {
                    return Err(bad(format!(
                        "{} failed verification. The previous profile is unchanged.",
                        unit.name
                    )));
                }
                reused.insert(part.sha.clone(), to);
            }
            finish_unit(snap, key, unit, &dir).await?;
            staged.insert(key.clone(), Prepared { id, dir });
        }
        Ok(staged)
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Peer {
    pub node: Uuid,
    pub server: bool,
    pub receiver: bool,
    #[serde(default)]
    pub review_push: bool,
    pub creator: Option<bool>,
    #[serde(skip)]
    pub ping_ms: u64,
}

pub(super) async fn verify(socket: TcpStream, secret: &[u8; 32], node: Uuid) -> AppResult<Peer> {
    let mut channel = Channel::open(socket, secret, true).await?;
    Ok(channel.identify(node, None).await?.0)
}

pub(super) async fn pull(
    socket: TcpStream,
    secret: &[u8; 32],
    local: &Snapshot,
    pair: u16,
    stage: &Path,
    progress: impl Fn(u64),
) -> AppResult<(Plan, PreparedMods, Peer)> {
    let mut channel = Channel::open(socket, secret, true).await?;
    let (peer, previous) = channel.identify(local.node, Some(pair)).await?;
    if peer.server && peer.review_push {
        channel.put(b"status-v3").await?;
        if channel.get().await? != b"online" {
            return Err(bad("Server is not ready."));
        }
        return Ok((Plan::default(), PreparedMods::default(), peer));
    }
    let Some(remote) = channel.request(previous, &local.revision).await? else {
        return Ok((Plan::default(), PreparedMods::default(), peer));
    };
    let plan = plan(local, &remote)?;
    let prepared = channel
        .receive(local, stage, &plan.changes, progress)
        .await?;
    channel.put(&[]).await?;
    Ok((plan, prepared, peer))
}

// The sender opens the only connection. It never receives a server path.
pub(super) struct Offer {
    channel: Channel,
    pub mods: Manifest,
}
impl Offer {
    pub async fn needs_migration(&mut self) -> AppResult<()> {
        self.channel.put(b"migrate").await
    }
    pub async fn refuse(&mut self) -> AppResult<()> {
        self.channel.put(b"declined").await
    }
    pub async fn receive(
        &mut self,
        snap: &Snapshot,
        stage: &Path,
        progress: impl Fn(u64),
    ) -> AppResult<PreparedMods> {
        self.channel.put(b"approved").await?;
        self.channel
            .receive(snap, stage, &self.mods, progress)
            .await
    }
    pub async fn finish(&mut self, ok: bool) -> AppResult<()> {
        self.channel.put(if ok { b"" } else { b"failed" }).await
    }
}

pub(super) async fn push(
    socket: TcpStream,
    secret: &[u8; 32],
    local: &Snapshot,
    pair: u16,
    world: Option<&str>,
    status: impl Fn(&str),
) -> AppResult<usize> {
    if local.server {
        return Err(bad("Push from a gaming profile."));
    }
    let mods: Manifest = local
        .manifest
        .iter()
        .filter(|(_, u)| !u.removed && u.compatible(true, false))
        .map(|(k, u)| (k.clone(), u.clone()))
        .collect();
    validate(&mods)?;
    if mods.is_empty() {
        return Err(bad("No server-compatible mods. Choose a populated gaming profile or import installed mods."));
    }
    let mut ch = Channel::open(socket, secret, true).await?;
    let (peer, _) = ch.identify(local.node, Some(pair)).await?;
    if !peer.server || !peer.review_push {
        return Err(bad(
            "Update Sync on the server and choose Dedicated Server in this lobby.",
        ));
    }
    ch.put(format!("push-v3:{}", world.unwrap_or_default()).as_bytes())
        .await?;
    if ch.get().await? != b"list" {
        return Err(bad("The selected server profile did not match."));
    }
    for chunk in serde_json::to_vec(&mods)?.chunks(CHUNK) {
        ch.put(chunk).await?;
    }
    ch.put(&[]).await?;
    status("Waiting for confirmation on the server…");
    match ch.wait(135).await? {
        b"approved" => {}
        b"migrate" => return Err(bad("Matching folders are already installed. On the server, open Host → Migrate profile, then push again.")),
        b"declined" => {
            return Err(bad(
                "Server declined the push, was busy, or the request expired.",
            ))
        }
        _ => return Err(bad("The server could not review the requested mods.")),
    }
    status("Server approved. Transferring and verifying files…");
    let hashes = mods
        .values()
        .flat_map(|u| u.files.iter().map(|p| p.sha.as_str()))
        .collect();
    send_files(&mut ch, local, Some(&hashes)).await?;
    Ok(mods.len())
}

#[cfg(test)]
pub(super) async fn old_prompt(socket: TcpStream, key: &[u8; 32]) -> AppResult<bool> {
    let mut ch = Channel::open(socket, key, true).await?;
    ch.put(b"server-pull-v1").await?;
    Ok(ch.get().await? == b"server-pull-v1")
}

#[cfg(test)]
pub(super) async fn serve(
    socket: TcpStream,
    secret: &[u8; 32],
    snap: Arc<Snapshot>,
) -> AppResult<bool> {
    Ok(serve_peer(socket, secret, snap).await?.0)
}

#[cfg(test)]
pub(super) async fn serve_peer(
    socket: TcpStream,
    secret: &[u8; 32],
    snap: Arc<Snapshot>,
) -> AppResult<(bool, Option<u16>)> {
    session(socket, secret, snap, &mut None).await
}

pub(super) async fn session(
    socket: TcpStream,
    secret: &[u8; 32],
    snap: Arc<Snapshot>,
    incoming: &mut Option<Offer>,
) -> AppResult<(bool, Option<u16>)> {
    let mut channel = Channel::open(socket, secret, false).await?;
    let mut request = channel.get().await?;
    let mut pair = None;
    if let Some(hello) = request.strip_prefix(b"peer-v2 ") {
        let (id, port) = std::str::from_utf8(hello)
            .ok()
            .and_then(|s| s.split_once(' '))
            .ok_or_else(|| bad("Invalid peer hello."))?;
        let node = Uuid::parse_str(id).map_err(|_| bad("Invalid peer ID."))?;
        if node == snap.node {
            return Err(bad("Ignoring our own LAN connection."));
        }
        if port != "-" {
            if node.is_nil() {
                return Err(bad("Missing peer ID."));
            }
            pair = Some(
                port.parse::<u16>()
                    .ok()
                    .filter(|v| *v < service::PAIRS)
                    .ok_or_else(|| bad("Invalid LAN port pair."))?,
            );
        }
        let info = Peer {
            node: snap.node,
            server: snap.server,
            receiver: snap.receiver,
            review_push: snap.server,
            creator: snap.creator,
            ping_ms: 0,
        };
        channel.put(&serde_json::to_vec(&info)?).await?;
        if pair.is_none() {
            return Ok((false, None));
        }
        request = channel.get().await?;
    }
    if request == b"status-v3" {
        channel.put(b"online").await?;
        return Ok((false, pair));
    }
    if let Some(world) = request.strip_prefix(b"push-v3:") {
        if pair.is_none()
            || !snap.server
            || (!world.is_empty()
                && !snap
                    .receiver_world
                    .as_ref()
                    .is_some_and(|id| id.as_bytes() == world))
        {
            channel.put(b"wrong-target").await?;
            return Ok((false, pair));
        }
        channel.put(b"list").await?;
        let mut json = Vec::new();
        loop {
            let chunk = channel.get().await?;
            if chunk.is_empty() {
                break;
            }
            if json.len() + chunk.len() > MAX_MANIFEST {
                return Err(bad("Oversized server push."));
            }
            json.extend_from_slice(chunk);
        }
        let mods: Manifest = serde_json::from_slice(&json)?;
        validate(&mods)?;
        if mods.is_empty()
            || mods
                .values()
                .any(|u| u.removed || !u.compatible(true, false))
        {
            return Err(bad("Invalid server mod list."));
        }
        *incoming = Some(Offer { channel, mods });
        return Ok((true, pair));
    }
    if request.starts_with(b"pull-world:") || request == b"server-pull-v1" {
        channel.put(b"review-required").await?;
        return Ok((false, pair));
    }
    // Send an empty manifest and expose no file hashes in receive-only mode.
    let snap = if snap.receiver {
        Arc::new(Snapshot {
            revision: hash(b"{}"),
            ..Default::default()
        })
    } else {
        snap
    };
    let matches = request == snap.revision.as_bytes();
    channel.put(snap.revision.as_bytes()).await?;
    if matches {
        return Ok((false, pair));
    }
    let json = serde_json::to_vec(&snap.manifest)?;
    for bytes in json.chunks(CHUNK) {
        channel.put(bytes).await?
    }
    channel.put(&[]).await?;
    send_files(&mut channel, &snap, None).await?;
    Ok((false, pair))
}

async fn send_files(
    channel: &mut Channel,
    snap: &Snapshot,
    allowed: Option<&HashSet<&str>>,
) -> AppResult<()> {
    // Only serve exact content hashes from this immutable snapshot, once per connection.
    let mut served = HashSet::new();
    let mut buf = vec![0; CHUNK];
    loop {
        let request = channel.wait(150).await?;
        if request == b"failed" {
            return Err(bad(
                "Server could not stage the profile. Check Local share on the server.",
            ));
        }
        if request.is_empty() {
            return Ok(());
        }
        let sha = std::str::from_utf8(request).map_err(|_| bad("Invalid file request."))?;
        if allowed.is_some_and(|hashes| !hashes.contains(sha)) {
            return Err(bad("File was not offered."));
        }
        let path = snap.paths.get(sha).ok_or_else(|| bad("File not shared."))?;
        if !served.insert(sha.to_owned()) {
            return Err(bad("Duplicate file request."));
        }
        regular(path)?;
        let mut file = tokio::fs::File::open(path).await?;
        let mut remaining = file.metadata().await?.len();
        if remaining > MAX_FILE {
            return Err(bad("File changed during transfer."));
        }
        while remaining > 0 {
            let len = CHUNK.min(remaining as usize);
            file.read_exact(&mut buf[..len]).await?;
            channel.put(&buf[..len]).await?;
            remaining -= len as u64;
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PairRequest {
    pub name: String,
    pub role: String,
}

pub(super) struct PairOffer {
    channel: Channel,
    pub request: PairRequest,
}

impl PairOffer {
    pub async fn accept(mut self, key: &[u8; 32]) -> AppResult<()> {
        self.channel.put(b"approved").await?;
        self.channel.put(key).await
    }
    pub async fn decline(mut self) -> AppResult<()> {
        self.channel.put(b"declined").await
    }
}

fn clean_peer_name(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(64)
        .collect();
    if cleaned.is_empty() {
        "LAN PC".into()
    } else {
        cleaned
    }
}

pub(super) async fn request_lan_pair(
    mut socket: TcpStream,
    req: &PairRequest,
) -> AppResult<[u8; 32]> {
    socket.write_all(&LAN_PAIR_MAGIC).await?;
    let mut channel = Channel::open_ephemeral(socket, true).await?;
    let payload = serde_json::to_vec(&PairRequest {
        name: clean_peer_name(&req.name),
        role: if req.role == "server" {
            "server".into()
        } else {
            "client".into()
        },
    })?;
    channel.put(&payload).await?;
    match channel.wait(65).await? {
        b"approved" => {
            let bytes = channel.get().await?;
            bytes
                .try_into()
                .map_err(|_| bad("Host sent an invalid LAN key."))
        }
        b"declined" => Err(bad("The host declined the connection request or was busy.")),
        _ => Err(bad("The host could not approve this LAN connection.")),
    }
}

pub(super) async fn accept_lan_pair(mut socket: TcpStream) -> AppResult<PairOffer> {
    let mut magic = [0u8; 4];
    tokio::time::timeout(
        std::time::Duration::from_secs(5),
        socket.read_exact(&mut magic),
    )
    .await
    .map_err(|_| bad("LAN pairing handshake timed out."))??;
    if magic != LAN_PAIR_MAGIC {
        return Err(bad("Invalid LAN pairing header."));
    }
    let mut channel = Channel::open_ephemeral(socket, false).await?;
    let bytes = channel.get().await?;
    if bytes.len() > 1024 {
        return Err(bad("Oversized LAN pairing request."));
    }
    let raw: PairRequest =
        serde_json::from_slice(bytes).map_err(|_| bad("Invalid LAN pairing request."))?;
    let request = PairRequest {
        name: clean_peer_name(&raw.name),
        role: if raw.role == "server" {
            "server".into()
        } else {
            "client".into()
        },
    };
    Ok(PairOffer { channel, request })
}

#[cfg(test)]
mod pair_tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn zero_code_lan_pair_transfers_key_when_approved_and_rejects_when_declined() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let expected = [42u8; 32];

        let host = tokio::spawn(async move {
            let (sock, _) = listener.accept().await.unwrap();
            let offer = accept_lan_pair(sock).await.unwrap();
            assert_eq!(offer.request.name, "LivingRoomPC");
            assert_eq!(offer.request.role, "client");
            offer.accept(&expected).await.unwrap();

            let (sock2, _) = listener.accept().await.unwrap();
            let offer2 = accept_lan_pair(sock2).await.unwrap();
            assert_eq!(offer2.request.role, "server");
            offer2.decline().await.unwrap();
        });

        let sock = TcpStream::connect(addr).await.unwrap();
        let got = request_lan_pair(
            sock,
            &PairRequest {
                name: "LivingRoomPC".into(),
                role: "client".into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(got, expected);

        let sock2 = TcpStream::connect(addr).await.unwrap();
        let err = request_lan_pair(
            sock2,
            &PairRequest {
                name: "ServerBox".into(),
                role: "server".into(),
            },
        )
        .await
        .unwrap_err();
        assert!(err.to_string().contains("declined"));

        host.await.unwrap();
    }
}
