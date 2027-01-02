//! Public releases only. ID.txt supplies a repository, never a download endpoint.
use crate::{archive, launcher_update::client, mod_identity, AppError, AppResult, AppState};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::PathBuf, time::Duration};
use tokio::io::AsyncWriteExt;

const MAX_SIZE: u64 = 1024 * 1024 * 1024;
fn bad(msg: &str) -> AppError {
    AppError::Config(msg.into())
}

#[derive(Deserialize, Serialize, Debug)]
pub struct Asset {
    id: u64,
    name: String,
    size: u64,
    digest: Option<String>,
    state: String,
}
impl Asset {
    fn supported(&self) -> bool {
        let Some((base, ext)) = self.name.rsplit_once('.') else {
            return false;
        };
        let stem = base.split('.').next().unwrap().trim().to_ascii_uppercase();
        self.state == "uploaded"
            && self.id > 0
            && self.id <= 9_007_199_254_740_991
            && (1..=MAX_SIZE).contains(&self.size)
            && self.name.len() <= 160
            && !stem.is_empty()
            && !matches!(stem.as_str(), "CON" | "NUL" | "PRN" | "AUX")
            && !stem
                .strip_prefix("COM")
                .or_else(|| stem.strip_prefix("LPT"))
                .is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
            && self
                .name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-+() ".contains(&b))
            && matches!(ext.to_ascii_lowercase().as_str(), "zip" | "7z" | "rar")
    }
    fn verify(&self, bytes: u64, hash: Sha256) -> AppResult<()> {
        if bytes != self.size
            || self.digest.as_ref().is_some_and(|digest| {
                !digest.eq_ignore_ascii_case(&format!("sha256:{:x}", hash.finalize()))
            })
        {
            return Err(bad("GitHub download failed its size or SHA-256 check."));
        }
        Ok(())
    }
}

#[derive(Deserialize, Serialize, Debug)]
pub struct Release {
    name: Option<String>,
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    license: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    license_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    license_url: Option<String>,
}

fn parse(bytes: &[u8]) -> AppResult<Release> {
    let mut release: Release =
        serde_json::from_slice(bytes).map_err(|_| bad("Unreadable GitHub release."))?;
    if release.draft
        || release.prerelease
        || release.tag_name.trim().is_empty()
        || release.tag_name.len() > 200
    {
        return Err(bad("No stable release available."));
    }
    release.assets.retain(Asset::supported);
    Ok(release)
}

#[tauri::command]
pub async fn search_mod_repos(name:String)->AppResult<Vec<String>>{
    let term=name.chars().filter(|c| c.is_alphanumeric() || " -_".contains(*c)).take(80).collect::<String>();
    if term.trim().len()<2{return Err(bad("Enter a mod name."));}
    let mut response=client()?.get("https://api.github.com/search/repositories")
        .query(&[("q",format!("{} dragonwilds",term.trim())),("per_page","6".to_owned())])
        .timeout(Duration::from_secs(12)).send().await.and_then(|r|r.error_for_status())
        .map_err(|_|bad("GitHub search unavailable or rate limited."))?;
    let mut bytes=vec![];
    while let Some(chunk)=response.chunk().await.map_err(|_|bad("Search interrupted."))?{
        if bytes.len()+chunk.len()>1024*1024{return Err(bad("Search result too large."))}
        bytes.extend_from_slice(&chunk)
    }
    let response:serde_json::Value=serde_json::from_slice(&bytes)?;
    Ok(response["items"].as_array().into_iter().flatten().filter_map(|r|r["full_name"].as_str())
        .filter(|s|mod_identity::valid_repo(s)).map(str::to_owned).collect())
}

