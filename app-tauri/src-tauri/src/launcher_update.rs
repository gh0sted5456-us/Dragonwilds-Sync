//! Stable GitHub releases only. All package selection and verification stays in Rust.
use crate::{home_feed::GITHUB_REPO, AppError, AppResult, AppState};
use semver::Version;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    time::Duration,
};
use tauri::{AppHandle, Emitter, State};

fn bad(s: &str) -> AppError {
    AppError::Config(s.into())
}
const MAX: u64 = 256 * 1024 * 1024;
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    version: String,
    current: String,
    installed: bool,
    size: u64,
    notes: String,
    #[serde(skip)]
    digest: String,
    #[serde(skip)]
    url: String,
}
fn parse_release_version(tag: &str) -> Option<Version> {
    let raw = tag.trim().strip_prefix('v').or_else(|| tag.trim().strip_prefix('V')).unwrap_or(tag.trim());
    if let Ok(v) = Version::parse(raw) {
        return Some(v);
    }
    // Support 2-part stable tags like "v0.6" -> 0.6.0
    let mut parts = raw.split('.');
    let major: u64 = parts.next()?.parse().ok()?;
    let minor: u64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some(Version::new(major, minor, 0))
}

fn find_checksum(checksums: &str, filename: &str) -> Option<String> {
    for line in checksums.lines() {
        let trimmed = line.trim();
        let Some((hash, rest)) = trimmed.split_once(char::is_whitespace) else {
            continue;
        };
        let target = rest.trim().trim_start_matches('*');
        if target.eq_ignore_ascii_case(filename)
            && hash.len() == 64
            && hash.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Some(hash.to_lowercase());
        }
    }
    None
}

fn select(doc: &serde_json::Value, installed: bool, current: &str) -> Option<Offer> {
    select_with_checksums(doc, installed, current, None)
}

fn select_with_checksums(
    doc: &serde_json::Value,
    installed: bool,
    current: &str,
    checksums: Option<&str>,
) -> Option<Offer> {
    if doc["draft"].as_bool()? || doc["prerelease"].as_bool()? {
        return None;
    }
    let tag = doc["tag_name"].as_str()?;
    let v = parse_release_version(tag)?;
    if !v.pre.is_empty() || !v.build.is_empty() || v <= Version::parse(current).ok()? {
        return None;
    }
    let suffix = if installed { "setup" } else { "portable" };
    let expected_names = [
        format!("Dragonwilds-Sync-{v}-x64-{suffix}.exe"),
        format!("Dragonwilds-Sync-v{v}-x64-{suffix}.exe"),
        format!("Dragonwilds-Sync_{v}_x64-{suffix}.exe"),
        format!("Dragonwilds.Sync_{v}_x64-{suffix}.exe"),
        format!("Dragonwilds-Sync-{v}-Windows-x64-{suffix}.exe"),
        format!("Dragonwilds-Sync-v{v}-Windows-x64-{suffix}.exe"),
        format!("Dragonwilds-Sync_{v}_Windows_x64_{suffix}.exe"),
        format!("Dragonwilds-Sync_v{v}_Windows_x64_{suffix}.exe"),
    ];
    let asset = doc["assets"].as_array()?.iter().find(|a| {
        a["state"] == "uploaded"
            && a["name"].as_str().is_some_and(|n| {
                expected_names.iter().any(|e| e.eq_ignore_ascii_case(n))
            })
    })?;
    let name = asset["name"].as_str()?;
    let size = asset["size"].as_u64()?;
    let digest = asset["digest"]
        .as_str()
        .and_then(|d| d.strip_prefix("sha256:"))
        .map(str::to_lowercase)
        .or_else(|| checksums.and_then(|txt| find_checksum(txt, name)))?;
    if !(1024 * 1024..=MAX).contains(&size)
        || digest.len() != 64
        || !digest.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    let url = format!("https://github.com/{GITHUB_REPO}/releases/download/{tag}/{name}");
    if !asset["browser_download_url"]
        .as_str()?
        .eq_ignore_ascii_case(&url)
    {
        return None;
    }
    Some(Offer {
        version: v.to_string(),
        current: current.into(),
        installed,
        size,
        notes: doc["body"]
            .as_str()
            .unwrap_or_default()
            .chars()
            .take(1200)
            .collect(),
        digest,
        url,
    })
}

