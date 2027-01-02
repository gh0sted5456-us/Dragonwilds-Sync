use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::game_detect;
use crate::models::{
    DeploymentManifest, GameInstallation, GamePlatform, ProfileModEntry,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

const MANIFEST_FILENAME: &str = "deployment_manifest.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PakConflict {
    pub filename: String,
    pub mod_names: Vec<String>,
    pub winner: String,
}

#[derive(Default, Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeploySummary {
    pub launch_message: Option<String>,
    pub profile_id: String,
    pub profile_name: String,
    pub junctions_created: usize,
    pub hardlinks_created: usize,
    pub copies_created: usize,
    pub generated_files: usize,
    pub pak_conflicts: Vec<PakConflict>,
    pub cross_drive_fallback_used: bool,
    pub warnings: Vec<String>,
}

pub fn manifest_path(data_dir: &Path) -> PathBuf {
    data_dir.join(MANIFEST_FILENAME)
}

pub fn manifest_path_for_platform(data_dir: &Path, platform: GamePlatform) -> PathBuf {
    data_dir.join(format!("deployment_manifest_{}.json", platform.as_str()))
}

pub fn read_manifest(data_dir: &Path) -> AppResult<Option<DeploymentManifest>> {
    let p = manifest_path(data_dir);
    if p.exists() {
        let text = std::fs::read_to_string(p)?;
        return Ok(Some(serde_json::from_str(&text)?));
    }
    for plat in [
        GamePlatform::Steam,
        GamePlatform::GamePass,
        GamePlatform::Epic,
    ] {
        let pp = manifest_path_for_platform(data_dir, plat);
        if pp.exists() {
            let text = std::fs::read_to_string(pp)?;
            return Ok(Some(serde_json::from_str(&text)?));
        }
    }
    Ok(None)
}

/// Reads the deployment manifest for a specific PC store (Steam, Epic, or Game Pass),
/// transparently falling back to the legacy single-store manifest if it matches that platform.
pub fn read_manifest_for_platform(
    data_dir: &Path,
    platform: GamePlatform,
) -> AppResult<Option<DeploymentManifest>> {
    let per_store = manifest_path_for_platform(data_dir, platform);
    if per_store.exists() {
        let text = std::fs::read_to_string(per_store)?;
        return Ok(Some(serde_json::from_str(&text)?));
    }
    if let Some(legacy) = read_manifest(data_dir)? {
        if legacy.platform == platform {
            return Ok(Some(legacy));
        }
    }
    Ok(None)
}

pub fn purge_deployment(data_dir: &Path, skip_running_check: bool) -> AppResult<usize> {
    if !skip_running_check && game_detect::is_game_running() {
        return Err(AppError::GameRunning);
    }
    let Some(manifest) = read_manifest(data_dir)? else {
        return Ok(0);
    };
    let removed = remove_manifest_entries(&manifest)?;
    let mp = manifest_path(data_dir);
    if mp.exists() {
        std::fs::remove_file(mp)?;
    }
    Ok(removed)
}

/// Purges only the specified store's deployment so deploying to Game Pass never wipes Steam (and vice versa).
pub fn purge_deployment_for_platform(
    data_dir: &Path,
    platform: GamePlatform,
    skip_running_check: bool,
) -> AppResult<usize> {
    if !skip_running_check && game_detect::is_game_running() {
        return Err(AppError::GameRunning);
    }
    let Some(manifest) = read_manifest_for_platform(data_dir, platform)? else {
        return Ok(0);
    };
    let removed = remove_manifest_entries(&manifest)?;

    let per_store = manifest_path_for_platform(data_dir, platform);
    if per_store.exists() {
        std::fs::remove_file(per_store)?;
    }
    let legacy = manifest_path(data_dir);
    if legacy.exists() {
        if let Ok(Some(leg_mf)) = read_manifest(data_dir) {
            if leg_mf.platform == platform {
                let _ = std::fs::remove_file(legacy);
            }
        }
    }
    Ok(removed)
}

/// Cross-platform directory link check: NTFS junction on Windows, symlink on Linux/SteamOS.
pub fn is_dir_link(path: &Path) -> bool {
    #[cfg(windows)]
    {
        junction::exists(path).unwrap_or(false)
    }
    #[cfg(unix)]
    {
        std::fs::symlink_metadata(path)
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false)
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = path;
        false
    }
}