#[tauri::command]
pub async fn github_mod_release(repo: String) -> AppResult<Release> {
    if !mod_identity::valid_repo(&repo) {
        return Err(bad("Invalid GitHub repository."));
    }
    let mut response = client()?
        .get(format!(
            "https://api.github.com/repos/{repo}/releases/latest"
        ))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|_| bad("GitHub is unavailable."))?;
    match response.status().as_u16() {
        200 => (),
        404 => return Err(bad("No public stable release found.")),
        403 | 429 => return Err(bad("GitHub request limit reached. Try again later.")),
        _ => return Err(bad("Cannot check this GitHub release.")),
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| bad("GitHub release interrupted."))?
    {
        if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
            return Err(bad("Release metadata is too large."));
        }
        bytes.extend_from_slice(&chunk);
    }
    let mut release = parse(&bytes)?;
    if let Ok(http) = client() {
        // First query /license for exact SPDX ID + direct html_url to the repo's LICENSE file
        let mut got_license = false;
        if let Ok(resp) = http
            .get(format!("https://api.github.com/repos/{repo}/license"))
            .timeout(Duration::from_secs(8))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(doc) = resp.json::<serde_json::Value>().await {
                    let spdx = doc
                        .pointer("/license/spdx_id")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty() && *s != "NOASSERTION")
                        .map(str::to_owned);
                    let lname = doc
                        .pointer("/license/name")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty() && *s != "Other")
                        .map(str::to_owned);
                    let html_url = doc
                        .get("html_url")
                        .and_then(|v| v.as_str())
                        .filter(|s| s.starts_with("https://github.com/"))
                        .map(str::to_owned);
                    release.license = spdx.or_else(|| lname.clone());
                    release.license_name = lname;
                    release.license_url = html_url;
                    got_license = release.license.is_some() || release.license_url.is_some();
                }
            }
        }
        if !got_license {
            if let Ok(resp) = http
                .get(format!("https://api.github.com/repos/{repo}"))
                .timeout(Duration::from_secs(8))
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(doc) = resp.json::<serde_json::Value>().await {
                        let spdx = doc
                            .pointer("/license/spdx_id")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty() && *s != "NOASSERTION")
                            .map(str::to_owned);
                        let lname = doc
                            .pointer("/license/name")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty() && *s != "Other")
                            .map(str::to_owned);
                        release.license = spdx.or_else(|| lname.clone());
                        release.license_name = lname;
                    }
                }
            }
        }
    }
    Ok(release)
}

#[tauri::command]
pub async fn download_github_mod(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    repo: String,
    tag: String,
    asset_id: u64,
) -> AppResult<archive::ArchiveInspection> {
    let preflight = crate::run_download_preflight(&state, None)?;
    if !preflight.blockers.is_empty() {
        return Err(bad(&preflight.blockers.join(" ")));
    }
    let staging = PathBuf::from(state.get_settings()?.staging_dir);
    fetch_archive(Some(app), staging, repo, tag, asset_id).await
}

async fn fetch_archive(
    app: Option<tauri::AppHandle>,
    staging: PathBuf,
    repo: String,
    tag: String,
    asset_id: u64,
) -> AppResult<archive::ArchiveInspection> {
    use std::time::Instant;
    use tauri::Emitter;

    // Revalidate the selected asset against the current release before fetching bytes.
    let release = github_mod_release(repo.clone()).await?;
    let asset = release
        .assets
        .iter()
        .find(|a| a.id == asset_id && release.tag_name == tag)
        .ok_or_else(|| bad("Release changed. Refresh the GitHub file list."))?;
    let downloads_dir = staging.join("downloads").join("github");
    let root = staging.join("tmp_extract");
    std::fs::create_dir_all(&downloads_dir)?;
    std::fs::create_dir_all(&root)?;
    let path = downloads_dir.join(format!("{}-{}", uuid::Uuid::new_v4(), asset.name));
    let mut response = client()?
        .get(format!(
            "https://api.github.com/repos/{repo}/releases/assets/{asset_id}"
        ))
        .header("Accept", "application/octet-stream")
        .timeout(Duration::from_secs(600))
        .send()
        .await
        .map_err(|_| bad("Cannot download GitHub asset."))?;
    if response.status() != 200 {
        return Err(bad("GitHub download unavailable. Try the release page."));
    }
    let display_name = repo.split('/').last().unwrap_or(&asset.name).to_string();
    let emit_prog = |status: &str, downloaded: u64| {
        if let Some(ref handle) = app {
            let _ = handle.emit_to(
                "main",
                "nxm-download-progress",
                crate::nexus::DownloadProgressEvent {
                    mod_id: 0,
                    file_id: asset_id as i64,
                    file_name: display_name.clone(),
                    downloaded_bytes: downloaded,
                    total_bytes: (asset.size > 0).then_some(asset.size),
                    status: status.into(),
                    provider: Some("GitHub".into()),
                    current_file: Some(asset.name.clone()),
                    files_done: None,
                    total_files: None,
                },
            );
        }
    };
    emit_prog("downloading", 0);
    let mut out = tokio::fs::File::create_new(&path).await?;
    let mut hash = Sha256::new();
    let mut bytes = 0;
    let mut last_emit = Instant::now();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| bad("GitHub download interrupted."))?
    {
        bytes += chunk.len() as u64;
        if bytes > asset.size {
            return Err(bad("Unexpected GitHub asset size."));
        }
        hash.update(&chunk);
        out.write_all(&chunk).await?;
        if last_emit.elapsed() >= Duration::from_millis(60) || bytes >= asset.size {
            last_emit = Instant::now();
            emit_prog("downloading", bytes);
        }
    }
    out.flush().await?;
    drop(out);
    asset.verify(bytes, hash)?;
    emit_prog("extracting", bytes);
    let app_for_extract = app.clone();
    let label_for_extract = display_name.clone();
    let asset_name_for_manual = asset.name.clone();
    let res = tokio::task::spawn_blocking(move || {
        let inspected = archive::inspect_archive_with_progress(
            &path,
            &root,
            None,
            None,
            None,
            Some(tag),
            None,
            move |ev| {
                if let Some(ref handle) = app_for_extract {
                    let mut ev = ev;
                    if ev.provider.is_none() {
                        ev.provider = Some("GitHub".into());
                    }
                    if ev.file_name.is_empty() {
                        ev.file_name = label_for_extract.clone();
                    }
                    let _ = handle.emit_to("main", "nxm-download-progress", ev);
                }
            },
        );
        match inspected {
            Ok(ok) => Ok(ok),
            Err(err) => {
                if let Ok(staged) =
                    archive::stage_file_to_manual_dir(&staging, &path, Some(&asset_name_for_manual))
                {
                    Err(AppError::Archive(format!(
                        "{err} The downloaded file was saved to your Manual folder: {}",
                        staged.display()
                    )))
                } else {
                    Err(err)
                }
            }
        }
    })
    .await
    .map_err(|_| bad("Could not inspect GitHub archive."))??;
    Ok(res)
}

