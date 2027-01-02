use super::*;
use crate::{models::ServerWorldRecord, server_host::server_binary_path};

const SUMS: &str = include_str!("../../loaders/SHA256SUMS.txt");
fn stage(dir: &Path, name: &str, bytes: &[u8]) -> AppResult<PathBuf> {
    use std::io::Write;
    let out = dir.join(name);
    fs::File::create_new(&out)?.write_all(bytes)?;
    let checksum = hex::encode(hash(&out)?);
    if !SUMS
        .lines()
        .any(|line| line.split_once("  ") == Some((&checksum[..], name)))
    {
        return Err(bad("The bundled UE4SS archive failed verification."));
    }
    Ok(out)
}

pub(super) fn bundled(platform: GamePlatform, dir: &Path) -> AppResult<PathBuf> {
    match platform {
        GamePlatform::GamePass => stage(
            dir,
            "UE4SS-4.0.0-GamePass.zip",
            include_bytes!("../../loaders/UE4SS-4.0.0-GamePass.zip"),
        ),
        GamePlatform::Steam | GamePlatform::Epic => stage(
            dir,
            "UE4SS-4.0.0-Steam.zip",
            include_bytes!("../../loaders/UE4SS-4.0.0-Steam.zip"),
        ),
    }
}

pub(super) fn bundled_if_matching_sha(
    platform: GamePlatform,
    expected_sha: &str,
    dir: &Path,
) -> AppResult<PathBuf> {
    let target_name = match platform {
        GamePlatform::GamePass => "UE4SS-4.0.0-GamePass.zip",
        GamePlatform::Steam | GamePlatform::Epic => "UE4SS-4.0.0-Steam.zip",
    };
    let matches = SUMS
        .lines()
        .any(|line| line.split_once("  ") == Some((expected_sha, target_name)));
    if !matches {
        return Err(bad("Bundled copy does not match target SHA-256."));
    }
    bundled(platform, dir)
}

pub(super) fn bundled_server_proxy_if_matching_sha(
    expected_sha: &str,
    dir: &Path,
) -> AppResult<PathBuf> {
    let matches = SUMS
        .lines()
        .any(|line| line.split_once("  ") == Some((expected_sha, "UE4SS-server-version.zip")));
    if !matches {
        return Err(bad("Bundled server proxy does not match target SHA-256."));
    }
    stage(
        dir,
        "UE4SS-server-version.zip",
        include_bytes!("../../loaders/UE4SS-server-version.zip"),
    )
}

pub(super) fn server_package_from_archives(
    dir: &Path,
    base_archive: &Path,
    proxy_archive: Option<&Path>,
) -> AppResult<PathBuf> {
    let dest = dir.join("steam");
    extract(base_archive, &dest)?;
    if let Some(proxy) = proxy_archive {
        let source = package(&dest, "Steam.zip", Loader::Ue4ss, GamePlatform::Steam, true)?;
        let aux = dir.join("proxy");
        extract(proxy, &aux)?;
        // The original client proxy stays in the temporary directory for comparison only.
        fs::copy(aux.join("version.dll"), source.join("version.dll"))?;
        Ok(source)
    } else {
        // Standalone clean server ZIP already containing ue4ss/UE4SS.dll + version.dll
        for item in WalkDir::new(&dest).max_depth(10).into_iter().flatten() {
            if !item.file_type().is_file() {
                continue;
            }
            let rel = key(item.path().strip_prefix(&dest).unwrap());
            if rel == "ue4ss/ue4ss.dll" || rel.ends_with("/ue4ss/ue4ss.dll") {
                let root = item.path().parent().unwrap().parent().unwrap();
                if root.join("version.dll").is_file() {
                    return Ok(root.to_owned());
                }
            }
        }
        Err(bad("Dedicated server UE4SS package must contain ue4ss/UE4SS.dll and version.dll."))
    }
}

pub(super) fn server_package(dir: &Path) -> AppResult<PathBuf> {
    let base = bundled(GamePlatform::Steam, dir)?;
    let proxy = stage(
        dir,
        "UE4SS-server-version.zip",
        include_bytes!("../../loaders/UE4SS-server-version.zip"),
    )?;
    server_package_from_archives(dir, &base, Some(&proxy))
}

