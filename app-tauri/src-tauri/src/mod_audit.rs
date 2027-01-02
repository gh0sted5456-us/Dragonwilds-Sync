//! Forensic Mod Audit & Similarity Comparison engine.
//!
//! Compares two mod sources (folders, ZIP/7z/RAR archives, or loose PAK/UTOC/UCAS triplets)
//! across exact/renamed SHA-256 file hashes, Unreal Blueprints & package paths, RuneSchema /
//! dragonwilds-sync.json save records, sampled binary container payloads, normalized script
//! shingles, and stripped licenses / leftover author watermarks.
//! Never executes any mod code.

use crate::{
    archive, mod_author, mod_identity, save_manifest, AppError, AppResult,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    sync::LazyLock,
};
use walkdir::WalkDir;

const MAX_FILES_PER_SIDE: usize = 20_000;
const MAX_BINARY_SCAN_BYTES: usize = 48 * 1024 * 1024;
const MAX_TEXT_SCAN_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditSideSummary {
    pub label: String,
    pub source_path: String,
    pub source_kind: String, // "folder" | "archive" | "pak"
    pub mod_id: Option<String>,
    pub display_name: Option<String>,
    pub author: Option<String>,
    pub version: Option<String>,
    pub total_files: usize,
    pub total_bytes: u64,
    pub overall_sha256: String,
    pub pak_count: usize,
    pub blueprint_count: usize,
    pub unreal_asset_count: usize,
    pub save_record_count: usize,
    pub script_count: usize,
    pub license_files: Vec<String>,
    pub content_roots: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditFileMatch {
    pub left_path: String,
    pub right_path: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub renamed: bool,
    pub category: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditSaveRecordMatch {
    pub kind: String,
    pub record_id: String,
    pub exact_payload_match: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditBlueprintMatch {
    pub symbol: String,
    pub kind: String, // "Blueprint" | "DataAsset" | "DataTable" | "PackagePath"
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditScriptMatch {
    pub left_path: String,
    pub right_path: String,
    pub similarity_pct: u8,
    pub shared_shingles: usize,
    pub exact_normalized: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditCategoryScore {
    pub id: String,
    pub label: String,
    pub applicable: bool,
    pub similarity_pct: u8,
    pub containment_pct: u8,
    pub jaccard_pct: u8,
    pub matched_count: usize,
    pub left_count: usize,
    pub right_count: usize,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditRedFlag {
    pub severity: String, // "critical" | "high" | "medium"
    pub code: String,
    pub title: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditLicenseComparison {
    pub left_licenses: Vec<String>,
    pub right_licenses: Vec<String>,
    pub missing_from_left: Vec<String>,
    pub identical_licenses: Vec<String>,
    pub modified_licenses: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModAuditReport {
    pub audited_at: String,
    pub left: AuditSideSummary,
    pub right: AuditSideSummary,
    pub similarity_score: u8,
    pub containment_score: u8,
    pub jaccard_score: u8,
    pub verdict_tier: String, // "none" | "low" | "moderate" | "high" | "very_high" | "critical"
    pub verdict_label: String,
    pub verdict_summary: String,
    pub categories: Vec<AuditCategoryScore>,
    pub red_flags: Vec<AuditRedFlag>,
    pub exact_file_matches: Vec<AuditFileMatch>,
    pub save_record_matches: Vec<AuditSaveRecordMatch>,
    pub blueprint_matches: Vec<AuditBlueprintMatch>,
    pub script_matches: Vec<AuditScriptMatch>,
    pub binary_chunks_matched: usize,
    pub binary_chunks_left: usize,
    pub binary_chunks_right: usize,
    pub license_comparison: AuditLicenseComparison,
    pub markdown_report: String,
}

#[derive(Debug, Clone)]
struct FileEntry {
    rel_path: String,
    size_bytes: u64,
    sha256: String,
    category: String,
}

#[derive(Debug, Default)]
struct SideInventory {
    label: String,
    source_path: String,
    source_kind: String,
    mod_id: Option<String>,
    display_name: Option<String>,
    author: Option<String>,
    version: Option<String>,
    total_bytes: u64,
    files: Vec<FileEntry>,
    /// rel_path -> sha256 for license/credits/attribution files
    licenses: BTreeMap<String, String>,
    /// (kind, id_lower) -> (kind, original_id)
    save_records: BTreeMap<(String, String), String>,
    /// normalized JSON object SHA-256 hashes from RuneSchema definitions
    json_def_hashes: BTreeSet<String>,
    /// Blueprint / DA / DT class & object symbols (lowercase -> (original, kind))
    blueprints: BTreeMap<String, (String, String)>,
    /// Non-vanilla /Game/... package paths (lowercase -> original)
    unreal_paths: BTreeMap<String, String>,
    /// Mod content roots like `/Game/Mods/<Root>/`
    content_roots: BTreeSet<String>,
    /// Lowercased author/mod watermarks found inside text/binary files
    embedded_roots: BTreeSet<String>,
    /// Script files: rel_path -> (normalized_hash, 5-shingle hashes)
    scripts: BTreeMap<String, (String, HashSet<u64>)>,
    /// Sampled 64-byte binary payload shingle hashes across .pak/.ucas/.uasset
    binary_chunks: HashSet<u64>,
    pak_count: usize,
}

static GAME_PATH_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"/Game/[A-Za-z0-9_./-]{4,180}").unwrap()
});

static BP_SYMBOL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b((?:WBP|ABP|BPI|BPL|BP|DA|DT|PDA|GA|GE|GCN)_[A-Za-z0-9_]{3,96}(?:_C)?)\b").unwrap()
});

fn is_ignored_junk(rel: &str) -> bool {
    let low = rel.to_ascii_lowercase();
    let name = low.rsplit('/').next().unwrap_or(&low);
    matches!(
        name,
        "thumbs.db" | "desktop.ini" | ".ds_store" | ".gitkeep" | "enabled.txt"
    ) || low.contains("/__macosx/")
        || low.starts_with("__macosx/")
        || name.ends_with(".log")
        || name.ends_with(".tmp")
}

fn is_license_file(rel: &str) -> bool {
    let low = rel.to_ascii_lowercase();
    let name = low.rsplit('/').next().unwrap_or(&low);
    name.starts_with("license")
        || name.starts_with("licence")
        || name.starts_with("credits")
        || name.starts_with("permissions")
        || name.starts_with("attribution")
        || name.starts_with("notice")
        || name.contains("license-")
        || name == "copying"
        || name == "copying.txt"
}

fn classify_file(rel: &str) -> &'static str {
    if is_license_file(rel) {
        return "license_doc";
    }
    let ext = Path::new(rel)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "pak" | "utoc" | "ucas" => "pak_container",
        "uasset" | "umap" | "uexp" | "ubulk" => "uasset_bp",
        "json" | "jsonc" => "json_schema",
        "lua" | "py" | "js" | "ts" | "hlsl" | "usf" | "ush" => "lua_script",
        "dll" | "exe" | "asi" | "pyd" => "dll_binary",
        "png" | "jpg" | "jpeg" | "webp" | "tga" | "dds" | "fbx" | "obj" | "glb" | "gltf" | "blend" => {
            "texture_mesh"
        }
        "ini" | "cfg" | "xml" | "toml" | "txt" | "md" => "config_doc",
        _ => "other",
    }
}

fn is_vanilla_unreal_path(path: &str) -> bool {
    let low = path.to_ascii_lowercase();
    // Skip stock Unreal engine / core Dragonwilds vanilla paths unless under /Game/Mods/
    if low.starts_with("/engine/") || low.starts_with("/script/") {
        return true;
    }
    if low.starts_with("/game/mods/") {
        return false;
    }
    // Common vanilla Dominion / Dragonwilds folders (non-mod paths)
    matches!(
        low.split('/').nth(2).unwrap_or(""),
        "core" | "art" | "audio" | "blueprints" | "characters" | "data" | "developers"
            | "effects" | "environments" | "gameplay" | "items" | "maps" | "materials"
            | "meshes" | "system" | "textures" | "ui" | "vfx" | "world"
    )
}

fn is_generic_bp_symbol(sym: &str) -> bool {
    let low = sym.to_ascii_lowercase();
    matches!(
        low.as_str(),
        "bp_player"
            | "bp_player_c"
            | "bp_character"
            | "bp_character_c"
            | "bp_gamemode"
            | "bp_gamemode_c"
            | "bp_gamestate"
            | "bp_gamestate_c"
            | "bp_playercontroller"
            | "bp_playercontroller_c"
            | "da_item"
            | "dt_items"
            | "dt_recipes"
            | "dt_buildings"
            | "bp_buildingpiece"
            | "bp_buildingpiece_c"
            | "bp_buildable"
            | "bp_buildable_c"
    )
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn normalize_code_shingles(text: &str, ext: &str) -> (String, HashSet<u64>) {
    let mut lines: Vec<String> = Vec::new();
    for raw in text.lines() {
        let mut s = raw.trim();
        if s.is_empty() {
            continue;
        }
        // Strip single-line comments
        if ext == "lua" {
            if let Some(idx) = s.find("--") {
                s = s[..idx].trim();
            }
        } else if matches!(ext, "jsonc" | "js" | "ts" | "hlsl" | "usf") {
            if let Some(idx) = s.find("//") {
                if !s[..idx].contains("http:") && !s[..idx].contains("https:") {
                    s = s[..idx].trim();
                }
            }
        } else if matches!(ext, "ini" | "cfg") && (s.starts_with(';') || s.starts_with('#')) {
            continue;
        }
        if s.is_empty() {
            continue;
        }
        let collapsed: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
        lines.push(collapsed);
    }
    let joined = lines.join("\n");
    let norm_hash = hex::encode(Sha256::digest(joined.as_bytes()));

    // Tokenize into alphanumeric + symbol tokens and build 5-token shingles
    let tokens: Vec<String> = joined
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|t| !t.is_empty())
        .map(|t| t.to_ascii_lowercase())
        .collect();

    let mut shingles = HashSet::new();
    if tokens.len() >= 5 {
        for win in tokens.windows(5) {
            let s = win.join("|");
            shingles.insert(fnv1a_64(s.as_bytes()));
            if shingles.len() >= 4000 {
                break;
            }
        }
    } else if !tokens.is_empty() {
        shingles.insert(fnv1a_64(tokens.join("|").as_bytes()));
    }
    (norm_hash, shingles)
}

fn scan_text_for_unreal_symbols(text: &str, inv: &mut SideInventory) {
    for m in GAME_PATH_RE.find_iter(text) {
        let raw = m.as_str().trim_end_matches(['.', ',', ';', '"', '\'', ')', ']']);
        if raw.len() < 8 || is_vanilla_unreal_path(raw) {
            continue;
        }
        let clean = raw.split('.').next().unwrap_or(raw);
        let low = clean.to_ascii_lowercase();
        inv.unreal_paths
            .entry(low.clone())
            .or_insert_with(|| clean.to_string());

        // Track /Game/Mods/<Root>/ root names
        let segs: Vec<&str> = clean.trim_start_matches('/').split('/').collect();
        if segs.len() >= 3 && segs[0].eq_ignore_ascii_case("game") && segs[1].eq_ignore_ascii_case("mods") {
            let root = segs[2].to_string();
            if root.len() >= 2 && !root.eq_ignore_ascii_case("buildingkit") {
                inv.content_roots.insert(root.clone());
                inv.embedded_roots.insert(root.to_ascii_lowercase());
            } else if root.eq_ignore_ascii_case("buildingkit") && segs.len() >= 4 {
                let sub = format!("BuildingKit/{}", segs[3]);
                inv.content_roots.insert(sub.clone());
                inv.embedded_roots.insert(segs[3].to_ascii_lowercase());
            }
        }
    }
    for cap in BP_SYMBOL_RE.captures_iter(text) {
        let sym = &cap[1];
        if is_generic_bp_symbol(sym) {
            continue;
        }
        let kind = if sym.starts_with("DA_") || sym.starts_with("PDA_") {
            "DataAsset"
        } else if sym.starts_with("DT_") {
            "DataTable"
        } else {
            "Blueprint"
        };
        inv.blueprints
            .entry(sym.to_ascii_lowercase())
            .or_insert_with(|| (sym.to_string(), kind.to_string()));
    }
}

/// Scans binary Unreal containers (.pak / .utoc / .ucas / .uasset / .umap / .uexp)
/// for embedded ASCII/UTF-16 Unreal paths, Blueprint class names, and sampled 64-byte
/// non-zero binary payload shingles (catches repacked/renamed assets).
fn scan_binary_unreal_file(path: &Path, inv: &mut SideInventory, budget: &mut usize) {
    if *budget == 0 {
        return;
    }
    let Ok(mut f) = File::open(path) else {
        return;
    };
    let take = (*budget).min(16 * 1024 * 1024);
    let mut buf = Vec::new();
    if f.by_ref().take(take as u64).read_to_end(&mut buf).is_err() || buf.is_empty() {
        return;
    }
    *budget = budget.saturating_sub(buf.len());

    // 1. Extract printable ASCII runs (>= 6 bytes) for /Game/... paths & BP_*/DA_*/DT_* symbols
    let mut run_start: Option<usize> = None;
    let mut ascii_blob = String::new();
    for (idx, &b) in buf.iter().enumerate() {
        let printable = (0x20..=0x7E).contains(&b);
        if printable {
            if run_start.is_none() {
                run_start = Some(idx);
            }
        } else if let Some(s) = run_start.take() {
            if idx - s >= 6 {
                let slice = &buf[s..idx];
                if slice.windows(6).any(|w| w == b"/Game/")
                    || slice.windows(3).any(|w| matches!(w, b"BP_" | b"DA_" | b"DT_" | b"WBP" | b"ABP"))
                {
                    if let Ok(str_val) = std::str::from_utf8(slice) {
                        ascii_blob.push_str(str_val);
                        ascii_blob.push('\n');
                        if ascii_blob.len() > 2 * 1024 * 1024 {
                            break;
                        }
                    }
                }
            }
        }
    }
    if let Some(s) = run_start {
        if buf.len() - s >= 6 {
            if let Ok(str_val) = std::str::from_utf8(&buf[s..]) {
                ascii_blob.push_str(str_val);
            }
        }
    }
    if !ascii_blob.is_empty() {
        scan_text_for_unreal_symbols(&ascii_blob, inv);
    }

    // 2. Sample 64-byte non-trivial binary payload blocks using content-defined sampling
    // (skip all-zero/all-FF/low-entropy padding blocks so compressed textures/meshes/uassets match even when shifted!)
    if buf.len() >= 128 && inv.binary_chunks.len() < 12_000 {
        let step = if buf.len() > 4 * 1024 * 1024 { 256 } else { 64 };
        let mut i = 0usize;
        while i + 64 <= buf.len() {
            let block = &buf[i..i + 64];
            let first = block[0];
            let uniform = block.iter().all(|&b| b == first);
            if !uniform {
                // Quick distinct-byte entropy check (ignore low-entropy padding / tables of zeros)
                let mut seen = [false; 256];
                let mut distinct = 0usize;
                for &b in block {
                    if !seen[b as usize] {
                        seen[b as usize] = true;
                        distinct += 1;
                    }
                }
                if distinct >= 24 {
                    let h = fnv1a_64(block);
                    // Content-defined selection (mask) makes sampling shift-invariant when files are repacked at different offsets!
                    if step == 64 || (h & 0x03) == 0 {
                        inv.binary_chunks.insert(h);
                        if inv.binary_chunks.len() >= 12_000 {
                            break;
                        }
                    }
                }
            }
            i += 64;
        }
    }
}

fn hash_file_full(path: &Path) -> AppResult<(String, u64)> {
    let mut f = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    let mut total = 0u64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    Ok((hex::encode(hasher.finalize()), total))
}

fn extract_json_record_ids(
    val: &serde_json::Value,
    default_kind: &str,
    out: &mut BTreeMap<(String, String), String>,
) {
    match val {
        serde_json::Value::Object(map) => {
            for (k, v) in map {
                if let Some(s) = v.as_str() {
                    let trimmed = s.trim();
                    let kl = k.to_ascii_lowercase();
                    if matches!(
                        kl.as_str(),
                        "persistenceid"
                            | "id"
                            | "rowname"
                            | "itemid"
                            | "buildingid"
                            | "recipeid"
                            | "mountid"
                            | "questid"
                            | "spellid"
                            | "skillid"
                            | "prayerid"
                            | "assetid"
                            | "internalname"
                    ) && trimmed.len() >= 3
                        && trimmed.len() <= 192
                        && save_manifest::valid_id(trimmed)
                    {
                        out.entry((default_kind.to_string(), trimmed.to_ascii_lowercase()))
                            .or_insert_with(|| trimmed.to_string());
                    }
                } else {
                    extract_json_record_ids(v, default_kind, out);
                }
            }
        }
        serde_json::Value::Array(arr) => {
            for item in arr.iter().take(500) {
                extract_json_record_ids(item, default_kind, out);
            }
        }
        _ => {}
    }
}

fn folder_record_kind(rel: &str) -> &'static str {
    let low = rel.to_ascii_lowercase();
    for seg in low.split('/') {
        match seg {
            "items" => return "Item",
            "recipes" => return "Recipe",
            "buildings" => return "Building",
            "mounts" => return "Mount",
            "quests" => return "Quest",
            "skills" => return "Skill",
            "spells" => return "Spell",
            "prayers" => return "Prayer",
            "journal" => return "Journal",
            "appearances" => return "Appearance",
            _ => {}
        }
    }
    "Definition"
}

