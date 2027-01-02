//! Opt-in local pack. Only names, lengths and Git blob IDs in the pinned
//! Archive tree may be downloaded or served to the picker.
use crate::{AppError, AppResult, AppState};
use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::{stream, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        LazyLock,
    },
};

#[derive(Deserialize)]
struct Image {
    size: usize,
    blob: String,
}
#[derive(Deserialize)]
struct Pack {
    revision: String,
    images: BTreeMap<String, Image>,
}
static PACK: LazyLock<Pack> =
    LazyLock::new(|| serde_json::from_str(include_str!("../record-icons.json")).unwrap());
static ACTIVE: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);
static DONE: AtomicUsize = AtomicUsize::new(0);
fn error(msg: &str) -> AppError {
    AppError::Config(msg.into())
}
fn directory(base: &Path) -> AppResult<PathBuf> {
    let dir = base.join("character-icons").join(&PACK.revision);
    crate::server_install::guard(base, &dir)?;
    Ok(dir)
}
fn valid(icon: &Image, bytes: &[u8]) -> bool {
    if icon.size != bytes.len() || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return false;
    }
    let mut sha = Sha1::new();
    sha.update(format!("blob {}\0", bytes.len()));
    sha.update(bytes);
    hex::encode(sha.finalize()) == icon.blob
}
fn read(path: &Path, icon: &Image) -> Option<Vec<u8>> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() != icon.size as u64 {
        return None;
    }
    let data = fs::read(path).ok()?;
    valid(icon, &data).then_some(data)
}
#[tauri::command]
pub async fn record_icon(
    state: tauri::State<'_, AppState>,
    name: String,
) -> AppResult<Option<String>> {
    let dir = directory(&state.data_dir)?;
    let icon = PACK
        .images
        .get(&name)
        .ok_or_else(|| error("Unknown record icon."))?;
    Ok(read(&dir.join(name), icon)
        .map(|bytes| format!("data:image/png;base64,{}", STANDARD.encode(bytes))))
}
fn status(count: usize, active: bool) -> Value {
    json!({"count":count,"total":PACK.images.len(),"bytes":PACK.images.values().map(|i|i.size).sum::<usize>(),"active":active})
}
#[tauri::command]
pub async fn record_icon_status(state: tauri::State<'_, AppState>) -> AppResult<Value> {
    if ACTIVE.load(Ordering::SeqCst) {
        return Ok(status(DONE.load(Ordering::Relaxed), true));
    }
    let dir = directory(&state.data_dir)?;
    tokio::task::spawn_blocking(move || {
        if !dir.exists() {
            return status(0, false);
        }
        status(
            PACK.images
                .iter()
                .filter(|(name, i)| read(&dir.join(name), i).is_some())
                .count(),
            false,
        )
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))
}
#[tauri::command]
pub fn pause_record_icons() {
    CANCEL.store(true, Ordering::SeqCst)
}
struct Release;
impl Drop for Release {
    fn drop(&mut self) {
        ACTIVE.store(false, Ordering::SeqCst);
    }
}
async fn fetch(client: &reqwest::Client, dir: &Path, name: &str, icon: &Image) -> AppResult<()> {
    let mut response=client.get(format!("https://raw.githubusercontent.com/RSDWArchive/RSDWTools/{}/website/shared/icons/{name}",PACK.revision))
        .send().await.and_then(reqwest::Response::error_for_status).map_err(|_|error("Could not download the Archive icon."))?;
    let mut buf = Vec::with_capacity(icon.size);
    while let Some(part) = response
        .chunk()
        .await
        .map_err(|_| error("Incomplete icon."))?
    {
        if buf.len() + part.len() > icon.size {
            return Err(error("Unexpected icon size."));
        }
        buf.extend_from_slice(&part);
    }
    if !valid(icon, &buf) {
        return Err(error("Icon verification failed."));
    }
    let tmp = tempfile::NamedTempFile::new_in(dir)?;
    std::io::Write::write_all(&mut tmp.as_file(), &buf)?;
    tmp.persist(dir.join(name))
        .map_err(|e| AppError::Io(e.error))?;
    Ok(())
}
#[tauri::command]
pub async fn download_record_icons(state: tauri::State<'_, AppState>) -> AppResult<Value> {
    let dir = directory(&state.data_dir)?;
    download(dir).await
}
async fn download(dir: PathBuf) -> AppResult<Value> {
    if ACTIVE.swap(true, Ordering::SeqCst) {
        return Err(error("The icon pack is already downloading."));
    }
    let _lock = Release;
    CANCEL.store(false, Ordering::SeqCst);
    DONE.store(0, Ordering::Relaxed);
    fs::create_dir_all(&dir)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| error("Could not connect to RSDW Archive."))?;
    let failures = AtomicUsize::new(0);
    let mut missing = Vec::new();
    for (name, icon) in &PACK.images {
        if read(&dir.join(name), icon).is_some() {
            DONE.fetch_add(1, Ordering::Relaxed);
        } else {
            missing.push((name.to_owned(), icon));
        }
    }
    let client = &client;
    let dir = &dir;
    let failures = &failures;
    stream::iter(missing)
        .for_each_concurrent(6, |(name, icon)| async move {
            for retry in 0..3 {
                if CANCEL.load(Ordering::SeqCst) || failures.load(Ordering::Relaxed) >= 6 {
                    return;
                }
                if fetch(client, dir, &name, icon).await.is_ok() {
                    DONE.fetch_add(1, Ordering::Relaxed);
                    return;
                }
                tokio::time::sleep(std::time::Duration::from_millis(500 * (1 + retry))).await;
            }
            failures.fetch_add(1, Ordering::Relaxed);
        })
        .await;
    if failures.load(Ordering::Relaxed) > 0 {
        return Err(error(
            "Some icons could not be verified. Resume to retry missing files.",
        ));
    }
    Ok(status(DONE.load(Ordering::Relaxed), false))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pack_contains_only_named_images() {
        let data: Value = serde_json::from_str(include_str!("../character-records.json")).unwrap();
        assert_eq!(data["tools"], PACK.revision);
        for (n, i) in &PACK.images {
            assert!(
                n.ends_with(".png")
                    && n.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
            );
            assert!(i.size < 1024 * 1024 && i.blob.len() == 40);
            assert!(!valid(i, b"invalid"));
        }
        for e in data["groups"]
            .as_object()
            .unwrap()
            .values()
            .flat_map(|v| v.as_array().unwrap())
        {
            if let Some(name) = e["icon"].as_str() {
                assert!(PACK.images.contains_key(name))
            }
        }
    }
}