#[cfg(windows)]
fn installed(exe: &Path) -> bool {
    use winreg::{enums::*, RegKey};
    for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
            let Ok(k) = RegKey::predef(hive).open_subkey_with_flags(
                r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Dragonwilds Sync",
                KEY_READ | view,
            ) else {
                continue;
            };
            let Ok(root) = k.get_value::<String, _>("InstallLocation") else {
                continue;
            };
            let file = Path::new(root.trim_matches('"')).join("Dragonwilds Sync.exe");
            if same_file::is_same_file(exe, file).unwrap_or(false) {
                return true;
            }
        }
    }
    false
}
#[cfg(not(windows))]
fn installed(_: &Path) -> bool {
    false
}

pub(crate) fn client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(concat!("Dragonwilds-Sync/", env!("CARGO_PKG_VERSION")))
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let host = attempt.url().host_str().unwrap_or_default();
            if attempt.previous().len() < 5
                && matches!(
                    host,
                    "github.com"
                        | "api.github.com"
                        | "release-assets.githubusercontent.com"
                        | "objects.githubusercontent.com"
                )
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(|_| bad("Unable to contact GitHub."))
}
#[tauri::command]
pub async fn launcher_update_check() -> AppResult<Option<Offer>> {
    if !cfg!(all(windows, target_arch = "x86_64")) || cfg!(debug_assertions) {
        return Ok(None);
    }
    let mode = installed(&std::env::current_exe()?);
    let resp = client()?
        .get(format!(
            "https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
        ))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| bad("GitHub is unavailable."))?;
    if resp.status() == 404 {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err(bad("GitHub could not check for updates. Try again later."));
    }
    let doc: serde_json::Value = resp
        .json()
        .await
        .map_err(|_| bad("Could not read the latest release."))?;
    if let Some(offer) = select(&doc, mode, env!("CARGO_PKG_VERSION")) {
        return Ok(Some(offer));
    }
    // Fallback: if GitHub omitted inline asset digests, verify against SHA256SUMS.txt on the same release.
    if let Some(tag) = doc["tag_name"].as_str() {
        let expected_sums =
            format!("https://github.com/{GITHUB_REPO}/releases/download/{tag}/SHA256SUMS.txt");
        let has_sums = doc["assets"].as_array().is_some_and(|arr| {
            arr.iter().any(|a| {
                a["state"] == "uploaded"
                    && a["name"]
                        .as_str()
                        .is_some_and(|n| n.eq_ignore_ascii_case("SHA256SUMS.txt"))
                    && a["browser_download_url"]
                        .as_str()
                        .is_some_and(|u| u.eq_ignore_ascii_case(&expected_sums))
            })
        });
        if has_sums {
            if let Ok(sums_resp) = client()?
                .get(&expected_sums)
                .timeout(Duration::from_secs(12))
                .send()
                .await
            {
                if sums_resp.status().is_success() {
                    if let Ok(text) = sums_resp.text().await {
                        if text.len() <= 64 * 1024 {
                            return Ok(select_with_checksums(
                                &doc,
                                mode,
                                env!("CARGO_PKG_VERSION"),
                                Some(&text),
                            ));
                        }
                    }
                }
            }
        }
    }
    Ok(None)
}