fn canonical_json_hash(v: &serde_json::Value) -> String {
    let bytes = serde_json::to_vec(v).unwrap_or_default();
    hex::encode(Sha256::digest(&bytes))
}

fn resolve_input_dir(
    path: &Path,
) -> AppResult<(PathBuf, Option<tempfile::TempDir>, String, String)> {
    if !path.exists() {
        return Err(AppError::Config(format!(
            "Audit target does not exist: {}",
            path.display()
        )));
    }
    let label = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.display().to_string());

    if path.is_dir() {
        return Ok((path.to_path_buf(), None, "folder".into(), label));
    }

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if matches!(ext.as_str(), "zip" | "7z" | "rar") {
        let tmp = tempfile::tempdir()?;
        archive::extract_archive_to_dir(path, tmp.path())?;
        let dir = tmp.path().to_path_buf();
        return Ok((dir, Some(tmp), "archive".into(), label));
    }

    if matches!(ext.as_str(), "pak" | "utoc" | "ucas") {
        // Copy the file + matching stem siblings (.pak/.utoc/.ucas) into a tiny temp dir view
        let tmp = tempfile::tempdir()?;
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        if let Some(parent) = path.parent() {
            for sibling_ext in ["pak", "utoc", "ucas"] {
                let candidate = parent.join(format!("{stem}.{sibling_ext}"));
                if candidate.is_file() {
                    let dst = tmp.path().join(format!("{stem}.{sibling_ext}"));
                    let _ = fs::copy(&candidate, &dst);
                }
            }
        }
        if fs::read_dir(tmp.path())?.next().is_none() {
            let dst = tmp.path().join(&label);
            fs::copy(path, &dst)?;
        }
        let dir = tmp.path().to_path_buf();
        return Ok((dir, Some(tmp), "pak".into(), label));
    }

    Err(AppError::Config(
        "Choose a mod folder, archive (.zip, .7z, .rar), or PAK file (.pak/.utoc/.ucas).".into(),
    ))
}

