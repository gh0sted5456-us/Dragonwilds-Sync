//! Author-grade mod packager & sterilizer: inspect a tested mod directly from
//! the load order (installed folder, staged folder, or PAK family), carry over
//! licenses/attributions, strip logs/cache/editor clutter, scan for local path
//! or secret leaks, optionally clean the live folder, and write a clean release ZIP.

use crate::{mod_identity, AppError, AppResult};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

const MAX_PACKAGE_FILES: usize = 15_000;
const MAX_SCAN_TEXT_BYTES: u64 = 512 * 1024;
const MAX_EXTRA_LEGAL_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageFileEntry {
    pub relative_path: String,
    pub size_bytes: u64,
    /// "legal" | "mod_file" | "junk"
    pub category: String,
    /// Human-readable classification reason (e.g. "License · Jonesing4Space" or "Log / crash output")
    pub reason: String,
    pub include_by_default: bool,
    pub legal_kind: Option<String>,
    pub has_findings: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SterilizationFinding {
    pub relative_path: String,
    /// "local_path" | "secret"
    pub kind: String,
    /// "warning" | "high"
    pub severity: String,
    pub line: usize,
    pub summary: String,
    pub snippet: String,
    pub auto_scrubbable: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModPackageInspection {
    pub source_path: String,
    pub is_directory: bool,
    pub mod_name: String,
    pub mod_id: Option<String>,
    pub version: String,
    pub author: String,
    pub lane: String,
    pub folder_name: String,
    pub suggested_zip_name: String,
    pub suggested_output_dir: String,
    pub files: Vec<PackageFileEntry>,
    pub legal_docs: Vec<mod_identity::ModLegalDoc>,
    pub findings: Vec<SterilizationFinding>,
    pub total_files: usize,
    pub included_default_count: usize,
    pub junk_count: usize,
    pub legal_count: usize,
    pub total_bytes: u64,
    pub included_default_bytes: u64,
    pub junk_bytes: u64,
    pub skipped_symlinks: usize,
    pub existing_sync_manifest: Option<crate::sync_manifest::SyncModManifest>,
    pub detected_source_url: Option<String>,
    pub detected_provider: Option<String>,
    pub detected_project_id: Option<i64>,
    pub detected_github_repo: Option<String>,
    pub detected_requires: Vec<String>,
    pub detected_runtime_role: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtraLegalFile {
    /// Target relative filename inside the packaged mod root (e.g. "LICENSE.txt" or "ATTRIBUTIONS.txt")
    pub filename: String,
    /// Optional inline UTF-8 content. If omitted, `source_path` is read from disk.
    pub content: Option<String>,
    /// Optional disk path to copy verbatim into the archive.
    pub source_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageModRequest {
    pub source_path: String,
    pub output_zip_path: String,
    /// "mod_folder" | "loader_relative" | "flat"
    pub root_layout: String,
    pub lane: String,
    pub wrapper_folder_name: String,
    pub included_files: Vec<String>,
    #[serde(default)]
    pub extra_legal_files: Vec<ExtraLegalFile>,
    #[serde(default)]
    pub scrub_local_paths: bool,
    #[serde(default = "default_true")]
    pub normalize_timestamps: bool,
    #[serde(default)]
    pub write_sha256_sidecar: bool,
    #[serde(default)]
    pub clean_source_folder: bool,
    #[serde(default)]
    pub delete_from_source: Vec<String>,
    #[serde(default)]
    pub strip_empty_dirs_on_source: bool,
    #[serde(default)]
    pub sync_manifest: Option<crate::sync_manifest::SyncModManifest>,
    #[serde(default = "default_true")]
    pub embed_legal_docs_in_manifest: bool,
    #[serde(default = "default_true")]
    pub keep_standalone_legal_files: bool,
    #[serde(default = "default_true")]
    pub sync_requires_to_mod_json: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageModResult {
    pub output_zip_path: String,
    pub sha256: String,
    pub sha256_sidecar_path: Option<String>,
    pub zip_size_bytes: u64,
    pub uncompressed_bytes: u64,
    pub packaged_files: usize,
    pub legal_files_included: usize,
    pub files_scrubbed: usize,
    pub source_files_deleted: usize,
    pub source_dirs_removed: usize,
}

fn is_reparse_or_symlink(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    false
}

/// Normalize and validate a relative path strictly inside a mod root.
pub(crate) fn normalize_rel_path(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(AppError::Config("Invalid empty or null file path.".into()));
    }
    let mut parts = Vec::new();
    for comp in Path::new(&trimmed).components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.is_empty() || s == "." || s == ".." || s.contains(':') {
                    return Err(AppError::Config(format!(
                        "Unsafe path component in package entry: {raw}"
                    )));
                }
                parts.push(s.into_owned());
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::Config(format!(
                    "Path escapes mod folder boundary: {raw}"
                )));
            }
        }
    }
    if parts.is_empty() {
        return Err(AppError::Config(format!("Invalid relative path: {raw}")));
    }
    Ok(parts.join("/"))
}

fn sanitize_filename_segment(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.chars().take(96).collect()
    }
}

fn sanitize_zip_stem(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else if c.is_whitespace() {
                '-'
            } else {
                '_'
            }
        })
        .collect();
    let mut collapsed = String::with_capacity(cleaned.len());
    let mut prev_dash = false;
    for ch in cleaned.chars() {
        if ch == '-' {
            if !prev_dash {
                collapsed.push(ch);
            }
            prev_dash = true;
        } else {
            collapsed.push(ch);
            prev_dash = false;
        }
    }
    let trimmed = collapsed.trim_matches(|c| c == '-' || c == '_' || c == '.');
    if trimmed.is_empty() {
        "packaged-mod".to_string()
    } else {
        trimmed.chars().take(96).collect()
    }
}

