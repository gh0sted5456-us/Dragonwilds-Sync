//! A profile admin can contribute one managed mod over HTTPS. No general
//! filesystem API, deployment or process control is exposed by this route.
use super::*;
use axum::{
    body::Body,
    http::{HeaderMap, StatusCode},
};
use futures_util::TryStreamExt;
use subtle::ConstantTimeEq;
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn token_key(world: &str, profile: &str) -> String {
    format!("profile-admin-{world}-{profile}")
}

fn world_profile(db: &Database, world: &str) -> AppResult<String> {
    let w = db.get_server_world(world)?;
    if !w.sync_enabled || w.inherited || !w.mods_enabled {
        return Err(bad(
            "Enable mods and File Sync on a managed server profile first.",
        ));
    }
    target(db, &w.profile_id, true, false)?;
    Ok(w.profile_id)
}

pub(super) fn change_token(db: &Database, world: &str, action: &str) -> AppResult<String> {
    let w = db.get_server_world(world)?;
    let key = token_key(world, &w.profile_id);
    match action {
        "status" => Ok(if db.get_setting(&key)?.unwrap_or_default().is_empty() {
            ""
        } else {
            "active"
        }
        .into()),
        "revoke" => {
            db.set_setting(&key, "")?;
            Ok(String::new())
        }
        "issue" => {
            world_profile(db, world)?;
            let mut bytes = [0u8; 32];
            getrandom::fill(&mut bytes).map_err(|_| bad("Unable to generate a token."))?;
            let value = format!("DWA1-{}", hex::encode(bytes));
            db.set_setting(&key, &hash(value.as_bytes()))?;
            Ok(value)
        }
        _ => Err(bad("Invalid profile token action.")),
    }
}

#[tauri::command]
pub fn profile_token(
    state: State<'_, AppState>,
    world_id: String,
    action: String,
) -> AppResult<String> {
    change_token(&state.db, &world_id, &action)
}

fn authenticated(db: &Database, world: &str, headers: &HeaderMap) -> Option<String> {
    let token = headers
        .get("authorization")?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")?;
    if token.len() != 69 || !token.starts_with("DWA1-") {
        return None;
    }
    let profile = world_profile(db, world).ok()?;
    let saved = db.get_setting(&token_key(world, &profile)).ok()??;
    bool::from(saved.as_bytes().ct_eq(hash(token.as_bytes()).as_bytes())).then_some(profile)
}

fn config(profile: &str, server: bool) -> Config {
    Config {
        creator: None,
        profile: profile.to_owned(),
        server,
        receiver: false,
        node: Uuid::nil(),
        group: "publish".into(),
    }
}

pub(crate) async fn receive(
    db: &Database,
    default_stage: &Path,
    world: &str,
    headers: HeaderMap,
    body: Body,
) -> StatusCode {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let Some(profile) = authenticated(db, world, &headers) else {
        return StatusCode::FORBIDDEN;
    };
    let Ok(_lock) = LOCK.try_lock() else {
        return StatusCode::CONFLICT;
    };
    let stage = db
        .get_setting("staging_dir")
        .ok()
        .flatten()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| default_stage.to_owned());
    let c = config(&profile, true);
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(1800),
        stage_upload(db, &c, &stage, body),
    )
    .await;
    let Ok(Ok((snap, unit, files))) = result else {
        return StatusCode::UNPROCESSABLE_ENTITY;
    };
    if authenticated(db, world, &headers).as_ref() != Some(&profile) {
        return StatusCode::FORBIDDEN;
    }
    if commit(db, &c, &snap, &unit, files).is_err() {
        return StatusCode::CONFLICT;
    }
    StatusCode::NO_CONTENT
}

async fn stage_upload(
    db: &Database,
    c: &Config,
    stage: &Path,
    body: Body,
) -> AppResult<(Snapshot, Manifest, PreparedMods)> {
    let mut input =
        tokio_util::io::StreamReader::new(body.into_data_stream().map_err(std::io::Error::other));
    let n = input.read_u32().await? as usize;
    if n == 0 || n > MAX_MANIFEST {
        return Err(bad("Manifest too large."));
    }
    let mut json = vec![0; n];
    input.read_exact(&mut json).await?;
    let mut unit: Unit = serde_json::from_slice(&json)?;
    let key = unit.key();
    validate(&Manifest::from([(key.clone(), unit.clone())]))?;
    if unit.removed || !unit.compatible(true, false) {
        return Err(bad("Incompatible mod."));
    }
    let snap = scan(db, c, stage, &mut Cache::new())?;
    unit.enabled = true;
    unit.order = snap
        .rows
        .iter()
        .map(|r| r.sort_order)
        .max()
        .unwrap_or(0)
        .saturating_add(10);
    unit.stamp = (1, c.node);
    if let Some(old) = snap.manifest.get(&key) {
        if !old.removed {
            if compare(&unit, old) != Some(Ordering::Greater) {
                return Err(bad("No verified newer release."));
            }
            unit.order = old.order;
            unit.enabled = old.enabled;
        }
        unit.stamp = (old.stamp.0 + 1, c.node);
    } else if snap.rows.iter().any(|r| {
        r.mod_record.lane == unit.lane
            && r.mod_record.folder_name.eq_ignore_ascii_case(&unit.folder)
    }) {
        return Err(bad("Managed installation conflicts with a local mod."));
    }
    let root = stage.join("mods");
    guard(stage, &root)?;
    fs::create_dir_all(&root)?;
    let id = Uuid::new_v4().to_string();
    let dir = tempfile::Builder::new()
        .prefix(&id)
        .rand_bytes(0)
        .tempdir_in(&root)?;
    let mut buf = vec![0; 64 * 1024];
    for file in &unit.files {
        let path = dir.path().join(&file.path);
        guard(dir.path(), &path)?;
        tokio::fs::create_dir_all(path.parent().unwrap()).await?;
        let mut out = tokio::fs::File::create_new(&path).await?;
        let mut left = file.size;
        let mut sha = Sha256::new();
        while left != 0 {
            let size = left.min(buf.len() as u64) as usize;
            input.read_exact(&mut buf[..size]).await?;
            out.write_all(&buf[..size]).await?;
            sha.update(&buf[..size]);
            left -= size as u64;
        }
        out.flush().await?;
        if hex::encode(sha.finalize()) != file.sha {
            return Err(bad("File verification failed."));
        }
    }
    if input.read(&mut buf[..1]).await? != 0 {
        return Err(bad("Unexpected extra data."));
    }
    finish_unit(&snap, &key, &unit, &dir).await?;
    Ok((
        snap,
        Manifest::from([(key.clone(), unit)]),
        PreparedMods::from([(key, Prepared { id, dir })]),
    ))
}