fn inspect_side(source_path: &Path, label_override: Option<&str>) -> AppResult<SideInventory> {
    let (scan_dir, _guard, source_kind, default_label) = resolve_input_dir(source_path)?;

    let mut inv = SideInventory {
        label: label_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&default_label)
            .to_string(),
        source_path: source_path.to_string_lossy().to_string(),
        source_kind,
        ..SideInventory::default()
    };

    let mut pkg = mod_author::Package::default();
    let mut binary_budget = MAX_BINARY_SCAN_BYTES;

    for (idx, entry) in WalkDir::new(&scan_dir)
        .follow_links(false)
        .follow_root_links(false)
        .sort_by_file_name()
        .into_iter()
        .enumerate()
    {
        if idx > MAX_FILES_PER_SIDE {
            break;
        }
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_file() {
            continue;
        }
        let full = entry.path();
        let Ok(rel_path_buf) = full.strip_prefix(&scan_dir) else {
            continue;
        };
        let rel = rel_path_buf.to_string_lossy().replace('\\', "/");
        if is_ignored_junk(&rel) {
            continue;
        }

        let Ok((sha256, size_bytes)) = hash_file_full(full) else {
            continue;
        };
        inv.total_bytes += size_bytes;
        let category = classify_file(&rel).to_string();

        if category == "license_doc" {
            inv.licenses.insert(rel.clone(), sha256.clone());
        }

        let ext = full
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let file_name_low = full
            .file_name()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        // Parse mod.json metadata
        if file_name_low == "mod.json" && size_bytes <= 512 * 1024 {
            if let Ok(raw) = fs::read_to_string(full) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                    if inv.mod_id.is_none() {
                        inv.mod_id = v
                            .get("id")
                            .or_else(|| v.get("modId"))
                            .and_then(|x| x.as_str())
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty());
                    }
                    if inv.display_name.is_none() {
                        inv.display_name = v
                            .get("name")
                            .or_else(|| v.get("title"))
                            .and_then(|x| x.as_str())
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty());
                    }
                    if inv.author.is_none() {
                        inv.author = v
                            .get("author")
                            .and_then(|x| x.as_str())
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty());
                    }
                    if inv.version.is_none() {
                        inv.version = v
                            .get("version")
                            .and_then(|x| x.as_str())
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty());
                    }
                }
            }
        }

        // Parse unified dragonwilds-sync.json (v2) metadata, embedded licenses, and saveIds
        if file_name_low == "dragonwilds-sync.json" && size_bytes <= 2 * 1024 * 1024 {
            if let Ok(raw_bytes) = fs::read(full) {
                if let Ok(Some(sync_doc)) = crate::sync_manifest::parse_v2(&raw_bytes) {
                    if inv.mod_id.is_none() {
                        inv.mod_id = Some(sync_doc.mod_meta.id.clone());
                    }
                    if inv.display_name.is_none() {
                        inv.display_name = sync_doc.mod_meta.name.clone();
                    }
                    if inv.author.is_none() {
                        inv.author = sync_doc.mod_meta.author.clone();
                    }
                    if inv.version.is_none() {
                        inv.version = sync_doc.mod_meta.version.clone();
                    }
                    for (kind, ids) in &sync_doc.save_ids {
                        for id in ids {
                            inv.save_records.insert(
                                (kind.clone(), id.to_ascii_lowercase()),
                                id.clone(),
                            );
                        }
                    }
                    if let Some(ref legal) = sync_doc.legal {
                        for (doc_idx, doc) in legal.documents.iter().enumerate() {
                            let key = doc
                                .filename
                                .clone()
                                .unwrap_or_else(|| format!("sync-doc-{}-{}.txt", doc.kind, doc_idx + 1));
                            let normalized = doc.content.trim().replace("\r\n", "\n");
                            let doc_hash = hex::encode(Sha256::digest(normalized.as_bytes()));
                            inv.licenses.entry(key).or_insert(doc_hash);
                        }
                    }
                }
            }
        }

        // Parse ID.txt
        if file_name_low == "id.txt" && size_bytes <= 32 * 1024 {
            if let Ok(raw) = fs::read_to_string(full) {
                if let Some(ident) = mod_identity::parse(&raw) {
                    if inv.mod_id.is_none() {
                        inv.mod_id = Some(ident.mod_id);
                    }
                    if inv.display_name.is_none() {
                        inv.display_name = ident.name;
                    }
                    if inv.author.is_none() {
                        inv.author = ident.author;
                    }
                    if inv.version.is_none() {
                        inv.version = ident.version;
                    }
                }
            }
        }

        // Feed RuneSchema definitions & dragonwilds-sync.json into mod_author::Package
        if matches!(ext.as_str(), "json" | "jsonc" | "txt") && size_bytes <= 4 * 1024 * 1024 {
            if let Ok(f) = File::open(full) {
                let _ = pkg.add(rel_path_buf, f);
            }
        }

        // Loose JSON/JSONC schema inspection (extracts /Game/... refs, BP symbols, and definition hashes)
        if matches!(ext.as_str(), "json" | "jsonc") && size_bytes <= MAX_TEXT_SCAN_BYTES as u64 {
            if let Ok(raw) = fs::read_to_string(full) {
                scan_text_for_unreal_symbols(&raw, &mut inv);
                let stripped: String = raw
                    .trim_start_matches('\u{feff}')
                    .lines()
                    .filter(|l| !l.trim_start().starts_with("//"))
                    .collect::<Vec<_>>()
                    .join("\n");
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&stripped) {
                    let kind = folder_record_kind(&rel);
                    // Extract typed persistence & RuneSchema record IDs (skips mod.json metadata)
                    if file_name_low != "mod.json" {
                        let mut ids = BTreeSet::new();
                        save_manifest::definition_ids(&v, &mut ids);
                        for id in ids {
                            inv.save_records
                                .entry((kind.to_string(), id.to_ascii_lowercase()))
                                .or_insert(id);
                        }
                        extract_json_record_ids(&v, kind, &mut inv.save_records);
                    }
                    // Record normalized definition hashes for entries/arrays
                    if let Some(arr) = v.as_array() {
                        for item in arr.iter().take(500) {
                            if item.is_object() {
                                inv.json_def_hashes.insert(canonical_json_hash(item));
                            }
                        }
                    } else if v.is_object() {
                        inv.json_def_hashes.insert(canonical_json_hash(&v));
                    }
                }
                let (nh, sh) = normalize_code_shingles(&raw, &ext);
                inv.scripts.insert(rel.clone(), (nh, sh));
            }
        } else if matches!(ext.as_str(), "lua" | "ini" | "cfg" | "xml" | "hlsl" | "usf")
            && size_bytes <= MAX_TEXT_SCAN_BYTES as u64
        {
            if let Ok(raw) = fs::read_to_string(full) {
                scan_text_for_unreal_symbols(&raw, &mut inv);
                let (nh, sh) = normalize_code_shingles(&raw, &ext);
                inv.scripts.insert(rel.clone(), (nh, sh));
            }
        } else if matches!(ext.as_str(), "pak" | "utoc" | "ucas" | "uasset" | "umap" | "uexp") {
            if ext == "pak" {
                inv.pak_count += 1;
            }
            if matches!(ext.as_str(), "uasset" | "umap") {
                let stem = rel
                    .rsplit('/')
                    .next()
                    .unwrap_or(&rel)
                    .trim_end_matches(".uasset")
                    .trim_end_matches(".umap");
                scan_text_for_unreal_symbols(stem, &mut inv);
                let norm = format!("/{}", rel.trim_end_matches(".uasset").trim_end_matches(".umap"));
                inv.unreal_paths
                    .entry(norm.to_ascii_lowercase())
                    .or_insert(norm);
            }
            scan_binary_unreal_file(full, &mut inv, &mut binary_budget);
        }

        inv.files.push(FileEntry {
            rel_path: rel,
            size_bytes,
            sha256,
            category,
        });
    }

    // Merge save records extracted by mod_author::Package (typed kinds: Item, Building, Recipe, Mount, etc.)
    for (kind, id) in pkg.definitions {
        inv.save_records
            .insert((kind.clone(), id.to_ascii_lowercase()), id);
    }
    if let Some(decl) = pkg.declared {
        if inv.mod_id.is_none() {
            inv.mod_id = Some(decl.mod_id);
        }
        if inv.display_name.is_none() {
            inv.display_name = Some(decl.name);
        }
        if inv.version.is_none() {
            inv.version = Some(decl.version);
        }
        for (kind, ids) in decl.save_ids {
            for id in ids {
                inv.save_records
                    .insert((kind.clone(), id.to_ascii_lowercase()), id);
            }
        }
    }

    Ok(inv)
}

fn side_summary(inv: &SideInventory) -> AuditSideSummary {
    let mut h = Sha256::new();
    for f in &inv.files {
        h.update(f.rel_path.as_bytes());
        h.update(b":");
        h.update(f.sha256.as_bytes());
        h.update(b"\n");
    }
    AuditSideSummary {
        label: inv.label.clone(),
        source_path: inv.source_path.clone(),
        source_kind: inv.source_kind.clone(),
        mod_id: inv.mod_id.clone(),
        display_name: inv.display_name.clone(),
        author: inv.author.clone(),
        version: inv.version.clone(),
        total_files: inv.files.len(),
        total_bytes: inv.total_bytes,
        overall_sha256: hex::encode(h.finalize()),
        pak_count: inv.pak_count,
        blueprint_count: inv.blueprints.len(),
        unreal_asset_count: inv.unreal_paths.len(),
        save_record_count: inv.save_records.len(),
        script_count: inv.scripts.len(),
        license_files: inv.licenses.keys().cloned().collect(),
        content_roots: inv.content_roots.iter().cloned().collect(),
    }
}

fn pct(num: usize, den: usize) -> u8 {
    if den == 0 {
        return 0;
    }
    ((num as f64 / den as f64) * 100.0).round().clamp(0.0, 100.0) as u8
}

/// Blends Jaccard (overall symmetry) and Containment (subset theft detection)
/// so stealing a whole small mod into a larger pack still scores high!
fn blended_score(matched: usize, left: usize, right: usize) -> (u8, u8, u8) {
    if left == 0 || right == 0 {
        return (0, 0, 0);
    }
    let min_n = left.min(right);
    let union_n = left + right - matched.min(min_n);
    let contain = pct(matched.min(min_n), min_n);
    let jaccard = pct(matched.min(min_n), union_n);
    let blend = ((contain as f64 * 0.65) + (jaccard as f64 * 0.35))
        .round()
        .clamp(0.0, 100.0) as u8;
    (blend, contain, jaccard)
}

