use crate::db::Database;
use crate::deployer::read_manifest;
use crate::error::AppResult;
use crate::fomod::copy_dir_recursive;
use crate::models::{GameInstallation, ModLane, ModSnapshotEntry};
use chrono::Utc;
use minidump::{
    Minidump, MinidumpException, MinidumpMemory64List, MinidumpMemoryList, MinidumpModuleList,
    MinidumpSystemInfo, MinidumpThreadList, Module,
};
use quick_xml::events::Event;
use quick_xml::Reader;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

const CRASH_META_FILENAME: &str = "crash_meta.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashMeta {
    pub profile_id: String,
    pub profile_name: String,
    pub archived_at: String,
    pub original_path: String,
    pub modlist: Vec<ModSnapshotEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashItemSummary {
    pub id: String,
    pub source_kind: String, // "ue_crash_folder" | "ue4ss_log" | "ue4ss_dump" | "runeschema_log" | "mod_log" | "game_log" | "archived_crash"
    pub title: String,
    pub path: String,
    pub modified_at: String,
    pub size_bytes: u64,
    pub profile_id: Option<String>,
    pub profile_name: Option<String>,
    pub mod_count: Option<usize>,
    pub is_archived: bool,
    pub associated_mod_id: Option<String>,
    pub associated_mod_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceSource {
    pub source_kind: String,
    pub label: String,
    pub summary: String,
    pub findings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuspectMod {
    pub mod_id: Option<String>,
    pub mod_name: String,
    pub author: Option<String>,
    pub lane: Option<ModLane>,
    pub reason: String,
    pub nexus_mod_id: Option<i64>,
    pub talk_page_url: Option<String>,
    pub bugs_page_url: Option<String>,
    pub search_nexus_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RelatedPakGroup {
    pub mod_name: String,
    pub folder_display: String,
    pub primary_pak: Option<String>,
    pub paks: Vec<String>,
    pub modified_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CrashBrief {
    pub dump_file: Option<String>,
    pub thread_id: Option<u32>,
    pub thread_role: Option<String>,
    pub exception_hex: Option<String>,
    pub mod_dll_frames: Option<String>,
    pub fatal_error_block: Option<String>,
    pub related_paks: Option<RelatedPakGroup>,
    pub takeaway: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashReport {
    #[serde(default)]
    pub bundle_name: Option<String>,
    #[serde(default)]
    pub activity: crate::crash_activity::Analysis,
    // Populated on demand from local evidence, never trusted from Analysis.json.
    #[serde(default,skip_deserializing,skip_serializing_if="Vec::is_empty")]
    pub viewer_logs: Vec<(String,String)>,
    #[serde(default)]
    pub shared_zip: Option<String>,
    #[serde(default)]
    pub serialization: Option<SerializationFailure>,
    #[serde(default)]
    pub brief: Option<CrashBrief>,
    #[serde(default)]
    pub matches: Vec<crate::fingerprint::Match>,
    pub source_path: String,
    pub severity: String,      // "critical" | "warning" | "info"
    pub category: String,      // e.g. "UE4SS Lua Mod Error", "Game Update / UE4SS Mismatch"
    pub headline: String,      // Plain-English 1-sentence summary
    pub what_went_wrong: String,
    pub where_it_happened: String,
    pub suspect_mods: Vec<SuspectMod>,
    pub evidence_sources: Vec<EvidenceSource>,
    pub suggested_fixes: Vec<String>,
    pub engine_version: Option<String>,
    pub exception_code: Option<String>,
    pub crash_address: Option<String>,
    pub faulting_module: Option<String>,
    pub call_stack_frames: Vec<String>,
    pub crash_timeline: Vec<String>,
    pub loaded_mod_dlls: Vec<String>,
    pub memory_summary: Option<String>,
    pub os_and_cpu: Option<String>,
    pub raw_excerpt: String,
    pub redacted_share_text: String,
    pub profile_id: Option<String>,
    pub profile_name: Option<String>,
    pub modlist_at_crash: Vec<ModSnapshotEntry>,
    pub is_archived: bool,
}

pub fn discover_crashes(
    installation: Option<&GameInstallation>,
    db: Option<&Database>,
    backups_dir: Option<&Path>,
) -> Vec<CrashItemSummary> {
    let mut items = Vec::new();

    let mut seen_paths = HashSet::new();
    if let Some(inst) = installation {
    // 1. Live UE5 Crash folders in %LOCALAPPDATA%\RSDragonwilds\Saved\Crashes
    let crashes_dir = Path::new(&inst.crashes_dir);
    if let Ok(entries) = std::fs::read_dir(crashes_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                let meta = std::fs::metadata(&p).ok();
                let modified = format_modified(meta.as_ref());
                let (pid, pname, mod_count) = resolve_profile_context_for_path(&p, &modified, db);
                items.push(CrashItemSummary {
                    id: p.to_string_lossy().to_string(),
                    source_kind: "ue_crash_folder".into(),
                    title: format!("UE5 Crash: {}", entry.file_name().to_string_lossy()),
                    path: p.to_string_lossy().to_string(),
                    modified_at: modified,
                    size_bytes: dir_size(&p),
                    profile_id: pid,
                    profile_name: pname,
                    mod_count,
                    is_archived: false,
                    associated_mod_id: None,
                    associated_mod_name: None,
                });
            }
        }
    }

    // 2. Live UE4SS.log and crash_*.dmp in <BinDir>/ue4ss
    let ue4ss_dir = Path::new(&inst.ue4ss_dir);
    if let Ok(entries) = std::fs::read_dir(ue4ss_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let lower = name.to_lowercase();
            if lower == "ue4ss.log" || lower.ends_with(".dmp") {
                let meta = std::fs::metadata(&p).ok();
                let modified = format_modified(meta.as_ref());
                let (pid, pname, mod_count) = resolve_profile_context_for_path(&p, &modified, db);
                items.push(CrashItemSummary {
                    id: p.to_string_lossy().to_string(),
                    source_kind: if lower.ends_with(".dmp") {
                        "ue4ss_dump".into()
                    } else {
                        "ue4ss_log".into()
                    },
                    title: if lower == "ue4ss.log" {
                        "UE4SS Runtime Log (UE4SS.log)".into()
                    } else {
                        format!("UE4SS Minidump: {name}")
                    },
                    path: p.to_string_lossy().to_string(),
                    modified_at: modified,
                    size_bytes: meta.map(|m| m.len()).unwrap_or(0),
                    profile_id: pid,
                    profile_name: pname,
                    mod_count,
                    is_archived: false,
                    associated_mod_id: None,
                    associated_mod_name: Some("UE4SS".into()),
                });
            }
        }
    }

    // 2b. RuneSchema Logs (<runeschema_dir>/*.log, <runeschema_dir>/logs/*.log|*.txt, <runeschema_mods_dir>/**/*.log)
    seen_paths.extend(items.iter().map(|i| i.path.to_lowercase()));
    collect_runeschema_logs(
        Path::new(&inst.runeschema_dir),
        Path::new(&inst.runeschema_mods_dir),
        None,
        db,
        &mut seen_paths,
        &mut items,
    );

    // 3. Live Standard UE5 game log in Saved/Logs
    let logs_dir = Path::new(&inst.logs_dir);
    if let Ok(entries) = std::fs::read_dir(logs_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("log"))
                    .unwrap_or(false)
            {
                let meta = std::fs::metadata(&p).ok();
                let modified = format_modified(meta.as_ref());
                let (pid, pname, mod_count) = resolve_profile_context_for_path(&p, &modified, db);
                let p_str = p.to_string_lossy().to_string();
                if seen_paths.insert(p_str.to_lowercase()) {
                    items.push(CrashItemSummary {
                        id: p_str.clone(),
                        source_kind: "game_log".into(),
                        title: format!("Game Log: {}", entry.file_name().to_string_lossy()),
                        path: p_str,
                        modified_at: modified,
                        size_bytes: meta.map(|m| m.len()).unwrap_or(0),
                        profile_id: pid,
                        profile_name: pname,
                        mod_count,
                        is_archived: false,
                        associated_mod_id: None,
                        associated_mod_name: None,
                    });
                }
            }
        }
    }

    }

    // 4. Hosted Dedicated Server Worlds (RSDragonwildsServer.log, UE4SS.log, Saved/Crashes)
    if let Some(db) = db {
        if let Ok(worlds) = db.list_server_worlds() {
            for w in worlds {
                let root = Path::new(&w.install_dir);
                let game_root = if root.join("RSDragonwilds").exists() {
                    root.join("RSDragonwilds")
                } else {
                    root.to_path_buf()
                };
                let server_label = format!("Server: {}", w.name);
                let mod_count = db
                    .list_profile_mods(&w.profile_id)
                    .map(|v| v.into_iter().filter(|e| e.enabled).count())
                    .ok();

                // Server Saved/Crashes
                let srv_crashes = game_root.join("Saved").join("Crashes");
                if let Ok(entries) = std::fs::read_dir(&srv_crashes) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        if p.is_dir() {
                            let meta = std::fs::metadata(&p).ok();
                            items.push(CrashItemSummary {
                                id: p.to_string_lossy().to_string(),
                                source_kind: "server_crash_folder".into(),
                                title: format!(
                                    "[Server] {}: {}",
                                    w.name,
                                    entry.file_name().to_string_lossy()
                                ),
                                path: p.to_string_lossy().to_string(),
                                modified_at: format_modified(meta.as_ref()),
                                size_bytes: dir_size(&p),
                                profile_id: Some(w.profile_id.clone()),
                                profile_name: Some(server_label.clone()),
                                mod_count,
                                is_archived: false,
                                associated_mod_id: None,
                                associated_mod_name: None,
                            });
                        }
                    }
                }

                // Server Saved/Logs/RSDragonwildsServer.log
                let srv_logs = game_root.join("Saved").join("Logs");
                if let Ok(entries) = std::fs::read_dir(&srv_logs) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        if p.is_file()
                            && p.extension()
                                .and_then(|e| e.to_str())
                                .map(|e| e.eq_ignore_ascii_case("log"))
                                .unwrap_or(false)
                        {
                            let meta = std::fs::metadata(&p).ok();
                            items.push(CrashItemSummary {
                                id: p.to_string_lossy().to_string(),
                                source_kind: "server_log".into(),
                                title: format!(
                                    "[Server] {} — {}",
                                    w.name,
                                    entry.file_name().to_string_lossy()
                                ),
                                path: p.to_string_lossy().to_string(),
                                modified_at: format_modified(meta.as_ref()),
                                size_bytes: meta.map(|m| m.len()).unwrap_or(0),
                                profile_id: Some(w.profile_id.clone()),
                                profile_name: Some(server_label.clone()),
                                mod_count,
                                is_archived: false,
                                associated_mod_id: None,
                                associated_mod_name: None,
                            });
                        }
                    }
                }

                // Server Binaries/Win64/ue4ss (UE4SS.log, crash_*.dmp, and RuneSchema logs)
                let srv_ue4ss = game_root.join("Binaries").join("Win64").join("ue4ss");
                if let Ok(entries) = std::fs::read_dir(&srv_ue4ss) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        if !p.is_file() {
                            continue;
                        }
                        let name = entry.file_name().to_string_lossy().to_string();
                        let lower = name.to_lowercase();
                        if lower == "ue4ss.log" || lower.ends_with(".dmp") {
                            let meta = std::fs::metadata(&p).ok();
                            items.push(CrashItemSummary {
                                id: p.to_string_lossy().to_string(),
                                source_kind: if lower.ends_with(".dmp") {
                                    "server_ue4ss_dump".into()
                                } else {
                                    "server_ue4ss_log".into()
                                },
                                title: format!("[Server] {} — {name}", w.name),
                                path: p.to_string_lossy().to_string(),
                                modified_at: format_modified(meta.as_ref()),
                                size_bytes: meta.map(|m| m.len()).unwrap_or(0),
                                profile_id: Some(w.profile_id.clone()),
                                profile_name: Some(server_label.clone()),
                                mod_count,
                                is_archived: false,
                                associated_mod_id: None,
                                associated_mod_name: Some("UE4SS".into()),
                            });
                        }
                    }
                }
                let srv_rs = srv_ue4ss.join("Mods").join("RuneSchema");
                collect_runeschema_logs(
                    &srv_rs,
                    &srv_rs.join("mods"),
                    Some((&w.profile_id, &server_label, mod_count)),
                    Some(db),
                    &mut seen_paths,
                    &mut items,
                );
            }
        }

        // 4b. User-Associated Mod Log Sources (from Help Center)
        if let Ok(sources) = db.list_mod_log_sources() {
            for src in sources {
                let p = Path::new(&src.path);
                let mod_label = if src.mod_name.trim().is_empty() {
                    src.label.clone()
                } else {
                    src.mod_name.clone()
                };
                if p.is_file() {
                    let meta = std::fs::metadata(p).ok();
                    let modified = format_modified(meta.as_ref());
                    let (pid, pname, mod_count) =
                        resolve_profile_context_for_path(p, &modified, Some(db));
                    let p_str = p.to_string_lossy().to_string();
                    if seen_paths.insert(p_str.to_lowercase()) {
                        let fname = p
                            .file_name()
                            .map(|n| n.to_string_lossy().to_string())
                            .unwrap_or_else(|| src.label.clone());
                        items.push(CrashItemSummary {
                            id: p_str.clone(),
                            source_kind: "mod_log".into(),
                            title: format!("{}: {fname}", src.label),
                            path: p_str,
                            modified_at: modified,
                            size_bytes: meta.map(|m| m.len()).unwrap_or(0),
                            profile_id: pid,
                            profile_name: pname,
                            mod_count,
                            is_archived: false,
                            associated_mod_id: src.mod_id.clone(),
                            associated_mod_name: Some(mod_label),
                        });
                    }
                } else if p.is_dir() {
                    for entry in walkdir::WalkDir::new(p)
                        .max_depth(2)
                        .into_iter()
                        .flatten()
                        .filter(|e| e.file_type().is_file())
                    {
                        let fp = entry.path();
                        let ext = fp
                            .extension()
                            .and_then(|e| e.to_str())
                            .unwrap_or("")
                            .to_lowercase();
                        if !matches!(ext.as_str(), "log" | "txt" | "dmp") {
                            continue;
                        }
                        let fp_str = fp.to_string_lossy().to_string();
                        if !seen_paths.insert(fp_str.to_lowercase()) {
                            continue;
                        }
                        let meta = std::fs::metadata(fp).ok();
                        let modified = format_modified(meta.as_ref());
                        let (pid, pname, mod_count) =
                            resolve_profile_context_for_path(fp, &modified, Some(db));
                        let fname = entry.file_name().to_string_lossy().to_string();
                        items.push(CrashItemSummary {
                            id: fp_str.clone(),
                            source_kind: "mod_log".into(),
                            title: format!("{}: {fname}", src.label),
                            path: fp_str,
                            modified_at: modified,
                            size_bytes: meta.map(|m| m.len()).unwrap_or(0),
                            profile_id: pid,
                            profile_name: pname,
                            mod_count,
                            is_archived: false,
                            associated_mod_id: src.mod_id.clone(),
                            associated_mod_name: Some(mod_label.clone()),
                        });
                    }
                }
            }
        }
    }

    // 5. Archived Profile Crashes in <backups_dir>/profile_crashes/<profile_id>/<crash_folder>/
    if let Some(bdir) = backups_dir {
        let archive_root = bdir.join("profile_crashes");
        if let Ok(profile_dirs) = std::fs::read_dir(&archive_root) {
            for p_entry in profile_dirs.flatten() {
                if !p_entry.path().is_dir() {
                    continue;
                }
                if let Ok(crash_dirs) = std::fs::read_dir(p_entry.path()) {
                    for c_entry in crash_dirs.flatten() {
                        let cp = c_entry.path();
                        if !cp.is_dir() {
                            continue;
                        }
                        let meta_opt = read_crash_meta(&cp);
                        let fmeta = std::fs::metadata(&cp).ok();
                        let modified = meta_opt
                            .as_ref()
                            .map(|m| m.archived_at.clone())
                            .unwrap_or_else(|| format_modified(fmeta.as_ref()));
                        let incident=crate::crash_bundle::has_crash_evidence(&cp);
                        let title=if incident {format!("Saved crash · {}",c_entry.file_name().to_string_lossy())} else {
                            let label=meta_opt.as_ref().and_then(|m|Path::new(&m.original_path).file_name()).unwrap_or_else(||cp.file_name().unwrap_or_default());
                            format!("Saved log · {}",label.to_string_lossy())
                        };
                        items.push(CrashItemSummary {
                            id: cp.to_string_lossy().to_string(),
                            source_kind: if incident { "archived_crash" } else { "archived_log" }.into(),
                            title,
                            path: cp.to_string_lossy().to_string(),
                            modified_at: modified,
                            size_bytes: dir_size(&cp),
                            profile_id: meta_opt.as_ref().map(|m| m.profile_id.clone()),
                            profile_name: meta_opt.as_ref().map(|m| m.profile_name.clone()),
                            mod_count: meta_opt.as_ref().map(|m| m.modlist.len()),
                            is_archived: true,
                            associated_mod_id: None,
                            associated_mod_name: None,
                        });
                    }
                }
            }
        }
    }

    items.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    items
}

