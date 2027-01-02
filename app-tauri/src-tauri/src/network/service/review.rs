//! A dedicated server stages only a reviewed list from one authenticated connection.
use super::*;
use tokio::sync::oneshot;

#[derive(Clone, Serialize)]
pub(super) struct Incoming {
    id: String,
    ip: Ipv4Addr,
    name: String,
    path: String,
    mods: Vec<Row>,
    replacements: usize,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct JoinRequest {
    pub id: String,
    pub ip: Ipv4Addr,
    pub name: String,
    pub role: String,
}

pub(super) struct Decision {
    id: String,
    answer: Option<oneshot::Sender<bool>>,
}

pub(super) fn queue(ctx: &Context, ip: Ipv4Addr, world: Option<String>) -> AppResult<()> {
    let mut pending = ctx.push.lock().unwrap();
    let mut s = ctx.status.lock().unwrap();
    if s.server || !s.peers.iter().any(|p| p.ip == ip && p.server) {
        return Err(bad("Select a connected dedicated server in Local share."));
    }
    if pending.is_some() || s.busy {
        return Err(bad("A profile check is in progress. Retry shortly."));
    }
    *pending = Some((ip, world));
    s.push_status = format!("Preparing the mod list for {ip}…");
    ctx.rehash.store(true, std::sync::atomic::Ordering::Relaxed);
    ctx.pulse.notify_one();
    Ok(())
}

pub(super) fn decide(ctx: &Context, id: Option<&str>, approve: bool) -> AppResult<()> {
    let tx = ctx
        .decision
        .lock()
        .unwrap()
        .as_mut()
        .filter(|p| Some(p.id.as_str()) == id)
        .and_then(|p| p.answer.take())
        .ok_or_else(|| bad("This push is no longer awaiting confirmation."))?;
    ctx.update(|s| s.incoming = None);
    tx.send(approve).map_err(|_| bad("The push expired."))
}

pub(super) fn decide_join(ctx: &Context, id: Option<&str>, approve: bool) -> AppResult<()> {
    let tx = ctx
        .join_decision
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_mut()
        .filter(|p| Some(p.id.as_str()) == id)
        .and_then(|p| p.answer.take())
        .ok_or_else(|| bad("This connection request is no longer waiting."))?;
    ctx.update(|s| s.join_request = None);
    tx.send(approve)
        .map_err(|_| bad("The connection request expired."))
}

pub(super) async fn incoming_join(
    app: &AppHandle,
    ctx: &Context,
    ip: Ipv4Addr,
    key: [u8; 32],
    offer: wire::PairOffer,
) {
    let id = Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    let reserved = {
        let mut slot = ctx.join_decision.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() {
            false
        } else {
            *slot = Some(Decision {
                id: id.clone(),
                answer: Some(tx),
            });
            true
        }
    };
    if !reserved {
        let _ = offer.decline().await;
        return;
    }
    struct JoinGuard<'a> {
        app: &'a AppHandle,
        ctx: &'a Context,
    }
    impl Drop for JoinGuard<'_> {
        fn drop(&mut self) {
            self.ctx.update(|s| s.join_request = None);
            *self
                .ctx
                .join_decision
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = None;
            notify(self.app);
        }
    }
    let _guard = JoinGuard { app, ctx };
    let peer_name = offer.request.name.clone();
    let peer_role = offer.request.role.clone();
    ctx.update(|s| {
        s.join_request = Some(JoinRequest {
            id,
            ip,
            name: peer_name.clone(),
            role: peer_role,
        });
    });
    notify(app);
    if matches!(timeout(Duration::from_secs(60), rx).await, Ok(Ok(true))) {
        if offer.accept(&key).await.is_ok() {
            ctx.update(|s| {
                s.message = format!("Connected {peer_name} ({ip}) on LAN.");
            });
            ctx.announce.notify_one();
            ctx.pulse.notify_one();
        }
    } else {
        let _ = offer.decline().await;
    }
}

fn notify(app: &AppHandle) {
    let _ = app.emit("network-review-changed", ());
}

pub(super) async fn incoming(
    app: &AppHandle,
    c: &Config,
    ctx: &Context,
    ip: Ipv4Addr,
    snap: Arc<Snapshot>,
    mut offer: wire::Offer,
) {
    let id = Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    let reserved = {
        let mut slot = ctx.decision.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() {
            false
        } else {
            *slot = Some(Decision {
                id: id.clone(),
                answer: Some(tx),
            });
            true
        }
    };
    if !reserved {
        let _ = offer.refuse().await;
        return;
    }
    struct DecisionGuard<'a> {
        app: &'a AppHandle,
        ctx: &'a Context,
    }
    impl Drop for DecisionGuard<'_> {
        fn drop(&mut self) {
            self.ctx.update(|s| s.incoming = None);
            *self.ctx.decision.lock().unwrap_or_else(|e| e.into_inner()) = None;
            notify(self.app);
        }
    }
    let _guard = DecisionGuard { app, ctx };
    let result = process(app, c, ctx, ip, &snap, &mut offer, id, rx).await;
    if let Err(ref e) = result {
        let _ = offer.finish(false).await;
        ctx.update(|s| s.push_status = format!("Push from {ip} stopped. {e}"));
    }
}

