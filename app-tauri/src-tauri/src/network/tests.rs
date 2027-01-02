use super::*;
use crate::models::{EndorseStatus, ModRecord};
use std::sync::{
    atomic::{AtomicU64, Ordering as AtomicOrdering},
    Arc,
};
use tokio::net::{TcpListener, TcpStream};

#[test]
fn coop_needs_no_server_and_cannot_claim_receiver_privileges() {
    let d = Device::new();
    assert!(d.db.list_server_worlds().unwrap().is_empty());
    assert!(target(&d.db, &d.c.profile, false, false).is_ok());
    assert!(target(&d.db, &d.c.profile, false, true).is_err());
    assert!(target(&d.db, &d.c.profile, true, false).is_err());
    assert!(target(&d.db, &d.c.profile, true, true).is_err());
}

#[test]
fn encrypted_device_copy_preserves_staged_files_and_isolation(){
    let a=Device::new();
    let b=Device::new();
    let src=a.add("Camp","2",&vec![42;1024*1024+15]);
    a.db.set_profile_mod_enabled(&a.c.profile,&src.id,false).unwrap();
    let shared=tempfile::tempdir().unwrap();
    personal::exercise_device_copy(&a.db,&b.db,a.dir.path(),b.dir.path(),shared.path());
    let copy=b.db.list_profiles().unwrap().into_iter().find(|p|p.name.contains(" · LAN (")).unwrap();
    let row=b.db.list_profile_mods(&copy.id).unwrap().remove(0);
    assert!(!row.enabled);
    let base=Path::new(&row.mod_record.staging_path);
    assert_eq!(fs::read(base.join("sample.pak")).unwrap(),vec![42;1024*1024+15]);
    assert!(!base.join("credentials.json").exists());
    assert!(!base.join("UE4SS.log").exists());
}

