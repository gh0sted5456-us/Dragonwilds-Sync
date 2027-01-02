//! Private captures keep raw evidence inside the ZIP. Read bounded tails only
//! when a user opens one report, never when listing the entire vault.
use super::*;

pub fn read_for_viewer(data: &Path, p: &Path) -> AppResult<CrashReport> {
    let mut report = read(data, p)?;
    let mut zip = ZipArchive::new(File::open(p)?).map_err(zip_error)?;
    let scratch = tempfile::tempdir_in(data)?;
    let legacy = report.activity.mods.is_empty();
    let mut budget = 384 * 1024 * 1024u64;
    for i in 0..zip.len().min(48) {
        let mut f = zip.by_index(i).map_err(zip_error)?;
        let name = f.name().to_owned();
        if !name.to_ascii_lowercase().ends_with(".log")
            || f.size() > budget
            || report.viewer_logs.len() >= 11
        {
            continue;
        }
        let label = name.strip_prefix("Crash/").unwrap_or(&name);
        let len = f.size();
        budget -= len;
        let path = scratch.path().join(format!("{i}.log"));
        if io::copy(&mut f.by_ref().take(len + 1), &mut File::create(&path)?)? != len {
            return Err(shared_error("Incomplete log in saved report."));
        }
        if legacy {
            report.activity.file(label, &path)
        }
        report.viewer_logs.push((
            label.to_string(),
            crash_parser::read_tail_text(&path, 256 * 1024)?,
        ));
    }
    crate::crash_activity::finish(&mut report);
    Ok(compare(data, report))
}

// Compare only local summaries. Do not unpack other dumps or send the history
// with an exported file. No generic exception-code-only matches.
pub fn compare(data: &Path, mut report: CrashReport) -> CrashReport {
    if report.shared_zip.is_some()
        || (report.serialization.is_none()
            && report.faulting_module.is_none()
            && report.activity.stall.is_none())
    {
        return report;
    }
    let Ok(entries) = fs::read_dir(vault(data)) else {
        return report;
    };
    let mut files = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if p == Path::new(&report.source_path) || !valid_path(data, &p) {
                return None;
            }
            Some((e.metadata().ok()?.modified().ok()?, p))
        })
        .collect::<Vec<_>>();
    files.sort_by(|a, b| b.0.cmp(&a.0));
    for (time, p) in files.into_iter().take(64) {
        let Ok(other) = read(data, &p) else { continue };
        if let Some(reason) = crate::crash_activity::related(&report, &other) {
            report.activity.similar.push(crate::crash_activity::Lead {
                name: other.bundle_name.unwrap_or_else(|| "Saved incident".into()),
                reason,
                basis: DateTime::<Utc>::from(time)
                    .format("%Y-%m-%d %H:%M UTC")
                    .to_string(),
            });
            if report.activity.similar.len() == 5 {
                break;
            }
        }
    }
    report
}

pub(super) fn export_snapshot(data: &Path, destination: &Path, source: &Path) -> AppResult<()> {
    let mut logs = Vec::new();
    for file in fs::read_dir(source)? {
        let path = file?.path();
        if plain(&path, false)
            && path.extension().is_some_and(|ext| {
                ["log", "txt", "jsonl"]
                    .iter()
                    .any(|name| ext.eq_ignore_ascii_case(name))
            })
        {
            logs.push(path)
        }
    }
    let [path] = logs.as_slice() else {
        return Err(shared_error("Select a saved snapshot containing one log."));
    };
    let mut file = File::open(path)?;
    let metadata = file.metadata()?;
    let len = metadata.len();
    if len > LOG_LIMIT {
        return Err(shared_error(
            "This snapshot exceeds 64 MiB. Filter it and export the visible lines.",
        ));
    }
    let mut bytes = Vec::new();
    if Read::by_ref(&mut file)
        .take(len + 1)
        .read_to_end(&mut bytes)? as u64
        != len
        || file.metadata()?.modified()? != metadata.modified()?
    {
        return Err(shared_error("The snapshot changed during export."));
    }
    let label = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let text = crash_parser::read_tail_text(path, 256 * 1024)?;
    write_log(data, destination, label, bytes, text)
}

