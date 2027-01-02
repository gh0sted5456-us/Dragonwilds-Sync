//! Freeze the loader logs once, before the next launch can truncate them.
//! Only watch the active client and known local server installations.
use crate::crash_parser::{self, CrashItemSummary, CrashReport, EvidenceSource};
use crate::db::Database;
use crate::{AppError, AppResult, AppState};
use chrono::{DateTime, Utc};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter, Manager, State};
use tempfile::{NamedTempFile, TempDir};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

const LOG_LIMIT: u64 = 64 * 1024 * 1024;
pub mod viewer;
pub use viewer::read_for_viewer;
const REPORT: &str = "Analysis.json";
const POLL: Duration = Duration::from_secs(1);

fn vault(data: &Path) -> PathBuf {
    data.join("CrashReports")
}

fn plain(p: &Path, dir: bool) -> bool {
    let Ok(m) = p.symlink_metadata() else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    !m.is_symlink() && if dir { m.is_dir() } else { m.is_file() }
}

fn stem(path: &Path) -> String {
    let name = if path.is_dir() {
        path.file_name()
    } else {
        path.file_stem()
    };
    name.unwrap_or_default()
        .to_string_lossy()
        .chars()
        .take(96)
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect()
}

// A crash name may repeat between servers or after a reinstall.
fn key(path: &Path) -> String {
    let mut h = Sha256::new();
    let normalized = path.components().collect::<PathBuf>();
    h.update(normalized.to_string_lossy().to_lowercase());
    if let Ok(created) = path.metadata().and_then(|m| m.created()) {
        h.update(
            created
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
                .to_le_bytes(),
        );
    }
    format!("{}.zip", hex::encode(h.finalize()))
}

#[derive(Clone)]
struct Source {
    crashes: PathBuf,
    loader: PathBuf,
    server: bool,
}

fn sources(state: &AppState) -> Vec<Source> {
    let mut roots = Vec::new();
    if let Ok(inst) = state.active_installation() {
        roots.push(Source {
            crashes: inst.crashes_dir.into(),
            loader: inst.ue4ss_dir.into(),
            server: false,
        });
    }
    for w in state.db.list_server_worlds().unwrap_or_default() {
        let root = Path::new(&w.install_dir);
        if !root.is_absolute() {
            continue;
        }
        let game = root.join("RSDragonwilds");
        let base = if game.is_dir() { game.as_path() } else { root };
        roots.push(Source {
            crashes: base.join("Saved/Crashes"),
            loader: base.join("Binaries/Win64/ue4ss"),
            server: true,
        });
    }
    roots
}

#[derive(PartialEq, Eq, Clone)]
struct Part {
    path: PathBuf,
    size: u64,
    modified: SystemTime,
}

fn primary_files(path: &Path) -> Vec<Part> {
    let paths = if plain(path, true) {
        fs::read_dir(path)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                let n = p
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_ascii_lowercase();
                matches!(n.as_str(), "crashcontext.runtime-xml" | "crashcontext.xml")
                    || n.ends_with(".dmp")
                    || n.ends_with(".log")
            })
            .collect()
    } else {
        vec![path.to_owned()]
    };
    let mut files = paths
        .into_iter()
        .filter(|p| plain(p, false))
        .filter_map(|path| {
            let m = path.metadata().ok()?;
            Some(Part {
                path,
                size: m.len(),
                modified: m.modified().ok()?,
            })
        })
        .collect::<Vec<_>>();
    files.sort_by(|a, b| a.path.cmp(&b.path));
    files
}

struct Pending {
    dir: TempDir,
    logs: Vec<(&'static str, PathBuf, SystemTime)>,
    loader: Option<PathBuf>,
    notes: Vec<String>,
    parts: Vec<Part>,
    since: Instant,
    quiet: Instant,
    time: SystemTime,
    server: bool,
    extra_dump: Option<PathBuf>,
}

impl Pending {
    fn begin(data: &Path, time: SystemTime, server: bool) -> AppResult<Self> {
        let root = vault(data);
        fs::create_dir_all(&root)?;
        if !plain(&root, true) {
            return Err(AppError::Archive("Invalid crash report folder".into()));
        }
        Ok(Self {
            dir: tempfile::tempdir_in(root)?,
            logs: Vec::new(),
            loader: None,
            notes: Vec::new(),
            parts: Vec::new(),
            since: Instant::now(),
            quiet: Instant::now(),
            time,
            server,
            extra_dump: None,
        })
    }

    fn attach_companion_dump(&mut self, roots: &[Source]) {
        const MAX_DUMP_BYTES: u64 = 512 * 1024 * 1024;
        const WINDOW_SECS: u64 = 120;
        let already_has_dump = self.parts.iter().any(|p| {
            p.path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("dmp"))
        });
        if already_has_dump || self.extra_dump.is_some() {
            return;
        }
        let mut candidates: Vec<(u64, PathBuf)> = Vec::new();
        let mut scan_dir = |dir: &Path, require_name_match: bool| {
            let Ok(entries) = fs::read_dir(dir) else {
                return;
            };
            for entry in entries.flatten() {
                let p = entry.path();
                if !plain(&p, false)
                    || !p
                        .extension()
                        .is_some_and(|ext| ext.eq_ignore_ascii_case("dmp"))
                {
                    continue;
                }
                if require_name_match {
                    let lower = p
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_ascii_lowercase();
                    if !lower.contains("dragonwilds") && !lower.contains("rsdw") {
                        continue;
                    }
                }
                let Ok(meta) = p.metadata() else {
                    continue;
                };
                if meta.len() == 0 || meta.len() > MAX_DUMP_BYTES {
                    continue;
                }
                let Ok(modified) = meta.modified() else {
                    continue;
                };
                let delta = modified
                    .duration_since(self.time)
                    .or_else(|_| self.time.duration_since(modified))
                    .map(|d| d.as_secs())
                    .unwrap_or(u64::MAX);
                if delta <= WINDOW_SECS {
                    candidates.push((delta, p));
                }
            }
        };
        for root in roots {
            if root.server == self.server {
                scan_dir(&root.loader, false);
            }
        }
        if let Some(local) = dirs::data_local_dir() {
            scan_dir(&local.join("CrashDumps"), true);
        }
        candidates.sort_by_key(|(delta, _)| *delta);
        if let Some((_, best)) = candidates.into_iter().next() {
            let fname = best
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();
            self.notes
                .push(format!("Attached matching crash dump ({fname})."));
            self.extra_dump = Some(best);
        }
    }