fn collect_runeschema_logs(
    rs_dir: &Path,
    rs_mods_dir: &Path,
    server_ctx: Option<(&str, &str, Option<usize>)>,
    db: Option<&Database>,
    seen: &mut HashSet<String>,
    items: &mut Vec<CrashItemSummary>,
) {
    let candidate_dirs = [
        (rs_dir.to_path_buf(), 1usize, "RuneSchema"),
        (rs_dir.join("logs"), 2usize, "RuneSchema"),
        (rs_mods_dir.to_path_buf(), 2usize, "RuneSchema"),
    ];
    for (dir, depth, default_mod) in candidate_dirs {
        if !dir.is_dir() {
            continue;
        }
        for entry in walkdir::WalkDir::new(&dir)
            .max_depth(depth)
            .into_iter()
            .flatten()
            .filter(|e| e.file_type().is_file())
        {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let lower = name.to_lowercase();
            let is_log = lower.ends_with(".log")
                || (lower.ends_with(".txt")
                    && lower != "runeschema.txt"
                    && lower != "enabled.txt"
                    && (lower.contains("log") || lower.contains("error") || lower.contains("runeschema")));
            if !is_log {
                continue;
            }
            let p_str = p.to_string_lossy().to_string();
            if !seen.insert(p_str.to_lowercase()) {
                continue;
            }
            let meta = std::fs::metadata(p).ok();
            let modified = format_modified(meta.as_ref());
            let (pid, pname, mod_count) = match server_ctx {
                Some((spid, sname, scnt)) => (Some(spid.to_string()), Some(sname.to_string()), scnt),
                None => resolve_profile_context_for_path(p, &modified, db),
            };
            // Detect sub-mod name if the log lives inside RuneSchema/mods/<SubMod>/
            let submod = p
                .strip_prefix(rs_mods_dir)
                .ok()
                .and_then(|rel| rel.components().next())
                .filter(|_| p.parent().map(|par| par != rs_mods_dir).unwrap_or(false))
                .map(|c| c.as_os_str().to_string_lossy().to_string());
            let assoc_name = submod.unwrap_or_else(|| default_mod.to_string());
            let prefix = match server_ctx {
                Some((_, sname, _)) => format!("[{sname}] RuneSchema"),
                None => "RuneSchema".into(),
            };
            items.push(CrashItemSummary {
                id: p_str.clone(),
                source_kind: "runeschema_log".into(),
                title: format!("{prefix}: {name}"),
                path: p_str,
                modified_at: modified,
                size_bytes: meta.map(|m| m.len()).unwrap_or(0),
                profile_id: pid,
                profile_name: pname,
                mod_count,
                is_archived: false,
                associated_mod_id: None,
                associated_mod_name: Some(assoc_name),
            });
        }
    }
}

/// Safely deletes a log file, minidump, or verified crash/archived crash directory
/// strictly within one of the allowed crash/log roots.
pub fn delete_crash_log_in_roots(target: &Path, allowed_roots: &[PathBuf]) -> AppResult<()> {
    if !target.exists() {
        return Ok(());
    }
    let canon_target = std::fs::canonicalize(target)?;
    let inside_allowed = allowed_roots.iter().any(|root| {
        std::fs::canonicalize(root)
            .ok()
            .is_some_and(|canon_root| canon_target.starts_with(&canon_root))
    });
    if !inside_allowed {
        return Err(crate::error::AppError::CrashParser(
            "Refusing to delete a path outside known crash and log directories.".into(),
        ));
    }
    delete_crash_log(target)
}

/// Safely deletes a log file, minidump, or verified crash/archived crash directory.
pub fn delete_crash_log(target: &Path) -> AppResult<()> {
    if !target.exists() {
        return Ok(());
    }
    let meta = std::fs::symlink_metadata(target)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(crate::AppError::CrashParser("Skip linked files and directories.".into()));
        }
    }
    if meta.is_symlink() {
        return Err(crate::AppError::CrashParser("Skip linked files and directories.".into()));
    }
    if target.is_file() {
        let ext = target
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !matches!(ext.as_str(), "log" | "dmp" | "txt" | "xml" | "runtime-xml") {
            return Err(crate::error::AppError::CrashParser(format!(
                "Refusing to delete non-log file: {}",
                target.display()
            )));
        }
        std::fs::remove_file(target)?;
        return Ok(());
    }
    if target.is_dir() {
        let is_safe_crash_dir = target.join(CRASH_META_FILENAME).is_file()
            || target.join("CrashContext.runtime-xml").is_file()
            || target.join("CrashContext.xml").is_file()
            || (target.parent().and_then(Path::file_name).is_some_and(|s| s.eq_ignore_ascii_case("Crashes"))
                && target.file_name().is_some_and(|s| s.to_string_lossy().starts_with("UECC-")));
        if !is_safe_crash_dir {
            return Err(crate::error::AppError::CrashParser(format!(
                "Refusing to delete unverified directory: {}",
                target.display()
            )));
        }
        std::fs::remove_dir_all(target)?;
    }
    Ok(())
}

pub fn archive_crash_to_profile(
    target: &Path,
    db: &Database,
    backups_dir: &Path,
    override_profile_id: Option<&str>,
) -> AppResult<PathBuf> {
    let fmeta = std::fs::metadata(target).ok();
    let modified = format_modified(fmeta.as_ref());

    let (profile_id, profile_name, modlist) = if let Some(pid) = override_profile_id {
        let p = db.get_profile(pid)?;
        let entries = db.list_profile_mods(&p.id)?;
        let ml = entries
            .into_iter()
            .filter(|e| e.enabled)
            .map(|e| ModSnapshotEntry {
                mod_id: e.mod_record.id,
                name: e.mod_record.name,
                folder_name: e.mod_record.folder_name,
                version: e.mod_record.version,
                lane: e.mod_record.lane,
                is_master: e.mod_record.is_master,
                sort_order: e.sort_order,
            })
            .collect();
        (p.id, p.name, ml)
    } else if let Ok(Some(sess)) = db.find_session_for_timestamp(&modified) {
        (sess.profile_id, sess.profile_name, sess.modlist)
    } else {
        let active = db.get_active_profile()?;
        let entries = db.list_profile_mods(&active.id)?;
        let ml = entries
            .into_iter()
            .filter(|e| e.enabled)
            .map(|e| ModSnapshotEntry {
                mod_id: e.mod_record.id,
                name: e.mod_record.name,
                folder_name: e.mod_record.folder_name,
                version: e.mod_record.version,
                lane: e.mod_record.lane,
                is_master: e.mod_record.is_master,
                sort_order: e.sort_order,
            })
            .collect();
        (active.id, active.name, ml)
    };

    let ts = Utc::now().format("%Y%m%d_%H%M%S_%f");
    let stem = target
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "crash".into());
    let safe_stem: String = stem
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();

    let dest_dir = backups_dir
        .join("profile_crashes")
        .join(&profile_id)
        .join(format!("{ts}_{safe_stem}"));
    if !target.is_file() && !target.is_dir() { return Err(crate::AppError::CrashParser("Source is no longer available.".into())); }
    // Publish only finished snapshots. Keep partial copies outside the profile list.
    std::fs::create_dir_all(dest_dir.parent().unwrap())?;
    let staging = tempfile::tempdir_in(backups_dir)?;
    let snapshot = staging.path().join("snapshot");
    std::fs::create_dir(&snapshot)?;
    if target.is_dir() {
        copy_dir_recursive(target, &snapshot)?;
    } else {
        let fname = target
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "crash.log".into());
        // A busy writer may still be appending. Snapshot exactly the length at open.
        let file = std::fs::File::open(target)?;
        let len = file.metadata()?.len();
        let mut out = std::fs::File::create(snapshot.join(fname))?;
        if std::io::copy(&mut std::io::Read::take(file, len), &mut out)? != len {
            return Err(crate::AppError::CrashParser("Log rotated while saving. Try again.".into()));
        }
    }

    let meta = CrashMeta {
        profile_id,
        profile_name,
        archived_at: Utc::now().to_rfc3339(),
        original_path: target.to_string_lossy().to_string(),
        modlist,
    };
    std::fs::write(
        snapshot.join(CRASH_META_FILENAME),
        serde_json::to_string_pretty(&meta)?,
    )?;

    std::fs::rename(snapshot, &dest_dir)?;
    Ok(dest_dir)
}

pub fn analyze_crash_path(
    target: &Path,
    db: Option<&Database>,
    data_dir: Option<&Path>,
) -> AppResult<CrashReport> {
    analyze_crash_path_with_context(target, db, data_dir, None)
}

fn unreadable_evidence(label: &str, error: crate::AppError) -> EvidenceSource {
    EvidenceSource {
        label: label.to_owned(),
        source_kind: "Unreadable evidence".into(),
        summary: "Sync could not read this part of the report.".into(),
        findings: vec![redact_user_paths(&error.to_string())],
    }
}

pub fn analyze_crash_path_with_context(
    target: &Path,
    db: Option<&Database>,
    data_dir: Option<&Path>,
    inst: Option<&GameInstallation>,
) -> AppResult<CrashReport> {
    let mut xml_info: Option<UeCrashXml> = None;
    let mut dmp_info: Option<MinidumpSummary> = None;
    let mut log_texts: Vec<(String, String)> = Vec::new();
    let mut evidence_sources: Vec<EvidenceSource> = Vec::new();
    let archived_meta = read_crash_meta(target);

    if target.is_dir() {
        if let Ok(entries) = std::fs::read_dir(target) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_file() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if name == CRASH_META_FILENAME {
                    continue;
                }
                if matches!(name.as_str(), "crashcontext.runtime-xml" | "crashcontext.xml") {
                    match read_crash_xml(&p) {
                        Ok(xml) => xml_info = Some(xml),
                        Err(error) => evidence_sources.push(unreadable_evidence(&name, error)),
                    }
                } else if name.ends_with(".dmp") {
                    match parse_minidump_file(&p) {
                        Ok(summary) => dmp_info = Some(summary),
                        Err(error) => evidence_sources.push(unreadable_evidence(&name, error)),
                    }
                } else if name.ends_with(".log") || name.ends_with(".txt") || name.ends_with(".jsonl") {
                    if let Ok(txt) = read_tail_text(&p, 256 * 1024) {
                        log_texts.push((name, txt));
                    }
                }
            }
        }
    } else if target.is_file() {
        let lower = target
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if lower.ends_with(".dmp") {
            dmp_info = Some(parse_minidump_file(target)?);
            if let Some(parent) = target.parent() {
                let sibling_xml = parent.join("CrashContext.runtime-xml");
                if sibling_xml.is_file() {
                    xml_info = read_crash_xml(&sibling_xml).ok();
                }
            }
        } else if lower.ends_with(".xml") || lower.ends_with(".runtime-xml") {
            xml_info = Some(read_crash_xml(target)?);
            if let Some(parent) = target.parent() {
                if let Ok(entries) = std::fs::read_dir(parent) {
                    for e in entries.flatten() {
                        if e.path()
                            .extension()
                            .and_then(|s| s.to_str())
                            .map(|s| s.eq_ignore_ascii_case("dmp"))
                            .unwrap_or(false)
                        {
                            if let Ok(summary) = parse_minidump_file(&e.path()) {
                                dmp_info = Some(summary);
                                break;
                            }
                        }
                    }
                }
            }
        } else {
            let txt = read_tail_text(target, 512 * 1024)?;
            log_texts.push((lower, txt));
        }
    }

    if dmp_info.is_none() && xml_info.is_none() && log_texts.is_empty() {
        return Err(crate::AppError::CrashParser("No readable crash context, dump or log was found.".into()));
    }

    // Record primary dump & XML evidence cleanly
    if let Some(ref d) = dmp_info {
        let mut findings = Vec::new();
        if !d.exception_friendly.is_empty() {
            findings.push(format!("{} ({})", d.exception_friendly, d.exception_code_hex));
        }
        if let Some(ref fm) = d.faulting_module {
            findings.push(format!("Faulting module: {fm}"));
        }
        if let Some(ref addr) = d.crash_address_detail {
            findings.push(addr.clone());
        }
        evidence_sources.push(EvidenceSource {
            source_kind: "Unreal Minidump (.dmp)".into(),
            label: "Windows Crash Minidump".into(),
            summary: d
                .faulting_module
                .as_ref()
                .map(|m| format!("{} inside {m}", d.exception_friendly))
                .unwrap_or_else(|| d.exception_friendly.clone()),
            findings,
        });
    }
    if let Some(ref x) = xml_info {
        let mut findings = Vec::new();
        if let Some(thread) = &x.crashed_thread {
            findings.push(format!("Crashed thread: {} {}", thread.name, thread.id).trim().to_owned());
        }
        if let Some(seconds) = x.seconds_since_start.as_deref().and_then(|s| s.parse::<u64>().ok()) {
            findings.push(format!("Game runtime: {}m {}s", seconds / 60, seconds % 60));
        }
        if !x.error_message.is_empty() {
            findings.push(x.error_message.clone());
        }
        if let Some(ref mem) = x.memory_summary {
            findings.push(mem.clone());
        }
        evidence_sources.push(EvidenceSource {
            source_kind: "UE5 Crash Context".into(),
            label: "CrashContext.runtime-xml".into(),
            summary: if !x.error_message.is_empty() {
                x.error_message.lines().next().unwrap_or("Unreal crash context").to_string()
            } else {
                format!("Engine {} crash metadata", x.engine_version)
            },
            findings,
        });
    }

    // A previous crash must never inherit loader errors from a later game session.
    // Captured reports attach their frozen evidence separately.
    let target_lower = target.to_string_lossy().to_lowercase();
    let live_context = archived_meta.is_none() && target.is_file()
        && matches!(target.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref(), Some("log" | "txt"))
        && !target_lower.contains("server");
    if let Some(inst) = inst.filter(|_| live_context) {
        for (loader, path) in [
            ("UE4SS", Path::new(&inst.ue4ss_dir).join("UE4SS.log")),
            ("RuneSchema", Path::new(&inst.runeschema_dir).join("RuneSchema.log")),
            ("RuneSchema", Path::new(&inst.runeschema_dir).join("logs/RuneSchema.log")),
        ] {
            if path.to_string_lossy().to_lowercase() != target_lower && path.is_file() {
                attach_loader_evidence(&mut evidence_sources, loader, &path);
            }
        }
    }

    // 3. Any user-associated Mod Logs from Help Center
    if let Some(db) = db.filter(|_| live_context) {
        if let Ok(sources) = db.list_mod_log_sources() {
            for src in sources {
                let p = Path::new(&src.path);
                let log_file = if p.is_file() {
                    Some(p.to_path_buf())
                } else if p.is_dir() {
                    // Pick most recent .log/.txt inside the linked folder
                    walkdir::WalkDir::new(p)
                        .max_depth(2)
                        .into_iter()
                        .flatten()
                        .filter(|e| {
                            e.file_type().is_file()
                                && matches!(
                                    e.path()
                                        .extension()
                                        .and_then(|s| s.to_str())
                                        .map(|s| s.to_lowercase())
                                        .as_deref(),
                                    Some("log" | "txt")
                                )
                        })
                        .max_by_key(|e| e.metadata().ok().and_then(|m| m.modified().ok()))
                        .map(|e| e.path().to_path_buf())
                } else {
                    None
                };

                if let Some(lf) = log_file {
                    if lf.to_string_lossy().to_lowercase() == target_lower {
                        continue;
                    }
                    if let Ok(txt) = read_tail_text(&lf, 64 * 1024) {
                        let findings =
                            summarize_log_evidence(&txt, explicit_failure);
                        let mod_label = if src.mod_name.is_empty() {
                            src.label.clone()
                        } else {
                            src.mod_name.clone()
                        };
                        evidence_sources.push(EvidenceSource {
                            source_kind: "Linked Mod Log".into(),
                            label: format!("{} ({})", mod_label, src.label),
                            summary: if findings.is_empty() {
                                "No errors found in linked mod log.".into()
                            } else {
                                format!("{} error/warning line(s) in linked mod log.", findings.len())
                            },
                            findings: findings.clone(),
                        });
                    }
                }
            }
        }
    }

    let combined_logs = log_texts.iter().map(|(_, text)| text.as_str()).collect::<Vec<_>>().join("\n");

    let mut report = diagnose(target, xml_info.as_ref(), dmp_info.as_ref(), &combined_logs);
    report.evidence_sources = evidence_sources;
    for (label,text) in log_texts.iter().take(8){report.activity.ingest(label,text)}
    if target.is_file() && target.extension().is_some_and(|e| e.eq_ignore_ascii_case("log")){
        report.activity.file(&target.file_name().unwrap_or_default().to_string_lossy(),target);
    }
    report.viewer_logs = log_texts.into_iter().take(8).collect();

    // Attach profile & modlist at the time of crash (matching Archived -> Dedicated Server path -> Launch Session -> Active Profile)
    if let Some(meta) = archived_meta {
        report.profile_id = Some(meta.profile_id);
        report.profile_name = Some(meta.profile_name);
        report.modlist_at_crash = meta.modlist;
        report.is_archived = true;
    } else if let Some(db) = db {
        let target_norm = target.to_string_lossy().to_lowercase();
        let matched_server = db.list_server_worlds().ok().and_then(|worlds| {
            worlds.into_iter().find(|w| {
                !w.install_dir.trim().is_empty()
                    && Path::new(&target_norm).starts_with(w.install_dir.to_lowercase())
            })
        });

        if let Some(srv) = matched_server {
            let entries = db.list_profile_mods(&srv.profile_id).unwrap_or_default();
            report.profile_id = Some(srv.profile_id);
            report.profile_name = Some(format!("Server: {}", srv.name));
            report.modlist_at_crash = entries
                .into_iter()
                .filter(|e| e.enabled)
                .map(|e| ModSnapshotEntry {
                    mod_id: e.mod_record.id,
                    name: e.mod_record.name,
                    folder_name: e.mod_record.folder_name,
                    version: e.mod_record.version,
                    lane: e.mod_record.lane,
                    is_master: e.mod_record.is_master,
                    sort_order: e.sort_order,
                })
                .collect();
        } else {
            let fmeta = std::fs::metadata(target).ok();
            let modified = format_modified(fmeta.as_ref());
            if let Ok(Some(sess)) = db.find_session_for_timestamp(&modified) {
                report.profile_id = Some(sess.profile_id);
                report.profile_name = Some(sess.profile_name);
                report.modlist_at_crash = sess.modlist;
            } else if let Ok(active) = db.get_active_profile() {
                let entries = db.list_profile_mods(&active.id).unwrap_or_default();
                report.profile_id = Some(active.id);
                report.profile_name = Some(active.name);
                report.modlist_at_crash = entries
                    .into_iter()
                    .filter(|e| e.enabled)
                    .map(|e| ModSnapshotEntry {
                        mod_id: e.mod_record.id,
                        name: e.mod_record.name,
                        folder_name: e.mod_record.folder_name,
                        version: e.mod_record.version,
                        lane: e.mod_record.lane,
                        is_master: e.mod_record.is_master,
                        sort_order: e.sort_order,
                    })
                    .collect();
            }
        }
    }

    // Cross-reference suspect clues against installed mods & active deployment manifest
    enrich_suspect_mods(
        &mut report,
        xml_info.as_ref(),
        dmp_info.as_ref(),
        db,
        data_dir,
    );

    crate::crash_activity::finish(&mut report);
    report.brief = build_crash_brief(&report, xml_info.as_ref(), dmp_info.as_ref(), inst);
    report.redacted_share_text = build_redacted_share_text(&report);
    Ok(report)
}