fn verdict_for_score(score: u8) -> (&'static str, &'static str, &'static str) {
    match score {
        0..=9 => (
            "none",
            "No Significant Overlap",
            "Independent mods with no meaningful shared files, blueprints, save records, or binary payloads.",
        ),
        10..=24 => (
            "low",
            "Low Similarity",
            "Minor shared structure or conventions. Likely independent or built on the same framework/template.",
        ),
        25..=49 => (
            "moderate",
            "Moderate Overlap",
            "Notable overlap in records, scripts, or asset paths. Review matched items to confirm whether reuse is permitted or derivative.",
        ),
        50..=74 => (
            "high",
            "High Similarity",
            "Substantial overlap across blueprints, save records, scripts, or binary payloads. Strong indicator of shared or copied content.",
        ),
        75..=89 => (
            "very_high",
            "Very High — Likely Derived / Reused Assets",
            "Extensive exact or structural matches across assets, blueprints, or save records. Verify permissions and attribution.",
        ),
        _ => (
            "critical",
            "Critical — Near-Identical / Direct Copy",
            "Near-identical files, blueprints, save records, or binary payloads detected. High likelihood of direct copy or unauthorized reupload.",
        ),
    }
}

pub fn audit_mods(
    left_path: &Path,
    right_path: &Path,
    left_label: Option<&str>,
    right_label: Option<&str>,
) -> AppResult<ModAuditReport> {
    let left_inv = inspect_side(left_path, left_label)?;
    let right_inv = inspect_side(right_path, right_label)?;

    // 1. Exact & Renamed SHA-256 File Matches (skip tiny < 16 byte files)
    let mut right_by_hash: HashMap<&str, Vec<&FileEntry>> = HashMap::new();
    for rf in &right_inv.files {
        if rf.size_bytes >= 16 {
            right_by_hash.entry(&rf.sha256).or_default().push(rf);
        }
    }
    let mut exact_file_matches: Vec<AuditFileMatch> = Vec::new();
    let mut matched_left_files = 0usize;
    let mut renamed_file_matches = 0usize;
    for lf in &left_inv.files {
        if lf.size_bytes < 16 {
            continue;
        }
        if let Some(rlist) = right_by_hash.get(lf.sha256.as_str()) {
            matched_left_files += 1;
            let exact_same = rlist
                .iter()
                .find(|rf| rf.rel_path.eq_ignore_ascii_case(&lf.rel_path))
                .copied()
                .unwrap_or(rlist[0]);
            let renamed = !exact_same.rel_path.eq_ignore_ascii_case(&lf.rel_path);
            if renamed {
                renamed_file_matches += 1;
            }
            exact_file_matches.push(AuditFileMatch {
                left_path: lf.rel_path.clone(),
                right_path: exact_same.rel_path.clone(),
                sha256: lf.sha256.clone(),
                size_bytes: lf.size_bytes,
                renamed,
                category: lf.category.clone(),
            });
        }
    }
    exact_file_matches.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    let left_nontrivial = left_inv.files.iter().filter(|f| f.size_bytes >= 16).count();
    let right_nontrivial = right_inv.files.iter().filter(|f| f.size_bytes >= 16).count();
    let (file_score, file_contain, file_jaccard) =
        blended_score(matched_left_files, left_nontrivial, right_nontrivial);

    // 2. Blueprints & Unreal Asset Package Paths
    let mut blueprint_matches: Vec<AuditBlueprintMatch> = Vec::new();
    for (sym_low, (sym, kind)) in &left_inv.blueprints {
        if right_inv.blueprints.contains_key(sym_low) {
            blueprint_matches.push(AuditBlueprintMatch {
                symbol: sym.clone(),
                kind: kind.clone(),
                source: "Unreal Symbol".into(),
            });
        }
    }
    for (path_low, orig) in &left_inv.unreal_paths {
        if right_inv.unreal_paths.contains_key(path_low) {
            blueprint_matches.push(AuditBlueprintMatch {
                symbol: orig.clone(),
                kind: "PackagePath".into(),
                source: "Unreal Asset Path".into(),
            });
        }
    }
    let bp_left_total = left_inv.blueprints.len() + left_inv.unreal_paths.len();
    let bp_right_total = right_inv.blueprints.len() + right_inv.unreal_paths.len();
    let (bp_score, bp_contain, bp_jaccard) =
        blended_score(blueprint_matches.len(), bp_left_total, bp_right_total);

    // 3. Save Records & Schema IDs
    let mut save_record_matches: Vec<AuditSaveRecordMatch> = Vec::new();
    let json_payload_overlap = left_inv
        .json_def_hashes
        .intersection(&right_inv.json_def_hashes)
        .count();
    for ((kind, id_low), orig_id) in &left_inv.save_records {
        let exact_typed = right_inv
            .save_records
            .contains_key(&(kind.clone(), id_low.clone()));
        let cross_typed = !exact_typed
            && right_inv
                .save_records
                .keys()
                .any(|(_, rid)| rid == id_low);
        if exact_typed || cross_typed {
            save_record_matches.push(AuditSaveRecordMatch {
                kind: kind.clone(),
                record_id: orig_id.clone(),
                exact_payload_match: json_payload_overlap > 0,
            });
        }
    }
    let (save_score, save_contain, save_jaccard) = blended_score(
        save_record_matches.len(),
        left_inv.save_records.len(),
        right_inv.save_records.len(),
    );

    // 4. Binary Payload Shingles (.pak / .ucas / .uasset)
    let binary_chunks_matched = left_inv
        .binary_chunks
        .intersection(&right_inv.binary_chunks)
        .count();
    let (bin_score, bin_contain, bin_jaccard) = blended_score(
        binary_chunks_matched,
        left_inv.binary_chunks.len(),
        right_inv.binary_chunks.len(),
    );

    // 5. Scripts & Data Definitions (normalized Lua/JSON/INI shingle similarity)
    let mut script_matches: Vec<AuditScriptMatch> = Vec::new();
    let mut script_sim_sum = 0f64;
    for (lpath, (lhash, lshingles)) in &left_inv.scripts {
        let mut best: Option<(&str, u8, usize, bool)> = None;
        for (rpath, (rhash, rshingles)) in &right_inv.scripts {
            if lhash == rhash {
                best = Some((rpath.as_str(), 100, lshingles.len(), true));
                break;
            }
            if lshingles.is_empty() || rshingles.is_empty() {
                continue;
            }
            let shared = lshingles.intersection(rshingles).count();
            if shared < 3 {
                continue;
            }
            let (sc, _, _) = blended_score(shared, lshingles.len(), rshingles.len());
            if sc >= 25 && best.is_none_or(|(_, bsc, _, _)| sc > bsc) {
                best = Some((rpath.as_str(), sc, shared, false));
            }
        }
        if let Some((rpath, sc, shared, exact_norm)) = best {
            script_sim_sum += sc as f64;
            script_matches.push(AuditScriptMatch {
                left_path: lpath.clone(),
                right_path: rpath.to_string(),
                similarity_pct: sc,
                shared_shingles: shared,
                exact_normalized: exact_norm,
            });
        }
    }
    script_matches.sort_by(|a, b| b.similarity_pct.cmp(&a.similarity_pct));
    let min_scripts = left_inv.scripts.len().min(right_inv.scripts.len());
    let script_score = if min_scripts > 0 {
        (script_sim_sum / min_scripts as f64).round().clamp(0.0, 100.0) as u8
    } else {
        0
    };
    let (script_blend_matched, script_contain, script_jaccard) = (
        script_matches.len(),
        pct(script_matches.len().min(min_scripts), min_scripts),
        pct(
            script_matches.len(),
            left_inv.scripts.len() + right_inv.scripts.len()
                - script_matches.len().min(min_scripts),
        ),
    );

    // 6. License & Attribution Audit
    let mut missing_from_left = Vec::new();
    let mut identical_licenses = Vec::new();
    let mut modified_licenses = Vec::new();
    for (rname, rhash) in &right_inv.licenses {
        let rbase = rname.rsplit('/').next().unwrap_or(rname).to_ascii_lowercase();
        let left_match = left_inv.licenses.iter().find(|(lname, lhash)| {
            *lhash == rhash
                || lname
                    .rsplit('/')
                    .next()
                    .unwrap_or(lname)
                    .to_ascii_lowercase()
                    == rbase
        });
        match left_match {
            Some((_, lhash)) if lhash == rhash => identical_licenses.push(rname.clone()),
            Some((lname, _)) => modified_licenses.push(format!("{lname} (differs from {rname})")),
            None => missing_from_left.push(rname.clone()),
        }
    }
    let license_comparison = AuditLicenseComparison {
        left_licenses: left_inv.licenses.keys().cloned().collect(),
        right_licenses: right_inv.licenses.keys().cloned().collect(),
        missing_from_left: missing_from_left.clone(),
        identical_licenses,
        modified_licenses: modified_licenses.clone(),
    };

    // Build weighted category breakdown
    let categories = vec![
        AuditCategoryScore {
            id: "files".into(),
            label: "Exact & Renamed Files".into(),
            applicable: left_nontrivial > 0 && right_nontrivial > 0,
            similarity_pct: file_score,
            containment_pct: file_contain,
            jaccard_pct: file_jaccard,
            matched_count: matched_left_files,
            left_count: left_nontrivial,
            right_count: right_nontrivial,
            summary: if matched_left_files == 0 {
                "No byte-identical files found.".into()
            } else if renamed_file_matches > 0 {
                format!("{matched_left_files} identical SHA-256 match(es), including {renamed_file_matches} renamed file(s).")
            } else {
                format!("{matched_left_files} byte-identical SHA-256 file match(es).")
            },
        },
        AuditCategoryScore {
            id: "blueprints".into(),
            label: "Blueprints & Unreal Assets".into(),
            applicable: bp_left_total > 0 && bp_right_total > 0,
            similarity_pct: bp_score,
            containment_pct: bp_contain,
            jaccard_pct: bp_jaccard,
            matched_count: blueprint_matches.len(),
            left_count: bp_left_total,
            right_count: bp_right_total,
            summary: if blueprint_matches.is_empty() {
                "No overlapping non-vanilla Blueprints or /Game/Mods/ asset paths.".into()
            } else {
                format!(
                    "{} overlapping Blueprint / DataAsset / Unreal package path(s).",
                    blueprint_matches.len()
                )
            },
        },
        AuditCategoryScore {
            id: "save_records".into(),
            label: "Save Records & Schema IDs".into(),
            applicable: !left_inv.save_records.is_empty() && !right_inv.save_records.is_empty(),
            similarity_pct: save_score,
            containment_pct: save_contain,
            jaccard_pct: save_jaccard,
            matched_count: save_record_matches.len(),
            left_count: left_inv.save_records.len(),
            right_count: right_inv.save_records.len(),
            summary: if save_record_matches.is_empty() {
                "No overlapping save persistence IDs.".into()
            } else {
                format!(
                    "{} overlapping save/schema ID(s) across both mods.",
                    save_record_matches.len()
                )
            },
        },
        AuditCategoryScore {
            id: "binary_payload".into(),
            label: "PAK / UCAS Binary Payloads".into(),
            applicable: !left_inv.binary_chunks.is_empty() && !right_inv.binary_chunks.is_empty(),
            similarity_pct: bin_score,
            containment_pct: bin_contain,
            jaccard_pct: bin_jaccard,
            matched_count: binary_chunks_matched,
            left_count: left_inv.binary_chunks.len(),
            right_count: right_inv.binary_chunks.len(),
            summary: if binary_chunks_matched == 0 {
                "No shared raw binary payload blocks in cooked containers.".into()
            } else {
                format!(
                    "{binary_chunks_matched} matching 64-byte payload block(s) inside cooked PAK/UCAS/UAsset containers."
                )
            },
        },
        AuditCategoryScore {
            id: "scripts".into(),
            label: "Scripts & JSON Definitions".into(),
            applicable: !left_inv.scripts.is_empty() && !right_inv.scripts.is_empty(),
            similarity_pct: script_score,
            containment_pct: script_contain,
            jaccard_pct: script_jaccard,
            matched_count: script_blend_matched,
            left_count: left_inv.scripts.len(),
            right_count: right_inv.scripts.len(),
            summary: if script_matches.is_empty() {
                "No significant normalized script or JSON overlap.".into()
            } else {
                format!(
                    "{} script/JSON file(s) matched after stripping comments and whitespace.",
                    script_matches.len()
                )
            },
        },
    ];

    // Weighted overall score across applicable categories
    let weights: [(&str, f64); 5] = [
        ("files", 0.30),
        ("blueprints", 0.26),
        ("save_records", 0.18),
        ("binary_payload", 0.16),
        ("scripts", 0.10),
    ];
    let mut w_sum = 0.0;
    let mut sim_acc = 0.0;
    let mut contain_acc = 0.0;
    let mut jaccard_acc = 0.0;
    for (id, w) in weights {
        if let Some(cat) = categories.iter().find(|c| c.id == id && c.applicable) {
            w_sum += w;
            sim_acc += cat.similarity_pct as f64 * w;
            contain_acc += cat.containment_pct as f64 * w;
            jaccard_acc += cat.jaccard_pct as f64 * w;
        }
    }
    let mut similarity_score = if w_sum > 0.0 {
        (sim_acc / w_sum).round().clamp(0.0, 100.0) as u8
    } else {
        0
    };
    let containment_score = if w_sum > 0.0 {
        (contain_acc / w_sum).round().clamp(0.0, 100.0) as u8
    } else {
        0
    };
    let jaccard_score = if w_sum > 0.0 {
        (jaccard_acc / w_sum).round().clamp(0.0, 100.0) as u8
    } else {
        0
    };

    // Floor boost if a major forensic signal is overwhelming (e.g. 90%+ identical PAK/binary payloads or 80%+ exact blueprints)
    let strong_binary_floor = if bin_contain >= 80 && binary_chunks_matched >= 20 {
        bin_score
    } else {
        0
    };
    let strong_file_floor = if file_contain >= 80 && matched_left_files >= 2 {
        file_score
    } else {
        0
    };
    let strong_bp_floor = if bp_contain >= 75 && blueprint_matches.len() >= 3 {
        bp_score
    } else {
        0
    };
    similarity_score = similarity_score
        .max(strong_binary_floor)
        .max(strong_file_floor)
        .max(strong_bp_floor);

    // 7. Smoking-Gun Red Flags
    let mut red_flags: Vec<AuditRedFlag> = Vec::new();
    if renamed_file_matches > 0 {
        red_flags.push(AuditRedFlag {
            severity: "critical".into(),
            code: "renamed_identical_files".into(),
            title: format!("{renamed_file_matches} byte-identical file(s) with different filenames"),
            detail: "Exact SHA-256 file hashes match under renamed paths — a classic indicator of a rebranded or repacked mod.".into(),
        });
    }
    if !missing_from_left.is_empty() && similarity_score >= 25 {
        red_flags.push(AuditRedFlag {
            severity: "high".into(),
            code: "stripped_license".into(),
            title: format!("License / attribution file(s) missing from audited mod ({})", missing_from_left.len()),
            detail: format!(
                "Reference mod includes {} which is absent from the audited mod despite {}% similarity.",
                missing_from_left.join(", "),
                similarity_score
            ),
        });
    }
    if !modified_licenses.is_empty() && similarity_score >= 25 {
        red_flags.push(AuditRedFlag {
            severity: "medium".into(),
            code: "modified_license".into(),
            title: "License / attribution file differs from reference".into(),
            detail: modified_licenses.join("; "),
        });
    }
    // Check if the left mod contains the right mod's unique content root / mod ID inside its binaries while claiming a different mod ID/author
    if let Some(ref right_id) = right_inv.mod_id {
        let rid_low = right_id.to_ascii_lowercase();
        let left_diff_id = left_inv
            .mod_id
            .as_ref()
            .is_some_and(|lid| !lid.eq_ignore_ascii_case(right_id));
        if left_diff_id && left_inv.embedded_roots.contains(&rid_low) {
            red_flags.push(AuditRedFlag {
                severity: "critical".into(),
                code: "embedded_original_root".into(),
                title: format!("Original content root `/Game/Mods/{right_id}/` found inside rebranded mod"),
                detail: format!(
                    "Audited mod declares ID '{}' but still contains Unreal asset paths referencing '{}'.",
                    left_inv.mod_id.as_deref().unwrap_or("unknown"),
                    right_id
                ),
            });
        }
    }
    if save_record_matches.len() >= 3 {
        red_flags.push(AuditRedFlag {
            severity: if save_contain >= 50 { "high" } else { "medium" }.into(),
            code: "save_record_collision".into(),
            title: format!("{} identical save persistence ID(s)", save_record_matches.len()),
            detail: "Duplicate persistence IDs indicate either copied RuneSchema definitions or direct save-record collisions.".into(),
        });
    }
    if blueprint_matches.len() >= 3 && bp_contain >= 40 {
        red_flags.push(AuditRedFlag {
            severity: if bp_contain >= 70 { "critical" } else { "high" }.into(),
            code: "blueprint_overlap".into(),
            title: format!("{} matching Unreal Blueprint / Asset path(s) ({bp_contain}% containment)", blueprint_matches.len()),
            detail: "Shared non-vanilla Blueprints, DataAssets, or /Game/Mods/ paths found across both mods.".into(),
        });
    }

    let (verdict_tier, verdict_label, verdict_summary) = verdict_for_score(similarity_score);
    let left_summary = side_summary(&left_inv);
    let right_summary = side_summary(&right_inv);
    let audited_at = chrono::Utc::now().to_rfc3339();

    // Build clean Markdown forensic report suitable for Nexus/CurseForge/GitHub tickets
    let mut md = Vec::new();
    md.push("# Dragonwilds: Sync — Mod Audit Forensic Report".to_string());
    md.push(format!("Generated: {audited_at}"));
    md.push(String::new());
    md.push(format!(
        "## Overall Similarity: {similarity_score}% — {verdict_label}"
    ));
    md.push(format!(
        "- **Containment (Subset Reuse):** {containment_score}% | **Jaccard (Symmetric Overlap):** {jaccard_score}%"
    ));
    md.push(format!("- **Assessment:** {verdict_summary}"));
    md.push(String::new());
    md.push("## Compared Mods".to_string());
    md.push(format!(
        "- **Audited Mod (Left):** {} (ID: {}, Author: {}, Version: {}, Files: {}, SHA-256: `{}`)",
        left_summary.display_name.as_deref().unwrap_or(&left_summary.label),
        left_summary.mod_id.as_deref().unwrap_or("n/a"),
        left_summary.author.as_deref().unwrap_or("unknown"),
        left_summary.version.as_deref().unwrap_or("n/a"),
        left_summary.total_files,
        &left_summary.overall_sha256[..16]
    ));
    md.push(format!(
        "- **Reference Mod (Right):** {} (ID: {}, Author: {}, Version: {}, Files: {}, SHA-256: `{}`)",
        right_summary.display_name.as_deref().unwrap_or(&right_summary.label),
        right_summary.mod_id.as_deref().unwrap_or("n/a"),
        right_summary.author.as_deref().unwrap_or("unknown"),
        right_summary.version.as_deref().unwrap_or("n/a"),
        right_summary.total_files,
        &right_summary.overall_sha256[..16]
    ));
    if !red_flags.is_empty() {
        md.push(String::new());
        md.push("## Red Flags".to_string());
        for flag in &red_flags {
            md.push(format!(
                "- **[{}]** {}: {}",
                flag.severity.to_uppercase(),
                flag.title,
                flag.detail
            ));
        }
    }
    md.push(String::new());
    md.push("## Category Breakdown".to_string());
    for cat in &categories {
        if cat.applicable {
            md.push(format!(
                "- **{}:** {}% (Containment {}%, Jaccard {}%, {}/{} vs {}) — {}",
                cat.label,
                cat.similarity_pct,
                cat.containment_pct,
                cat.jaccard_pct,
                cat.matched_count,
                cat.left_count,
                cat.right_count,
                cat.summary
            ));
        }
    }
    if !exact_file_matches.is_empty() {
        md.push(String::new());
        md.push(format!(
            "## Exact / Renamed SHA-256 File Matches ({})",
            exact_file_matches.len()
        ));
        for f in exact_file_matches.iter().take(25) {
            let tag = if f.renamed { " [RENAMED]" } else { "" };
            md.push(format!(
                "- `{}` == `{}`{} ({} B, SHA-256 `{}`)",
                f.left_path,
                f.right_path,
                tag,
                f.size_bytes,
                &f.sha256[..16]
            ));
        }
    }
    if !blueprint_matches.is_empty() {
        md.push(String::new());
        md.push(format!(
            "## Blueprint & Unreal Asset Matches ({})",
            blueprint_matches.len()
        ));
        for bp in blueprint_matches.iter().take(30) {
            md.push(format!("- [{}] `{}`", bp.kind, bp.symbol));
        }
    }
    if !save_record_matches.is_empty() {
        md.push(String::new());
        md.push(format!(
            "## Save Record & Schema ID Matches ({})",
            save_record_matches.len()
        ));
        for sr in save_record_matches.iter().take(30) {
            md.push(format!("- [{}] `{}`", sr.kind, sr.record_id));
        }
    }
    if !script_matches.is_empty() {
        md.push(String::new());
        md.push(format!(
            "## Script & JSON Matches ({})",
            script_matches.len()
        ));
        for sc in script_matches.iter().take(20) {
            md.push(format!(
                "- `{}` ↔ `{}` ({}% similarity{})",
                sc.left_path,
                sc.right_path,
                sc.similarity_pct,
                if sc.exact_normalized {
                    ", exact normalized match"
                } else {
                    ""
                }
            ));
        }
    }

    Ok(ModAuditReport {
        audited_at,
        left: left_summary,
        right: right_summary,
        similarity_score,
        containment_score,
        jaccard_score,
        verdict_tier: verdict_tier.into(),
        verdict_label: verdict_label.into(),
        verdict_summary: verdict_summary.into(),
        categories,
        red_flags,
        exact_file_matches: exact_file_matches.into_iter().take(200).collect(),
        save_record_matches: save_record_matches.into_iter().take(250).collect(),
        blueprint_matches: blueprint_matches.into_iter().take(250).collect(),
        script_matches: script_matches.into_iter().take(100).collect(),
        binary_chunks_matched,
        binary_chunks_left: left_inv.binary_chunks.len(),
        binary_chunks_right: right_inv.binary_chunks.len(),
        license_comparison,
        markdown_report: md.join("\n"),
    })
}