// A user can share the visible selection without disclosing the rest of the
// log, machine paths, profile, API configuration, or other recorded sessions.
fn write_excerpt(data: &Path, destination: &Path, label: String, text: String) -> AppResult<()> {
    if text.len() > 1024 * 1024 {
        return Err(shared_error("Filter the excerpt down to 1 MiB or less."));
    }
    write_log(data, destination, label, text.as_bytes().to_vec(), text)
}

fn write_log(
    data: &Path,
    destination: &Path,
    label: String,
    bytes: Vec<u8>,
    text: String,
) -> AppResult<()> {
    check_destination(data, destination)?;
    let label = label
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or("Runtime.log")
        .chars()
        .filter(|c| !c.is_control())
        .take(100)
        .collect::<String>();
    let analysis = crash_parser::analyze_pasted_crash(text)?;
    let mut meta = serde_json::to_value(&analysis)?;
    meta["syncReport"] = serde_json::json!({"version":1,"kind":"log","label":label,"exportedAt":Utc::now().to_rfc3339()});
    let mut out = NamedTempFile::new_in(
        destination
            .parent()
            .ok_or_else(|| shared_error("Choose an export folder."))?,
    )?;
    let mut zip = ZipWriter::new(out.as_file_mut());
    for (name, contents) in [
        (REPORT, serde_json::to_vec_pretty(&meta)?),
        ("Analysis.txt", analysis.redacted_share_text.into_bytes()),
        ("Runtime.log", bytes),
    ] {
        zip.start_file(
            name,
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated),
        )
        .map_err(zip_error)?;
        zip.write_all(&contents)?;
    }
    zip.finish().map_err(zip_error)?;
    out.persist_noclobber(destination)
        .map_err(|e| AppError::Io(e.error))?;
    Ok(())
}

#[tauri::command]
pub async fn export_log_report(
    state: State<'_, AppState>,
    destination: String,
    label: String,
    text: String,
) -> AppResult<()> {
    let data = state.data_dir.clone();
    tokio::task::spawn_blocking(move || write_excerpt(&data, Path::new(&destination), label, text))
        .await
        .map_err(|e| shared_error(&e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn standalone_report_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("report.SyncReport");
        let line = "LogEOS: Ping 230 ms\n[Items] Failed to load asset /Game/Missing";
        write_excerpt(tmp.path(), &path, r"D:\private\Eos.log".into(), line.into()).unwrap();
        assert!(write_excerpt(tmp.path(), &path, "X".into(), line.into()).is_err());
        let r = inspect_shared(tmp.path(), &path).unwrap();
        assert_eq!(r.viewer_logs, vec![("Eos.log".into(), line.into())]);
        assert!(r.source_path.is_empty() && r.shared_zip.is_some() && r.profile_id.is_none());
        assert_ne!(r.severity, "critical");
    }
    #[test]
    fn exports_snapshot_without_sidecars() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("profile_crashes/example/snapshot");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("Eos.log"), "LogEOS: Ping 180 ms").unwrap();
        fs::write(src.join("crash_meta.json"), "private path").unwrap();
        let out = d.path().join("Test.syncreport");
        export_incident(
            d.path(),
            &Database::open_in_memory().unwrap(),
            &[],
            d.path(),
            &src,
            &out,
        )
        .unwrap();
        let mut zip = ZipArchive::new(File::open(&out).unwrap()).unwrap();
        assert_eq!(zip.len(), 3);
        assert!(zip.by_name("crash_meta.json").is_err());
        let report = inspect_shared(d.path(), &out).unwrap();
        assert_eq!(report.viewer_logs[0].0, "Eos.log");
    }

    #[test]
    fn rejects_mixed_runtime_and_crash() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("mixed.syncreport");
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        for (n, s) in [
            (
                "Analysis.json",
                r#"{"syncReport":{"version":1,"kind":"log"}}"#,
            ),
            ("Runtime.log", "ok"),
            ("Crash/context.dmp", "x"),
        ] {
            zip.start_file(n, SimpleFileOptions::default()).unwrap();
            zip.write_all(s.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        assert!(inspect_shared(tmp.path(), &path).is_err());
    }
}