/// Classify a relative file path inside a mod folder into ("legal" | "junk" | "mod_file", reason, legal_kind).
pub(crate) fn classify_package_file(rel_path: &str) -> (&'static str, String, Option<String>) {
    let norm = rel_path.replace('\\', "/");
    let segments: Vec<&str> = norm.split('/').filter(|s| !s.is_empty()).collect();
    let filename = segments.last().copied().unwrap_or("");
    let lower_name = filename.to_ascii_lowercase();

    // 1. Check ancestor directories for obvious junk/dev/vcs/cache folders first
    for dir in segments.iter().take(segments.len().saturating_sub(1)) {
        let ld = dir.to_ascii_lowercase();
        if matches!(ld.as_str(), ".git" | ".hg" | ".svn" | ".vscode" | ".idea" | ".vs") {
            return ("junk", format!("VCS / IDE folder ({dir}/)"), None);
        }
        if matches!(
            ld.as_str(),
            "__macosx" | "node_modules" | "saved" | "intermediate" | "deriveddatacache"
        ) {
            return ("junk", format!("Build / cache folder ({dir}/)"), None);
        }
        if matches!(
            ld.as_str(),
            "logs" | "crashes" | "crashreportclient" | "scratch" | "temp" | "tmp" | ".cache"
        ) {
            return ("junk", format!("Logs / scratch folder ({dir}/)"), None);
        }
        if matches!(ld.as_str(), "backup" | "backups" | "_backup" | "_old" | "old") {
            return ("junk", format!("Backup folder ({dir}/)"), None);
        }
    }

    // 2. Sync launcher metadata / cached thumbnails
    if lower_name.starts_with(".sync-")
        || matches!(
            lower_name.as_str(),
            "sync-receipt.json" | ".sync_receipt.json" | ".sync-meta.json"
        )
    {
        return ("junk", "Dragonwilds Sync cache / metadata".into(), None);
    }

    // 3. OS & VCS junk files
    if matches!(
        lower_name.as_str(),
        "thumbs.db"
            | "desktop.ini"
            | ".ds_store"
            | ".gitignore"
            | ".gitattributes"
            | ".gitmodules"
            | ".editorconfig"
    ) || lower_name.starts_with("._")
        || lower_name.starts_with("~$")
    {
        return ("junk", "OS / editor clutter".into(), None);
    }

    // 4. Local/private config & env files
    if lower_name == ".env"
        || lower_name.starts_with(".env.")
        || lower_name.ends_with(".local.json")
        || lower_name.ends_with(".local.ini")
        || lower_name.ends_with(".local.cfg")
        || matches!(
            lower_name.as_str(),
            "personal_notes.txt" | "personal_notes.md" | "notes.local.txt" | "secrets.json"
        )
    {
        return ("junk", "Local / private config".into(), None);
    }

    // 5. Log & crash output files
    let ext = Path::new(&lower_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    if matches!(
        ext,
        "log" | "dmp" | "mdmp" | "crash" | "stackdump"
    ) || lower_name.contains(".log.")
        || matches!(
            lower_name.as_str(),
            "ue4ss.log" | "debug.log" | "debug.txt" | "trace.txt" | "crash.log" | "error.log"
        )
    {
        return ("junk", "Log / crash output".into(), None);
    }

    // 6. Backup / temp / disabled / swap files
    if matches!(
        ext,
        "bak" | "old" | "orig" | "tmp" | "temp" | "swp" | "swo" | "backup" | "disabled"
    ) || lower_name.ends_with('~')
    {
        return ("junk", "Backup / temporary file".into(), None);
    }

    // 7. Compiler debug symbols & authoring source files
    if matches!(
        ext,
        "pdb" | "ilk" | "exp" | "obj" | "ipdb" | "iobj" | "tlog" | "pyc" | "pyo" | "cache"
    ) {
        return ("junk", "Build / debug artifact".into(), None);
    }
    if matches!(
        ext,
        "blend" | "blend1" | "blend2" | "psd" | "psb" | "xcf" | "spp" | "sbs" | "uproject" | "sln"
            | "vcxproj" | "suo" | "user"
    ) {
        return ("junk", "Source authoring file".into(), None);
    }

    // 8. Legal / license / attribution / credits files (carry over!)
    if let Some((kind, title)) = mod_identity::classify_legal_filename(&lower_name) {
        return ("legal", title, Some(kind.to_string()));
    }

    // 9. Standard mod file
    let role = match ext {
        "pak" | "ucas" | "utoc" | "sig" => "Unreal asset container",
        "json" | "jsonc" => "Mod data / manifest",
        "lua" => "UE4SS Lua script",
        "dll" => "Native C++ / UE4SS binary",
        "ini" | "cfg" => "Configuration",
        "png" | "jpg" | "jpeg" | "webp" | "dds" => "Image / icon asset",
        "txt" | "md" => "Documentation / text",
        _ => "Mod file",
    };
    ("mod_file", role.into(), None)
}

fn is_scannable_text_file(rel_path: &str) -> bool {
    let ext = Path::new(rel_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "txt"
            | "md"
            | "markdown"
            | "json"
            | "jsonc"
            | "ini"
            | "cfg"
            | "lua"
            | "xml"
            | "toml"
            | "yaml"
            | "yml"
            | "csv"
            | "bat"
            | "ps1"
            | "sh"
    )
}

fn local_path_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?i)(?:[A-Za-z]:(?:\\{1,2}|/)Users(?:\\{1,2}|/)[A-Za-z0-9._ -]+(?:(?:\\{1,2}|/)[^\s"'<>|;,)\]]*)?|/(?:Users|home)/[A-Za-z0-9._-]+(?:/[^\s"'<>|;,)\]]*)?|[A-Za-z]:(?:\\{1,2}|/)(?:Projects|Dev|Work|Source|Repos)(?:\\{1,2}|/)[^\s"'<>|;,)\]]*)"#,
        )
        .expect("valid local_path regex")
    })
}

fn secret_regexes() -> &'static [(&'static str, Regex)] {
    static LIST: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    LIST.get_or_init(|| {
        vec![
            (
                "Discord webhook URL",
                Regex::new(r"https?://(?:canary\.|ptb\.)?discord(?:app)?\.com/api/webhooks/[0-9]+/[A-Za-z0-9_-]+")
                    .unwrap(),
            ),
            (
                "Google / Gemini API key",
                Regex::new(r"\bAIza[0-9A-Za-z\-_]{28,}\b").unwrap(),
            ),
            (
                "OpenAI / Anthropic API key",
                Regex::new(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9\-_]{24,}\b").unwrap(),
            ),
            (
                "GitHub personal access token",
                Regex::new(r"\b(?:ghp_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{24,})\b").unwrap(),
            ),
            (
                "Slack token",
                Regex::new(r"\bxox[baprs]-[A-Za-z0-9-]{16,}\b").unwrap(),
            ),
        ]
    })
}

fn redact_snippet(line: &str) -> String {
    let trimmed = line.trim();
    if trimmed.chars().count() > 120 {
        let head: String = trimmed.chars().take(117).collect();
        format!("{head}…")
    } else {
        trimmed.to_string()
    }
}

