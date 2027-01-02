//! Runtime evidence is independent of the configured profile. Neither a name
//! resemblance nor simply loading a DLL establishes the cause of a crash.
use crate::{crash_parser::CrashReport, models::ModLane};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::Path, sync::LazyLock};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Analysis {
    pub mods: Vec<Observed>,
    pub fault_owner: Option<String>,
    pub thread: Option<String>,
    pub instruction: Option<String>,
    pub samples: Vec<String>,
    pub stall: Option<String>,
    pub leads: Vec<Lead>,
    #[serde(skip_deserializing, skip_serializing_if = "Vec::is_empty")]
    pub similar: Vec<Lead>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Lead {
    pub name: String,
    pub reason: String,
    pub basis: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Observed {
    pub folder: String,
    pub name: String,
    pub version: String,
    pub loader: String,
    pub state: String,
    pub source: String,
    pub line: usize,
    pub evidence: String,
}

fn norm(s: &str) -> String {
    s.chars()
        .take(200)
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}
fn valid(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && !s.contains(['\\', '/', ':', '<', '>', '*', '?', '"', '|'])
        && !s.chars().any(char::is_control)
        && !norm(s).is_empty()
}
fn display(s: &str) -> String {
    let mut name = String::new();
    let mut prev = false;
    for c in s.chars() {
        if prev && c.is_uppercase() {
            name.push(' ')
        }
        name.push(if c == '_' { ' ' } else { c });
        prev = c.is_lowercase();
    }
    name.split_whitespace().collect::<Vec<_>>().join(" ")
}
pub fn module_name(path: &str) -> String {
    let parts = path.split(['\\', '/']).collect::<Vec<_>>();
    let file = parts.last().copied().unwrap_or("");
    // UE4SS uses main.dll for many unrelated mods. Keep its owning folder.
    if let Some(i) = parts.iter().rposition(|s| s.eq_ignore_ascii_case("Mods")) {
        if let Some(folder) = parts.get(i + 1).filter(|s| i + 2 < parts.len() && valid(s)) {
            return format!("{folder}/{file}");
        }
    }
    file.into()
}
static START: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\b(starting|started|loading|loaded|stopping|stopped|unloaded|failed to (?:start|load))\s+(?:(?:lua|c\+\+|native|runeschema)\s+)?mod\s+['"]([^'"]{1,128})['"]"#).unwrap()
});
static RESULT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\b(?:mod|plugin)\s+['"]?([^'":\[\]]{1,128}?)['"]?(?:\s*:\s*|\s+)(?:v?([\d.]+):\s*)?(disabled|unloaded|started|loaded|initialized successfully|failed(?: to (?:load|start))?|has enabled\.txt, starting mod)\b"#).unwrap()
});
static MOUNT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\b(?:mounted (?:cooked pak level|pak(?: file)?)|cooked level visible|successfully mounted)\b.{0,300}?(?:/Game/Mods/|[/\\]RuneSchema[/\\]mods[/\\])([^/\\'"]{1,128})[/\\]"#).unwrap()
});
static PREFIX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\[([a-z][a-z0-9_. -]{1,100})\]\s+(?:v([\d.]+)\s+)?(?:started|initialized successfully)\b").unwrap()
});
static HANG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:hang detected|detected (?:a )?(?:game thread )?(?:hang|stall)|(?:game|render|rhi) ?thread (?:timed out|has stalled|is hung|stalled)|watchdog timeout|thread heartbeat timeout|stall detected)\b").unwrap()
});

