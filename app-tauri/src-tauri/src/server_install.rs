//! Additive, profile-local installs. Imported servers own their runtime files,
//! so a client deployment or a later change of client profile cannot move them.
use crate::{
    archive::{self, InstallModRequest},
    models::{ModLane, ModRecord},
    AppError, AppResult,
};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{self, OpenOptions},
    io::Write,
    path::{Component, Path, PathBuf},
};
fn bad(s: impl Into<String>) -> AppError {
    AppError::Config(s.into())
}
pub(crate) fn guard(root: &Path, p: &Path) -> AppResult<()> {
    let mut current = root.to_owned();
    for c in p
        .strip_prefix(root)
        .map_err(|_| bad("Outside the selected server."))?
        .components()
    {
        let Component::Normal(n) = c else {
            return Err(bad("Unsafe server path."));
        };
        let text = n.to_string_lossy();
        if text.contains([':', '\r', '\n']) || text.ends_with(['.', ' ']) {
            return Err(bad("Invalid server filename."));
        }
        current.push(n);
        if let Ok(m) = current.symlink_metadata() {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if m.file_attributes() & 0x400 != 0 {
                    return Err(bad("The destination contains a junction or file link. Choose a private installation."));
                }
            }
            if m.is_symlink() {
                return Err(bad("Linked destination."));
            }
        }
    }
    Ok(())
}
pub(crate) fn hash(p: &Path) -> AppResult<Vec<u8>> {
    let mut digest = Sha256::new();
    std::io::copy(&mut fs::File::open(p)?, &mut digest)?;
    Ok(digest.finalize().to_vec())
}
#[derive(Default)]
pub(crate) struct Added {
    pub(crate) files: Vec<PathBuf>,
    replaced: Vec<(PathBuf, PathBuf)>,
    dirs: Vec<PathBuf>,
    appended: Option<(fs::File, u64)>,
    pub(crate) commit: bool,
}
impl Drop for Added {
    fn drop(&mut self) {
        if self.commit {
            for (_, backup) in self.replaced.iter() {
                if let Ok(meta) = fs::metadata(backup) {
                    let mut perms = meta.permissions();
                    if perms.readonly() {
                        perms.set_readonly(false);
                        let _ = fs::set_permissions(backup, perms);
                    }
                }
                let _ = fs::remove_file(backup);
            }
            return;
        }
        if let Some((file, n)) = self.appended.take() {
            let _ = file.set_len(n);
        }
        for p in self.files.iter().rev() {
            let _ = fs::remove_file(p);
        }
        for (dst, backup) in self.replaced.iter().rev() {
            let _ = fs::rename(backup, dst);
        }
        for p in self.dirs.iter().rev() {
            let _ = fs::remove_dir(p);
        }
    }
}
impl Added {
    fn parents(&mut self, dir: &Path) -> AppResult<()> {
        let missing = dir
            .ancestors()
            .take_while(|p| !p.exists())
            .collect::<Vec<_>>();
        for p in missing.into_iter().rev() {
            fs::create_dir(p)?;
            self.dirs.push(p.to_owned());
        }
        Ok(())
    }
    fn add(&mut self, src: &Path, dst: &Path) -> AppResult<()> {
        let parent = dst.parent().ok_or_else(|| bad("Missing target."))?;
        self.parents(parent)?;
        if dst.try_exists()? {
            if !dst.is_file() {
                return Err(bad(format!(
                    "A folder occupies the target filename {}.",
                    dst.display()
                )));
            }
            let leaf = dst
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "file".into());
            let backup = parent.join(format!(
                ".sync-overwrite-{}-{}-{}",
                std::process::id(),
                self.replaced.len(),
                leaf
            ));
            crate::install_manifest::clear_readonly(dst);
            let _ = fs::remove_file(&backup);
            fs::rename(dst, &backup)?;
            self.replaced.push((dst.to_owned(), backup));
        }
        let mut out = OpenOptions::new().create_new(true).write(true).open(dst)?;
        self.files.push(dst.to_owned());
        std::io::copy(&mut fs::File::open(src)?, &mut out)?;
        out.sync_all()?;
        drop(out);
        if hash(src)? != hash(dst)? {
            return Err(bad("Could not verify the installed file."));
        }
        Ok(())
    }
    fn enable(&mut self, p: &Path, name: &str) -> AppResult<()> {
        let existing = if p.exists() {
            fs::read_to_string(p)?
        } else {
            String::new()
        };
        for line in existing.lines() {
            if let Some((key, flag)) = line.trim_start_matches('\u{feff}').split_once(':') {
                if key.trim().eq_ignore_ascii_case(name) {
                    if flag.trim() == "1" {
                        return Ok(());
                    }
                    return Err(bad(format!(
                        "{name} already has a disabled or conflicting loader entry."
                    )));
                }
            }
        }
        self.parents(p.parent().unwrap())?;
        let mut f = if p.exists() {
            // Windows append-only handles cannot roll a partial update back with set_len.
            // Hold a writer across the database commit so a rollback cannot trim another writer's data.
            let mut opts = OpenOptions::new();
            opts.write(true);
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                opts.share_mode(1);
            }
            let mut f = opts.open(p)?;
            if std::io::Seek::seek(&mut f, std::io::SeekFrom::End(0))? != existing.len() as u64
                || fs::read_to_string(p)? != existing
            {
                return Err(bad("Mod list changed. Retry."));
            }
            self.appended = Some((f.try_clone()?, existing.len() as u64));
            f
        } else {
            let f = OpenOptions::new().write(true).create_new(true).open(p)?;
            self.files.push(p.to_owned());
            f
        };
        let nl = if existing.is_empty() || existing.ends_with('\n') {
            ""
        } else {
            "\r\n"
        };
        write!(f, "{nl}{name} : 1\r\n")?;
        f.sync_all()?;
        Ok(())
    }
}
fn existing_flag(file: &Path, key: &str) -> AppResult<Option<bool>> {
    if !file.try_exists()? { return Ok(None); }
    let mut flag = None;
    for line in fs::read_to_string(file)?.trim_start_matches('\u{feff}').lines() {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case(key) {
                if flag.is_some() { return Err(bad("Duplicate loader rows. Review the loader list.")); }
                flag = Some(crate::server_mods::loader_flag(value.trim()).ok_or_else(|| bad("Unrecognized loader entry."))?);
            }
        }
    }
    Ok(flag)
}

