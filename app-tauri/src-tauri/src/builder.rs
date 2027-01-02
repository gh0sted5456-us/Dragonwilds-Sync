//! Run the bundled Builder engine only for an explicit Mod Author action.
use crate::{AppError, AppResult};
use serde_json::Value;
use std::sync::atomic::{AtomicU64, Ordering};

// Only the single inline workspace issues these read actions. Never abort a
// save, export or a Quick Build job when the user cancels a preview.
static READ_REVISION: AtomicU64 = AtomicU64::new(0);

#[tauri::command]
pub fn cancel_builder_read() {
    READ_REVISION.fetch_add(1, Ordering::Relaxed);
}

#[tauri::command]
pub async fn fomod_builder(
    state: tauri::State<'_, crate::AppState>,
    mut request: Value,
) -> AppResult<Value> {
    if request["action"] == "studioExample" {
        let examples = std::path::PathBuf::from(state.staging_root()?).join("builder-examples");
        tokio::fs::create_dir_all(&examples).await?;
        request["output"] = serde_json::json!(examples.join("Valley Lights"));
    }
    #[cfg(windows)]
    {
        let data_dir = state.data_dir.clone();
        return tokio::task::spawn_blocking(move || run_in(&data_dir, request))
            .await
            .map_err(|e| AppError::Other(e.to_string()))?;
    }
    #[cfg(not(windows))]
    Err(AppError::Config(
        "FOMOD Builder requires Windows and .NET Framework 4.8.".into(),
    ))
}
#[cfg(windows)]
pub(crate) const HOST: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/SyncBuilder.exe"));

#[cfg(windows)]
fn ensure_versioned_builder_exe(data_dir: &std::path::Path) -> AppResult<std::path::PathBuf> {
    use sha2::{Digest, Sha256};
    use std::io::Write;
    use std::sync::{Mutex, OnceLock};

    static EXPECTED_HASH: OnceLock<String> = OnceLock::new();
    static EXTRACT_LOCK: Mutex<()> = Mutex::new(());

    let expected = EXPECTED_HASH.get_or_init(|| hex::encode(Sha256::digest(HOST)));
    let version_dir_name = format!(
        "fomod-builder-v{}-{}",
        env!("CARGO_PKG_VERSION"),
        &expected[..16]
    );
    let tools_root = data_dir.join("tools");
    let version_dir = tools_root.join(&version_dir_name);
    let exe_path = version_dir.join("SyncBuilder.exe");

    let verify_existing = |path: &std::path::Path| -> bool {
        let Ok(meta) = std::fs::symlink_metadata(path) else {
            return false;
        };
        if meta.is_symlink() || meta.len() != HOST.len() as u64 {
            return false;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return false;
            }
        }
        let Ok(mut file) = std::fs::File::open(path) else {
            return false;
        };
        let mut hasher = Sha256::new();
        if std::io::copy(&mut file, &mut hasher).is_err() {
            return false;
        }
        hex::encode(hasher.finalize()) == *expected
    };

    if verify_existing(&exe_path) {
        return Ok(exe_path);
    }

    let _guard = EXTRACT_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if verify_existing(&exe_path) {
        return Ok(exe_path);
    }

    std::fs::create_dir_all(&version_dir)?;
    crate::server_install::guard(&tools_root, &exe_path)?;
    let mut tmp = tempfile::Builder::new()
        .prefix("SyncBuilder-")
        .suffix(".tmp")
        .tempfile_in(&version_dir)?;
    tmp.write_all(HOST)?;
    tmp.as_file().sync_all()?;
    tmp.persist(&exe_path).map_err(|e| AppError::Io(e.error))?;

    // Best-effort cleanup of superseded builder versions under tools/
    if let Ok(entries) = std::fs::read_dir(&tools_root) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if name_str.starts_with("fomod-builder-v") && name_str != version_dir_name {
                let p = entry.path();
                if std::fs::symlink_metadata(&p)
                    .map(|m| m.is_dir() && !m.is_symlink())
                    .unwrap_or(false)
                {
                    let _ = std::fs::remove_dir_all(&p);
                }
            }
        }
    }

    Ok(exe_path)
}