    // Keep the first readable copy. Retry only missing or locked files while UE finishes writing.
    fn snapshot(&mut self, src: &Source, incident: &str) {
        let loader = &src.loader;
        self.loader = Some(loader.clone());
        let logs = src.crashes.with_file_name("Logs");
        let mut eos = crate::live_logs::eos_paths(loader.parent().unwrap_or(loader), &logs);
        if !eos.iter().any(|p| plain(p, false)) {
            eos.extend(crate::live_logs::game_logs(&logs));
        }
        for (label, choices) in [
            ("UE4SS", crate::live_logs::candidates(loader, false)),
            ("RuneSchema", crate::live_logs::candidates(loader, true)),
            ("EOS", eos),
            ("RSDragonwilds", crate::live_logs::game_logs(&logs).to_vec()),
        ] {
            if self.logs.iter().any(|(name, _, _)| *name == label) {
                continue;
            }
            let candidates = choices
                .into_iter()
                .filter(|p| plain(p, false))
                .filter_map(|p| {
                    let m = p.metadata().ok()?;
                    let when = m.modified().ok()?;
                    (m.len() > 0 && when <= self.time + Duration::from_secs(2)).then_some((when, p))
                });
            let Some((when, src)) = candidates
                .max_by_key(|(when, p)| (p.extension().is_some_and(|e| e == "log"), *when))
            else {
                continue;
            };
            let dest = self.dir.path().join(format!("{incident}-{label}.log"));
            if label == "EOS" && crate::live_logs::eos_embedded(&src) {
                if let Ok(text) = crash_parser::read_tail_text(&src, 1024 * 1024) {
                    let lines = crate::live_logs::eos_lines(&text);
                    if !lines.is_empty()
                        && src.metadata().and_then(|m| m.modified()).ok() == Some(when)
                        && fs::write(&dest, lines).is_ok()
                    {
                        self.logs.push((label, dest, when));
                        self.notes.push(
                            "EOS lines extracted from the last 1 MiB of the game log.".into(),
                        );
                    }
                }
                continue;
            }
            let copy = || -> io::Result<bool> {
                let mut file = File::open(&src)?;
                let meta = file.metadata()?;
                if meta.modified()? != when {
                    return Err(io::Error::other("Log changed"));
                }
                let len = meta.len();
                if len > LOG_LIMIT {
                    file.seek(SeekFrom::End(-(LOG_LIMIT as i64)))?;
                }
                let copied = io::copy(&mut file.take(LOG_LIMIT), &mut File::create(&dest)?)?;
                if copied != len.min(LOG_LIMIT) {
                    return Err(io::Error::other("Log rotated"));
                }
                Ok(len > LOG_LIMIT)
            };
            if let Ok(truncated) = copy() {
                if truncated {
                    self.notes.push(format!(
                        "{label} exceeded 64 MiB. Only the last 64 MiB was captured."
                    ));
                }
                self.logs.push((label, dest, when));
            }
        }
    }

    fn ready(&mut self, path: &Path) -> bool {
        let now = primary_files(path);
        if self.parts != now {
            self.parts = now;
            self.quiet = Instant::now();
            return false;
        }
        let has_context = self.parts.iter().any(|p| {
            let ext = p
                .path
                .extension()
                .unwrap_or_default()
                .to_string_lossy()
                .to_ascii_lowercase();
            p.size > 0 && matches!(ext.as_str(), "dmp" | "runtime-xml" | "xml")
        });
        has_context
            && self.quiet.elapsed() >= Duration::from_secs(2)
            && (self.logs.len() == 4 || self.since.elapsed() >= Duration::from_secs(5))
    }

    fn finish(&self, path: &Path, db: &Database, data: &Path, out: &Path) -> AppResult<()> {
        let mut report =
            crash_parser::analyze_crash_path_with_context(path, Some(db), Some(data), None)?;
        let incident = stem(path);
        let ts: DateTime<Utc> = self.time.into();
        let session_start = if self.server {
            None
        } else {
            db.find_session_for_timestamp(&ts.to_rfc3339())?
                .and_then(|s| DateTime::parse_from_rfc3339(&s.launched_at).ok())
                .map(SystemTime::from)
                .filter(|t| *t <= self.time)
        };
        let runtime = self
            .parts
            .iter()
            .filter(|p| {
                p.path.extension().is_some_and(|ext| {
                    ext.eq_ignore_ascii_case("runtime-xml") || ext.eq_ignore_ascii_case("xml")
                })
            })
            .find_map(|p| crash_parser::runtime_seconds(&p.path));
        let earliest = runtime
            .and_then(|s| {
                self.time
                    .checked_sub(Duration::from_secs(s.saturating_add(30)))
            })
            .or(session_start)
            .unwrap_or(self.time - Duration::from_secs(15 * 60));
        let mut files = Vec::new();
        let mut notes = self.notes.clone();
        for loader in ["UE4SS", "RuneSchema"] {
            if let Some((_, p, _)) = self
                .logs
                .iter()
                .find(|(label, _, t)| *label == loader && *t >= earliest)
            {
                crash_parser::attach_loader_evidence(&mut report.evidence_sources, loader, p);
                report.activity.file(&format!("{loader}.log"), p);
                files.push(p);
            } else {
                notes.push(format!("{loader} log unavailable, locked or outside this session. No later log was substituted."));
            }
        }
        let loader_count = files.len();
        if let Some((_, p, _)) = self
            .logs
            .iter()
            .find(|(label, _, t)| *label == "EOS" && *t >= earliest)
        {
            crash_parser::attach_loader_evidence(&mut report.evidence_sources, "EOS", p);
            files.push(p);
            notes.push("EOS network log captured.".into());
        }
        if let Some((_, p, _)) = self
            .logs
            .iter()
            .find(|(name, _, t)| *name == "RSDragonwilds" && *t >= earliest)
        {
            report.activity.file("RSDragonwilds.log", p);
            notes.push("The same session’s RSDragonwilds.log was captured.".into());
            files.push(p);
        }
        let events_path = self
            .dir
            .path()
            .join(format!("{incident}-RuneSchemaEvents.log"));
        if let Some(loader) = &self.loader {
            let ids = crate::crash_activity::events(
                &loader.join("Mods/RuneSchema/RSDiagLog.jsonl"),
                earliest,
                self.time,
            );
            if !ids.is_empty() {
                fs::write(&events_path, &ids)?;
                report.activity.ingest("RuneSchemaEvents.log", &ids);
                files.push(&events_path);
            }
            crate::crash_activity::annotate_disk(&mut report.activity, loader);
        }
        crate::crash_activity::finish(&mut report);
        report.evidence_sources.push(EvidenceSource {
            source_kind: "Crash capture".into(),
            label: format!("{incident}.zip"),
            summary: format!(
                "{} of 2 loader logs captured at {}.",
                loader_count,
                ts.format("%Y-%m-%d %H:%M:%S UTC")
            ),
            findings: notes,
        });
        report.redacted_share_text = crash_parser::build_redacted_share_text(&report);
        report.source_path.clear();
        report.is_archived = true;
        report.bundle_name = Some(format!("{incident}.zip"));
        let mut text = report.redacted_share_text.clone();
        text.push_str("\n\n## Evidence\n");
        for ev in &report.evidence_sources {
            text.push_str(&format!("\n{} • {}\n", ev.label, ev.summary));
            for line in &ev.findings {
                text.push_str(&format!("  - {line}\n"));
            }
        }
        text.push_str("\n## Suggested steps\n");
        for line in &report.suggested_fixes {
            text.push_str(&format!("- {line}\n"));
        }
        let mut temp = NamedTempFile::new_in(
            out.parent()
                .ok_or_else(|| shared_error("Select an export folder."))?,
        )?;
        let mut zip = ZipWriter::new(temp.as_file_mut());
        let options = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .compression_level(Some(3));
        zip.start_file("Analysis.txt", options).map_err(zip_error)?;
        zip.write_all(crash_parser::redact_user_paths(&text).as_bytes())?;
        zip.start_file(REPORT, options).map_err(zip_error)?;
        report.viewer_logs.clear();
        let mut analysis = serde_json::to_value(&report)?;
        fn redact_json_strings(val: &mut serde_json::Value) {
            match val {
                serde_json::Value::String(s) => {
                    *s = crash_parser::redact_user_paths(s);
                }
                serde_json::Value::Array(items) => {
                    for item in items {
                        redact_json_strings(item);
                    }
                }
                serde_json::Value::Object(map) => {
                    for (_, v) in map.iter_mut() {
                        redact_json_strings(v);
                    }
                }
                _ => {}
            }
        }
        redact_json_strings(&mut analysis);
        analysis["syncReport"] = serde_json::json!({"version":1,"kind":"crash","capturedAt":ts.to_rfc3339(),"server":self.server});
        zip.write_all(&serde_json::to_vec_pretty(&analysis)?)?;
        for p in files
            .into_iter()
            .chain(self.parts.iter().map(|part| &part.path))
            .chain(self.extra_dump.iter())
        {
            let name = p.file_name().unwrap_or_default().to_string_lossy();
            if !plain(p, false) || name.contains(['\\', '/', ':']) {
                return Err(AppError::Archive("Invalid crash file".into()));
            }
            let entry = if p.parent() == Some(self.dir.path()) {
                name.to_string()
            } else {
                format!("Crash/{name}")
            };
            let len = p.metadata()?.len();
            zip.start_file(entry, options.large_file(len >= u32::MAX as u64))
                .map_err(zip_error)?;
            io::copy(&mut File::open(p)?.take(len), &mut zip)?;
        }
        zip.finish().map_err(zip_error)?;
        if self.parts != primary_files(path) {
            return Err(AppError::Archive(
                "Crash files are still being written".into(),
            ));
        }
        temp.persist_noclobber(out)
            .map_err(|e| AppError::Io(e.error))?;
        Ok(())
    }
}