pub(crate) fn empty_tree(root: &Path, dir: &Path) -> AppResult<bool> {
    for entry in walkdir::WalkDir::new(dir).follow_root_links(false) {
        let e = entry.map_err(|e| bad(e.to_string()))?;
        guard(root, e.path())?;
        if !e.file_type().is_dir() { return Ok(false); }
    }
    Ok(true)
}

pub(crate) fn install(root: &Path, m: &ModRecord) -> AppResult<Added> {
    install_at(root,m,None)
}

pub(crate) fn install_at(root:&Path,m:&ModRecord,client:Option<&crate::models::GameInstallation>)->AppResult<Added>{
    let src_buf = archive::unwrap_redundant_mod_dir(Path::new(&m.staging_path), &m.folder_name, m.lane);
    let src = src_buf.as_path();
    let bin = client.map(|i|PathBuf::from(&i.binaries_dir)).unwrap_or_else(||root.join("RSDragonwilds/Binaries/Win64"));
    let ue = bin.join("ue4ss/Mods");
    let rs = ue.join("RuneSchema/mods");
    if m.lane == ModLane::Ue4ssCore && !crate::runtime::compatible(m,client.map(|i|i.platform).unwrap_or(crate::models::GamePlatform::Steam)) {
        return Err(bad("Choose a UE4SS package matching this installation."));
    }
    let name = &m.folder_name;
    if *name != archive::sanitize_folder_name(name) {
        return Err(bad("Invalid runtime mod name."));
    }
    let mut list = None;
    let dest = match m.lane {
        ModLane::Ue4ssMod => {
            list = Some((ue.join("mods.txt"), name.as_str()));
            ue.join(name)
        }
        ModLane::RuneschemaMod => {
            list = Some((rs.join("runeschema.txt"), name.as_str()));
            rs.join(name)
        }
        ModLane::RuneschemaCore => {
            list = Some((ue.join("mods.txt"), "RuneSchema"));
            ue.join("RuneSchema")
        }
        ModLane::VanillaPak => client.map(|i|PathBuf::from(&i.paks_dir)).unwrap_or_else(||root.join("RSDragonwilds/Content/Paks")),
        ModLane::Ue4ssCore if client.is_some() => bin.clone(),
        ModLane::Ue4ssCore => {
            if !src.join("ue4ss/UE4SS.dll").is_file()
                || !src.join("version.dll").is_file()
                || src.join("dwmapi.dll").exists()
            {
                return Err(bad(
                    "Choose a dedicated server UE4SS package with version.dll and ue4ss/UE4SS.dll.",
                ));
            }
            bin.clone()
        }
        ModLane::LooseConfig => return Err(bad(
            "Choose a supported mod type. Loose configuration files require manual review.",
        )),
    };
    guard(root, &dest)?;
    if let Some((p, _)) = &list {
        guard(root, p)?;
    }
    // Preserve an existing loader row (enabled or disabled) when reinstalling over
    // an existing mod folder so the archive's enabled.txt does not override user choice.
    let preserved = if matches!(
        m.lane,
        ModLane::Ue4ssMod | ModLane::RuneschemaMod | ModLane::RuneschemaCore
    ) {
        if let Some((file, key)) = &list {
            existing_flag(file, key)?
        } else { None }
    } else { None };
    let mut plan = vec![];
    let mut seen = BTreeSet::new();
    let mut payload = false;
    let mut pak = false;
    for e in walkdir::WalkDir::new(src) {
        let e = e.map_err(|x| bad(x.to_string()))?;
        if !e.file_type().is_file() {
            continue;
        }
        let rel = e
            .path()
            .strip_prefix(src)
            .map_err(|_| bad("Invalid staged path."))?;
        let leaf = e.file_name().to_string_lossy().to_lowercase();
        if leaf=="id.txt" && crate::mod_identity::read(e.path().parent().unwrap())
            .is_some_and(|k|k.runtime_role.as_deref()==Some(if client.is_some(){"server"}else{"client"})){
            return Err(bad("This package is for a different runtime."));
        }
        if client.is_some() && leaf=="version.dll" {return Err(bad("Choose the client version of UE4SS."))}
        if client.is_none() && (matches!(leaf.as_str(), "dwmapi.dll" | "xinput1_3.dll")
            || rel.components().any(|c| c.as_os_str().eq_ignore_ascii_case("wingdk")))
        {
            return Err(bad("This archive includes client files. Choose the Win64 server edition."));
        }
        let target = match m.lane {
            ModLane::VanillaPak => {
                let ext = rel
                    .extension()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_lowercase();
                if !matches!(ext.as_str(), "pak" | "utoc" | "ucas" | "sig") {
                    continue;
                }
                pak |= ext == "pak";
                let lane = if m.tags.iter().any(|s| s == "LogicMods")
                    || rel
                        .components()
                        .any(|c| c.as_os_str().eq_ignore_ascii_case("LogicMods"))
                {
                    "LogicMods"
                } else {
                    "~mods"
                };
                dest.join(lane).join(e.file_name())
            }
            ModLane::Ue4ssCore => {
                let path = rel.to_string_lossy().replace('\\', "/").to_lowercase();
                if client.is_some() && (path=="ue4ss/mods/mods.txt" && dest.join(rel).exists()) {continue}
                if path.starts_with("ue4ss/mods/runeschema/mods/") {
                    continue;
                }
                if !rel
                    .components()
                    .next()
                    .is_some_and(|c| c.as_os_str().eq_ignore_ascii_case("ue4ss"))
                    && !(client.is_some() && matches!(leaf.as_str(),"dwmapi.dll"|"xinput1_3.dll"|"ue4ss.dll"))
                    && !matches!(leaf.as_str(), "version.dll" | "license-jonesing4space.txt")
                {
                    continue;
                }
                dest.join(rel)
            }
            ModLane::RuneschemaCore if rel.components().next().is_some_and(|part|part.as_os_str().eq_ignore_ascii_case("mods")) => continue,
            _ if preserved == Some(false) && rel.components().count() == 1 && leaf == "enabled.txt" => dest.join("enabled.txt.sync-off"),
            _ => dest.join(rel),
        };
        guard(root, &target)?;
        if !seen.insert(target.to_string_lossy().to_lowercase()) {
            return Err(bad(format!(
                "Duplicate file inside archive: {}. Existing files were kept.",
                target.display()
            )));
        }
        if target.is_dir() {
            return Err(bad(format!(
                "A folder already exists at file path {}. Existing files were kept.",
                target.display()
            )));
        }
        // Never overwrite existing user-edited config files on direct reinstall (MO2/Vortex safe-config rule)
        if matches!(m.lane, ModLane::Ue4ssMod | ModLane::RuneschemaMod)
            && target.is_file()
            && crate::install_manifest::is_protected_user_config(&leaf)
            && !matches!(leaf.as_str(), "enabled.txt" | "enabled.txt.sync-off")
        {
            continue;
        }
        if !matches!(
            leaf.as_str(),
            "id.txt"
                | "dragonwilds-sync.json"
                | "dragonwilds-sync.schema.json"
                | "readme.md"
                | "license-jonesing4space.txt"
                | ".sync-file-manifest.json"
        ) {
            payload = true
        }
        plan.push((e.into_path(), target));
    }
    if !payload || m.lane == ModLane::VanillaPak && !pak {
        return Err(bad(
            "No installable runtime files found for this mod type.",
        ));
    }
    let mut added = Added::default();
    let mut owned_manifest: std::collections::BTreeMap<String, String> =
        std::collections::BTreeMap::new();
    for (from, to) in plan {
        added.add(&from, &to)?;
        if matches!(m.lane, ModLane::Ue4ssMod | ModLane::RuneschemaMod) {
            if let Ok(rel_to_mod) = to.strip_prefix(&dest) {
                let leaf_l = to
                    .file_name()
                    .map(|s| s.to_string_lossy().to_ascii_lowercase())
                    .unwrap_or_default();
                if !crate::install_manifest::is_protected_user_config(&leaf_l) {
                    if let Ok(digest) = hash(&to) {
                        owned_manifest.insert(
                            crate::install_manifest::normalize_rel(rel_to_mod),
                            hex::encode(digest),
                        );
                    }
                }
            }
        }
    }
    if matches!(m.lane, ModLane::Ue4ssMod | ModLane::RuneschemaMod) && !owned_manifest.is_empty() {
        let mf_dest = dest.join(crate::install_manifest::MANIFEST_FILENAME);
        if guard(root, &mf_dest).is_ok() {
            if let Ok(tmp_mf) = crate::install_manifest::write_manifest_temp_with_existing(
                dest.parent().unwrap_or(root),
                &dest,
                owned_manifest,
            ) {
                let _ = added.add(&tmp_mf, &mf_dest);
                let _ = fs::remove_file(&tmp_mf);
            }
        }
    }
    if let Some((p, key)) = list {
        if preserved.is_none() { added.enable(&p, key)? }
    }
    Ok(added)
}

