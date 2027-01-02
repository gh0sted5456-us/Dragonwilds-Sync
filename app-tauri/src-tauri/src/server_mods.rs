//! Profile-local operations. Only use paths from a fresh inventory while the server is stopped.
use crate::{
    archive,
    db::Database,
    deployer,
    models::{ModLane, ModRecord, ServerWorldRecord},
    profile_scan,
    server_install::{guard, hash, install},
    AppError, AppResult,
};

use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};
fn bad(s: impl Into<String>) -> AppError {
    AppError::Config(s.into())
}

pub fn loader_flag(s: &str) -> Option<bool> {
    let v = s.trim_start();
    match v.chars().next()? {
        '0' | '1' if v.len() == 1 || v[1..].starts_with([' ', '\t', ';', '#', '/']) => {
            Some(v.starts_with('1'))
        }
        _ => None,
    }
}
pub(crate) fn loader(text: &str, key: &str, state: Option<bool>, schema:bool) -> AppResult<String> {
    let mut result = String::new();
    let mut found = false;
    if text.starts_with('\u{feff}') {
        result.push('\u{feff}')
    }
    for line in text.trim_start_matches('\u{feff}').split_inclusive('\n') {
        if let Some((name, flag)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case(key) {
                found = true;
                if let Some(on) = state {
                    if loader_flag(flag.trim_end()).is_none() {
                        return Err(bad(
                            "The loader entry has an unknown format. Check the loader list.",
                        ));
                    }
                    let pos = line.len() - flag.trim_start().len();
                    result.push_str(&line[..pos]);
                    result.push(if on { '1' } else { '0' });
                    let tail=&line[pos+1..];
                    if schema && !tail.trim().is_empty() {
                        // RuneSchema compares the whole trimmed value with "0".
                        let nl=if line.ends_with("\r\n") {"\r\n"} else {"\n"};
                        result.push_str(nl);
                        if !tail.trim_start().starts_with([';','#']) {result.push_str("; ");}
                        result.push_str(tail.trim_start());
                    } else {
                        result.push_str(tail);
                    }
                }
                continue;
            }
        }
        result.push_str(line)
    }
    if let Some(on) = state.filter(|_| !found) {
        let nl = if text.contains("\r\n") || !text.contains('\n') {
            "\r\n"
        } else {
            "\n"
        };
        if !result.is_empty() && !result.ends_with('\n') {
            result.push_str(nl)
        }
        result.push_str(&format!("{key} : {}{nl}", on as u8));
    }
    Ok(result)
}

pub(crate) fn rename_loader_entry(
    text: &str,
    old_key: &str,
    new_key: &str,
    schema: bool,
) -> AppResult<String> {
    if old_key.eq_ignore_ascii_case(new_key) {
        return Ok(text.to_owned());
    }
    let mut result = String::new();
    let mut renamed = false;
    if text.starts_with('\u{feff}') {
        result.push('\u{feff}');
    }
    let nl = if text.contains("\r\n") || !text.contains('\n') {
        "\r\n"
    } else {
        "\n"
    };
    for line in text.trim_start_matches('\u{feff}').split_inclusive('\n') {
        if let Some((name, flag)) = line.split_once(':') {
            let trimmed_name = name.trim();
            if trimmed_name.eq_ignore_ascii_case(old_key) {
                if let Some(on) = loader_flag(flag.trim_end()) {
                    renamed = true;
                    let line_nl = if line.ends_with("\r\n") {
                        "\r\n"
                    } else if line.ends_with('\n') {
                        "\n"
                    } else {
                        ""
                    };
                    if schema {
                        result.push_str(&format!("{new_key} : {}{line_nl}", on as u8));
                    } else {
                        let tail = flag.trim_start();
                        let after_flag = if tail.len() > 1 { &tail[1..] } else { "" };
                        let has_nl = after_flag.ends_with('\n');
                        result.push_str(&format!(
                            "{new_key} : {}{}{}",
                            on as u8,
                            after_flag,
                            if has_nl { "" } else { line_nl }
                        ));
                    }
                    continue;
                }
            } else if trimmed_name.eq_ignore_ascii_case(new_key) {
                // Avoid duplicate entry when renaming onto a stale line
                continue;
            }
        }
        result.push_str(line);
    }
    if !renamed && !text.is_empty() && !result.ends_with('\n') {
        result.push_str(nl);
    }
    Ok(result)
}

fn is_protected_config_leaf(leaf: &str) -> bool {
    matches!(leaf, "enabled.txt" | "enabled.txt.sync-off")
        || leaf.ends_with(".ini")
        || leaf.starts_with(".sync-thumb.")
        || matches!(
            leaf,
            "config.lua"
                | "config.json"
                | "settings.json"
                | "settings.lua"
                | "config.toml"
        )
}