fn verify(path: &Path, offer: &Offer) -> AppResult<()> {
    let mut file = fs::File::open(path)?;
    let mut hash = Sha256::new();
    let mut buf = [0u8; 65536];
    let mut count = 0;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        if count == 0 && !buf[..n].starts_with(b"MZ") {
            return Err(bad("Expected a Windows executable."));
        }
        count += n as u64;
        if count > offer.size {
            break;
        }
        hash.update(&buf[..n]);
    }
    if count != offer.size || hex::encode(hash.finalize()) != offer.digest {
        return Err(bad(
            "Update verification failed. Your launcher is unchanged.",
        ));
    }
    Ok(())
}
async fn download(app: &AppHandle, stage_dir: &Path, offer: &Offer) -> AppResult<tempfile::TempPath> {
    let fail = || bad("Unable to download the update. Check the connection and try again.");
    let mut response = client()?
        .get(&offer.url)
        .timeout(Duration::from_secs(300))
        .send()
        .await
        .map_err(|_| fail())?;
    if response.status() != 200 || response.content_length().is_some_and(|n| n != offer.size) {
        return Err(fail());
    }
    fs::create_dir_all(stage_dir)?;
    let mut out = tempfile::Builder::new()
        .prefix("Dragonwilds-Sync-")
        .suffix(".exe")
        .tempfile_in(stage_dir)?;
    let mut done = 0;
    let mut percent = 0;
    while let Some(bytes) = response.chunk().await.map_err(|_| fail())? {
        done += bytes.len() as u64;
        if done > offer.size {
            return Err(fail());
        }
        out.write_all(&bytes)?;
        let p = done * 100 / offer.size;
        if p > percent {
            percent = p;
            let _ = app.emit_to("main", "launcher-update-progress", p);
        }
    }
    out.as_file().sync_all()?;
    let path = out.into_temp_path();
    verify(&path, offer)?;
    Ok(path)
}

