//! Unified plain-JSON mod manifest (`dragonwilds-sync.json`, schema `Dragonwilds.Sync.Mod.v2`).
//!
//! Designed to bundle identity, online source links, requirements, license/permissions matrix,
//! sharing exceptions, attributions/credits, embedded legal documents, and save-cleanup IDs
//! into a single plain UTF-8 `.json` file that passes Nexus Mods & VirusTotal security cleanly
//! (no nested archives or custom binary formats) while staying backward-compatible with
//! `Dragonwilds.Sync.Save.v1`.

use crate::{
    mod_identity::{ModIdentity, ModLegalDoc},
    save_manifest, AppError, AppResult,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    io::Read,
    path::Path,
};

pub const FILE: &str = "dragonwilds-sync.json";
pub const SCHEMA_V2: &str = "Dragonwilds.Sync.Mod.v2";
const MAX_MANIFEST_BYTES: usize = 2 * 1024 * 1024; // 2 MiB safety cap

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncModMeta {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub authors: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lane: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime_role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hotload: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub companions: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncModSource {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub curseforge_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github_repo: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github_asset: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncModRequirement {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nexus_mod_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub curseforge_mod_id: Option<i64>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_draft: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_version: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub optional: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

fn is_false(v: &bool) -> bool {
    !*v
}

/// Structured author permissions matrix. Values: `"allowed" | "ask" | "denied"`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncModPermissions {
    #[serde(default = "default_denied")]
    pub reupload: String,
    #[serde(default = "default_ask")]
    pub modify: String,
    #[serde(default = "default_denied")]
    pub asset_use: String,
    #[serde(default = "default_ask")]
    pub conversions: String,
    #[serde(default = "default_ask")]
    pub modpacks: String,
    #[serde(default = "default_allowed")]
    pub collections: String,
    #[serde(default = "default_allowed")]
    pub server_sync: String,
    #[serde(default = "default_denied")]
    pub commercial: String,
    #[serde(default = "default_true")]
    pub credit_required: bool,
}

fn default_allowed() -> String {
    "allowed".into()
}
fn default_ask() -> String {
    "ask".into()
}
fn default_denied() -> String {
    "denied".into()
}
fn default_true() -> bool {
    true
}

impl Default for SyncModPermissions {
    fn default() -> Self {
        Self {
            reupload: default_denied(),
            modify: default_ask(),
            asset_use: default_denied(),
            conversions: default_ask(),
            modpacks: default_ask(),
            collections: default_allowed(),
            server_sync: default_allowed(),
            commercial: default_denied(),
            credit_required: true,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncModCredit {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncModDocument {
    /// "license" | "permissions" | "credits" | "usage" | "notice"
    #[serde(default = "default_license_kind")]
    pub kind: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filename: Option<String>,
    pub content: String,
}

fn default_license_kind() -> String {
    "license".into()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncModLegal {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license_preset: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spdx: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<SyncModPermissions>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sharing_exceptions: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions_notes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions_url: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub credits: Vec<SyncModCredit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub documents: Vec<SyncModDocument>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncModManifest {
    #[serde(rename = "$schema", default, skip_serializing_if = "Option::is_none")]
    pub editor: Option<String>,
    pub schema: String,
    #[serde(rename = "mod")]
    pub mod_meta: SyncModMeta,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<SyncModSource>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub requires: Vec<SyncModRequirement>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legal: Option<SyncModLegal>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub save_ids: BTreeMap<String, Vec<String>>,
}

fn norm_perm_state(raw: &str, fallback: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "allowed" | "allow" | "yes" | "true" => "allowed".into(),
        "ask" | "permission" | "contact" => "ask".into(),
        "denied" | "deny" | "no" | "false" | "forbidden" => "denied".into(),
        _ => fallback.into(),
    }
}

fn clean_opt(opt: Option<String>, max_chars: usize) -> Option<String> {
    opt.map(|s| s.trim().chars().take(max_chars).collect::<String>())
        .filter(|s| !s.is_empty())
}

fn clean_https_url(opt: Option<String>) -> Option<String> {
    let raw = opt?.trim().to_string();
    if raw.is_empty() || raw.len() > 2048 {
        return None;
    }
    let parsed = url::Url::parse(&raw).ok()?;
    if !matches!(parsed.scheme(), "https" | "http")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return None;
    }
    Some(raw)
}

fn clean_doc_kind(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "license" | "licence" => "license".into(),
        "permissions" | "permission" | "perms" => "permissions".into(),
        "credits" | "credit" | "attribution" | "attributions" => "credits".into(),
        "usage" | "guidelines" => "usage".into(),
        _ => "notice".into(),
    }
}

/// Sanitize and normalize a `SyncModManifest` before serializing or consuming.
pub fn sanitize(mut doc: SyncModManifest) -> AppResult<SyncModManifest> {
    doc.schema = SCHEMA_V2.into();
    doc.mod_meta.id = doc.mod_meta.id.trim().to_string();
    if doc.mod_meta.id.is_empty()
        || doc.mod_meta.id.len() > 96
        || !doc
            .mod_meta
            .id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        return Err(AppError::Config(
            "Sync manifest mod.id must be 1–96 characters using letters, digits, '.', '_' or '-'."
                .into(),
        ));
    }
    doc.mod_meta.name = clean_opt(doc.mod_meta.name, 120);
    doc.mod_meta.version = clean_opt(doc.mod_meta.version, 64);
    doc.mod_meta.author = clean_opt(doc.mod_meta.author, 120);
    doc.mod_meta.authors = doc
        .mod_meta
        .authors
        .into_iter()
        .map(|s| s.trim().chars().take(80).collect::<String>())
        .filter(|s| !s.is_empty())
        .take(16)
        .collect();
    if doc.mod_meta.author.is_none() && !doc.mod_meta.authors.is_empty() {
        doc.mod_meta.author = Some(doc.mod_meta.authors.join(", "));
    }
    doc.mod_meta.summary = clean_opt(doc.mod_meta.summary, 600);
    doc.mod_meta.lane = clean_opt(doc.mod_meta.lane, 40);
    doc.mod_meta.runtime_role = doc
        .mod_meta
        .runtime_role
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| matches!(s.as_str(), "both" | "client" | "server"));
    doc.mod_meta.companions = doc
        .mod_meta
        .companions
        .into_iter()
        .map(|s| s.trim().chars().take(96).collect::<String>())
        .filter(|s| !s.is_empty())
        .take(32)
        .collect();

    if let Some(mut src) = doc.source.take() {
        src.provider = src
            .provider
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| matches!(s.as_str(), "nexus" | "curseforge" | "github"));
        src.project_id = src.project_id.filter(|id| *id > 0);
        src.file_id = src.file_id.filter(|id| *id > 0);
        src.project_url = clean_https_url(src.project_url);
        src.curseforge_url = clean_https_url(src.curseforge_url);
        src.github_repo = clean_opt(src.github_repo, 140)
            .filter(|r| crate::mod_identity::valid_repo(r));
        src.github_asset = clean_opt(src.github_asset, 140);
        if src.provider.is_some()
            || src.project_id.is_some()
            || src.project_url.is_some()
            || src.curseforge_url.is_some()
            || src.github_repo.is_some()
        {
            doc.source = Some(src);
        }
    }

    doc.requires = doc
        .requires
        .into_iter()
        .filter_map(|mut r| {
            r.name = r.name.trim().chars().take(120).collect();
            r.id = clean_opt(r.id, 96);
            r.provider = r
                .provider
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| matches!(s.as_str(), "nexus" | "curseforge" | "github" | "external"));
            r.nexus_mod_id = r.nexus_mod_id.filter(|n| *n > 0);
            r.curseforge_mod_id = r.curseforge_mod_id.filter(|n| *n > 0);
            r.url = clean_https_url(r.url);
            if r.url.is_none() {
                if let Some(nx_id) = r.nexus_mod_id {
                    r.url = Some(format!(
                        "https://www.nexusmods.com/{}/mods/{nx_id}",
                        crate::nexus::NEXUS_GAME_DOMAIN
                    ));
                    if r.provider.is_none() {
                        r.provider = Some("nexus".into());
                    }
                } else if let Some(cf_id) = r.curseforge_mod_id {
                    r.url = Some(format!("https://www.curseforge.com/projects/{cf_id}"));
                    if r.provider.is_none() {
                        r.provider = Some("curseforge".into());
                    }
                }
            }
            if r.name.is_empty() {
                r.name = r
                    .id
                    .clone()
                    .or_else(|| r.nexus_mod_id.map(|n| format!("Nexus Mod #{n}")))?;
            }
            r.min_version = clean_opt(r.min_version, 64);
            r.notes = clean_opt(r.notes, 300);
            Some(r)
        })
        .take(64)
        .collect();

    if let Some(mut legal) = doc.legal.take() {
        legal.license_preset = clean_opt(legal.license_preset, 64);
        legal.spdx = clean_opt(legal.spdx, 64);
        legal.license_name = clean_opt(legal.license_name, 120);
        legal.license_url = clean_https_url(legal.license_url);
        legal.permissions_notes = clean_opt(legal.permissions_notes, 4096);
        legal.permissions_url = clean_https_url(legal.permissions_url);
        if let Some(mut p) = legal.permissions.take() {
            p.reupload = norm_perm_state(&p.reupload, "denied");
            p.modify = norm_perm_state(&p.modify, "ask");
            p.asset_use = norm_perm_state(&p.asset_use, "denied");
            p.conversions = norm_perm_state(&p.conversions, "ask");
            p.modpacks = norm_perm_state(&p.modpacks, "ask");
            p.collections = norm_perm_state(&p.collections, "allowed");
            p.server_sync = norm_perm_state(&p.server_sync, "allowed");
            p.commercial = norm_perm_state(&p.commercial, "denied");
            legal.permissions = Some(p);
        }
        legal.sharing_exceptions = legal
            .sharing_exceptions
            .into_iter()
            .map(|s| s.trim().chars().take(240).collect::<String>())
            .filter(|s| !s.is_empty())
            .take(24)
            .collect();
        legal.credits = legal
            .credits
            .into_iter()
            .filter_map(|mut c| {
                c.name = c.name.trim().chars().take(120).collect();
                if c.name.is_empty() {
                    return None;
                }
                c.role = clean_opt(c.role, 120);
                c.license = clean_opt(c.license, 80);
                c.url = clean_https_url(c.url);
                Some(c)
            })
            .take(48)
            .collect();
        legal.documents = legal
            .documents
            .into_iter()
            .filter_map(|mut d| {
                d.kind = clean_doc_kind(&d.kind);
                d.title = d.title.trim().chars().take(120).collect();
                d.filename = clean_opt(d.filename, 120);
                d.content = d
                    .content
                    .trim_start_matches('\u{feff}')
                    .replace("\r\n", "\n")
                    .trim()
                    .chars()
                    .take(64 * 1024)
                    .collect();
                if d.content.is_empty() {
                    return None;
                }
                if d.title.is_empty() {
                    d.title = d
                        .filename
                        .clone()
                        .unwrap_or_else(|| "License / Notice".into());
                }
                Some(d)
            })
            .take(12)
            .collect();

        let has_any = legal.license_preset.is_some()
            || legal.spdx.is_some()
            || legal.license_name.is_some()
            || legal.license_url.is_some()
            || legal.permissions.is_some()
            || !legal.sharing_exceptions.is_empty()
            || legal.permissions_notes.is_some()
            || legal.permissions_url.is_some()
            || !legal.credits.is_empty()
            || !legal.documents.is_empty();
        if has_any {
            doc.legal = Some(legal);
        }
    }

    // Validate & normalize save_ids using save_manifest rules
    let mut cleaned_save_ids: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut total_ids = 0usize;
    for (kind, mut ids) in doc.save_ids {
        ids.retain(|id| save_manifest::valid_id(id));
        ids.sort();
        ids.dedup();
        if ids.is_empty() {
            continue;
        }
        total_ids = total_ids.saturating_add(ids.len());
        if total_ids > 16_384 {
            return Err(AppError::Config(
                "Sync manifest exceeds maximum 16,384 saveIds.".into(),
            ));
        }
        cleaned_save_ids.insert(kind, ids);
    }
    doc.save_ids = cleaned_save_ids;

    Ok(doc)
}

/// Parse a `Dragonwilds.Sync.Mod.v2` manifest from raw UTF-8 JSON bytes.
/// Returns `Ok(None)` if the JSON is a legacy `Dragonwilds.Sync.Save.v1` file.
pub fn parse_v2(data: &[u8]) -> AppResult<Option<SyncModManifest>> {
    if data.len() > MAX_MANIFEST_BYTES {
        return Err(AppError::Config(
            "dragonwilds-sync.json exceeds 2 MiB size limit.".into(),
        ));
    }
    let slice = data.strip_prefix(&[239, 187, 191]).unwrap_or(data);
    let val: serde_json::Value = serde_json::from_slice(slice)
        .map_err(|_| AppError::Config("Invalid JSON in dragonwilds-sync.json.".into()))?;
    let schema = val
        .get("schema")
        .and_then(|v| v.as_str())
        .unwrap_or_default();
    if schema != SCHEMA_V2 {
        return Ok(None);
    }
    let parsed: SyncModManifest = serde_json::from_value(val)
        .map_err(|e| AppError::Config(format!("Invalid Dragonwilds.Sync.Mod.v2 manifest: {e}")))?;
    sanitize(parsed).map(Some)
}

/// Read `dragonwilds-sync.json` from a mod directory if it is a valid v2 unified manifest.
pub fn read_from_dir(root: &Path) -> Option<SyncModManifest> {
    if !root.is_dir() {
        return None;
    }
    let path = root.join(FILE);
    if !path.is_file() {
        return None;
    }
    if path.symlink_metadata().ok()?.file_type().is_symlink() {
        return None;
    }
    let mut buf = Vec::new();
    std::fs::File::open(&path)
        .ok()?
        .take((MAX_MANIFEST_BYTES + 1) as u64)
        .read_to_end(&mut buf)
        .ok()?;
    if buf.len() > MAX_MANIFEST_BYTES {
        return None;
    }
    parse_v2(&buf).ok().flatten()
}

/// Serialize a sanitized `SyncModManifest` to pretty-printed UTF-8 JSON with trailing newline.
pub fn to_pretty_json(doc: &SyncModManifest) -> AppResult<String> {
    let clean = sanitize(doc.clone())?;
    let mut formatted = serde_json::to_string_pretty(&clean)?;
    formatted.push('\n');
    Ok(formatted)
}

/// Update `mod.version` inside `dragonwilds-sync.json` if a v2 manifest exists in `root`.
pub fn update_version_in_dir(root: &Path, new_version: &str) -> AppResult<bool> {
    let Some(mut doc) = read_from_dir(root) else {
        return Ok(false);
    };
    doc.mod_meta.version = Some(new_version.trim().to_string());
    let json = to_pretty_json(&doc)?;
    let path = root.join(FILE);
    let tmp = tempfile::NamedTempFile::new_in(root)?;
    std::fs::write(tmp.path(), json.as_bytes())?;
    tmp.persist(&path).map_err(|e| AppError::Io(e.error))?;
    Ok(true)
}

/// Convert a unified `SyncModManifest` into a `ModIdentity` usable across Sync's install/update/details flows.
pub fn to_mod_identity(doc: &SyncModManifest) -> ModIdentity {
    let src = doc.source.as_ref();
    let license_summary = doc.legal.as_ref().and_then(|l| {
        let mut parts: Vec<String> = Vec::new();
        if let Some(ref name) = l.license_name {
            parts.push(name.clone());
        } else if let Some(ref spdx) = l.spdx {
            parts.push(spdx.clone());
        }
        if let Some(ref notes) = l.permissions_notes {
            let first = notes.lines().next().unwrap_or("").trim();
            if !first.is_empty() {
                parts.push(first.chars().take(160).collect());
            }
        }
        if parts.is_empty() {
            None
        } else {
            Some(parts.join(" · "))
        }
    });

    let requires: Vec<String> = doc
        .requires
        .iter()
        .map(|r| r.id.clone().unwrap_or_else(|| r.name.clone()))
        .collect();

    let project_url = src.and_then(|s| s.project_url.clone().or_else(|| s.curseforge_url.clone()));
    let provider = src.and_then(|s| s.provider.clone()).or_else(|| {
        let u = project_url.as_deref()?;
        if u.contains("nexusmods.com/") {
            Some("nexus".into())
        } else if u.contains("curseforge.com/") {
            Some("curseforge".into())
        } else {
            None
        }
    });

    ModIdentity {
        mod_id: doc.mod_meta.id.clone(),
        name: doc
            .mod_meta
            .name
            .clone()
            .or_else(|| Some(doc.mod_meta.id.clone())),
        author: doc.mod_meta.author.clone(),
        version: doc.mod_meta.version.clone(),
        provider,
        project_url,
        github_repo: src.and_then(|s| s.github_repo.clone()),
        github_asset: src.and_then(|s| s.github_asset.clone()),
        project_id: src.and_then(|s| s.project_id),
        file_id: src.and_then(|s| s.file_id),
        runtime_role: doc.mod_meta.runtime_role.clone(),
        hotload: doc.mod_meta.hotload,
        license: license_summary,
        requires,
        source_kind: Some("sync_manifest".into()),
    }
}

/// Convert embedded legal documents from a `SyncModManifest` into `ModLegalDoc` items.
pub fn to_legal_docs(doc: &SyncModManifest) -> Vec<ModLegalDoc> {
    let Some(ref legal) = doc.legal else {
        return Vec::new();
    };
    legal
        .documents
        .iter()
        .enumerate()
        .map(|(idx, d)| {
            let fname = d
                .filename
                .clone()
                .unwrap_or_else(|| format!("{}-{}.txt", d.kind, idx + 1));
            ModLegalDoc {
                filename: fname.clone(),
                relative_path: format!("{FILE} › {fname}"),
                kind: d.kind.clone(),
                title: d.title.clone(),
                content: d.content.clone(),
                truncated: false,
            }
        })
        .collect()
}

/// Tauri command: read unified `dragonwilds-sync.json` (v2) from a local mod directory.
#[tauri::command]
pub fn read_sync_manifest(folder_path: String) -> AppResult<Option<SyncModManifest>> {
    let trimmed = folder_path.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    Ok(read_from_dir(Path::new(trimmed)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_v2_manifest_with_permissions_exceptions_and_save_ids() {
        let manifest = SyncModManifest {
            editor: None,
            schema: SCHEMA_V2.into(),
            mod_meta: SyncModMeta {
                id: "NorthrendKit".into(),
                name: Some("Northrend Building Kit".into()),
                version: Some("0.5.0".into()),
                author: Some("Jonesing4Space".into()),
                authors: vec!["Jonesing4Space".into()],
                summary: Some("Nordic timber & stone building pieces.".into()),
                lane: Some("runeschema".into()),
                runtime_role: Some("both".into()),
                hotload: Some(false),
                companions: vec!["NorthrendDecor".into()],
            },
            source: Some(SyncModSource {
                provider: Some("nexus".into()),
                project_id: Some(1024),
                file_id: Some(4096),
                project_url: Some("https://www.nexusmods.com/runescapedragonwilds/mods/1024".into()),
                curseforge_url: None,
                github_repo: None,
                github_asset: None,
            }),
            requires: vec![SyncModRequirement {
                id: Some("JonesysBuildingCore".into()),
                name: "Building Essentials".into(),
                url: Some("https://www.nexusmods.com/runescapedragonwilds/mods/900".into()),
                min_version: Some("0.3.0".into()),
                optional: false,
                notes: Some("Required core runtime".into()),
                provider: Some("nexus".into()),
                nexus_mod_id: Some(900),
                curseforge_mod_id: None,
                is_draft: true,
            }],
            legal: Some(SyncModLegal {
                license_preset: Some("jonesing4space".into()),
                spdx: Some("Custom".into()),
                license_name: Some("Jonesing4Space License".into()),
                license_url: None,
                permissions: Some(SyncModPermissions {
                    reupload: "denied".into(),
                    modify: "ask".into(),
                    asset_use: "denied".into(),
                    conversions: "denied".into(),
                    modpacks: "ask".into(),
                    collections: "allowed".into(),
                    server_sync: "allowed".into(),
                    commercial: "denied".into(),
                    credit_required: true,
                }),
                sharing_exceptions: vec![
                    "Private co-op / friend servers via Dragonwilds: Sync Host Share".into(),
                    "Screenshots & video showcases with credit".into(),
                ],
                permissions_notes: Some("No reuploads to third-party sites.".into()),
                permissions_url: Some(
                    "https://www.nexusmods.com/runescapedragonwilds/mods/1024?tab=description"
                        .into(),
                ),
                credits: vec![SyncModCredit {
                    name: "RE-UE4SS Team".into(),
                    role: Some("UE4SS runtime".into()),
                    license: Some("MIT".into()),
                    url: Some("https://github.com/UE4SS-RE/RE-UE4SS".into()),
                }],
                documents: vec![SyncModDocument {
                    kind: "license".into(),
                    title: "License · Jonesing4Space".into(),
                    filename: Some("license-jonesing4space.txt".into()),
                    content: "All rights reserved by Jonesing4Space.".into(),
                }],
            }),
            save_ids: BTreeMap::from([(
                "Building".into(),
                vec!["DA_Northrend_Floor".into(), "DA_Northrend_Wall".into()],
            )]),
        };

        let json = to_pretty_json(&manifest).unwrap();
        let reparsed = parse_v2(json.as_bytes()).unwrap().unwrap();
        assert_eq!(reparsed.mod_meta.id, "NorthrendKit");
        assert_eq!(
            reparsed.legal.as_ref().unwrap().sharing_exceptions.len(),
            2
        );
        assert_eq!(
            reparsed
                .legal
                .as_ref()
                .unwrap()
                .permissions
                .as_ref()
                .unwrap()
                .server_sync,
            "allowed"
        );

        let ident = to_mod_identity(&reparsed);
        assert_eq!(ident.mod_id, "NorthrendKit");
        assert_eq!(ident.author.as_deref(), Some("Jonesing4Space"));
        assert_eq!(ident.project_id, Some(1024));
        assert_eq!(ident.requires, vec!["JonesysBuildingCore"]);

        let docs = to_legal_docs(&reparsed);
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0].filename, "license-jonesing4space.txt");
    }

    #[test]
    fn ignores_v1_save_manifest_in_v2_parser() {
        let v1 = br#"{"schema":"Dragonwilds.Sync.Save.v1","modId":"Test","name":"Test","version":"1.0","saveIds":{"Item":["IT_1"]}}"#;
        assert!(parse_v2(v1).unwrap().is_none());
    }
}
