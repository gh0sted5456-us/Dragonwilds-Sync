//! Identify runtime roots from the files themselves. Never inspect names of
//! directories above the extraction, or treat a wrapper README as a mod.
use super::{clean_mod_display_name, find_ue4ss_core_root, sanitize_folder_name};
use crate::models::ModLane;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

pub(super) struct Candidate {
    pub lane: ModLane,
    pub root: PathBuf,
    pub folder: String,
    pub reason: &'static str,
    pub unsure: bool,
}

fn name(p: &Path) -> String {
    p.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}

fn data_dir(s: &str) -> bool {
    matches!(
        s,
        "recipes"
            | "journal"
            | "quests"
            | "buildings"
            | "skills"
            | "spells"
            | "prayers"
            | "items"
            | "mounts"
            | "loot"
            | "vendors"
            | "effects"
            | "patches"
            | "localization"
            | "categories"
            | "resources"
            | "weapons"
            | "armor"
    )
}

fn metadata(s: &str) -> bool {
    matches!(
        s,
        "dragonwilds-sync.json"
            | ".sync-file-manifest.json"
            | "collection.json"
            | "manifest.json"
            | "modinfo.json"
            | "package.json"
            | "package-lock.json"
            | "settings.json"
            | "config.json"
            | "metadata.json"
            | "info.json"
    )
}

fn ignored(s: &str) -> bool {
    matches!(
        s,
        "__macosx"
            | ".git"
            | "docs"
            | "documentation"
            | "examples"
            | "examplemod"
            | "samples"
            | "fomod"
    )
}

// Under an explicit RuneSchema tree the framework owns everything outside
// mods/. A plugin can contain Lua, JSON or paks without being a separate mod.
fn schema_root<'a>(root: &Path, file: &'a Path) -> Option<&'a Path> {
    file.parent()?
        .ancestors()
        .take_while(|p| p.starts_with(root))
        .find(|p| name(p) == "runeschema")
}

// Under an explicit ue4ss/Mods/<ModName> tree (outside RuneSchema), every child
// directory is a UE4SS mod — including PakLoader mods that ship paks/ without a DLL/Lua.
fn ue4ss_mod_root(root: &Path, file: &Path) -> Option<PathBuf> {
    if schema_root(root, file).is_some() {
        return None;
    }
    let dir = file.parent()?;
    let mods_dir = dir
        .ancestors()
        .take_while(|p| p.starts_with(root))
        .find(|p| {
            name(p) == "mods"
                && p.parent()
                    .filter(|up| up.starts_with(root))
                    .is_some_and(|up| name(up) == "ue4ss")
        })?;
    let rel = file.strip_prefix(mods_dir).ok()?;
    let mut comps = rel.components();
    let first = comps.next()?;
    // Ignore files directly inside ue4ss/Mods/ (like mods.txt).
    comps.next()?;
    let folder = mods_dir.join(first.as_os_str());
    if name(&folder) == "runeschema" {
        return None;
    }
    Some(folder)
}

fn has_runeschema_markers(dir: &Path) -> bool {
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let n = name(&entry.path());
            if entry.file_type().is_ok_and(|t| t.is_dir()) && data_dir(&n) {
                return true;
            }
            if entry.file_type().is_ok_and(|t| t.is_file())
                && (n == "mod.json" || n == "runeschema.json" || n.ends_with(".jsonc"))
            {
                return true;
            }
        }
    }
    false
}

fn is_ue4ss_code_mod(dir: &Path) -> bool {
    dir.join("Scripts").join("main.lua").is_file()
        || dir.join("scripts").join("main.lua").is_file()
        || dir.join("dlls").join("main.dll").is_file()
        || dir.join("PAKLoader.json").is_file()
        || dir.join("pakloader.json").is_file()
        || dir.join("paks").join("PAKLoader.json").is_file()
        || dir.join("paks").join("pakloader.json").is_file()
}

fn has_runeschema_logicmods(dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if entry.file_type().is_ok_and(|t| t.is_dir()) && name(&p) == "logicmods" {
            if WalkDir::new(&p)
                .max_depth(3)
                .into_iter()
                .flatten()
                .any(|f| f.file_type().is_file() && name(f.path()).ends_with(".pak"))
            {
                return true;
            }
        }
    }
    false
}