#[tauri::command]
pub async fn run_mod_audit(
    left_path: String,
    right_path: String,
    left_label: Option<String>,
    right_label: Option<String>,
) -> AppResult<ModAuditReport> {
    tokio::task::spawn_blocking(move || {
        audit_mods(
            Path::new(left_path.trim()),
            Path::new(right_path.trim()),
            left_label.as_deref(),
            right_label.as_deref(),
        )
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn inspect_mod_audit_side(
    path: String,
    label: Option<String>,
) -> AppResult<AuditSideSummary> {
    tokio::task::spawn_blocking(move || {
        let inv = inspect_side(Path::new(path.trim()), label.as_deref())?;
        Ok(side_summary(&inv))
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditPublishedDoc {
    pub url: String,
    pub provider: String, // "nexus" | "curseforge" | "github" | "web"
    pub title: String,
    pub author: Option<String>,
    pub summary: String,
    pub plain_text_preview: String,
    pub word_count: usize,
    pub themes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditDesignIntentComparison {
    pub left: AuditPublishedDoc,
    pub right: AuditPublishedDoc,
    pub intent_similarity_pct: u8,
    pub keyword_similarity_pct: u8,
    pub phrase_similarity_pct: u8,
    pub shared_themes: Vec<String>,
    pub left_only_themes: Vec<String>,
    pub right_only_themes: Vec<String>,
    pub shared_keywords: Vec<String>,
    pub shared_phrases: Vec<String>,
    pub copied_sentences: Vec<String>,
    pub assessment: String,
}

fn strip_markup_to_plain(raw: &str) -> String {
    let mut s = raw
        .replace("\r\n", "\n")
        .replace("<br />", "\n")
        .replace("<br/>", "\n")
        .replace("<br>", "\n")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");
    // Strip BBCode tags like [b], [/b], [url=...], [img]...[/img]
    static BBCODE_URL_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?is)\[img\][^\[]*\[/img\]").unwrap());
    static BBCODE_TAG_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\[/?[a-z0-9_]+(?:=[^\]]*)?\]").unwrap());
    static HTML_TAG_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?s)<[^>]{1,240}>").unwrap());
    static URL_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"https?://\S+").unwrap());
    s = BBCODE_URL_RE.replace_all(&s, " ").into_owned();
    s = BBCODE_TAG_RE.replace_all(&s, " ").into_owned();
    s = HTML_TAG_RE.replace_all(&s, " ").into_owned();
    s = URL_RE.replace_all(&s, " ").into_owned();
    s
}

const STOPWORDS: &[&str] = &[
    "about", "after", "again", "against", "almost", "also", "always", "another", "around",
    "because", "before", "being", "below", "between", "both", "cannot", "could", "does", "doing",
    "down", "during", "each", "either", "every", "from", "have", "having", "here", "into", "just",
    "like", "make", "makes", "many", "more", "most", "much", "must", "need", "needs", "only",
    "other", "over", "same", "should", "since", "some", "such", "than", "that", "their", "them",
    "then", "there", "these", "they", "this", "those", "through", "under", "until", "using",
    "very", "want", "were", "what", "when", "where", "which", "while", "will", "with", "within",
    "without", "would", "your", "dragonwilds", "runescape", "mods", "nexus", "curseforge", "file",
    "files", "install", "installation", "folder", "extract", "download", "version", "update",
    "changelog", "credits", "thanks", "thank", "note", "notes", "please", "requires", "required",
    "runeschema", "ue4ss", "pak", "paks", "mod",
];

fn tokenize_meaningful(plain: &str) -> Vec<String> {
    let stop: HashSet<&str> = STOPWORDS.iter().copied().collect();
    plain
        .split(|c: char| !c.is_ascii_alphanumeric())
        .map(|w| w.to_ascii_lowercase())
        .filter(|w| w.len() >= 3 && !w.chars().all(|c| c.is_ascii_digit()) && !stop.contains(w.as_str()))
        .collect()
}

const THEME_RULES: &[(&str, &[&str])] = &[
    ("Building & Structures", &["building", "wall", "walls", "floor", "floors", "roof", "roofs", "door", "window", "stairs", "foundation", "pillar", "timber", "stone", "architecture", "snap", "blueprint", "castle", "house", "cottage", "greenhouse"]),
    ("Decoration & Furniture", &["decor", "decoration", "furniture", "chair", "table", "lamp", "candle", "rug", "banner", "plant", "flower", "garden", "statue", "trophy", "painting", "canvas"]),
    ("UI & HUD", &["hud", "interface", "menu", "overlay", "panel", "tooltip", "minimap", "compass", "hotkey", "slider", "sliders", "settings", "widget", "bar", "icon"]),
    ("Inventory & Storage", &["inventory", "chest", "storage", "stack", "stacks", "weight", "encumbrance", "bag", "slots", "stash", "sorting", "container"]),
    ("Combat & Weapons", &["weapon", "weapons", "sword", "bow", "arrow", "shield", "armor", "armour", "damage", "combat", "attack", "parry", "dodge", "boss", "enemy", "enemies", "critical"]),
    ("Magic & Spells", &["spell", "spells", "magic", "mana", "rune", "runes", "staff", "cast", "casting", "prayer", "prayers", "enchant", "teleport", "lodestone"]),
    ("Mounts & Movement", &["mount", "mounts", "horse", "ride", "riding", "sprint", "stamina", "jump", "speed", "movement", "glider", "travel", "fly"]),
    ("Crafting & Recipes", &["craft", "crafting", "recipe", "recipes", "workbench", "anvil", "furnace", "smelt", "cooking", "alchemy", "potion", "potions", "brew", "dye", "dyes", "paint"]),
    ("Skills, XP & Gathering", &["skill", "skills", "xp", "experience", "level", "leveling", "mining", "woodcutting", "fishing", "harvest", "gather", "gathering", "loot", "drop", "drops", "rate", "rates"]),
    ("Character & Cosmetics", &["hair", "face", "body", "skin", "outfit", "cape", "cosmetic", "character", "appearance", "transmog", "armor", "dye"]),
    ("Visuals & Lighting", &["lighting", "light", "torch", "weather", "fog", "night", "day", "shader", "texture", "textures", "fps", "performance", "camera", "fov"]),
    ("Survival & Economy", &["hunger", "thirst", "food", "eat", "drink", "durability", "repair", "vendor", "shop", "gold", "trade", "raid", "raids", "sleep"]),
    ("Multiplayer & Server", &["multiplayer", "server", "dedicated", "coop", "friends", "world", "save", "sync", "admin", "host"]),
];

fn detect_design_themes(tokens: &[String]) -> Vec<String> {
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for tok in tokens {
        *counts.entry(tok.as_str()).or_insert(0) += 1;
    }
    let mut scored: Vec<(&str, usize)> = THEME_RULES
        .iter()
        .filter_map(|(label, keywords)| {
            let distinct_hits = keywords
                .iter()
                .filter(|kw| counts.contains_key(**kw))
                .count();
            let total_hits: usize = keywords
                .iter()
                .map(|kw| counts.get(*kw).copied().unwrap_or(0))
                .sum();
            if distinct_hits >= 2 || total_hits >= 3 {
                Some((*label, distinct_hits * 3 + total_hits))
            } else {
                None
            }
        })
        .collect();
    scored.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    scored.into_iter().take(6).map(|(l, _)| l.to_string()).collect()
}

fn normalized_sentences(plain: &str) -> Vec<(String, String)> {
    plain
        .split(['\n', '.', '!', '?'])
        .map(|s| s.trim())
        .filter(|s| s.len() >= 38)
        .filter_map(|s| {
            let norm: String = s
                .to_ascii_lowercase()
                .split_whitespace()
                .filter(|w| w.chars().any(|c| c.is_ascii_alphanumeric()))
                .collect::<Vec<_>>()
                .join(" ");
            (norm.split_whitespace().count() >= 7).then(|| (norm, s.chars().take(180).collect()))
        })
        .collect()
}

pub(crate) fn analyze_design_intent(
    left_doc: AuditPublishedDoc,
    right_doc: AuditPublishedDoc,
    left_plain: &str,
    right_plain: &str,
) -> AuditDesignIntentComparison {
    let left_tokens = tokenize_meaningful(left_plain);
    let right_tokens = tokenize_meaningful(right_plain);

    // Weighted cosine similarity over meaningful tokens
    let mut lf: HashMap<&str, f64> = HashMap::new();
    let mut rf: HashMap<&str, f64> = HashMap::new();
    for t in &left_tokens {
        *lf.entry(t.as_str()).or_insert(0.0) += 1.0;
    }
    for t in &right_tokens {
        *rf.entry(t.as_str()).or_insert(0.0) += 1.0;
    }
    let mut dot = 0.0;
    let mut ln = 0.0;
    let mut rn = 0.0;
    for (k, &v) in &lf {
        let w = 1.0 + v.ln();
        ln += w * w;
        if let Some(&rv) = rf.get(k) {
            dot += w * (1.0 + rv.ln());
        }
    }
    for &v in rf.values() {
        let w = 1.0 + v.ln();
        rn += w * w;
    }
    let keyword_sim = if ln > 0.0 && rn > 0.0 {
        ((dot / (ln.sqrt() * rn.sqrt())) * 100.0).round().clamp(0.0, 100.0) as u8
    } else {
        0
    };

    // Shared top meaningful keywords
    let mut shared_kw: Vec<(&str, f64)> = lf
        .iter()
        .filter_map(|(k, &lv)| rf.get(k).map(|&rv| (*k, lv.min(rv) + (lv + rv) * 0.1)))
        .collect();
    shared_kw.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    let shared_keywords: Vec<String> = shared_kw
        .into_iter()
        .take(18)
        .map(|(k, _)| k.to_string())
        .collect();

    // Shared 2-word and 3-word phrases
    let build_ngrams = |toks: &[String], n: usize| -> BTreeSet<String> {
        if toks.len() < n {
            return BTreeSet::new();
        }
        toks.windows(n).map(|w| w.join(" ")).collect()
    };
    let l2 = build_ngrams(&left_tokens, 2);
    let r2 = build_ngrams(&right_tokens, 2);
    let l3 = build_ngrams(&left_tokens, 3);
    let r3 = build_ngrams(&right_tokens, 3);
    let shared2: Vec<String> = l2.intersection(&r2).cloned().collect();
    let shared3: Vec<String> = l3.intersection(&r3).cloned().collect();
    let phrase_denom = l2.len().min(r2.len()).max(1);
    let phrase_sim = ((shared2.len() as f64 / phrase_denom as f64) * 100.0)
        .round()
        .clamp(0.0, 100.0) as u8;
    let mut shared_phrases: Vec<String> = shared3.into_iter().take(10).collect();
    for p in shared2 {
        if shared_phrases.len() >= 12 {
            break;
        }
        if !shared_phrases.iter().any(|existing| existing.contains(&p)) {
            shared_phrases.push(p);
        }
    }

    // Theme overlap
    let lt_set: BTreeSet<&str> = left_doc.themes.iter().map(String::as_str).collect();
    let rt_set: BTreeSet<&str> = right_doc.themes.iter().map(String::as_str).collect();
    let shared_themes: Vec<String> = lt_set
        .intersection(&rt_set)
        .map(|s| (*s).to_string())
        .collect();
    let left_only_themes: Vec<String> = lt_set
        .difference(&rt_set)
        .map(|s| (*s).to_string())
        .collect();
    let right_only_themes: Vec<String> = rt_set
        .difference(&lt_set)
        .map(|s| (*s).to_string())
        .collect();
    let theme_union = lt_set.union(&rt_set).count();
    let theme_sim = if theme_union > 0 {
        ((shared_themes.len() as f64 / theme_union as f64) * 100.0)
            .round()
            .clamp(0.0, 100.0) as u8
    } else {
        keyword_sim
    };

    // Detect verbatim copied description sentences
    let ls = normalized_sentences(left_plain);
    let rs: HashSet<String> = normalized_sentences(right_plain)
        .into_iter()
        .map(|(n, _)| n)
        .collect();
    let mut copied_sentences = Vec::new();
    let mut seen_copied = HashSet::new();
    for (norm, display) in ls {
        if rs.contains(&norm) && seen_copied.insert(norm) {
            copied_sentences.push(display);
            if copied_sentences.len() >= 10 {
                break;
            }
        }
    }

    let copy_bonus = (copied_sentences.len() * 8).min(25) as f64;
    let intent_similarity_pct = (0.45 * keyword_sim as f64
        + 0.35 * theme_sim as f64
        + 0.20 * phrase_sim as f64
        + copy_bonus)
        .round()
        .clamp(0.0, 100.0) as u8;

    let assessment = if !copied_sentences.is_empty() {
        format!(
            "Found {} verbatim matching sentence(s) between the two published descriptions alongside {}% overall design-intent overlap — review for copied mod-page text or derived scope.",
            copied_sentences.len(),
            intent_similarity_pct
        )
    } else if intent_similarity_pct >= 65 {
        format!(
            "Strong design-intent overlap ({intent_similarity_pct}%) across {}. Compare against the file/Blueprint score above to tell independent similar-idea mods apart from reused assets.",
            if shared_themes.is_empty() {
                "shared gameplay features".to_string()
            } else {
                shared_themes.join(", ")
            }
        )
    } else if intent_similarity_pct >= 35 {
        format!(
            "Moderate design-intent overlap ({intent_similarity_pct}%) — both mods touch some related gameplay concepts ({}) with distinct descriptions.",
            if shared_themes.is_empty() {
                "general features".to_string()
            } else {
                shared_themes.join(", ")
            }
        )
    } else {
        format!(
            "Low design-intent overlap ({intent_similarity_pct}%) — the published descriptions target different features and gameplay goals."
        )
    };

    AuditDesignIntentComparison {
        left: left_doc,
        right: right_doc,
        intent_similarity_pct,
        keyword_similarity_pct: keyword_sim,
        phrase_similarity_pct: phrase_sim,
        shared_themes,
        left_only_themes,
        right_only_themes,
        shared_keywords,
        shared_phrases,
        copied_sentences,
        assessment,
    }
}

async fn fetch_published_mod_doc(raw_url: &str) -> AppResult<(AuditPublishedDoc, String)> {
    let trimmed = raw_url.trim();
    let parsed = url::Url::parse(trimmed)
        .map_err(|_| AppError::Config(format!("Enter a valid https:// mod link (got '{trimmed}').")))?;
    if parsed.scheme() != "https" || parsed.host_str().is_none() {
        return Err(AppError::Config("Published mod link must start with https://.".into()));
    }
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();

    // 1. Nexus Mods URL -> GraphQL v2 (works without API key!)
    if matches!(host.as_str(), "nexusmods.com" | "www.nexusmods.com" | "next.nexusmods.com") {
        let segs: Vec<&str> = parsed
            .path_segments()
            .into_iter()
            .flatten()
            .filter(|s| !s.is_empty())
            .collect();
        let mods_idx = segs.iter().position(|s| s.eq_ignore_ascii_case("mods"));
        let mod_id = mods_idx
            .and_then(|i| segs.get(i + 1))
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|&id| id > 0)
            .ok_or_else(|| {
                AppError::Config(
                    "Could not find a Nexus Mod ID in that link (expected .../mods/<id>).".into(),
                )
            })?;
        let domain = mods_idx
            .and_then(|i| if i > 0 { Some(segs[i - 1]) } else { None })
            .filter(|s| !s.eq_ignore_ascii_case("games"))
            .unwrap_or("runescapedragonwilds");
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .user_agent(concat!("Dragonwilds-Sync/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| AppError::Other(e.to_string()))?;
        let resp = client
            .post("https://api.nexusmods.com/v2/graphql")
            .json(&serde_json::json!({
                "query": "query($domain: String!, $modId: Int!) { legacyModsByDomain(gameDomain: $domain, modIds: [$modId]) { modId name summary description author } }",
                "variables": { "domain": domain, "modId": mod_id }
            }))
            .send()
            .await
            .map_err(|e| AppError::Other(format!("Could not reach Nexus Mods: {}", e.without_url())))?;
        let payload: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| AppError::Other(format!("Unreadable Nexus response: {e}")))?;
        let item = payload["data"]["legacyModsByDomain"]
            .as_array()
            .and_then(|a| a.first())
            .ok_or_else(|| {
                AppError::Config(format!("Nexus mod #{mod_id} ({domain}) was not found."))
            })?;
        let title = item["name"].as_str().unwrap_or("Nexus Mod").trim().to_string();
        let author = item["author"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        let summary = item["summary"].as_str().unwrap_or("").trim().to_string();
        let desc = item["description"].as_str().unwrap_or("");
        let combined = format!("{title}\n{summary}\n{desc}");
        let plain = strip_markup_to_plain(&combined);
        let tokens = tokenize_meaningful(&plain);
        let themes = detect_design_themes(&tokens);
        return Ok((
            AuditPublishedDoc {
                url: trimmed.to_string(),
                provider: "nexus".into(),
                title,
                author,
                summary: strip_markup_to_plain(&summary).trim().chars().take(240).collect(),
                plain_text_preview: plain.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(420).collect(),
                word_count: plain.split_whitespace().count(),
                themes,
            },
            plain,
        ));
    }

    // 2. CurseForge URL -> author_publish CurseForge details (when Core API key configured)
    if matches!(host.as_str(), "curseforge.com" | "www.curseforge.com" | "authors.curseforge.com") {
        let det = crate::author_publish::author_get_curseforge_mod_details(trimmed.to_string()).await?;
        let combined = format!("{}\n{}\n{}", det.name, det.summary, det.description_html);
        let plain = strip_markup_to_plain(&combined);
        let tokens = tokenize_meaningful(&plain);
        let themes = detect_design_themes(&tokens);
        return Ok((
            AuditPublishedDoc {
                url: trimmed.to_string(),
                provider: "curseforge".into(),
                title: det.name,
                author: if det.author.trim().is_empty() { None } else { Some(det.author) },
                summary: det.summary.chars().take(240).collect(),
                plain_text_preview: plain.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(420).collect(),
                word_count: plain.split_whitespace().count(),
                themes,
            },
            plain,
        ));
    }

    // 3. GitHub repo URL -> public repo metadata + README.md
    if matches!(host.as_str(), "github.com" | "www.github.com") {
        let segs: Vec<&str> = parsed
            .path_segments()
            .into_iter()
            .flatten()
            .filter(|s| !s.is_empty())
            .collect();
        if segs.len() < 2 {
            return Err(AppError::Config("GitHub link must include owner/repo.".into()));
        }
        let owner = segs[0];
        let repo = segs[1].strip_suffix(".git").unwrap_or(segs[1]);
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .user_agent(concat!("Dragonwilds-Sync/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| AppError::Other(e.to_string()))?;
        let meta: serde_json::Value = match client
            .get(format!("https://api.github.com/repos/{owner}/{repo}"))
            .header("accept", "application/vnd.github+json")
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r.json().await.unwrap_or_default(),
            _ => serde_json::Value::Null,
        };
        let readme = match client
            .get(format!("https://api.github.com/repos/{owner}/{repo}/readme"))
            .header("accept", "application/vnd.github.raw+json")
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r.text().await.unwrap_or_default(),
            _ => String::new(),
        };
        let title = meta["name"].as_str().unwrap_or(repo).to_string();
        let summary = meta["description"].as_str().unwrap_or("").to_string();
        let combined = format!("{title}\n{summary}\n{readme}");
        let plain = strip_markup_to_plain(&combined);
        let tokens = tokenize_meaningful(&plain);
        let themes = detect_design_themes(&tokens);
        return Ok((
            AuditPublishedDoc {
                url: trimmed.to_string(),
                provider: "github".into(),
                title,
                author: Some(owner.to_string()),
                summary: summary.chars().take(240).collect(),
                plain_text_preview: plain.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(420).collect(),
                word_count: plain.split_whitespace().count(),
                themes,
            },
            plain,
        ));
    }

    Err(AppError::Config(
        "Paste a Nexus Mods, CurseForge, or GitHub mod link to compare published descriptions.".into(),
    ))
}

#[tauri::command]
pub async fn compare_mod_descriptions(
    left_url: String,
    right_url: String,
) -> AppResult<AuditDesignIntentComparison> {
    let (left_res, right_res) = tokio::join!(
        fetch_published_mod_doc(&left_url),
        fetch_published_mod_doc(&right_url),
    );
    let (left_doc, left_plain) = left_res?;
    let (right_doc, right_plain) = right_res?;
    Ok(analyze_design_intent(left_doc, right_doc, &left_plain, &right_plain))
}

#[tauri::command]
pub async fn export_mod_audit_report(
    dest_path: String,
    content: String,
) -> AppResult<String> {
    let p = PathBuf::from(dest_path.trim());
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    fs::write(&p, content.as_bytes())?;
    Ok(p.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;

    #[test]
    fn detects_renamed_files_stripped_license_blueprints_and_save_records() {
        let tmp = tempdir().unwrap();
        let original = tmp.path().join("OriginalMod");
        let stolen = tmp.path().join("StolenRebrand");
        fs::create_dir_all(original.join("items")).unwrap();
        fs::create_dir_all(original.join("paks")).unwrap();
        fs::create_dir_all(stolen.join("items")).unwrap();
        fs::create_dir_all(stolen.join("paks")).unwrap();

        fs::write(
            original.join("mod.json"),
            r#"{"id":"NorthrendKit","name":"Northrend Building Kit","author":"Jonesing4Space","version":"1.2.0"}"#,
        )
        .unwrap();
        fs::write(
            original.join("license-jonesing4space.txt"),
            "All rights reserved by Jonesing4Space. No reuploads.",
        )
        .unwrap();
        let item_json = r#"{"Id":"ITEM_Northrend_Floor_01","Blueprint":"/Game/Mods/NorthrendKit/Buildings/BP_Northrend_Floor_C"}"#;
        fs::write(original.join("items").join("floors.json"), item_json).unwrap();
        let fake_pak = b"FAKEPAK\x00/Game/Mods/NorthrendKit/Buildings/BP_Northrend_Floor_C\x00/Game/Mods/NorthrendKit/Data/DA_Northrend_Floor\x00";
        let mut big_pak = fake_pak.to_vec();
        for i in 0u32..512 {
            big_pak.extend_from_slice(&i.wrapping_mul(2654435761).to_le_bytes());
        }
        fs::write(original.join("paks").join("NorthrendKit_P.pak"), &big_pak).unwrap();

        // Stolen mod: rebranded mod.json, stripped license, renamed PAK + renamed JSON!
        fs::write(
            stolen.join("mod.json"),
            r#"{"id":"SuperCoolFloors","name":"Super Cool Floors","author":"Repacker99","version":"1.0.0"}"#,
        )
        .unwrap();
        fs::write(stolen.join("items").join("renamed_floors.json"), item_json).unwrap();
        fs::write(stolen.join("paks").join("SuperCoolFloors_P.pak"), &big_pak).unwrap();

        let report = audit_mods(&stolen, &original, None, None).unwrap();
        assert!(
            report.similarity_score >= 70,
            "expected high similarity score, got {}",
            report.similarity_score
        );
        assert!(report.exact_file_matches.iter().any(|m| m.renamed));
        assert!(report
            .blueprint_matches
            .iter()
            .any(|b| b.symbol == "BP_Northrend_Floor_C"));
        assert!(report
            .save_record_matches
            .iter()
            .any(|s| s.record_id == "ITEM_Northrend_Floor_01"));
        assert!(report
            .red_flags
            .iter()
            .any(|f| f.code == "renamed_identical_files"));
        assert!(report
            .red_flags
            .iter()
            .any(|f| f.code == "stripped_license"));
        assert!(report
            .red_flags
            .iter()
            .any(|f| f.code == "embedded_original_root"));
        assert!(report.markdown_report.contains("Mod Audit Forensic Report"));
    }

    #[test]
    fn independent_mods_score_low_and_zip_archives_work() {
        let tmp = tempdir().unwrap();
        let mod_a = tmp.path().join("ModA");
        fs::create_dir_all(mod_a.join("Scripts")).unwrap();
        fs::write(
            mod_a.join("Scripts").join("main.lua"),
            "local function alpha() return 42 end\nprint(alpha())\n",
        )
        .unwrap();

        // Put ModB into a real .zip archive
        let zip_path = tmp.path().join("ModB.zip");
        let file = File::create(&zip_path).unwrap();
        let mut zw = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();
        zw.start_file("ModB/Scripts/other.lua", opts).unwrap();
        zw.write_all(b"local function zulu_tracker(x, y) return x * y + 999 end\n")
            .unwrap();
        zw.finish().unwrap();

        let report = audit_mods(&mod_a, &zip_path, None, None).unwrap();
        assert_eq!(report.right.source_kind, "archive");
        assert!(
            report.similarity_score < 20,
            "expected low similarity for unrelated mods, got {}",
            report.similarity_score
        );
        assert_eq!(report.verdict_tier, "none");
        assert!(report.red_flags.is_empty());
    }

    #[test]
    fn analyzes_design_intent_and_detects_copied_description_sentences() {
        let left_text = "Northrend Building Kit adds carved timber walls, floor boards, stone foundations, and custom roof pieces for castle building. Every piece snaps cleanly to vanilla building grids without overlapping player paths.";
        let right_text = "Nordic Castle Structures brings timber walls, stone foundations, floors, and roof architecture for Dragonwilds bases. Every piece snaps cleanly to vanilla building grids without overlapping player paths.";
        let l_doc = AuditPublishedDoc {
            url: "https://www.nexusmods.com/runescapedragonwilds/mods/101".into(),
            provider: "nexus".into(),
            title: "Northrend Building Kit".into(),
            author: Some("AuthorA".into()),
            summary: "Carved timber walls and floors".into(),
            plain_text_preview: left_text.into(),
            word_count: 30,
            themes: detect_design_themes(&tokenize_meaningful(left_text)),
        };
        let r_doc = AuditPublishedDoc {
            url: "https://www.nexusmods.com/runescapedragonwilds/mods/202".into(),
            provider: "nexus".into(),
            title: "Nordic Castle Structures".into(),
            author: Some("AuthorB".into()),
            summary: "Timber walls and stone foundations".into(),
            plain_text_preview: right_text.into(),
            word_count: 30,
            themes: detect_design_themes(&tokenize_meaningful(right_text)),
        };
        let cmp = analyze_design_intent(l_doc, r_doc, left_text, right_text);
        assert!(cmp.intent_similarity_pct >= 50);
        assert!(cmp.shared_themes.iter().any(|t| t.contains("Building")));
        assert_eq!(cmp.copied_sentences.len(), 1);
    }
}