fn zip_error(e: zip::result::ZipError) -> AppError {
    AppError::Archive(e.to_string())
}

#[derive(Default)]
struct Monitor {
    seen: HashSet<PathBuf>,
    pending: HashMap<PathBuf, Pending>,
}

impl Monitor {
    fn poll(
        &mut self,
        roots: &[Source],
        db: &Database,
        data: &Path,
        started: SystemTime,
    ) -> Vec<AppResult<()>> {
        let mut events = Vec::new();
        let mut found = HashSet::new();
        for src in roots {
            for (dir, is_folder) in [(&src.crashes, true), (&src.loader, false)] {
                let Ok(entries) = fs::read_dir(dir) else {
                    continue;
                };
                for entry in entries.flatten() {
                    let p = entry.path();
                    if !is_folder && !p.extension().is_some_and(|s| s.eq_ignore_ascii_case("dmp")) {
                        continue;
                    }
                    if !found.insert(p.clone()) || self.seen.contains(&p) || !plain(&p, is_folder) {
                        continue;
                    }
                    let out = vault(data).join(key(&p));
                    if !self.pending.contains_key(&p) {
                        let Ok(m) = entry.metadata() else {
                            continue;
                        };
                        let Ok(time) = m.created().or_else(|_| m.modified()) else {
                            continue;
                        };
                        if time < started || out.exists() {
                            self.seen.insert(p);
                            continue;
                        }
                        match Pending::begin(data, time, src.server) {
                            Ok(snapshot) => {
                                self.pending.insert(p.clone(), snapshot);
                            }
                            Err(error) => {
                                self.seen.insert(p);
                                events.push(Err(error));
                                continue;
                            }
                        }
                    }
                    let Some(snapshot) = self.pending.get_mut(&p) else {
                        continue;
                    };
                    snapshot.snapshot(src, &stem(&p));
                    let timeout = snapshot.since.elapsed() > Duration::from_secs(60);
                    if snapshot.ready(&p) {
                        snapshot.attach_companion_dump(roots);
                        let result = snapshot.finish(&p, db, data, &out);
                        if result.is_err() && !timeout {
                            snapshot.quiet = Instant::now();
                            continue;
                        }
                        events.push(result);
                    } else if timeout {
                        if !snapshot.parts.is_empty() {
                            events.push(Err(AppError::Archive(
                                "Crash report incomplete. Inspect the original in Help Center."
                                    .into(),
                            )));
                        }
                    } else {
                        continue;
                    }
                    self.pending.remove(&p);
                    self.seen.insert(p);
                }
            }
        }
        self.seen.retain(|p| found.contains(p));
        self.pending.retain(|p, _| found.contains(p));
        events
    }
}

pub fn watch(app: AppHandle) {
    let started = SystemTime::now();
    std::thread::spawn(move || {
        let mut monitor = Monitor::default();
        let mut roots = Vec::new();
        let mut config = Vec::new();
        let mut refresh = Instant::now();
        loop {
            let state = app.state::<AppState>();
            // Avoid game detection, provider credential lookups or deep folder scans on every tick.
            let current = state.db.crash_watch_config().unwrap_or_default();
            if refresh <= Instant::now() || current != config {
                roots = sources(&state);
                config = current;
                refresh = Instant::now() + Duration::from_secs(300);
            }
            for result in monitor.poll(&roots, &state.db, &state.data_dir, started) {
                match result {
                    Ok(()) => {
                        let _ = app.emit_to("main", "crash-bundle-ready", ());
                    }
                    Err(e) => {
                        let _ = app.emit_to("main", "crash-bundle-error", e.to_string());
                    }
                }
            }
            std::thread::sleep(POLL);
        }
    });
}

fn valid_path(data: &Path, p: &Path) -> bool {
    p.parent()
        .is_some_and(|dir| dir == vault(data) && plain(dir, true))
        && p.extension().is_some_and(|e| e == "zip")
        && p.file_stem()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
        && plain(p, false)
}

pub fn read(data: &Path, p: &Path) -> AppResult<CrashReport> {
    if !valid_path(data, p) {
        return Err(AppError::Archive(
            "Select a captured crash ZIP from Help Center.".into(),
        ));
    }
    let mut zip = ZipArchive::new(File::open(p)?).map_err(zip_error)?;
    let mut report: CrashReport = serde_json::from_reader(
        zip.by_name(REPORT)
            .map_err(zip_error)?
            .take(8 * 1024 * 1024),
    )?;
    report.source_path = p.to_string_lossy().into_owned();
    report.is_archived = true;
    Ok(report)
}

/// Only read the two loader snapshots of a validated local incident. Do not
/// reopen a sender's ZIP or follow paths mentioned by the report.
pub(crate) fn loader_tails(data: &Path, p: &Path) -> [String; 2] {
    let mut tails = [String::new(), String::new()];
    let Ok(report) = read(data, p) else {
        return tails;
    };
    let Some(name) = report.bundle_name else {
        return tails;
    };
    let Some(prefix) = name.strip_suffix(".zip") else {
        return tails;
    };
    let Ok(file) = File::open(p) else {
        return tails;
    };
    let Ok(mut zip) = ZipArchive::new(file) else {
        return tails;
    };
    for (index, label) in ["UE4SS", "RuneSchema"].iter().enumerate() {
        let Ok(log) = zip.by_name(&format!("{prefix}-{label}.log")) else {
            continue;
        };
        let size = log.size();
        if size > LOG_LIMIT {
            continue;
        }
        let mut input = log.take(size);
        if io::copy(
            &mut input.by_ref().take(size.saturating_sub(32 * 1024)),
            &mut io::sink(),
        )
        .is_err()
        {
            continue;
        }
        let mut bytes = Vec::new();
        if input.read_to_end(&mut bytes).is_ok() && !bytes.contains(&0) {
            tails[index] = String::from_utf8_lossy(&bytes).into_owned();
        }
    }
    tails
}