/// Cross-platform directory link creation: NTFS junction on Windows, symlink on Linux/SteamOS.
pub fn create_dir_link(src: &Path, dst: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        junction::create(src, dst)
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(src, dst)
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = (src, dst);
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "Directory links unsupported on this OS",
        ))
    }
}

/// Cross-platform directory link removal: deletes NTFS junction on Windows or symlink on Linux/SteamOS.
pub fn remove_dir_link(path: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        junction::delete(path)?;
        if path.is_dir() {
            let _ = std::fs::remove_dir(path);
        }
        Ok(())
    }
    #[cfg(unix)]
    {
        std::fs::remove_file(path)
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = path;
        Ok(())
    }
}

fn remove_manifest_entries(manifest: &DeploymentManifest) -> AppResult<usize> {
    let mut removed = 0usize;
    // Remove in reverse order so nested entries inside generated dirs are removed first
    for entry in manifest.entries.iter().rev() {
        let target = Path::new(&entry.target_path);
        match entry.link_type.as_str() {
            "junction" => {
                if crate::runtime::same_link(Path::new(&entry.source_path), target) {
                    remove_dir_link(target).map_err(|e| {
                        AppError::Deploy(format!(
                            "Failed to remove directory link {}: {e}",
                            target.display()
                        ))
                    })?;
                    removed += 1;
                }
            }
            "generated" | "profile_ini" if entry.loader.as_ref().is_some_and(|l| l.original.is_some()) => {
                if let Some(loader) = entry.loader.as_ref() {
                    if crate::runtime::owns_file(entry) {
                        std::fs::write(target, loader.original.as_deref().unwrap_or(""))?;
                        removed += 1;
                    }
                }
            }
            "hardlink" | "copy" | "generated" | "profile_ini" => {
                if crate::runtime::owns_file(entry) {
                    std::fs::remove_file(target)?;
                    removed += 1;
                }
            }
            "managed_dir" => {
                // Only remove if empty so we never destroy user files
                if target.is_dir() {
                    let _ = std::fs::remove_dir(target);
                }
            }
            _ => {}
        }
    }
    Ok(removed)
}

pub fn deploy_profile(
    db: &Database,
    data_dir: &Path,
    inst: &GameInstallation,
    profile_id: &str,
    skip_running_check: bool,
) -> AppResult<DeploySummary> {
    if !skip_running_check && game_detect::is_game_running() {
        return Err(AppError::GameRunning);
    }
    if !inst.is_valid {
        return Err(AppError::Config(
            "Game installation path is not valid. Check Settings.".into(),
        ));
    }

    let profile = db.get_profile(profile_id)?;
    let mut summary = DeploySummary {
        profile_id: profile.id.clone(),
        profile_name: profile.name.clone(),
        ..Default::default()
    };
    let selection = db.profile_selection(profile_id)?;
    let plan = crate::runtime::build(
        db, profile_id, inst.platform, Path::new(&inst.binaries_dir),
        Path::new(&inst.mods_pak_dir), None, &mut summary,
    )?;
    let needs_loader = plan.needs_loader;
    let current_manifest_path = manifest_path_for_platform(data_dir, inst.platform);
    let existing = read_manifest_for_platform(data_dir, inst.platform)?;
    let previous = existing.as_ref().map(|m| m.entries.clone()).unwrap_or_default();
    std::fs::create_dir_all(data_dir)?;
    plan.apply(Path::new(&inst.root_path), previous, &mut summary, |entries| {
        // Still verify links and reconcile the order on every launch. Keep the
        // previous manifest (and its timestamp) if nothing on disk has changed.
        if current_manifest_path.is_file() && existing.as_ref().is_some_and(|old|
            old.profile_id == profile.id && old.profile_name == profile.name
            && old.platform == inst.platform && old.entries == entries
            && old.selection.as_ref() == Some(&selection)) {
            return Ok(());
        }
        let manifest = DeploymentManifest {
            profile_id: profile.id.clone(), profile_name: profile.name.clone(),
            platform: inst.platform, deployed_at: Utc::now().to_rfc3339(),
            entries, backed_up_vanilla_files: Vec::new(), selection: Some(selection),
        };
        let pending = tempfile::NamedTempFile::new_in(data_dir)?;
        serde_json::to_writer_pretty(pending.as_file(), &manifest)?;
        pending.persist(manifest_path_for_platform(data_dir, inst.platform))
            .map_err(|e| AppError::Io(e.error))?;
        Ok(())
    })?;
    if needs_loader && inst.platform == GamePlatform::GamePass
        && count_lua_in_dir(&Path::new(&inst.ue4ss_dir).join("UE4SS_Signatures")) == 0
        && count_lua_in_dir(&Path::new(&inst.binaries_dir).join("UE4SS_Signatures")) == 0
    {
        summary.warnings.push("Game Pass needs WinGDK UE4SS_Signatures. Install the Game Pass signature pack.".into());
    }
    // Remove legacy single-store manifest if it belonged to this platform
    let legacy = manifest_path(data_dir);
    if legacy.exists() {
        if let Ok(Some(leg_mf)) = read_manifest(data_dir) {
            if leg_mf.platform == inst.platform {
                let _ = std::fs::remove_file(legacy);
            }
        }
    }

    if !profile.is_active {
        db.set_active_profile(&profile.id)?;
    }

    Ok(summary)
}

