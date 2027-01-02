use crate::backups::create_save_backup;
use crate::db::Database;
use crate::deployer::{deploy_profile, read_manifest_for_platform};
use crate::error::{AppError, AppResult};
use crate::fomod::copy_dir_recursive;
use crate::game_detect::{build_installation, infer_platform_from_path};
use crate::models::{EndorseStatus, GamePlatform, ModLane, ModRecord, ProfileRecord};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use uuid::Uuid;
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredModDir {
    pub label: String,
    pub path: String,
    pub exists: bool,
    pub item_count: usize,
    pub is_legacy_layout: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedImportItem {
    pub name: String,
    pub folder_name: String,
    pub lane: ModLane,
    pub enabled: bool,
    pub sort_order: i64,
    pub paths: Vec<String>,
    pub source_location: String,
    pub is_managed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameImportPreview {
    pub game_dir: String,
    pub normalized_root: String,
    pub platform: GamePlatform,
    pub detected_platform: GamePlatform,
    pub is_valid: bool,
    pub has_ue4ss_core: bool,
    pub ue4ss_core_managed: bool,
    pub ue4ss_sig_count: usize,
    pub missing_gamepass_sigs: bool,
    pub has_runeschema_core: bool,
    pub runeschema_core_managed: bool,
    pub ue4ss_mods: Vec<DetectedImportItem>,
    pub runeschema_mods: Vec<DetectedImportItem>,
    pub pak_mods: Vec<DetectedImportItem>,
    pub world_save_count: usize,
    pub char_save_count: usize,
    pub has_engine_ini: bool,
    pub unmanaged_count: usize,
    pub managed_count: usize,
    pub external_manager: Option<String>,
    pub discovered_dirs: Vec<DiscoveredModDir>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportGameRequest {
    pub game_dir: String,
    pub platform: GamePlatform,
    pub profile_name: String,
    pub import_mods: bool,
    pub import_saves: bool,
    pub import_engine_ini: bool,
    pub convert_to_managed_junctions: bool,
    #[serde(default)]
    pub keep_loaders: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TakeoverProgressEvent {
    pub stage: String,
    pub percent: u8,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameImportResult {
    pub profile: ProfileRecord,
    pub imported_mods_count: usize,
    pub imported_saves: bool,
    pub imported_engine_ini: bool,
    pub converted_to_junctions: bool,
    pub quarantine_path: Option<String>,
}

const FAST_HARDLINK_THRESHOLD_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB

/// Stages a single file quickly: uses an instant 0-copy NTFS hardlink for large binary assets
/// (>= 2 MiB, e.g. .pak/.ucas/.utoc/.dll) on the same volume, and copies small config/script files
/// (or falls back to copy across volumes).
fn fast_stage_file(src: &Path, dst: &Path) -> AppResult<()> {
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if dst.exists() {
        let _ = std::fs::remove_file(dst);
    }
    let size = std::fs::metadata(src).map(|m| m.len()).unwrap_or(0);
    if size >= FAST_HARDLINK_THRESHOLD_BYTES {
        if std::fs::hard_link(src, dst).is_ok() {
            return Ok(());
        }
    }
    std::fs::copy(src, dst)?;
    Ok(())
}

/// Recursively stages a directory using `fast_stage_file` so large UE5/UE4SS mod folders
/// adopt in milliseconds instead of gigabyte copies.
fn fast_stage_dir_recursive(src: &Path, dst: &Path) -> AppResult<()> {
    std::fs::create_dir_all(dst)?;
    for entry in WalkDir::new(src).into_iter().flatten() {
        let rel = entry
            .path()
            .strip_prefix(src)
            .map_err(|e| AppError::Other(e.to_string()))?;
        if rel.as_os_str().is_empty() {
            continue;
        }
        let target = dst.join(rel);
        if entry.file_type().is_dir() {
            std::fs::create_dir_all(&target)?;
        } else if entry.file_type().is_file() {
            fast_stage_file(entry.path(), &target)?;
        }
    }
    Ok(())
}

fn norm_path_key(p: &Path) -> String {
    p.to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn is_vanilla_pak_name(fname_lower: &str) -> bool {
    fname_lower.starts_with("rsdragonwilds-")
        || fname_lower.starts_with("pakchunk")
        || fname_lower == "global.utoc"
        || fname_lower == "global.ucas"
}

fn is_transient_ue4ss_file(name_lower: &str) -> bool {
    name_lower.ends_with(".log")
        || name_lower == "ue4ss.log"
        || name_lower == "vortex.deployment.json"
        || name_lower == "__folder_managed_by_vortex"
}

pub fn preview_game_import(
    game_dir: &Path,
    platform: GamePlatform,
    data_dir: Option<&Path>,
) -> GameImportPreview {
    let detected_platform = infer_platform_from_path(game_dir, platform);
    let inst = build_installation(detected_platform, game_dir);

    let bin_dir = Path::new(&inst.binaries_dir);
    let ue4ss_dir = Path::new(&inst.ue4ss_dir);
    let ue4ss_mods_dir = Path::new(&inst.ue4ss_mods_dir);
    let legacy_ue4ss_mods_dir = bin_dir.join("Mods");
    let rs_dir = Path::new(&inst.runeschema_dir);
    let legacy_rs_dir = legacy_ue4ss_mods_dir.join("RuneSchema");
    let rs_mods_dir = if rs_dir.join("mods").is_dir() || !legacy_rs_dir.join("mods").is_dir() {
        PathBuf::from(&inst.runeschema_mods_dir)
    } else {
        legacy_rs_dir.join("mods")
    };
    let paks_dir = Path::new(&inst.paks_dir);
    let pak_mods_dir = Path::new(&inst.mods_pak_dir);
    let logic_mods_dir = paks_dir.join("LogicMods");

    // Collect every target path currently owned by our launcher's deployment manifest for this store
    let mut managed_targets: HashSet<String> = HashSet::new();
    if let Some(dd) = data_dir {
        if let Ok(Some(mf)) = read_manifest_for_platform(dd, detected_platform) {
            for e in mf.entries {
                if e.link_type == "managed_dir" {
                    // Creating an empty Mods root doesn't give us ownership of its children.
                    continue;
                }
                let target = Path::new(&e.target_path);
                managed_targets.insert(norm_path_key(target));
                if e.lane == Some(ModLane::Ue4ssCore) {
                    // Bundled mods deploy as individual files. The scanner lists their folders.
                    if let Ok(rel) = target.strip_prefix(ue4ss_mods_dir) {
                        let mut parts = rel.iter();
                        if let (Some(name), Some(_)) = (parts.next(), parts.next()) {
                            if !name.eq_ignore_ascii_case("RuneSchema") {
                                managed_targets.insert(norm_path_key(&ue4ss_mods_dir.join(name)));
                            }
                        }
                    }
                }
            }
        }
    }

    let is_path_managed = |p: &Path| -> bool {
        let key = norm_path_key(p);
        if managed_targets.contains(&key) {
            return true;
        }
        // Also treat files directly inside a managed junction/dir as managed if parent is tracked
        p.parent()
            .map(|par| managed_targets.contains(&norm_path_key(par)))
            .unwrap_or(false)
    };

    // Detect external mod managers (e.g., Vortex deployment markers)
    let external_manager = detect_external_manager(&[
        bin_dir,
        ue4ss_dir,
        ue4ss_mods_dir,
        paks_dir,
        pak_mods_dir,
        Path::new(&inst.root_path),
    ]);

    // 1. UE4SS Core (modern ue4ss/ OR legacy flat Win64|WinGDK/UE4SS.dll + proxy dll + UE4SS_Signatures)
    let proxy_dlls = ["dwmapi.dll", "xinput1_3.dll"];
    let found_proxy = proxy_dlls.iter().find(|dll| bin_dir.join(dll).is_file());
    let ue4ss_sigs_nested = ue4ss_dir.join("UE4SS_Signatures");
    let ue4ss_sigs_flat = bin_dir.join("UE4SS_Signatures");
    let ue4ss_sig_count =
        count_lua_files(&ue4ss_sigs_nested) + count_lua_files(&ue4ss_sigs_flat);

    let has_ue4ss_core = found_proxy.is_some()
        || ue4ss_dir.join("UE4SS.dll").is_file()
        || ue4ss_dir.join("UE4SS-settings.ini").is_file()
        || bin_dir.join("UE4SS.dll").is_file()
        || bin_dir.join("UE4SS-settings.ini").is_file()
        || ue4ss_sig_count > 0;

    let ue4ss_core_managed = has_ue4ss_core
        && (found_proxy
            .map(|dll| is_path_managed(&bin_dir.join(dll)))
            .unwrap_or(false)
            || is_path_managed(&ue4ss_dir.join("UE4SS.dll"))
            || is_path_managed(&ue4ss_dir.join("UE4SS-settings.ini")));
    let missing_gamepass_sigs =
        detected_platform == GamePlatform::GamePass && has_ue4ss_core && ue4ss_sig_count == 0;

    // 2. RuneSchema Core (in ue4ss/Mods/RuneSchema or legacy Mods/RuneSchema)
    let active_rs_dir = if rs_dir.is_dir() {
        rs_dir
    } else if legacy_rs_dir.is_dir() {
        legacy_rs_dir.as_path()
    } else {
        rs_dir
    };
    let has_runeschema_core = active_rs_dir.is_dir();
    let runeschema_core_managed = has_runeschema_core
        && (is_path_managed(active_rs_dir)
            || is_path_managed(&active_rs_dir.join("Scripts"))
            || is_path_managed(&active_rs_dir.join("mods").join("runeschema.txt")));

    // 3. UE4SS Mods: scan BOTH modern `ue4ss/Mods` AND legacy flat `Binaries/<Win64|WinGDK>/Mods`
    let mut ue4ss_mods = Vec::new();
    let mut seen_ue4ss_names: HashSet<String> = HashSet::new();
    let mut modern_ue_count = 0usize;
    let mut legacy_ue_count = 0usize;

    for (dir, label, is_legacy) in [
        (ue4ss_mods_dir, "ue4ss/Mods", false),
        (legacy_ue4ss_mods_dir.as_path(), "Binaries/Mods (Legacy)", true),
    ] {
        let order_map = parse_loader_list(&dir.join("mods.txt"));
        if let Ok(entries) = std::fs::read_dir(dir) {
            let mut fallback_idx = if is_legacy { 2000i64 } else { 1000i64 };
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                let folder = entry.file_name().to_string_lossy().to_string();
                let lower = folder.to_lowercase();
                if matches!(
                    lower.as_str(),
                    "runeschema" | "shared" | "keybinds" | "bpmodloader"
                ) || lower.starts_with("__")
                {
                    continue;
                }
                if crate::companion::managed(&p) { continue; }
                if !seen_ue4ss_names.insert(lower.clone()) {
                    continue;
                }
                if is_legacy {
                    legacy_ue_count += 1;
                } else {
                    modern_ue_count += 1;
                }
                let (enabled, order) = order_map.get(&lower).copied().unwrap_or_else(|| {
                    fallback_idx += 10;
                    (p.join("enabled.txt").exists(), fallback_idx)
                });
                let managed = is_path_managed(&p);
                ue4ss_mods.push(DetectedImportItem {
                    name: folder.clone(),
                    folder_name: folder,
                    lane: ModLane::Ue4ssMod,
                    enabled,
                    sort_order: order,
                    paths: vec![p.to_string_lossy().to_string()],
                    source_location: label.to_string(),
                    is_managed: managed,
                });
            }
        }
    }
    ue4ss_mods.sort_by_key(|m| (m.sort_order, m.name.to_lowercase()));

    // 4. RuneSchema Sub-Mods (folders AND loose .json/.jsonc files inside RuneSchema/mods)
    let rs_order = parse_loader_list(&rs_mods_dir.join("runeschema.txt"));
    let mut runeschema_mods = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&rs_mods_dir) {
        let mut fallback_idx = 1000i64;
        for entry in entries.flatten() {
            let p = entry.path();
            let raw_name = entry.file_name().to_string_lossy().to_string();
            let lower = raw_name.to_lowercase();
            if lower == "runeschema.txt" || lower.starts_with("__") {
                continue;
            }
            let is_dir = p.is_dir();
            let is_json = p.is_file()
                && matches!(
                    p.extension().and_then(|e| e.to_str()).map(|s| s.to_lowercase()).as_deref(),
                    Some("json" | "jsonc")
                );
            if !is_dir && !is_json {
                continue;
            }
            let stem = if is_dir {
                raw_name.clone()
            } else {
                p.file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&raw_name)
                    .to_string()
            };
            let key = stem.to_lowercase();
            let (enabled, order) = rs_order.get(&key).copied().unwrap_or_else(|| {
                fallback_idx += 10;
                (true, fallback_idx)
            });
            let managed = is_path_managed(&p);
            runeschema_mods.push(DetectedImportItem {
                name: stem.clone(),
                folder_name: stem,
                lane: ModLane::RuneschemaMod,
                enabled,
                sort_order: order,
                paths: vec![p.to_string_lossy().to_string()],
                source_location: "RuneSchema/mods".to_string(),
                is_managed: managed,
            });
        }
    }
    runeschema_mods.sort_by_key(|m| (m.sort_order, m.name.to_lowercase()));

    // 5. Vanilla Paks:
    //    (a) Content/Paks/~mods (RECURSIVE so nested mod subfolders like ~mods/MyMod/*.pak are found!)
    //    (b) Content/Paks/LogicMods (UE4SS Blueprint LogicMod paks)
    //    (c) Loose non-vanilla *.pak/*.utoc/*.ucas/*.sig dropped directly into Content/Paks/
    let mut pak_groups: HashMap<String, (String, Vec<PathBuf>)> = HashMap::new();
    let mut tilde_mods_count = 0usize;
    let mut logic_mods_count = 0usize;
    let mut loose_paks_count = 0usize;

    if pak_mods_dir.is_dir() {
        for entry in WalkDir::new(pak_mods_dir).into_iter().flatten() {
            if !entry.file_type().is_file() {
                continue;
            }
            let p = entry.path().to_path_buf();
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if matches!(ext.as_str(), "pak" | "utoc" | "ucas" | "sig") {
                // If nested inside a subfolder of ~mods, group by subfolder or file stem
                let rel = p.strip_prefix(pak_mods_dir).unwrap_or(&p);
                let stem = if rel.components().count() > 1 {
                    rel.components()
                        .next()
                        .map(|c| c.as_os_str().to_string_lossy().to_string())
                        .unwrap_or_else(|| {
                            p.file_stem()
                                .and_then(|s| s.to_str())
                                .unwrap_or("Mod")
                                .to_string()
                        })
                } else {
                    p.file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("Mod")
                        .to_string()
                };
                if ext == "pak" {
                    tilde_mods_count += 1;
                }
                pak_groups
                    .entry(stem)
                    .or_insert_with(|| ("Content/Paks/~mods".into(), Vec::new()))
                    .1
                    .push(p);
            }
        }
    }

    if logic_mods_dir.is_dir() {
        for entry in WalkDir::new(&logic_mods_dir).into_iter().flatten() {
            if !entry.file_type().is_file() {
                continue;
            }
            let p = entry.path().to_path_buf();
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if matches!(ext.as_str(), "pak" | "utoc" | "ucas" | "sig") {
                let stem = p
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("LogicMod")
                    .to_string();
                if ext == "pak" {
                    logic_mods_count += 1;
                }
                pak_groups
                    .entry(format!("{stem} (LogicMod)"))
                    .or_insert_with(|| ("Content/Paks/LogicMods".into(), Vec::new()))
                    .1
                    .push(p);
            }
        }
    }

    if let Ok(entries) = std::fs::read_dir(paks_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let fname_lower = entry.file_name().to_string_lossy().to_lowercase();
            if is_vanilla_pak_name(&fname_lower) {
                continue;
            }
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if matches!(ext.as_str(), "pak" | "utoc" | "ucas" | "sig") {
                let stem = p
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("LoosePak")
                    .to_string();
                if ext == "pak" {
                    loose_paks_count += 1;
                }
                pak_groups
                    .entry(stem)
                    .or_insert_with(|| ("Content/Paks (Loose)".into(), Vec::new()))
                    .1
                    .push(p);
            }
        }
    }

    let mut sorted_stems: Vec<String> = pak_groups.keys().cloned().collect();
    sorted_stems.sort_by_key(|s| s.to_lowercase());
    let pak_mods: Vec<DetectedImportItem> = sorted_stems
        .into_iter()
        .enumerate()
        .map(|(idx, stem)| {
            let (loc, files) = pak_groups.remove(&stem).unwrap_or_default();
            let all_managed = !files.is_empty() && files.iter().all(|f| is_path_managed(f));
            DetectedImportItem {
                name: stem.clone(),
                folder_name: stem,
                lane: ModLane::VanillaPak,
                enabled: true,
                sort_order: (idx as i64) * 10,
                paths: files
                    .into_iter()
                    .map(|p| p.to_string_lossy().to_string())
                    .collect(),
                source_location: loc,
                is_managed: all_managed,
            }
        })
        .collect();

    let world_save_count = count_files_in_dir(Path::new(&inst.saves_dir));
    let char_save_count = inst
        .character_saves_dir
        .as_deref()
        .map(|d| count_files_in_dir(Path::new(d)))
        .unwrap_or(0);
    let has_engine_ini = Path::new(&inst.config_dir).join("Engine.ini").is_file();

    // Tally managed vs unmanaged items so UI can show an exact Takeover banner!
    let mut unmanaged_count = 0usize;
    let mut managed_count = 0usize;
    if has_ue4ss_core {
        if ue4ss_core_managed {
            managed_count += 1;
        } else {
            unmanaged_count += 1;
        }
    }
    if has_runeschema_core {
        if runeschema_core_managed {
            managed_count += 1;
        } else {
            unmanaged_count += 1;
        }
    }
    for item in ue4ss_mods
        .iter()
        .chain(runeschema_mods.iter())
        .chain(pak_mods.iter())
    {
        if item.is_managed {
            managed_count += 1;
        } else {
            unmanaged_count += 1;
        }
    }

    let mut discovered_dirs = vec![
        DiscoveredModDir {
            label: "UE4SS Mods".into(),
            path: ue4ss_mods_dir.to_string_lossy().to_string(),
            exists: ue4ss_mods_dir.is_dir(),
            item_count: modern_ue_count,
            is_legacy_layout: false,
        },
        DiscoveredModDir {
            label: "RuneSchema Mods".into(),
            path: rs_mods_dir.to_string_lossy().to_string(),
            exists: rs_mods_dir.is_dir(),
            item_count: runeschema_mods.len(),
            is_legacy_layout: false,
        },
        DiscoveredModDir {
            label: "Vanilla Paks (~mods)".into(),
            path: pak_mods_dir.to_string_lossy().to_string(),
            exists: pak_mods_dir.is_dir(),
            item_count: tilde_mods_count,
            is_legacy_layout: false,
        },
    ];
    if ue4ss_sigs_nested.is_dir() || ue4ss_sigs_flat.is_dir() || detected_platform == GamePlatform::GamePass {
        let active_sigs_path = if ue4ss_sigs_nested.is_dir() || !ue4ss_sigs_flat.is_dir() {
            &ue4ss_sigs_nested
        } else {
            &ue4ss_sigs_flat
        };
        discovered_dirs.push(DiscoveredModDir {
            label: if detected_platform == GamePlatform::GamePass {
                "UE4SS Signatures (Required for Game Pass)".into()
            } else {
                "UE4SS Signatures".into()
            },
            path: active_sigs_path.to_string_lossy().to_string(),
            exists: ue4ss_sigs_nested.is_dir() || ue4ss_sigs_flat.is_dir(),
            item_count: ue4ss_sig_count,
            is_legacy_layout: ue4ss_sigs_flat.is_dir() && !ue4ss_sigs_nested.is_dir(),
        });
    }
    if legacy_ue4ss_mods_dir.is_dir() || legacy_ue_count > 0 {
        discovered_dirs.push(DiscoveredModDir {
            label: "Legacy Flat UE4SS Mods".into(),
            path: legacy_ue4ss_mods_dir.to_string_lossy().to_string(),
            exists: legacy_ue4ss_mods_dir.is_dir(),
            item_count: legacy_ue_count,
            is_legacy_layout: true,
        });
    }
    if logic_mods_dir.is_dir() || logic_mods_count > 0 {
        discovered_dirs.push(DiscoveredModDir {
            label: "Blueprint LogicMods".into(),
            path: logic_mods_dir.to_string_lossy().to_string(),
            exists: logic_mods_dir.is_dir(),
            item_count: logic_mods_count,
            is_legacy_layout: false,
        });
    }
    if loose_paks_count > 0 {
        discovered_dirs.push(DiscoveredModDir {
            label: "Loose Custom Paks (Content/Paks)".into(),
            path: paks_dir.to_string_lossy().to_string(),
            exists: true,
            item_count: loose_paks_count,
            is_legacy_layout: true,
        });
    }

    GameImportPreview {
        game_dir: game_dir.to_string_lossy().to_string(),
        normalized_root: inst.root_path,
        platform: detected_platform,
        detected_platform,
        is_valid: inst.is_valid,
        has_ue4ss_core,
        ue4ss_core_managed,
        ue4ss_sig_count,
        missing_gamepass_sigs,
        has_runeschema_core,
        runeschema_core_managed,
        ue4ss_mods,
        runeschema_mods,
        pak_mods,
        world_save_count,
        char_save_count,
        has_engine_ini,
        unmanaged_count,
        managed_count,
        external_manager,
        discovered_dirs,
    }
}

pub fn import_game_as_profile(
    db: &Database,
    data_dir: &Path,
    staging_root: &Path,
    backups_root: &Path,
    req: &ImportGameRequest,
    skip_running_check: bool,
) -> AppResult<GameImportResult> {
    import_game_as_profile_with_progress(
        db,
        data_dir,
        staging_root,
        backups_root,
        req,
        skip_running_check,
        |_| {},
    )
}

pub fn import_game_as_profile_with_progress<F>(
    db: &Database,
    data_dir: &Path,
    staging_root: &Path,
    backups_root: &Path,
    req: &ImportGameRequest,
    skip_running_check: bool,
    mut on_progress: F,
) -> AppResult<GameImportResult>
where
    F: FnMut(TakeoverProgressEvent),
{
    let mut emit = |stage: &str, percent: u8, detail: String| {
        on_progress(TakeoverProgressEvent {
            stage: stage.into(),
            percent,
            detail,
        });
    };

    emit("scanning", 5, "Scanning game & mod directories...".into());
    let game_dir = Path::new(&req.game_dir);
    let effective_platform = infer_platform_from_path(game_dir, req.platform);
    let inst = build_installation(effective_platform, game_dir);
    if !inst.is_valid {
        return Err(AppError::Config(format!(
            "Not a valid Dragonwilds {:?} game folder: {}",
            effective_platform, req.game_dir
        )));
    }

    let preview = preview_game_import(game_dir, effective_platform, Some(data_dir));
    let profile_name = if req.profile_name.trim().is_empty() {
        format!("Imported ({:?})", effective_platform)
    } else {
        req.profile_name.trim().to_string()
    };

    let mut profile = db.create_profile(
        &profile_name,
        &format!("Adopted from {}", inst.root_path),
        false,
        None,
    )?;
    db.set_profile_store(&profile.id, effective_platform)?;
    profile.store_platform = effective_platform;
    profile.target_stores = vec![effective_platform];

    let now = Utc::now().to_rfc3339();
    let mut imported_mods_count = 0usize;
    let mut cleanup_dirs: Vec<PathBuf> = Vec::new();
    let mut cleanup_files: Vec<PathBuf> = Vec::new();

    let bin_dir = Path::new(&inst.binaries_dir);
    let ue4ss_dir = Path::new(&inst.ue4ss_dir);
    let ue4ss_mods_dir = Path::new(&inst.ue4ss_mods_dir);
    let legacy_ue4ss_mods_dir = bin_dir.join("Mods");
    let rs_dir = if Path::new(&inst.runeschema_dir).is_dir() {
        PathBuf::from(&inst.runeschema_dir)
    } else {
        legacy_ue4ss_mods_dir.join("RuneSchema")
    };
    let rs_mods_dir = rs_dir.join("mods");

    let total_mod_steps = (if preview.has_ue4ss_core { 1 } else { 0 })
        + (if preview.has_runeschema_core { 1 } else { 0 })
        + preview.ue4ss_mods.len()
        + preview.runeschema_mods.len()
        + preview.pak_mods.len();
    let mut done_mod_steps = 0usize;

    if req.import_mods {
        // 1. Import UE4SS Core (dwmapi.dll / xinput1_3.dll + ue4ss/ excluding Mods/ and logs,
        //    plus legacy flat Win64/UE4SS.dll & UE4SS-settings.ini)
        if !req.keep_loaders && preview.has_ue4ss_core {
            done_mod_steps += 1;
            emit(
                "staging",
                12,
                format!("Staging UE4SS Core ({done_mod_steps}/{total_mod_steps})..."),
            );
            let mod_id = Uuid::new_v4().to_string();
            let dst = staging_root.join("mods").join(&mod_id);
            std::fs::create_dir_all(&dst)?;

            for proxy in ["dwmapi.dll", "xinput1_3.dll"] {
                let p = bin_dir.join(proxy);
                if p.is_file() {
                    fast_stage_file(&p, &dst.join(proxy))?;
                    cleanup_files.push(p);
                }
            }

            let ue4ss_dst = dst.join("ue4ss");
            if ue4ss_dir.is_dir() {
                std::fs::create_dir_all(&ue4ss_dst)?;
                if let Ok(rd) = std::fs::read_dir(ue4ss_dir) {
                    for child in rd.flatten() {
                        let cname = child.file_name();
                        let clower = cname.to_string_lossy().to_lowercase();
                        if clower == "mods" || is_transient_ue4ss_file(&clower) {
                            continue;
                        }
                        let cpath = child.path();
                        let ctarget = ue4ss_dst.join(&cname);
                        if cpath.is_dir() {
                            fast_stage_dir_recursive(&cpath, &ctarget)?;
                            cleanup_dirs.push(cpath);
                        } else if cpath.is_file() {
                            fast_stage_file(&cpath, &ctarget)?;
                            cleanup_files.push(cpath);
                        }
                    }
                }
            }
            // Legacy flat UE4SS files & Game Pass UE4SS_Signatures/CustomGameConfigs directly in Win64/ or WinGDK/
            for legacy_file in [
                "UE4SS.dll",
                "UE4SS-settings.ini",
                "MemberVariableLayout.ini",
                "VTableLayout.ini",
            ] {
                let p = bin_dir.join(legacy_file);
                if p.is_file() {
                    std::fs::create_dir_all(&ue4ss_dst)?;
                    let target = ue4ss_dst.join(legacy_file);
                    if !target.exists() {
                        fast_stage_file(&p, &target)?;
                    }
                    cleanup_files.push(p);
                }
            }
            for flat_subdir in ["UE4SS_Signatures", "CustomGameConfigs"] {
                let p = bin_dir.join(flat_subdir);
                if p.is_dir() {
                    std::fs::create_dir_all(&ue4ss_dst)?;
                    let target = ue4ss_dst.join(flat_subdir);
                    fast_stage_dir_recursive(&p, &target)?;
                    cleanup_dirs.push(p);
                }
            }

            let mut ue_tags = vec!["Adopted".into(), "UE4SS".into()];
            if effective_platform == GamePlatform::GamePass {
                ue_tags.push("WinGDK".into());
                ue_tags.push("GamePass".into());
            } else {
                ue_tags.push("Win64".into());
            }
            if preview.ue4ss_sig_count > 0 {
                ue_tags.push("Signatures".into());
            }

            let rec = ModRecord {
                id: mod_id,
                name: format!(
                    "UE4SS ({} Adopted{})",
                    effective_platform.binary_subdir(),
                    if preview.ue4ss_sig_count > 0 { " + Sigs" } else { "" }
                ),
                folder_name: "UE4SS".into(),
                version: "Adopted".into(),
                author: "RE-UE4SS".into(),
                lane: ModLane::Ue4ssCore,
                is_master: true,
                staging_path: dst.to_string_lossy().to_string(),
                archive_name: None,
                nexus_mod_id: None,
                nexus_file_id: None,
                nexus_url: None,
                endorse_status: EndorseStatus::Unknown,
                launched_with_mod: false,
                fomod_choices_json: None,
                tags: ue_tags,
                installed_at: now.clone(),
            };
            db.insert_mod(&rec, Some(&profile.id))?;
            imported_mods_count += 1;
        }

        // 2. Import RuneSchema Core (excluding mods/)
        if !req.keep_loaders && preview.has_runeschema_core && rs_dir.is_dir() {
            done_mod_steps += 1;
            emit(
                "staging",
                18,
                format!("Staging RuneSchema Core ({done_mod_steps}/{total_mod_steps})..."),
            );
            let mod_id = Uuid::new_v4().to_string();
            let dst = staging_root.join("mods").join(&mod_id);
            std::fs::create_dir_all(&dst)?;
            if let Ok(rd) = std::fs::read_dir(&rs_dir) {
                for child in rd.flatten() {
                    let cname = child.file_name();
                    if cname.to_string_lossy().eq_ignore_ascii_case("mods") {
                        continue;
                    }
                    let cpath = child.path();
                    let ctarget = dst.join(&cname);
                    if cpath.is_dir() {
                        fast_stage_dir_recursive(&cpath, &ctarget)?;
                        cleanup_dirs.push(cpath);
                    } else if cpath.is_file() {
                        fast_stage_file(&cpath, &ctarget)?;
                        cleanup_files.push(cpath);
                    }
                }
            }
            let rec = ModRecord {
                id: mod_id,
                name: "RuneSchema (Adopted)".into(),
                folder_name: "RuneSchema".into(),
                version: "Adopted".into(),
                author: "RuneSchema".into(),
                lane: ModLane::RuneschemaCore,
                is_master: true,
                staging_path: dst.to_string_lossy().to_string(),
                archive_name: None,
                nexus_mod_id: None,
                nexus_file_id: None,
                nexus_url: None,
                endorse_status: EndorseStatus::Unknown,
                launched_with_mod: false,
                fomod_choices_json: None,
                tags: vec!["Adopted".into(), "RuneSchema".into()],
                installed_at: now.clone(),
            };
            db.insert_mod(&rec, Some(&profile.id))?;
            imported_mods_count += 1;
        }

        // 3. Import UE4SS Mods + RuneSchema Sub-Mods (folders OR single json files)
        for item in preview
            .ue4ss_mods
            .iter()
            .chain(preview.runeschema_mods.iter())
        {
            if req.keep_loaders && item.lane == ModLane::Ue4ssMod
                && (crate::loader_setup::bundled_mod(&item.folder_name)
                    || item.folder_name.eq_ignore_ascii_case("SettingsMenu")
                    || item.folder_name.eq_ignore_ascii_case("shared")) { continue; }
            let Some(src_str) = item.paths.first() else {
                continue;
            };
            done_mod_steps += 1;
            let pct = 20 + ((done_mod_steps * 40) / total_mod_steps.max(1)) as u8;
            emit(
                "staging",
                pct.min(60),
                format!("Staging {} ({done_mod_steps}/{total_mod_steps})...", item.name),
            );

            let src = Path::new(src_str);
            let mod_id = Uuid::new_v4().to_string();
            let dst = staging_root.join("mods").join(&mod_id);
            if src.is_dir() {
                let verify = req.keep_loaders && req.convert_to_managed_junctions;
                let before = verify.then(|| crate::profile_links::index(src)).transpose()?;
                fast_stage_dir_recursive(src, &dst)?;
                if let Some(before) = before {
                    if before != crate::profile_links::index(&dst)? || before != crate::profile_links::index(src)? {
                        return Err(AppError::Other("Mod files changed during import. Originals kept.".into()));
                    }
                }
                cleanup_dirs.push(src.to_path_buf());
            } else if src.is_file() {
                std::fs::create_dir_all(&dst)?;
                if let Some(fname) = src.file_name() {
                    fast_stage_file(src, &dst.join(fname))?;
                }
                cleanup_files.push(src.to_path_buf());
            } else {
                continue;
            }

            let identity = crate::mod_identity::read(&dst);
            let rec = ModRecord {
                id: mod_id.clone(),
                name: identity.as_ref().and_then(|id| id.name.clone()).unwrap_or_else(|| item.name.clone()),
                folder_name: item.folder_name.clone(),
                version: identity.as_ref().and_then(|id| id.version.clone()).unwrap_or_else(|| "Adopted".into()),
                author: identity.as_ref().and_then(|id| id.author.clone()).unwrap_or_default(),
                lane: item.lane,
                is_master: false,
                staging_path: dst.to_string_lossy().to_string(),
                archive_name: None,
                nexus_mod_id: identity.as_ref().and_then(|id| id.nexus_id()),
                nexus_file_id: identity.as_ref().filter(|id| id.nexus_id().is_some()).and_then(|id| id.file_id),
                nexus_url: identity.as_ref().filter(|id| id.provider.as_deref() == Some("nexus"))
                    .and_then(|id| id.project_url.clone().or_else(|| id.nexus_id().map(|project| format!("https://www.nexusmods.com/runescapedragonwilds/mods/{project}")))),
                endorse_status: EndorseStatus::Unknown,
                launched_with_mod: false,
                fomod_choices_json: None,
                tags: vec!["Adopted".into()],
                installed_at: now.clone(),
            };
            db.insert_mod(&rec, Some(&profile.id))?;
            db.set_profile_mod_enabled(&profile.id, &mod_id, item.enabled)?;
            imported_mods_count += 1;
        }

        // 4. Import Vanilla Paks (~mods including nested subfolders, LogicMods, loose Paks)
        for item in &preview.pak_mods {
            done_mod_steps += 1;
            let pct = 20 + ((done_mod_steps * 45) / total_mod_steps.max(1)) as u8;
            emit(
                "staging",
                pct.min(65),
                format!("Staging pak {} ({done_mod_steps}/{total_mod_steps})...", item.name),
            );
            let mod_id = Uuid::new_v4().to_string();
            let dst = staging_root.join("mods").join(&mod_id);
            std::fs::create_dir_all(&dst)?;
            for file_str in &item.paths {
                let src = Path::new(file_str);
                if let Some(fname) = src.file_name() {
                    fast_stage_file(src, &dst.join(fname))?;
                    cleanup_files.push(src.to_path_buf());
                }
            }
            let rec = ModRecord {
                id: mod_id.clone(),
                name: item.name.clone(),
                folder_name: item.folder_name.clone(),
                version: "Adopted".into(),
                author: String::new(),
                lane: ModLane::VanillaPak,
                is_master: false,
                staging_path: dst.to_string_lossy().to_string(),
                archive_name: None,
                nexus_mod_id: None,
                nexus_file_id: None,
                nexus_url: None,
                endorse_status: EndorseStatus::Unknown,
                launched_with_mod: false,
                fomod_choices_json: None,
                tags: vec!["Adopted".into(), "Pak".into()],
                installed_at: now.clone(),
            };
            db.insert_mod(&rec, Some(&profile.id))?;
            imported_mods_count += 1;
        }
    }

    // 5. Import Saves into Profile Vault + Safety Snapshot
    let mut imported_saves = false;
    if req.import_saves && (preview.world_save_count > 0 || preview.char_save_count > 0) {
        emit("saves", 72, "Backing up World & Character saves...".into());
        let _ = create_save_backup(db, &inst, backups_root, &profile.id, "adopted_initial");
        if effective_platform != GamePlatform::GamePass {
            let vault = backups_root.join("profile_saves").join(&profile.id);
            let live_games = Path::new(&inst.saves_dir);
            if live_games.exists() {
                copy_dir_recursive(live_games, &vault.join("SaveGames"))?;
            }
            if let Some(ref cdir) = inst.character_saves_dir {
                let live_chars = Path::new(cdir);
                if live_chars.exists() {
                    copy_dir_recursive(live_chars, &vault.join("SaveCharacters"))?;
                }
            }
        }
        imported_saves = true;
    }

    // 6. Import Engine.ini custom content
    let mut imported_engine_ini = false;
    if req.import_engine_ini && preview.has_engine_ini {
        let ini_path = Path::new(&inst.config_dir).join("Engine.ini");
        if let Ok(content) = std::fs::read_to_string(&ini_path) {
            if !content.trim().is_empty() {
                profile.custom_engine_ini = content;
                profile = db.update_profile(&profile)?;
                imported_engine_ini = true;
            }
        }
    }

    // 7. Take Over Mod Directory: safely quarantine original unmanaged files/folders
    //    into backups/takeover_quarantine/<timestamp>/ (100% reversible!) and immediately
    //    deploy managed NTFS junctions + hardlinks + generated mods.txt/runeschema.txt!
    let mut converted_to_junctions = false;
    let mut quarantine_path: Option<String> = None;
    if req.convert_to_managed_junctions && req.import_mods {
        emit(
            "quarantine",
            82,
            "Moving original unmanaged files into safety quarantine...".into(),
        );
        let stamp = Utc::now().format("%Y%m%d_%H%M%S").to_string();
        let q_root = backups_root.join("takeover_quarantine").join(format!(
            "{}_{}",
            effective_platform.as_str(),
            stamp
        ));
        let mut quarantined_any = false;

        // Also include unmanaged loader lists & Vortex markers in safe cleanup
        for extra_file in [
            ue4ss_mods_dir.join("mods.txt"),
            legacy_ue4ss_mods_dir.join("mods.txt"),
            rs_mods_dir.join("runeschema.txt"),
            bin_dir.join("vortex.deployment.json"),
            ue4ss_mods_dir.join("vortex.deployment.json"),
            Path::new(&inst.mods_pak_dir).join("vortex.deployment.json"),
        ] {
            if !req.keep_loaders && extra_file.is_file() {
                cleanup_files.push(extra_file);
            }
        }

        let game_root_path = Path::new(&inst.root_path);
        for f in cleanup_files {
            if f.is_file() {
                quarantine_move_file(&f, game_root_path, &q_root)?;
                quarantined_any = true;
            }
        }
        for d in cleanup_dirs {
            if crate::deployer::is_dir_link(&d) {
                let _ = crate::deployer::remove_dir_link(&d);
            } else if d.is_dir() {
                quarantine_move_dir(&d, game_root_path, &q_root)?;
                quarantined_any = true;
            }
        }

        // Remove empty leftover nested subfolders inside ~mods and legacy Win64/Mods
        prune_empty_subdirs(Path::new(&inst.mods_pak_dir));
        prune_empty_subdirs(&legacy_ue4ss_mods_dir);
        if legacy_ue4ss_mods_dir.is_dir() {
            let _ = std::fs::remove_dir(&legacy_ue4ss_mods_dir);
        }

        if quarantined_any {
            quarantine_path = Some(q_root.to_string_lossy().to_string());
        }

        emit(
            "deploying",
            92,
            "Deploying managed NTFS junctions & load order...".into(),
        );
        deploy_profile(db, data_dir, &inst, &profile.id, skip_running_check)?;
        converted_to_junctions = true;
    }

    emit("done", 100, "Directory takeover complete!".into());

    Ok(GameImportResult {
        profile: db.get_profile(&profile.id)?,
        imported_mods_count,
        imported_saves,
        imported_engine_ini,
        converted_to_junctions,
        quarantine_path,
    })
}

fn quarantine_move_file(src: &Path, root: &Path, q_root: &Path) -> AppResult<()> {
    let rel = src
        .strip_prefix(root)
        .unwrap_or_else(|_| Path::new(src.file_name().unwrap_or_default()));
    let dst = q_root.join(rel);
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if std::fs::rename(src, &dst).is_err() {
        let digest=crate::deployer::quick_sha256(src)?;
        std::fs::copy(src, &dst)?;
        if crate::deployer::quick_sha256(&dst)?!=digest || crate::deployer::quick_sha256(src)?!=digest {
            return Err(AppError::Config("File changed during backup. Original kept.".into()));
        }
        std::fs::remove_file(src)?;
    }
    Ok(())
}

fn quarantine_move_dir(src: &Path, root: &Path, q_root: &Path) -> AppResult<()> {
    let rel = src
        .strip_prefix(root)
        .unwrap_or_else(|_| Path::new(src.file_name().unwrap_or_default()));
    let dst = q_root.join(rel);
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if std::fs::rename(src, &dst).is_err() {
        let before=crate::profile_links::index(src)?;
        copy_dir_recursive(src, &dst)?;
        if before!=crate::profile_links::index(&dst)? || before!=crate::profile_links::index(src)? {
            return Err(AppError::Config("Folder changed during backup. Original kept.".into()));
        }
        std::fs::remove_dir_all(src)?;
    }
    Ok(())
}

fn prune_empty_subdirs(dir: &Path) {
    if !dir.is_dir() {
        return;
    }
    let mut subdirs: Vec<PathBuf> = WalkDir::new(dir)
        .min_depth(1)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_dir())
        .map(|e| e.path().to_path_buf())
        .collect();
    subdirs.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
    for sub in subdirs {
        let _ = std::fs::remove_dir(sub);
    }
}

fn detect_external_manager(dirs: &[&Path]) -> Option<String> {
    for dir in dirs {
        if dir.join("vortex.deployment.json").is_file()
            || dir.join("__folder_managed_by_vortex").is_file()
        {
            return Some("Vortex".into());
        }
    }
    None
}

fn parse_loader_list(path: &Path) -> HashMap<String, (bool, i64)> {
    let mut map = HashMap::new();
    let Ok(text) = std::fs::read_to_string(path) else {
        return map;
    };
    let mut order = 0i64;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        if let Some((name, flag)) = line.split_once(':') {
            let key = name.trim().to_lowercase();
            let enabled = flag.trim() != "0";
            order += 10;
            map.insert(key, (enabled, order));
        }
    }
    map
}