fn read_crash_meta(target: &Path) -> Option<CrashMeta> {
    let meta_file = if target.is_dir() {
        target.join(CRASH_META_FILENAME)
    } else {
        target.parent()?.join(CRASH_META_FILENAME)
    };
    let text = std::fs::read_to_string(meta_file).ok()?;
    serde_json::from_str(&text).ok()
}

fn resolve_profile_context_for_path(
    target: &Path,
    modified_rfc3339: &str,
    db: Option<&Database>,
) -> (Option<String>, Option<String>, Option<usize>) {
    if let Some(meta) = read_crash_meta(target) {
        return (
            Some(meta.profile_id),
            Some(meta.profile_name),
            Some(meta.modlist.len()),
        );
    }
    let Some(db) = db else {
        return (None, None, None);
    };
    if let Ok(Some(sess)) = db.find_session_for_timestamp(modified_rfc3339) {
        return (
            Some(sess.profile_id),
            Some(sess.profile_name),
            Some(sess.modlist.len()),
        );
    }
    if let Ok(active) = db.get_active_profile() {
        let count = db
            .list_profile_mods(&active.id)
            .map(|v| v.into_iter().filter(|e| e.enabled).count())
            .ok();
        return (Some(active.id), Some(active.name), count);
    }
    (None, None, None)
}

#[derive(Debug, Default)]
struct CrashThread {
    id: String,
    name: String,
    crashed: bool,
    stack: String,
}

#[derive(Debug, Default)]
struct UeCrashXml {
    crashed_thread: Option<CrashThread>,
    crash_type: String,
    error_message: String,
    engine_version: String,
    user_activity_hint: String,
    call_stack: String,
    thread_call_stacks: Vec<String>,
    memory_summary: Option<String>,
    seconds_since_start: Option<String>,
    is_assert: bool,
    is_ensure: bool,
}

#[derive(Debug, Default)]
struct MinidumpSummary {
    dump_file_name: Option<String>,
    thread_id: Option<u32>,
    exception_code_hex: String,
    exception_friendly: String,
    crash_address_hex: String,
    crash_address_detail: Option<String>,
    faulting_module: Option<String>,
    faulting_offset: Option<u64>,
    thread: Option<String>,
    samples:Vec<String>,
    stack_frames: Vec<String>,
    loaded_mod_dlls: Vec<String>,
    os_and_cpu: Option<String>,
    extracted_fatal_error: Option<String>,
}

fn parse_crash_context_xml(xml: &str) -> UeCrashXml {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut out = UeCrashXml::default();
    let mut current_tag = String::new();
    let mut avail_phys: Option<u64> = None;
    let mut peak_used: Option<u64> = None;
    let mut buf = Vec::new();

    let mut thread: Option<CrashThread> = None;
    loop {
        let text = match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                current_tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                if current_tag == "Thread" { thread = Some(CrashThread::default()); }
                None
            }
            Ok(Event::Text(ref e)) => Some(e.unescape().unwrap_or_default().trim().to_string()),
            Ok(Event::CData(ref e)) => Some(String::from_utf8_lossy(e.as_ref()).trim().to_string()),
            Ok(Event::End(ref e)) => {
                if e.name().as_ref() == b"Thread" {
                    if let Some(crashed) = thread.take().filter(|t| t.crashed) {
                        out.crashed_thread = Some(crashed);
                    }
                }
                current_tag.clear();
                None
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => None,
        };
        buf.clear();
        let Some(text) = text else { continue };
        if let Some(t) = thread.as_mut() {
            match current_tag.as_str() {
                "ThreadName" => t.name = text,
                "ThreadID" | "ThreadId" => t.id = text,
                "IsCrashed" | "Crashed" => t.crashed = text == "1" || text.eq_ignore_ascii_case("true"),
                "CallStack" | "PCallStack" => t.stack = text,
                _ => {}
            }
            continue;
        }
        match current_tag.as_str() {
            "CrashType" => out.crash_type = text,
            "ErrorMessage" => out.error_message = text,
            "EngineVersion" => out.engine_version = text,
            "UserActivityHint" => out.user_activity_hint = text,
            "PCallStack" => out.call_stack = text,
            "CallStack" if !text.is_empty() => out.thread_call_stacks.push(text),
            "SecondsSinceStart" => out.seconds_since_start = Some(text),
            "AvailablePhysical" | "MemoryStats.AvailablePhysical" => avail_phys = text.parse().ok(),
            "PeakUsedPhysical" | "MemoryStats.PeakUsedPhysical" => peak_used = text.parse().ok(),
            "IsAssert" => out.is_assert = text.eq_ignore_ascii_case("true"),
            "IsEnsure" => out.is_ensure = text.eq_ignore_ascii_case("true"),
            _ => {}
        }
    }
    if let Some(crashed) = &out.crashed_thread {
        if !crashed.stack.is_empty() {
            out.thread_call_stacks.insert(0, std::mem::replace(&mut out.call_stack, crashed.stack.clone()));
        }
    }
    if avail_phys.is_some() || peak_used.is_some() {
        let mut parts = Vec::new();
        if let Some(p) = peak_used {
            parts.push(format!("Peak RAM: {:.1} GB", p as f64 / (1024.0 * 1024.0 * 1024.0)));
        }
        if let Some(a) = avail_phys {
            parts.push(format!("Available RAM: {:.1} GB", a as f64 / (1024.0 * 1024.0 * 1024.0)));
        }
        if let Some(ref s) = out.seconds_since_start {
            parts.push(format!("Uptime: {s}s"));
        }
        out.memory_summary = Some(parts.join(" • "));
    }
    out
}