pub fn format_ordered_pak_filename(prefix: &str, original_filename: &str) -> String {
    // Strip any existing numeric prefix like "010_" to keep filenames clean,
    // and ensure _P suffix is present right before extension for UE5 patch priority.
    let re = regex::Regex::new(r"^\d{3}_").unwrap();
    let stripped = re.replace(original_filename, "");
    let p = Path::new(stripped.as_ref());
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("pak");
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("Mod");

    let patched_stem = if stem.ends_with("_P") || stem.ends_with("_p") {
        stem.to_string()
    } else {
        format!("{stem}_P")
    };
    format!("{prefix}{patched_stem}.{ext}")
}

pub fn generate_ue4ss_mods_txt(
    include_runeschema: bool,
    ue4ss_mods: &[&ProfileModEntry],
) -> String {
    let mut lines = Vec::new();
    lines.push("; Generated by Dragonwilds: Sync".to_string());
    if include_runeschema {
        lines.push("RuneSchema : 1".to_string());
    }
    for entry in ue4ss_mods {
        let flag = if entry.enabled { 1 } else { 0 };
        lines.push(format!("{} : {}", entry.mod_record.folder_name, flag));
    }
    if !ue4ss_mods.iter().any(|e|e.mod_record.folder_name.eq_ignore_ascii_case("Keybinds")) {
        lines.push("; Built-in keybinds".to_string());
        lines.push("Keybinds : 1".to_string());
    }
    lines.join("\r\n") + "\r\n"
}

pub fn generate_runeschema_txt(rs_mods: &[&ProfileModEntry]) -> String {
    let mut lines = Vec::new();
    lines.push("; Generated by Dragonwilds: Sync".to_string());
    for entry in rs_mods {
        let flag = if entry.enabled { 1 } else { 0 };
        lines.push(format!("{} : {}", entry.mod_record.folder_name, flag));
    }
    lines.join("\r\n") + "\r\n"
}

pub fn detect_pak_conflicts(pak_entries: &[&ProfileModEntry]) -> Vec<PakConflict> {
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for entry in pak_entries {
        let src_root = Path::new(&entry.mod_record.staging_path);
        for file in WalkDir::new(src_root)
            .into_iter()
            .flatten()
            .filter(|e| e.file_type().is_file())
        {
            if file
                .path()
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("pak"))
                .unwrap_or(false)
            {
                let key = file.file_name().to_string_lossy().to_lowercase();
                map.entry(key)
                    .or_default()
                    .push(entry.mod_record.name.clone());
            }
        }
    }

    map.into_iter()
        .filter(|(_, mods)| mods.len() > 1)
        .map(|(filename, mod_names)| {
            let winner = mod_names.last().cloned().unwrap_or_default();
            PakConflict {
                filename,
                mod_names,
                winner,
            }
        })
        .collect()
}