struct Device {
    dir: TempDir,
    db: Database,
    c: Config,
}
impl Device {
    fn new() -> Self {
        let db = Database::open_in_memory().unwrap();
        let profile = db.get_active_profile().unwrap().id;
        Self {
            dir: tempfile::tempdir().unwrap(),
            db,
            c: Config {
                creator: Some(true),
                profile,
                server: false,
                receiver: false,
                node: Uuid::new_v4(),
                group: "test".into(),
            },
        }
    }
    fn snapshot(&self) -> Snapshot {
        scan(&self.db, &self.c, self.dir.path(), &mut Cache::new()).unwrap()
    }
    fn add(&self, name: &str, version: &str, content: &[u8]) -> ModRecord {
        self.add_lane(name, version, content, ModLane::VanillaPak)
    }
    fn add_lane(&self, name: &str, version: &str, content: &[u8], lane: ModLane) -> ModRecord {
        let id = Uuid::new_v4().to_string();
        let p = self.dir.path().join("mods").join(&id);
        fs::create_dir_all(&p).unwrap();
        fs::write(p.join("sample.pak"), content).unwrap();
        fs::write(
            p.join("license-jonesing4space.txt"),
            include_bytes!("../../../license-jonesing4space.txt"),
        )
        .unwrap();
        fs::write(p.join("UE4SS.log"), "private").unwrap();
        fs::write(p.join("credentials.json"), "private").unwrap();
        let m = ModRecord {
            id,
            name: name.into(),
            folder_name: name.into(),
            version: version.into(),
            author: String::new(),
            lane,
            is_master: false,
            staging_path: p.to_string_lossy().into(),
            archive_name: None,
            nexus_mod_id: None,
            nexus_file_id: None,
            nexus_url: None,
            endorse_status: EndorseStatus::Unknown,
            launched_with_mod: false,
            fomod_choices_json: None,
            tags: vec![],
            installed_at: chrono::Utc::now().to_rfc3339(),
        };
        self.db.insert_mod(&m, Some(&self.c.profile)).unwrap();
        m
    }
    async fn receive(&self, remote: Snapshot, key: u8) -> AppResult<(usize, u64)> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            wire::serve(socket, &[7; 32], Arc::new(remote)).await
        });
        let local = self.snapshot();
        let bytes = AtomicU64::new(0);
        let (plan, prepared, _) = wire::pull(
            TcpStream::connect(addr).await?,
            &[key; 32],
            &local,
            0,
            self.dir.path(),
            |n| bytes.store(n, AtomicOrdering::Relaxed),
        )
        .await?;
        server.await.unwrap()?;
        if !plan.changes.is_empty() {
            commit(&self.db, &self.c, &local, &plan.changes, prepared)?;
        }
        Ok((plan.changes.len(), bytes.load(AtomicOrdering::Relaxed)))
    }
}
#[tokio::test]
async fn newest_mod_relays_offline_and_profile_changes_do_not_touch_another_profile() {
    let a = Device::new();
    let b = Device::new();
    let c = Device::new();
    let old = b.add("Map", "1.9", b"previous");
    fs::write(
        Path::new(&old.staging_path).join("local.ini"),
        b"local options",
    )
    .unwrap();
    let other =
        b.db.create_profile("other", "", false, Some(&b.c.profile))
            .unwrap();
    let new = a.add("Map", "1.10", &vec![3; 160000]);
    let snap = a.snapshot();
    assert_eq!(snap.paths.len(), 2);
    assert_eq!(b.receive(snap, 7).await.unwrap(), (1, 160000));
    assert_eq!(
        fs::read(Path::new(&b.snapshot().rows[0].mod_record.staging_path).join("local.ini"))
            .unwrap(),
        b"local options"
    );
    assert_eq!(a.receive(b.snapshot(), 7).await.unwrap().1, 0);
    assert_eq!(a.snapshot().revision, b.snapshot().revision);
    assert_eq!(b.db.list_profile_mods(&other.id).unwrap()[0].mod_id, old.id);
    assert_eq!(
        fs::read(Path::new(&old.staging_path).join("sample.pak")).unwrap(),
        b"previous"
    );
    a.db.set_profile_mod_enabled(&a.c.profile, &new.id, false)
        .unwrap();
    assert_eq!(b.receive(a.snapshot(), 7).await.unwrap(), (1, 0));
    drop(a);
    assert_eq!(c.receive(b.snapshot(), 7).await.unwrap().0, 1);
    assert_eq!(c.snapshot().revision, b.snapshot().revision);
    let row = &c.snapshot().rows[0];
    assert!(!row.enabled);
    assert_eq!(row.mod_record.version, "1.10");
    let root = Path::new(&row.mod_record.staging_path);
    assert_eq!(fs::read(root.join("sample.pak")).unwrap(), vec![3; 160000]);
    assert!(!root.join("UE4SS.log").exists());
    assert!(!root.join("local.ini").exists());
    assert_eq!(
        fs::read(root.join("license-jonesing4space.txt")).unwrap(),
        include_bytes!("../../../license-jonesing4space.txt")
    );
    assert_eq!(c.receive(b.snapshot(), 7).await.unwrap(), (0, 0));
    c.db.delete_mod(&row.mod_id).unwrap();
    assert_eq!(b.receive(c.snapshot(), 7).await.unwrap(), (1, 0));
    assert!(b.snapshot().rows.is_empty());
    assert_eq!(b.db.list_profile_mods(&other.id).unwrap().len(), 1);
}

#[tokio::test]
async fn stale_offline_removal_never_drops_a_newer_release() {
    let a = Device::new();
    let b = Device::new();
    let entry = a.add("Map", "1.0", b"old");
    a.snapshot();
    a.db.delete_mod(&entry.id).unwrap();
    b.add("Map", "2.0", b"new");
    b.receive(a.snapshot(), 7).await.unwrap();
    assert_eq!(b.snapshot().rows[0].mod_record.version, "2.0");
    a.receive(b.snapshot(), 7).await.unwrap();
    assert_eq!(a.snapshot().revision, b.snapshot().revision);
}