pub fn list(data: &Path, items: &mut Vec<CrashItemSummary>) {
    let Ok(entries) = fs::read_dir(vault(data)) else {
        return;
    };
    let mut saved = HashSet::new();
    for entry in entries.flatten() {
        let p = entry.path();
        let Ok(report) = read(data, &p) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let Some(name) = report.bundle_name else {
            continue;
        };
        saved.insert(entry.file_name());
        items.push(CrashItemSummary {
            id: report.source_path.clone(),
            path: report.source_path,
            title: name,
            source_kind: "crash_bundle".into(),
            is_archived: true,
            size_bytes: meta.len(),
            modified_at: meta
                .modified()
                .map(|t| DateTime::<Utc>::from(t).to_rfc3339())
                .unwrap_or_default(),
            profile_id: report.profile_id,
            profile_name: report.profile_name,
            mod_count: Some(report.modlist_at_crash.len()),
            associated_mod_id: None,
            associated_mod_name: None,
        });
    }
    // One row for an incident, even if Unreal still keeps the original folder.
    items.retain(|item| {
        !matches!(
            item.source_kind.as_str(),
            "ue_crash_folder" | "server_crash_folder" | "ue4ss_dump" | "server_ue4ss_dump"
        ) || !saved.contains(std::ffi::OsStr::new(&key(Path::new(&item.path))))
    });
    items.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
}

pub fn delete(data: &Path, p: &Path) -> AppResult<()> {
    read(data, p)?;
    fs::remove_file(p)?;
    Ok(())
}

fn check_destination(data: &Path, destination: &Path) -> AppResult<()> {
    if !destination.is_absolute()
        || !destination.extension().is_some_and(report_extension)
        || destination.starts_with(vault(data))
        || destination.exists()
    {
        return Err(AppError::Archive(
            "Choose a new .zip file outside Sync’s crash folder.".into(),
        ));
    }
    Ok(())
}

fn export(data: &Path, source: &Path, destination: &Path) -> AppResult<()> {
    check_destination(data, destination)?;
    read(data, source)?;
    let dir = destination
        .parent()
        .ok_or_else(|| AppError::Archive("Select a folder.".into()))?;
    let mut copy = NamedTempFile::new_in(dir)?;
    let mut original = File::open(source)?;
    io::copy(&mut original, &mut copy)?;
    copy.persist_noclobber(destination)
        .map_err(|e| AppError::Io(e.error))?;
    Ok(())
}

fn primary_evidence(part: &Part) -> bool {
    part.path
        .extension()
        .is_some_and(|ext| !ext.eq_ignore_ascii_case("log"))
}

pub fn has_crash_evidence(path: &Path) -> bool {
    primary_files(path).iter().any(primary_evidence)
}

// Use the capture writer for older incidents, without consulting current loader logs.
fn export_incident(
    data: &Path,
    db: &Database,
    roots: &[Source],
    backups: &Path,
    source: &Path,
    destination: &Path,
) -> AppResult<()> {
    if valid_path(data, source) {
        return export(data, source, destination);
    }
    check_destination(data, destination)?;
    let normal =
        |p: &Path| p.is_absolute() && !p.components().any(|c| c == std::path::Component::ParentDir);
    let archive = backups.join("profile_crashes");
    let archived = source.parent().is_some_and(|profile| {
        profile.parent() == Some(&archive) && plain(&archive, true) && plain(profile, true)
    });
    let incident = roots
        .iter()
        .find(|root| source.parent() == Some(&root.crashes) && plain(&root.crashes, true));
    let dump = plain(source, false)
        && source
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("dmp"));
    if !normal(source) || !(dump || (plain(source, true) && (incident.is_some() || archived))) {
        return Err(shared_error(
            "Select a local crash folder or a minidump in Help Center.",
        ));
    }
    if archived && plain(source, true) && !has_crash_evidence(source) {
        return viewer::export_snapshot(data, destination, source);
    }
    let saved = vault(data).join(key(source));
    if valid_path(data, &saved) {
        return export(data, &saved, destination);
    }
    let server = incident.is_some_and(|root| root.server)
        || roots
            .iter()
            .any(|root| root.server && source.parent() == Some(&root.loader));
    let time = source.metadata()?.modified()?;
    let mut capture = Pending::begin(data, time, server)?;
    capture.parts = primary_files(source);
    capture.attach_companion_dump(roots);
    if !capture.parts.iter().any(primary_evidence) && capture.extra_dump.is_none() {
        return Err(shared_error(
            "This incident has no Unreal crash context or dump to export.",
        ));
    }
    capture.finish(source, db, data, destination)
}