// A short-lived same-volume transaction. Never open existing files for writing
// (they may be hard-linked to the user's staging directory).
struct Change {
    tmp: Option<tempfile::TempDir>,
    moved: Vec<(PathBuf, PathBuf)>,
    added: Vec<PathBuf>,
    link: Option<(PathBuf, PathBuf)>,
    done: bool,
}
impl Change {
    fn new(root: &Path) -> AppResult<Self> {
        Ok(Self {
            tmp: Some(
                tempfile::Builder::new()
                    .prefix(".sync-op-")
                    .tempdir_in(root)?,
            ),
            moved: vec![],
            added: vec![],
            link: None,
            done: false,
        })
    }
    fn work(&self) -> &Path {
        self.tmp.as_ref().unwrap().path()
    }
    fn take(&mut self, p: &Path) -> AppResult<()> {
        let parked = self.work().join(format!("saved-{}", self.moved.len()));
        self.move_to(p, &parked)
    }
    fn move_to(&mut self, p: &Path, dst: &Path) -> AppResult<()> {
        if dst.try_exists()? {
            return Err(bad(format!("Already exists: {}", dst.display())));
        }
        crate::install_manifest::clear_readonly(p);
        fs::rename(p, dst)?;
        self.moved.push((p.to_owned(), dst.to_owned()));
        Ok(())
    }
    fn copy(&mut self, src: &Path, dst: &Path) -> AppResult<()> {
        if dst.try_exists()? {
            if !dst.is_file() {
                return Err(bad("A folder occupies the target filename."));
            }
            self.take(dst)?
        }
        fs::create_dir_all(dst.parent().unwrap())?;
        let mut out = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(dst)?;
        self.added.push(dst.to_owned());
        std::io::copy(&mut fs::File::open(src)?, &mut out)?;
        out.sync_all()?;
        drop(out);
        if hash(src)? != hash(dst)? {
            return Err(bad("Could not verify server files."));
        }
        Ok(())
    }
}
impl Drop for Change {
    fn drop(&mut self) {
        if self.done {
            return;
        }
        let mut failed = false;
        for p in self.added.iter().rev() {
            failed |= fs::remove_file(p).is_err()
        }
        for (p, dst) in self.moved.iter().rev() {
            if let Some(parent) = p.parent() {
                let _ = fs::create_dir_all(parent);
            }
            failed |= fs::rename(dst, p).is_err()
        }
        if let Some((link, source)) = &self.link {
            if link.is_dir() && !deployer::is_dir_link(link) {
                failed |= fs::remove_dir_all(link).is_err()
            } else if deployer::is_dir_link(link) {
                failed |= deployer::remove_dir_link(link).is_err()
            }
            failed |= deployer::create_dir_link(source, link).is_err()
        }
        if failed {
            if let Some(tmp) = self.tmp.take() {
                let _ = tmp.keep();
            }
        }
    }
}

fn pak_base(name: &str) -> String {
    let name = name.to_ascii_lowercase();
    let name = name.strip_suffix(".disabled").unwrap_or(&name);
    let name = name.strip_suffix(".pak").unwrap_or(name);
    let name = if name.as_bytes().get(3) == Some(&b'_')
        && name.as_bytes()[..3].iter().all(u8::is_ascii_digit)
    {
        &name[4..]
    } else {
        name
    };
    name.strip_suffix("_p").unwrap_or(name).to_owned()
}
fn pak_paths(path: &Path) -> Vec<PathBuf> {
    let s = path.to_string_lossy();
    let lower = s.to_ascii_lowercase();
    let off = lower.ends_with(".disabled");
    let trimmed = if off {
        &s[..s.len() - ".disabled".len()]
    } else {
        s.as_ref()
    };
    let lower_trimmed = trimmed.to_ascii_lowercase();
    let stem = [".pak", ".utoc", ".ucas", ".sig"]
        .iter()
        .find_map(|ext| lower_trimmed.ends_with(ext).then(|| &trimmed[..trimmed.len() - ext.len()]))
        .unwrap_or(trimmed);
    ["pak", "utoc", "ucas", "sig"]
        .iter()
        .map(|ext| {
            PathBuf::from(format!(
                "{stem}.{ext}{}",
                if off { ".disabled" } else { "" }
            ))
        })
        .collect()
}
fn pak_switch(path: &Path, on: bool) -> PathBuf {
    if on {
        path.with_extension("")
    } else {
        PathBuf::from(format!("{}.disabled", path.display()))
    }
}
fn key(lane: &str, file: &str) -> String {
    if lane == "PAK" {
        format!("pak:{}", pak_base(file))
    } else {
        format!("{lane}:{}", file.to_lowercase())
    }
}
fn ownership(w: &ServerWorldRecord) -> String {
    format!("server-local:{}", w.id)
}
pub fn local(db: &Database, w: &ServerWorldRecord) -> AppResult<BTreeSet<String>> {
    Ok(serde_json::from_str(
        &db.get_setting(&ownership(w))?
            .unwrap_or_else(|| "[]".into()),
    )?)
}
pub fn local_mod(set: &BTreeSet<String>, m: &ModRecord) -> bool {
    match m.lane {
        ModLane::Ue4ssMod => set.contains(&key("UE4SS", &m.folder_name)),
        ModLane::RuneschemaMod => set.contains(&key("RuneSchema", &m.folder_name)),
        ModLane::RuneschemaCore => set.contains(&key("UE4SS", "RuneSchema")),
        _ => false,
    }
}
pub fn local_pak(set: &BTreeSet<String>, file: &str) -> bool {
    let p = Path::new(file).with_extension("pak");
    set.contains(&key("PAK", &p.to_string_lossy()))
}