#[tokio::test]
async fn wrong_key_or_corrupt_data_cannot_switch_profile() {
    let a = Device::new();
    let b = Device::new();
    let item = a.add("Map", "2.0", b"new");
    let prev = b.add("Map", "1", b"old");
    assert!(b.receive(a.snapshot(), 9).await.is_err());
    let stale = a.snapshot();
    fs::write(Path::new(&item.staging_path).join("sample.pak"), b"bad").unwrap();
    assert!(b.receive(stale, 7).await.is_err());
    assert_eq!(b.snapshot().rows[0].mod_id, prev.id);
    assert_eq!(fs::read_dir(b.dir.path().join("mods")).unwrap().count(), 1);
}

#[test]
fn rejects_ambiguous_versions_traversal_and_concurrent_edits() {
    let a = Device::new();
    let b = Device::new();
    assert!(!allowed("panel-url.txt", ModLane::Ue4ssMod));
    assert!(!allowed("Open Server Settings.html", ModLane::Ue4ssMod));
    let item = a.add("Map", "1.0", b"a");
    b.add("Map", "1.0", b"b");
    let local = a.snapshot();
    let mut remote = b.snapshot().manifest;
    assert_eq!(plan(&local, &remote).unwrap().conflicts, vec!["Map"]);
    let k = remote.keys().next().unwrap().clone();
    remote.get_mut(&k).unwrap().version = "0.99".into();
    assert!(!plan(&local, &remote)
        .unwrap()
        .changes
        .values()
        .any(|m| m.version == "0.99"));
    remote.get_mut(&k).unwrap().files[0].path = "../other.pak".into();
    assert!(plan(&local, &remote).is_err());
    for path in [
        "D:/x.pak",
        "a\\b.pak",
        "a/../b.pak",
        "secrets.json",
        "cache/log.txt",
        "CON.dll",
        "data.pak:stream",
        "file.sav",
    ] {
        assert!(!allowed(path, ModLane::Ue4ssMod));
    }
    a.db.set_profile_mod_enabled(&a.c.profile, &item.id, false)
        .unwrap();
    assert!(commit(&a.db, &a.c, &local, &Manifest::new(), PreparedMods::new()).is_err());
    assert!(!a.snapshot().rows[0].enabled);
}
#[tokio::test]
async fn independent_additions_converge_then_reorder_without_file_downloads() {
    let a = Device::new();
    let b = Device::new();
    let first = a.add("Alpha", "1", b"one");
    let second = b.add("Beta", "2", b"two");
    a.receive(b.snapshot(), 7).await.unwrap();
    b.receive(a.snapshot(), 7).await.unwrap();
    assert_eq!(a.snapshot().revision, b.snapshot().revision);
    let beta = a.snapshot().ids["vanilla_pak/beta"].clone();
    a.db.reorder_profile_mods(&a.c.profile, &[beta, first.id])
        .unwrap();
    assert_eq!(b.receive(a.snapshot(), 7).await.unwrap().1, 0);
    assert_eq!(b.snapshot().rows[0].mod_id, second.id);
    assert_eq!(a.snapshot().revision, b.snapshot().revision);
}

#[test]
fn newer_provider_file_wins_and_unrelated_projects_conflict() {
    let a = Device::new();
    a.add("Map", "unknown", b"one");
    let mut left = a.snapshot().manifest.into_values().next().unwrap();
    let mut right = left.clone();
    left.source = Some(Source {
        project: -123,
        file: Some(72),
    });
    right.source = Some(Source {
        project: -123,
        file: Some(70),
    });
    assert_eq!(compare(&left, &right), Some(Ordering::Greater));
    right.source = Some(Source {
        project: 123,
        file: Some(80),
    });
    assert_eq!(compare(&left, &right), None);
    right.platform = "gdk".into();
    assert!(!right.compatible(false, false));
    assert!(!right.compatible(true, false));
    assert!(right.compatible(false, true));
}