fn count_lua_files(dir: &Path) -> usize {
    if !dir.is_dir() {
        return 0;
    }
    WalkDir::new(dir)
        .into_iter()
        .flatten()
        .filter(|e| {
            e.file_type().is_file()
                && e.path()
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .map(|ext| ext.eq_ignore_ascii_case("lua"))
                    .unwrap_or(false)
        })
        .count()
}

fn count_files_in_dir(dir: &Path) -> usize {
    if !dir.exists() {
        return 0;
    }
    WalkDir::new(dir)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_file())
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn imports_existing_modded_game_folder_with_mods_order_and_saves() {
        let tmp = tempdir().unwrap();
        let game = tmp.path().join("RSDragonwilds");
        let bin = game.join("RSDragonwilds/Binaries/Win64");
        let ue_mods = bin.join("ue4ss/Mods");
        let legacy_mods = bin.join("Mods");
        let rs_mods = ue_mods.join("RuneSchema/mods");
        let pak_mods = game.join("RSDragonwilds/Content/Paks/~mods");
        let nested_pak = pak_mods.join("NestedPack");
        let logic_mods = game.join("RSDragonwilds/Content/Paks/LogicMods");

        std::fs::create_dir_all(ue_mods.join("CoolLua/Scripts")).unwrap();
        std::fs::create_dir_all(legacy_mods.join("LegacyMod/Scripts")).unwrap();
        std::fs::write(bin.join("dwmapi.dll"), b"DWM").unwrap();
        std::fs::write(bin.join("ue4ss/UE4SS.dll"), b"UE4SS").unwrap();
        std::fs::write(bin.join("vortex.deployment.json"), b"{}").unwrap();
        std::fs::write(ue_mods.join("CoolLua/Scripts/main.lua"), b"-- lua").unwrap();
        std::fs::write(legacy_mods.join("LegacyMod/Scripts/main.lua"), b"-- old").unwrap();
        std::fs::write(legacy_mods.join("LegacyMod/enabled.txt"), b"").unwrap();
        std::fs::write(ue_mods.join("mods.txt"), "RuneSchema : 1\nCoolLua : 1\n").unwrap();

        std::fs::create_dir_all(rs_mods.join("BetterRecipes")).unwrap();
        std::fs::write(rs_mods.join("BetterRecipes/mod.json"), b"{}").unwrap();
        std::fs::write(rs_mods.join("runeschema.txt"), "BetterRecipes : 1\n").unwrap();

        std::fs::create_dir_all(&nested_pak).unwrap();
        std::fs::write(nested_pak.join("BiggerStacks_P.pak"), b"PAK").unwrap();
        std::fs::write(nested_pak.join("BiggerStacks_P.utoc"), b"UTOC").unwrap();

        std::fs::create_dir_all(&logic_mods).unwrap();
        std::fs::write(logic_mods.join("MyBpMod.pak"), b"BP").unwrap();

        let data_dir = tmp.path().join("data");
        let preview = preview_game_import(&game, GamePlatform::Steam, Some(&data_dir));
        assert!(preview.has_ue4ss_core);
        assert!(preview.has_runeschema_core);
        assert_eq!(preview.external_manager.as_deref(), Some("Vortex"));
        assert_eq!(preview.ue4ss_mods.len(), 2); // CoolLua + LegacyMod
        assert_eq!(preview.runeschema_mods.len(), 1);
        assert_eq!(preview.pak_mods.len(), 2); // NestedPack + MyBpMod (LogicMod)
        assert_eq!(preview.unmanaged_count, 7);
        assert_eq!(preview.managed_count, 0);

        let db = Database::open_in_memory().unwrap();
        let res = import_game_as_profile(
            &db,
            &data_dir,
            &tmp.path().join("staging"),
            &tmp.path().join("backups"),
            &ImportGameRequest {
                game_dir: game.to_string_lossy().to_string(),
                platform: GamePlatform::Steam,
                profile_name: "My Existing Steam Setup".into(),
                import_mods: true,
                import_saves: false,
                import_engine_ini: false,
                convert_to_managed_junctions: true,
                keep_loaders: false,
            },
            true,
        )
        .unwrap();

        assert_eq!(res.imported_mods_count, 7);
        assert!(res.converted_to_junctions);
        assert!(res.quarantine_path.is_some());
        assert!(crate::deployer::is_dir_link(&ue_mods.join("CoolLua")));
        assert!(crate::deployer::is_dir_link(&ue_mods.join("LegacyMod")));
        assert!(crate::deployer::is_dir_link(&rs_mods.join("BetterRecipes")));

        // After takeover, scanning again should report 0 unmanaged items!
        let post_preview = preview_game_import(&game, GamePlatform::Steam, Some(&data_dir));
        assert_eq!(post_preview.unmanaged_count, 0);
        assert!(post_preview.managed_count >= 5);
    }
}