fn count_lua_in_dir(dir: &Path) -> usize {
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

pub fn quick_sha256(path: &Path) -> AppResult<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game_detect::build_installation;
    use crate::models::{EndorseStatus, GamePlatform, ModLane, ModRecord};
    use tempfile::tempdir;

    #[test]
    fn deploys_junctions_hardlinks_iostore_paks_and_purges_cleanly() {
        let tmp = tempdir().unwrap();
        let data_dir = tmp.path().join("data");
        let staging_dir = tmp.path().join("staging");
        let game_root = tmp.path().join("RSDragonwilds");
        std::fs::create_dir_all(game_root.join("RSDragonwilds/Binaries/Win64")).unwrap();
        std::fs::create_dir_all(game_root.join("RSDragonwilds/Content/Paks")).unwrap();

        let inst = build_installation(GamePlatform::Steam, &game_root);
        let db = Database::open_in_memory().unwrap();
        let active = db.get_active_profile().unwrap();

        // Stage a RuneSchema Core, a RuneSchema Sub-Mod, a UE4SS Mod, and a Pak+Utoc+Ucas Mod
        let rs_core_dir = staging_dir.join("mods/rs_core");
        std::fs::create_dir_all(rs_core_dir.join("Scripts")).unwrap();
        std::fs::write(rs_core_dir.join("Scripts/main.lua"), "-- rs").unwrap();

        let rs_sub_dir = staging_dir.join("mods/rs_sub");
        std::fs::create_dir_all(&rs_sub_dir).unwrap();
        std::fs::write(rs_sub_dir.join("mod.json"), "{}").unwrap();

        let ue_mod_dir = staging_dir.join("mods/ue_mod");
        std::fs::create_dir_all(ue_mod_dir.join("Scripts")).unwrap();
        std::fs::write(ue_mod_dir.join("Scripts/main.lua"), "-- mod").unwrap();

        let pak_mod_dir = staging_dir.join("mods/pak_mod");
        std::fs::create_dir_all(&pak_mod_dir).unwrap();
        std::fs::write(pak_mod_dir.join("Stacks.pak"), b"PAK").unwrap();
        std::fs::write(pak_mod_dir.join("Stacks.utoc"), b"UTOC").unwrap();
        std::fs::write(pak_mod_dir.join("Stacks.ucas"), b"UCAS").unwrap();

        let now = Utc::now().to_rfc3339();
        let mods = vec![
            ModRecord {
                id: "m1".into(),
                name: "RuneSchema".into(),
                folder_name: "RuneSchema".into(),
                version: "1.0".into(),
                author: "Auth".into(),
                lane: ModLane::RuneschemaCore,
                is_master: true,
                staging_path: rs_core_dir.to_string_lossy().to_string(),
                archive_name: None,
                nexus_mod_id: None,
                nexus_file_id: None,
                nexus_url: None,
                endorse_status: EndorseStatus::Unknown,
                launched_with_mod: false,
                fomod_choices_json: None,
                tags: Vec::new(),
                installed_at: now.clone(),
            },
            ModRecord {
                id: "m2".into(),
                name: "CustomRecipes".into(),
                folder_name: "CustomRecipes".into(),
                version: "1.0".into(),
                author: "Auth".into(),
                lane: ModLane::RuneschemaMod,
                is_master: false,
                staging_path: rs_sub_dir.to_string_lossy().to_string(),
                archive_name: None,
                nexus_mod_id: None,
                nexus_file_id: None,
                nexus_url: None,
                endorse_status: EndorseStatus::Unknown,
                launched_with_mod: false,
                fomod_choices_json: None,
                tags: Vec::new(),
                installed_at: now.clone(),
            },
            ModRecord {
                id: "m3".into(),
                name: "BetterCamera".into(),
                folder_name: "BetterCamera".into(),
                version: "1.0".into(),
                author: "Auth".into(),
                lane: ModLane::Ue4ssMod,
                is_master: false,
                staging_path: ue_mod_dir.to_string_lossy().to_string(),
                archive_name: None,
                nexus_mod_id: None,
                nexus_file_id: None,
                nexus_url: None,
                endorse_status: EndorseStatus::Unknown,
                launched_with_mod: false,
                fomod_choices_json: None,
                tags: Vec::new(),
                installed_at: now.clone(),
            },
            ModRecord {
                id: "m4".into(),
                name: "BiggerStacks".into(),
                folder_name: "BiggerStacks".into(),
                version: "1.0".into(),
                author: "Auth".into(),
                lane: ModLane::VanillaPak,
                is_master: false,
                staging_path: pak_mod_dir.to_string_lossy().to_string(),
                archive_name: None,
                nexus_mod_id: None,
                nexus_file_id: None,
                nexus_url: None,
                endorse_status: EndorseStatus::Unknown,
                launched_with_mod: false,
                fomod_choices_json: None,
                tags: Vec::new(),
                installed_at: now,
            },
        ];
        for m in &mods {
            db.insert_mod(m, Some(&active.id)).unwrap();
        }

        let summary = deploy_profile(&db, &data_dir, &inst, &active.id, true).unwrap();
        assert!(summary.junctions_created >= 3);
        assert_eq!(summary.hardlinks_created, 3);
        assert_eq!(summary.generated_files, 2);

        // Verify IoStore triplet got matching 000_ + _P suffix
        let mods_pak = Path::new(&inst.mods_pak_dir);
        assert!(mods_pak.join("000_Stacks_P.pak").exists());
        assert!(mods_pak.join("000_Stacks_P.utoc").exists());
        assert!(mods_pak.join("000_Stacks_P.ucas").exists());

        // Verify mods.txt and runeschema.txt
        let mods_txt =
            std::fs::read_to_string(Path::new(&inst.ue4ss_mods_dir).join("mods.txt")).unwrap();
        assert!(mods_txt.contains("RuneSchema : 1"));
        assert!(mods_txt.contains("BetterCamera : 1"));

        let rs_txt =
            std::fs::read_to_string(Path::new(&inst.runeschema_mods_dir).join("runeschema.txt"))
                .unwrap();
        assert!(rs_txt.contains("CustomRecipes : 1"));

        // Verify purge removes everything cleanly without harming staged files!
        let removed = purge_deployment_for_platform(&data_dir, GamePlatform::Steam, true).unwrap();
        assert!(removed > 0);
        assert!(!mods_pak.join("000_Stacks_P.pak").exists());
        assert!(!Path::new(&inst.ue4ss_mods_dir).join("BetterCamera").exists());
        assert!(ue_mod_dir.join("Scripts/main.lua").exists());
        assert!(rs_sub_dir.join("mod.json").exists());
    }

    #[test]
    fn deploys_store_matched_ue4ss_and_warns_when_gamepass_missing_sigs() {
        let tmp = tempdir().unwrap();
        let data_dir = tmp.path().join("data");
        let staging_dir = tmp.path().join("staging");

        // Create both Steam (Win64) and Game Pass (WinGDK) installations
        let steam_root = tmp.path().join("SteamGame");
        std::fs::create_dir_all(steam_root.join("RSDragonwilds/Binaries/Win64")).unwrap();
        let steam_inst = build_installation(GamePlatform::Steam, &steam_root);

        let gp_root = tmp.path().join("XboxGames/RuneScape- Dragonwilds");
        std::fs::create_dir_all(gp_root.join("Content/RSDragonwilds/Binaries/WinGDK")).unwrap();
        let gp_inst = build_installation(GamePlatform::GamePass, &gp_root);

        let db = Database::open_in_memory().unwrap();
        let active = db.get_active_profile().unwrap();
        db.set_profile_stores(&active.id, &[GamePlatform::Steam, GamePlatform::GamePass])
            .unwrap();

        // Stage Steam Win64 UE4SS Core (no sigs)
        let win64_dir = staging_dir.join("mods/ue_win64");
        std::fs::create_dir_all(win64_dir.join("ue4ss")).unwrap();
        std::fs::write(win64_dir.join("dwmapi.dll"), b"WIN64").unwrap();
        std::fs::write(win64_dir.join("ue4ss/UE4SS.dll"), b"UE4SS64").unwrap();

        // Stage Game Pass WinGDK UE4SS Core WITHOUT sigs first to test warning
        let wingdk_dir = staging_dir.join("mods/ue_wingdk");
        std::fs::create_dir_all(wingdk_dir.join("ue4ss")).unwrap();
        std::fs::write(wingdk_dir.join("dwmapi.dll"), b"WINGDK").unwrap();
        std::fs::write(wingdk_dir.join("ue4ss/UE4SS.dll"), b"UE4SSGDK").unwrap();

        let now = Utc::now().to_rfc3339();
        db.insert_mod(
            &ModRecord {
                id: "ue64".into(),
                name: "UE4SS (Win64)".into(),
                folder_name: "UE4SS".into(),
                version: "3.0".into(),
                author: "RE-UE4SS".into(),
                lane: ModLane::Ue4ssCore,
                is_master: true,
                staging_path: win64_dir.to_string_lossy().to_string(),
                archive_name: None,
                nexus_mod_id: None,
                nexus_file_id: None,
                nexus_url: None,
                endorse_status: EndorseStatus::Unknown,
                launched_with_mod: false,
                fomod_choices_json: None,
                tags: vec!["UE4SS".into(), "Win64".into()],
                installed_at: now.clone(),
            },
            Some(&active.id),
        )
        .unwrap();
        db.insert_mod(
            &ModRecord {
                id: "uegdk".into(),
                name: "UE4SS (WinGDK)".into(),
                folder_name: "UE4SS".into(),
                version: "3.0".into(),
                author: "RE-UE4SS".into(),
                lane: ModLane::Ue4ssCore,
                is_master: true,
                staging_path: wingdk_dir.to_string_lossy().to_string(),
                archive_name: None,
                nexus_mod_id: None,
                nexus_file_id: None,
                nexus_url: None,
                endorse_status: EndorseStatus::Unknown,
                launched_with_mod: false,
                fomod_choices_json: None,
                tags: vec!["UE4SS".into(), "WinGDK".into(), "GamePass".into()],
                installed_at: now.clone(),
            },
            Some(&active.id),
        )
        .unwrap();

        // 1. Deploying to Game Pass without UE4SS_Signatures must warn AND deploy WinGDK binary!
        let gp_no_sig = deploy_profile(&db, &data_dir, &gp_inst, &active.id, true).unwrap();
        assert_eq!(
            std::fs::read(Path::new(&gp_inst.binaries_dir).join("dwmapi.dll")).unwrap(),
            b"WINGDK"
        );
        assert!(gp_no_sig
            .warnings
            .iter()
            .any(|w| w.contains("UE4SS_Signatures")));

        // 2. Now add a Game Pass UE4SS_Signatures pack (even with flat UE4SS_Signatures/ layout)
        let sig_dir = staging_dir.join("mods/gp_sigs");
        std::fs::create_dir_all(sig_dir.join("UE4SS_Signatures")).unwrap();
        std::fs::write(
            sig_dir.join("UE4SS_Signatures/FName_Constructor.lua"),
            b"function Register() end",
        )
        .unwrap();
        db.insert_mod(
            &ModRecord {
                id: "gpsigs".into(),
                name: "Game Pass UE4SS Signatures".into(),
                folder_name: "UE4SS_Signatures".into(),
                version: "1.0".into(),
                author: "Community".into(),
                lane: ModLane::Ue4ssCore,
                is_master: true,
                staging_path: sig_dir.to_string_lossy().to_string(),
                archive_name: None,
                nexus_mod_id: None,
                nexus_file_id: None,
                nexus_url: None,
                endorse_status: EndorseStatus::Unknown,
                launched_with_mod: false,
                fomod_choices_json: None,
                tags: vec![
                    "UE4SS".into(),
                    "WinGDK".into(),
                    "GamePass".into(),
                    "Signatures".into(),
                    "SigPack".into(),
                ],
                installed_at: now,
            },
            Some(&active.id),
        )
        .unwrap();

        // 3. Re-deploy to Game Pass: warning gone and sigs routed to ue4ss/UE4SS_Signatures/!
        let gp_with_sig = deploy_profile(&db, &data_dir, &gp_inst, &active.id, true).unwrap();
        assert!(gp_with_sig.warnings.is_empty());
        assert!(Path::new(&gp_inst.ue4ss_dir)
            .join("UE4SS_Signatures/FName_Constructor.lua")
            .is_file());

        // 4. Deploy same multi-store profile to Steam: gets Win64 binary, NO Game Pass sigs, and doesn't purge Game Pass!
        let steam_res = deploy_profile(&db, &data_dir, &steam_inst, &active.id, true).unwrap();
        assert!(steam_res.warnings.is_empty());
        assert_eq!(
            std::fs::read(Path::new(&steam_inst.binaries_dir).join("dwmapi.dll")).unwrap(),
            b"WIN64"
        );
        assert!(!Path::new(&steam_inst.ue4ss_dir)
            .join("UE4SS_Signatures/FName_Constructor.lua")
            .exists());
        // Game Pass deployment must still be intact!
        assert!(Path::new(&gp_inst.ue4ss_dir)
            .join("UE4SS_Signatures/FName_Constructor.lua")
            .is_file());
    }
}