#[derive(Serialize)]
pub struct Candidate {
    id: String,
    name: String,
    version: String,
}

#[tauri::command]
pub async fn publish_candidates(
    state: State<'_, AppState>,
    profile_id: String,
) -> AppResult<Vec<Candidate>> {
    let snap = scan(
        &state.db,
        &config(&profile_id, false),
        Path::new(&state.staging_root()?),
        &mut Cache::new(),
    )?;
    Ok(snap
        .ids
        .iter()
        .filter_map(|(k, id)| {
            let u = snap.manifest.get(k)?;
            (u.enabled && u.compatible(true, false)).then(|| Candidate {
                id: id.clone(),
                name: u.name.clone(),
                version: u.version.clone(),
            })
        })
        .collect())
}

#[tauri::command]
pub async fn publish_mod(
    state: State<'_, AppState>,
    follow: State<'_, crate::follow::Follow>,
    destination: String,
    profile_id: String,
    mod_id: String,
    token: String,
) -> AppResult<()> {
    let _lock = follow.gate.lock().await;
    let p = crate::follow::current(&state, &destination)?;
    let ep = p.sync_endpoint.unwrap();
    if !ep.starts_with("https://") {
        return Err(bad("Publishing with an admin token requires HTTPS."));
    }
    let world = p.server_world_id.unwrap();
    crate::sync_service::validate_world(&world)?;
    send(
        &state.db,
        Path::new(&state.staging_root()?),
        &profile_id,
        &mod_id,
        &ep,
        &world,
        token.trim(),
    )
    .await?;
    follow.check.notify_one();
    Ok(())
}

pub(super) async fn send(
    db: &Database,
    stage: &Path,
    profile: &str,
    id: &str,
    endpoint: &str,
    world: &str,
    token: &str,
) -> AppResult<()> {
    if !token.starts_with("DWA1-") || token.len() != 69 {
        return Err(bad("Enter the server profile admin token."));
    }
    let snap = scan(db, &config(profile, false), stage, &mut Cache::new())?;
    let key = snap
        .ids
        .iter()
        .find(|(_, v)| *v == id)
        .map(|(k, _)| k)
        .ok_or_else(|| bad("Choose an installed mod."))?;
    let unit = &snap.manifest[key];
    if !unit.enabled || !unit.compatible(true, false) {
        return Err(bad("Choose an enabled server-compatible mod."));
    }
    let data = serde_json::to_vec(unit)?;
    let mut file = tokio::fs::File::from_std(tempfile::tempfile_in(stage)?);
    file.write_u32(data.len() as u32).await?;
    file.write_all(&data).await?;
    for f in &unit.files {
        let p = &snap.paths[&f.sha];
        regular(p)?;
        let mut input = tokio::fs::File::open(p).await?;
        if tokio::io::copy(&mut input, &mut file).await? != f.size {
            return Err(bad("Files changed. Retry."));
        }
    }
    use tokio::io::AsyncSeekExt;
    file.flush().await?;
    file.rewind().await?;
    let res = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(1800))
        .build()
        .map_err(|_| bad("HTTP unavailable."))?
        .put(format!("{endpoint}/api/sync/worlds/{world}/mod"))
        .bearer_auth(token)
        .body(reqwest::Body::from(file))
        .send()
        .await
        .map_err(|_| bad("Unable to send mod to this host."))?;
    match res.status().as_u16() {
        204 => Ok(()),
        401 | 403 => Err(bad("Profile token was rejected or publishing is disabled.")),
        409 => Err(bad("Server profile is busy or changed. Refresh and retry.")),
        422 => Err(bad(
            "No compatible newer release or file verification failed. Check the server version.",
        )),
        code => Err(bad(format!("Server rejected upload (HTTP {code})."))),
    }
}