#[tauri::command]
pub async fn install_server_mod(
    app: tauri::AppHandle, scan_saves: Option<bool>,
    state: tauri::State<'_, crate::AppState>,
    request: InstallModRequest,
    world_id: String,
    include_client: bool,
    update_path: Option<String>,
    expected_dir: Option<String>,
    source: Option<crate::mod_updates::Source>,
) -> AppResult<String> {
    if let Some(origin) = source { origin.validate(&request)?; }
    let db = state.db.clone();
    let servers = state.servers.clone();
    let root = PathBuf::from(state.get_settings()?.staging_dir);
    let data = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let _lock = servers.exclusive()?;
        let w = db.get_server_world(&world_id)?;
        servers.require_stopped(&w)?;
        if expected_dir.is_some_and(|dir| dir != w.install_dir) {
            return Err(bad("The server folder changed. Reopen the profile."));
        }
        if !w.mods_enabled && update_path.is_none() {
            return Err(bad("Enable Launch with mods in Host settings first."));
        }
        let target = Path::new(&w.install_dir);
        if !crate::server_host::server_binary_path(target).is_file() {
            return Err(bad("Install the server via SteamCMD first."));
        }
        let tmp = root.join("tmp_extract").join(
            uuid::Uuid::parse_str(&request.session_id)
                .map_err(|_| bad("Invalid inspection session."))?
                .to_string(),
        );
        let content = Path::new(&request.content_root);
        if tmp != Path::new(&request.temp_extract_dir) || !tmp.is_dir() {
            return Err(bad("Reopen this archive before installing."));
        }
        guard(&root, &tmp)?;
        guard(&tmp, content)?;
        if let Some(cfg) = &request.fomod_config {
            guard(&tmp, Path::new(&cfg.fomod_root))?
        }
        if include_client {
            let id = request
                .profile_id
                .as_ref()
                .ok_or_else(|| bad("Select a client profile first."))?;
            if db.get_profile(id)?.is_server_profile {
                return Err(bad("Select a client profile to install on both."));
            }
        }
        let doc = crate::save_manifest::find(content, &tmp)?;
        let work = tempfile::tempdir_in(&root)?;
        let mut req = request.clone();
        req.is_master = false;
        let mut record = archive::prepare_install(&req, work.path())?;
        let staged = PathBuf::from(&record.staging_path);
        for dir in [content, &tmp, &staged] {
            if let Some(info) = crate::mod_identity::read(dir) {
                match info.runtime_role.as_deref() {
                    Some("client") => return Err(bad("ID.txt marks this as client only.")),
                    Some("server") if include_client => {
                        return Err(bad(
                            "ID.txt marks this as server only. Uncheck the client option.",
                        ))
                    }
                    _ => {}
                }
            }
        }
        if archive::detect_ue4ss_variant_and_sigs(
            &staged,
            record.archive_name.as_deref().unwrap_or(""),
        )
        .0
        .as_deref()
            == Some("wingdk")
        {
            return Err(bad(
                "WinGDK packages cannot be installed on a Windows dedicated server.",
            ));
        }
        if record.lane == ModLane::VanillaPak
            && content.strip_prefix(&tmp).ok().is_some_and(|p| {
                p.components()
                    .any(|c| c.as_os_str().eq_ignore_ascii_case("LogicMods"))
            })
        {
            record.tags.push("LogicMods".into());
        }
        if include_client && record.lane == ModLane::Ue4ssCore {
            return Err(bad(
                "Install the server version of UE4SS separately from the client version.",
            ));
        }
        let ue = target.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods");
        if let Some(path) = update_path {
            if include_client {
                return Err(bad("Update the server copy separately."));
            }
            if let Some(doc) = &doc {
                crate::save_manifest::remember(&data, doc)?;
            }
            crate::server_mods::update_download(&db, &w, &path, &record, source)?;
            crate::installed::remember_source(&db, &ue, &record, Some(Path::new(&path)), source);
            let lane_label = match record.lane {
                ModLane::Ue4ssMod => "UE4SS",
                ModLane::RuneschemaMod => "RuneSchema",
                ModLane::VanillaPak => "PAK",
                _ => "Mod",
            };
            let _ = crate::install_manifest::record_install_manifest(
                &data,
                target,
                Path::new(&path),
                &record.name,
                &record.folder_name,
                lane_label,
                Some(record.version.as_str()).filter(|v| !v.is_empty()),
                request.archive_name.as_deref(),
                source.map(|s| s.project).or(request.nexus_mod_id),
                source.and_then(|s| s.file).or(request.nexus_file_id),
                Some(&request.session_id),
                &[],
                Some(Path::new(&path)),
            );
            if let Some(id) = record.nexus_mod_id {
                let _ = db.record_nexus_download(id, record.nexus_file_id);
            }
            if scan_saves==Some(true){
                crate::fingerprint::save_trace::run(&app,&data,&record,&format!("Server|{world_id}|{}",w.name),doc.as_ref());
            }
            let _ = fs::remove_dir_all(tmp);
            return Ok(w.name);
        }
        let mut files = install(target, &record)?;
        if let Some(doc) = &doc {
            crate::save_manifest::remember(&data, doc)?;
        }
        if include_client {
            let dest = root.join("mods").join(&record.id);
            fs::create_dir_all(dest.parent().unwrap())?;
            fs::rename(&staged, &dest)?;
            record.staging_path = dest.to_string_lossy().to_string();
            if let Err(e) = db.insert_sourced_mod(&record, req.profile_id.as_deref(), source.as_ref()) {
                let _ = db.delete_mod(&record.id);
                let _ = fs::rename(dest, &staged);
                return Err(e);
            }
        }
        files.commit = true;
        for pak in files.files.iter().filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("pak"))) {
            crate::installed::remember_source(&db, &ue, &record, Some(pak), source);
        }
        crate::installed::remember_source(&db, &ue, &record, None, source);
        // Record server install bundle membership (uniform with client install_direct)
        let server_installed_path = match record.lane {
            ModLane::Ue4ssMod => Some(ue.join(&record.folder_name)),
            ModLane::RuneschemaMod => Some(ue.join("RuneSchema/mods").join(&record.folder_name)),
            ModLane::VanillaPak => files
                .files
                .iter()
                .find(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("pak")))
                .cloned(),
            _ => None,
        };
        if let Some(rp) = server_installed_path.as_deref() {
            let lane_label = match record.lane {
                ModLane::Ue4ssMod => "UE4SS",
                ModLane::RuneschemaMod => "RuneSchema",
                ModLane::VanillaPak => "PAK",
                _ => "Mod",
            };
            let extra_files: Vec<String> = files
                .files
                .iter()
                .filter(|p| !p.starts_with(rp) && *p != rp)
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            let bundle_name = request
                .archive_name
                .as_deref()
                .map(|a| {
                    a.trim_end_matches(".zip")
                        .trim_end_matches(".7z")
                        .trim_end_matches(".rar")
                })
                .filter(|s| !s.is_empty())
                .unwrap_or(&record.name);
            if rp.is_dir() {
                let _ = crate::install_manifest::stamp_manifest_bundle(
                    rp,
                    &request.session_id,
                    bundle_name,
                    lane_label,
                    &extra_files,
                );
            }
            let _ = crate::install_manifest::record_install_manifest(
                &data,
                target,
                rp,
                &record.name,
                &record.folder_name,
                lane_label,
                Some(record.version.as_str()).filter(|v| !v.is_empty()),
                request.archive_name.as_deref(),
                source.map(|s| s.project).or(request.nexus_mod_id),
                source.and_then(|s| s.file).or(request.nexus_file_id),
                Some(&request.session_id),
                &extra_files,
                None,
            );
            let _ = crate::install_manifest::record_bundle_member(
                &data,
                &request.session_id,
                bundle_name,
                request.archive_name.as_deref(),
                source.map(|s| s.project).or(request.nexus_mod_id),
                source.and_then(|s| s.file).or(request.nexus_file_id),
                crate::install_manifest::BundleMember {
                    lane: lane_label.to_string(),
                    name: record.name.clone(),
                    folder_name: record.folder_name.clone(),
                    path: rp.to_string_lossy().into_owned(),
                    managed_id: None,
                    extra_files,
                },
            );
        }
        if let Some(id) = record.nexus_mod_id {
            let _ = db.record_nexus_download(id, record.nexus_file_id);
        }
        if scan_saves==Some(true){
            crate::fingerprint::save_trace::run(&app,&data,&record,&format!("Server|{world_id}|{}",w.name),doc.as_ref());
        }
        if !request.keep_extract {
            let _ = fs::remove_dir_all(tmp);
        }
        Ok(w.name)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(lane: ModLane, dir: &Path) -> ModRecord {
        ModRecord {
            id: "m".into(),
            name: "CampKit".into(),
            folder_name: "CampKit".into(),
            version: "1".into(),
            author: "x".into(),
            lane,
            is_master: false,
            staging_path: dir.to_string_lossy().into(),
            archive_name: None,
            nexus_mod_id: None,
            nexus_file_id: None,
            nexus_url: None,
            endorse_status: crate::models::EndorseStatus::Unknown,
            launched_with_mod: false,
            fomod_choices_json: None,
            tags: vec![],
            installed_at: "".into(),
        }
    }
    #[test]
    fn installs_separately_and_preserves_legacy_loader() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path();
        let dir = p.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods");
        fs::create_dir_all(&dir).unwrap();
        let list = dir.join("mods.txt");
        fs::write(&list, "; custom\r\nOldMod : 1\r\n").unwrap();
        let src = p.join("stage");
        fs::create_dir_all(src.join("Scripts")).unwrap();
        fs::write(src.join("Scripts/main.lua"), "-- dummy").unwrap();
        let m = fixture(ModLane::Ue4ssMod, &src);
        {
            let _incomplete = install(p, &m).unwrap();
        }
        assert!(!dir.join("CampKit").exists());
        assert_eq!(
            fs::read_to_string(&list).unwrap(),
            "; custom\r\nOldMod : 1\r\n"
        );
        let mut ok = install(p, &m).unwrap();
        ok.commit = true;
        drop(ok);
        // Uncommitted overwrite must roll back cleanly to the previous file contents.
        fs::write(src.join("Scripts/main.lua"), "-- v2-uncommitted").unwrap();
        {
            let _rollback = install(p, &m).unwrap();
        }
        assert_eq!(
            fs::read_to_string(dir.join("CampKit/Scripts/main.lua")).unwrap(),
            "-- dummy"
        );
        // Committed overwrite cleanly replaces existing files and leaves no temp backups.
        fs::write(src.join("Scripts/main.lua"), "-- v2").unwrap();
        let mut overwrite = install(p, &m).unwrap();
        overwrite.commit = true;
        drop(overwrite);
        assert_eq!(
            fs::read_to_string(dir.join("CampKit/Scripts/main.lua")).unwrap(),
            "-- v2"
        );
        assert!(fs::read_dir(dir.join("CampKit/Scripts"))
            .unwrap()
            .filter_map(Result::ok)
            .all(|e| !e.file_name().to_string_lossy().starts_with(".sync-overwrite-")));
        let db = crate::db::Database::open_in_memory().unwrap();
        let world = db.create_server_world("Test", p.to_str().unwrap(), None, 7777, 8, "").unwrap();
        let mut staged = fixture(ModLane::Ue4ssMod, &src);
        staged.folder_name = "Staged".into();
        db.insert_mod(&staged, Some(&world.profile_id)).unwrap();
        crate::server_host::deploy_mods_to_server(&db, &world).unwrap();
        let s = fs::read_to_string(list).unwrap();
        assert!(s.contains("CampKit : 1") && s.contains("OldMod : 1") && s.contains("Staged : 1"));
        assert_eq!(
            fs::read_to_string(dir.join("CampKit/Scripts/main.lua")).unwrap(),
            "-- v2"
        );
    }
    #[test]
    fn blocks_client_only_and_handles_runeschema_and_paks() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path();
        let stage = p.join("stage");
        fs::create_dir_all(&stage).unwrap();
        fs::write(stage.join("ID.txt"), "ModID: CampKit\nRuntimeRole: client").unwrap();
        fs::write(stage.join("data.json"), "{}").unwrap();
        let m = fixture(ModLane::RuneschemaMod, &stage);
        assert!(install(p, &m).is_err());
        fs::write(stage.join("ID.txt"), "ModID: CampKit\nRuntimeRole: both").unwrap();
        let mut ok = install(p, &m).unwrap();
        ok.commit = true;
        assert!(p
            .join("RSDragonwilds/Binaries/Win64/ue4ss/Mods/RuneSchema/mods/CampKit/data.json")
            .is_file());
        fs::write(stage.join("kit.pak"), "pak").unwrap();
        fs::write(stage.join("kit.utoc"), "toc").unwrap();
        let mut result = install(p, &fixture(ModLane::VanillaPak, &stage)).unwrap();
        result.commit = true;
        drop(result);
        assert!(p
            .join("RSDragonwilds/Content/Paks/~mods/kit.utoc")
            .is_file());
        assert!(!p
            .join("RSDragonwilds/Content/Paks/~mods/data.json")
            .exists());
        // Overwriting existing PAKs in ~mods must succeed cleanly.
        fs::write(stage.join("kit.pak"), "pak-v2").unwrap();
        let mut pak_overwrite = install(p, &fixture(ModLane::VanillaPak, &stage)).unwrap();
        pak_overwrite.commit = true;
        drop(pak_overwrite);
        assert_eq!(
            fs::read_to_string(p.join("RSDragonwilds/Content/Paks/~mods/kit.pak")).unwrap(),
            "pak-v2"
        );
    }
}
