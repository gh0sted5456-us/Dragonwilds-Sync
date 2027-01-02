//! Read the two independent release histories. The embedded engine is part
//! of Sync. A separately published Builder ZIP never replaces launcher code.
use crate::{AppError, AppResult, AppState};
use futures_util::StreamExt;
use reqwest::{Client, Url};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::PathBuf, time::Duration};
use tokio::io::AsyncWriteExt;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Feed {
    Sync,
    Builder,
}
impl Feed {
    fn repository(self) -> &'static str {
        match self {
            Self::Sync => crate::home_feed::GITHUB_REPO,
            Self::Builder => env!("FOMOD_REPOSITORY"),
        }
    }
}

#[tauri::command]
pub fn builder_versions() -> serde_json::Value {
    serde_json::json!({"sync":env!("CARGO_PKG_VERSION"),"builder":env!("FOMOD_VERSION")})
}

#[derive(Deserialize)]
struct Published {
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<Asset>,
}
#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
    size: u64,
    digest: Option<String>,
}
#[derive(Serialize)]
pub struct Release {
    tag: String,
    title: String,
    notes: String,
    critical: bool,
    version: String,
    files: Vec<Package>,
}

#[derive(Serialize)]
pub struct Package {
    name: String,
    size: u64,
    verified: bool,
    #[serde(skip)]
    url: String,
    #[serde(skip)]
    digest: Option<String>,
    #[serde(skip)]
    sidecar: Option<String>,
}
fn error(text: impl Into<String>) -> AppError {
    AppError::Other(text.into())
}
fn https(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}
fn valid_asset(a: &Asset, source: Feed, tag: &str) -> bool {
    if a.name.is_empty()
        || a.name.len() > 170
        || !a
            .name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || " .-_()+".contains(c))
        || a.name.starts_with(['.', ' '])
    {
        return false;
    }
    let Ok(url) = Url::parse(&a.browser_download_url) else {
        return false;
    };
    https(&url)
        && url.host_str() == Some("github.com")
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path()
            == format!(
                "/{}/releases/download/{}/{}",
                source.repository(),
                tag,
                a.name.replace(' ', "%20")
            )
}
fn sha(value: &str) -> Option<String> {
    (value.len() == 64 && value.bytes().all(|c| c.is_ascii_hexdigit()))
        .then(|| value.to_ascii_lowercase())
}
fn checksum(contents: &str, file: &str) -> Option<String> {
    let mut lines = contents.lines().filter(|s| !s.trim().is_empty()).peekable();
    let single = lines.clone().count() == 1;
    lines.find_map(|line| {
        let line = line.trim();
        let hash = line.split_whitespace().next()?;
        let name = line[hash.len()..]
            .trim()
            .trim_start_matches('*')
            .rsplit(['/', '\\'])
            .next()?;
        if (single && name.is_empty()) || name.eq_ignore_ascii_case(file) {
            sha(hash)
        } else {
            None
        }
    })
}
fn parse(source: Feed, rows: Vec<Published>) -> Vec<Release> {
    let mut out = Vec::new();
    for release in rows {
        if release.draft || release.prerelease {
            continue;
        }
        let tag = release.tag_name;
        let Ok(version) = Version::parse(tag.strip_prefix('v').unwrap_or(&tag)) else {
            continue;
        };
        if !version.pre.is_empty() {
            continue;
        }
        let title = release.name.unwrap_or_else(|| tag.clone());
        let mut files = vec![];
        for asset in &release.assets {
            let filename = asset.name.to_ascii_lowercase();
            let extension = match source {
                Feed::Builder => filename.ends_with(".zip"),
                Feed::Sync => {
                    filename.ends_with(".exe")
                        || filename.ends_with(".msi")
                        || filename.ends_with(".zip") && filename.contains("sync")
                }
            };
            if !extension
                || !valid_asset(asset, source, &tag)
                || asset.size == 0
                || asset.size > 512 * 1024 * 1024
            {
                continue;
            }
            let digest = asset
                .digest
                .as_deref()
                .and_then(|s| s.strip_prefix("sha256:"))
                .and_then(sha);
            let sidecar = [
                format!("{filename}.sha256"),
                "sha256sums.txt".to_owned(),
                "checksums.txt".to_owned(),
            ]
            .into_iter()
            .find_map(|name| {
                release
                    .assets
                    .iter()
                    .find(|a| {
                        a.name.eq_ignore_ascii_case(&name)
                            && a.size <= 65536
                            && valid_asset(a, source, &tag)
                    })
                    .map(|a| a.browser_download_url.clone())
            });
            files.push(Package {
                name: asset.name.clone(),
                size: asset.size,
                url: asset.browser_download_url.clone(),
                verified: digest.is_some() || sidecar.is_some(),
                digest,
                sidecar,
            });
        }
        out.push((
            version.clone(),
            Release {
                version: version.to_string(),
                critical: title.to_ascii_lowercase().starts_with("[critical]"),
                tag,
                title,
                notes: release
                    .body
                    .unwrap_or_default()
                    .chars()
                    .take(12000)
                    .collect(),
                files,
            },
        ));
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out.into_iter().map(|(_, r)| r).collect()
}

fn client() -> AppResult<Client> {
    Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(120))
        .user_agent(concat!("Dragonwilds-Sync/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::custom(|at| {
            let url = at.url();
            if at.previous().len() < 5
                && https(url)
                && matches!(
                    url.host_str(),
                    Some(
                        "github.com"
                            | "release-assets.githubusercontent.com"
                            | "objects.githubusercontent.com"
                    )
                )
            {
                at.follow()
            } else {
                at.stop()
            }
        }))
        .build()
        .map_err(|_| error("Unable to start the update check."))
}
async fn fetch(c: &Client, url: &str, limit: usize) -> AppResult<Vec<u8>> {
    let response = c
        .get(url)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|_| error("GitHub is unavailable. Check your connection and retry."))?;
    match response.status().as_u16() {
        200 => (),
        403 | 429 => return Err(error("GitHub is limiting requests. Please retry later.")),
        status => {
            return Err(error(format!(
                "GitHub returned HTTP {status}. Try again later."
            )))
        }
    }
    let mut data = vec![];
    let mut stream = response.bytes_stream();
    while let Some(piece) = stream.next().await {
        let piece = piece.map_err(|_| error("The release response was interrupted."))?;
        if data.len() + piece.len() > limit {
            return Err(error("The release response is too large."));
        }
        data.extend_from_slice(&piece);
    }
    Ok(data)
}
async fn list(c: &Client, source: Feed) -> AppResult<Vec<Release>> {
    let url = format!(
        "https://api.github.com/repos/{}/releases?per_page=100",
        source.repository()
    );
    let data = fetch(c, &url, 6 * 1024 * 1024).await?;
    Ok(parse(source, serde_json::from_slice(&data)?))
}
#[tauri::command]
pub async fn builder_releases(source: Feed) -> AppResult<Vec<Release>> {
    list(&client()?, source).await
}
#[tauri::command]
pub async fn builder_download(
    state: tauri::State<'_, AppState>,
    source: Feed,
    tag: String,
    name: String,
) -> AppResult<PathBuf> {
    let root = PathBuf::from(state.staging_root()?)
        .join("downloads")
        .join("builder-updates");
    let c = client()?;
    let file = list(&c, source)
        .await?
        .into_iter()
        .find(|r| r.tag == tag)
        .and_then(|r| r.files.into_iter().find(|a| a.name == name))
        .ok_or_else(|| error("This download is no longer listed. Check for updates again."))?;
    let expected = if let Some(value) = file.digest {
        value
    } else {
        let url = file
            .sidecar
            .ok_or_else(|| error("No checksum was published."))?;
        let text = fetch(&c, &url, 65536).await?;
        checksum(&String::from_utf8_lossy(&text), &file.name)
            .ok_or_else(|| error("No matching checksum was published."))?
    };
    let folder = root
        .join(match source {
            Feed::Sync => "Sync",
            Feed::Builder => "Builder",
        })
        .join(&tag);
    let target = folder.join(&file.name);
    if let Ok(meta) = tokio::fs::symlink_metadata(&target).await {
        if meta.is_file() && meta.len() == file.size {
            use tokio::io::AsyncReadExt;
            let mut existing = tokio::fs::File::open(&target).await?;
            let mut digest = Sha256::new();
            let mut buffer = vec![0u8; 65536];
            loop {
                let n = existing.read(&mut buffer).await?;
                if n == 0 {
                    break;
                }
                digest.update(&buffer[..n]);
            }
            if hex::encode(digest.finalize()) == expected {
                return Ok(target);
            }
        }

        return Err(error(
            "A file with that name is already in the update folder. Existing files were kept.",
        ));
    }
    let response = c
        .get(&file.url)
        .send()
        .await
        .map_err(|_| error("Unable to download the selected release."))?;
    if response.status() != 200 {
        return Err(error("Release download unavailable."));
    }
    tokio::fs::create_dir_all(&folder).await?;
    let (temp, partial) = tempfile::Builder::new()
        .prefix("sync-release-")
        .suffix(".part")
        .tempfile_in(&folder)?
        .into_parts();
    let mut writer = tokio::fs::File::from_std(temp);
    let mut digest = Sha256::new();
    let mut bytes = 0;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| error("Download interrupted. Please retry."))?;
        bytes += chunk.len() as u64;
        if bytes > file.size {
            return Err(error("Release size exceeded the published size."));
        }
        digest.update(&chunk);
        writer.write_all(&chunk).await?;
    }
    writer.flush().await?;
    drop(writer);
    if bytes != file.size || hex::encode(digest.finalize()) != expected {
        return Err(error("Release verification failed. Download discarded."));
    }
    partial
        .persist_noclobber(&target)
        .map_err(|e| AppError::Io(e.error))?;
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn releases_are_repository_bound_and_stable() {
        let url = format!(
            "https://github.com/{}/releases/download/v2.1.0/Builder.zip",
            Feed::Builder.repository()
        );
        let assets = json!([
            {"name":"Builder.zip","size":123,"browser_download_url":url,"digest":format!("sha256:{}","a".repeat(64))},
            {"name":"Other.zip","size":123,"browser_download_url":"https://github.com/other/project/releases/download/v2.1.0/Other.zip"}
        ]);
        let data = json!([{"tag_name":"v2.1.0","name":"[Critical] New","assets":assets},
            {"tag_name":"v3.0.0","draft":true},{"tag_name":"v2.5.1-rc.1"},{"tag_name":"bad"}]);
        let releases = parse(Feed::Builder, serde_json::from_value(data).unwrap());
        assert_eq!(releases.len(), 1);
        assert!(releases[0].critical);
        assert_eq!(releases[0].files.len(), 1);
        assert!(releases[0].files[0].verified);
        assert!(!serde_json::to_string(&releases)
            .unwrap()
            .contains("https://"));
    }
    #[test]
    fn checksums_must_match_the_selected_archive() {
        let hash = "b".repeat(64);
        assert_eq!(
            checksum(
                &format!("{hash}  ../../Dragonwilds Sync.exe"),
                "Dragonwilds Sync.exe"
            ),
            Some(hash.clone())
        );
        assert_eq!(checksum(&format!("{hash}  Other.zip"), "Builder.zip"), None);
        assert_eq!(checksum("invalid", "Builder.zip"), None);
    }
}