fn parse_minidump_file(path: &Path) -> AppResult<MinidumpSummary> {
    let dump = Minidump::read_path(path)
        .map_err(|e| crate::error::AppError::CrashParser(format!("Minidump read error: {e}")))?;
    let mut summary = MinidumpSummary {
        dump_file_name: path
            .file_name()
            .map(|n| n.to_string_lossy().to_string()),
        ..MinidumpSummary::default()
    };

    if let Ok(sys) = dump.get_stream::<MinidumpSystemInfo>() {
        summary.os_and_cpu = Some(format!("{:?} ({:?})", sys.os, sys.cpu));
    }

    let modules = dump.get_stream::<MinidumpModuleList>().ok();
    if let Some(ref mods) = modules {
        for m in mods.iter() {
            let full = m.code_file().to_string();
            let lower = full.to_lowercase();
            let is_interesting = lower.contains("ue4ss")
                || lower.contains("dwmapi")
                || lower.contains("version.dll")
                || lower.contains("\\mods\\")
                || lower.contains("reshade")
                || lower.contains("rtsshooks")
                || lower.contains("owclient")
                || lower.contains("discordhook");
            if is_interesting {
                let short = crate::crash_activity::module_name(&full);
                if !summary.loaded_mod_dlls.contains(&short) {
                    summary.loaded_mod_dlls.push(short);
                }
            }
        }
    }

    let names=dump.get_stream::<minidump::MinidumpThreadNames>().ok();
    let thread_name=|id:u32|names.as_ref().and_then(|n|n.get_name(id)).map(|s|format!("{} · TID {id}",s.chars().take(80).collect::<String>())).unwrap_or_else(||format!("TID {id}"));
    if let (Some(mods),Ok(sys),Ok(threads))=(&modules,dump.get_stream::<MinidumpSystemInfo>(),dump.get_stream::<MinidumpThreadList>()){
        // These are sampled instruction pointers, not a stack unwind or proof of a blocked thread.
        let misc=dump.get_stream::<minidump::MinidumpMiscInfo>().ok();
        let mut samples=Vec::new();
        for t in threads.threads.iter().take(512){
            let Some(ctx)=t.context(&sys,misc.as_ref())else{continue};
            let ip=ctx.get_instruction_pointer();
            let Some(m)=mods.module_at_address(ip)else{continue};
            let name=thread_name(t.raw.thread_id);
            let module=crate::crash_activity::module_name(&m.code_file());
            let main=["gamethread","renderthread","rhithread"].iter().any(|s|name.to_ascii_lowercase().contains(s));
            samples.push((!main,!module.contains('/'),format!("{name} · {module} + 0x{:X}",ip.saturating_sub(m.base_address()))));
        }
        samples.sort();
        summary.samples=samples.into_iter().take(24).map(|(_,_,s)|s).collect();
    }
    if let Ok(exc) = dump.get_stream::<MinidumpException>() {
        summary.thread_id = Some(exc.thread_id);
        summary.thread=Some(thread_name(exc.thread_id));
        let code = exc.raw.exception_record.exception_code;
        let addr = exc.raw.exception_record.exception_address;
        let crashing_tid = exc.thread_id;
        summary.exception_code_hex = format!("0x{code:08X}");
        summary.crash_address_hex = format!("0x{addr:016X}");
        summary.exception_friendly = friendly_windows_exception(code);

        // Interpret access violation target address (Parameter 1 on Windows x64)
        let num_params = exc.raw.exception_record.number_parameters as usize;
        if code == 0xC0000005 && num_params >= 2 {
            let access_op = match exc.raw.exception_record.exception_information[0] {
                0 => "reading",
                1 => "writing",
                8 => "executing",
                _ => "accessing",
            };
            let target_addr = exc.raw.exception_record.exception_information[1];
            let hint = if target_addr < 0x10000 {
                "Null Pointer Dereference (destroyed or uninitialized object)"
            } else {
                "Invalid / Freed Memory Pointer"
            };
            summary.crash_address_detail = Some(format!(
                "Failed {access_op} 0x{target_addr:016X} — {hint}"
            ));
        } else {
            summary.crash_address_detail = Some(format!("Instruction address 0x{addr:016X}"));
        }

        if let Some(ref mods) = modules {
            if let Some(m) = mods.module_at_address(addr) {
                let module_name=crate::crash_activity::module_name(&m.code_file());
                let off = addr.saturating_sub(m.base_address());
                summary.faulting_module = Some(module_name.clone());
                summary.faulting_offset = Some(off);
                summary.stack_frames.push(format!("#00 {module_name} + 0x{off:X}  [Crash RIP]"));
            }

            // Walk raw stack bytes of crashing thread to reconstruct module return addresses!
            if let Ok(threads) = dump.get_stream::<MinidumpThreadList>() {
                if let Some(thread) = threads.threads.iter().find(|t| t.raw.thread_id == crashing_tid) {
                    let stack_start = thread.raw.stack.start_of_memory_range;
                    let stack_bytes: Option<Vec<u8>> = dump
                        .get_stream::<MinidumpMemoryList>()
                        .ok()
                        .and_then(|ml| ml.memory_at_address(stack_start).map(|m| m.bytes.iter().copied().take(8192).collect()))
                        .or_else(|| {
                            dump.get_stream::<MinidumpMemory64List>()
                                .ok()
                                .and_then(|ml| ml.memory_at_address(stack_start).map(|m| m.bytes.iter().copied().take(8192).collect()))
                        });

                    if let Some(bytes) = stack_bytes {
                        let scan_len = bytes.len().min(8192);
                        let mut frame_no = 1usize;
                        for chunk in bytes[..scan_len].chunks_exact(8) {
                            let candidate = u64::from_le_bytes(chunk.try_into().unwrap());
                            if candidate == addr {
                                continue;
                            }
                            if let Some(m) = mods.module_at_address(candidate) {
                                let mname=crate::crash_activity::module_name(&m.code_file());
                                let lower_m = mname.to_lowercase();
                                // Skip noisy system kernel frames unless relevant
                                if lower_m == "ntdll.dll" || lower_m == "kernel32.dll" || lower_m == "kernelbase.dll" {
                                    continue;
                                }
                                let off = candidate.saturating_sub(m.base_address());
                                let line = format!("#{frame_no:02} {mname} + 0x{off:X} [possible return address]");
                                if !summary.stack_frames.contains(&line) {
                                    summary.stack_frames.push(line);
                                    frame_no += 1;
                                    if frame_no > 18 {
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Scan minidump memory regions for Unreal Engine UTF-16LE / UTF-8 fatal errors (e.g. LowLevelFatalError / ObjectSerializationError)
    summary.extracted_fatal_error = extract_fatal_from_minidump(&dump);

    Ok(summary)
}

fn clean_extracted_fatal(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(768));
    let mut prev_nl = false;
    for ch in raw.chars() {
        if ch == '\0' {
            break;
        }
        if ch == '\r' {
            continue;
        }
        if ch == '\n' {
            if !prev_nl && !out.is_empty() {
                out.push('\n');
            }
            prev_nl = true;
            continue;
        }
        if ch == '\t' || (ch >= ' ' && ch <= '~') {
            out.push(ch);
            prev_nl = false;
        } else {
            break;
        }
        if out.len() >= 760 {
            break;
        }
    }
    out.trim().to_string()
}

fn score_fatal_candidate(s: &str) -> u32 {
    let low = s.to_ascii_lowercase();
    let mut score = 0u32;
    if low.contains("lowlevelfatalerror") {
        score += 40;
    }
    if low.contains("objectserializationerror") {
        score += 50;
    }
    if low.contains("[file:") && low.contains("[line:") {
        score += 30;
    }
    if low.contains("/game/") || low.contains("/mods/") {
        score += 20;
    }
    if low.contains("fatal error:") {
        score += 25;
    }
    if low.contains("assertion failed:") {
        score += 20;
    }
    score + (s.len().min(400) as u32 / 10)
}

fn scan_bytes_for_fatal_strings(bytes: &[u8], best: &mut Option<(u32, String)>) {
    // 1. UTF-16LE markers (how UE5 stores GErrorMessage / LowLevelFatalError in Windows minidumps)
    const U16_MARKERS: &[&[u8]] = &[
        b"L\0o\0w\0L\0e\0v\0e\0l\0F\0a\0t\0a\0l\0E\0r\0r\0o\0r\0",
        b"O\0b\0j\0e\0c\0t\0S\0e\0r\0i\0a\0l\0i\0z\0a\0t\0i\0o\0n\0E\0r\0r\0o\0r\0:\0",
        b"F\0a\0t\0a\0l\0 \0e\0r\0r\0o\0r\0:\0",
        b"A\0s\0s\0e\0r\0t\0i\0o\0n\0 \0f\0a\0i\0l\0e\0d\0:\0",
    ];
    for marker in U16_MARKERS {
        if bytes.len() < marker.len() {
            continue;
        }
        let mut pos = 0usize;
        let mut hits = 0usize;
        while pos + marker.len() <= bytes.len() && hits < 4 {
            if let Some(rel) = bytes[pos..]
                .windows(marker.len())
                .position(|w| w == *marker)
            {
                let start = pos + rel;
                let end = (start + 1536).min(bytes.len());
                let slice = &bytes[start..end];
                let mut units = Vec::with_capacity(slice.len() / 2);
                for pair in slice.chunks_exact(2) {
                    let u = u16::from_le_bytes([pair[0], pair[1]]);
                    if u == 0 {
                        break;
                    }
                    units.push(u);
                }
                let decoded = clean_extracted_fatal(&String::from_utf16_lossy(&units));
                if decoded.len() >= 24 {
                    let sc = score_fatal_candidate(&decoded);
                    if best.as_ref().is_none_or(|(b, _)| sc > *b) {
                        *best = Some((sc, decoded));
                    }
                }
                pos = start + marker.len();
                hits += 1;
            } else {
                break;
            }
        }
    }

    // 2. UTF-8 / ASCII markers
    const U8_MARKERS: &[&[u8]] = &[
        b"LowLevelFatalError",
        b"ObjectSerializationError:",
        b"Fatal error:",
        b"Assertion failed:",
    ];
    for marker in U8_MARKERS {
        if bytes.len() < marker.len() {
            continue;
        }
        let mut pos = 0usize;
        let mut hits = 0usize;
        while pos + marker.len() <= bytes.len() && hits < 4 {
            if let Some(rel) = bytes[pos..]
                .windows(marker.len())
                .position(|w| w == *marker)
            {
                let start = pos + rel;
                let end = (start + 768).min(bytes.len());
                let slice = &bytes[start..end];
                let nul_end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
                let decoded = clean_extracted_fatal(&String::from_utf8_lossy(&slice[..nul_end]));
                if decoded.len() >= 24 {
                    let sc = score_fatal_candidate(&decoded);
                    if best.as_ref().is_none_or(|(b, _)| sc > *b) {
                        *best = Some((sc, decoded));
                    }
                }
                pos = start + marker.len();
                hits += 1;
            } else {
                break;
            }
        }
    }
}

fn extract_fatal_from_minidump<T: std::ops::Deref<Target = [u8]>>(
    dump: &Minidump<'_, T>,
) -> Option<String> {
    const MAX_SCAN_BYTES: usize = 32 * 1024 * 1024;
    let mut scanned = 0usize;
    let mut best: Option<(u32, String)> = None;

    if let Ok(ml) = dump.get_stream::<MinidumpMemoryList>() {
        for region in ml.iter() {
            if scanned >= MAX_SCAN_BYTES {
                break;
            }
            let take = region.bytes.len().min(MAX_SCAN_BYTES - scanned);
            scan_bytes_for_fatal_strings(&region.bytes[..take], &mut best);
            scanned += take;
            if best.as_ref().is_some_and(|(s, _)| *s >= 140) {
                break;
            }
        }
    }
    if best.as_ref().is_none_or(|(s, _)| *s < 140) && scanned < MAX_SCAN_BYTES {
        if let Ok(ml64) = dump.get_stream::<MinidumpMemory64List>() {
            for region in ml64.iter() {
                if scanned >= MAX_SCAN_BYTES {
                    break;
                }
                let take = region.bytes.len().min(MAX_SCAN_BYTES - scanned);
                scan_bytes_for_fatal_strings(&region.bytes[..take], &mut best);
                scanned += take;
                if best.as_ref().is_some_and(|(s, _)| *s >= 140) {
                    break;
                }
            }
        }
    }

    best.map(|(_, s)| s)
}

fn friendly_windows_exception(code: u32) -> String {
    match code {
        0x00004000 => "Unreal Engine Fatal Error / Assert".into(),
        0xC0000005 => "Memory Access Violation (EXCEPTION_ACCESS_VIOLATION)".into(),
        0xC00000FD => "Stack Overflow (EXCEPTION_STACK_OVERFLOW)".into(),
        0xC000001D => "Illegal CPU Instruction (EXCEPTION_ILLEGAL_INSTRUCTION)".into(),
        0xC0000094 => "Integer Divide by Zero".into(),
        0xE06D7363 => "Unhandled C++ Exception".into(),
        0x80000003 => "Debug Breakpoint / Fatal Assert".into(),
        _ => format!("Windows Exception 0x{code:08X}"),
    }
}

fn empty_report_meta(
    source_path: String,
    severity: &str,
    category: &str,
    headline: String,
    what_went_wrong: String,
    where_it_happened: String,
    suspect_mods: Vec<SuspectMod>,
    suggested_fixes: Vec<String>,
    engine_version: Option<String>,
    exception_code: Option<String>,
    faulting_module: Option<String>,
    raw_excerpt: String,
) -> CrashReport {
    CrashReport {
        source_path,
        severity: severity.into(),
        category: category.into(),
        headline,
        what_went_wrong,
        where_it_happened,
        suspect_mods,
        evidence_sources: Vec::new(),
        suggested_fixes,
        engine_version,
        exception_code,
        crash_address: None,
        faulting_module,
        call_stack_frames: Vec::new(),
        crash_timeline: Vec::new(),
        loaded_mod_dlls: Vec::new(),
        memory_summary: None,
        os_and_cpu: None,
        raw_excerpt,
        bundle_name: None,
        activity: Default::default(),
        viewer_logs: Vec::new(),
        shared_zip: None,
        serialization: None,
        brief: None,
        matches: Vec::new(),
        redacted_share_text: String::new(),
        profile_id: None,
        profile_name: None,
        modlist_at_crash: Vec::new(),
        is_archived: false,
    }
}

fn extract_call_stack_frames(
    xml: Option<&UeCrashXml>,
    dmp: Option<&MinidumpSummary>,
    logs: &str,
) -> Vec<String> {
    let mut frames = Vec::new();

    // 1. Minidump stack frames (from real .dmp!)
    if let Some(d) = dmp {
        for f in &d.stack_frames {
            if !frames.contains(f) {
                frames.push(f.clone());
            }
        }
    }

    // 2. UE5 XML PCallStack / Thread CallStacks
    if let Some(x) = xml {
        for raw in std::iter::once(&x.call_stack).chain(x.thread_call_stacks.iter()) {
            for line in raw.lines() {
                let t = line.trim();
                if !t.is_empty() && frames.len() < 30 && !frames.contains(&t.to_string()) {
                    frames.push(t.to_string());
                }
            }
        }
    }

    // 3. LogWindows: Error: / hex address stack frames / Blueprint Script Stack in RSDragonwilds.log
    let frame_re = Regex::new(
        r"(?i)(?:0x[0-9a-f]{8,16}\s+\S+|LogWindows:\s*Error:\s*\[Callstack\].+|Script Stack\s*\(\d+\s*frames?\).*|BP_[A-Za-z0-9_]+\.[A-Za-z0-9_]+)"
    ).unwrap();
    for line in logs.lines() {
        let t = line.trim();
        if frame_re.is_match(t) && frames.len() < 35 {
            let cleaned = t
                .split("LogWindows: Error:")
                .last()
                .unwrap_or(t)
                .trim()
                .to_string();
            if !cleaned.is_empty() && !frames.contains(&cleaned) {
                frames.push(cleaned);
            }
        }
    }

    frames
}

fn extract_crash_timeline(logs: &str) -> Vec<String> {
    let interesting = Regex::new(
        r"(?i)(?:Starting Lua mod|Loaded mod|RuneSchema|MountPak|LogPakFile|LogIoStore|LoadMap:|Browse:|LogWindows:\s*Error:|Fatal error|Assertion failed|\[Lua\].*Error|Unhandled Exception|Out of memory|DXGI_ERROR)"
    ).unwrap();
    let matched: Vec<String> = logs
        .lines()
        .filter(|l| interesting.is_match(l))
        .map(|l| redact_user_paths(l.trim()))
        .collect();
    let start = matched.len().saturating_sub(14);
    matched[start..].to_vec()
}

// Source: RuneSchema BRIDGE-DIAGNOSTICS and RegistryBridge.cpp. Pending
// retries and disconnects are normal lifecycle events.
fn bridge_failure(line: &str) -> Option<(&'static str, &'static str)> {
    let json = line.get(line.find('{')?..=line.rfind('}')?)?;
    let event: serde_json::Value = serde_json::from_str(json).ok()?;
    bridge_event_failure(&event)
}

fn bridge_event_failure(event: &serde_json::Value) -> Option<(&'static str, &'static str)> {
    if event.get("schemaVersion")?.as_u64()? != 1 {
        return None;
    }
    match (event.get("outcome")?.as_str()?, event.get("reasonCode")?.as_str()?) {
        ("expired" | "rejected", "bridge_not_ready") => Some((
            "bridge_not_ready", "The bridge was still unavailable when the request expired or was rejected.",
        )),
        ("rejected", "callback_failed") => Some((
            "callback_failed", "RuneSchema reported that the action callback threw an error.",
        )),
        ("rejected", "callback_contract_mismatch") => Some((
            "callback_contract_mismatch", "The callback's layout or contract did not match what the bridge expected.",
        )),
        ("rejected", "registry_missing") => Some((
            "registry_missing", "The requested entry was not registered in RuneSchema's registry.",
        )),
        _ => None,
    }
}

fn latest_bridge_failure(text: &str) -> Option<(String, (&'static str, &'static str))> {
    let from_snapshot = || {
        let snapshot: serde_json::Value = serde_json::from_str(text).ok()?;
        if snapshot.get("schemaVersion")?.as_u64()? != 1 { return None; }
        snapshot.get("events")?.as_array()?.iter().rev()
            .find_map(|event| bridge_event_failure(event).map(|failure| (event.to_string(), failure)))
    };
    from_snapshot().or_else(|| text.lines().rev()
        .find_map(|line| bridge_failure(line).map(|failure| (line.to_owned(), failure))))
}

fn explicit_failure(line: &str) -> bool {
    let mut body = line.trim();
    while let Some((tag, rest)) = body.strip_prefix('[').and_then(|text| text.split_once(']')) {
        if tag.eq_ignore_ascii_case("error") || tag.eq_ignore_ascii_case("fatal") {
            return true;
        }
        body = rest.trim_start();
    }
    if let Some((category, rest)) = body.split_once(':') {
        if category.starts_with("Log") && category.bytes().all(|ch| ch.is_ascii_alphanumeric() || ch == b'_') {
            body = rest.trim_start();
        }
    }
    let lower = body.to_ascii_lowercase();
    ["error:", "error in ", "fatal:", "fatal error:"].iter().any(|prefix| lower.starts_with(prefix))
}

fn schema_failure(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    explicit_failure(&lower) &&
        ["failed to parse", "invalid json", "failed to deserialize", "schema validation failed", "missing required dependency"]
            .iter().any(|marker| lower.contains(marker))
}

fn signature_failure(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    explicit_failure(&lower) &&
        ["guobjectarray not found", "fnamepool not found", "aob scan failed", "property offset not found"]
            .iter().any(|marker| lower.contains(marker))
}

#[derive(Debug,Clone,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct SerializationFailure {
    file:Option<String>, line:Option<u32>, pub(crate) package:String, package_id:Option<String>,
    class_name:Option<String>, object:Option<String>, expected:u64, actual:u64, message:String
}

fn serialization_failure(text:&str,primary:bool)->Option<SerializationFailure>{
    let low_text = text.to_ascii_lowercase();
    let has_size_mismatch = low_text.contains("serial size mismatch");
    let has_obj_ser = low_text.contains("objectserializationerror");
    if !has_size_mismatch && !has_obj_ser { return None }

    let size=Regex::new(r"(?i)serial size mismatch\s*:\s*expected read size\s*[:=]?\s*(\d+)\s*,?\s*actual read size\s*[:=]?\s*(\d+)").ok()?;
    let header=Regex::new(r"(?i)\[file:\s*([^\]\r\n]+)\]\s*\[line:\s*(\d+)\s*\]").ok()?;
    let package=Regex::new(r"(?i)ObjectSerializationError\s*:\s*(/[^\s():]+)(?:\s*\((0x[0-9a-f]+)\))?").ok()?;
    let object_full=Regex::new(r"-\s*([A-Za-z_][A-Za-z0-9_]*)\s+(/[^\s:]+)").ok()?;
    let class_only=Regex::new(r"(?i)ObjectSerializationError\s*:\s*/[^\s():]+(?:\s*\(0x[0-9a-f]+\))?\s*-\s*([A-Za-z_][A-Za-z0-9_]*)").ok()?;
    let lines=text.lines().collect::<Vec<_>>();

    // Pass 1: exact serial size mismatch (preserves exact byte counts)
    if has_size_mismatch {
        for i in (0..lines.len()).rev(){
            if !lines[i].to_ascii_lowercase().contains("serial size mismatch"){continue}
            let mut start=i;
            for j in (i.saturating_sub(5)..=i).rev(){
                let lower=lines[j].to_ascii_lowercase();
                if j<i&&(lower.contains("serial size mismatch")||lower.contains("unhandled exception")){break}
                if lower.contains("objectserializationerror")||lower.contains("[file:"){start=j}
                if lower.contains("fatal error:")||lower.contains("lowlevelfatalerror"){start=j;break}
            }
            let context=lines[start..=i].join("\n");
            let flat=context.replace(['\r','\n']," ");
            if !primary&&!flat.to_ascii_lowercase().contains("fatal error:")&&!flat.to_ascii_lowercase().contains("lowlevelfatalerror")&&!lines[i].to_ascii_lowercase().contains("logwindows: error:"){continue}
            let Some(s)=size.captures(&flat) else{continue};
            let Some(p)=package.captures(&flat) else{continue};
            let h=header.captures(&flat);let obj=object_full.captures(&flat);
            let end=if let Some(at)=size.find(lines[i]){at.end()}else{lines[i].len()};
            let mut message=lines[start..i].to_vec();message.push(&lines[i][..end]);
            return Some(SerializationFailure{
               file:h.as_ref().map(|v|v[1].trim().into()),line:h.and_then(|v|v[2].parse().ok()),
               package:p[1].into(),package_id:p.get(2).map(|v|v.as_str().into()),
               class_name:obj.as_ref().map(|v|v[1].into()),object:obj.map(|v|v[2].into()),
               expected:s[1].parse().ok()?,actual:s[2].parse().ok()?,message:message.join("\n")
            })
        }
    }

    // Pass 2: direct ObjectSerializationError: /Game/... (0xHEX) - ClassName (e.g. AsyncLoading2.cpp:2665 property-layout mismatch)
    if has_obj_ser {
        for i in (0..lines.len()).rev() {
            if !lines[i].to_ascii_lowercase().contains("objectserializationerror") { continue }
            let mut start = i;
            for j in (i.saturating_sub(4)..=i).rev() {
                let lower = lines[j].to_ascii_lowercase();
                if lower.contains("[file:") || lower.contains("lowlevelfatalerror") || lower.contains("fatal error:") {
                    start = j;
                    if lower.contains("lowlevelfatalerror") || lower.contains("fatal error:") {
                        break;
                    }
                }
            }
            let end_line = (i + 1).min(lines.len().saturating_sub(1));
            let slice_end = if end_line > i && (lines[end_line].trim().starts_with('(') || lines[end_line].trim().starts_with('-') || lines[end_line].trim().starts_with('/')) {
                end_line
            } else {
                i
            };
            let context = lines[start..=slice_end].join("\n");
            let flat = context.replace(['\r', '\n'], " ");
            let flat_low = flat.to_ascii_lowercase();
            if !primary
                && !flat_low.contains("fatal error:")
                && !flat_low.contains("lowlevelfatalerror")
                && !lines[i].to_ascii_lowercase().contains("logwindows: error:")
            {
                continue;
            }
            let Some(p) = package.captures(&flat) else { continue };
            let h = header.captures(&flat);
            let obj = object_full.captures(&flat);
            let cls = obj
                .as_ref()
                .map(|v| v[1].to_string())
                .or_else(|| class_only.captures(&flat).map(|v| v[1].to_string()));
            return Some(SerializationFailure {
                file: h.as_ref().map(|v| v[1].trim().into()),
                line: h.and_then(|v| v[2].parse().ok()),
                package: p[1].into(),
                package_id: p.get(2).map(|v| v.as_str().into()),
                class_name: cls,
                object: obj.map(|v| v[2].into()),
                expected: 0,
                actual: 0,
                message: context.trim().to_string(),
            });
        }
    }
    None
}

pub fn analyze_for_profile(
    text: String,
    db: &Database,
    data: &Path,
    profile: Option<String>,
) -> AppResult<CrashReport> {
    analyze_for_profile_with_context(text, db, data, profile, None)
}

pub fn analyze_for_profile_with_context(
    text: String,
    db: &Database,
    data: &Path,
    profile: Option<String>,
    inst: Option<&GameInstallation>,
) -> AppResult<CrashReport> {
    let mut report = analyze_pasted_crash_with_context(text, inst)?;
    let p = match profile {
        Some(id) => db.get_profile(&id)?,
        None => db.get_active_profile()?,
    };
    report.modlist_at_crash = db
        .list_profile_mods(&p.id)?
        .into_iter()
        .filter(|e| e.enabled)
        .map(|e| ModSnapshotEntry {
            mod_id: e.mod_record.id,
            name: e.mod_record.name,
            folder_name: e.mod_record.folder_name,
            version: e.mod_record.version,
            lane: e.mod_record.lane,
            is_master: e.mod_record.is_master,
            sort_order: e.sort_order,
        })
        .collect();
    report.profile_name = Some(p.name);
    report.profile_id = Some(p.id);
    enrich_suspect_mods(&mut report, None, None, Some(db), Some(data));
    report.redacted_share_text = build_redacted_share_text(&report);
    Ok(report)
}

pub(crate) fn analyze_pasted_crash(text: String) -> AppResult<CrashReport> {
    analyze_pasted_crash_with_context(text, None)
}

pub(crate) fn analyze_pasted_crash_with_context(
    text: String,
    inst: Option<&GameInstallation>,
) -> AppResult<CrashReport> {
    if text.trim().is_empty() || text.len() > 1024 * 1024 {
        return Err(crate::AppError::Config(
            "Paste up to 1 MiB of crash text.".into(),
        ));
    }
    let xml = text
        .contains("<ErrorMessage>")
        .then(|| parse_crash_context_xml(&text));
    let mut r = diagnose(Path::new(""), xml.as_ref(), None, &text);
    r.activity.ingest("Excerpt", &text);
    crate::crash_activity::finish(&mut r);
    r.brief = build_crash_brief(&r, xml.as_ref(), None, inst);
    r.redacted_share_text = build_redacted_share_text(&r);
    Ok(r)
}

fn diagnose(
    target: &Path,
    xml: Option<&UeCrashXml>,
    dmp: Option<&MinidumpSummary>,
    logs: &str,
) -> CrashReport {
    let source_path = target.to_string_lossy().to_string();
    let engine_version = xml
        .map(|x| x.engine_version.clone())
        .filter(|s| !s.is_empty());
    let exception_code = dmp
        .map(|d| format!("{} ({})", d.exception_friendly, d.exception_code_hex))
        .filter(|s| !s.trim().starts_with('('));
    let faulting_module = dmp.and_then(|d| {
        d.faulting_module.as_ref().map(|m| {
            if let Some(off) = d.faulting_offset {
                format!("{m} + 0x{off:X}")
            } else {
                m.clone()
            }
        })
    });

    let err_msg = xml.map(|x| x.error_message.as_str()).unwrap_or("");
    let dmp_fatal = dmp.and_then(|d| d.extracted_fatal_error.as_deref()).unwrap_or("");
    let call_stack = xml.map(|x| x.call_stack.as_str()).unwrap_or("");
    let dump_exception = dmp.is_some_and(|dump| !dump.exception_code_hex.is_empty());
    let ensure = xml.is_some_and(|ctx| ctx.is_ensure || ctx.crash_type.eq_ignore_ascii_case("Ensure"));
    let primary_crash = dump_exception || !dmp_fatal.is_empty() || xml.is_some_and(|ctx| !ctx.is_ensure && !ctx.crash_type.eq_ignore_ascii_case("Ensure")
        && (ctx.is_assert || !ctx.error_message.is_empty() || !ctx.crash_type.is_empty()));
    let all_text = if primary_crash || ensure {
        [err_msg, dmp_fatal, call_stack]
            .into_iter()
            .filter(|s| !s.trim().is_empty())
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        logs.to_owned()
    };
    let lower_all = all_text.to_lowercase();

    let call_stack_frames = extract_call_stack_frames(xml, dmp, if primary_crash || ensure { "" } else { logs });
    let crash_timeline = extract_crash_timeline(logs);
    let loaded_mod_dlls = dmp.map(|d| d.loaded_mod_dlls.clone()).unwrap_or_default();
    let crash_address = dmp.and_then(|d| d.crash_address_detail.clone());
    let memory_summary = xml.and_then(|x| x.memory_summary.clone());
    let os_and_cpu = dmp.and_then(|d| d.os_and_cpu.clone());

    let attach_deep = |mut r: CrashReport| {
        r.call_stack_frames = call_stack_frames.clone();
        r.crash_timeline = crash_timeline.clone();
        r.loaded_mod_dlls = loaded_mod_dlls.clone();
        r.crash_address = crash_address.clone();
        r.memory_summary = memory_summary.clone();
        r.os_and_cpu = os_and_cpu.clone();
        if let Some(d)=dmp{
            r.activity.thread=d.thread.clone();
            r.activity.instruction=(!d.crash_address_hex.is_empty()).then(||d.crash_address_hex.clone());
            r.activity.samples=d.samples.clone();
            for name in &d.loaded_mod_dlls{r.activity.loaded(name,false)}
            if let Some(name)=&d.faulting_module {r.activity.loaded(name,true)}
        }
        if r.activity.thread.is_none(){
            r.activity.thread=xml.and_then(|x|x.crashed_thread.as_ref()).map(|t|format!("{} · TID {}",t.name,t.id));
        }
        if xml.is_some_and(|x|matches!(x.crash_type.to_ascii_lowercase().as_str(),"hang"|"stall"|"hitch")){
            r.activity.stall=Some(format!("Unreal reported a stall. {}",redact_user_paths(err_msg)));
        }
        r
    };

    if xml.is_some_and(|x|matches!(x.crash_type.to_ascii_lowercase().as_str(),"hang"|"stall"|"hitch")) {
        return attach_deep(empty_report_meta(source_path,"warning","Unreal stall","Unreal reported an unresponsive thread.".into(),
            if err_msg.is_empty(){"The captured stack shows where execution was sampled. One snapshot cannot establish what caused the wait.".into()}else{redact_user_paths(err_msg)},
            call_stack_frames.first().cloned().unwrap_or_else(||"Review thread samples".into()),vec![],
            vec!["Check game and render thread samples against a second dump taken during the same freeze.".into()],
            engine_version,exception_code,faulting_module,tail_lines(&all_text,30)));
    }
    if ensure && !dump_exception {
        return attach_deep(empty_report_meta(
            source_path, "warning", "Unreal Ensure",
            "Unreal reported a nonfatal engine check.".into(),
            err_msg.trim().into(),
            call_stack_frames.first().cloned().unwrap_or_else(|| "Unreal Engine".into()),
            Vec::new(), Vec::new(), engine_version, exception_code, faulting_module,
            tail_lines(&all_text, 30),
        ));
    }

    if let Some(asset)=serialization_failure(&all_text,primary_crash){
        let name=asset.package.rsplit('/').next().unwrap_or("asset");
        let mount=asset.package.split('/').nth(1).unwrap_or("");
        let site=asset.file.as_deref().and_then(|p|p.rsplit(['/', '\\']).next()).unwrap_or("Unreal package loader");
        let loc=asset.line.map(|line|format!("{site} · line {line}")).unwrap_or_else(||site.into());
        let (headline, what_wrong) = if asset.expected > 0 || asset.actual > 0 {
            let delta = asset.expected.abs_diff(asset.actual);
            let direction = if asset.actual < asset.expected { "fewer" } else { "more" };
            (
                format!("Unreal stopped while reading {name}."),
                format!("The loader expected {} bytes and read {} ({delta} {direction}). The cooked asset may be incompatible with this build, incomplete, or overridden by another package. The size check alone cannot identify which.", asset.expected, asset.actual),
            )
        } else if let Some(ref cls) = asset.class_name {
            (
                format!("Unreal failed to serialize {name} against {cls}."),
                format!("{name} has a serialization/property-layout mismatch against {cls} while loading in {loc} and needs to be recooked or reserialized."),
            )
        } else {
            (
                format!("Unreal stopped while serializing {name}."),
                format!("ObjectSerializationError while loading {name} in {loc}. The cooked asset likely has a schema or property-layout mismatch and needs to be recooked."),
            )
        };
        let mut result=empty_report_meta(source_path,"critical","Unreal asset serialization",
            headline,
            what_wrong,
            loc,Vec::new(),vec![
               format!("Check which package supplies /{mount}/. Compare its version with your game build and look for duplicate or older PAK files."),
               "Retest with the matching package and its companion files on a copy of the affected profile. Keep your original saves untouched.".into(),
               "If this persists on a clean profile, verify the base game files and send the ObjectSerializationError line to the mod author.".into()
            ],engine_version,exception_code,faulting_module,asset.message.clone());
        result.serialization=Some(asset);
        return attach_deep(result)
    }

    // Rule 0: Out of Memory / VRAM exhaustion
    if all_text.lines().any(|line| {
        let lower = line.to_ascii_lowercase();
        (primary_crash || explicit_failure(line) || lower.starts_with("ran out of memory allocating") || lower.starts_with("out of video memory")) &&
            ["ran out of memory allocating", "out of video memory", "e_outofmemory"].iter().any(|pattern| lower.contains(pattern))
    }) {
        return attach_deep(empty_report_meta(
            source_path,
            "critical",
            "Out of System RAM or GPU VRAM",
            "RuneScape: Dragonwilds ran out of available memory (RAM or VRAM).".into(),
            "Unreal Engine attempted an allocation that exceeded available physical memory/pagefile or graphics card VRAM.".into(),
            memory_summary
                .clone()
                .unwrap_or_else(|| "Unreal Engine Memory Allocator".into()),
            Vec::new(),
            vec![
                "Close background browsers/apps or increase Windows pagefile size.".into(),
                "Lower texture/shadow settings or test without high-res texture/asset .pak mods.".into(),
            ],
            engine_version,
            exception_code,
            faulting_module,
            extract_relevant_lines(&all_text, &["memory", "allocating", "vram", "fatal"]),
        ));
    }

    // Rule 0b: Third-Party Overlay / Hook Conflict (ReShade / RTSS / Overwolf)
    if let Some(overlay) = loaded_mod_dlls.iter().find(|d| {
        let l = d.to_lowercase();
        l.contains("reshade") || l.contains("rtsshooks") || l.contains("owclient")
    }) {
        if faulting_module
            .as_deref()
            .map(|m| m.to_lowercase().contains(&overlay.to_lowercase()))
            .unwrap_or(false)
        {
            return attach_deep(empty_report_meta(
                source_path,
                "warning",
                "Overlay / Graphics Hook Conflict",
                format!("A third-party graphics hook ({overlay}) crashed inside the game process."),
                format!("The minidump's faulting instruction landed inside {overlay} rather than RuneScape: Dragonwilds or UE4SS."),
                faulting_module.clone().unwrap_or_else(|| overlay.clone()),
                Vec::new(),
                vec![
                    format!("Temporarily disable {overlay} (RivaTuner / ReShade / Overwolf / Discord Overlay) and relaunch."),
                ],
                engine_version,
                exception_code,
                faulting_module,
                extract_relevant_lines(&all_text, &[overlay, "d3d12", "exception"]),
            ));
        }
    }

    // Rule 1: UE4SS Signature / Game Update Mismatch
    if !primary_crash && logs.lines().rev().find(|line| {
        let lower = line.to_ascii_lowercase();
        signature_failure(line) || lower.contains("aob scan completed successfully") || lower.contains("aob scans completed successfully")
    }).is_some_and(signature_failure) {
        return attach_deep(empty_report_meta(
            source_path,
            "warning",
            "UE4SS / Game Version Mismatch",
            "UE4SS could not hook into RuneScape: Dragonwilds' engine memory.".into(),
            "UE4SS failed its memory signature scan (GUObjectArray / FNamePool). This almost always happens right after a RuneScape: Dragonwilds patch changes the game binary layout while an older version of UE4SS is installed.".into(),
            "UE4SS startup initialization (Binaries/ue4ss/UE4SS.log)".into(),
            vec![make_suspect(
                "UE4SS",
                Some(ModLane::Ue4ssCore),
                "Failed engine signature scan during startup.",
            )],
            vec![
                "Update your UE4SS Master File to a build that supports the current RuneScape: Dragonwilds version.".into(),
                "Or, if you have a Vanilla Game Snapshot from before the update, restore it in Saves & Backups so your mods keep working.".into(),
            ],
            engine_version,
            exception_code,
            faulting_module,
            extract_relevant_lines(&all_text, &["not found", "aob", "signature", "error"]),
        ));
    }

    // A runtime diagnostic can explain a failed operation without proving a crash.
    if !primary_crash {
        if let Some((line, (code, explanation))) = latest_bridge_failure(logs) {
            return attach_deep(empty_report_meta(
                source_path, "warning", "RuneSchema Bridge Diagnostic",
                format!("RuneSchema reported {code}."),
                explanation.into(),
                "RuneSchema bridge action".into(),
                Vec::new(),
                vec!["Open the RuneSchema diagnostics reference for the bridge event fields.".into()],
                engine_version, exception_code, faulting_module, redact_user_paths(&line),
            ));
        }
        let is_runeschema_log = target.file_name().and_then(|name| name.to_str())
            .is_some_and(|name| name.to_ascii_lowercase().starts_with("runeschema"));
        if let Some(line) = logs.lines().rev().find(|line|
            (is_runeschema_log || line.to_ascii_lowercase().contains("runeschema")) && schema_failure(line))
        {
            let mod_path = Regex::new(r"(?i)mods[/\\]([A-Za-z0-9_.-]+)[/\\]").unwrap();
            let mod_name = mod_path.captures_iter(line).filter_map(|capture| capture.get(1))
                .map(|name| name.as_str()).find(|name| !name.eq_ignore_ascii_case("runeschema"));
            return attach_deep(empty_report_meta(
                source_path, "warning", "RuneSchema Mod Error",
                mod_name.map(|name| format!("RuneSchema reported a load error for {name}."))
                    .unwrap_or_else(|| "RuneSchema reported a load error.".into()),
                redact_user_paths(line.trim()),
                mod_name.unwrap_or("RuneSchema mod loader").into(),
                mod_name.into_iter().map(|name| make_suspect(name, Some(ModLane::RuneschemaMod), "Named in the loader error.")).collect(),
                vec!["Review the file and loader error shown in the report.".into()],
                engine_version, exception_code, faulting_module, redact_user_paths(line),
            ));
        }
    }

    // Rule 3: Specific UE4SS Lua Mod Runtime Error
    let lua_re = Regex::new(r"(?i)(?:mods[/\\]([A-Za-z0-9_\-.]+)[/\\]scripts[/\\]([^:\r\n]+\.lua):(\d+):([^\r\n]+))").unwrap();
    if let Some(caps) = (!primary_crash).then(|| logs.lines().rev()
        .filter(|line| explicit_failure(line))
        .find_map(|line| lua_re.captures(line))).flatten() {
        let mod_folder = caps.get(1).map(|m| m.as_str()).unwrap_or("UnknownMod");
        let script_file = caps.get(2).map(|m| m.as_str()).unwrap_or("main.lua");
        let line_no = caps.get(3).map(|m| m.as_str()).unwrap_or("?");
        let lua_err = caps.get(4).map(|m| m.as_str().trim()).unwrap_or("Lua runtime error");

        return attach_deep(empty_report_meta(
            source_path,
            "warning",
            "UE4SS Lua Mod Error",
            format!("The UE4SS mod '{mod_folder}' threw a Lua script error."),
            format!("Lua execution failed inside '{mod_folder}' with: {lua_err}. This commonly happens when a script accesses an invalid/garbage-collected game object or an API changed in a game update."),
            format!("ue4ss/Mods/{mod_folder}/Scripts/{script_file} at line {line_no}"),
            vec![make_suspect(
                mod_folder,
                Some(ModLane::Ue4ssMod),
                &format!("Direct Lua exception in {script_file}:{line_no}"),
            )],
            vec![
                format!("Disable '{mod_folder}' in the UE4SS lane, click Deploy, and relaunch."),
                format!("Check '{mod_folder}' on Nexus Mods for an updated version or compatibility note."),
            ],
            engine_version,
            exception_code,
            faulting_module,
            extract_relevant_lines(&all_text, &[mod_folder, ".lua:", "[lua]", "error"]),
        ));
    }

    // Rule 4: Pak / IoStore Mounting Failure
    let pak_re = Regex::new(r"(?i)([A-Za-z0-9_\-~]+\.(?:pak|utoc|ucas))").unwrap();
    if let Some(pak_name) = all_text.lines().find_map(|line| {
        let lower = line.to_ascii_lowercase();
        let mount_failure = ["failed to mount", "corrupt pak", "invalid pak", "failed to read iostore"]
            .iter().any(|marker| lower.contains(marker));
        (mount_failure && (primary_crash || explicit_failure(line)))
            .then(|| pak_re.captures(line).and_then(|caps| caps.get(1))).flatten()
            .map(|file| file.as_str().to_string())
    }) {

        return attach_deep(empty_report_meta(
            source_path,
            if primary_crash { "critical" } else { "warning" },
            "Pak / IoStore Asset Error",
            format!("Unreal Engine failed to mount or read '{pak_name}'."),
            format!("The game hit an error reading the asset container '{pak_name}'. This happens when a .pak is built for a different game patch, is missing its companion .utoc/.ucas files, or conflicts with another pak mod."),
            format!("Content/Paks/~mods/{pak_name}"),
            vec![make_suspect(
                &pak_name,
                Some(ModLane::VanillaPak),
                "Referenced in Unreal Engine pak/IoStore error.",
            )],
            vec![
                format!("Disable the mod providing '{pak_name}' in the Vanilla Paks lane and re-deploy."),
                "Ensure mods that ship .utoc and .ucas files keep all three files together (this launcher handles prefix pairing automatically).".into(),
            ],
            engine_version,
            exception_code,
            faulting_module,
            extract_relevant_lines(&all_text, &[&pak_name, "pak", "mount", "iostore", "fatal"]),
        ));
    }

    // Rule 5: GPU / DirectX 12 Driver Crash
    if all_text.lines().any(|line| {
        let lower = line.to_ascii_lowercase();
        (primary_crash || explicit_failure(line)) &&
            (lower.contains("dxgi_error_device_hung") || lower.contains("dxgi_error_device_removed"))
    })
        || faulting_module
            .as_deref()
            .map(|m| {
                let l = m.to_lowercase();
                l.contains("nvwgf2umx")
                    || l.contains("d3d12")
                    || l.contains("dxgi")
                    || l.contains("amdxc")
            })
            .unwrap_or(false)
    {
        return attach_deep(empty_report_meta(
            source_path,
            "critical",
            "GPU / DirectX 12 Driver Crash",
            "The graphics driver timed out or crashed (DirectX 12 / RHI).".into(),
            "Unreal Engine lost connection to your graphics card (DXGI Device Hung / D3D12RHI). This is typically caused by GPU driver instability, running out of VRAM, shader compilation glitches, or heavy lighting/Engine.ini tweaks rather than Lua scripts.".into(),
            faulting_module
                .clone()
                .unwrap_or_else(|| "Unreal Engine D3D12RHI / GPU Driver".into()),
            Vec::new(),
            vec![
                "Update your NVIDIA / AMD / Intel GPU drivers.".into(),
                "Check if you have custom Engine.ini rendering tweaks enabled in your profile and test with them cleared.".into(),
                "Try adding '-dx11' in your profile's Launch Arguments if DX12 continues crashing.".into(),
            ],
            engine_version,
            exception_code,
            faulting_module,
            extract_relevant_lines(&all_text, &["d3d12", "dxgi", "nvwgf", "rhi", "gpu", "fatal"]),
        ));
    }

    // Rule 6: UE5 Assertion / Fatal Error with File + Line
    let assert_re =
        Regex::new(r"(?i)(?:Assertion failed|Fatal error):[ \t]*([^\r\n]+)")
            .unwrap();
    if let Some(caps) = assert_re.captures(&all_text)
        .filter(|_| !dump_exception || !dmp.is_some_and(|dump| dump.exception_code_hex == "0xC0000005")) {
        let detail = caps.get(1).map(|m| m.as_str().trim()).unwrap_or("");
        let file_re = Regex::new(r"\[File:([^\]]+)\]\s*\[Line:\s*(\d+)\]").unwrap();
        let location = file_re
            .captures(&all_text)
            .map(|c| format!("{} (Line {})", &c[1], &c[2]))
            .unwrap_or_else(|| {
                faulting_module
                    .clone()
                    .unwrap_or_else(|| "Unreal Engine Core".into())
            });

        return attach_deep(empty_report_meta(
            source_path,
            "critical",
            "Unreal Engine Assertion / Fatal Error",
            "Unreal Engine tripped an internal safety check (Assertion Failed).".into(),
            format!("The engine intentionally halted because an internal invariant failed: {detail}"),
            location,
            Vec::new(),
            vec![
                "If this started right after adding a .pak or Blueprint mod, disable your most recently added mod and retest.".into(),
                "Verify game files in Steam / Xbox App if it still occurs on the Clean Vanilla profile.".into(),
            ],
            engine_version,
            exception_code,
            faulting_module,
            extract_relevant_lines(&all_text, &["assertion", "fatal", "ensure", "error"]),
        ));
    }

    // Rule 7: Memory Access Violation
    if (primary_crash && (lower_all.contains("access_violation") || lower_all.contains("c0000005")))
        || all_text.lines().any(|line| {
            let lower = line.to_ascii_lowercase();
            lower.contains("unhandled exception:") && lower.contains("exception_access_violation")
        })
        || dmp.is_some_and(|d| d.exception_code_hex == "0xC0000005")
    {
        let in_ue4ss = faulting_module
            .as_deref()
            .map(|m| m.to_lowercase().contains("ue4ss") || m.to_lowercase().contains("dwmapi"))
            .unwrap_or(false)
            || call_stack_frames.first().is_some_and(|frame| frame.to_ascii_lowercase().contains("luauobject"));

        return attach_deep(empty_report_meta(
            source_path,
            "critical",
            if in_ue4ss {
                "UE4SS Memory Access Violation"
            } else {
                "Unreal Engine Memory Access Violation"
            },
            if in_ue4ss {
                "The faulting frame points to UE4SS during a memory access violation.".into()
            } else {
                "The game tried to read or write invalid memory (EXCEPTION_ACCESS_VIOLATION).".into()
            },
            if in_ue4ss {
                "The game accessed an invalid memory address. Check for a matching Lua error or hook failure at the crash time before attributing it to a mod.".into()
            } else {
                "A null or corrupted pointer was dereferenced in native code. This can be triggered by an incompatible mod overriding an asset or an outdated script hook.".into()
            },
            faulting_module.clone()
                .or_else(|| call_stack_frames.first().cloned())
                .unwrap_or_else(|| "No faulting module was recorded.".into()),
            Vec::new(),
            vec![
                "Check UE4SS.log right before the crash timestamp to see which mod ran last.".into(),
                "Test your Clean Vanilla profile — if it does not crash, bisect by disabling half of your enabled mods.".into(),
            ],
            engine_version,
            exception_code,
            faulting_module,
            extract_relevant_lines(
                &all_text,
                &["access_violation", "exception", "ue4ss", "lua", "fatal"],
            ),
        ));
    }

    if primary_crash {
        let location = faulting_module.clone().or_else(|| call_stack_frames.first().cloned())
            .unwrap_or_else(|| "No faulting module was recorded in the crash report.".into());
        let detail = if err_msg.trim().is_empty() {
            exception_code.clone().unwrap_or_else(|| "The crash report did not include an error message.".into())
        } else {
            redact_user_paths(err_msg.trim())
        };
        return attach_deep(empty_report_meta(
            source_path, "critical", "Unreal Crash Report",
            "Unreal recorded a crash.".into(), detail, location, Vec::new(), Vec::new(),
            engine_version, exception_code, faulting_module, tail_lines(&all_text, 30),
        ));
    }

    // Rule 8: Clean / Informational Log
    attach_deep(empty_report_meta(
        source_path,
        "info",
        "Log Summary (No Fatal Crash Signature Detected)",
        "No fatal crash signature was found in this file.".into(),
        "This log or dump did not match a fatal Unreal Engine or UE4SS crash pattern. Review the excerpt below for non-fatal warnings if something behaved unexpectedly in-game.".into(),
        faulting_module.clone().unwrap_or_else(|| "N/A".into()),
        Vec::new(),
        vec!["If the game crashed to desktop without a UE crash reporter window, check UE4SS.log or drop the latest crash_*.dmp file here.".into()],
        engine_version,
        exception_code,
        faulting_module,
        tail_lines(&all_text, 30),
    ))
}

fn make_suspect(name: &str, lane: Option<ModLane>, reason: &str) -> SuspectMod {
    let clean = name.trim();
    let encoded: String = url::form_urlencoded::byte_serialize(clean.as_bytes()).collect();
    SuspectMod {
        mod_id: None,
        mod_name: clean.to_string(),
        author: None,
        lane,
        reason: reason.to_string(),
        nexus_mod_id: None,
        talk_page_url: None,
        bugs_page_url: None,
        search_nexus_url: format!(
            "https://www.nexusmods.com/runescapedragonwilds/search/?gsearch={encoded}&gsearchtype=mods"
        ),
    }
}

pub(crate) fn attach_loader_evidence(sources: &mut Vec<EvidenceSource>, loader: &str, log: &Path) {
    let label = log.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let text = match read_tail_text(log, 256 * 1024) {
        Ok(text) => text,
        Err(e) => { sources.push(unreadable_evidence(&label, e)); return; }
    };
    let findings = summarize_log_evidence(&text, |line| match loader {
        "EOS" => explicit_failure(line),
        "UE4SS" => signature_failure(line) || (explicit_failure(line) && line.to_ascii_lowercase().contains("[lua]")),
        _ => schema_failure(line) || bridge_failure(line).is_some(),
    });
    sources.push(EvidenceSource {
        source_kind: format!("{loader} Log"),
        label,
        summary: if findings.is_empty() {
            format!("No recognized {loader} failures in the last 256 KiB.")
        } else {
            format!("{} matching {loader} lines. These provide context and do not establish the cause.", findings.len())
        },
        findings,
    });
}

fn summarize_log_evidence(text: &str, matches: impl Fn(&str) -> bool) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines().rev() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if matches(trimmed) {
            let redacted = redact_user_paths(trimmed);
            if !out.contains(&redacted) {
                out.push(redacted);
                if out.len() >= 5 {
                    break;
                }
            }
        }
    }
    out.reverse();
    out
}

fn enrich_suspect_mods(
    report: &mut CrashReport,
    xml: Option<&UeCrashXml>,
    dmp: Option<&MinidumpSummary>,
    db: Option<&Database>,
    data_dir: Option<&Path>,
) {
    let Some(db) = db else { return };
    let Ok(all_mods) = db.list_all_mods() else {
        return;
    };

    if report.severity=="info"{return}
    // Use only the enabled snapshot for this session (or selected comparison
    // profile for pasted text). Never borrow a similarly named library mod.
    let all_mods=all_mods.into_iter().filter(|m|report.modlist_at_crash.iter()
        .any(|s|s.mod_id==m.id && s.version==m.version)).collect::<Vec<_>>();
    if let Some(data)=data_dir {
        let clues=report.suspect_mods.iter().map(|s|s.mod_name.clone()).collect::<Vec<_>>();
        report.matches=crate::fingerprint::matches(data,&all_mods,&report.modlist_at_crash,
            report.serialization.as_ref().map(|s|s.package.as_str()),
            report.faulting_module.as_deref(),&clues);
        if report.category=="Pak / IoStore Asset Error"&&report.matches.len()==1{
            let owner=&report.matches[0];
            report.suggested_fixes[0]=format!("Check {} v{} and its companion files before testing on a copy of the profile.",owner.name,owner.version);
            for clue in &mut report.suspect_mods {
                clue.mod_name=owner.name.clone();clue.lane=Some(owner.lane);
            }
        }
        if report.serialization.is_some()&&report.matches.len()==1{
            let owner=&report.matches[0];
            report.suggested_fixes[0]=format!("Check {} v{} for an update that matches this game build. Look for older copies that supply the same asset.",owner.name,owner.version);
        }
    }
    let manifest = data_dir.and_then(|d| read_manifest(d).ok().flatten())
        .filter(|m|!report.is_archived && Some(&m.profile_id)==report.profile_id.as_ref());
    let mut seen_ids: HashSet<String> = HashSet::new();

    for suspect in &mut report.suspect_mods {
        let lower_name = suspect.mod_name.to_lowercase();
        let mut exact=all_mods.iter().filter(|m| {
            (m.folder_name.to_lowercase()==lower_name||m.name.to_lowercase()==lower_name)
                && suspect.lane.is_none_or(|lane|lane==m.lane)
        });
        if let (Some(m),None)=(exact.next(),exact.next()) {
            suspect.mod_id = Some(m.id.clone());
            suspect.mod_name = m.name.clone();
            suspect.author = if m.author.trim().is_empty() {
                None
            } else {
                Some(m.author.clone())
            };
            suspect.lane = Some(m.lane);
            suspect.nexus_mod_id = m.nexus_mod_id;
            if let Some(nid) = m.nexus_mod_id {
                suspect.talk_page_url = Some(format!(
                    "https://www.nexusmods.com/runescapedragonwilds/mods/{nid}?tab=posts"
                ));
                suspect.bugs_page_url = Some(format!(
                    "https://www.nexusmods.com/runescapedragonwilds/mods/{nid}?tab=bugs"
                ));
            } else if let Some(ref url) = m.nexus_url {
                let base = url.trim_end_matches('/');
                suspect.talk_page_url = Some(format!("{base}?tab=posts"));
                suspect.bugs_page_url = Some(format!("{base}?tab=bugs"));
            }
            let encoded: String =
                url::form_urlencoded::byte_serialize(m.name.as_bytes()).collect();
            suspect.search_nexus_url = format!(
                "https://www.nexusmods.com/runescapedragonwilds/search/?gsearch={encoded}&gsearchtype=mods"
            );
            seen_ids.insert(m.id.clone());
        }
    }

    if report.serialization.is_some() || (xml.is_none() && dmp.is_none()) { return; }
    let mut search_blob = String::new();
    if let Some(x) = xml {
        search_blob.push('\n');
        search_blob.push_str(&x.error_message.to_lowercase());
        search_blob.push('\n');
        search_blob.push_str(&x.call_stack.to_lowercase());
    }
    if let Some(d) = dmp {
        if let Some(ref fm) = d.faulting_module {
            search_blob.push('\n');
            search_blob.push_str(&fm.to_lowercase());
        }
    }

    if let Some(ref mf) = manifest {
        for entry in &mf.entries {
            let Some(ref mid) = entry.mod_id else {
                continue;
            };
            if seen_ids.contains(mid) {
                continue;
            }
            let target_file = Path::new(&entry.target_path)
                .file_name()
                .map(|n| n.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if target_file.len() >= 4 && !matches!(target_file.as_str(),"main.dll"|"version.dll"|"dwmapi.dll") && search_blob.contains(&target_file) {
                if let Some(m) = all_mods.iter().find(|m| &m.id == mid) {
                    let mut sus = make_suspect(
                        &m.name,
                        Some(m.lane),
                        &format!("Deployed file '{target_file}' appeared near the crash site."),
                    );
                    sus.mod_id = Some(m.id.clone());
                    sus.author = if m.author.trim().is_empty() {
                        None
                    } else {
                        Some(m.author.clone())
                    };
                    sus.nexus_mod_id = m.nexus_mod_id;
                    if let Some(nid) = m.nexus_mod_id {
                        sus.talk_page_url = Some(format!(
                            "https://www.nexusmods.com/runescapedragonwilds/mods/{nid}?tab=posts"
                        ));
                        sus.bugs_page_url = Some(format!(
                            "https://www.nexusmods.com/runescapedragonwilds/mods/{nid}?tab=bugs"
                        ));
                    }
                    report.suspect_mods.push(sus);
                    seen_ids.insert(m.id.clone());
                }
            }
        }
    }
}

pub fn redact_user_paths(input: &str) -> String {
    use std::sync::LazyLock;
    static WIN_USER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)([A-Z]:\\Users\\)([^\\/\r\n]+)").unwrap());
    static UNIX_USER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)(/(?:home|Users)/)([^/\r\n]+)").unwrap());
    static SECRETS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r#"(?im)^.*(?:\b(?:authorization|bearer|cookie|api[ _-]?key|(?:access|refresh|auth|session)?[ _-]?token|password|passwd|secret|loginid|epicaccountid|accountid|steamid)\b|webhooks?/|sk-[a-z0-9_-]{12,}).*$"#,
        )
        .unwrap()
    });
    static PII: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b\d{16,20}\b")
            .unwrap()
    });
    let s = WIN_USER.replace_all(input, "${1}<REDACTED>");
    let s = UNIX_USER.replace_all(&s, "${1}<REDACTED>");
    let s = SECRETS.replace_all(&s, "<REDACTED>");
    PII.replace_all(&s, "<REDACTED>").into_owned()
}