fn has_runeschema_paks(dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if entry.file_type().is_ok_and(|t| t.is_dir())
            && matches!(name(&p).as_str(), "logicmods" | "paks")
        {
            if WalkDir::new(&p)
                .max_depth(3)
                .into_iter()
                .flatten()
                .any(|f| f.file_type().is_file() && name(f.path()).ends_with(".pak"))
            {
                return true;
            }
        }
    }
    false
}

/// True when `dir` is clearly a RuneSchema mod root (NOT merely a data subfolder like `mounts/` or `recipes/`).
/// Prevents mods whose name matches a RuneSchema data directory (e.g. `Mounts/`, `Buildings/`, `Recipes/`)
/// from being mistaken for a data subfolder of their parent directory, which would cause double-nested paths
/// such as `RuneSchema/mods/Mounts/Mounts/`.
fn is_runeschema_mod_root(dir: &Path) -> bool {
    if dir.join("mod.json").is_file()
        || dir.join("runeschema.json").is_file()
        || dir.join("ID.txt").is_file()
        || dir.join("id.txt").is_file()
        || dir.join("dragonwilds-sync.json").is_file()
        || has_runeschema_paks(dir)
    {
        return true;
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                let sub = name(&entry.path());
                if data_dir(&sub)
                    || matches!(sub.as_str(), "assets" | "paks" | "logicmods" | "spawns")
                {
                    return true;
                }
            }
        }
    }
    false
}

fn is_ue4ss_mod_root_dir(dir: &Path) -> bool {
    is_ue4ss_code_mod(dir)
        || dir.join("enabled.txt").is_file()
        || dir.join("sm.json").is_file()
        || dir.join("modmenu.json").is_file()
        || dir.join("ID.txt").is_file()
        || dir.join("id.txt").is_file()
        || dir.join("mod.json").is_file()
        || dir.join("paks").is_dir()
}

fn is_wrapper_meta_file(lower: &str) -> bool {
    matches!(
        lower,
        "id.txt"
            | "dragonwilds-sync.json"
            | "dragonwilds-sync.schema.json"
            | "enabled.txt"
            | "enabled.txt.sync-off"
            | ".ds_store"
            | "desktop.ini"
            | "thumbs.db"
    ) || lower.starts_with("readme")
        || lower.starts_with("license")
        || lower.starts_with("licence")
        || lower.starts_with("third-party")
        || lower.starts_with("credits")
        || lower.starts_with("notice")
        || lower.starts_with("permissions")
}

/// If `src` is a wrapper directory containing only a single nested child folder whose name matches
/// `target_folder` (e.g. `src/Mounts/mod.json` when installing/updating `Mounts`) plus optional wrapper
/// metadata, unwrap directly into that inner mod root so Sync never produces `Mounts/Mounts/`.
/// Never unwraps a legitimate data directory (e.g. a tiny `Recipes` mod containing only `recipes/a.json`)
/// because the inner folder must itself be a recognizable mod root.
pub(crate) fn unwrap_redundant_mod_dir(src: &Path, target_folder: &str, lane: ModLane) -> PathBuf {
    if !matches!(lane, ModLane::RuneschemaMod | ModLane::Ue4ssMod) {
        return src.to_path_buf();
    }
    let clean_target = sanitize_folder_name(target_folder);
    let mut current = src.to_path_buf();
    for _ in 0..4 {
        let Ok(entries) = std::fs::read_dir(&current) else {
            break;
        };
        let mut subdirs: Vec<PathBuf> = Vec::new();
        let mut has_payload_file = false;
        for entry in entries.flatten() {
            let p = entry.path();
            let n = name(&p);
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                if !ignored(&n) {
                    subdirs.push(p);
                }
            } else if entry.file_type().is_ok_and(|t| t.is_file()) {
                if !n.starts_with("._") && !is_wrapper_meta_file(&n) {
                    has_payload_file = true;
                    break;
                }
            }
        }
        if has_payload_file || subdirs.len() != 1 {
            break;
        }
        let child = &subdirs[0];
        let child_raw = child
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let name_matches = child_raw.eq_ignore_ascii_case(target_folder)
            || sanitize_folder_name(&child_raw).eq_ignore_ascii_case(&clean_target);
        if !name_matches {
            break;
        }
        let inner_is_mod_root = match lane {
            ModLane::RuneschemaMod => is_runeschema_mod_root(child),
            ModLane::Ue4ssMod => is_ue4ss_mod_root_dir(child),
            _ => false,
        };
        if !inner_is_mod_root {
            break;
        }
        current = child.clone();
    }
    current
}