#[cfg(windows)]
fn available(state: &AppState) -> AppResult<()> {
    if state.servers.any_running() || crate::captures::recorder::active() {
        return Err(bad(
            "Stop active recordings and hosted servers before updating Sync.",
        ));
    }
    Ok(())
}
#[cfg(windows)]
fn replace_portable(exe: &Path, path: &Path) -> AppResult<()> {
    // Keep a read handle until the replacement starts. This allows restoration
    // if Windows blocks the copy after the original image was moved aside.
    let mut previous = fs::File::open(exe)?;
    let start = self_replace::self_replace(path).and_then(|_| {
        std::process::Command::new(exe)
            .env("DRAGONWILDS_SYNC_WAIT_PID", std::process::id().to_string())
            .spawn()
    });
    if start.is_err() {
        let parent = exe
            .parent()
            .ok_or_else(|| bad("Could not locate portable launcher folder."))?;
        let mut temp = tempfile::NamedTempFile::new_in(parent)?;
        std::io::copy(&mut previous, &mut temp)?;
        temp.as_file().sync_all()?;
        temp.persist(exe).map_err(|e| e.error)?;
        return Err(bad(
            "Could not restart this portable copy. Check folder permissions.",
        ));
    }
    Ok(())
}
#[cfg(windows)]
pub fn wait_for_exit() {
    // The new portable app must not forward its startup to the old single instance.
    let Ok(id) = std::env::var("DRAGONWILDS_SYNC_WAIT_PID") else {
        return;
    };
    std::env::remove_var("DRAGONWILDS_SYNC_WAIT_PID");
    let Ok(pid) = id.parse::<u32>() else { return };
    let mut sys = sysinfo::System::new();
    let pid = sysinfo::Pid::from_u32(pid);
    for _ in 0..150 {
        sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
        if sys.process(pid).is_none() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[tauri::command]
pub async fn launcher_update_install(
    app: AppHandle,
    state: State<'_, AppState>,
    version: String,
) -> AppResult<()> {
    #[cfg(not(windows))]
    {
        let _ = (app, state, version);
        Err(bad("Windows updates only."))
    }
    #[cfg(windows)]
    {
        static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _lock = BUSY
            .try_lock()
            .map_err(|_| bad("An update is already running."))?;
        available(&state)?;
        let offer = launcher_update_check()
            .await?
            .filter(|o| o.version == version)
            .ok_or_else(|| bad("The release changed. Check again."))?;
        let stage_dir = state.data_dir.join("updates");
        let path = download(&app, &stage_dir, &offer).await?;
        let _deployment = state
            .deployment
            .try_lock()
            .map_err(|_| bad("Wait for deployment to finish."))?;
        let _operation = state.servers.exclusive()?;
        available(&state)?;
        let exe = std::env::current_exe()?;
        if installed(&exe) != offer.installed {
            return Err(bad("Installation changed. Check again."));
        }
        if offer.installed {
            let setup = path.keep().map_err(|e| e.error)?;
            // Re-verify staged installer inside private app data immediately before launch.
            if let Err(e) = verify(&setup, &offer) {
                let _ = fs::remove_file(&setup);
                return Err(e);
            }
            // The installer restarts Sync. Only the exact staged file can be
            // reclaimed at the next launch, and only after verifying its digest.
            let file_name = setup
                .file_name()
                .ok_or_else(|| bad("Invalid staged installer path."))?
                .to_string_lossy();
            let cleanup = format!("{} {}", offer.digest, file_name);
            if let Err(e) = state.db.set_setting("pending_launcher_setup", &cleanup) {
                let _ = fs::remove_file(&setup);
                return Err(e);
            }
            if std::process::Command::new(&setup)
                .args(["/P", "/UPDATE", "/R"])
                .spawn()
                .is_err()
            {
                let _ = fs::remove_file(&setup);
                let _ = state.db.set_setting("pending_launcher_setup", "");
                return Err(bad("Windows could not start the update."));
            }
        } else {
            replace_portable(&exe, &path)?;
        }
        app.exit(0);
        Ok(())
    }
}

#[cfg(windows)]
pub fn cleanup(db: std::sync::Arc<crate::db::Database>, data_dir: std::path::PathBuf) {
    let Ok(Some(record)) = db.get_setting("pending_launcher_setup") else {
        return;
    };
    let Some((hash, name)) = record.split_once(' ') else {
        return;
    };
    let hash = hash.to_owned();
    if !name.starts_with("Dragonwilds-Sync-")
        || !name.ends_with(".exe")
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-.".contains(&b))
    {
        return;
    }
    let candidates = [data_dir.join("updates").join(name), std::env::temp_dir().join(name)];
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(8));
        for path in candidates {
            if let Ok(meta) = path.symlink_metadata() {
                if !meta.is_file() || meta.len() > MAX {
                    return;
                }
                let Ok(mut f) = fs::File::open(&path) else {
                    return;
                };
                let mut h = Sha256::new();
                if std::io::copy(&mut f, &mut h).is_err() || hex::encode(h.finalize()) != hash {
                    return;
                }
                drop(f);
                if fs::remove_file(&path).is_err() {
                    return;
                }
            }
        }
        if db
            .get_setting("pending_launcher_setup")
            .ok()
            .flatten()
            .as_ref()
            == Some(&record)
        {
            let _ = db.set_setting("pending_launcher_setup", "");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn sample() -> serde_json::Value {
        let assets=["portable","setup"].map(|kind|{
            let name=format!("Dragonwilds-Sync-0.3.0-x64-{kind}.exe");
            json!({"name":name,"size":8000000,"state":"uploaded","digest":format!("sha256:{}","a".repeat(64)),"browser_download_url":format!("https://github.com/{GITHUB_REPO}/releases/download/v0.3.0/{name}")})
        });
        json!({"draft":false,"prerelease":false,"tag_name":"v0.3.0","assets":assets})
    }
    #[test]
    fn offers_only_matching_stable_packages() {
        let doc = sample();
        for (mode, kind) in [(true, "setup"), (false, "portable")] {
            assert!(select(&doc, mode, "0.2.21")
                .unwrap()
                .url
                .ends_with(&format!("{kind}.exe")));
            for v in ["0.3.0", "0.3.1", "1.0.0"] {
                assert!(select(&doc, mode, v).is_none())
            }
        }
        for field in ["draft", "prerelease"] {
            let mut d = doc.clone();
            d[field] = json!(true);
            assert!(select(&d, false, "0.2.21").is_none());
        }
        for (field, value) in [
            ("name", json!("x.exe")),
            ("size", json!(0)),
            ("digest", json!(null)),
            ("state", json!("new")),
            (
                "browser_download_url",
                json!("https://example.com/not-sync.exe"),
            ),
        ] {
            let mut d = doc.clone();
            d["assets"][0][field] = value;
            assert!(select(&d, false, "0.2.21").is_none());
        }
    }
    #[test]
    fn verifies_actual_bytes_before_handoff() {
        let mut offer = select(&sample(), true, "0.2.21").unwrap();
        let file = tempfile::NamedTempFile::new().unwrap();
        let data = b"MZfixture";
        offer.size = data.len() as u64;
        offer.digest = hex::encode(Sha256::digest(data));
        fs::write(file.path(), data).unwrap();
        verify(file.path(), &offer).unwrap();
        for invalid in [b"MZdamaged".as_slice(), b"MZ", b"MZfixture!"] {
            fs::write(file.path(), invalid).unwrap();
            assert!(verify(file.path(), &offer).is_err())
        }
    }
    #[test]
    fn supports_sha256sums_fallback_and_underscore_asset_names() {
        let mut doc = sample();
        doc["assets"][1]["digest"] = json!(null);
        assert!(select(&doc, true, "0.2.21").is_none());
        let sums = format!(
            "{}  Dragonwilds-Sync-0.3.0-x64-setup.exe\n",
            "b".repeat(64)
        );
        let offer = select_with_checksums(&doc, true, "0.2.21", Some(&sums)).unwrap();
        assert_eq!(offer.digest, "b".repeat(64));
        assert_eq!(offer.version, "0.3.0");

        // Also accepts Windows-x64-Setup.exe naming variant
        let win_doc = json!({
            "draft": false,
            "prerelease": false,
            "tag_name": "v0.5.28",
            "assets": [{
                "name": "Dragonwilds-Sync-0.5.28-Windows-x64-Setup.exe",
                "size": 30_000_000,
                "state": "uploaded",
                "digest": format!("sha256:{}", "c".repeat(64)),
                "browser_download_url": format!("https://github.com/{GITHUB_REPO}/releases/download/v0.5.28/Dragonwilds-Sync-0.5.28-Windows-x64-Setup.exe")
            }]
        });
        let win_offer = select(&win_doc, true, "0.5.27").unwrap();
        assert_eq!(win_offer.version, "0.5.28");
        assert!(win_offer.url.ends_with("Dragonwilds-Sync-0.5.28-Windows-x64-Setup.exe"));

        // Also accepts v-prefixed and NSIS dot-prefixed asset names
        let v_doc = json!({
            "draft": false,
            "prerelease": false,
            "tag_name": "v0.5.55",
            "assets": [{
                "name": "Dragonwilds-Sync-v0.5.55-Windows-x64-Setup.exe",
                "size": 31_000_000,
                "state": "uploaded",
                "digest": format!("sha256:{}", "d".repeat(64)),
                "browser_download_url": format!("https://github.com/{GITHUB_REPO}/releases/download/v0.5.55/Dragonwilds-Sync-v0.5.55-Windows-x64-Setup.exe")
            }, {
                "name": "Dragonwilds-Sync-v0.5.55-Windows-x64-Portable.exe",
                "size": 69_000_000,
                "state": "uploaded",
                "digest": format!("sha256:{}", "e".repeat(64)),
                "browser_download_url": format!("https://github.com/{GITHUB_REPO}/releases/download/v0.5.55/Dragonwilds-Sync-v0.5.55-Windows-x64-Portable.exe")
            }]
        });
        assert_eq!(select(&v_doc, true, "0.5.54").unwrap().version, "0.5.55");
        assert_eq!(select(&v_doc, false, "0.5.54").unwrap().version, "0.5.55");
    }
}