#[tokio::test]
async fn inherited_server_stages_one_way_then_deploys_to_its_own_tree() {
    let gaming = Device::new();
    let mut host = Device::new();
    let root = host.dir.path().join("server");
    let bin = root.join("RSDragonwilds/Binaries/Win64");
    fs::create_dir_all(&bin).unwrap();
    fs::write(root.join("RSDragonwildsServer.exe"), b"test").unwrap();
    fs::write(bin.join("version.dll"), b"server proxy").unwrap();
    let w = crate::profile_scan::profile(&root);
    host.db.link_legacy(&w).unwrap();
    let w = host.db.get_server_world(&w.id).unwrap();
    assert!(w.inherited);
    host.c.profile = w.profile_id.clone();
    host.c.server = true;
    assert!(target(&host.db, &host.c.profile, true, false).is_err());
    host.c.receiver = true;
    assert!(!receives_into(&host.db, &host.c.profile).unwrap());
    host.db.set_setting("network_enabled", "1").unwrap();
    host.db
        .set_setting("network_profile", &serde_json::to_string(&host.c).unwrap())
        .unwrap();
    assert!(receives_into(&host.db, &host.c.profile).unwrap());
    let unit = gaming.add("Shared", "2", b"client package");
    let ignored = gaming.add("Private", "1", b"local");
    fs::write(
        Path::new(&ignored.staging_path).join("ID.txt"),
        "ModID=Private\nRuntimeRole=client",
    )
    .unwrap();
    let (changes, bytes) = host.receive(gaming.snapshot(), 7).await.unwrap();
    assert_eq!(changes, 1);
    assert!(bytes > 0);
    let content = root.join("RSDragonwilds/Content/Paks/~mods");
    assert!(!content.exists());
    assert_eq!(
        crate::server_host::deploy_mods_to_server(&host.db, &w).unwrap(),
        1
    );
    let dest = fs::read_dir(&content)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert_eq!(fs::read(&dest).unwrap(), b"client package");
    assert_eq!(fs::read(bin.join("version.dll")).unwrap(), b"server proxy");
    assert_eq!(host.receive(gaming.snapshot(), 7).await.unwrap(), (0, 0));
    host.add("OnlyHere", "1", b"do not send");
    assert_eq!(gaming.receive(host.snapshot(), 7).await.unwrap(), (0, 0));
    assert_eq!(gaming.snapshot().rows.len(), 2);
    gaming
        .db
        .set_profile_mod_enabled(&gaming.c.profile, &unit.id, false)
        .unwrap();
    assert_eq!(host.receive(gaming.snapshot(), 7).await.unwrap(), (1, 0));
    assert!(dest.exists());
    host.db.set_setting("network_enabled", "0").unwrap();
    assert!(!receives_into(&host.db, &host.c.profile).unwrap());
}