pub(crate) fn scan_text_for_leaks(rel_path: &str, text: &str) -> Vec<SterilizationFinding> {
    let mut findings = Vec::new();
    let path_re = local_path_regex();
    let secrets = secret_regexes();
    const MAX_FINDINGS_PER_FILE: usize = 6;

    for (idx, line) in text.lines().enumerate() {
        if findings.len() >= MAX_FINDINGS_PER_FILE {
            break;
        }
        let line_no = idx + 1;

        let mut hit_secret = false;
        for (label, re) in secrets {
            if re.is_match(line) {
                findings.push(SterilizationFinding {
                    relative_path: rel_path.to_string(),
                    kind: "secret".into(),
                    severity: "high".into(),
                    line: line_no,
                    summary: format!("Possible {label} found"),
                    snippet: "[redacted secret match on this line]".into(),
                    auto_scrubbable: false,
                });
                hit_secret = true;
                break;
            }
        }
        if hit_secret {
            continue;
        }

        if let Some(m) = path_re.find(line) {
            findings.push(SterilizationFinding {
                relative_path: rel_path.to_string(),
                kind: "local_path".into(),
                severity: "warning".into(),
                line: line_no,
                summary: format!("Local filesystem path ({})", redact_snippet(m.as_str())),
                snippet: redact_snippet(line),
                auto_scrubbable: true,
            });
        }
    }
    findings
}

pub(crate) fn scrub_local_paths_in_text(text: &str) -> (String, bool) {
    let re = local_path_regex();
    if !re.is_match(text) {
        return (text.to_string(), false);
    }
    let replaced = re.replace_all(text, "<LOCAL_PATH>").into_owned();
    (replaced, true)
}

/// Discover files belonging to a mod (either a directory tree or a single PAK + its companions).
fn collect_source_files(source: &Path) -> AppResult<(bool, PathBuf, Vec<(String, PathBuf, u64)>, usize)> {
    let meta = fs::symlink_metadata(source)
        .map_err(|e| AppError::Config(format!("Cannot access mod path {}: {e}", source.display())))?;

    // Note: if the mod root itself is a directory junction (e.g. deployed profile mod),
    // follow ONLY the root to its target directory, never nested symlinks inside.
    let is_dir = source.is_dir();
    if is_dir {
        let root = fs::canonicalize(source).unwrap_or_else(|_| source.to_path_buf());
        let mut out = Vec::new();
        let mut skipped_symlinks = 0usize;

        for entry in walkdir::WalkDir::new(&root)
            .follow_links(false)
            .follow_root_links(false)
        {
            let entry = entry.map_err(|e| AppError::Other(e.to_string()))?;
            if entry.depth() == 0 {
                continue;
            }
            let Ok(md) = fs::symlink_metadata(entry.path()) else {
                continue;
            };
            if is_reparse_or_symlink(&md) {
                skipped_symlinks += 1;
                continue;
            }
            if !md.is_file() {
                continue;
            }
            if out.len() >= MAX_PACKAGE_FILES {
                return Err(AppError::Config(format!(
                    "Mod folder exceeds the {MAX_PACKAGE_FILES} file packaging safety limit."
                )));
            }
            let rel = entry
                .path()
                .strip_prefix(&root)
                .map_err(|_| AppError::Other("Failed to compute relative mod file path.".into()))?;
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            out.push((rel_str, entry.path().to_path_buf(), md.len()));
        }
        out.sort_by(|a, b| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()));
        return Ok((true, root, out, skipped_symlinks));
    }

    if !meta.is_file() {
        return Err(AppError::Config(format!(
            "Mod path is neither a folder nor a file: {}",
            source.display()
        )));
    }

    let parent = source
        .parent()
        .ok_or_else(|| AppError::Config("Mod file has no parent directory.".into()))?;
    let parent_canon = fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf());
    let file_name = source
        .file_name()
        .ok_or_else(|| AppError::Config("Invalid mod filename.".into()))?
        .to_string_lossy()
        .to_string();

    // Strip optional .disabled suffix, then get stem for PAK companion discovery (.pak/.utoc/.ucas/.sig)
    let stripped = file_name
        .strip_suffix(".disabled")
        .unwrap_or(&file_name);
    let stem = Path::new(stripped)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(stripped)
        .to_ascii_lowercase();

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Ok(rd) = fs::read_dir(&parent_canon) {
        for entry in rd.flatten() {
            let Ok(md) = fs::symlink_metadata(entry.path()) else {
                continue;
            };
            if is_reparse_or_symlink(&md) || !md.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let lower = name.to_ascii_lowercase();
            let clean = lower.strip_suffix(".disabled").unwrap_or(&lower);
            let e_stem = Path::new(clean)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            let e_ext = Path::new(clean)
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            let is_companion = e_stem == stem
                && matches!(e_ext, "pak" | "utoc" | "ucas" | "sig" | "txt" | "md" | "json");
            let is_exact = lower == file_name.to_ascii_lowercase();
            if (is_exact || is_companion) && seen.insert(lower) {
                out.push((name, entry.path(), md.len()));
            }
        }
    }
    if out.is_empty() {
        out.push((file_name, source.to_path_buf(), meta.len()));
    }
    out.sort_by(|a, b| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()));
    Ok((false, parent_canon, out, 0))
}

fn default_export_dir(data_dir: &Path) -> PathBuf {
    if let Some(desktop) = dirs::desktop_dir() {
        if desktop.is_dir() {
            return desktop;
        }
    }
    if let Some(downloads) = dirs::download_dir() {
        if downloads.is_dir() {
            return downloads;
        }
    }
    data_dir.join("exports")
}