fn safe_tree(root: &Path, dir: &Path) -> AppResult<()> {
    for e in walkdir::WalkDir::new(dir).follow_root_links(false) {
        guard(root, e.map_err(|e| bad(e.to_string()))?.path())?
    }
    Ok(())
}
fn control(root: &Path, p: &Path, lane: &str, on: Option<bool>, tx: &mut Change) -> AppResult<()> {
    let name = if p.is_file() {
        p.file_stem()
    } else {
        p.file_name()
    }
    .unwrap()
    .to_string_lossy();
    if name.trim() != name || name.starts_with(['#', ';']) {
        return Err(bad("Invalid loader name."));
    }
    let list = p.parent().unwrap().join(if lane == "UE4SS" {
        "mods.txt"
    } else {
        "runeschema.txt"
    });
    guard(root, &list)?;
    let old = if list.try_exists()? {
        fs::read_to_string(&list)?
    } else {
        String::new()
    };
    let new = loader(&old, &name, on, lane=="RuneSchema")?;
    if new != old {
        let src = tx.work().join("new-list");
        fs::write(&src, new)?;
        tx.copy(&src, &list)?
    }
    if let Some(on) = on.filter(|_| p.is_dir()) {
        let marker = p.join("enabled.txt");
        let held = p.join("enabled.txt.sync-off");
        guard(root, &marker)?;
        guard(root, &held)?;
        if !on && marker.is_file() {
            if held.is_file() {tx.take(&marker)?} else {tx.move_to(&marker, &held)?}
        }
        if on && held.is_file() && !marker.is_file() {
            tx.move_to(&held, &marker)?
        }
    }
    Ok(())
}
fn update(root: &Path, p: &Path, lane: &str, zip: &Path, tx: &mut Change) -> AppResult<()> {
    let name = p.file_name().unwrap().to_string_lossy();
    let tmp = tx.work().join("extract");
    let info = archive::inspect_archive(zip, &tmp, None, None, None, None, None)?;
    if info.has_fomod
        || info.detected_store_variant.as_deref() == Some("wingdk")
        || info
            .identity
            .as_ref()
            .and_then(|i| i.runtime_role.as_deref())
            == Some("client")
    {
        return Err(bad(
            "Choose a single, ready-to-install Win64 server mod archive.",
        ));
    }
    let pak = matches!(lane, "PAK" | "LogicMods");
    let expected = match lane {
        "UE4SS" => ModLane::Ue4ssMod,
        "RuneSchema" => ModLane::RuneschemaMod,
        _ => ModLane::VanillaPak,
    };
    if info.suggested_lane != expected {
        return Err(bad("That archive is for another mod type."));
    }
    let content = Path::new(&info.content_root);
    guard(&tmp, content)?;
    safe_tree(&tmp, content)?;
    if lane == "RuneSchema" && p.is_file() {
        let source = content.join(name.as_ref());
        guard(content, &source)?;
        if !source.is_file()
            || walkdir::WalkDir::new(content)
                .into_iter()
                .flatten()
                .filter(|e| {
                    e.file_type().is_file()
                        && e.path().extension().is_some_and(|ext| {
                            ext.eq_ignore_ascii_case("json") || ext.eq_ignore_ascii_case("jsonc")
                        })
                })
                .count()
                != 1
        {
            return Err(bad("Choose a single RuneSchema file with the same name."));
        }
        return tx.copy(&source, p);
    }
    if !pak {
        let old = crate::mod_identity::read_declared_id(p);
        let new = info.identity.as_ref().and_then(|b| {
            matches!(
                b.source_kind.as_deref(),
                Some("id_txt" | "sync_manifest" | "mod_json" | "builtin")
            )
            .then(|| b.mod_id.clone())
            .filter(|id| !id.is_empty())
        });
        let same = match (&old, &new) {
            (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
            _ => info.suggested_folder_name.eq_ignore_ascii_case(&name),
        };
        if !same {
            return Err(bad(
                "ID.txt or the mod folder does not match this installation.",
            ));
        }
    }
    let req = archive::InstallModRequest {
        session_id: info.session_id,
        temp_extract_dir: info.temp_extract_dir,
        content_root: info.content_root,
        name: info.suggested_name,
        folder_name: if pak {
            info.suggested_folder_name
        } else {
            name.to_string()
        },
        version: info.version,
        author: info.author,
        lane: expected,
        is_master: false,
        archive_name: Some(info.archive_name),
        nexus_mod_id: None,
        nexus_file_id: None,
        profile_id: None,
        fomod_config: None,
        fomod_selection: None,
        store_variant: None,
        keep_extract: false,
    };
    let m = archive::prepare_install(&req, tx.work())?;
    let _ = apply_update(root, p, lane, &m, tx, None, false)?;
    Ok(())
}
fn apply_update(
    root: &Path,
    p: &Path,
    lane: &str,
    m: &ModRecord,
    tx: &mut Change,
    client: Option<&crate::models::GameInstallation>,
    allow_mismatch: bool,
) -> AppResult<PathBuf> {
    let name = p.file_name().unwrap().to_string_lossy();
    let pak = matches!(lane, "PAK" | "LogicMods");
    if !pak {
        let expected = if lane == "UE4SS" {
            ModLane::Ue4ssMod
        } else {
            ModLane::RuneschemaMod
        };
        let src = Path::new(&m.staging_path);
        let old_id = crate::mod_identity::read_declared_id(p);
        let new_id = crate::mod_identity::read_declared_id(src);
        if lane == "RuneSchema" && p.is_file() && m.lane == expected {
            let entries = fs::read_dir(src)?.collect::<Result<Vec<_>, _>>()?;
            if entries.len() != 1 || entries[0].file_name() != p.file_name().unwrap()
                || !entries[0].file_type()?.is_file() {
                return Err(bad("Choose an archive containing just the matching RuneSchema JSON file."));
            }
            tx.copy(&entries[0].path(), p)?;
            return Ok(p.to_path_buf());
        }
        let same = match (&old_id, &new_id) {
            (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
            _ => m.folder_name.eq_ignore_ascii_case(&name)
                || m.folder_name.eq_ignore_ascii_case(&archive::sanitize_folder_name(&name))
                || m.name.eq_ignore_ascii_case(&name),
        };
        if !p.is_dir() || m.lane != expected || (!same && !allow_mismatch) {
            return Err(bad(
                "Select the same runtime folder and type. Check ID.txt and the archive layout.",
            ));
        }
    } else if m.lane != ModLane::VanillaPak {
        return Err(bad("Choose a PAK update."));
    }
    let test = tx.work().join("v");
    fs::create_dir(&test)?;
    // Validate against the correct runtime without touching the live loader lists.
    let mut checked = if let Some(inst) = client {
        let mut sandbox = inst.clone();
        sandbox.binaries_dir = test.join("RSDragonwilds/Binaries/Win64").to_string_lossy().into_owned();
        sandbox.paks_dir = test.join("RSDragonwilds/Content/Paks").to_string_lossy().into_owned();
        crate::server_install::install_at(&test, m, Some(&sandbox))?
    } else {
        install(&test, m)?
    };
    checked.commit = true;
    drop(checked);
    if pak {
        let rows = profile_scan::inventory(&test)?;
        let matching_rows: Vec<_> = rows
            .iter()
            .filter(|r| client.is_none() || r["lane"] == lane)
            .collect();
        if matching_rows.is_empty() {
            return Err(bad("No matching PAK files found in this update."));
        }
        let target_base = pak_base(&name);
        let primary_row = matching_rows
            .iter()
            .copied()
            .find(|r| {
                r["path"]
                    .as_str()
                    .and_then(|s| Path::new(s).file_name())
                    .is_some_and(|n| pak_base(&n.to_string_lossy()) == target_base)
            })
            .or_else(|| (matching_rows.len() == 1 && allow_mismatch).then_some(matching_rows[0]))
            .ok_or_else(|| bad("PAK names do not match."))?;
        let src_primary = Path::new(primary_row["path"].as_str().unwrap());
        let src_primary_name = src_primary.file_name().unwrap().to_string_lossy();
        let was_disabled = name.to_ascii_lowercase().ends_with(".disabled");
        let parent_dir = p.parent().ok_or_else(|| bad("Invalid PAK directory."))?;
        let renaming_pak = pak_base(&src_primary_name) != target_base;
        let final_primary = if renaming_pak {
            let dest_name = if was_disabled {
                format!("{src_primary_name}.disabled")
            } else {
                src_primary_name.to_string()
            };
            parent_dir.join(dest_name)
        } else {
            p.to_path_buf()
        };
        if renaming_pak {
            for old_part in pak_paths(p) {
                guard(root, &old_part)?;
                if old_part.try_exists()? {
                    tx.take(&old_part)?;
                }
            }
        }
        for (a, b) in pak_paths(src_primary)
            .into_iter()
            .zip(pak_paths(&final_primary))
        {
            guard(root, &b)?;
            let opposite = pak_switch(&b, was_disabled);
            guard(root, &opposite)?;
            if opposite.try_exists()? {
                return Err(bad(
                    "Mixed enabled and disabled PAK files. Resolve duplicates first.",
                ));
            }
            if a.is_file() {
                tx.copy(&a, &b)?;
            } else if b.try_exists()? {
                let b_lower = b.to_string_lossy().to_ascii_lowercase();
                let is_optional_sig =
                    b_lower.ends_with(".sig") || b_lower.ends_with(".sig.disabled");
                if is_optional_sig || allow_mismatch {
                    tx.take(&b)?;
                } else {
                    return Err(bad(
                        "The update is missing a companion file (.utoc/.ucas). Choose the full PAK set.",
                    ));
                }
            }
        }
        // Also install/overwrite any companion PAKs bundled in the same update archive.
        for extra_row in matching_rows {
            let extra_src = Path::new(extra_row["path"].as_str().unwrap());
            if extra_src == src_primary {
                continue;
            }
            let extra_name = extra_src.file_name().unwrap().to_string_lossy();
            let extra_dst = parent_dir.join(if was_disabled {
                format!("{extra_name}.disabled")
            } else {
                extra_name.to_string()
            });
            for (a, b) in pak_paths(extra_src).into_iter().zip(pak_paths(&extra_dst)) {
                guard(root, &b)?;
                if a.is_file() {
                    tx.copy(&a, &b)?;
                } else if b.try_exists()? {
                    tx.take(&b)?;
                }
            }
        }
        return Ok(final_primary);
    } else {
        let src_unwrapped = archive::unwrap_redundant_mod_dir(
            Path::new(&m.staging_path),
            &name,
            m.lane,
        );
        let src = src_unwrapped.as_path();
        // 1. Pre-scan all incoming files and validate before mutating the live folder.
        let mut incoming_files: Vec<(PathBuf, PathBuf, String)> = Vec::new();
        let mut incoming_dirs = std::collections::HashSet::<String>::new();
        let mut writable_count = 0usize;
        for e in walkdir::WalkDir::new(src) {
            let e = e.map_err(|e| bad(e.to_string()))?;
            if !e.file_type().is_file() {
                continue;
            }
            let rel = e.path().strip_prefix(src).unwrap().to_path_buf();
            for anc in rel.ancestors().skip(1) {
                let s = anc.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
                if !s.is_empty() {
                    incoming_dirs.insert(s);
                }
            }
            let dst = p.join(&rel);
            guard(root, &dst)?;
            let leaf = e.file_name().to_string_lossy().to_ascii_lowercase();
            if !(matches!(leaf.as_str(), "enabled.txt" | "enabled.txt.sync-off")
                || (dst.exists() && is_protected_config_leaf(&leaf)))
            {
                writable_count += 1;
            }
            incoming_files.push((e.path().to_path_buf(), rel, leaf));
        }
        if writable_count == 0 {
            return Err(bad("This update contains only protected settings or loader markers."));
        }
        // 2. Vortex/MO2-style safe update:
        //    - Preserve sibling/add-on files that were never owned by the previous version,
        //    - Preserve user-edited config files,
        //    - Cleanly park obsolete files that WERE shipped by the previous version's manifest,
        //      are no longer in this update, and match the unmodified previous SHA-256!
        let incoming_rel_keys: std::collections::HashSet<String> = incoming_files
            .iter()
            .map(|(_, rel, _)| crate::install_manifest::normalize_rel(rel))
            .collect();
        let prev_manifest = crate::install_manifest::read_manifest(p);
        if let Some(ref prev_mf) = prev_manifest {
            for obsolete in
                crate::install_manifest::find_safe_obsolete_files(p, prev_mf, &incoming_rel_keys)
            {
                guard(root, &obsolete)?;
                tx.take(&obsolete)?;
            }
        }
        // Only park an existing file if an incoming subdirectory literally occupies its exact path
        // (matching case-insensitively on Linux/Steam Deck as well as Windows).
        let mut colliding_files = Vec::new();
        for entry in walkdir::WalkDir::new(p)
            .min_depth(1)
            .follow_root_links(false)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            if !entry.file_type().is_file() {
                continue;
            }
            if let Ok(rel) = entry.path().strip_prefix(p) {
                let rel_key = rel.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
                if incoming_dirs.contains(&rel_key) {
                    let candidate = entry.into_path();
                    guard(root, &candidate)?;
                    colliding_files.push(candidate);
                }
            }
        }
        for old_file in colliding_files {
            tx.take(&old_file)?;
        }
        // 3. Copy every incoming file with SHA-256 verification (overwriting only matching files)
        //    and record the updated file-ownership manifest.
        let mut new_manifest_files: std::collections::BTreeMap<String, String> =
            std::collections::BTreeMap::new();
        for (src_path, rel, leaf) in incoming_files {
            if leaf == crate::install_manifest::MANIFEST_FILENAME {
                continue;
            }
            let dst = p.join(&rel);
            if matches!(leaf.as_str(), "enabled.txt" | "enabled.txt.sync-off")
                || (dst.exists() && is_protected_config_leaf(&leaf))
            {
                continue;
            }
            tx.copy(&src_path, &dst)?;
            if !crate::install_manifest::is_protected_user_config(&leaf) {
                if let Ok(digest) = hash(&dst) {
                    new_manifest_files.insert(
                        crate::install_manifest::normalize_rel(&rel),
                        hex::encode(digest),
                    );
                }
            }
        }
        if !new_manifest_files.is_empty() {
            let mf_dst = p.join(crate::install_manifest::MANIFEST_FILENAME);
            guard(root, &mf_dst)?;
            let tmp_mf = crate::install_manifest::write_manifest_temp_with_existing(
                tx.work(),
                p,
                new_manifest_files,
            )?;
            tx.copy(&tmp_mf, &mf_dst)?;
        }

        // 4. Follow the official folder name when updating a renamed/older directory.
        let official_name = archive::sanitize_folder_name(&m.folder_name);
        if !official_name.is_empty() && !official_name.eq_ignore_ascii_case(&name) {
            let parent = p.parent().ok_or_else(|| bad("Invalid mod parent folder."))?;
            let target_dir = parent.join(&official_name);
            guard(root, &target_dir)?;
            if target_dir.try_exists()? {
                tx.take(&target_dir)?;
            }
            tx.move_to(p, &target_dir)?;
            // Update mods.txt or runeschema.txt in-place to match the official renamed directory.
            let list_path = parent.join(if lane == "UE4SS" {
                "mods.txt"
            } else {
                "runeschema.txt"
            });
            guard(root, &list_path)?;
            if list_path.is_file() {
                let old_list = fs::read_to_string(&list_path)?;
                let new_list =
                    rename_loader_entry(&old_list, &name, &official_name, lane == "RuneSchema")?;
                if new_list != old_list {
                    let src_list = tx.work().join("renamed-list");
                    fs::write(&src_list, new_list)?;
                    tx.copy(&src_list, &list_path)?;
                }
            }
            return Ok(target_dir);
        }
        return Ok(p.to_path_buf());
    }
}
enum Replacement<'a> {
    Archive(&'a Path),
    Staged(&'a ModRecord, Option<crate::mod_updates::Source>),
}
pub(crate) fn update_download(
    db: &Database,
    w: &ServerWorldRecord,
    path: &str,
    m: &ModRecord,
    source: Option<crate::mod_updates::Source>,
) -> AppResult<()> {
    change(
        Path::new(&w.install_dir),
        path,
        "update",
        Some(Replacement::Staged(m, source)),
        Some((db, w)),
    )
}
fn change(
    root: &Path,
    path: &str,
    action: &str,
    replacement: Option<Replacement<'_>>,
    managed: Option<(&Database, &ServerWorldRecord)>,
) -> AppResult<()> {
    guard(
        root.parent().ok_or_else(|| bad("Invalid server root."))?,
        root,
    )?;
    let rows = match (&replacement, managed) {
        (Some(Replacement::Staged(m, _)), Some((db, world))) =>
            profile_scan::server_rows(db, world, Some((m.lane, &m.folder_name)))?,
        _ => profile_scan::inventory(root)?,
    };
    let row = rows.into_iter()
        .find(|r| r["path"].as_str().map(Path::new) == Some(Path::new(path)))
        .ok_or_else(|| bad("This mod changed. Refresh the inventory."))?;
    if action=="uninstall"{
        if let Some((db,w))=managed{
            if crate::server_roles::protected(db,w,&row)?{return Err(bad("Demote this server loader before uninstalling."))}
        }
    }
    if let Some(Replacement::Staged(record, source)) = &replacement {
        let marker = &row["identity"];
        let installed = match marker["provider"].as_str() {
            Some("nexus") => marker["projectId"].as_i64(),
            Some("curseforge") => marker["projectId"].as_i64().and_then(i64::checked_neg),
            _ => row["project"].as_i64(),
        };
        let incoming = source.or_else(|| crate::mod_updates::Source::from_record(record));
        if let (Some(old), Some(new)) = (installed, incoming) {
            if old != new.project {
                return Err(bad("This download belongs to a different project. Check the selected server mod."));
            }
        }
    }
    if matches!(action,"uninstall"|"update") && row["protected"] == true {
        return Err(bad("Update bundled components through the UE4SS installer."));
    }
    let _ = change_row(root, &row, action, replacement, managed, None, false)?;
    Ok(())
}

// Called only with a freshly enumerated row under the deployment lock.
pub(crate) fn change_client(
    inst: &crate::models::GameInstallation,
    row: &serde_json::Value,
    update: Option<&ModRecord>,
    allow_mismatch: bool,
) -> AppResult<Option<PathBuf>> {
    let root = Path::new(&inst.root_path);
    let path = Path::new(row["path"].as_str().ok_or_else(|| bad("Missing mod path."))?);
    guard(root, path)?;
    if row["lane"] == "UE4SS" && crate::loader_setup::bundled_mod(&path.file_name().unwrap().to_string_lossy()) {
        return Err(bad("Manage bundled mods through the UE4SS installer."));
    }
    change_row(
        root,
        row,
        if update.is_some() { "update" } else { "uninstall" },
        update.map(|m| Replacement::Staged(m, None)),
        None,
        Some(inst),
        allow_mismatch,
    )
}

fn change_row(
    root: &Path, row: &serde_json::Value, action: &str, replacement: Option<Replacement<'_>>,
    managed: Option<(&Database, &ServerWorldRecord)>, client: Option<&crate::models::GameInstallation>,
    allow_mismatch: bool,
) -> AppResult<Option<PathBuf>> {
    let p = Path::new(row["path"].as_str().unwrap());
    let lane = row["lane"].as_str().unwrap();
    let name = p.file_name().unwrap().to_string_lossy();
    let pak = matches!(lane, "PAK" | "LogicMods");
    let core = lane == "UE4SS" && name.eq_ignore_ascii_case("RuneSchema");
    let mut tx = Change::new(root)?;
    let toggle = match action {
        "enable" => Some(true),
        "disable" => Some(false),
        "uninstall" | "update" if core => {
            return Err(bad(
                "RuneSchema contains other mods. Manage its framework separately.",
            ))
        }
        "uninstall" | "update" => None,
        _ => return Err(bad("Unknown action.")),
    };
    guard(root, p.parent().unwrap())?;
    let linked = !pak && p.is_dir() && deployer::is_dir_link(p);
    if lane == "RuneSchema" {
        let stem = if p.is_file() {
            p.file_stem()
        } else {
            p.file_name()
        }
        .unwrap();
        if fs::read_dir(p.parent().unwrap())?
            .flatten()
            .filter(|e| {
                let q = e.path();
                let n = if q.is_dir() {
                    q.file_name()
                } else if q.extension().is_some_and(|x| {
                    x.eq_ignore_ascii_case("json") || x.eq_ignore_ascii_case("jsonc")
                }) {
                    q.file_stem()
                } else {
                    None
                };
                n.is_some_and(|x| x.eq_ignore_ascii_case(stem))
            })
            .count()
            > 1
        {
            return Err(bad(
                "Two RuneSchema mods share this name. Resolve the duplicate first.",
            ));
        }
    }
    if linked {
        let (db, w) = managed.ok_or_else(|| bad("This folder is linked. Manage it in its source profile."))?;
        let target = fs::canonicalize(p)?;
        if w.inherited
            || !db.list_profile_mods(&w.profile_id)?.iter().any(|e| {
                fs::canonicalize(&e.mod_record.staging_path).ok() == Some(target.clone())
                    && e.mod_record.folder_name.eq_ignore_ascii_case(&name)
            })
        {
            return Err(bad("Unrecognized junction. Manage this mod at its source."));
        }
        safe_tree(&target, &target)?;
        deployer::remove_dir_link(p)?;
        tx.link = Some((p.to_owned(), target.clone()));
        if action != "uninstall" {
            fs::create_dir(p)?;
            crate::fomod::copy_dir_recursive(&target, p)?;
        }
    } else {
        guard(root, p)?
    }
    let mut final_path: Option<PathBuf> = None;
    if action == "update" {
        match replacement.ok_or_else(|| bad("Select an archive."))? {
            Replacement::Archive(zip) => {
                update(root, p, lane, zip, &mut tx)?;
                final_path = Some(p.to_path_buf());
            }
            Replacement::Staged(m, _) => {
                let updated_path = apply_update(root, p, lane, m, &mut tx, client, allow_mismatch)?;
                if row["leftovers"] == true {
                    control(root, &updated_path, lane, Some(true), &mut tx)?;
                }
                final_path = Some(updated_path);
            }
        }
        if row["leftovers"] == true && final_path.as_deref() == Some(p) {
            control(root, p, lane, Some(true), &mut tx)?;
        }
    } else if pak {
        if toggle != row["enabled"].as_bool() {
            for part in pak_paths(p) {
                guard(root, &part)?;
                if part.is_file() {
                    if let Some(on) = toggle {
                        let dst = pak_switch(&part, on);
                        guard(root, &dst)?;
                        tx.move_to(&part, &dst)?
                    } else {
                        tx.take(&part)?
                    }
                }
            }
        }
    } else {
        control(root, p, lane, toggle, &mut tx)?;
        if toggle.is_none() && !linked {
            safe_tree(root, p)?;
            tx.take(p)?
        }
    }
    if let Some((db, w)) = managed.filter(|(_, w)| !w.inherited) {
        let mut names = local(db, w)?;
        names.insert(key(lane, &name));
        db.set_setting(&ownership(w), &serde_json::to_string(&names)?)?;
    }
    tx.done = true;
    let tmp=tx.tmp.take().unwrap();
    let cleanup=tmp.path().to_owned();
    tmp.close().map_err(|e|bad(format!("Changes applied, but temporary files remain at {}: {e}",cleanup.display())))?;
    // Prune now-empty subdirectories inside the updated mod folder AFTER commit so rollback can never fail.
    if action == "update" && !pak {
        if let Some(ref updated_dir) = final_path {
            if updated_dir.is_dir() {
                let mut subdirs: Vec<PathBuf> = walkdir::WalkDir::new(updated_dir)
                    .min_depth(1)
                    .follow_root_links(false)
                    .into_iter()
                    .filter_map(|e| e.ok())
                    .filter(|e| e.file_type().is_dir())
                    .map(|e| e.path().to_path_buf())
                    .collect();
                subdirs.sort_by(|a, b| b.components().count().cmp(&a.components().count()));
                for dir in subdirs {
                    let _ = fs::remove_dir(&dir);
                }
            }
        }
    }
    Ok(final_path)
}
pub(crate) fn toggle_installed(root:&Path,row:&serde_json::Value,on:bool)->AppResult<()> {
    let _ = change_row(root,row,if on {"enable"} else {"disable"},None,None,None,false)?;
    Ok(())
}

#[tauri::command]
pub async fn reorder_server_mods(
    state: tauri::State<'_, crate::AppState>,
    world_id: String,
    lane: String,
    before: Vec<PathBuf>,
    after: Vec<PathBuf>,
) -> AppResult<()> {
    let db = state.db.clone();
    let servers = state.servers.clone();
    tokio::task::spawn_blocking(move || {
        use std::io::Write;
        let _lock = servers.exclusive()?;
        let w = db.get_server_world(&world_id)?;
        servers.require_stopped(&w)?;
        let root = Path::new(&w.install_dir);
        let ue = root.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods");
        let file = match lane.as_str() {
            "UE4SS" => ue.join("mods.txt"),
            "RuneSchema" => ue.join("RuneSchema/mods/runeschema.txt"),
            _ => return Err(bad("Choose a loader list (UE4SS or RuneSchema).")),
        };
        guard(root, &file)?;
        if before.len() < 2 || before.len() != after.len() {
            return Err(bad("Refresh before changing this loader's order."));
        }
        let names = |paths: &[PathBuf]| -> AppResult<Vec<String>> {
            paths
                .iter()
                .map(|p| {
                    let key = if lane == "RuneSchema" && p.is_file() {
                        p.file_stem()
                    } else {
                        p.file_name()
                    };
                    key.map(|k| k.to_string_lossy().to_lowercase())
                        .ok_or_else(|| bad("Invalid mod path in reorder request."))
                })
                .collect()
        };
        let original = fs::read_to_string(&file)?;
        let new = crate::installed::reorder_text(&original, &names(&before)?, &names(&after)?)?;
        let mut temp = tempfile::NamedTempFile::new_in(file.parent().unwrap())?;
        temp.write_all(new.as_bytes())?;
        temp.as_file().sync_all()?;
        guard(root, &file)?;
        temp.persist(&file).map_err(|e| AppError::Io(e.error))?;
        Ok(())
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn manage_server_mod(
    state: tauri::State<'_, crate::AppState>,
    world_id: String,
    path: String,
    action: String,
    archive: Option<String>,
) -> AppResult<()> {
    let db = state.db.clone();
    let data = state.data_dir.clone();
    let servers = state.servers.clone();
    tokio::task::spawn_blocking(move || {
        let _lock = servers.exclusive()?;
        let w = db.get_server_world(&world_id)?;
        servers.require_stopped(&w)?;
        let root = Path::new(&w.install_dir);
        if !crate::server_host::server_binary_path(root).is_file() {
            return Err(bad("Dedicated server executable missing."));
        }
        guard(
            root.parent().ok_or_else(|| bad("Invalid server root."))?,
            root,
        )?;
        let extra_files = if action == "uninstall" {
            crate::install_manifest::collect_tracked_extra_files(&data, Path::new(&path))
        } else {
            Vec::new()
        };
        change(
            root,
            &path,
            &action,
            archive.as_deref().map(Path::new).map(Replacement::Archive),
            Some((&db, &w)),
        )?;
        if action == "uninstall" {
            let _ = crate::install_manifest::cleanup_manifest_and_move_to_trash(
                &data,
                root,
                Path::new(&path),
                None,
                None,
                &extra_files,
            );
            crate::mod_thumbnails::cleanup_sidecars(Path::new(&path));
            let _ = crate::install_manifest::remove_bundle_members_by_paths(
                &data,
                &[PathBuf::from(&path)],
            );
        }
        Ok(())
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn act(root: &Path, p: &Path, a: &str, z: Option<&Path>) -> AppResult<()> {
        change(
            root,
            p.to_str().unwrap(),
            a,
            z.map(Replacement::Archive),
            None,
        )
    }
    fn zip(p: &Path, items: &[(&str, &str)]) {
        use std::io::Write;
        let mut z = zip::ZipWriter::new(fs::File::create(p).unwrap());
        for (name, data) in items {
            z.start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            z.write_all(data.as_bytes()).unwrap()
        }
        z.finish().unwrap();
    }
    #[test]
    fn staged_junction_becomes_local_and_stays_local() {
        let tmp = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let root = tmp.path().join("server");
        let p = root.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods/CampKit");
        fs::create_dir_all(root.join("RSDragonwilds")).unwrap();
        let w = db
            .create_server_world("Test", root.to_str().unwrap(), None, 7777, 8, "")
            .unwrap();
        let src = tmp.path().join("CampKit");
        fs::create_dir_all(src.join("Scripts")).unwrap();
        fs::write(src.join("Scripts/main.lua"), "-- inert fixture").unwrap();
        fs::write(src.join("enabled.txt"), "").unwrap();
        let req = archive::InstallModRequest {
            session_id: String::new(),
            temp_extract_dir: String::new(),
            content_root: src.to_string_lossy().to_string(),
            name: "CampKit".into(),
            folder_name: "CampKit".into(),
            version: "1".into(),
            author: String::new(),
            lane: ModLane::Ue4ssMod,
            is_master: false,
            archive_name: None,
            nexus_mod_id: None,
            nexus_file_id: None,
            profile_id: None,
            fomod_config: None,
            fomod_selection: None,
            store_variant: None,
            keep_extract: false,
        };
        let m = archive::prepare_install(&req, tmp.path()).unwrap();
        db.insert_mod(&m, Some(&w.profile_id)).unwrap();
        crate::server_host::deploy_mods_to_server(&db, &w).unwrap();
        assert!(deployer::is_dir_link(&p));
        change(&root, p.to_str().unwrap(), "disable", None, Some((&db, &w))).unwrap();
        crate::server_host::deploy_mods_to_server(&db, &w).unwrap();
        assert!(!p.join("enabled.txt").exists() && !deployer::is_dir_link(&p));
        assert!(Path::new(&m.staging_path).join("enabled.txt").is_file());
        change(
            &root,
            p.to_str().unwrap(),
            "uninstall",
            None,
            Some((&db, &w)),
        )
        .unwrap();
        crate::server_host::deploy_mods_to_server(&db, &w).unwrap();
        assert!(!p.exists());
    }
    #[test]
    fn legacy_lifecycle() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let dir = root.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods");
        let p = dir.join("CampKit");
        fs::create_dir_all(p.join("Scripts")).unwrap();
        let list = dir.join("mods.txt");
        let before = "\u{feff}; welcome\r\nCampKit : 1 ; test\r\nOther : 1\r\n";
        fs::write(&list, before).unwrap();
        fs::write(p.join("enabled.txt"), "flag").unwrap();
        fs::write(p.join("config.ini"), "custom").unwrap();
        fs::write(p.join("Scripts/main.lua"), "old").unwrap();
        act(root, &p, "disable", None).unwrap();
        assert!(!p.join("enabled.txt").exists());
        assert_eq!(
            fs::read_to_string(&list).unwrap(),
            before.replace("Kit : 1", "Kit : 0")
        );
        let z = root.join("mod.zip");
        zip(&z, &[("Other/Scripts/main.lua", "bad")]);
        assert!(act(root, &p, "update", Some(&z)).is_err());
        zip(
            &z,
            &[
                ("CampKit/Scripts/main.lua", "new"),
                ("CampKit/config.ini", "default"),
                ("CampKit/enabled.txt", "on"),
            ],
        );
        act(root, &p, "update", Some(&z)).unwrap();
        assert_eq!(
            fs::read_to_string(p.join("Scripts/main.lua")).unwrap(),
            "new"
        );
        assert_eq!(fs::read_to_string(p.join("config.ini")).unwrap(), "custom");
        assert!(!p.join("enabled.txt").exists());
        act(root, &p, "enable", None).unwrap();
        assert_eq!(fs::read_to_string(&list).unwrap(), before);
        assert_eq!(fs::read_to_string(p.join("enabled.txt")).unwrap(), "flag");
        assert!(act(root, &dir, "uninstall", None).is_err());
        act(root, &p, "uninstall", None).unwrap();
        assert!(!p.exists());
        assert_eq!(
            fs::read_to_string(list).unwrap(),
            "\u{feff}; welcome\r\nOther : 1\r\n"
        )
    }
    #[test]
    fn pak_set_rollback() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let dir = root.join("RSDragonwilds/Content/Paks/~mods/Test");
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join("Mod.pak");
        let off = dir.join("Mod.pak.disabled");
        for path in pak_paths(&p) {
            fs::write(path, "old").unwrap()
        }
        let conflict = dir.join("Mod.ucas.disabled");
        fs::write(&conflict, "keep").unwrap();
        assert!(act(root, &p, "disable", None).is_err());
        assert!(pak_paths(&p).iter().all(|f| f.is_file()));
        fs::remove_file(conflict).unwrap();
        act(root, &p, "disable", None).unwrap();
        assert!(pak_paths(&off).iter().all(|f| f.is_file()));
        let z = root.join("Mod.zip");
        zip(
            &z,
            &[
                ("Mod.pak", "updated"),
                ("Mod.utoc", "toc"),
                ("Mod.ucas", "new"),
                ("Mod.sig", "sig"),
            ],
        );
        act(root, &off, "update", Some(&z)).unwrap();
        assert_eq!(fs::read_to_string(&off).unwrap(), "updated");
        act(root, &off, "enable", None).unwrap();
        act(root, &p, "uninstall", None).unwrap();
        assert!(pak_paths(&p).iter().all(|f| !f.exists()))
    }
    #[test]
    fn runeschema_children_are_separate() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let core = root.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods/RuneSchema");
        let p = core.join("mods/Test");
        fs::create_dir_all(&p).unwrap();
        fs::write(p.join("data.json"), "{}").unwrap();
        fs::write(core.join("enabled.txt"), "").unwrap();
        act(root, &p, "disable", None).unwrap();
        assert!(act(root, &core, "uninstall", None).is_err());
        act(root, &p, "enable", None).unwrap();
        assert_eq!(
            fs::read_to_string(core.join("mods/runeschema.txt")).unwrap(),
            "Test : 1\r\n"
        );
        act(root, &p, "uninstall", None).unwrap();
        assert!(core.is_dir());
    }

    #[test]
    fn pak_paths_handles_short_and_utf8_names_without_panic() {
        let short = pak_paths(Path::new("a"));
        assert_eq!(short.len(), 4);
        assert_eq!(short[0], PathBuf::from("a.pak"));

        let short_off = pak_paths(Path::new("a.disabled"));
        assert_eq!(short_off[0], PathBuf::from("a.pak.disabled"));

        let utf8 = pak_paths(Path::new("龍_mod_é.pak"));
        assert_eq!(utf8[0], PathBuf::from("龍_mod_é.pak"));
        assert_eq!(utf8[1], PathBuf::from("龍_mod_é.utoc"));
    }
}