#[tauri::command]
pub fn github_tool_identity(path: PathBuf) -> AppResult<mod_identity::ModIdentity> {
    let root = path
        .parent()
        .filter(|_| {
            path.is_absolute()
                && path
                    .file_name()
                    .is_some_and(|n| n.eq_ignore_ascii_case("ID.txt"))
        })
        .ok_or_else(|| bad("Choose the tool's ID.txt."))?;
    mod_identity::read(root)
        .filter(|m| m.github_repo.is_some())
        .ok_or_else(|| bad("No public GitHub repository link found in ID.txt."))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "explicit public GitHub smoke test"]
    async fn public_release_to_archive_review() {
        let repo = "gh0sted5456-us/RuneSchema".to_string();
        let release = github_mod_release(repo.clone()).await.unwrap();
        let asset = release
            .assets
            .iter()
            .filter(|a| a.name.ends_with(".zip") && a.size < 100_000_000)
            .min_by_key(|a| a.size)
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let report = fetch_archive(None, dir.path().into(), repo, release.tag_name, asset.id)
            .await
            .unwrap();
        assert_eq!(report.archive_name, asset.name);
        assert!(!report.payloads.is_empty());
    }

    #[test]
    fn stable_assets_only() {
        let mut doc = serde_json::json!({"tag_name":"v2","draft":false,"prerelease":false,
            "assets":(["mod.zip","win.7z","alt.RAR","run.exe","../bad.zip","a:b.zip","CON.zip","COM1.zip","bad.zip.exe"].map(|name|serde_json::json!({"name":name,"size":123,"state":"uploaded","id":12})))});
        assert_eq!(parse(doc.to_string().as_bytes()).unwrap().assets.len(), 3);
        for key in ["draft", "prerelease"] {
            doc[key] = true.into();
            assert!(parse(doc.to_string().as_bytes()).is_err());
            doc[key] = false.into();
        }
    }
    #[test]
    fn rejects_changed_downloads() {
        let data = Sha256::new().chain_update(b"test");
        let asset = Asset {
            id: 2,
            name: "test.zip".into(),
            state: "uploaded".into(),
            size: 4,
            digest: Some(format!("sha256:{:x}", data.clone().finalize())),
        };
        assert!(asset.verify(3, data.clone()).is_err());
        assert!(asset.verify(4, Sha256::new()).is_err());
        asset.verify(4, data).unwrap();
    }
}