pub fn inspect_mod(
    source_path: &Path,
    lane: &str,
    mod_name: &str,
    version_hint: Option<&str>,
    author_hint: Option<&str>,
    data_dir: &Path,
) -> AppResult<ModPackageInspection> {
    let (is_dir, base_root, raw_files, skipped_symlinks) = collect_source_files(source_path)?;

    let identity = if is_dir {
        mod_identity::read(&base_root)
    } else {
        None
    };
    let existing_sync_manifest = if is_dir {
        crate::sync_manifest::read_from_dir(&base_root)
    } else {
        None
    };
    let legal_docs = if is_dir {
        mod_identity::read_legal_docs(&base_root)
    } else {
        Vec::new()
    };

    let folder_name = if is_dir {
        source_path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| sanitize_filename_segment(mod_name, "Mod"))
    } else {
        let fname = source_path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let clean = fname.strip_suffix(".disabled").unwrap_or(&fname);
        Path::new(clean)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| sanitize_filename_segment(mod_name, "PakMod"))
    };

    let resolved_name = identity
        .as_ref()
        .and_then(|i| i.name.clone())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if mod_name.trim().is_empty() {
                folder_name.clone()
            } else {
                mod_name.trim().to_string()
            }
        });
    let resolved_version = identity
        .as_ref()
        .and_then(|i| i.version.clone())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            version_hint
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "1.0.0".to_string());
    let resolved_author = identity
        .as_ref()
        .and_then(|i| i.author.clone())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            author_hint
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_default();

    let mut files = Vec::with_capacity(raw_files.len());
    let mut findings = Vec::new();
    let mut total_bytes = 0u64;
    let mut included_default_bytes = 0u64;
    let mut junk_bytes = 0u64;
    let mut included_default_count = 0usize;
    let mut junk_count = 0usize;
    let mut legal_count = 0usize;

    for (rel, full_path, size) in raw_files {
        let (category, reason, legal_kind) = classify_package_file(&rel);
        let include_by_default = category != "junk";

        let mut file_has_findings = false;
        if include_by_default && size <= MAX_SCAN_TEXT_BYTES && is_scannable_text_file(&rel) {
            let mut buf = Vec::new();
            if File::open(&full_path)
                .ok()
                .and_then(|f| f.take(MAX_SCAN_TEXT_BYTES).read_to_end(&mut buf).ok())
                .is_some()
                && !buf.is_empty()
                && !buf.contains(&0)
            {
                let text = String::from_utf8_lossy(&buf);
                let found = scan_text_for_leaks(&rel, &text);
                if !found.is_empty() {
                    file_has_findings = true;
                    findings.extend(found);
                }
            }
        }

        total_bytes = total_bytes.saturating_add(size);
        if include_by_default {
            included_default_count += 1;
            included_default_bytes = included_default_bytes.saturating_add(size);
        } else {
            junk_count += 1;
            junk_bytes = junk_bytes.saturating_add(size);
        }
        if category == "legal" {
            legal_count += 1;
        }

        files.push(PackageFileEntry {
            relative_path: rel,
            size_bytes: size,
            category: category.to_string(),
            reason,
            include_by_default,
            legal_kind,
            has_findings: file_has_findings,
        });
    }

    let stem = sanitize_zip_stem(&folder_name);
    let ver_clean = sanitize_zip_stem(&resolved_version);
    let suggested_zip_name = if ver_clean.is_empty() || ver_clean == "packaged-mod" {
        format!("{stem}.zip")
    } else if ver_clean.starts_with('v') || ver_clean.starts_with('V') {
        format!("{stem}-{ver_clean}.zip")
    } else {
        format!("{stem}-v{ver_clean}.zip")
    };

    let detected_source_url = identity.as_ref().and_then(|i| i.project_url.clone());
    let detected_provider = identity.as_ref().and_then(|i| i.provider.clone());
    let detected_project_id = identity.as_ref().and_then(|i| i.project_id);
    let detected_github_repo = identity.as_ref().and_then(|i| i.github_repo.clone());
    let detected_requires = identity
        .as_ref()
        .map(|i| i.requires.clone())
        .unwrap_or_default();
    let detected_runtime_role = identity.as_ref().and_then(|i| i.runtime_role.clone());

    Ok(ModPackageInspection {
        source_path: source_path.to_string_lossy().to_string(),
        is_directory: is_dir,
        mod_name: resolved_name,
        mod_id: identity.map(|i| i.mod_id),
        version: resolved_version,
        author: resolved_author,
        lane: lane.to_string(),
        folder_name,
        suggested_zip_name,
        suggested_output_dir: default_export_dir(data_dir).to_string_lossy().to_string(),
        total_files: files.len(),
        files,
        legal_docs,
        findings,
        included_default_count,
        junk_count,
        legal_count,
        total_bytes,
        included_default_bytes,
        junk_bytes,
        skipped_symlinks,
        existing_sync_manifest,
        detected_source_url,
        detected_provider,
        detected_project_id,
        detected_github_repo,
        detected_requires,
        detected_runtime_role,
    })
}

fn compute_zip_prefix(layout: &str, lane: &str, wrapper: &str, is_dir: bool) -> String {
    let safe_wrapper = sanitize_filename_segment(wrapper, "Mod");
    let lane_lower = lane.to_ascii_lowercase();
    match layout {
        "flat" => String::new(),
        "loader_relative" => {
            if lane_lower.contains("runeschema") {
                format!("RuneSchema/mods/{safe_wrapper}/")
            } else if lane_lower.contains("ue4ss") {
                format!("Mods/{safe_wrapper}/")
            } else if lane_lower.contains("pak") {
                "Paks/~mods/".to_string()
            } else if is_dir {
                format!("{safe_wrapper}/")
            } else {
                String::new()
            }
        }
        // Default: "mod_folder" — clean single top-level folder for folder mods, flat for PAKs
        _ => {
            if is_dir && !lane_lower.contains("pak") {
                format!("{safe_wrapper}/")
            } else {
                String::new()
            }
        }
    }
}

fn zip_options_for(rel_path: &str, normalize_timestamps: bool) -> zip::write::SimpleFileOptions {
    let ext = Path::new(rel_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    // Skip wasting CPU on already-compressed media / IoStore containers
    let mut opts = if matches!(
        ext.as_str(),
        "ucas" | "png" | "jpg" | "jpeg" | "webp" | "zip" | "7z" | "rar" | "ogg" | "mp3" | "mp4"
    ) {
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored)
    } else {
        zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .compression_level(Some(6))
    };

    if normalize_timestamps {
        opts = opts
            .last_modified_time(zip::DateTime::default())
            .unix_permissions(0o644);
    }
    opts
}