#[cfg(windows)]
struct ChildGuard(Option<std::process::Child>);
#[cfg(windows)]
impl Drop for ChildGuard {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[cfg(windows)]
fn run_in(data_dir: &std::path::Path, request: Value) -> AppResult<Value> {
    use std::{
        fs,
        os::windows::process::CommandExt,
        process::{Command, Stdio},
        time::{Duration, Instant},
    };
    let revision = READ_REVISION.load(Ordering::Relaxed);
    let cancellable = matches!(
        request["action"].as_str(),
        Some(
            "studioOpen"
                | "studioImport"
                | "studioAdd"
                | "studioCheck"
                | "studioDemo"
                | "studioArchive"
                | "studioRoutes"
                | "studioSearch"
                | "studioThumbnail"
        )
    );
    let program = ensure_versioned_builder_exe(data_dir)?;
    let temp = tempfile::Builder::new().prefix("sync-fomod-").tempdir()?;
    let root = temp.path();
    let input = root.join("request.json");
    let result = root.join("result.json");
    let errors = root.join("errors.txt");
    fs::write(&input, serde_json::to_vec(&request)?)?;
    // Disk-backed handles avoid a blocked stdin/stdout pair for large projects.
    let child = Command::new(&program)
        .current_dir(root)
        .env("SYNC_LAUNCHER_EXE", std::env::current_exe()?)
        .env("LOCALAPPDATA", root)
        .env("TEMP", root)
        .env("TMP", root)
        .creation_flags(0x08000000)
        .stdin(fs::File::open(input)?)
        .stdout(Stdio::from(fs::File::create(&result)?))
        .stderr(Stdio::from(fs::File::create(&errors)?))
        .spawn()?;
    let mut guard = ChildGuard(Some(child));
    let start = Instant::now();
    let limit = match request["action"].as_str() {
        Some("export" | "exportAll" | "studioExport" | "studioAll") => 1800,
        Some("studioSearch" | "studioThumbnail") => 40,
        _ => 120,
    };
    let status = loop {
        let child_ref = guard
            .0
            .as_mut()
            .ok_or_else(|| AppError::Other("Builder process handle missing.".into()))?;
        if let Some(status) = child_ref.try_wait()? {
            guard.0 = None;
            break status;
        }
        if cancellable && READ_REVISION.load(Ordering::Relaxed) != revision {
            return Err(AppError::Config("Builder task cancelled.".into()));
        }
        if start.elapsed() >= Duration::from_secs(limit) {
            return Err(AppError::Config("Builder timed out. Check the input paths and retry. Your open project is still in Sync.".into()));
        }
        std::thread::sleep(Duration::from_millis(30));
    };
    if !status.success() {
        let error = fs::read_to_string(errors)?;
        return Err(AppError::Config(if error.trim().is_empty() {
            format!("Builder exited ({status}). Check the selected files and .NET Framework 4.8.")
        } else {
            error.trim().to_owned()
        }));
    }
    Ok(serde_json::from_slice(&fs::read(result)?)?)
}

#[cfg(all(test, windows))]
fn run(request: Value) -> AppResult<Value> {
    let tools_base = std::env::temp_dir().join("dragonwilds-sync-builder-test");
    run_in(&tools_base, request)
}
#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn catalog_links_and_store_preset_are_local() {
        for (term, expected) in [
            (
                "https://www.nexusmods.com/games/runescapedragonwilds/mods/1092?test=1",
                "https://www.nexusmods.com/runescapedragonwilds/mods/1092",
            ),
            (
                "https://github.com/test/repo/releases",
                "https://github.com/test/repo",
            ),
            (
                "https://www.curseforge.com/runescape-dragonwilds/mods/example/files",
                "https://www.curseforge.com/runescape-dragonwilds/mods/example",
            ),
        ] {
            let hits = run(json!({"action":"studioSearch","offline":true,"term":term})).unwrap();
            assert_eq!(hits[0]["link"], expected);
            assert_eq!(hits[0]["offline"], true);
        }
        assert!(run(
            json!({"action":"studioSearch","offline":true,"term":"https://example.invalid/no"})
        )
        .is_err());
        let routes = run(json!({"action":"studioPreset"})).unwrap();
        assert_eq!(routes["routes"][0]["Name"], "Steam");
        let tmp = tempfile::tempdir().unwrap();
        let demo =
            run(json!({"action":"studioExample","output":tmp.path().join("sample")})).unwrap();
        assert_eq!(
            demo["workspace"]["Downloads"][0]["Pages"]
                .as_array()
                .unwrap()
                .len(),
            3
        );
        // Stable versioned SyncBuilder.exe extraction reuses verified executable and recovers from tampering
        let stable_root = tmp.path().join("stable-data");
        let first_exe = ensure_versioned_builder_exe(&stable_root).unwrap();
        assert!(first_exe.is_file());
        let second_exe = ensure_versioned_builder_exe(&stable_root).unwrap();
        assert_eq!(first_exe, second_exe);
        std::fs::write(&first_exe, b"corrupted").unwrap();
        let repaired_exe = ensure_versioned_builder_exe(&stable_root).unwrap();
        assert_eq!(repaired_exe, first_exe);
        assert_eq!(std::fs::read(&repaired_exe).unwrap().len(), HOST.len());
    }
    #[test]
    fn build_round_trip() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let dir = root.join("TestLights");
        fs_fixture(&dir);
        let rows = run(json!({"action":"scan","sources":[dir]})).unwrap();
        assert_eq!(rows["rows"].as_array().unwrap().len(), 1);
        let project = root.join("test.fomodproj");
        let mut req = json!({"action":"save","output":project,"sources":[dir],"title":"Test Lights","author":"Jonesing4Space","version":"1.0","rows":rows["rows"],"strip":true,"mode":"Always"});
        req["rows"][0]["selected"] = true.into();
        req["rows"][0]["preset"] = 1.into();
        req["rows"][0]["folder"] = "TestLights".into();
        run(req.clone()).unwrap();
        let loaded = run(json!({"action":"scan","project":project})).unwrap();
        assert_eq!(loaded["projects"][0]["title"], "Test Lights");
        let opened = run(json!({"action":"studioOpen","project":project})).unwrap();
        let mut work = opened["workspace"].clone();
        assert_eq!(work["Downloads"][0]["Author"], "Jonesing4Space");
        let detected = run(json!({"action":"studioAdd","sources":[dir],"strip":true})).unwrap();
        assert!(detected["mods"][0]["maps"][0]["Source"].is_string());
        let copy = root.join("edited.fomodproj");
        work["Downloads"][0]["Name"] = json!("Edited lights");
        let save = json!({"action":"studioSave","workspace":work,"output":copy});
        let stamp = run(save.clone()).unwrap()["stamp"].clone();
        assert!(stamp.is_string());
        let mut changed = save;
        changed["stamp"] = stamp;
        changed["workspace"]["Downloads"][0]["Name"] = json!("New title");
        run(changed.clone()).unwrap();
        assert!(run(changed).is_err(), "stale save overwrote newer edits");
        let saved = run(json!({"action":"studioOpen","project":copy})).unwrap();
        assert_eq!(saved["workspace"]["Downloads"][0]["Name"], "New title");
        assert_eq!(
            saved["workspace"]["Downloads"][0]["Choices"],
            work["Downloads"][0]["Choices"]
        );
        let preview = run(json!({"action":"studioCheck","workspace":work,"route":2})).unwrap();
        assert!(preview["groups"][0]["count"].as_u64().unwrap() > 0);
        let demo = run(json!({"action":"studioDemo","workspace":work,"toggles":[{"id":0,"on":true},{"id":3,"on":true}]})).unwrap();
        assert!(demo["files"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p.as_str().unwrap().contains("WinGDK")));
        let built =
            run(json!({"action":"studioExport","workspace":work,"output":root.join("edited.zip")}))
                .unwrap();
        assert_eq!(built["outputs"][0], json!(root.join("edited_FOMOD.zip")));
        check_installer(&root.join("edited_FOMOD.zip"), &root.join("edited"));
        let zip = root.join("test_FOMOD.zip");
        req["action"] = "export".into();
        req["project"] = json!(project);
        req["output"] = json!(root.join("test.zip"));
        assert_eq!(run(req.clone()).unwrap()["output"], json!(zip));
        assert!(!root.join("test.zip").exists());
        let before = std::fs::read(&zip).unwrap();
        req["output"] = json!(root.join("test_fomod_FOMOD.ZIP"));
        assert!(run(req.clone()).is_err());
        assert_eq!(before, std::fs::read(&zip).unwrap());
        for ext in ["7z", "rar"] {
            let expected = root.join(format!("custom_FOMOD.{ext}"));
            req["output"] = json!(root.join(format!("custom_fomod_FOMOD.{ext}")));
            assert_eq!(run(req.clone()).unwrap()["output"], json!(expected));
            check_installer(&expected, &root.join(ext));
        }
        let xml = std::fs::read_to_string(&project).unwrap();
        let single = &xml[xml.find("<Project").unwrap()..];
        let split = root.join("split.fomodproj");
        let release = root.join("release");
        for (label, duplicate) in [("Main_FOMOD", true), ("Optional_fomod", false)] {
            let second = single.replace("<Part>Main</Part>", &format!("<Part>{label}</Part>"));
            assert_ne!(second, single);
            std::fs::write(
                &split,
                format!("<Workspace><Downloads>{single}{second}</Downloads></Workspace>"),
            )
            .unwrap();
            if duplicate {
                let result = run(json!({"action":"exportAll","project":split,"output":release}));
                assert!(result
                    .unwrap_err()
                    .to_string()
                    .contains("same export filename"));
                assert!(!release.exists());
                continue;
            }
            for ext in ["zip", "7z", "rar"] {
                let folder = release.join(ext);
                std::fs::create_dir_all(&release).unwrap();
                let batch=run(json!({"action":"exportAll","project":split,"output":folder,"extension":format!(".{ext}")})).unwrap();
                assert_eq!(batch["files"].as_array().unwrap().len(), 2);
                for label in ["Main", "Optional"] {
                    let file = folder.join(format!("{label}_FOMOD.{ext}"));
                    assert!(file.is_file());
                    check_installer(&file, &root.join(format!("view-{label}-{ext}")));
                }
            }
        }
        check_installer(&zip, &root.join("view"));
    }
    fn check_installer(zip: &std::path::Path, dest: &std::path::Path) {
        crate::archive::extract_archive_to_dir(zip, dest).unwrap();
        let (a, b) = crate::fomod::find_fomod_xml(&dest).unwrap();
        let (xml, base) = if a.is_file() { (a, b) } else { (b, a) };
        let config = crate::fomod::parse_fomod(&base, &xml).unwrap();
        assert!(!config.steps.is_empty());
        let mut checked = 0;
        for e in walkdir::WalkDir::new(dest).into_iter().flatten() {
            if e.file_name().eq_ignore_ascii_case("main.lua") {
                let folder = e.path().parent().unwrap().parent().unwrap();
                assert_eq!(
                    std::fs::read(folder.join("license-jonesing4space.txt")).unwrap(),
                    include_bytes!("../../license-jonesing4space.txt")
                );
                checked += 1
            }
        }
        assert!(checked > 0);
    }
    fn fs_fixture(dir: &std::path::Path) {
        std::fs::create_dir_all(dir.join("Scripts")).unwrap();
        std::fs::write(dir.join("Scripts/main.lua"), "-- inert fixture").unwrap();
        std::fs::write(
            dir.join("license-jonesing4space.txt"),
            include_bytes!("../../license-jonesing4space.txt"),
        )
        .unwrap();
    }
}
