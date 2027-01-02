//! Run manually with SYNC_TEST_NEXUS_MOD and SYNC_TEST_NEXUS_FILE set to a
//! Dragonwilds project and file you have permission to download. No deployment.
use dragonwilds_launcher_lib::{archive, nexus};

#[tokio::test]
#[ignore = "Live Nexus download using the tester's saved personal key"]
async fn nexus_to_install_review() {
    let project: i64 = std::env::var("SYNC_TEST_NEXUS_MOD")
        .unwrap()
        .parse()
        .unwrap();
    let file: i64 = std::env::var("SYNC_TEST_NEXUS_FILE")
        .unwrap()
        .parse()
        .unwrap();
    assert!(project > 0 && file > 0);
    let root = tempfile::tempdir().unwrap();
    let downloads = root.path().join("downloads/nexus");
    let link = nexus::parse_nxm_uri(&format!(
        "nxm://{}/mods/{project}/files/{file}",
        nexus::NEXUS_GAME_DOMAIN
    ))
    .unwrap();
    let mut last = None;
    let (path, name, version, author) =
        nexus::download_nxm_file(&link, &downloads, |event| last = Some(event))
            .await
            .unwrap();
    assert_eq!(path.parent(), Some(downloads.as_path()));
    assert_eq!(std::fs::read_dir(&downloads).unwrap().count(), 1);
    let event = last.unwrap();
    assert_eq!(event.status, "completed");
    assert_eq!(event.downloaded_bytes, path.metadata().unwrap().len());
    let review = archive::inspect_archive(
        &path,
        &root.path().join("tmp_extract"),
        Some(project),
        Some(file),
        name,
        version,
        author,
    )
    .unwrap();
    assert_eq!(review.archive_name, event.file_name);
    assert_eq!(review.nexus_mod_id, Some(project));
    assert_eq!(review.nexus_file_id, Some(file));
    println!("Install review ready for project {project}, file {file}. {} bytes. FOMOD = {}, payloads = {}",
        event.downloaded_bytes, review.fomod.is_some(), review.payloads.len());
}