#[tauri::command]
pub async fn export_crash_bundle(
    state: State<'_, AppState>,
    path: String,
    destination: String,
) -> AppResult<()> {
    let data = state.data_dir.clone();
    let roots = sources(&state);
    let db = state.db.clone();
    let backups = PathBuf::from(state.get_settings()?.backups_dir);
    tokio::task::spawn_blocking(move || {
        export_incident(
            &data,
            &db,
            &roots,
            &backups,
            Path::new(&path),
            Path::new(&destination),
        )
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

// A shared export is evidence, never a launcher profile. Only deserialize the
// sender's snapshot fields. Never follow their paths, links or suggested actions.
#[derive(Default, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Sender {
    sync_report: Option<ReportHeader>,
    activity: crate::crash_activity::Analysis,
    profile_name: Option<String>,
    modlist_at_crash: Vec<crate::models::ModSnapshotEntry>,
    matches: Vec<crate::fingerprint::Match>,
    serialization: Option<crash_parser::SerializationFailure>,
    faulting_module: Option<String>,
}

#[derive(serde::Deserialize)]
struct ReportHeader {
    version: u32,
    kind: String,
    label: Option<String>,
}
fn report_extension(ext: &std::ffi::OsStr) -> bool {
    ext.eq_ignore_ascii_case("zip") || ext.eq_ignore_ascii_case("syncreport")
}
fn shared_error(msg: &str) -> AppError {
    AppError::Archive(msg.to_owned())
}

pub fn inspect_shared(data: &Path, path: &Path) -> AppResult<CrashReport> {
    const MIB: u64 = 1024 * 1024;
    if !plain(path, false) || !path.extension().is_some_and(report_extension) {
        return Err(shared_error(
            "Select a crash report .zip (or legacy .syncreport) from Sync.",
        ));
    }
    let input = File::open(path)?;
    if input.metadata()?.len() > 1024 * MIB {
        return Err(shared_error("The crash ZIP exceeds 1 GiB."));
    }
    let mut zip = ZipArchive::new(input)
        .map_err(|_| shared_error("Cannot open this ZIP. Ask the sender to export it again."))?;
    if zip.len() > 48 {
        return Err(shared_error("Too many entries for a Sync crash report."));
    }
    let tmp = tempfile::tempdir_in(data)?;
    let primary = tmp.path().join("crash");
    fs::create_dir(&primary)?;
    let mut seen = HashSet::new();
    let mut sender = None;
    let mut loaders = Vec::new();
    let mut budget = 768 * MIB;
    let mut has_primary = false;
    let mut runtime = false;
    let mut originals = HashMap::new();
    let mut loader_prefix = None;
    for i in 0..zip.len() {
        let mut member = zip.by_index(i).map_err(zip_error)?;
        let name = member.name().to_ascii_lowercase();
        if member.enclosed_name().is_none()
            || name.contains(['\\', ':', '\0'])
            || name.split('/').any(|c| matches!(c, "." | ".."))
            || member.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000)
            || !seen.insert(name.clone())
        {
            return Err(shared_error(
                "The ZIP contains an unsafe or duplicate entry.",
            ));
        }
        if name == "crash/" || name == "analysis.txt" {
            continue;
        }
        let invalid = || shared_error("Choose a report exported from Help Center.");
        // Member paths are never used as extraction targets. Use only fixed
        // names and numeric indices inside this private, short-lived workspace.
        let (dest, limit) = if name == "analysis.json" {
            (tmp.path().join(REPORT), 8 * MIB)
        } else if name == "runtime.log" {
            runtime = true;
            (primary.join("Runtime.log"), LOG_LIMIT)
        } else if let Some(file) = name.strip_prefix("crash/") {
            if file.contains('/') {
                return Err(invalid());
            }
            if matches!(file, "crashcontext.runtime-xml" | "crashcontext.xml") {
                if primary.join("CrashContext.runtime-xml").exists() {
                    return Err(invalid());
                }
                has_primary = true;
                (primary.join("CrashContext.runtime-xml"), 32 * MIB)
            } else if file.ends_with(".dmp") {
                has_primary = true;
                (primary.join(format!("Crash-{i}.dmp")), 512 * MIB)
            } else if file.ends_with(".log") {
                originals.insert(
                    format!("game-{i}.log"),
                    member.name().chars().skip(6).take(150).collect::<String>(),
                );
                (primary.join(format!("Game-{i}.log")), 128 * MIB)
            } else {
                return Err(invalid());
            }
        } else {
            let (prefix, label) = if let Some(p) = name.strip_suffix("-ue4ss.log") {
                (p, "UE4SS")
            } else if let Some(p) = name.strip_suffix("-runeschema.log") {
                (p, "RuneSchema")
            } else if let Some(p) = name.strip_suffix("-rsdragonwilds.log") {
                (p, "RSDragonwilds")
            } else if let Some(p) = name.strip_suffix("-runeschemaevents.log") {
                (p, "RuneSchemaEvents")
            } else if let Some(p) = name.strip_suffix("-eos.log") {
                (p, "EOS")
            } else {
                return Err(invalid());
            };
            if prefix.is_empty()
                || prefix.contains('/')
                || loader_prefix.as_deref().is_some_and(|p| p != prefix)
            {
                return Err(shared_error("The loader logs do not belong to one crash."));
            }
            loader_prefix = Some(prefix.to_owned());
            let dest = tmp.path().join(format!("{label}.log"));
            loaders.push((label, dest.clone()));
            (dest, LOG_LIMIT)
        };
        let size = member.size();
        if size > limit || size > budget {
            return Err(shared_error("A crash file is too large to inspect safely."));
        }
        budget -= size;
        let mut file = File::create_new(&dest)?;
        if io::copy(&mut member.by_ref().take(size + 1), &mut file)? != size {
            return Err(shared_error("The ZIP contains an incomplete crash file."));
        }
        drop(file);
        if name == "analysis.json" {
            sender = serde_json::from_reader::<_, Sender>(File::open(dest)?).ok();
        }
    }
    if runtime {
        let meta = sender
            .as_ref()
            .and_then(|s| s.sync_report.as_ref())
            .filter(|m| m.version == 1 && m.kind == "log")
            .ok_or_else(|| shared_error("Invalid or unsupported Sync log report."))?;
        if has_primary || !originals.is_empty() || !loaders.is_empty() {
            return Err(shared_error("Mixed crash and standalone log."));
        }
        originals.insert(
            "runtime.log".into(),
            meta.label
                .as_deref()
                .unwrap_or("Runtime.log")
                .chars()
                .filter(|c| !c.is_control())
                .take(100)
                .collect(),
        );
    }
    if !runtime && !has_primary {
        return Err(shared_error(
            "No Unreal crash context or minidump found. Drop a ZIP exported from Help Center.",
        ));
    }
    let mut report = crash_parser::analyze_crash_path(&primary, None, None)?;
    let mut notes = Vec::new();
    for (name, _) in &mut report.viewer_logs {
        if let Some(real) = originals.get(name) {
            *name = real.clone()
        }
    }
    for label in [
        "UE4SS",
        "RuneSchema",
        "EOS",
        "RSDragonwilds",
        "RuneSchemaEvents",
    ] {
        if runtime {
            break;
        }
        if let Some((_, log)) = loaders.iter().find(|(kind, _)| *kind == label) {
            if matches!(label, "UE4SS" | "RuneSchema" | "EOS") {
                crash_parser::attach_loader_evidence(&mut report.evidence_sources, label, log);
            }
            report.activity.file(&format!("{label}.log"), log);
            report.viewer_logs.push((
                format!("{label}.log"),
                crash_parser::read_tail_text(log, 256 * 1024)?,
            ));
        } else if matches!(label, "UE4SS" | "RuneSchema") {
            notes.push(format!("The sender’s ZIP did not contain a {label} log."));
        }
    }
    if let Some(snapshot) = sender {
        report.activity.sender_labels(&snapshot.activity);
        report.profile_name = snapshot.profile_name;
        report.modlist_at_crash = snapshot.modlist_at_crash;
        // Keep fingerprint associations from the same asset or module only.
        let aligned = match (&report.serialization, &snapshot.serialization) {
            (Some(a), Some(b)) => a.package == b.package,
            (None, None) => report.faulting_module == snapshot.faulting_module,
            _ => false,
        };
        if aligned {
            report.matches = snapshot
                .matches
                .into_iter()
                .filter(|m| {
                    report.modlist_at_crash.iter().any(|row| {
                        row.mod_id == m.mod_id
                            && row.version == m.version
                            && row.name == m.name
                            && row.lane == m.lane
                    }) && m.digest.len() == 64
                        && m.digest.bytes().all(|c| c.is_ascii_hexdigit())
                })
                .collect();
        }
    } else {
        notes.push("The sender’s profile snapshot is missing or unreadable.".into());
    }
    crate::crash_activity::finish(&mut report);
    report.source_path.clear();
    report.shared_zip = Some(
        path.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
    );
    report.is_archived = true;
    report.evidence_sources.push(EvidenceSource {
        source_kind: "Shared crash".into(),
        label: "Sync report".into(),
        summary: if runtime {
            "Reanalyzed the enclosed log excerpt.".into()
        } else {
            format!(
                "Analyzed the original crash files and {} runtime logs.",
                loaders.len()
            )
        },
        findings: notes,
    });
    report.redacted_share_text = crash_parser::build_redacted_share_text(&report);
    Ok(report)
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HelpEnvironmentInfo {
    pub os_name: String,
    pub os_version: String,
    pub runtime_layer: String,
    pub storefront: String,
    pub game_version: String,
    pub ue4ss_version: String,
    pub sync_version: String,
    pub region: String,
}

fn detect_runtime_layer() -> String {
    let has_wine = std::env::var_os("WINEPREFIX").is_some()
        || std::env::var_os("WINELOADER").is_some()
        || std::env::var_os("STEAM_COMPAT_DATA_PATH").is_some()
        || std::env::var_os("PROTON_VERSION").is_some();
    if has_wine {
        if let Ok(pv) = std::env::var("PROTON_VERSION") {
            return format!("Linux (Proton {pv})");
        }
        return "Linux (Proton / Wine)".into();
    }
    #[cfg(target_os = "windows")]
    {
        "Windows Native".into()
    }
    #[cfg(target_os = "linux")]
    {
        "Linux Native".into()
    }
    #[cfg(target_os = "macos")]
    {
        "macOS Native".into()
    }
}

fn detect_ue4ss_version(ue4ss_dir: &Path) -> String {
    let log_path = ue4ss_dir.join("UE4SS.log");
    if let Ok(f) = File::open(&log_path) {
        let mut head = String::new();
        let _ = f.take(4096).read_to_string(&mut head);
        for line in head.lines().take(25) {
            if let Some(pos) = line.find("UE4SS v") {
                let ver = line[pos..].trim();
                let clean: String = ver.chars().take(48).collect();
                if !clean.is_empty() {
                    return clean;
                }
            }
            if line.contains("Unreal Engine 4/5 Scripting System") || line.contains("UE4SS -") {
                return line.trim().chars().take(64).collect();
            }
        }
    }
    let dll = ue4ss_dir.join("UE4SS.dll");
    if let Ok(meta) = fs::metadata(&dll) {
        let kb = meta.len() / 1024;
        return format!("UE4SS.dll installed ({kb} KB)");
    }
    "Not detected".into()
}

fn detect_game_version(root_dir: &Path, binaries_dir: &Path, storefront: &str) -> String {
    // 1. Steam appmanifest_1374490.acf buildid
    if storefront.eq_ignore_ascii_case("steam") {
        if let Some(common) = root_dir.parent() {
            if let Some(steamapps) = common.parent() {
                let acf = steamapps.join("appmanifest_1374490.acf");
                if let Ok(text) = fs::read_to_string(&acf) {
                    if let Some(bid) = crate::game_detect::parse_vdf_value(&text, "buildid") {
                        return format!("Steam Build {bid}");
                    }
                }
            }
        }
    }
    // 2. Game Pass AppxManifest.xml / MicrosoftGame.config version
    for fname in ["AppxManifest.xml", "MicrosoftGame.config"] {
        for base in [root_dir, &root_dir.join("Content")] {
            let p = base.join(fname);
            if let Ok(text) = fs::read_to_string(&p) {
                if let Some(idx) = text.find("Version=\"") {
                    let rest = &text[idx + 9..];
                    if let Some(end) = rest.find('"') {
                        return format!("v{}", &rest[..end]);
                    }
                }
            }
        }
    }
    // 3. Fallback: shipping executable modified timestamp
    for exe in [
        "RSDragonwilds-WinGDK-Shipping.exe",
        "RSDragonwilds-Win64-Shipping.exe",
    ] {
        let p = binaries_dir.join(exe);
        if let Ok(meta) = fs::metadata(&p) {
            if let Ok(m) = meta.modified() {
                let dt: DateTime<Utc> = m.into();
                return format!("Binary {}", dt.format("%Y-%m-%d"));
            }
        }
    }
    "Unknown".into()
}

#[tauri::command]
pub async fn get_help_environment(state: State<'_, AppState>) -> AppResult<HelpEnvironmentInfo> {
    let inst = state.active_installation().ok();
    tokio::task::spawn_blocking(move || {
        let os_name = sysinfo::System::long_os_version()
            .or_else(sysinfo::System::name)
            .unwrap_or_else(|| std::env::consts::OS.to_string());
        let os_version = sysinfo::System::os_version()
            .or_else(sysinfo::System::kernel_version)
            .unwrap_or_default();
        let runtime_layer = detect_runtime_layer();

        let (storefront, game_version, ue4ss_version) = match inst {
            Some(inst) => {
                let sf = match inst.platform {
                    crate::models::GamePlatform::Steam => "Steam (Win64)",
                    crate::models::GamePlatform::Epic => "Epic (Win64)",
                    crate::models::GamePlatform::GamePass => "Game Pass (WinGDK)",
                };
                let gv = detect_game_version(
                    Path::new(&inst.root_path),
                    Path::new(&inst.binaries_dir),
                    sf.split(' ').next().unwrap_or(sf),
                );
                let uv = detect_ue4ss_version(Path::new(&inst.ue4ss_dir));
                (sf.to_string(), gv, uv)
            }
            None => ("Not configured".into(), "Unknown".into(), "Not detected".into()),
        };

        Ok(HelpEnvironmentInfo {
            os_name,
            os_version,
            runtime_layer,
            storefront,
            game_version,
            ue4ss_version,
            sync_version: env!("CARGO_PKG_VERSION").to_string(),
            region: crate::sync_profile::detect_os_region(),
        })
    })
    .await
    .map_err(|e| crate::AppError::Other(format!("Background environment probe failed: {e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(root: &Path, server: bool) -> Source {
        let src = Source {
            crashes: root.join("Saved/Crashes"),
            loader: root.join("Binaries/Win64/ue4ss"),
            server,
        };
        fs::create_dir_all(&src.crashes).unwrap();
        fs::create_dir_all(src.loader.join("Mods/RuneSchema/Logs")).unwrap();
        src
    }

    fn incident(src: &Source, name: &str) -> PathBuf {
        let p = src.crashes.join(name);
        fs::create_dir(&p).unwrap();
        fs::write(p.join("CrashContext.runtime-xml"),r#"<FGenericCrashContext><RuntimeProperties>
            <CrashType>Crash</CrashType><SecondsSinceStart>68</SecondsSinceStart>
            <ErrorMessage>Unhandled Exception: EXCEPTION_ACCESS_VIOLATION reading address 0x00000008</ErrorMessage>
            <PCallStack>RSDragonwilds-Win64-Shipping.exe!LoadResource</PCallStack>
            </RuntimeProperties></FGenericCrashContext>"#).unwrap();
        p
    }

    fn contents(p: &Path, name: &str) -> String {
        let mut zip = ZipArchive::new(File::open(p).unwrap()).unwrap();
        let mut text = String::new();
        zip.by_name(name)
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        text
    }

    fn settle(monitor: &mut Monitor) {
        for item in monitor.pending.values_mut() {
            item.since -= Duration::from_secs(6);
            item.quiet -= Duration::from_secs(3);
        }
    }

    #[test]
    fn dump_preserves_main_dll_owner_exception_and_thread() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("fault.dmp");
        let mut b = vec![0u8; 336];
        b[..4].copy_from_slice(b"MDMP");
        for (offset, n) in [
            (4, 0xa793_u32),
            (8, 2),
            (12, 32),
            (32, 4),
            (36, 112),
            (40, 56),
            (44, 6),
            (48, 168),
            (52, 168),
            (56, 1),
            (60, 0x400000),
            (68, 0x8000),
            (80, 336),
            (168, 73),
            (176, 0xC0000005),
            (192, 0x401020),
        ] {
            b[offset..offset + 4].copy_from_slice(&n.to_le_bytes());
        }
        let name = r"D:\Game\ue4ss\Mods\CampTools\dlls\main.dll"
            .encode_utf16()
            .flat_map(|v| v.to_le_bytes())
            .collect::<Vec<_>>();
        b.extend_from_slice(&(name.len() as u32).to_le_bytes());
        b.extend(name);
        fs::write(&p, b).unwrap();
        let report = crash_parser::analyze_crash_path(&p, None, None).unwrap();
        assert_eq!(report.activity.thread.as_deref(), Some("TID 73"));
        assert_eq!(
            report.faulting_module.as_deref(),
            Some("CampTools/main.dll + 0x1020")
        );
        assert_eq!(report.activity.leads[0].name, "Camp Tools");
        assert_eq!(report.activity.mods[0].state, "Loaded");
        assert_eq!(
            report.activity.instruction.as_deref(),
            Some("0x0000000000401020")
        );
    }

    #[test]
    fn crash_activity_survives_share_with_no_sender_profile() {
        let d = tempfile::tempdir().unwrap();
        let data = d.path();
        let db = Database::open_in_memory().unwrap();
        let src = source(data, true);
        let rs = src.loader.join("Mods/RuneSchema");
        fs::write(
            src.loader.join("UE4SS.log"),
            "Starting C++ mod 'JBM'\nMod 'Old' disabled in mods.txt.",
        )
        .unwrap();
        fs::write(rs.join("RuneSchema.log"),"[RuneSchema] Plugin RuneSchema.RegionBridge: Mounted cooked pak level '/Game/Mods/OuterIsles/World/L1'").unwrap();
        let ts = Utc::now().to_rfc3339();
        fs::write(rs.join("RSDiagLog.jsonl"),format!("{}\n{}",
          serde_json::json!({"Timestamp":ts,"Context":{"ModId":"CampTools"}}),
          serde_json::json!({"Timestamp":"2001-01-01T00:00:00Z","Context":{"ModId":"OtherSession"}}))).unwrap();
        let dir = src.crashes.with_file_name("Logs");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("RSDragonwilds.log"),
            "GameThread timed out waiting for RenderThread after 120 seconds",
        )
        .unwrap();
        let path = incident(&src, "Hang");
        fs::write(path.join("CrashContext.runtime-xml"),"<Context><CrashType>Hang</CrashType><SecondsSinceStart>90</SecondsSinceStart><PCallStack>Engine!WaitForRender</PCallStack></Context>").unwrap();
        let mut snapshot = Pending::begin(data, SystemTime::now(), true).unwrap();
        snapshot.parts = primary_files(&path);
        snapshot.snapshot(&src, "Hang");
        let dest = data.join("Hang.syncreport");
        snapshot.finish(&path, &db, data, &dest).unwrap();
        let r = inspect_shared(data, &dest).unwrap();
        assert_eq!(r.category, "Unreal stall");
        assert!(r.activity.stall.is_some());
        for (folder, state) in [
            ("Old", "Disabled"),
            ("JBM", "Starting"),
            ("OuterIsles", "Mounted"),
            ("CampTools", "Observed"),
        ] {
            assert!(
                r.activity
                    .mods
                    .iter()
                    .any(|m| m.folder == folder && m.state == state),
                "{folder}: {:?}",
                r.activity.mods
            );
        }
        assert_eq!(r.activity.mods.len(), 4);
        assert!(!contents(&dest, "Hang-RuneSchemaEvents.log").contains("OtherSession"));
        assert!(r
            .viewer_logs
            .iter()
            .any(|(label, _)| label == "RSDragonwilds.log"));
    }

    #[test]
    fn standalone_dump_round_trips_without_sibling_files() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        let db = Database::open_in_memory().unwrap();
        let dump = data.join("crash_1.dmp");
        // MINIDUMP_HEADER with an empty stream directory.
        let mut bytes = [0u8; 32];
        bytes[..4].copy_from_slice(b"MDMP");
        bytes[4..8].copy_from_slice(&0xa793_u32.to_le_bytes());
        bytes[12..16].copy_from_slice(&32_u32.to_le_bytes());
        fs::write(&dump, bytes).unwrap();
        fs::write(data.join("UE4SS.log"), "another session").unwrap();
        let out = data.join("dump.zip");
        export_incident(data, &db, &[], data, &dump, &out).unwrap();
        let mut zip = ZipArchive::new(File::open(&out).unwrap()).unwrap();
        assert_eq!(zip.len(), 3);
        let mut original = Vec::new();
        zip.by_name("Crash/crash_1.dmp")
            .unwrap()
            .read_to_end(&mut original)
            .unwrap();
        assert_eq!(original, bytes);
        assert!(inspect_shared(data, &out).is_ok());
    }

    #[test]
    fn exports_historical_incidents_without_live_or_unrelated_files() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        let db = Database::open_in_memory().unwrap();
        let src = source(data, true);
        let path = incident(&src, "UECC-Old");
        fs::write(path.join("secret.ini"), "private").unwrap();
        fs::write(path.join("Game.log"), "historical game log").unwrap();
        fs::write(path.join("Crash.dmp"), "dump bytes").unwrap();
        fs::write(src.loader.join("UE4SS.log"), "later").unwrap();
        let dest = data.join("Old.zip");
        let roots = [src];
        let save = |p: &Path, out: &Path| export_incident(data, &db, &roots, data, p, out);
        save(&path, &dest).unwrap();
        assert_eq!(contents(&dest, "Crash/Crash.dmp"), "dump bytes");
        assert_eq!(contents(&dest, "Crash/Game.log"), "historical game log");
        let zip = ZipArchive::new(File::open(&dest).unwrap()).unwrap();
        assert_eq!(zip.len(), 5);
        assert!(!zip
            .file_names()
            .any(|n| n.contains("UE4SS") || n.contains("secret")));
        assert!(inspect_shared(data, &dest).is_ok());
        assert!(save(&path, &dest).is_err());
        let next = data.join("Other.zip");
        assert!(save(
            &incident(&source(&data.join("other"), false), "Other"),
            &next
        )
        .is_err());
        assert!(save(&path.join("secret.ini"), &next).is_err());
        assert!(!next.exists());
        let archived = data.join("profile_crashes/test/archive");
        fs::create_dir_all(&archived).unwrap();
        fs::copy(
            path.join("CrashContext.runtime-xml"),
            archived.join("CrashContext.runtime-xml"),
        )
        .unwrap();
        save(&archived, &next).unwrap();
        assert!(inspect_shared(data, &next).is_ok());
    }

    #[test]
    fn freezes_before_rollover_waits_for_unreal_and_exports_once() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let db = Database::open_in_memory().unwrap();
        let src = source(data, false);
        let rs = src.loader.join("Mods/RuneSchema/Logs/RuneSchema.log");
        let ue = src.loader.join("UE4SS.log");
        fs::write(&ue, "UE4SS startup").unwrap();
        fs::write(&rs, "[RuneSchema] Loaded successfully, 0 errors").unwrap();
        let path = incident(&src, "UECC-123");
        let roots = [src];
        let mut m = Monitor::default();
        let start = SystemTime::now() - Duration::from_secs(5);
        assert!(m.poll(&roots, &db, data, start).is_empty());
        assert_eq!(m.pending.len(), 1);
        fs::write(&ue, "UE4SS next session").unwrap();
        fs::write(&rs, "RuneSchema next session").unwrap();
        fs::write(path.join("RSDragonwilds.log"), "Fatal error in game").unwrap();
        fs::write(path.join("unrelated.ini"), "private").unwrap();
        settle(&mut m);
        assert!(m.poll(&roots, &db, data, start).is_empty());
        settle(&mut m);
        m.poll(&roots, &db, data, start).pop().unwrap().unwrap();
        assert!(m.poll(&roots, &db, data, start).is_empty());
        let saved = vault(data).join(key(&path));
        assert_eq!(loader_tails(data, &saved)[0], "UE4SS startup");
        assert_eq!(contents(&saved, "UECC-123-UE4SS.log"), "UE4SS startup");
        assert_eq!(
            contents(&saved, "UECC-123-RuneSchema.log"),
            "[RuneSchema] Loaded successfully, 0 errors"
        );
        assert_eq!(
            contents(&saved, "Crash/RSDragonwilds.log"),
            "Fatal error in game"
        );
        assert!(contents(&saved, "Crash/CrashContext.runtime-xml").contains("LoadResource"));
        assert!(contents(&saved, "Analysis.txt").contains("2 of 2 loader logs captured"));
        assert!(contents(&saved, "Analysis.txt").contains("LoadResource"));
        let report = read(data, &saved).unwrap();
        assert!(report.suspect_mods.is_empty());
        assert_eq!(report.bundle_name.as_deref(), Some("UECC-123.zip"));
        assert_eq!(
            ZipArchive::new(File::open(&saved).unwrap()).unwrap().len(),
            6
        );
        let mut items = Vec::new();
        list(data, &mut items);
        assert_eq!(items.len(), 1);
        let dest = data.join("UECC-123.zip");
        export(data, &saved, &dest).unwrap();
        assert_eq!(fs::read(&saved).unwrap(), fs::read(&dest).unwrap());
        let shared = inspect_shared(data, &dest).unwrap();
        assert_eq!(shared.headline, report.headline);
        assert_eq!(shared.profile_name, report.profile_name);
        assert_eq!(shared.call_stack_frames, report.call_stack_frames);
        assert_eq!(
            shared
                .evidence_sources
                .iter()
                .filter(|e| e.source_kind.ends_with(" Log"))
                .count(),
            2
        );
        assert!(export(data, &saved, &dest).is_err());
        assert!(delete(data, &dest).is_err());
        delete(data, &saved).unwrap();
        assert!(path.exists() && dest.exists());
        assert_eq!(fs::read_to_string(&ue).unwrap(), "UE4SS next session");
    }

    #[test]
    fn independent_server_captures_skip_old_logs_and_missing_companions() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let db = Database::open_in_memory().unwrap();
        let mut roots = Vec::new();
        for name in ["First", "Second"] {
            let base = data.join(name);
            db.create_server_world(name, base.to_str().unwrap(), None, 7777, 6, "")
                .unwrap();
            let src = source(&base, true);
            fs::write(src.loader.join("UE4SS.log"), name).unwrap();
            if name == "First" {
                let old = src.loader.join("Mods/RuneSchema/RuneSchema.log");
                fs::write(&old, "old session").unwrap();
                File::options()
                    .write(true)
                    .open(&old)
                    .unwrap()
                    .set_modified(SystemTime::now() - Duration::from_secs(3600))
                    .unwrap();
            }
            incident(&src, "UECC-same");
            roots.push(src);
        }
        let mut m = Monitor::default();
        let started = SystemTime::now() - Duration::from_secs(5);
        m.poll(&roots, &db, data, started);
        settle(&mut m);
        let events = m.poll(&roots, &db, data, started);
        assert_eq!(events.len(), 2);
        for result in events {
            result.unwrap();
        }
        for (src, name) in roots.iter().zip(["First", "Second"]) {
            let path = src.crashes.join("UECC-same");
            let saved = vault(data).join(key(&path));
            assert_eq!(contents(&saved, "UECC-same-UE4SS.log"), name);
            let message = contents(&saved, "Analysis.txt");
            assert!(message.contains("RuneSchema log unavailable"));
            assert!(message.contains("1 of 2 loader logs"));
            assert!(message.contains(&format!("Server: {name}")));
            assert_eq!(
                ZipArchive::new(File::open(saved).unwrap()).unwrap().len(),
                4
            );
        }
        let mut list_items = crash_parser::discover_crashes(None, Some(&db), None);
        list(data, &mut list_items);
        assert_eq!(
            list_items
                .iter()
                .filter(|i| i.source_kind == "crash_bundle")
                .count(),
            2
        );
        assert!(!list_items
            .iter()
            .any(|i| i.source_kind == "server_crash_folder"));
    }

    #[test]
    fn eos_is_frozen_for_client_and_server_and_shared_read_only() {
        for server in [true, false] {
            let temp = tempfile::tempdir().unwrap();
            let data = temp.path();
            let db = Database::open_in_memory().unwrap();
            let src = source(data, server);
            let dir = src.crashes.with_file_name("Logs");
            fs::create_dir_all(&dir).unwrap();
            let file = dir.join(if server {
                "RSDragonwilds.log"
            } else {
                "Eos.log"
            });
            let line = "LogEOS: Ping 240 ms";
            fs::write(
                &file,
                if server {
                    format!("Private game line\n{line}")
                } else {
                    line.to_owned()
                },
            )
            .unwrap();
            let path = incident(&src, "Test");
            let mut snapshot = Pending::begin(data, SystemTime::now(), server).unwrap();
            snapshot.parts = primary_files(&path);
            snapshot.snapshot(&src, "Test");
            fs::write(file, "Next session").unwrap();
            let local = vault(data).join(key(&path));
            snapshot.finish(&path, &db, data, &local).unwrap();
            let dest = data.join("Test.syncreport");
            export(data, &local, &dest).unwrap();
            assert_eq!(contents(&dest, "Test-EOS.log"), line);
            assert!(contents(&dest, REPORT).contains("syncReport"));
            assert!(read_for_viewer(data, &local)
                .unwrap()
                .viewer_logs
                .iter()
                .any(|(_, t)| t == line));
            let shared = inspect_shared(data, &dest).unwrap();
            assert!(shared
                .viewer_logs
                .contains(&("EOS.log".into(), line.into())));
            assert_eq!(
                shared
                    .viewer_logs
                    .iter()
                    .any(|(label, t)| label == "RSDragonwilds.log"
                        && t.contains("Private game line")
                        && !t.contains("Next session")),
                server
            );
            assert!(shared.source_path.is_empty());
        }
    }
    #[test]
    fn sharing_recomputes_diagnosis_and_never_imports_local_actions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Renamed.ZIP");
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        for (name,text) in [
            ("Analysis.json",r#"{"profileName":"Remote profile","profileId":"fake-local","headline":"Untrusted","sourcePath":"LocalFile","suspectMods":[{"bugsPageUrl":"file://local"}]}"#),
            ("Analysis.txt","This is not the diagnosis."),
            ("Crash/CrashContext.runtime-xml","<Context><ErrorMessage>Unhandled Exception: EXCEPTION_ACCESS_VIOLATION</ErrorMessage><PCallStack>Crash.dll!ActualFrame</PCallStack></Context>"),
            ("Original-UE4SS.log","[Info] Initializing, 0 errors")
        ] {
            zip.start_file(name,SimpleFileOptions::default()).unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        drop(zip.finish().unwrap());
        let original = fs::read(&path).unwrap();
        let r = inspect_shared(dir.path(), &path).unwrap();
        assert_eq!(r.shared_zip.as_deref(), Some("Renamed.ZIP"));
        assert_eq!(r.profile_name.as_deref(), Some("Remote profile"));
        assert!(
            r.profile_id.is_none()
                && r.source_path.is_empty()
                && r.is_archived
                && r.bundle_name.is_none()
        );
        assert!(r.suspect_mods.is_empty());
        assert!(r
            .call_stack_frames
            .iter()
            .any(|f| f.contains("ActualFrame")));
        assert_ne!(r.headline, "Untrusted");
        assert!(r.evidence_sources.last().unwrap().findings[0].contains("RuneSchema"));
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn rejects_non_reports_and_unsafe_or_mixed_entries() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("unsafe.zip");
        for name in [
            "../outside.txt",
            "Crash/../other.log",
            "Mod/Scripts/main.lua",
            "other-RuneSchema.log",
            "Crash/CrashContext.XML",
        ] {
            let mut zip = ZipWriter::new(File::create(&path).unwrap());
            for entry in ["Crash/CrashContext.runtime-xml", "first-UE4SS.log", name] {
                zip.start_file(entry, SimpleFileOptions::default()).unwrap();
                zip.write_all(b"<Context><CrashType>Crash</CrashType></Context>")
                    .unwrap();
            }
            drop(zip.finish().unwrap());
            assert!(inspect_shared(dir.path(), &path).is_err(), "{name}");
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        }
    }

    #[test]
    fn startup_does_not_pair_historical_crashes_or_ordinary_logs() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let db = Database::open_in_memory().unwrap();
        let src = source(data, false);
        incident(&src, "UECC-past");
        fs::write(src.loader.join("UE4SS.log"), "today").unwrap();
        let mut m = Monitor::default();
        assert!(m
            .poll(
                &[src],
                &db,
                data,
                SystemTime::now() + Duration::from_secs(2)
            )
            .is_empty());
        assert!(m.pending.is_empty());
        assert!(!vault(data).exists());
    }
}