impl Analysis {
    fn record(
        &mut self,
        loader: &str,
        folder: &str,
        state: &str,
        version: &str,
        source: &str,
        line: usize,
        evidence: &str,
    ) {
        let folder = folder.trim();
        if !valid(folder) {
            return;
        }
        let prior = self
            .mods
            .iter_mut()
            .find(|m| m.loader == loader && m.folder.eq_ignore_ascii_case(folder));
        if let Some(m) = prior {
            if state == "Starting" && m.state == "Loaded"
                || state == "Mounted" && m.state == "Loaded"
            {
                return;
            }
            if m.state == state && version.is_empty() {
                return;
            }
            m.state = state.into();
            m.source = source.into();
            m.line = line;
            m.evidence = evidence.into();
            if !version.is_empty() {
                m.version = version.into()
            }
        } else if self.mods.len() < 1024 {
            self.mods.push(Observed {
                folder: folder.into(),
                name: display(folder),
                loader: loader.into(),
                state: state.into(),
                version: version.into(),
                source: source.into(),
                line,
                evidence: evidence.into(),
            });
        }
    }
    pub fn sender_labels(&mut self, other: &Self) {
        for m in &mut self.mods {
            if let Some(label) = other
                .mods
                .iter()
                .take(1024)
                .find(|o| o.folder == m.folder && o.loader == m.loader)
            {
                if valid(&label.name) {
                    m.name = label.name.clone()
                }
                if m.version.is_empty()
                    && label.version.len() < 40
                    && !label.version.chars().any(char::is_control)
                {
                    m.version = label.version.clone()
                }
            }
        }
    }
    pub fn ingest(&mut self, label: &str, text: &str) {
        let label = label.rsplit(['\\', '/']).next().unwrap_or(label);
        let low = label.to_ascii_lowercase();
        let rs = low.contains("runeschema");
        let source = if label.starts_with("Tail · ") {
            label
        } else if rs {
            "RuneSchema.log"
        } else if low.contains("ue4ss") {
            "UE4SS.log"
        } else {
            label
        };
        if low.contains("eos.log") {
            return;
        }
        for (i, line) in text.lines().enumerate() {
            if line.len() > 16384 {
                continue;
            }
            if HANG.is_match(line)
                && !line.to_ascii_lowercase().contains("no hang detected")
                && !line.to_ascii_lowercase().contains("no stall detected")
            {
                self.stall = Some(format!(
                    "{} · {}",
                    source,
                    crate::crash_parser::redact_user_paths(
                        &line.chars().take(230).collect::<String>()
                    )
                ));
            }
            if line.contains("UE4SS - v") || line.contains("Session started. RuneSchema.log") {
                self.mods.retain(|m| m.source != source);
            }
            let loader = if rs || line.contains("[RuneSchema]") {
                "RuneSchema"
            } else {
                "UE4SS"
            };
            if let Some(id) = line.strip_prefix("RuneSchema event · ") {
                if valid(id)
                    && !self
                        .mods
                        .iter()
                        .any(|m| m.loader == "RuneSchema" && m.folder.eq_ignore_ascii_case(id))
                {
                    self.record(
                        "RuneSchema",
                        id,
                        "Observed",
                        "",
                        "RSDiagLog.jsonl",
                        0,
                        "Runtime event with this ModId",
                    );
                }
            } else if let Some(c) = START.captures(line) {
                let verb = c[1].to_ascii_lowercase();
                let status = match verb.as_str() {
                    "starting" | "loading" => "Starting",
                    "stopping" | "stopped" | "unloaded" => "Stopped",
                    "started" | "loaded" => "Loaded",
                    _ => "Failed",
                };
                self.record(loader, &c[2], status, "", source, i + 1, &c[0]);
            } else if let Some(c) = RESULT.captures(line) {
                let status = match c[3].to_ascii_lowercase().as_str() {
                    "disabled" => "Disabled",
                    "unloaded" => "Stopped",
                    "has enabled.txt, starting mod" => "Starting",
                    s if s.starts_with("failed") => "Failed",
                    _ => "Loaded",
                };
                self.record(
                    loader,
                    &c[1],
                    status,
                    c.get(2).map_or("", |m| m.as_str()),
                    source,
                    i + 1,
                    &c[0],
                );
            } else if let Some(c) = MOUNT.captures(line) {
                self.record(
                    "RuneSchema",
                    &c[1],
                    "Mounted",
                    "",
                    source,
                    i + 1,
                    &format!("Mounted content for {}", &c[1]),
                );
            } else if let Some(c) = PREFIX.captures(line) {
                if !matches!(
                    c[1].to_ascii_lowercase().as_str(),
                    "info" | "debug" | "lua" | "warning" | "error" | "log"
                ) {
                    self.record(
                        loader,
                        &c[1],
                        "Loaded",
                        c.get(2).map_or("", |m| m.as_str()),
                        source,
                        i + 1,
                        &c[0],
                    )
                }
            }
        }
    }
    pub fn file(&mut self, label: &str, path: &Path) {
        use std::io::Read;
        // Startup lines are usually at the beginning, not in the viewer's tail.
        let Ok(f) = std::fs::File::open(path) else {
            return;
        };
        let mut bytes = Vec::new();
        if f.take(8 * 1024 * 1024).read_to_end(&mut bytes).is_err() {
            return;
        }
        if bytes.starts_with(&[0xff, 0xfe]) {
            self.ingest(label, &encoding_rs::UTF_16LE.decode(&bytes).0)
        } else {
            self.ingest(label, &String::from_utf8_lossy(&bytes))
        }
        if bytes.len() == 8 * 1024 * 1024 {
            if let Ok(tail) = crate::crash_parser::read_tail_text(path, 512 * 1024) {
                self.ingest(&format!("Tail · {label}"), &tail)
            }
        }
    }
    pub fn loaded(&mut self, module: &str, fault: bool) {
        if let Some((folder, _)) = module.split_once('/') {
            if fault {
                self.fault_owner = Some(folder.to_owned())
            }
            self.record(
                "UE4SS",
                folder,
                "Loaded",
                "",
                "Minidump",
                0,
                &format!("Mapped module {module}"),
            );
        }
    }
}
fn same_lane(lane: ModLane, loader: &str) -> bool {
    match loader {
        "UE4SS" => matches!(lane, ModLane::Ue4ssMod | ModLane::RuneschemaCore),
        "RuneSchema" => lane == ModLane::RuneschemaMod,
        _ => false,
    }
}
// Only folder names from the local filesystem are used for metadata reads.
// Never construct a lookup path from a report or from a log line.
pub fn annotate_disk(analysis: &mut Analysis, loader: &Path) {
    for (lane, root) in [
        ("UE4SS", loader.join("Mods")),
        ("RuneSchema", loader.join("Mods/RuneSchema/mods")),
    ] {
        if crate::server_install::guard(loader, &root).is_err() {
            continue;
        }
        let Ok(dirs) = std::fs::read_dir(&root) else {
            continue;
        };
        for d in dirs.flatten().take(4096) {
            let folder = d.file_name();
            let Some(row) = analysis.mods.iter_mut().find(|m| {
                m.loader == lane && m.folder.eq_ignore_ascii_case(&folder.to_string_lossy())
            }) else {
                continue;
            };
            if !d.file_type().is_ok_and(|t| t.is_dir())
                || crate::server_install::guard(&root, &d.path().join("ID.txt")).is_err()
            {
                continue;
            }
            if let Some(id) = crate::mod_identity::read(&d.path()) {
                if let Some(name) = id.name.filter(|n| valid(n)) {
                    row.name = name
                }
                if row.version.is_empty() {
                    row.version = id.version.unwrap_or_default()
                }
            }
        }
    }
}
fn dice(x: &str, y: &str) -> usize {
    if x.len() < 6 || y.len() < 6 || x.len().abs_diff(y.len()) > 6 {
        return 0;
    }
    let a = x.as_bytes().windows(2).collect::<HashSet<_>>();
    let b = y.as_bytes().windows(2).collect::<HashSet<_>>();
    200 * a.intersection(&b).count() / (a.len() + b.len())
}
pub fn finish(r: &mut CrashReport) {
    if r.severity == "info" {
        if let Some(reason) = r.activity.stall.as_ref() {
            r.severity = "warning".into();
            r.category = "Reported stall".into();
            r.headline = "The log records a stall.".into();
            r.what_went_wrong = reason.clone();
            r.suggested_fixes =
                vec!["Compare the timestamps with a dump captured during the freeze.".into()];
        }
    }
    let a = &mut r.activity;
    a.leads.clear();
    for row in &mut a.mods {
        let mut matched = r.modlist_at_crash.iter().filter(|m| {
            same_lane(m.lane, &row.loader) && m.folder_name.eq_ignore_ascii_case(&row.folder)
        });
        let m = matched
            .next()
            .filter(|_| matched.next().is_none())
            .or_else(|| {
                let mut aliases = r.modlist_at_crash.iter().filter(|m| {
                    same_lane(m.lane, &row.loader)
                        && (norm(&m.name) == norm(&row.folder)
                            || norm(&m.folder_name) == norm(&row.folder))
                });
                aliases.next().filter(|_| aliases.next().is_none())
            });
        if let Some(m) = m {
            row.name = m.name.clone();
            if row.version.is_empty() {
                row.version = m.version.clone()
            }
        }
    }
    for m in &r.matches {
        a.leads.push(Lead {
            name: m.name.clone(),
            reason: m.evidence.clone(),
            basis: "Fingerprint".into(),
        });
    }
    let mut clues = Vec::new();
    if let Some(s) = &r.serialization {
        let mut seg = s.package.trim_start_matches('/').split('/');
        let mut stem = seg.next().unwrap_or("");
        if stem.eq_ignore_ascii_case("game")
            && seg.next().is_some_and(|x| x.eq_ignore_ascii_case("mods"))
        {
            stem = seg.next().unwrap_or("")
        }
        if !["game", "engine", "script"].contains(&stem.to_ascii_lowercase().as_str()) {
            clues.push(stem)
        }
    }
    if let Some(m) = &r.faulting_module {
        let stem = m.split(['.', '/', ' ']).next().unwrap_or("");
        if ![
            "main",
            "ue4ss",
            "version",
            "rsdragonwilds",
            "kernelbase",
            "ntdll",
        ]
        .contains(&stem.to_ascii_lowercase().as_str())
        {
            clues.push(stem)
        }
    }
    for s in &r.suspect_mods {
        clues.push(&s.mod_name)
    }
    for row in &a.mods {
        if row.loader == "UE4SS"
            && a.fault_owner
                .as_ref()
                .is_some_and(|id| id.eq_ignore_ascii_case(&row.folder))
        {
            a.leads.insert(
                0,
                Lead {
                    name: row.name.clone(),
                    reason: r.faulting_module.clone().unwrap_or_default(),
                    basis: "Fault instruction".into(),
                },
            );
            continue;
        }
        if matches!(row.state.as_str(), "Stopped" | "Disabled") {
            continue;
        }
        for &clue in clues.iter().take(12) {
            let c = norm(clue);
            if c.len() < 3 {
                continue;
            }
            let folder = norm(&row.folder);
            let name = norm(&row.name);
            let score = if c == folder || c == name {
                100
            } else {
                dice(&c, &folder).max(dice(&c, &name)).min(99)
            };
            if score >= 78 && !a.leads.iter().any(|l| l.name == row.name) {
                a.leads.push(Lead {
                    name: row.name.clone(),
                    basis: if score == 100 {
                        "Name match".into()
                    } else {
                        "Similar name".into()
                    },
                    reason: format!("{clue} · {score}% name similarity"),
                });
            }
        }
    }
    a.leads.truncate(12);
}