pub fn build_package(req: &PackageModRequest) -> AppResult<PackageModResult> {
    let source = PathBuf::from(req.source_path.trim());
    let output_zip = PathBuf::from(req.output_zip_path.trim());

    if req.output_zip_path.trim().is_empty() {
        return Err(AppError::Config("Choose an output ZIP path first.".into()));
    }
    if req.included_files.is_empty() && req.extra_legal_files.is_empty() {
        return Err(AppError::Config(
            "Select at least one file to include in the packaged archive.".into(),
        ));
    }

    let (is_dir, base_root, raw_files, _) = collect_source_files(&source)?;
    let available: std::collections::HashMap<String, PathBuf> = raw_files
        .into_iter()
        .map(|(rel, full, _)| (rel, full))
        .collect();

    // Ensure output ZIP is not inside the source directory
    let out_parent = output_zip
        .parent()
        .ok_or_else(|| AppError::Config("Output ZIP path must have a parent folder.".into()))?;
    fs::create_dir_all(out_parent)?;
    let out_parent_canon = fs::canonicalize(out_parent).unwrap_or_else(|_| out_parent.to_path_buf());
    if is_dir && out_parent_canon.starts_with(&base_root) {
        return Err(AppError::Config(
            "Save the packaged ZIP outside the mod folder so it does not package itself.".into(),
        ));
    }

    // Validate & deduplicate selected relative paths
    let mut selected = BTreeSet::new();
    for raw in &req.included_files {
        let norm = normalize_rel_path(raw)?;
        if !available.contains_key(&norm) {
            return Err(AppError::Config(format!(
                "Selected file no longer exists in mod folder: {norm}"
            )));
        }
        selected.insert(norm);
    }

    let prefix = compute_zip_prefix(&req.root_layout, &req.lane, &req.wrapper_folder_name, is_dir);

    // Atomic temp file in output directory
    let mut tmp = tempfile::Builder::new()
        .prefix(".dw-pkg-")
        .suffix(".tmp")
        .tempfile_in(out_parent)?;

    let mut packaged_files = 0usize;
    let mut legal_files_included = 0usize;
    let mut uncompressed_bytes = 0u64;
    let mut files_scrubbed = 0usize;
    let mut written_entry_names = HashSet::new();

    // Prepare unified dragonwilds-sync.json (v2) if requested
    let mut prepared_manifest: Option<crate::sync_manifest::SyncModManifest> =
        req.sync_manifest.clone();
    if let Some(ref mut manifest) = prepared_manifest {
        // Carry over any existing saveIds from an on-disk v1 or v2 dragonwilds-sync.json if not already populated
        if manifest.save_ids.is_empty() && is_dir {
            if let Ok(Some(existing_save)) = crate::save_manifest::find(&base_root, &base_root) {
                manifest.save_ids = existing_save.save_ids;
            }
        }
        if req.embed_legal_docs_in_manifest {
            let legal = manifest
                .legal
                .get_or_insert_with(crate::sync_manifest::SyncModLegal::default);
            let mut seen_docs: HashSet<String> = legal
                .documents
                .iter()
                .filter_map(|d| d.filename.as_ref().map(|f| f.to_ascii_lowercase()))
                .collect();

            // Embed selected legal files from source folder
            for rel in &selected {
                let (cat, title, kind_opt) = classify_package_file(rel);
                if cat != "legal" {
                    continue;
                }
                let fname = Path::new(rel)
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| rel.clone());
                if !seen_docs.insert(fname.to_ascii_lowercase()) {
                    continue;
                }
                if let Some(full) = available.get(rel) {
                    if let Ok(bytes) = fs::read(full) {
                        if !bytes.is_empty() && !bytes.contains(&0) && bytes.len() <= 64 * 1024 {
                            let content = String::from_utf8_lossy(&bytes)
                                .trim_start_matches('\u{feff}')
                                .replace("\r\n", "\n")
                                .trim()
                                .to_string();
                            if !content.is_empty() {
                                legal.documents.push(crate::sync_manifest::SyncModDocument {
                                    kind: kind_opt.unwrap_or_else(|| "license".into()),
                                    title,
                                    filename: Some(fname),
                                    content,
                                });
                            }
                        }
                    }
                }
            }

            // Embed extra attached legal files too
            for extra in &req.extra_legal_files {
                let Ok(norm_name) = normalize_rel_path(&extra.filename) else {
                    continue;
                };
                let fname = Path::new(&norm_name)
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or(norm_name.clone());
                if !seen_docs.insert(fname.to_ascii_lowercase()) {
                    continue;
                }
                let content_opt = if let Some(ref c) = extra.content {
                    Some(c.clone())
                } else if let Some(ref src) = extra.source_path {
                    fs::read_to_string(src.trim()).ok()
                } else {
                    None
                };
                if let Some(raw_text) = content_opt {
                    let clean = raw_text
                        .trim_start_matches('\u{feff}')
                        .replace("\r\n", "\n")
                        .trim()
                        .to_string();
                    if !clean.is_empty() {
                        let (_, title, kind_opt) = classify_package_file(&fname);
                        legal.documents.push(crate::sync_manifest::SyncModDocument {
                            kind: kind_opt.unwrap_or_else(|| "license".into()),
                            title: if title == "Mod file" {
                                fname.clone()
                            } else {
                                title
                            },
                            filename: Some(fname),
                            content: clean,
                        });
                    }
                }
            }
        }
    }
    let writing_manifest = prepared_manifest.is_some();
    let keep_standalone_legal = !writing_manifest || req.keep_standalone_legal_files;
    let required_mod_ids: Vec<String> = if req.sync_requires_to_mod_json {
        prepared_manifest
            .as_ref()
            .map(|m| {
                m.requires
                    .iter()
                    .filter(|r| !r.optional)
                    .filter_map(|r| r.id.as_deref().map(str::trim).filter(|s| !s.is_empty()))
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    {
        let mut zw = zip::ZipWriter::new(tmp.as_file_mut());

        for rel in &selected {
            // If we are generating a unified dragonwilds-sync.json, replace any stale root copy
            if writing_manifest && rel.eq_ignore_ascii_case(crate::sync_manifest::FILE) {
                continue;
            }
            let full = &available[rel];
            let md = fs::symlink_metadata(full)?;
            if is_reparse_or_symlink(&md) || !md.is_file() {
                continue;
            }
            let (cat, _, _) = classify_package_file(rel);
            if cat == "legal" {
                if !keep_standalone_legal {
                    continue;
                }
                legal_files_included += 1;
            }

            let entry_name = format!("{prefix}{rel}");
            if !written_entry_names.insert(entry_name.to_ascii_lowercase()) {
                continue;
            }
            let opts = zip_options_for(rel, req.normalize_timestamps);
            zw.start_file(&entry_name, opts)
                .map_err(|e| AppError::Archive(format!("Failed writing ZIP entry {entry_name}: {e}")))?;

            // Merge non-optional required IDs cleanly into root mod.json's `requires` array when packaging
            if !required_mod_ids.is_empty() && rel.eq_ignore_ascii_case("mod.json") && md.len() <= MAX_SCAN_TEXT_BYTES {
                let bytes = fs::read(full)?;
                if !bytes.contains(&0) {
                    if let Ok(raw_text) = std::str::from_utf8(&bytes) {
                        let base_text = if req.scrub_local_paths {
                            let (scrubbed, changed) = scrub_local_paths_in_text(raw_text);
                            if changed {
                                files_scrubbed += 1;
                            }
                            scrubbed
                        } else {
                            raw_text.to_string()
                        };
                        let trimmed_bom = base_text.trim_start_matches('\u{feff}');
                        if let Ok(mut json_val) = serde_json::from_str::<serde_json::Value>(trimmed_bom) {
                            if let Some(obj) = json_val.as_object_mut() {
                                let mut existing: Vec<String> = obj
                                    .get("requires")
                                    .and_then(|v| v.as_array())
                                    .map(|arr| {
                                        arr.iter()
                                            .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string))
                                            .collect()
                                    })
                                    .unwrap_or_default();
                                for req_id in &required_mod_ids {
                                    if !existing.iter().any(|e| e.eq_ignore_ascii_case(req_id)) {
                                        existing.push(req_id.clone());
                                    }
                                }
                                obj.insert("requires".into(), serde_json::json!(existing));
                                if let Ok(mut pretty) = serde_json::to_string_pretty(&json_val) {
                                    pretty.push('\n');
                                    let out_bytes = pretty.as_bytes();
                                    zw.write_all(out_bytes)?;
                                    uncompressed_bytes = uncompressed_bytes.saturating_add(out_bytes.len() as u64);
                                    packaged_files += 1;
                                    continue;
                                }
                            }
                        }
                    }
                }
            }

            if req.scrub_local_paths && md.len() <= MAX_SCAN_TEXT_BYTES && is_scannable_text_file(rel)
            {
                let bytes = fs::read(full)?;
                if !bytes.contains(&0) {
                    if let Ok(text) = std::str::from_utf8(&bytes) {
                        let (scrubbed, changed) = scrub_local_paths_in_text(text);
                        if changed {
                            files_scrubbed += 1;
                        }
                        let out_bytes = scrubbed.as_bytes();
                        zw.write_all(out_bytes)?;
                        uncompressed_bytes = uncompressed_bytes.saturating_add(out_bytes.len() as u64);
                        packaged_files += 1;
                        continue;
                    }
                }
                zw.write_all(&bytes)?;
                uncompressed_bytes = uncompressed_bytes.saturating_add(bytes.len() as u64);
            } else {
                let mut f = File::open(full)?;
                let copied = std::io::copy(&mut f, &mut zw)?;
                uncompressed_bytes = uncompressed_bytes.saturating_add(copied);
            }
            packaged_files += 1;
        }

        // Write any extra carried-over or newly attached license/attribution files
        if keep_standalone_legal {
            for extra in &req.extra_legal_files {
                let norm_name = normalize_rel_path(&extra.filename)?;
                let entry_name = format!("{prefix}{norm_name}");
                if !written_entry_names.insert(entry_name.to_ascii_lowercase()) {
                    continue;
                }
                let bytes = if let Some(ref content) = extra.content {
                    if content.len() > MAX_EXTRA_LEGAL_BYTES {
                        return Err(AppError::Config(format!(
                            "Attached legal file {norm_name} exceeds 512 KiB limit."
                        )));
                    }
                    content.as_bytes().to_vec()
                } else if let Some(ref src) = extra.source_path {
                    let p = Path::new(src.trim());
                    let md = fs::symlink_metadata(p).map_err(|e| {
                        AppError::Config(format!("Cannot read attached license file {src}: {e}"))
                    })?;
                    if is_reparse_or_symlink(&md) || !md.is_file() {
                        return Err(AppError::Config(format!(
                            "Attached license file is not a regular file: {src}"
                        )));
                    }
                    if md.len() > MAX_EXTRA_LEGAL_BYTES as u64 {
                        return Err(AppError::Config(format!(
                            "Attached license file {norm_name} exceeds 512 KiB limit."
                        )));
                    }
                    fs::read(p)?
                } else {
                    continue;
                };

                let opts = zip_options_for(&norm_name, req.normalize_timestamps);
                zw.start_file(&entry_name, opts)
                    .map_err(|e| AppError::Archive(format!("Failed writing legal entry {entry_name}: {e}")))?;
                zw.write_all(&bytes)?;
                uncompressed_bytes = uncompressed_bytes.saturating_add(bytes.len() as u64);
                packaged_files += 1;
                legal_files_included += 1;
            }
        }

        // Write unified dragonwilds-sync.json (plain UTF-8 JSON — zero nested archives, Nexus-safe)
        if let Some(ref manifest) = prepared_manifest {
            let json = crate::sync_manifest::to_pretty_json(manifest)?;
            let entry_name = format!("{prefix}{}", crate::sync_manifest::FILE);
            if written_entry_names.insert(entry_name.to_ascii_lowercase()) {
                let opts = zip_options_for(crate::sync_manifest::FILE, req.normalize_timestamps);
                zw.start_file(&entry_name, opts).map_err(|e| {
                    AppError::Archive(format!("Failed writing unified manifest {entry_name}: {e}"))
                })?;
                zw.write_all(json.as_bytes())?;
                uncompressed_bytes = uncompressed_bytes.saturating_add(json.len() as u64);
                packaged_files += 1;
                if manifest
                    .legal
                    .as_ref()
                    .is_some_and(|l| !l.documents.is_empty() || l.permissions.is_some())
                {
                    legal_files_included = legal_files_included.max(1);
                }
            }
        }

        zw.finish()
            .map_err(|e| AppError::Archive(format!("Failed finalizing ZIP archive: {e}")))?;
    }

    tmp.as_file().sync_all()?;
    tmp.persist(&output_zip)
        .map_err(|e| AppError::Io(e.error))?;

    // Compute SHA-256 of the final ZIP
    let zip_size_bytes = fs::metadata(&output_zip)?.len();
    let mut hasher = Sha256::new();
    let mut zf = File::open(&output_zip)?;
    std::io::copy(&mut zf, &mut hasher)?;
    let sha256 = hex::encode(hasher.finalize());

    let sha256_sidecar_path = if req.write_sha256_sidecar {
        let zip_name = output_zip
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "mod.zip".to_string());
        let sidecar = PathBuf::from(format!("{}.sha256", output_zip.display()));
        fs::write(&sidecar, format!("{sha256}  {zip_name}\n"))?;
        Some(sidecar.to_string_lossy().to_string())
    } else {
        None
    };

    // Optional live-folder sterilization: delete ONLY explicitly requested files strictly inside base_root
    let mut source_files_deleted = 0usize;
    let mut source_dirs_removed = 0usize;
    if req.clean_source_folder && !req.delete_from_source.is_empty() {
        let mut touched_dirs: BTreeSet<PathBuf> = BTreeSet::new();
        for raw_del in &req.delete_from_source {
            let norm = normalize_rel_path(raw_del)?;
            // Never delete a file that was simultaneously selected for packaging
            if selected.contains(&norm) {
                continue;
            }
            let Some(target) = available.get(&norm) else {
                continue;
            };
            // Verify strict containment within base_root and never follow symlinks
            if !target.starts_with(&base_root) {
                continue;
            }
            let Ok(md) = fs::symlink_metadata(target) else {
                continue;
            };
            if is_reparse_or_symlink(&md) || !md.is_file() {
                continue;
            }
            if fs::remove_file(target).is_ok() {
                source_files_deleted += 1;
                if let Some(parent) = target.parent() {
                    if parent != base_root && parent.starts_with(&base_root) {
                        touched_dirs.insert(parent.to_path_buf());
                    }
                }
            }
        }

        if is_dir && req.strip_empty_dirs_on_source {
            // Walk deepest directories first to prune empty junk folders
            let mut candidates: Vec<PathBuf> = touched_dirs.into_iter().collect();
            candidates.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
            for mut dir in candidates {
                while dir != base_root && dir.starts_with(&base_root) {
                    let is_empty = fs::read_dir(&dir)
                        .map(|mut rd| rd.next().is_none())
                        .unwrap_or(false);
                    if !is_empty {
                        break;
                    }
                    if fs::remove_dir(&dir).is_ok() {
                        source_dirs_removed += 1;
                        match dir.parent() {
                            Some(p) => dir = p.to_path_buf(),
                            None => break,
                        }
                    } else {
                        break;
                    }
                }
            }
        }
    }

    Ok(PackageModResult {
        output_zip_path: output_zip.to_string_lossy().to_string(),
        sha256,
        sha256_sidecar_path,
        zip_size_bytes,
        uncompressed_bytes,
        packaged_files,
        legal_files_included,
        files_scrubbed,
        source_files_deleted,
        source_dirs_removed,
    })
}

