//! Personal, opt-in device sharing. Only the selected local profiles and saves leave this PC.
//! One encrypted .sync package per writer. Receivers review changes before installing copies.
use super::*;
use crate::world_manager::save_share;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use chacha20poly1305::{
    aead::{Aead, Payload},
    KeyInit, XChaCha20Poly1305, XNonce,
};
use serde_json::{json, Value};
use std::io::{Read, Seek, Write};

const SETTING: &str = "personal-link-v1";
const BLOCK: usize = 1024 * 1024;
static BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

struct BusyGuard(&'static std::sync::atomic::AtomicBool);
impl Drop for BusyGuard {
    fn drop(&mut self) {
        self.0.store(false, std::sync::atomic::Ordering::Release);
    }
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Link {
    file: PathBuf,
    device: Uuid,
    profiles: Vec<String>,
    saves: Vec<String>,
    auto: bool,
}
#[derive(Serialize, Deserialize)]
struct Packet {
    device: Uuid,
    title: String,
    platform: GamePlatform,
    manifest: Manifest,
    saves: Vec<Part>,
    excluded: usize,
    updated: String,
}
fn nonce<const N: usize>() -> AppResult<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| bad("Random generator unavailable."))?;
    Ok(bytes)
}
fn seal(out: &mut impl Write, key: &[u8; 32], context: &str, bytes: &[u8]) -> AppResult<()> {
    let n = nonce::<24>()?;
    let data = XChaCha20Poly1305::new(key.into())
        .encrypt(
            &XNonce::from(n),
            Payload {
                msg: bytes,
                aad: context.as_bytes(),
            },
        )
        .map_err(|_| bad("Could not protect profile."))?;
    out.write_all(&n)?;
    out.write_all(&(data.len() as u32).to_le_bytes())?;
    out.write_all(&data)?;
    Ok(())
}
fn unseal(input: &mut impl Read, key: &[u8; 32], context: &str, max: usize) -> AppResult<Vec<u8>> {
    let mut n = [0; 24];
    let mut size = [0; 4];
    input.read_exact(&mut n)?;
    input.read_exact(&mut size)?;
    let len = u32::from_le_bytes(size) as usize;
    if len < 16 || len > max + 16 {
        return Err(bad("Invalid device record size."));
    }
    let mut data = vec![0; len];
    input.read_exact(&mut data)?;
    XChaCha20Poly1305::new(key.into())
        .decrypt(
            &XNonce::from(n),
            Payload {
                msg: &data,
                aad: context.as_bytes(),
            },
        )
        .map_err(|_| bad("Wrong pairing code or damaged device file."))
}
fn checked(p: &Path) -> AppResult<()> {
    if !p.is_absolute() || p.parent().is_none() {
        return Err(bad("Choose a dedicated shared folder."));
    }
    guard(p.ancestors().last().unwrap(), p)
}
fn vault(data: &Path) -> AppResult<keyring::Entry> {
    keyring::Entry::new(
        "dragonwilds-sync-personal",
        &hash(data.to_string_lossy().as_bytes())[..24],
    )
    .map_err(|_| bad("Credential store unavailable."))
}
fn write_part(out: &mut fs::File, key: &[u8; 32], p: &Part, path: &Path) -> AppResult<()> {
    regular(path)?;
    let mut input = fs::File::open(path)?;
    let mut sha = Sha256::new();
    let mut buf = vec![0; BLOCK];
    let mut pos = 0;
    while pos < p.size {
        let n = BLOCK.min((p.size - pos) as usize);
        input.read_exact(&mut buf[..n])?;
        sha.update(&buf[..n]);
        seal(out, key, &format!("{}:{pos}", p.sha), &buf[..n])?;
        pos += n as u64;
    }
    if input.read(&mut buf[..1])? != 0 || hex::encode(sha.finalize()) != p.sha {
        return Err(bad("Files changed during transfer. Retry when idle."));
    }
    Ok(())
}
fn read_part(input: &mut fs::File, key: &[u8; 32], p: &Part, root: &Path) -> AppResult<()> {
    let dst = root.join(&p.path);
    guard(root, &dst)?;
    fs::create_dir_all(dst.parent().unwrap())?;
    let mut out = fs::File::create_new(dst)?;
    let mut sha = Sha256::new();
    let mut pos = 0;
    while pos < p.size {
        let n = BLOCK.min((p.size - pos) as usize);
        let bytes = unseal(input, key, &format!("{}:{pos}", p.sha), n)?;
        if bytes.len() != n {
            return Err(bad("Partial file."));
        }
        sha.update(&bytes);
        out.write_all(&bytes)?;
        pos += n as u64;
    }
    if hex::encode(sha.finalize()) != p.sha {
        return Err(bad("Device file failed verification."));
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
struct Bundle {
    id: Uuid,
    entries: Vec<Packet>,
    // Only exported on an explicit manual request. Never echoed to the renderer.
    keys: (Option<String>, Option<String>),
}
fn decode(code: &str) -> AppResult<[u8; 32]> {
    code.trim()
        .strip_prefix("DWP1-")
        .and_then(|s| B64.decode(s).ok())
        .and_then(|v| v.try_into().ok())
        .ok_or_else(|| bad("Paste the full DWP1 pairing code."))
}

// A personal package never targets an internet endpoint, WebDAV, or a cloud provider.
fn lan_file(path: &Path) -> AppResult<PathBuf> {
    use std::net::ToSocketAddrs;
    let err =
        || bad(r"Choose a .sync file in a Windows LAN share such as \\192.168.1.20\Games\My.sync.");
    let raw = path.to_str().ok_or_else(err)?;
    let mut parts = raw.strip_prefix(r"\\").ok_or_else(err)?.split('\\');
    let host = parts.next().ok_or_else(err)?;
    if host.is_empty()
        || host.len() > 63
        || !host
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'.')
        || host.contains('.') && host.parse::<std::net::Ipv4Addr>().is_err()
    {
        return Err(err());
    }
    let tail = parts.collect::<Vec<_>>();
    if tail.len() < 2
        || tail.iter().any(|s| {
            s.is_empty()
                || s.ends_with(['.', ' '])
                || s.contains(['/', ':', '@', '*', '?', '"', '<', '>', '|'])
                || s.chars().any(char::is_control)
        })
        || !raw.to_ascii_lowercase().ends_with(".sync")
    {
        return Err(err());
    }
    let nets = super::service::interfaces()?;
    let ip = (host, 445)
        .to_socket_addrs()?
        .find_map(|a| match a.ip() {
            std::net::IpAddr::V4(v)
                if v.is_private()
                    && (nets.iter().any(|i| i.ip == v) || super::service::local(v, &nets)) =>
            {
                Some(v)
            }
            _ => None,
        })
        .ok_or_else(err)?;
    let file = PathBuf::from(format!(r"\\{ip}\{}", tail.join("\\")));
    checked(&file)?;
    Ok(file)
}

fn parts(h: &Packet) -> impl Iterator<Item = &Part> {
    h.manifest.values().flat_map(|u| &u.files).chain(&h.saves)
}
fn byte_size(h: &Packet) -> u64 {
    parts(h)
        .map(|p| p.size + p.size.div_ceil(BLOCK as u64) * 44)
        .sum()
}
fn read_header(file: &Path, key: &[u8; 32]) -> AppResult<(Bundle, fs::File, String)> {
    regular(file)?;
    let mut input = fs::File::open(file)?;
    let header = unseal(&mut input, key, "Dragonwilds.Sync/1", MAX_MANIFEST)?;
    let bundle: Bundle =
        serde_json::from_slice(&header).map_err(|_| bad("Unsupported Sync file."))?;
    if bundle.entries.len() > 65 {
        return Err(bad("Too many profiles."));
    }
    let mut size = input.stream_position()?;
    for h in &bundle.entries {
        validate(&h.manifest)?;
        if h.device != bundle.id
            || h.title.len() > 240
            || h.saves.len() > 256
            || (!h.saves.is_empty() && !h.manifest.is_empty())
            || h.saves.iter().enumerate().any(|(i, s)| {
                s.size > 512 * 1024 * 1024
                    || s.sha.len() != 64
                    || !(s.path == format!("{i}.sav") || s.path == format!("{i}.json"))
            })
        {
            return Err(bad("Invalid device profile."));
        }
        if h.saves.iter().map(|s| s.size).sum::<u64>() > 1024 * 1024 * 1024 {
            return Err(bad("Invalid save package."));
        }
        size += byte_size(h);
    }
    if size != input.metadata()?.len() {
        return Err(bad(
            "Incomplete Sync file. Wait for the transfer to finish.",
        ));
    }
    Ok((bundle, input, hash(&header)))
}
fn personal_config(profile: String, node: Uuid) -> Config {
    Config {
        creator: None,
        profile,
        node,
        server: false,
        receiver: false,
        group: "personal".into(),
    }
}
fn publish(
    link: &Link,
    key: &[u8; 32],
    db: &Database,
    stage: &Path,
    inst: Option<&crate::models::GameInstallation>,
    lazy: bool,
    include_keys: bool,
) -> AppResult<usize> {
    let mut entries = vec![];
    let mut paths = HashMap::new();
    let mut ids = link.profiles.clone();
    if !link.saves.is_empty() {
        ids.push(String::new())
    }
    for id in ids {
        let mut h = Packet {
            device: link.device,
            title: "Worlds & characters".into(),
            platform: GamePlatform::Steam,
            manifest: Manifest::new(),
            saves: vec![],
            excluded: 0,
            updated: String::new(),
        };

        if id.is_empty() {
            let all = crate::world_manager::discover_worlds_and_saves(inst, db);
            let mut size = 0;
            for (i, selected) in link.saves.iter().enumerate() {
                let save = all
                    .iter()
                    .find(|s| s.path == *selected)
                    .ok_or_else(|| bad("A selected save moved. Review the device selection."))?;
                let path = Path::new(&save.path);
                regular(path)?;
                let data = save_share::data_at(path)?;
                save_share::describe(path, &data)?;
                let ext = if save.save_type == "world" {
                    "sav"
                } else {
                    "json"
                };
                let part = Part {
                    path: format!("{i}.{ext}"),
                    size: path.metadata()?.len(),
                    sha: digest(path)?,
                };
                size += part.size;
                if part.size > 512 * 1024 * 1024 || size > 1024 * 1024 * 1024 {
                    return Err(bad("Choose up to 1 GB of saves."));
                }
                paths.insert(part.sha.clone(), path.to_owned());
                h.saves.push(part);
            }
        } else {
            let p = db.get_profile(&id)?;
            let snap = scan(
                db,
                &personal_config(id.clone(), link.device),
                stage,
                &mut Cache::new(),
            )?;
            h.title = p.name;
            h.platform = p.store_platform;
            h.manifest = snap.manifest;
            h.manifest.retain(|_, u| !u.removed);
            h.excluded = snap.excluded;
            paths.extend(snap.paths);
        }

        entries.push(h);
    }
    let keys = if include_keys {
        (
            crate::nexus::get_api_key(),
            crate::curseforge::get_curseforge_api_key(),
        )
    } else {
        (None, None)
    };
    if entries.is_empty() && keys == (None, None) {
        return Err(bad("Select a profile, save or configured mod provider."));
    }
    let mut bundle = Bundle {
        id: link.device,
        entries,
        keys,
    };
    let revision = hash(&serde_json::to_vec(&bundle)?);
    let ledger = format!("posted:{}", link.device);
    if link.file.try_exists()? {
        let (old, _, _) = read_header(&link.file, key)?;
        if old.id != link.device {
            return Err(bad(
                "Another computer owns this file. Choose a new filename.",
            ));
        }
        if lazy && db.get_setting(&ledger)?.as_deref() == Some(&revision) {
            return Ok(0);
        }
    }
    for entry in &mut bundle.entries {
        entry.updated = chrono::Utc::now().to_rfc3339()
    }
    let data = serde_json::to_vec(&bundle)?;
    if data.len() > MAX_MANIFEST {
        return Err(bad("Profile is too large."));
    }
    let parent = link
        .file
        .parent()
        .ok_or_else(|| bad("Choose a shared folder."))?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    seal(&mut tmp, key, "Dragonwilds.Sync/1", &data)?;
    for part in bundle.entries.iter().flat_map(parts) {
        write_part(
            tmp.as_file_mut(),
            key,
            part,
            paths
                .get(&part.sha)
                .ok_or_else(|| bad("Missing shared file."))?,
        )?;
    }
    tmp.as_file().sync_all()?;
    read_header(tmp.path(), key)?;
    if link.file.try_exists()? {
        if read_header(&link.file, key)?.0.id != link.device {
            return Err(bad("Destination changed."));
        }
        tmp.persist(&link.file).map_err(|e| e.error)?;
    } else {
        tmp.persist_noclobber(&link.file).map_err(|e| e.error)?;
    }
    db.set_setting(&ledger, &revision)?;
    Ok(1)
}

fn receive(
    db: &Database,
    stage: &Path,
    key: &[u8; 32],
    file: &Path,
    index: usize,
    revision: &str,
) -> AppResult<Value> {
    let (bundle, mut input, actual) = read_header(file, key)?;
    let offset = bundle
        .entries
        .iter()
        .take(index)
        .map(byte_size)
        .sum::<u64>();
    input.seek(std::io::SeekFrom::Current(offset as i64))?;
    let h = bundle
        .entries
        .into_iter()
        .nth(index)
        .ok_or_else(|| bad("Choose a profile or save pack."))?;
    if revision != actual {
        return Err(bad("Newer files arrived. Review the list again."));
    }
    let saves = !h.saves.is_empty();
    let root = stage.join(if saves { "tmp_extract" } else { "mods" });
    checked(&root)?;
    fs::create_dir_all(&root)?;
    let temp = || -> AppResult<Prepared> {
        let id = Uuid::new_v4().to_string();
        let dir = tempfile::Builder::new()
            .prefix(&id)
            .rand_bytes(0)
            .tempdir_in(&root)?;
        Ok(Prepared { id, dir })
    };
    if saves {
        let t = temp()?;
        for part in &h.saves {
            read_part(&mut input, key, part, t.dir.path())?
        }
        let entries = save_share::preview(t.dir.path(), true)?;
        return Ok(json!({"review":save_share::package(t.dir,t.id,h.title,entries,None,None)}));
    }
    let mut prepared = PreparedMods::new();
    for (name, u) in &h.manifest {
        if u.removed || !u.compatible(false, h.platform == GamePlatform::GamePass) {
            return Err(bad("Incompatible profile entry."));
        }
        let item = temp()?;
        for part in &u.files {
            read_part(&mut input, key, part, item.dir.path())?
        }
        let role = crate::mod_identity::read(item.dir.path())
            .and_then(|v| v.runtime_role)
            .unwrap_or_else(|| "both".into());
        if role != u.role {
            return Err(bad("Inconsistent mod role."));
        }
        prepared.insert(name.clone(), item);
    }
    let name = format!("{} · LAN ({})", h.title, &Uuid::new_v4().to_string()[..5]);
    let p = db.create_profile(&name, "Received from a linked PC", false, None)?;
    let config = personal_config(p.id.clone(), h.device);
    let result = (|| {
        db.set_profile_store(&p.id, h.platform)?;
        let snap = scan(db, &config, stage, &mut Cache::new())?;
        commit(db, &config, &snap, &h.manifest, prepared)
    })();
    if let Err(e) = result {
        let _ = db.delete_profile(&p.id);
        return Err(e);
    }
    Ok(json!({"profile":name}))
}

#[tauri::command]
pub async fn personal_sync(
    state: tauri::State<'_, AppState>,
    action: String,
    request: Option<Value>,
) -> AppResult<Value> {
    let db = state.db.clone();
    let data = state.data_dir.clone();
    let stage = PathBuf::from(state.staging_root()?);
    let deployment = state.deployment.clone();
    let existing = db.get_setting(SETTING)?.filter(|s| !s.is_empty());
    let mut link: Link = serde_json::from_str(existing.as_deref().unwrap_or("{}"))?;
    if action == "status" {
        return Ok(json!({"link":existing.map(|_|link)}));
    }
    if action == "tick" && !link.auto {
        return Ok(Value::Null);
    }
    let r = request.unwrap_or_default();
    let inst = if matches!(action.as_str(), "publish" | "tick")
        && (!link.saves.is_empty() || r["saves"].as_array().is_some_and(|v| !v.is_empty()))
    {
        state.active_installation().ok()
    } else {
        None
    };
    tokio::task::spawn_blocking(move||{
        if BUSY.compare_exchange(false, true, std::sync::atomic::Ordering::AcqRel, std::sync::atomic::Ordering::Acquire).is_err() {
            return Err(bad("Device sync is already busy."));
        }
        let _busy = BusyGuard(&BUSY);
        let entry=vault(&data)?;
        if action=="pause"{
            link.auto=false;
            db.set_setting(SETTING,&serde_json::to_string(&link)?)?;
            return Ok(Value::Null)
        }
        let stored=||->AppResult<[u8;32]>{entry.get_secret().ok().and_then(|s|s.try_into().ok()).ok_or_else(||bad("Pairing code unavailable. Create a new Sync file."))};
        if action=="reveal"{return Ok(json!({"code":format!("DWP1-{}",B64.encode(stored()?))}))}
        let file=if action=="tick"{lan_file(&link.file)?}else{lan_file(Path::new(r["file"].as_str().unwrap_or("")))?};
        let get_key=||decode(r["code"].as_str().unwrap_or(""));
        if action=="preview"{
            let (b,_,revision)=read_header(&file,&get_key()?)?;
            let items=b.entries.iter().map(|h|json!({"name":h.title,"updated":h.updated,"excluded":h.excluded,"saves":h.saves.len(),"mods":h.manifest.values().map(|u|&u.name).collect::<Vec<_>>(),"platform":h.platform})).collect::<Vec<_>>();
            return Ok(json!({"items":items,"revision":revision,"nexus":b.keys.0.is_some(),"curseforge":b.keys.1.is_some()}))
        }
        if action=="getKeys"{
            let (bundle,_,revision)=read_header(&file,&get_key()?)?;
            if r["revision"]!=revision{return Err(bad("Review the new Sync file first."))}
            let (nx,cf)=bundle.keys;
            let mut added=0;
            if let Some(v)=nx.filter(|_|crate::nexus::get_api_key().is_none()){crate::nexus::save_api_key(&v)?;added+=1;}
            if let Some(v)=cf.filter(|_|crate::curseforge::get_curseforge_api_key().is_none()){crate::curseforge::save_curseforge_api_key(&v)?;added+=1;}
            return Ok(json!({"added":added}))
        }
        let _lock=deployment.try_lock().map_err(|_|bad("Wait for the current mod operation."))?;
        match action.as_str(){
            "publish"|"tick"=>{
                let new=existing.is_none()||file!=link.file;
                let key=if new{nonce::<32>()?}else{stored()?};
                let keys=action=="publish"&&r["keys"]==true;
                if new{
                   if file.try_exists()?{return Err(bad("Choose a new .sync filename. Existing packages belong to their writer."))}
                   link.file=file;
                   link.device=Uuid::new_v4();
                }
                if action=="publish"{
                    link.profiles=serde_json::from_value(r["profiles"].clone())?;
                    link.saves=serde_json::from_value(r["saves"].clone())?;
                    link.auto=r["auto"]==true && !keys;
                    if link.profiles.len()>64||link.saves.len()>256{return Err(bad("Choose at most 64 profiles and 256 saves."))}
                }
                let sent=publish(&link,&key,&db,&stage,inst.as_ref(),action=="tick",keys)?;
                if action=="publish"{
                    if new{entry.set_secret(&key).map_err(|_|bad("Credential store unavailable. Create a fresh file after unlocking the store."))?}
                    db.set_setting(SETTING,&serde_json::to_string(&link)?)?;
                    return Ok(json!({"code":format!("DWP1-{}",B64.encode(key))}))
                }
                Ok(json!({"sent":sent}))
            }
            "receive"=>receive(&db,&stage,&get_key()?,&file,r["index"].as_u64().unwrap_or(u64::MAX) as usize,r["revision"].as_str().unwrap_or("")),
            _=>Err(bad("Unknown device action."))
        }
    }).await.map_err(|e|bad(e.to_string()))?
}
#[cfg(test)]
pub(super) fn exercise_device_copy(
    a: &Database,
    b: &Database,
    src: &Path,
    dst: &Path,
    folder: &Path,
) {
    let key = nonce::<32>().unwrap();
    let profile = a.get_active_profile().unwrap().id;
    let file = folder.join("Friends.sync");
    let link = Link {
        file: file.clone(),
        device: Uuid::new_v4(),
        profiles: vec![profile.clone()],
        ..Default::default()
    };
    publish(&link, &key, a, src, None, false, false).unwrap();
    assert_eq!(fs::read_dir(folder).unwrap().count(), 1);
    assert_eq!(publish(&link, &key, a, src, None, true, false).unwrap(), 0);
    assert!(read_header(&file, &[0; 32]).is_err());
    let (_, _, revision) = read_header(&file, &key).unwrap();
    assert!(receive(b, dst, &key, &file, 0, "stale").is_err());
    receive(b, dst, &key, &file, 0, &revision).unwrap();
    let mut bytes = fs::read(&file).unwrap();
    *bytes.last_mut().unwrap() ^= 1;
    fs::write(&file, bytes).unwrap();
    assert!(receive(b, dst, &key, &file, 0, &revision).is_err());
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn save_and_profile_share_one_container_without_overwriting_saves() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let key = nonce::<32>().unwrap();
        const PLAYER:&[u8]=br#"{"meta_data":{"char_name":"Mira","char_guid":"de305d54-75b4-431b-adb2-eb6b9e546014","char_secure":false},"Version":93,"GameProgress":{"Inventory":{}},"Customization":{}}"#;
        let original = dir.path().join("Mira.json");
        fs::write(&original, PLAYER).unwrap();
        let file = dir.path().join("My.sync");
        let make = |title: &str, saves| Packet {
            device: Uuid::nil(),
            title: title.into(),
            platform: GamePlatform::Steam,
            manifest: Manifest::new(),
            saves,
            excluded: 0,
            updated: String::new(),
        };
        let profile = make("Woods", vec![]);
        let part = Part {
            path: "0.json".into(),
            size: PLAYER.len() as u64,
            sha: hash(PLAYER),
        };
        let saves = make("Saves", vec![part.clone()]);
        let b = Bundle {
            id: Uuid::nil(),
            entries: vec![saves, profile],
            keys: (Some("fake-private-key".into()), None),
        };
        let mut output = fs::File::create_new(&file).unwrap();
        seal(
            &mut output,
            &key,
            "Dragonwilds.Sync/1",
            &serde_json::to_vec(&b).unwrap(),
        )
        .unwrap();
        write_part(&mut output, &key, &part, &original).unwrap();
        drop(output);
        let raw = fs::read(&file).unwrap();
        for word in ["Mira", "fake-private-key"] {
            assert!(!raw.windows(word.len()).any(|s| s == word.as_bytes()))
        }
        let (_, _, r) = read_header(&file, &key).unwrap();
        let stage = dir.path().join("stage");
        let result = receive(&db, &stage, &key, &file, 0, &r).unwrap();
        assert_eq!(result["review"]["saves"][0]["name"], "Mira");
        assert!(receive(&db, &stage, &key, &file, 1, &r).unwrap()["profile"].is_string());
        assert_eq!(fs::read(original).unwrap(), PLAYER);
    }
    #[test]
    fn rejects_non_lan_targets_and_malformed_codes() {
        for path in [
            r"C:\Users\Me\cloud\a.sync",
            r"\\example.org\mods\a.sync",
            r"\\8.8.8.8\mods\a.sync",
            r"\\192.168.1.2\share\..\a.sync",
            r"\\host@SSL\folder\a.sync",
            r"\\host\mods\a.zip",
        ] {
            assert!(lan_file(Path::new(path)).is_err())
        }
        assert!(decode("not a code").is_err());
        let k = nonce::<32>().unwrap();
        assert_eq!(decode(&format!("DWP1-{}", B64.encode(k))).unwrap(), k);
    }
}