pub(crate) fn installation(w: &ServerWorldRecord) -> AppResult<GameInstallation> {
    let root = Path::new(&w.install_dir);
    let binary = server_binary_path(root);
    let mut g = game_detect::build_installation(GamePlatform::Steam, root);
    let dir = Path::new(&g.binaries_dir);
    let expected = if root.join("RSDragonwilds").exists() {
        root.join("RSDragonwilds")
    } else {
        root.to_owned()
    }
    .join("Binaries/Win64");
    if !root.is_absolute()
        || !binary.is_file()
        || dir != expected
        || !dir.is_dir()
        || dir.join("RSDragonwilds-Win64-Shipping.exe").exists()
        || root.join("RSDragonwilds.exe").exists()
    {
        return Err(bad("Choose an installed dedicated server in Host. Its Win64 folder and server executable are required."));
    }
    guard(root.ancestors().last().unwrap(), &binary)?;
    guard(root, &dir.join("ue4ss"))?;
    g.root_path = w.install_dir.clone();
    g.exe_path = binary.to_string_lossy().into_owned();
    Ok(g)
}

#[tauri::command]
pub async fn server_loaders(
    state: State<'_, AppState>,
    world_id: String,
) -> AppResult<Vec<Status>> {
    let (db, data) = (state.db.clone(), state.data_dir.clone());
    tokio::task::spawn_blocking(move || {
        let g = installation(&db.get_server_world(&world_id)?)?;
        [Loader::Ue4ss, Loader::RuneSchema, Loader::SettingsMenu]
            .into_iter()
            .map(|l| inspect_target(&g, l, &db, &data, true))
            .collect()
    })
    .await
    .map_err(|e| bad(e.to_string()))?
}

#[tauri::command]
pub async fn install_server_loader(
    state: State<'_, AppState>,
    world_id: String,
    loader: Loader,
    release: String,
) -> AppResult<Status> {
    let (db, data, servers) = (
        state.db.clone(),
        state.data_dir.clone(),
        state.servers.clone(),
    );
    let world = db.get_server_world(&world_id)?;
    installation(&world)?;
    let work = tempfile::Builder::new()
        .prefix("server-loader-")
        .tempdir_in(&data)?;
    let store = GamePlatform::Steam;
    let (archive, proxy_archive, version) = match loader {
        Loader::Ue4ss if release == "bundled-4.0.0" => (None, None, "4.0.0".to_string()),
        Loader::Ue4ss if release.starts_with("github-ue4ss-server-") => {
            let r = sync_github_ue4ss_release(store, true).await?;
            if r.id != release {
                return Err(bad("The UE4SS release changed. Check GitHub again."));
            }
            let base = download(&r, Loader::Ue4ss, store, work.path()).await?;
            let proxy = if !r.proxy_url.is_empty() {
                let p = match bundled_server_proxy_if_matching_sha(&r.proxy_digest, work.path()) {
                    Ok(local) => local,
                    Err(_) => {
                        let dest = work.path().join("UE4SS-server-version.zip");
                        download_verified_github_file(
                            &r.proxy_url,
                            &r.proxy_digest,
                            &dest,
                            "UE4SS Server Proxy",
                        )
                        .await?
                    }
                };
                Some(p)
            } else {
                None
            };
            (Some(base), proxy, r.version)
        }
        Loader::RuneSchema => {
            let r = github_release(store).await?;
            if r.id != release {
                return Err(bad("The RuneSchema release changed. Check GitHub again."));
            }
            (
                Some(download(&r, loader, store, work.path()).await?),
                None,
                r.version,
            )
        }
        Loader::SettingsMenu => {
            let r = github_release_settings_menu().await?;
            if r.id != release {
                return Err(bad("The Settings Menu release changed. Check GitHub again."));
            }
            (
                Some(download(&r, loader, store, work.path()).await?),
                None,
                r.version,
            )
        }
        _ => return Err(bad("Choose the Sync GitHub or bundled dedicated server package.")),
    };
    tokio::task::spawn_blocking(move || {
        let source = match (loader, archive) {
            (Loader::Ue4ss, Some(base)) => {
                server_package_from_archives(work.path(), &base, proxy_archive.as_deref())?
            }
            (Loader::Ue4ss, None) => server_package(work.path())?,
            (_, Some(file)) => {
                let dir = work.path().join("schema");
                extract(&file, &dir)?;
                let hint = match loader {
                    Loader::SettingsMenu => "SettingsMenu.zip",
                    _ => "RuneSchema-Steam.zip",
                };
                package(&dir, hint, loader, store, true)?
            }
            (_, None) => return Err(bad("Missing server loader archive.")),
        };
        let _guard = servers.exclusive()?;
        let current = db.get_server_world(&world_id)?;
        if current.install_dir != world.install_dir || current.profile_id != world.profile_id {
            return Err(bad("The selected server changed. Reopen the profile."));
        }
        servers.require_stopped(&current)?;
        let g = installation(&current)?;
        apply_target(&g, loader, &source, &version, &db, &data, true)
    })
    .await
    .map_err(|e| bad(e.to_string()))?
}