#[tauri::command]
pub async fn inspect_mod_for_package(
    state: tauri::State<'_, crate::AppState>,
    source_path: String,
    lane: String,
    mod_name: String,
    version: Option<String>,
    author: Option<String>,
) -> AppResult<ModPackageInspection> {
    let data_dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        inspect_mod(
            Path::new(source_path.trim()),
            &lane,
            &mod_name,
            version.as_deref(),
            author.as_deref(),
            &data_dir,
        )
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn package_mod_archive(request: PackageModRequest) -> AppResult<PackageModResult> {
    tokio::task::spawn_blocking(move || build_package(&request))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_legal_mod_and_junk_files_correctly() {
        assert_eq!(classify_package_file("license-jonesing4space.txt").0, "legal");
        assert_eq!(classify_package_file("CREDITS.md").0, "legal");
        assert_eq!(classify_package_file("THIRD_PARTY_NOTICES.txt").0, "legal");

        assert_eq!(classify_package_file("mod.json").0, "mod_file");
        assert_eq!(classify_package_file("paks/MyMod_P.pak").0, "mod_file");
        assert_eq!(classify_package_file("Scripts/main.lua").0, "mod_file");
        assert_eq!(classify_package_file("enabled.txt").0, "mod_file");

        assert_eq!(classify_package_file(".sync-thumb.png").0, "junk");
        assert_eq!(classify_package_file(".sync-thumb.url").0, "junk");
        assert_eq!(classify_package_file("logs/debug.log").0, "junk");
        assert_eq!(classify_package_file("UE4SS.log").0, "junk");
        assert_eq!(classify_package_file("Thumbs.db").0, "junk");
        assert_eq!(classify_package_file(".git/config").0, "junk");
        assert_eq!(classify_package_file("assets/chair.blend1").0, "junk");
        assert_eq!(classify_package_file("mod.json.bak").0, "junk");
        assert_eq!(classify_package_file(".env.local").0, "junk");
    }

    #[test]
    fn detects_and_scrubs_local_paths_and_flags_secrets() {
        let sample = "path = C:\\Users\\Jonesy\\Projects\\MyMod\\test.json\nwebhook = https://discord.com/api/webhooks/123456789/abcdefGHIJK_12345\nok = 42\n";
        let findings = scan_text_for_leaks("config.ini", sample);
        assert_eq!(findings.len(), 2);
        assert_eq!(findings[0].kind, "local_path");
        assert!(findings[0].auto_scrubbable);
        assert_eq!(findings[1].kind, "secret");
        assert_eq!(findings[1].severity, "high");

        let (scrubbed, changed) = scrub_local_paths_in_text("dir = C:\\Users\\Alice\\Documents\\save.json");
        assert!(changed);
        assert!(!scrubbed.contains("Alice"));
        assert!(scrubbed.contains("<LOCAL_PATH>"));
    }

    #[test]
    fn packages_sterilized_mod_carries_licenses_and_cleans_junk() {
        let tmp = tempfile::tempdir().unwrap();
        let mod_dir = tmp.path().join("MyCoolMod");
        fs::create_dir_all(mod_dir.join("logs")).unwrap();
        fs::create_dir_all(mod_dir.join("paks")).unwrap();

        fs::write(
            mod_dir.join("mod.json"),
            r#"{"id":"MyCoolMod","name":"My Cool Mod","version":"1.2.0","author":"Jonesy","note":"C:\\Users\\Jonesy\\dev"}"#,
        )
        .unwrap();
        fs::write(mod_dir.join("license-jonesing4space.txt"), "All rights reserved.").unwrap();
        fs::write(mod_dir.join("paks/MyCoolMod_P.pak"), b"FAKEPAK").unwrap();
        fs::write(mod_dir.join("logs/run.log"), "noisy debug log").unwrap();
        fs::write(mod_dir.join(".sync-thumb.url"), "https://example.com/img.png").unwrap();

        let insp = inspect_mod(
            &mod_dir,
            "RuneSchema",
            "My Cool Mod",
            Some("1.2.0"),
            Some("Jonesy"),
            tmp.path(),
        )
        .unwrap();

        assert_eq!(insp.total_files, 5);
        assert_eq!(insp.legal_count, 1);
        assert_eq!(insp.junk_count, 2);
        assert_eq!(insp.included_default_count, 3);
        assert_eq!(insp.findings.len(), 1);
        assert_eq!(insp.findings[0].kind, "local_path");

        let out_zip = tmp.path().join("out").join(&insp.suggested_zip_name);
        let included: Vec<String> = insp
            .files
            .iter()
            .filter(|f| f.include_by_default)
            .map(|f| f.relative_path.clone())
            .collect();
        let junk: Vec<String> = insp
            .files
            .iter()
            .filter(|f| !f.include_by_default)
            .map(|f| f.relative_path.clone())
            .collect();

        let res = build_package(&PackageModRequest {
            source_path: mod_dir.to_string_lossy().to_string(),
            output_zip_path: out_zip.to_string_lossy().to_string(),
            root_layout: "mod_folder".into(),
            lane: "RuneSchema".into(),
            wrapper_folder_name: "MyCoolMod".into(),
            included_files: included,
            extra_legal_files: vec![ExtraLegalFile {
                filename: "ATTRIBUTIONS.txt".into(),
                content: Some("Thanks to the community.".into()),
                source_path: None,
            }],
            scrub_local_paths: true,
            normalize_timestamps: true,
            write_sha256_sidecar: true,
            clean_source_folder: true,
            delete_from_source: junk,
            strip_empty_dirs_on_source: true,
            sync_manifest: None,
            embed_legal_docs_in_manifest: true,
            keep_standalone_legal_files: true,
            sync_requires_to_mod_json: true,
        })
        .unwrap();

        assert_eq!(res.packaged_files, 4);
        assert_eq!(res.legal_files_included, 2);
        assert_eq!(res.files_scrubbed, 1);
        assert_eq!(res.source_files_deleted, 2);
        assert_eq!(res.source_dirs_removed, 1);
        assert!(res.sha256_sidecar_path.is_some());
        assert!(!mod_dir.join("logs").exists());
        assert!(!mod_dir.join(".sync-thumb.url").exists());
        assert!(mod_dir.join("license-jonesing4space.txt").exists());

        // Verify ZIP contents and scrubbed local path
        let mut archive = zip::ZipArchive::new(File::open(&out_zip).unwrap()).unwrap();
        assert_eq!(archive.len(), 4);
        let mut mod_json_text = String::new();
        archive
            .by_name("MyCoolMod/mod.json")
            .unwrap()
            .read_to_string(&mut mod_json_text)
            .unwrap();
        assert!(mod_json_text.contains("<LOCAL_PATH>"));
        assert!(!mod_json_text.contains("Users\\Jonesy"));
        assert!(archive.by_name("MyCoolMod/license-jonesing4space.txt").is_ok());
        assert!(archive.by_name("MyCoolMod/ATTRIBUTIONS.txt").is_ok());
    }

    #[test]
    fn packages_unified_sync_manifest_with_permissions_exceptions_and_embedded_legal() {
        let tmp = tempfile::tempdir().unwrap();
        let mod_dir = tmp.path().join("UnifiedKit");
        fs::create_dir_all(mod_dir.join("paks")).unwrap();
        fs::write(mod_dir.join("mod.json"), r#"{"id":"UnifiedKit","name":"Unified Kit","version":"2.0.0","author":"Jonesing4Space"}"#).unwrap();
        fs::write(mod_dir.join("license-jonesing4space.txt"), "All rights reserved by Jonesing4Space.").unwrap();
        fs::write(mod_dir.join("paks/UnifiedKit_P.pak"), b"FAKEPAK").unwrap();

        let out_zip = tmp.path().join("UnifiedKit-v2.0.0.zip");
        let manifest = crate::sync_manifest::SyncModManifest {
            editor: None,
            schema: crate::sync_manifest::SCHEMA_V2.into(),
            mod_meta: crate::sync_manifest::SyncModMeta {
                id: "UnifiedKit".into(),
                name: Some("Unified Kit".into()),
                version: Some("2.0.0".into()),
                author: Some("Jonesing4Space".into()),
                ..Default::default()
            },
            source: Some(crate::sync_manifest::SyncModSource {
                provider: Some("nexus".into()),
                project_id: Some(777),
                project_url: Some("https://www.nexusmods.com/runescapedragonwilds/mods/777".into()),
                ..Default::default()
            }),
            requires: vec![crate::sync_manifest::SyncModRequirement {
                id: Some("JonesysBuildingCore".into()),
                name: "Building Essentials".into(),
                ..Default::default()
            }],
            legal: Some(crate::sync_manifest::SyncModLegal {
                license_preset: Some("jonesing4space".into()),
                spdx: Some("Custom".into()),
                license_name: Some("Jonesing4Space License".into()),
                permissions: Some(crate::sync_manifest::SyncModPermissions::default()),
                sharing_exceptions: vec!["Private co-op servers via Sync Host Share".into()],
                ..Default::default()
            }),
            save_ids: Default::default(),
        };

        // Package with standalone legal consolidated inside dragonwilds-sync.json
        let res = build_package(&PackageModRequest {
            source_path: mod_dir.to_string_lossy().to_string(),
            output_zip_path: out_zip.to_string_lossy().to_string(),
            root_layout: "mod_folder".into(),
            lane: "RuneSchema".into(),
            wrapper_folder_name: "UnifiedKit".into(),
            included_files: vec![
                "mod.json".into(),
                "license-jonesing4space.txt".into(),
                "paks/UnifiedKit_P.pak".into(),
            ],
            extra_legal_files: vec![],
            scrub_local_paths: true,
            normalize_timestamps: true,
            write_sha256_sidecar: false,
            clean_source_folder: false,
            delete_from_source: vec![],
            strip_empty_dirs_on_source: false,
            sync_manifest: Some(manifest),
            embed_legal_docs_in_manifest: true,
            keep_standalone_legal_files: false,
            sync_requires_to_mod_json: true,
        })
        .unwrap();

        assert_eq!(res.packaged_files, 3); // mod.json, paks/UnifiedKit_P.pak, dragonwilds-sync.json

        // Extract and verify Sync reads identity, permissions, sharing exceptions, and embedded legal docs back!
        let extracted = tmp.path().join("extracted");
        crate::archive::extract_archive_to_dir(&out_zip, &extracted).unwrap();
        let installed_root = extracted.join("UnifiedKit");
        assert!(installed_root.join("dragonwilds-sync.json").is_file());
        assert!(!installed_root.join("license-jonesing4space.txt").exists());

        let read_back = crate::sync_manifest::read_from_dir(&installed_root).unwrap();
        assert_eq!(read_back.mod_meta.id, "UnifiedKit");
        assert_eq!(read_back.legal.as_ref().unwrap().sharing_exceptions.len(), 1);
        assert_eq!(read_back.legal.as_ref().unwrap().documents.len(), 1);

        let ident = crate::mod_identity::read(&installed_root).unwrap();
        assert_eq!(ident.mod_id, "UnifiedKit");
        assert_eq!(ident.project_id, Some(777));
        assert_eq!(ident.requires, vec!["JonesysBuildingCore"]);

        // Verify packaged mod.json also got required IDs merged cleanly
        let packaged_mod_json: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(installed_root.join("mod.json")).unwrap())
                .unwrap();
        let mod_reqs: Vec<&str> = packaged_mod_json["requires"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(mod_reqs.contains(&"JonesysBuildingCore"));

        let docs = crate::mod_identity::read_legal_docs(&installed_root);
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0].filename, "license-jonesing4space.txt");
    }
}