fn format_local_time_hm(st: std::time::SystemTime) -> String {
    let dt: chrono::DateTime<chrono::Local> = st.into();
    let s = dt.format("%I:%M %p").to_string();
    s.strip_prefix('0').unwrap_or(&s).to_string()
}

fn resolve_related_paks(package_path: &str, inst: Option<&GameInstallation>) -> Option<RelatedPakGroup> {
    let inst = inst?;
    let segs: Vec<&str> = package_path
        .trim_start_matches('/')
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();
    if segs.is_empty() {
        return None;
    }
    let root_hint = if segs.len() >= 3 && segs[0].eq_ignore_ascii_case("Game") && segs[1].eq_ignore_ascii_case("Mods") {
        segs[2]
    } else if segs.len() >= 2 && segs[0].eq_ignore_ascii_case("Game") {
        segs[1]
    } else {
        segs[0]
    };
    let root_low = root_hint.to_ascii_lowercase();
    let path_tokens: Vec<String> = segs
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| s.len() >= 3 && !matches!(s.as_str(), "game" | "mods" | "gameplay" | "art" | "assets" | "content" | "variants"))
        .collect();

    let rs_mods = Path::new(&inst.runeschema_mods_dir);
    let mut best_dir: Option<(String, String, PathBuf)> = None;
    if rs_mods.is_dir() {
        if let Ok(rd) = std::fs::read_dir(rs_mods) {
            for entry in rd.flatten() {
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                let folder = entry.file_name().to_string_lossy().to_string();
                let fl = folder.to_ascii_lowercase();
                let matches_folder = fl == root_low || fl.contains(&root_low) || root_low.contains(&fl);
                let matches_meta = if !matches_folder {
                    std::fs::read_to_string(p.join("mod.json"))
                        .ok()
                        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                        .is_some_and(|v| {
                            let id = v.get("id").and_then(|x| x.as_str()).unwrap_or("").to_ascii_lowercase();
                            let cr = v.get("contentRoot").and_then(|x| x.as_str()).unwrap_or("").to_ascii_lowercase();
                            id == root_low || cr.contains(&format!("/{root_low}"))
                        })
                } else {
                    false
                };
                if matches_folder || matches_meta {
                    let paks_dir = p.join("paks");
                    if paks_dir.is_dir() {
                        best_dir = Some((folder.clone(), format!("RuneSchema\\mods\\{folder}\\paks\\"), paks_dir));
                        break;
                    }
                }
            }
        }
    }

    let (mod_name, folder_display, scan_dir) = best_dir.or_else(|| {
        let paks = Path::new(&inst.mods_pak_dir);
        paks.is_dir().then(|| (root_hint.to_string(), "Paks\\~mods\\".to_string(), paks.to_path_buf()))
    })?;

    let mut pak_files: Vec<(String, Option<std::time::SystemTime>)> = Vec::new();
    for entry in walkdir::WalkDir::new(&scan_dir).max_depth(3).into_iter().flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let p = entry.path();
        if !p.extension().is_some_and(|e| e.eq_ignore_ascii_case("pak")) {
            continue;
        }
        let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        if stem.is_empty() {
            continue;
        }
        if folder_display == "Paks\\~mods\\" {
            let sl = stem.to_ascii_lowercase();
            if !path_tokens.iter().any(|t| sl.contains(t)) {
                continue;
            }
        }
        let mtime = entry.metadata().ok().and_then(|m| m.modified().ok());
        pak_files.push((stem, mtime));
    }

    if pak_files.is_empty() {
        return None;
    }

    // Score primary PAK by matching path tokens (e.g. "farmstead" -> "Mounts_Farmstead_P")
    let primary_pak = pak_files
        .iter()
        .map(|(stem, _)| {
            let sl = stem.to_ascii_lowercase();
            let score: usize = path_tokens
                .iter()
                .filter(|t| sl.contains(t.as_str()))
                .map(|t| if *t == root_low { 1 } else { 4 + t.len() })
                .sum();
            (score, stem.clone())
        })
        .filter(|(sc, _)| *sc > 0)
        .max_by_key(|(sc, _)| *sc)
        .map(|(_, s)| s);

    // Sort by newest mtime first
    pak_files.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let newest_time = pak_files.first().and_then(|(_, t)| *t);
    let modified_label = newest_time.map(format_local_time_hm);

    // Keep PAKs modified within 15 minutes of newest (or top 8) + always include primary_pak first
    let mut paks: Vec<String> = Vec::new();
    if let Some(ref prim) = primary_pak {
        paks.push(prim.clone());
    }
    for (stem, mtime) in &pak_files {
        if paks.contains(stem) {
            continue;
        }
        let recent_batch = match (newest_time, mtime) {
            (Some(n), Some(m)) => n.duration_since(*m).map(|d| d.as_secs() <= 900).unwrap_or(true),
            _ => true,
        };
        if recent_batch || paks.len() < 4 {
            paks.push(stem.clone());
        }
        if paks.len() >= 8 {
            break;
        }
    }

    Some(RelatedPakGroup {
        mod_name,
        folder_display,
        primary_pak,
        paks,
        modified_label,
    })
}