pub(super) fn detect(root: &Path, stem: &str) -> Vec<Candidate> {
    use ModLane::*;
    let mut files = WalkDir::new(root)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !e.file_type().is_dir() || !ignored(&name(e.path())))
        .flatten()
        .filter(|e| e.file_type().is_file() && !name(e.path()).starts_with("._"))
        .map(|e| e.into_path())
        .collect::<Vec<_>>();
    files.sort_by_key(|p| (p.components().count(), p.clone()));
    let fallback = sanitize_folder_name(&clean_mod_display_name(stem));
    let mut mods: Vec<Candidate> = Vec::new();
    let mut suggest = |path: &Path, lane: ModLane, reason, unsure: bool| {
        if !path.starts_with(root)
            || mods
                .iter()
                .any(|m| path.starts_with(&m.root) || m.root.starts_with(path))
        {
            return;
        }
        let folder = match lane {
            Ue4ssCore if reason == "UE4SS signature pack" => "UE4SS_Signatures".into(),
            Ue4ssCore => "UE4SS".into(),
            RuneschemaCore => "RuneSchema".into(),
            VanillaPak => fallback.clone(),
            _ if path == root
                || matches!(
                    name(path).as_str(),
                    "mods" | "ue4ss" | "win64" | "wingdk" | "data" | "files" | "install"
                ) =>
            {
                crate::mod_identity::read(path)
                    .map(|id| sanitize_folder_name(&id.mod_id))
                    .unwrap_or_else(|| fallback.clone())
            }
            _ => path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
        };
        let effective_root = unwrap_redundant_mod_dir(path, &folder, lane);
        mods.push(Candidate {
            lane,
            root: effective_root,
            folder,
            reason,
            unsure,
        });
    };

    // First find complete loader distributions so their supplied examples
    // and standard mods are not offered as separate downloads.
    for file in &files {
        let dir = file.parent().unwrap();
        if matches!(
            name(file).as_str(),
            "ue4ss.dll" | "dwmapi.dll" | "xinput1_3.dll"
        ) {
            suggest(
                &find_ue4ss_core_root(root, file),
                Ue4ssCore,
                "UE4SS loader files",
                false,
            );
        } else if name(file).ends_with(".lua") {
            if let Some(sigs) = dir
                .ancestors()
                .take_while(|p| p.starts_with(root))
                .find(|p| name(p) == "ue4ss_signatures")
            {
                let parent = sigs.parent().unwrap_or(root);
                let package = if name(parent) == "ue4ss" && parent != root {
                    parent.parent().unwrap_or(root)
                } else {
                    parent
                };
                suggest(package, Ue4ssCore, "UE4SS signature pack", false);
            }
        }
    }
    for file in &files {
        let dir = file.parent().unwrap();
        let Some(pkg) = dir.parent().filter(|p| p.starts_with(root)) else {
            continue;
        };
        let lua = name(dir) == "scripts" && name(file) == "main.lua";
        let native = name(dir) == "dlls" && name(file) == "main.dll";
        let schema = name(pkg) == "runeschema"
            || (pkg == root
                && (fallback.eq_ignore_ascii_case("RuneSchema")
                    || crate::mod_identity::read(pkg)
                        .is_some_and(|i| i.mod_id.eq_ignore_ascii_case("RuneSchema"))));
        if schema
            && (lua
                || native
                || name(dir) == "mods"
                    && name(file) == "runeschema.txt"
                    && !files
                        .iter()
                        .any(|p| p.starts_with(dir) && p.parent() != Some(dir)))
        {
            suggest(pkg, RuneschemaCore, "RuneSchema framework", false);
        } else if (lua || native) && schema_root(root, file).is_none() {
            suggest(
                pkg,
                Ue4ssMod,
                if lua {
                    "Scripts/main.lua"
                } else {
                    "dlls/main.dll"
                },
                false,
            );
        }
    }
    // Pass 2b: UE4SS PakLoader mods and explicit ue4ss/Mods/<ModName> folders
    // (including UE4SS mods that ship paks/PAKLoader.json + paks/*.pak without a DLL or Lua script).
    for file in &files {
        let dir = file.parent().unwrap();
        let leaf = name(file);
        if schema_root(root, file).is_some() {
            continue;
        }
        if leaf == "pakloader.json" {
            let pkg = if name(dir) == "paks" {
                dir.parent().filter(|p| p.starts_with(root)).unwrap_or(dir)
            } else {
                dir
            };
            if !has_runeschema_markers(pkg) {
                suggest(pkg, Ue4ssMod, "UE4SS PakLoader mod", false);
            }
            continue;
        }
        if let Some(pkg) = ue4ss_mod_root(root, file) {
            if leaf.ends_with(".pak")
                || matches!(
                    leaf.as_str(),
                    "enabled.txt" | "id.txt" | "sm.json" | "modmenu.json" | "pakloader.json"
                )
            {
                suggest(&pkg, Ue4ssMod, "ue4ss/Mods folder", false);
            }
            continue;
        }
        if leaf.ends_with(".pak") && name(dir) == "paks" {
            if let Some(pkg) = dir.parent().filter(|p| p.starts_with(root)) {
                let has_ue4ss_marker = pkg.join("enabled.txt").is_file()
                    || pkg.join("sm.json").is_file()
                    || pkg.join("modmenu.json").is_file();
                if has_ue4ss_marker && !has_runeschema_markers(pkg) {
                    suggest(pkg, Ue4ssMod, "UE4SS mod with paks", false);
                }
            }
        }
    }
    // Pass 3a: Explicit RuneSchema roots (`RuneSchema/mods/<Mod>/`, `mod.json`, and
    // RuneSchema `LogicMods/` / `paks/`). Run BEFORE generic JSON / `data_dir` heuristics
    // so a mod named after a data folder (e.g. `Mounts/mod.json`) or a wrapper `ID.txt`
    // can never cause the parent directory to be selected instead of the mod folder.
    for file in &files {
        let dir = file.parent().unwrap();
        let leaf = name(file);
        if let Some(schema) = schema_root(root, file) {
            let mut relative = dir.strip_prefix(schema).unwrap().iter();
            let Some(subdir) = relative.next().filter(|s| s.eq_ignore_ascii_case("mods")) else {
                continue;
            };
            if let Some(folder) = relative.next() {
                if matches!(
                    leaf.rsplit_once('.')
                        .map(|(_, ext)| ext)
                        .unwrap_or_default(),
                    "json" | "jsonc" | "pak" | "lua" | "dll"
                ) || leaf == "id.txt"
                {
                    let pkg = schema.join(subdir).join(folder);
                    let reason = if has_runeschema_logicmods(&pkg) {
                        "RuneSchema LogicMods mod"
                    } else {
                        "RuneSchema/mods folder"
                    };
                    suggest(&pkg, RuneschemaMod, reason, false);
                }
                continue;
            }
        }
        // RuneSchema mods that ship `mod.json` (e.g. with LogicMods/*.pak, paks/*.pak, or data dirs)
        // must stay in RuneSchema/mods/<Mod>/ so RuneSchema's built-in LogicMods/pak loader loads them.
        if leaf == "mod.json" && ue4ss_mod_root(root, file).is_none() && !is_ue4ss_code_mod(dir) {
            if has_runeschema_logicmods(dir) {
                suggest(dir, RuneschemaMod, "RuneSchema LogicMods mod", false);
                continue;
            }
            if has_runeschema_paks(dir)
                || has_runeschema_markers(dir)
                || crate::mod_identity::read(dir).is_some()
            {
                suggest(dir, RuneschemaMod, "RuneSchema mod.json", false);
                continue;
            }
        }
        // RuneSchema LogicMods/.pak or paks/.pak inside a folder that has RuneSchema markers.
        if leaf.ends_with(".pak")
            && ue4ss_mod_root(root, file).is_none()
            && matches!(name(dir).as_str(), "logicmods" | "paks")
        {
            if let Some(pkg) = dir.parent().filter(|p| p.starts_with(root)) {
                if !is_ue4ss_code_mod(pkg)
                    && (has_runeschema_markers(pkg)
                        || (pkg.join("ID.txt").is_file()
                            && crate::mod_identity::read(pkg).is_some()))
                {
                    let reason = if name(dir) == "logicmods" {
                        "RuneSchema LogicMods mod"
                    } else {
                        "RuneSchema mod with paks"
                    };
                    suggest(pkg, RuneschemaMod, reason, false);
                    continue;
                }
            }
        }
    }
    // Pass 3b: Generic RuneSchema JSON/JSONC & data-folder heuristics.
    for file in &files {
        let dir = file.parent().unwrap();
        let leaf = name(file);
        if schema_root(root, file).is_some() {
            continue;
        }
        if !(leaf.ends_with(".json") || leaf.ends_with(".jsonc")) {
            continue;
        }
        let parents = dir
            .ancestors()
            .take_while(|p| p.starts_with(root))
            .collect::<Vec<_>>();
        // Preserve the containing mod and its data folders, even if there is
        // only one JSON file and it is several directories deep.
        if let Some(pkg) = parents
            .iter()
            .find(|p| p.join("ID.txt").is_file() && crate::mod_identity::read(p).is_some())
        {
            if !metadata(&leaf) || leaf == "config.json" {
                suggest(pkg, RuneschemaMod, "ID.txt and mod data", false);
            }
            continue;
        }
        if metadata(&leaf) {
            continue;
        }
        if let Some(group) = parents
            .iter()
            .rev()
            .find(|p| **p != root && data_dir(&name(p)) && !is_runeschema_mod_root(p))
        {
            suggest(
                group.parent().unwrap(),
                RuneschemaMod,
                "RuneSchema data folders",
                false,
            );
        } else if leaf.ends_with(".jsonc")
            || leaf == "runeschema.json"
            || std::fs::metadata(file).is_ok_and(|m| m.len() < 2_000_000)
                && std::fs::read_to_string(file).is_ok_and(|s| {
                    s.contains("\"PersistenceID\"") || s.to_ascii_lowercase().contains("runeschema")
                })
        {
            suggest(dir, RuneschemaMod, "RuneSchema definitions", false);
        }
    }
    // Pass 4: Standalone Unreal .pak mods (only those not already owned by a UE4SS or RuneSchema mod).
    for file in &files {
        if schema_root(root, file).is_some() {
            continue;
        }
        let dir = file.parent().unwrap();
        if name(file).ends_with(".pak") {
            suggest(dir, VanillaPak, "Unreal .pak files", false);
        }
    }
    if mods.is_empty() {
        let mut effective = root.to_owned();
        while let Ok(entries) = std::fs::read_dir(&effective) {
            let children = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| {
                    let n = name(p);
                    !ignored(&n)
                        && !n.starts_with("readme")
                        && !n.starts_with("license")
                        && n != ".ds_store"
                })
                .collect::<Vec<_>>();
            if children.len() != 1
                || !children[0].is_dir()
                || (data_dir(&name(&children[0])) && !is_runeschema_mod_root(&children[0]))
                || matches!(
                    name(&children[0]).as_str(),
                    "scripts" | "dlls" | "ue4ss" | "mods"
                )
            {
                break;
            }
            effective = children[0].clone();
        }
        let possible = files.iter().any(|f| {
            schema_root(root, f).is_none() && name(f).ends_with(".json") && !metadata(&name(f))
        });
        let folder = if effective == root {
            fallback
        } else {
            effective
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        };
        mods.push(Candidate {
            lane: if possible { RuneschemaMod } else { LooseConfig },
            root: effective,
            folder,
            reason: if possible {
                "JSON files without a loader marker"
            } else {
                "No recognized loader files"
            },
            unsure: true,
        });
    }
    mods
}