async fn process(
    app: &AppHandle,
    c: &Config,
    ctx: &Context,
    ip: Ipv4Addr,
    snap: &Snapshot,
    offer: &mut wire::Offer,
    id: String,
    rx: oneshot::Receiver<bool>,
) -> AppResult<()> {
    let state = app.state::<AppState>();
    let world = state.db.get_server_world(
        snap.receiver_world
            .as_deref()
            .ok_or_else(|| bad("Select a dedicated server."))?,
    )?;
    let stage = PathBuf::from(state.staging_root()?);
    if !world.mods_enabled || world.profile_id != c.profile {
        return Err(bad("The receiving server profile changed."));
    }
    if world.inherited && needs_migration(Path::new(&world.install_dir), &offer.mods)? {
        ctx.update(|s| s.push_status = "Matching folders are already installed. Stop the server and choose Migrate profile in Host before accepting a push.".into());
        offer.needs_migration().await?;
        return Ok(());
    }
    let mut mods = Vec::new();
    let mut replacements = 0;
    for (key, u) in &offer.mods {
        if snap.rows.iter().any(|r| {
            r.mod_record.lane == u.lane
                && r.mod_record.folder_name.eq_ignore_ascii_case(&u.folder)
                && snap.ids.get(key) != Some(&r.mod_id)
        }) {
            return Err(bad(format!(
                "{} conflicts with a protected or unmanaged entry.",
                u.folder
            )));
        }
        if snap.ids.contains_key(key) {
            replacements += 1
        }
        mods.push(Row {
            name: u.name.clone(),
            folder: u.folder.clone(),
            version: u.version.clone(),
            enabled: u.enabled,
            server_ready: true,
            lane: u.lane,
            bytes: u.files.iter().map(|f| f.size).sum(),
            files: u.files.len(),
        });
    }
    mods.sort_by_key(|m| {
        offer.mods[&format!("{}/{}", m.lane.as_str(), m.folder.to_lowercase())].order
    });
    ctx.update(|s| {
        s.incoming = Some(Incoming {
            id,
            ip,
            name: world.name.clone(),
            path: world.install_dir.clone(),
            mods,
            replacements,
        });
        s.push_status = format!("Waiting for your approval for {ip}.");
    });
    notify(app);
    if !matches!(timeout(Duration::from_secs(120), rx).await, Ok(Ok(true))) {
        ctx.update(|s| {
            s.push_status = format!("Push from {ip} declined or expired. No files received.")
        });
        offer.refuse().await?;
        return Ok(());
    }
    ctx.update(|s| s.push_status = format!("Receiving {} mods from {ip}…", offer.mods.len()));
    let prepared = offer
        .receive(snap, &stage, |bytes| ctx.update(|s| s.received = bytes))
        .await?;
    let current = state.db.get_server_world(&world.id)?;
    if current.inherited != world.inherited
        || !current.mods_enabled
        || (current.inherited && needs_migration(Path::new(&current.install_dir), &offer.mods)?)
        || current.install_dir != world.install_dir
        || current.profile_id != world.profile_id
        || Path::new(&state.staging_root()?) != stage
    {
        return Err(bad("Server or staging path changed."));
    }
    let cfg = c.clone();
    let db = state.db.clone();
    let fresh = tokio::task::spawn_blocking(move || scan(&db, &cfg, &stage, &mut Cache::new()))
        .await
        .map_err(|e| bad(e.to_string()))??;
    if fresh.revision != snap.revision {
        return Err(bad("Server mods changed. Review a fresh push."));
    }
    {
        let active = ctx.active.lock().unwrap();
        if !*active
            || !configured(&state.db)?.is_some_and(|v| {
                v.node == c.node && v.profile == c.profile && v.group == c.group && v.server
            })
        {
            return Err(bad("Lobby changed."));
        }
        let _deployment = state
            .deployment
            .try_lock()
            .map_err(|_| bad("Deployment in progress."))?;
        let _guard = state.servers.exclusive()?;
        commit(&state.db, c, snap, &offer.mods, prepared)?;
    }
    let count = offer.mods.len();
    ctx.update(|s| {
        s.changes = count;
        s.push_status = format!(
            "Verified and staged {count} mods from {ip}. Deploy when the server is stopped."
        );
    });
    ctx.pulse.notify_one();
    let _ = app.emit("network-profile-changed", &c.profile);
    // A lost final acknowledgement does not roll back a committed profile.
    let _ = offer.finish(true).await;
    Ok(())
}

fn needs_migration(root: &Path, mods: &Manifest) -> AppResult<bool> {
    let base = root.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods");
    for unit in mods.values() {
        let path = match unit.lane {
            ModLane::Ue4ssMod => base.join(&unit.folder),
            ModLane::RuneschemaMod => base.join("RuneSchema/mods").join(&unit.folder),
            _ => continue,
        };
        if path.try_exists()? && !crate::deployer::is_dir_link(&path) {
            return Ok(true);
        }
    }
    Ok(false)
}

#[test]
fn decision_is_bound_to_one_request_and_cannot_be_replayed() {
    let ctx = Context::default();
    let (tx, mut rx) = oneshot::channel();
    *ctx.decision.lock().unwrap() = Some(Decision {
        id: "current".into(),
        answer: Some(tx),
    });
    assert!(decide(&ctx, Some("stale"), true).is_err());
    decide(&ctx, Some("current"), false).unwrap();
    assert!(!rx.try_recv().unwrap());
    assert!(decide(&ctx, Some("current"), true).is_err());
}