fn infer_thread_role(thread: Option<&str>, fatal_text: &str) -> Option<String> {
    let t = thread.unwrap_or("").to_ascii_lowercase();
    let f = fatal_text.to_ascii_lowercase();
    if t.contains("asyncloading") || f.contains("asyncloading2") || f.contains("objectserializationerror") {
        Some("async loader".into())
    } else if t.contains("gamethread") {
        Some("GameThread".into())
    } else if t.contains("renderthread") {
        Some("RenderThread".into())
    } else if t.contains("rhithread") {
        Some("RHIThread".into())
    } else if t.contains("audiothread") {
        Some("AudioThread".into())
    } else if !t.is_empty() {
        let head = thread.unwrap_or("").split('·').next().unwrap_or("").trim();
        if !head.is_empty() && !head.starts_with("TID ") {
            Some(head.to_string())
        } else {
            None
        }
    } else {
        None
    }
}

fn summarize_mod_dll_frames(loaded_mod_dlls: &[String], frames: &[String]) -> Option<String> {
    if loaded_mod_dlls.is_empty() {
        return None;
    }
    let stack_low = frames.join("\n").to_ascii_lowercase();
    let mut hit_dlls: Vec<(String, usize)> = Vec::new();
    let mut non_loader_dlls: Vec<String> = Vec::new();
    for dll in loaded_mod_dlls {
        let dl = dll.to_ascii_lowercase();
        let count = frames
            .iter()
            .filter(|f| f.to_ascii_lowercase().contains(&dl))
            .count();
        if count > 0 {
            hit_dlls.push((dll.clone(), count));
        }
        if !matches!(dl.as_str(), "ue4ss.dll" | "dwmapi.dll" | "version.dll") && !stack_low.contains(&dl) {
            non_loader_dlls.push(dll.clone());
        }
    }
    if !hit_dlls.is_empty() {
        let parts: Vec<String> = hit_dlls
            .into_iter()
            .take(3)
            .map(|(name, c)| format!("{c} frame{} in {name}", if c == 1 { "" } else { "s" }))
            .collect();
        return Some(parts.join(", "));
    }
    if let Some(first_custom) = non_loader_dlls.first() {
        let pretty = first_custom.replace('/', " ");
        if non_loader_dlls.len() == 1 {
            return Some(format!("zero frames in {pretty}"));
        }
        return Some(format!(
            "zero frames in {pretty} or {} other mod DLL(s)",
            non_loader_dlls.len() - 1
        ));
    }
    Some("zero frames in mod/UE4SS DLLs".into())
}