#[tokio::test]
async fn server_deploy_requires_loaders_and_preserves_existing_folders() {
    let gaming = Device::new();
    let mut host = Device::new();
    let root = host.dir.path().join("server");
    let bin = root.join("RSDragonwilds/Binaries/Win64");
    let mods = bin.join("ue4ss/Mods");
    fs::create_dir_all(&mods).unwrap();
    let w = crate::profile_scan::profile(&root);
    host.db.link_legacy(&w).unwrap();
    let w = host.db.get_server_world(&w.id).unwrap();
    host.c.profile = w.profile_id.clone();
    host.c.server = true;
    host.c.receiver = true;
    host.db.set_setting("network_enabled", "1").unwrap();
    host.db
        .set_setting("network_profile", &serde_json::to_string(&host.c).unwrap())
        .unwrap();
    gaming.add_lane("LuaTest", "1", b"lua data", ModLane::Ue4ssMod);
    gaming.add_lane("SchemaTest", "1", b"cooked data", ModLane::RuneschemaMod);
    assert_eq!(host.receive(gaming.snapshot(), 7).await.unwrap().0, 2);
    let deploy = || crate::server_host::deploy_mods_to_server(&host.db, &w);
    assert!(deploy().unwrap_err().to_string().contains("UE4SS"));
    fs::write(bin.join("version.dll"), b"server").unwrap();
    fs::write(bin.join("ue4ss/UE4SS.dll"), b"UE").unwrap();
    assert!(deploy().unwrap_err().to_string().contains("RuneSchema"));
    fs::create_dir_all(mods.join("RuneSchema/dlls")).unwrap();
    fs::write(mods.join("RuneSchema/dlls/main.dll"), b"schema").unwrap();
    fs::create_dir(mods.join("LuaTest")).unwrap();
    fs::write(mods.join("LuaTest/keep.ini"), b"local").unwrap();
    assert!(deploy()
        .unwrap_err()
        .to_string()
        .contains("existing server mod"));
    assert_eq!(fs::read(mods.join("LuaTest/keep.ini")).unwrap(), b"local");
    assert!(!mods.join("RuneSchema/mods/SchemaTest").exists());
    fs::rename(mods.join("LuaTest"), mods.join("Private")).unwrap();
    fs::write(mods.join("mods.txt"), "Private : 1").unwrap();
    host.db
        .set_setting(&format!("server-local:{}", w.id), r#"["UE4SS:luatest"]"#)
        .unwrap();
    assert!(deploy().unwrap() >= 2);
    for rel in ["LuaTest", "RuneSchema/mods/SchemaTest"] {
        assert_eq!(
            fs::read(mods.join(rel).join("license-jonesing4space.txt")).unwrap(),
            include_bytes!("../../../license-jonesing4space.txt")
        );
    }
    let order = fs::read_to_string(mods.join("mods.txt")).unwrap();
    assert!(order.contains("Private : 1") && order.contains("LuaTest : 1"));
    assert!(
        fs::read_to_string(mods.join("RuneSchema/mods/runeschema.txt"))
            .unwrap()
            .contains("SchemaTest : 1")
    );
    assert_eq!(deploy().unwrap(), 0);
}

#[tokio::test]
async fn joined_server_ignores_stale_peers_and_protects_unrelated_membership() {
    let pc = Device::new();
    let old = pc.add("Order", "1", b"file");
    let initial = pc.snapshot();
    let mut host = Device::new();
    let w = host
        .db
        .create_server_world("Test", "", None, 7777, 8, "")
        .unwrap();
    host.c.profile = w.profile_id;
    host.c.server = true;
    host.c.receiver = true;
    host.receive(pc.snapshot(), 7).await.unwrap();
    pc.db
        .set_profile_mod_enabled(&pc.c.profile, &old.id, false)
        .unwrap();
    host.receive(pc.snapshot(), 7).await.unwrap();
    assert_eq!(host.receive(initial, 7).await.unwrap(), (0, 0));
    assert!(!host.snapshot().rows[0].enabled);
    host.add("Private", "1", b"server");
    let local = host.snapshot();
    let mut removed = local.manifest.clone();
    let unit = removed
        .values_mut()
        .find(|m| m.folder == "Private")
        .unwrap();
    unit.files.clear();
    unit.removed = true;
    unit.stamp = (3, pc.c.node);
    let result = plan(&local, &removed).unwrap();
    assert!(result.changes.is_empty());
    assert_eq!(result.conflicts, vec!["Private"]);
}

#[tokio::test]
async fn confirmed_push_only_transfers_approved_server_mods_to_the_selected_world() {
    let gaming=Device::new();
    gaming.add("Shared","1.1",b"packaged files");
    let client=gaming.add("ClientOnly","1",b"private");
    fs::write(Path::new(&client.staging_path).join("ID.txt"),"ModID=ClientOnly\\nRuntimeRole=client".replace("\\n","\n")).unwrap();
    for (target,approve) in [("other",true),("alpha",false),("alpha",true)] {
        let host=Device::new();
        let listener=TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr=listener.local_addr().unwrap();
        let source=gaming.snapshot();
        let task=tokio::spawn(async move{
            wire::push(TcpStream::connect(addr).await.unwrap(),&[7;32],&source,3,Some(target),|_|{}).await
        });
        let mut snap=host.snapshot();
        snap.receiver=true;snap.server=true;snap.receiver_world=Some("alpha".into());
        let snap=Arc::new(snap);
        let mut request=None;
        let (socket,_)=listener.accept().await.unwrap();
        let (_,port)=wire::session(socket,&[7;32],snap.clone(),&mut request).await.unwrap();
        assert_eq!(port,Some(3));
        assert_eq!(request.is_some(),target=="alpha");
        assert!(host.snapshot().manifest.is_empty());
        if let Some(mut offer)=request {
            assert_eq!(offer.mods.len(),1);
            if approve {
                let files=offer.receive(&snap,host.dir.path(),|_|{}).await.unwrap();
                commit(&host.db,&host.c,&snap,&offer.mods,files).unwrap();
                offer.finish(true).await.unwrap();
            }else{offer.refuse().await.unwrap();}
        }
        let ok=approve&&target=="alpha";
        assert_eq!(task.await.unwrap().is_ok(),ok);
        assert_eq!(host.snapshot().manifest.len(),usize::from(ok));
    }
}

#[tokio::test]
async fn publish_authority_is_profile_scoped_and_followers_receive_updates() {
    use crate::sync_service::{sync_remote_world_to_profile as sync, SyncService};
    let host = Device::new();
    let w = host
        .db
        .create_server_world("Test", "", None, 7777, 8, "")
        .unwrap();
    let second = host
        .db
        .create_server_world("Other", "", None, 7790, 8, "")
        .unwrap();
    let admin = publish::change_token(&host.db, &w.id, "issue").unwrap();
    assert_eq!(
        publish::change_token(&host.db, &w.id, "status").unwrap(),
        "active"
    );
    let db = Arc::new(host.db);
    let service = SyncService::new();
    let status = service
        .start_host(db.clone(), 0, false, host.dir.path().to_owned())
        .await
        .unwrap();
    let ep = format!("http://127.0.0.1:{}", status.sync_port);
    let a = Device::new();
    let m = a.add("Drops", "1.0", b"old");
    let push =
        |world, token| publish::send(&a.db, a.dir.path(), &a.c.profile, &m.id, &ep, world, token);
    let url = format!("{ep}/api/sync/worlds/{}/mod", w.id);
    assert_eq!(
        reqwest::Client::new()
            .put(&url)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert!(push(&second.id, &admin).await.is_err());
    assert!(db.list_profile_mods(&second.profile_id).unwrap().is_empty());
    push(&w.id, &admin).await.unwrap();
    let old = db
        .list_profile_mods(&w.profile_id)
        .unwrap()
        .remove(0)
        .mod_record;
    let folder = Path::new(&old.staging_path);
    assert!(!folder.join("credentials.json").exists());
    fs::write(folder.join("settings.ini"), "local").unwrap();
    let client = Device::new();
    let pull = || {
        sync(
            &client.db,
            client.dir.path(),
            &ep,
            &w.id,
            "",
            GamePlatform::Steam,
            None,
            |_| {},
        )
    };
    let first = pull().await.unwrap();
    let previous = client
        .db
        .list_profile_mods(&first.profile.id)
        .unwrap()
        .remove(0)
        .mod_record;
    assert_eq!(first.downloaded_files, 1);
    assert!(push(&w.id, &admin).await.is_err());
    let b = Device::new();
    let newer = b.add("Drops", "1.1", b"new");
    let update = |token| {
        publish::send(
            &b.db,
            b.dir.path(),
            &b.c.profile,
            &newer.id,
            &ep,
            &w.id,
            token,
        )
    };
    let rotated = publish::change_token(&db, &w.id, "issue").unwrap();
    assert!(update(&admin).await.is_err());
    update(&rotated).await.unwrap();
    let next = db
        .list_profile_mods(&w.profile_id)
        .unwrap()
        .remove(0)
        .mod_record;
    assert_eq!(
        fs::read_to_string(Path::new(&next.staging_path).join("settings.ini")).unwrap(),
        "local"
    );
    assert_eq!(fs::read(folder.join("sample.pak")).unwrap(), b"old");
    let latest = pull().await.unwrap();
    assert_ne!(first.revision, latest.revision);
    assert_eq!(first.profile.id, latest.profile.id);
    assert_eq!(
        fs::read(Path::new(&previous.staging_path).join("sample.pak")).unwrap(),
        b"old"
    );
    let current = client
        .db
        .list_profile_mods(&latest.profile.id)
        .unwrap()
        .remove(0)
        .mod_record;
    assert_eq!(
        fs::read(Path::new(&current.staging_path).join("sample.pak")).unwrap(),
        b"new"
    );
    assert_eq!(pull().await.unwrap().downloaded_files, 0);
    publish::change_token(&db, &w.id, "revoke").unwrap();
    assert_eq!(
        reqwest::Client::new()
            .put(&url)
            .bearer_auth(rotated)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    service.stop_host();
}


#[tokio::test]
async fn room_preflight_checks_key_and_excludes_own_node(){
    let pc=Device::new();
    for (key,node,ok) in [(7,Uuid::nil(),true),(7,pc.c.node,false),(4,Uuid::nil(),false)] {
        let listener=TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr=listener.local_addr().unwrap();
        let snapshot=Arc::new(pc.snapshot());
        let task=tokio::spawn(async move{
            let (stream,_)=listener.accept().await.unwrap();
            wire::serve_peer(stream,&[7;32],snapshot).await
        });
        let result=wire::verify(TcpStream::connect(addr).await.unwrap(),&[key;32],node).await;
        assert_eq!(result.is_ok(),ok);
        let server=task.await.unwrap();
        if ok {
            assert_eq!(server.unwrap(),(false,None));
            let peer=result.unwrap();
            assert_eq!(peer.node,pc.c.node);
            assert_eq!(peer.creator,Some(true));
            assert!(peer.ping_ms>0);
        }else{assert!(server.is_err())}
    }
}

#[tokio::test]
async fn encrypted_room_reports_receiver_and_reverse_port_without_sharing_receiver_mods(){
    let pc=Device::new();
    let server=Device::new();
    server.add("ServerOnly","1.0",b"private");
    let mut snapshot=server.snapshot();
    snapshot.server=true;
    snapshot.creator=Some(false);
    snapshot.receiver=true;
    let listener=TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr=listener.local_addr().unwrap();
    let task=tokio::spawn(async move{
        let (stream,_)=listener.accept().await.unwrap();
        wire::serve_peer(stream,&[7;32],Arc::new(snapshot)).await
    });
    let (plan,files,peer)=wire::pull(TcpStream::connect(addr).await.unwrap(),&[7;32],&pc.snapshot(),3,pc.dir.path(),|_|{}).await.unwrap();
    assert!(peer.server && peer.receiver && peer.ping_ms>0);
    assert!(plan.changes.is_empty() && files.is_empty());
    assert_eq!(task.await.unwrap().unwrap(),(false,Some(3)));
}

#[tokio::test]
async fn old_push_cannot_skip_confirmation() {
    let server=Device::new();
    let mut snap=server.snapshot();
    snap.server=true;snap.receiver=true;
    let listener=TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr=listener.local_addr().unwrap();
    let job=tokio::spawn(async move {
        wire::serve(listener.accept().await.unwrap().0,&[7;32],Arc::new(snap)).await.unwrap()
    });
    assert!(!wire::old_prompt(TcpStream::connect(addr).await.unwrap(),&[7;32]).await.unwrap());
    assert!(!job.await.unwrap());
}

#[tokio::test]
async fn managed_server_must_opt_in_and_skips_client_only() {
    let a = Device::new();
    let mut b = Device::new();
    let w =
        b.db.create_server_world("Server", "", None, 7777, 8, "")
            .unwrap();
    b.c.profile = w.profile_id;
    assert!(target(&b.db, &b.c.profile, false, false).is_err());
    b.c.server = true;
    a.add("Common", "1", b"common");
    a.add_lane("Keybinds", "1", b"client keybinds", ModLane::Ue4ssMod);
    let m = a.add("Hud", "1", b"hud");
    fs::write(
        Path::new(&m.staging_path).join("ID.txt"),
        "ModID=Hud\nRuntimeRole=client",
    )
    .unwrap();
    assert_eq!(b.receive(a.snapshot(), 7).await.unwrap().0, 1);
    assert_eq!(b.snapshot().rows[0].mod_record.folder_name, "Common");
}