// Keep only IDs in the incident time window, never the multi-session JSONL.
pub fn events(path: &Path, start: std::time::SystemTime, end: std::time::SystemTime) -> String {
    let Ok(text) = crate::crash_parser::read_tail_text(path, 2 * 1024 * 1024) else {
        return String::new();
    };
    let mut ids = std::collections::BTreeSet::new();
    for line in text.lines().filter(|s| s.len() < 32768) {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let Ok(ts) = chrono::DateTime::parse_from_rfc3339(v["Timestamp"].as_str().unwrap_or(""))
        else {
            continue;
        };
        let time: std::time::SystemTime = ts.into();
        if time < start || time > end {
            continue;
        }
        if let Some(id) = v["Context"]["ModId"].as_str().filter(|n| valid(n)) {
            ids.insert(format!("RuneSchema event · {id}"));
            if ids.len() >= 1024 {
                break;
            }
        }
    }
    ids.into_iter().collect::<Vec<_>>().join("\n")
}

pub fn related(r: &CrashReport, other: &CrashReport) -> Option<String> {
    if let (Some(a), Some(b)) = (&r.serialization, &other.serialization) {
        if !a.package.is_empty() && a.package.eq_ignore_ascii_case(&b.package) {
            return Some(format!("Same serialization failure on {}", a.package));
        }
    }
    if let Some(module) = r
        .faulting_module
        .as_ref()
        .filter(|m| m.contains(" + 0x") && !m.to_ascii_lowercase().starts_with("main.dll "))
    {
        if other.faulting_module.as_ref() == Some(module)
            && r.exception_code.is_some()
            && r.exception_code == other.exception_code
        {
            return Some(format!("Same exception and module offset · {module}"));
        }
    }
    if r.activity.stall.is_some() && other.activity.stall.is_some() {
        if let Some(frame) = r.call_stack_frames.iter().take(4).find(|f| {
            f.len() > 12
                && !f.contains("[possible")
                && other.call_stack_frames.iter().take(4).any(|g| g == *f)
        }) {
            return Some(format!("Stalls with the same frame · {frame}"));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn real_loader_shapes_and_state_transitions() {
        let mut a = Analysis::default();
        a.ingest("UE4SS.log","Starting Lua mod 'Old'\nUE4SS - v4.0\nStarting C++ mod 'JBM'\nMod 'SettingsMenu' has enabled.txt, starting mod.\n[SettingsMenu] v1.5.0 started (unified log)\nStarting Lua mod 'LineTraceMod'\nMod 'LineTraceMod' disabled in mods.txt.\nStarting mods (from mods.txt)\n[Runtime] 0 errors");
        assert_eq!(a.mods.len(), 3);
        assert_eq!(a.mods[0].state, "Starting");
        assert_eq!(a.mods[1].version, "1.5.0");
        assert_eq!(a.mods[1].state, "Loaded");
        assert_eq!(a.mods[2].state, "Disabled");
        a.ingest("RuneSchema.log","[RuneSchema] Plugin RSSaves: v1.4.2: initialized successfully | native plugin\n[RuneSchema] Plugin RuneSchema.RegionBridge: Mounted cooked pak level '/Game/Mods/OuterIsles/World/L_GladeArchipelago'\n[summary] quests | loaded= 20 | errors= 0");
        assert_eq!(a.mods.len(), 5);
        assert_eq!(a.mods[4].name, "Outer Isles");
        assert_eq!(a.mods[3].version, "1.4.2");
    }
    #[test]
    fn dll_identity_and_likeness_are_distinct() {
        assert_eq!(
            module_name(r"D:\Win64\ue4ss\Mods\WeaponHolster\dlls\main.dll"),
            "WeaponHolster/main.dll"
        );
        let mut r =
            crate::crash_parser::analyze_pasted_crash("Fatal error: sample".into()).unwrap();
        r.activity.loaded("WeaponHolster/main.dll", true);
        r.activity
            .ingest("UE4SS.log", "Starting Lua mod 'WeaponHolsters'");
        r.faulting_module = Some("WeaponHolster/main.dll + 0x120".into());
        finish(&mut r);
        assert_eq!(r.activity.leads[0].basis, "Fault instruction");
        assert_eq!(r.activity.leads[1].basis, "Similar name");
        r.exception_code = Some("0xC0000005".into());
        assert!(related(&r, &r).is_some());
        let mut x = r.clone();
        x.faulting_module = Some("Other/main.dll + 0x120".into());
        assert!(related(&r, &x).is_none())
    }
}