fn build_crash_brief(
    report: &CrashReport,
    xml: Option<&UeCrashXml>,
    dmp: Option<&MinidumpSummary>,
    inst: Option<&GameInstallation>,
) -> Option<CrashBrief> {
    let dump_file = dmp
        .and_then(|d| d.dump_file_name.clone())
        .or_else(|| {
            let p = Path::new(&report.source_path);
            p.extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("dmp"))
                .then(|| p.file_name().map(|n| n.to_string_lossy().to_string()))
                .flatten()
        });

    let fatal_error_block = report
        .serialization
        .as_ref()
        .map(|s| s.message.clone())
        .or_else(|| dmp.and_then(|d| d.extracted_fatal_error.clone()))
        .or_else(|| {
            xml.map(|x| x.error_message.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .map(|s| redact_user_paths(&s));

    let exception_hex = dmp
        .map(|d| d.exception_code_hex.clone())
        .filter(|s| !s.is_empty());

    let thread_id = dmp.and_then(|d| d.thread_id).or_else(|| {
        xml.and_then(|x| x.crashed_thread.as_ref())
            .and_then(|t| t.id.parse::<u32>().ok())
    });

    let thread_role = infer_thread_role(
        report.activity.thread.as_deref(),
        fatal_error_block.as_deref().unwrap_or(""),
    );
    let mod_dll_frames = summarize_mod_dll_frames(&report.loaded_mod_dlls, &report.call_stack_frames);

    let related_paks = report
        .serialization
        .as_ref()
        .and_then(|s| resolve_related_paks(&s.package, inst));

    let takeaway = if let Some(ref ser) = report.serialization {
        let asset_name = ser.package.rsplit('/').next().unwrap_or(&ser.package);
        let pak_clause = related_paks
            .as_ref()
            .and_then(|g| g.primary_pak.as_deref())
            .map(|p| format!(" in {p}"))
            .unwrap_or_default();
        if let Some(ref cls) = ser.class_name {
            if ser.expected > 0 || ser.actual > 0 {
                Some(format!(
                    "{asset_name}{pak_clause} has a serial size mismatch against {cls} (expected {} B, read {} B) and needs to be recooked/reserialized.",
                    ser.expected, ser.actual
                ))
            } else {
                Some(format!(
                    "{asset_name}{pak_clause} has a serialization/property-layout mismatch against {cls} and needs to be recooked/reserialized."
                ))
            }
        } else {
            Some(format!(
                "{asset_name}{pak_clause} failed Unreal asset serialization and needs to be recooked or checked for a conflicting PAK."
            ))
        }
    } else {
        None
    };

    if dump_file.is_none() && fatal_error_block.is_none() && related_paks.is_none() && takeaway.is_none() {
        return None;
    }

    Some(CrashBrief {
        dump_file,
        thread_id,
        thread_role,
        exception_hex,
        mod_dll_frames,
        fatal_error_block,
        related_paks,
        takeaway,
    })
}

pub(crate) fn build_redacted_share_text(r: &CrashReport) -> String {
    let mut lines = vec![
        format!("### Dragonwilds Crash Diagnostic ({})", r.category),
        format!("**Summary:** {}", r.headline),
    ];
    let mut brief_included_fatal = false;
    if let Some(ref b) = r.brief {
        lines.push("\n#### Crash Dump Details".into());
        if let Some(ref df) = b.dump_file {
            let mut meta = Vec::new();
            if let Some(tid) = b.thread_id {
                meta.push(format!("Thread {tid}"));
            }
            if let Some(ref role) = b.thread_role {
                meta.push(role.clone());
            }
            if let Some(ref hex) = b.exception_hex {
                meta.push(hex.clone());
            }
            if let Some(ref dlls) = b.mod_dll_frames {
                meta.push(dlls.clone());
            }
            if meta.is_empty() {
                lines.push(format!("- **Dump:** `{df}`"));
            } else {
                lines.push(format!("- **Dump:** `{df}` ({})", meta.join(", ")));
            }
        }
        if let Some(ref fatal) = b.fatal_error_block {
            lines.push("- **Fatal Error:**".into());
            lines.push("```text".into());
            lines.push(fatal.clone());
            lines.push("```".into());
            brief_included_fatal = true;
        }
        if let Some(ref paks) = b.related_paks {
            let time_part = paks
                .modified_label
                .as_ref()
                .map(|t| format!(" ({t})"))
                .unwrap_or_default();
            let pak_list = paks
                .paks
                .iter()
                .map(|p| format!("`{p}`"))
                .collect::<Vec<_>>()
                .join(", ");
            lines.push(format!(
                "- **Modified {} PAKs{time_part}:** {pak_list} under `{}`.",
                paks.mod_name, paks.folder_display
            ));
        }
        if let Some(ref take) = b.takeaway {
            lines.push(format!("**Diagnosis:** {take}"));
        }
    }
    lines.push(format!("**What went wrong:** {}", r.what_went_wrong));
    lines.push(format!("**Where:** {}", redact_user_paths(&r.where_it_happened)));
    if let Some(ref pname) = r.profile_name {
        lines.push(format!(
            "**{}:** {pname} ({} configured mod(s))",if r.shared_zip.is_some(){"Sender profile"}else if r.source_path.is_empty(){"Comparison profile"}else{"Profile"},
            r.modlist_at_crash.len()
        ));
    }
    if let Some(ref ev) = r.engine_version {
        lines.push(format!("**Engine:** {ev}"));
    }
    if let Some(ref exc) = r.exception_code {
        lines.push(format!("**Exception:** {exc}"));
    }
    if let Some(ref addr) = r.crash_address {
        lines.push(format!("**Crash Address:** {addr}"));
    }
    if !r.call_stack_frames.is_empty() {
        lines.push("**Call Stack Trace:**".into());
        for frame in r.call_stack_frames.iter().take(12) {
            lines.push(format!("- `{}`", redact_user_paths(frame)));
        }
    }
    for owner in &r.matches{
        lines.push(format!("**{}:** {} v{} · {} · SHA-256 {} (association only)",
            if r.shared_zip.is_some(){"Sender fingerprint match"}else{"Fingerprint match"},
            redact_user_paths(&owner.name),owner.version,redact_user_paths(&owner.evidence),owner.digest));
    }
    if !r.suspect_mods.is_empty() {
        let names = r
            .suspect_mods
            .iter()
            .map(|s| format!("{} ({})", s.mod_name, s.reason))
            .collect::<Vec<_>>()
            .join(", ");
        lines.push(format!("**Suspect Mod(s):** {names}"));
    }
    if !r.activity.mods.is_empty(){
        lines.push("**Modlist at Time of Crash · Runtime evidence**".into());
        for m in &r.activity.mods{lines.push(format!("{} · {} · {} · {} {}",m.loader,m.name,m.state,m.source,m.line))}
    }
    if let Some(t)=&r.activity.thread{lines.push(format!("Thread · {t}"))}
    if let Some(stall)=&r.activity.stall{lines.push(format!("Stall · {stall}"))}
    for lead in &r.activity.leads{lines.push(format!("{} · {} · {}",lead.basis,lead.name,lead.reason))}
    if !r.modlist_at_crash.is_empty() {
        lines.push(if r.shared_zip.is_some(){"**Sender mod list:**".into()}else if r.source_path.is_empty(){"**Comparison mod list:**".into()}else{"**Modlist at Time of Crash · Configured profile only, runtime status unverified**".into()});
        for (idx, m) in r.modlist_at_crash.iter().enumerate() {
            let tag = if m.is_master { "[MASTER] " } else { "" };
            lines.push(format!(
                "{:02}. {}{} v{} ({})",
                idx + 1,
                tag,
                m.name,
                m.version,
                m.lane.as_str()
            ));
        }
    }
    if !brief_included_fatal && !r.raw_excerpt.trim().is_empty() {
        lines.push("```text".into());
        lines.push(redact_user_paths(&r.raw_excerpt));
        lines.push("```".into());
    }
    lines.join("\n")
}

fn extract_relevant_lines(text: &str, keywords: &[&str]) -> String {
    let matched: Vec<&str> = text
        .lines()
        .filter(|line| {
            let l = line.to_lowercase();
            keywords.iter().any(|k| !k.is_empty() && l.contains(&k.to_lowercase()))
        })
        .take(25)
        .collect();
    if matched.is_empty() {
        tail_lines(text, 20)
    } else {
        matched.join("\n")
    }
}

fn tail_lines(text: &str, count: usize) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(count);
    lines[start..].join("\n")
}

pub(crate) fn read_tail_text(path: &Path, max_bytes: usize) -> AppResult<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path)?;
    let mut header = [0; 2];
    let _ = file.read(&mut header)?;
    let utf16 = match header {
        [0xff, 0xfe] => Some(encoding_rs::UTF_16LE),
        [0xfe, 0xff] => Some(encoding_rs::UTF_16BE),
        _ => None,
    };
    let start = file.metadata()?.len().saturating_sub(max_bytes as u64);
    file.seek(SeekFrom::Start(if utf16.is_some() { start & !1 } else { start }))?;
    let mut bytes = Vec::new();
    file.take(max_bytes as u64 + 1).read_to_end(&mut bytes)?;
    let text = if let Some(encoding) = utf16 {
        encoding.decode(&bytes).0.into_owned()
    } else {
        String::from_utf8_lossy(&bytes).into_owned()
    };
    Ok(text)
}

pub(crate) fn runtime_seconds(path: &Path) -> Option<u64> {
    read_crash_xml(path).ok()?.seconds_since_start?.parse().ok()
}

fn read_crash_xml(path: &Path) -> AppResult<UeCrashXml> {
    const LIMIT: usize = 32 * 1024 * 1024;
    if path.metadata()?.len() > LIMIT as u64 {
        return Err(crate::AppError::CrashParser("Crash XML exceeds 32 MiB.".into()));
    }
    let xml = parse_crash_context_xml(&read_tail_text(path, LIMIT)?);
    if xml.error_message.is_empty() && xml.crash_type.is_empty() && xml.call_stack.is_empty()
        && !xml.is_assert && !xml.is_ensure && xml.engine_version.is_empty() {
        return Err(crate::AppError::CrashParser("The file contains no readable Unreal crash context.".into()));
    }
    Ok(xml)
}

fn format_modified(meta: Option<&std::fs::Metadata>) -> String {
    meta.and_then(|m| m.modified().ok())
        .map(|t| {
            let dt: chrono::DateTime<chrono::Utc> = t.into();
            dt.to_rfc3339()
        })
        .unwrap_or_default()
}

fn dir_size(dir: &Path) -> u64 {
    walkdir::WalkDir::new(dir)
        .into_iter()
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn object_serialization_in_xml_and_log(){
        let fatal=r"Fatal error: [File:E:\buildagent\work\vcs\dominion\hotfix\ue\Engine\Source\Runtime\CoreUObject\Private\Serialization\AsyncLoading2.cpp] [Line: 8278] ObjectSerializationError: /ColorsOfMoney/Core/Dyes/Pigments/ITEM_Pigment_Black (0x417F2512EEFA307E) /ColorsOfMoney/Core/Dyes/Pigments/ITEM_Pigment_Black (0x417F2512EEFA307E) - ItemData /ColorsOfMoney/Core/Dyes/Pigments/ITEM_Pigment_Black.ITEM_Pigment_Black: Serial size mismatch: Expected read size 214, Actual read size 173";
        let xml=parse_crash_context_xml(&format!("<RuntimeProperties><ErrorMessage>{fatal}</ErrorMessage></RuntimeProperties>"));
        for report in [diagnose(Path::new("Game.log"),None,None,&fatal.replace("] Object","]\nObject")),diagnose(Path::new("CrashContext.runtime-xml"),Some(&xml),None,"UE4SS startup")]{
            let a=report.serialization.as_ref().unwrap();
            assert_eq!((a.actual,a.expected,a.line),(173,214,Some(8278)));
            assert_eq!(a.class_name.as_deref(),Some("ItemData"));assert_eq!(a.package_id.as_deref(),Some("0x417F2512EEFA307E"));
            assert!(report.what_went_wrong.contains("41 fewer"));assert!(build_redacted_share_text(&report).contains("ITEM_Pigment_Black.ITEM_Pigment_Black"));
            assert!(report.suspect_mods.is_empty());
        }
        let pasted=analyze_pasted_crash(fatal.to_string()).unwrap();
        assert!(pasted.source_path.is_empty()&&pasted.serialization.is_some());
        assert_eq!(pasted.redacted_share_text.matches("ObjectSerializationError:").count(),1);
        assert!(serialization_failure(&fatal.replace("Fatal error:","[Info] Example"),false).is_none());
    }
    use crate::models::{EndorseStatus, GamePlatform, ModRecord};
    use tempfile::tempdir;

    #[test]
    fn prioritizes_the_crashed_thread_in_utf16_unreal_reports() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("CrashContext.runtime-xml");
        let xml = "<Context><ErrorMessage><![CDATA[Unhandled Exception: EXCEPTION_ACCESS_VIOLATION]]></ErrorMessage><Threads><Thread><ThreadName>Worker</ThreadName><CallStack>Other.dll!Unrelated</CallStack></Thread><Thread><CallStack>Game.exe!TickWorld</CallStack><IsCrashed>true</IsCrashed><ThreadName>GameThread</ThreadName><ThreadID>45</ThreadID></Thread></Threads></Context>";
        let data: Vec<u8> = std::iter::once(0xfeffu16).chain(xml.encode_utf16()).flat_map(u16::to_le_bytes).collect();
        std::fs::write(&path, data).unwrap();
        let report = analyze_crash_path(&path, None, None).unwrap();
        assert_eq!(report.where_it_happened, "Game.exe!TickWorld");
        assert_eq!(report.call_stack_frames, ["Game.exe!TickWorld"]);
        assert!(report.evidence_sources[0].findings.iter().any(|line| line.contains("GameThread 45")));
        let dump = temp.path().join("broken.dmp");
        std::fs::write(&dump, "truncated").unwrap();
        assert!(analyze_crash_path(&dump, None, None).is_err());
    }

    #[test]
    fn treats_normal_runtime_messages_as_context_only() {
        let directory = tempdir().unwrap();
        let log = directory.path().join("UE4SS.log");
        std::fs::write(&log, concat!(
            "[RuneSchema] Loaded mods/GoodMod/items.json (parse complete, 0 errors)\n",
            "[Info] Starting Lua mod Mods/GoodMod/Scripts/main.lua:25: loaded\n",
            "[Info] AOB scan complete, GUObjectArray found\n",
            "LogIoStore: Display: Mounted Example.utoc\n",
            "LogD3D12RHI: Display: Loaded nvwgf2umx.dll\n",
            "Configured exception handler for 0xC0000005\n",
            r#"{"schemaVersion":1,"outcome":"pending","reasonCode":"bridge_not_ready"}"#,
        )).unwrap();
        let report = analyze_crash_path(&log, None, None).unwrap();
        assert_eq!(report.severity, "info");
        assert!(report.suspect_mods.is_empty());
        assert!(bridge_failure("prefix } { malformed").is_none());
    }

    #[test]
    fn follows_the_crash_context_and_reports_bridge_failures_separately() {
        let directory = tempdir().unwrap();
        let log = directory.path().join("RuneSchema.log");
        std::fs::write(&log, r#"{"schemaVersion":1,"outcome":"expired","reasonCode":"bridge_not_ready"}"#).unwrap();
        let report = analyze_crash_path(&log, None, None).unwrap();
        assert_eq!(report.category, "RuneSchema Bridge Diagnostic");
        assert_eq!(report.severity, "warning");
        let snapshot = directory.path().join("bridge-diagnostics.json");
        std::fs::write(&snapshot, serde_json::to_string_pretty(&serde_json::json!({
            "schemaVersion": 1, "events": [
                {"schemaVersion": 1, "outcome": "rejected", "reasonCode": "stale_revision"},
                {"schemaVersion": 1, "outcome": "rejected", "reasonCode": "callback_contract_mismatch"},
                {"schemaVersion": 1, "outcome": "pending", "reasonCode": "bridge_not_ready"}
            ]
        })).unwrap()).unwrap();
        let structured = analyze_crash_path(&snapshot, None, None).unwrap();
        assert!(structured.headline.contains("callback_contract_mismatch"));
        std::fs::write(directory.path().join("CrashContext.runtime-xml"), r#"
            <FGenericCrashContext><RuntimeProperties><CrashType>Crash</CrashType>
            <ErrorMessage>Unhandled Exception: EXCEPTION_ACCESS_VIOLATION reading address 0x00000008</ErrorMessage>
            <PCallStack>RSDragonwilds-Win64-Shipping.exe!LoadResource</PCallStack>
            </RuntimeProperties></FGenericCrashContext>
        "#).unwrap();
        let crash = analyze_crash_path(directory.path(), None, None).unwrap();
        assert_eq!(crash.category, "Unreal Engine Memory Access Violation");
        assert!(crash.call_stack_frames.iter().any(|frame| frame.contains("LoadResource")));
    }

    #[test]
    fn diagnoses_ue4ss_lua_error_and_redacts_username() {
        let tmp = tempdir().unwrap();
        let log_path = tmp.path().join("UE4SS.log");
        std::fs::write(
            &log_path,
            "[2026-12-25 14:00:00] [Lua] Error in C:\\Users\\Alice\\Games\\ue4ss\\Mods\\BetterCrafting\\Scripts\\main.lua:84: attempt to index a nil value (global 'PlayerController')\n",
        )
        .unwrap();

        let report = analyze_crash_path(&log_path, None, None).unwrap();
        assert_eq!(report.category, "UE4SS Lua Mod Error");
        assert!(report.headline.contains("BetterCrafting"));
        assert!(report.where_it_happened.contains("line 84"));
        assert!(!report.redacted_share_text.contains("Alice"));
        assert!(report.redacted_share_text.contains("<REDACTED>"));
    }

    #[test]
    fn diagnoses_ue5_xml_gpu_and_ue4ss_sigscan_errors() {
        let tmp = tempdir().unwrap();

        let crash_dir = tmp.path().join("UECC-Windows-Test");
        std::fs::create_dir_all(&crash_dir).unwrap();
        std::fs::write(
            crash_dir.join("CrashContext.runtime-xml"),
            r#"<FGenericCrashContext><RuntimeProperties>
                <EngineVersion>5.4.4-Dragonwilds</EngineVersion>
                <ErrorMessage>Fatal error: D3D12RHI DXGI_ERROR_DEVICE_HUNG</ErrorMessage>
            </RuntimeProperties></FGenericCrashContext>"#,
        )
        .unwrap();
        let r1 = analyze_crash_path(&crash_dir, None, None).unwrap();
        assert_eq!(r1.category, "GPU / DirectX 12 Driver Crash");
        assert_eq!(r1.engine_version.as_deref(), Some("5.4.4-Dragonwilds"));

        let sig_log = tmp.path().join("UE4SS_sig.log");
        std::fs::write(&sig_log, "FATAL: GUObjectArray not found! AOB scan failed.").unwrap();
        let r2 = analyze_crash_path(&sig_log, None, None).unwrap();
        assert_eq!(r2.category, "UE4SS / Game Version Mismatch");
    }

    #[test]
    fn archives_crash_with_profile_and_frozen_modlist() {
        let tmp = tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let active = db.get_active_profile().unwrap();
        let mod_rec = ModRecord {
            id: "m-craft".into(),
            name: "BetterCrafting".into(),
            folder_name: "BetterCrafting".into(),
            version: "2.1.0".into(),
            author: "Modder".into(),
            lane: ModLane::Ue4ssMod,
            is_master: false,
            staging_path: tmp.path().to_string_lossy().to_string(),
            archive_name: None,
            nexus_mod_id: Some(10),
            nexus_file_id: None,
            nexus_url: None,
            endorse_status: EndorseStatus::Unendorsed,
            launched_with_mod: true,
            fomod_choices_json: None,
            tags: Vec::new(),
            installed_at: Utc::now().to_rfc3339(),
        };
        db.insert_mod(&mod_rec, Some(&active.id)).unwrap();
        db.record_launch_session(&active.id, &active.name, GamePlatform::Steam)
            .unwrap();

        let log_path = tmp.path().join("UE4SS.log");
        std::fs::write(
            &log_path,
            "[Lua] Error in Mods\\BetterCrafting\\Scripts\\main.lua:12: nil value\n",
        )
        .unwrap();

        let backups_dir = tmp.path().join("backups");
        let archived =
            archive_crash_to_profile(&log_path, &db, &backups_dir, Some(&active.id)).unwrap();
        assert!(archived.join(CRASH_META_FILENAME).exists());

        let report = analyze_crash_path(&archived, Some(&db), None).unwrap();
        assert!(report.is_archived);
        assert_eq!(report.profile_name.as_deref(), Some("Default Modded"));
        assert_eq!(report.modlist_at_crash.len(), 1);
        assert_eq!(report.modlist_at_crash[0].name, "BetterCrafting");
        assert!(report.redacted_share_text.contains("Modlist at Time of Crash"));
        assert!(report.redacted_share_text.contains("BetterCrafting v2.1.0"));
    }

    #[test]
    fn parses_runeschema_logs_and_safely_deletes_logs() {
        let tmp = tempdir().unwrap();
        let rs_log = tmp.path().join("RuneSchema.log");
        std::fs::write(
            &rs_log,
            "[RuneSchema] Loading mods/BetterLoot/items.json\n[RuneSchema] ERROR: Failed to parse mods/BetterLoot/items.json: Invalid JSON syntax\n",
        )
        .unwrap();

        let rep = analyze_crash_path(&rs_log, None, None).unwrap();
        assert_eq!(rep.category, "RuneSchema Mod Error");
        assert!(rep.headline.contains("BetterLoot"));

        // Safe delete succeeds for .log file
        delete_crash_log(&rs_log).unwrap();
        assert!(!rs_log.exists());

        // Safe delete refuses arbitrary non-crash directory
        let random_dir = tmp.path().join("SomeImportantFolder");
        std::fs::create_dir_all(&random_dir).unwrap();
        assert!(delete_crash_log(&random_dir).is_err());
        assert!(random_dir.exists());

        // Root-scoped delete refuses log files outside allowlisted roots
        let allowed_root = tmp.path().join("AllowedLogs");
        let outside_root = tmp.path().join("OutsideDir");
        std::fs::create_dir_all(&allowed_root).unwrap();
        std::fs::create_dir_all(&outside_root).unwrap();
        let outside_txt = outside_root.join("mods.txt");
        let inside_log = allowed_root.join("crash.log");
        std::fs::write(&outside_txt, "keep me").unwrap();
        std::fs::write(&inside_log, "delete me").unwrap();
        assert!(delete_crash_log_in_roots(&outside_txt, &[allowed_root.clone()]).is_err());
        assert!(outside_txt.exists());
        delete_crash_log_in_roots(&inside_log, &[allowed_root]).unwrap();
        assert!(!inside_log.exists());

        // Redaction masks Windows/Unix user paths, secrets, and IPv4
        let redacted = redact_user_paths(
            "C:\\Users\\Alice\\save.sav /home/bob/log.txt Authorization: Bearer secret123 192.168.1.50",
        );
        assert!(!redacted.contains("Alice"));
        assert!(!redacted.contains("bob"));
        assert!(!redacted.contains("secret123"));
        assert!(!redacted.contains("192.168.1.50"));
    }

    #[test]
    fn extracts_low_level_fatal_object_serialization_error_without_size_mismatch() {
        let tmp = tempdir().unwrap();
        let rs_mods = tmp.path().join("RuneSchema").join("mods");
        let mounts_paks = rs_mods.join("Mounts").join("paks");
        std::fs::create_dir_all(&mounts_paks).unwrap();
        for name in [
            "Mounts_Farmstead_P.pak",
            "Mounts_Holiday_P.pak",
            "Mounts_Feline_P.pak",
            "Mounts_Whimsy_P.pak",
        ] {
            std::fs::write(mounts_paks.join(name), b"pak").unwrap();
        }
        let inst = GameInstallation {
            platform: GamePlatform::Steam,
            root_path: tmp.path().to_string_lossy().to_string(),
            binaries_dir: tmp.path().to_string_lossy().to_string(),
            exe_path: tmp.path().join("RSDragonwilds.exe").to_string_lossy().to_string(),
            has_game_executable: true,
            ue4ss_dir: tmp.path().join("ue4ss").to_string_lossy().to_string(),
            ue4ss_mods_dir: tmp.path().join("ue4ss").join("Mods").to_string_lossy().to_string(),
            runeschema_dir: tmp.path().join("RuneSchema").to_string_lossy().to_string(),
            runeschema_mods_dir: rs_mods.to_string_lossy().to_string(),
            paks_dir: tmp.path().join("Paks").to_string_lossy().to_string(),
            mods_pak_dir: tmp.path().join("Paks").join("~mods").to_string_lossy().to_string(),
            saves_dir: tmp.path().join("Saves").to_string_lossy().to_string(),
            character_saves_dir: None,
            config_dir: tmp.path().join("Config").to_string_lossy().to_string(),
            crashes_dir: tmp.path().join("Crashes").to_string_lossy().to_string(),
            logs_dir: tmp.path().join("Logs").to_string_lossy().to_string(),
            build_id: None,
            is_valid: true,
        };

        let fatal = concat!(
            "LowLevelFatalError [File:E:\\buildagent\\work\\vcs\\dominion\\hotfix\\ue\\Engine\\Source\\Runtime\\CoreUObject\\Private\\Serialization\\AsyncLoading2.cpp] [Line: 2665]\n",
            "ObjectSerializationError: /Game/Mods/Mounts/Gameplay/Mounts/Farmstead/FarmsteadVariants/DA_Mount_Farmstead_CowZombie (0x62F78D44EA8B7942) - BP_Mount_Farmstead_CowZombie_C"
        );
        let report = analyze_pasted_crash_with_context(fatal.into(), Some(&inst)).unwrap();

        let ser = report.serialization.as_ref().expect("serialization parsed");
        assert_eq!(
            ser.package,
            "/Game/Mods/Mounts/Gameplay/Mounts/Farmstead/FarmsteadVariants/DA_Mount_Farmstead_CowZombie"
        );
        assert_eq!(ser.package_id.as_deref(), Some("0x62F78D44EA8B7942"));
        assert_eq!(
            ser.class_name.as_deref(),
            Some("BP_Mount_Farmstead_CowZombie_C")
        );
        assert_eq!(ser.line, Some(2665));

        let brief = report.brief.as_ref().expect("brief populated");
        assert_eq!(brief.thread_role.as_deref(), Some("async loader"));
        assert!(brief
            .fatal_error_block
            .as_deref()
            .unwrap_or("")
            .contains("ObjectSerializationError:"));
        let paks = brief.related_paks.as_ref().expect("related paks resolved");
        assert_eq!(paks.mod_name, "Mounts");
        assert_eq!(paks.folder_display, "RuneSchema\\mods\\Mounts\\paks\\");
        assert_eq!(paks.primary_pak.as_deref(), Some("Mounts_Farmstead_P"));
        assert!(paks.paks.iter().any(|p| p == "Mounts_Holiday_P"));
        assert!(brief
            .takeaway
            .as_deref()
            .unwrap_or("")
            .contains("DA_Mount_Farmstead_CowZombie in Mounts_Farmstead_P"));
        assert!(brief
            .takeaway
            .as_deref()
            .unwrap_or("")
            .contains("BP_Mount_Farmstead_CowZombie_C"));
        assert!(report.redacted_share_text.contains("Crash Dump Details"));
        assert_eq!(
            report
                .redacted_share_text
                .matches("ObjectSerializationError:")
                .count(),
            1
        );
    }

    #[test]
    fn extracts_utf16_low_level_fatal_error_from_memory_bytes() {
        let msg = "LowLevelFatalError [File:E:\\ue\\Engine\\Source\\Runtime\\CoreUObject\\Private\\Serialization\\AsyncLoading2.cpp] [Line: 2665] ObjectSerializationError: /Game/Mods/Mounts/DA_Mount_Farmstead_CowZombie (0x62F78D44EA8B7942) - BP_Mount_Farmstead_CowZombie_C\0";
        let mut bytes = vec![0xAAu8; 64];
        for u in msg.encode_utf16() {
            bytes.extend_from_slice(&u.to_le_bytes());
        }
        bytes.extend_from_slice(&[0x55u8; 32]);

        let mut best: Option<(u32, String)> = None;
        scan_bytes_for_fatal_strings(&bytes, &mut best);
        let (_, extracted) = best.expect("extracted UTF-16LE fatal string");
        assert!(extracted.starts_with("LowLevelFatalError"));
        assert!(extracted.contains("ObjectSerializationError:"));
        assert!(extracted.contains("BP_Mount_Farmstead_CowZombie_C"));
    }
}
