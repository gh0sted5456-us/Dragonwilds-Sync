use serde::Serialize;
use std::{collections::HashMap, io::Read, path::Path};

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModIdentity {
    pub mod_id: String,
    pub name: Option<String>,
    pub author: Option<String>,
    pub version: Option<String>,
    pub provider: Option<String>,
    pub project_url: Option<String>,
    pub github_repo: Option<String>,
    pub github_asset: Option<String>,
    pub project_id: Option<i64>,
    pub file_id: Option<i64>,
    pub runtime_role: Option<String>,
    pub hotload: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub requires: Vec<String>,
    /// Where this identity originated: "id_txt", "sync_manifest", "mod_json", "builtin", or "inferred".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_kind: Option<String>,
}

pub(crate) fn valid_repo(repo: &str) -> bool {
    let Some((owner, name)) = repo.split_once('/') else { return false };
    (1..=39).contains(&owner.len()) && !owner.starts_with('-') && !owner.ends_with('-')
        && owner.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        && (1..=100).contains(&name.len()) && !matches!(name, "." | "..")
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn github_page(text: &str) -> Option<String> {
    let (scheme, rest) = text.split_once("://")?;
    let (host, path) = rest.split_once('/')?;
    if !scheme.eq_ignore_ascii_case("https")
        || !matches!(host.to_ascii_lowercase().as_str(), "github.com" | "www.github.com") {
        return None;
    }
    let mut parts = path.split(['?', '#']).next()?.trim_end_matches('/').split('/');
    let owner = parts.next()?;
    let name = parts.next()?;
    if !matches!(parts.next(), None | Some("releases" | "tree" | "blob" | "tags")) {
        return None;
    }
    let repo = format!("{owner}/{}", name.strip_suffix(".git").unwrap_or(name));
    valid_repo(&repo).then_some(repo)
}

pub(crate) fn parse(text: &str) -> Option<ModIdentity> {
    let lines: Vec<_> = text.trim_start_matches('\u{feff}').lines()
        .map(str::trim).filter(|line| !line.is_empty() && !line.starts_with('#')).collect();
    let fields: HashMap<_, _> = lines.iter().filter_map(|line| {
        let (key, value) = line.split_once([':', '='])?;
        let key = key.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_ascii_lowercase();
        let value = value.trim();
        (!value.is_empty() && value.len() <= 2048).then_some((key, value))
    }).collect();
    let get = |keys: &[&str]| keys.iter().find_map(|key| fields.get(*key).copied());
    let numeric = |keys: &[&str]| get(keys).and_then(|value| value.parse::<i64>().ok()).filter(|id| *id > 0);
    let github_repo = get(&["github", "githuburl", "githubrepo", "githubrepository", "githublink"])
        .and_then(github_page).or_else(|| lines.iter().find_map(|line| github_page(line)))
        .or_else(|| ["projecturl", "projectlink", "modurl", "sourceurl", "url", "source", "repository", "repositoryurl", "website", "homepage", "releases"]
            .iter().find_map(|key| fields.get(*key).and_then(|v| github_page(v))));
    let plain = (lines.len() == 1 || github_repo.is_some()).then(|| lines[0])
        .filter(|id| id.len() <= 128 && id.bytes().all(|ch| ch.is_ascii_alphanumeric() || b"_.-".contains(&ch)));
    let mod_id = get(&["modid","mod"]).or(plain)
        .or_else(|| github_repo.as_deref()?.split_once('/').map(|p| p.1))?;
    let declared = get(&["provider","source"]).map(str::to_ascii_lowercase);
    let link = get(&["projecturl", "projectlink", "modurl", "sourceurl", "url", "nexus", "curseforge"])
        .and_then(|text| url::Url::parse(text).ok())
        .filter(|url| url.scheme() == "https" && url.username().is_empty() && url.password().is_none() && url.port().is_none());
    let linked_provider = link.as_ref().and_then(|url| match url.host_str()? {
        "www.nexusmods.com" | "nexusmods.com" if url.path().starts_with("/runescapedragonwilds/mods/") => Some("nexus"),
        "www.curseforge.com" | "curseforge.com" if url.path().starts_with("/runescape-dragonwilds/")
            && matches!(url.path_segments()?.nth(1)?, "mods" | "ue4ss-mods" | "pak-mods" | "runeschema-mods") => Some("curseforge"),
        _ => None,
    });
    let provider = declared.as_deref().filter(|value| matches!(*value, "nexus" | "curseforge")).or(linked_provider);
    let nexus_link_id = link.as_ref().filter(|_| linked_provider == Some("nexus"))
        .and_then(|url| url.path_segments()?.nth(2)?.parse::<i64>().ok()).filter(|id| *id > 0);
    let project_id = numeric(&["projectid","id"]).or(nexus_link_id);
    Some(ModIdentity {
        mod_id: mod_id.into(), name: Some(get(&["name"]).unwrap_or(mod_id).to_owned()),
        author: get(&["author"]).map(str::to_owned),
        version: get(&["version", "installedversion"]).map(str::to_owned),
        provider: provider.map(str::to_owned),
        project_url: link.filter(|_| linked_provider.is_some() && provider == linked_provider).map(Into::into),
        github_asset: get(&["githubasset"]).map(str::to_owned),
        github_repo,
        project_id, file_id: numeric(&["fileid"]),
        runtime_role: get(&["runtimerole"]).map(str::to_ascii_lowercase)
            .filter(|role| matches!(role.as_str(), "both" | "client" | "server")),
        hotload: get(&["hotload", "hotloadcapable"]).map(|value|
            matches!(value.to_ascii_lowercase().as_str(), "yes" | "on" | "1" | "true")),
        license: get(&["license", "licence", "permissions", "perms"]).map(str::to_owned),
        requires: get(&["requires", "dependencies", "required"])
            .map(|v| {
                v.split([',', ';'])
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default(),
        source_kind: Some("id_txt".into()),
    })
}

#[derive(Default)]
struct LocalMeta {
    id: Option<String>,
    name: Option<String>,
    author: Option<String>,
    version: Option<String>,
    license: Option<String>,
    requires: Vec<String>,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModLegalDoc {
    pub filename: String,
    pub relative_path: String,
    pub kind: String,
    pub title: String,
    pub content: String,
    pub truncated: bool,
}

pub(crate) fn classify_legal_filename(lower_name: &str) -> Option<(&'static str, String)> {
    let path = Path::new(lower_name);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(lower_name);

    // Only allow plain text/doc extensions (never binaries, .pak, .dll, .lua, .uasset, etc.)
    let text_ext = matches!(ext, "" | "txt" | "md" | "markdown" | "rst" | "rtf");
    let json_ext = ext == "json" && stem != "mod" && stem != "package" && stem != "manifest";
    if !text_ext && !json_ext {
        return None;
    }

    let tokens: Vec<&str> = stem
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect();
    let has_token = |wanted: &[&str]| {
        tokens.iter().any(|t| {
            wanted
                .iter()
                .any(|w| *t == *w || (w.len() >= 5 && t.starts_with(w)))
        })
    };

    let (kind, base_label) = if has_token(&["license", "licence", "copying", "eula", "unlicense"]) {
        ("license", "License")
    } else if has_token(&["permission", "permissions", "perms", "terms", "tos"]) {
        ("permissions", "Permissions")
    } else if has_token(&[
        "credit",
        "credits",
        "attribution",
        "acknowledgment",
        "acknowledgement",
        "acknowledgments",
        "acknowledgements",
        "contributors",
        "authors",
        "thanks",
    ]) {
        ("credits", "Credits")
    } else if has_token(&["usage", "guidelines", "rules"]) {
        ("usage", "Usage")
    } else if has_token(&[
        "notice",
        "notices",
        "thirdparty",
        "third",
        "legal",
        "copyright",
        "disclaimer",
    ]) {
        // Avoid false positives on bare "third" unless paired with "party"
        if tokens.contains(&"third")
            && !tokens.contains(&"party")
            && !has_token(&["notice", "notices", "legal", "copyright", "disclaimer", "thirdparty"])
        {
            return None;
        }
        ("notice", "Notice")
    } else {
        return None;
    };

    // Build a clean human title preserving author/qualifier suffixes (e.g. license-jonesing4space.txt -> "License · Jonesing4Space")
    let suffix_parts: Vec<String> = tokens
        .iter()
        .filter(|t| {
            !matches!(
                **t,
                "license"
                    | "licence"
                    | "copying"
                    | "eula"
                    | "permission"
                    | "permissions"
                    | "perms"
                    | "credit"
                    | "credits"
                    | "usage"
                    | "notice"
                    | "notices"
                    | "legal"
                    | "txt"
                    | "md"
            )
        })
        .map(|t| {
            if *t == "jonesing4space" {
                "Jonesing4Space".to_string()
            } else {
                let mut ch = t.chars();
                match ch.next() {
                    Some(first) => format!("{}{}", first.to_ascii_uppercase(), ch.as_str()),
                    None => String::new(),
                }
            }
        })
        .filter(|s| !s.is_empty())
        .collect();

    let title = if suffix_parts.is_empty() {
        base_label.to_string()
    } else {
        format!("{base_label} · {}", suffix_parts.join(" "))
    };
    Some((kind, title))
}

fn kind_priority(kind: &str) -> u8 {
    match kind {
        "license" => 0,
        "permissions" => 1,
        "credits" => 2,
        "usage" => 3,
        _ => 4,
    }
}

/// Scans an installed mod directory (up to depth 2) for files matching license,
/// permissions, credits, usage, attribution, or third-party notices.
pub fn read_legal_docs(root: &Path) -> Vec<ModLegalDoc> {
    if !root.is_dir() {
        return Vec::new();
    }
    const MAX_DOCS: usize = 12;
    const MAX_BYTES: u64 = 64 * 1024;
    let mut found: Vec<(u8, String, ModLegalDoc)> = Vec::new();
    let mut seen_paths = std::collections::HashSet::new();

    let mut dirs_to_visit: Vec<(std::path::PathBuf, String, u8)> =
        vec![(root.to_path_buf(), String::new(), 0)];
    while let Some((dir, rel_prefix, depth)) = dirs_to_visit.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let lower = name.to_ascii_lowercase();
            let rel = if rel_prefix.is_empty() {
                name.clone()
            } else {
                format!("{rel_prefix}/{name}")
            };

            if ft.is_dir() {
                if depth < 2
                    && !matches!(
                        lower.as_str(),
                        ".git" | "node_modules" | "paks" | "content" | "binaries"
                    )
                {
                    dirs_to_visit.push((entry.path(), rel, depth + 1));
                }
                continue;
            }
            if !ft.is_file() {
                continue;
            }

            let Some((kind, title)) = classify_legal_filename(&lower) else {
                continue;
            };

            let path = entry.path();
            if let Ok(canon) = std::fs::canonicalize(&path) {
                if !seen_paths.insert(canon) {
                    continue;
                }
            }

            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let truncated = meta.len() > MAX_BYTES;
            let mut buf = Vec::new();
            if std::fs::File::open(&path)
                .ok()
                .and_then(|f| f.take(MAX_BYTES).read_to_end(&mut buf).ok())
                .is_none()
            {
                continue;
            }
            // Reject binary files containing NUL bytes
            if buf.is_empty() || buf.contains(&0) {
                continue;
            }
            let content = String::from_utf8_lossy(&buf)
                .trim_start_matches('\u{feff}')
                .replace("\r\n", "\n")
                .trim()
                .to_string();
            if content.is_empty() {
                continue;
            }

            found.push((
                kind_priority(kind),
                rel.to_ascii_lowercase(),
                ModLegalDoc {
                    filename: name,
                    relative_path: rel,
                    kind: kind.to_string(),
                    title,
                    content,
                    truncated,
                },
            ));
        }
    }

    // Also include embedded legal/credits documents from unified dragonwilds-sync.json (v2)
    if let Some(sync_doc) = crate::sync_manifest::read_from_dir(root) {
        let existing_names: std::collections::HashSet<String> = found
            .iter()
            .map(|(_, _, d)| d.filename.to_ascii_lowercase())
            .collect();
        for embedded in crate::sync_manifest::to_legal_docs(&sync_doc) {
            if existing_names.contains(&embedded.filename.to_ascii_lowercase()) {
                continue;
            }
            found.push((
                kind_priority(&embedded.kind),
                embedded.relative_path.to_ascii_lowercase(),
                embedded,
            ));
        }
    }

    found.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    found.truncate(MAX_DOCS);
    found.into_iter().map(|(_, _, doc)| doc).collect()
}

/// Updates the local `version` field in `mod.json` and/or `ID.txt` inside a mod folder
/// so the on-disk version matches the official announced version from Nexus/CurseForge/GitHub.
pub fn write_local_mod_version(root: &Path, new_version: &str) -> crate::AppResult<Vec<String>> {
    let ver = new_version.trim();
    if ver.is_empty()
        || ver.len() > 64
        || ver.chars().any(|c| c.is_control() || c == '\r' || c == '\n')
    {
        return Err(crate::AppError::Config("Invalid version string.".into()));
    }
    if !root.is_dir() {
        return Ok(Vec::new());
    }
    let mut updated = Vec::new();

    // 1. Update mod.json if present
    let mod_json_path = root.join("mod.json");
    if mod_json_path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&mod_json_path) {
            if let Ok(mut doc) = serde_json::from_str::<serde_json::Value>(raw.trim_start_matches('\u{feff}')) {
                if let Some(obj) = doc.as_object_mut() {
                    obj.insert("version".into(), serde_json::Value::String(ver.to_owned()));
                    let formatted = serde_json::to_string_pretty(&doc)?;
                    let tmp = tempfile::NamedTempFile::new_in(root)?;
                    std::fs::write(tmp.path(), format!("{formatted}\n"))?;
                    tmp.persist(&mod_json_path)
                        .map_err(|e| crate::AppError::Io(e.error))?;
                    updated.push("mod.json".into());
                }
            }
        }
    }

    // 2. Update ID.txt (case-insensitive search in root) if present
    if let Ok(entries) = std::fs::read_dir(root) {
        let id_path = entries
            .flatten()
            .find(|e| {
                e.file_type().is_ok_and(|k| k.is_file())
                    && e.file_name().to_string_lossy().eq_ignore_ascii_case("id.txt")
            })
            .map(|e| e.path());
        if let Some(id_path) = id_path {
            if let Ok(raw) = std::fs::read_to_string(&id_path) {
                let bom = raw.starts_with('\u{feff}');
                let nl = if raw.contains("\r\n") || !raw.contains('\n') {
                    "\r\n"
                } else {
                    "\n"
                };
                let body = raw.trim_start_matches('\u{feff}');
                let mut replaced = false;
                let mut lines: Vec<String> = Vec::new();
                for line in body.lines() {
                    let trimmed = line.trim();
                    let lower = trimmed.to_ascii_lowercase();
                    if let Some((k, _)) = trimmed.split_once(':').or_else(|| trimmed.split_once('=')) {
                        let key_norm: String = k
                            .chars()
                            .filter(|c| c.is_ascii_alphanumeric())
                            .map(|c| c.to_ascii_lowercase())
                            .collect();
                        if matches!(key_norm.as_str(), "version" | "installedversion") {
                            let sep = if trimmed.contains(':') { ":" } else { "=" };
                            lines.push(format!("{}{} {}", k.trim(), sep, ver));
                            replaced = true;
                            continue;
                        }
                    }
                    if lower.starts_with("version:") {
                        lines.push(format!("Version: {ver}"));
                        replaced = true;
                        continue;
                    }
                    lines.push(line.to_string());
                }
                if !replaced {
                    lines.push(format!("Version: {ver}"));
                }
                let mut out = String::new();
                if bom {
                    out.push('\u{feff}');
                }
                out.push_str(&lines.join(nl));
                out.push_str(nl);
                let tmp = tempfile::NamedTempFile::new_in(root)?;
                std::fs::write(tmp.path(), out)?;
                tmp.persist(&id_path)
                    .map_err(|e| crate::AppError::Io(e.error))?;
                updated.push(
                    id_path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_string(),
                );
            }
        }
    }

    // 3. Update dragonwilds-sync.json (v2) if present
    if let Ok(true) = crate::sync_manifest::update_version_in_dir(root, ver) {
        updated.push(crate::sync_manifest::FILE.into());
    }

    Ok(updated)
}

fn read_license_file(root: &Path) -> (Option<String>, Option<String>) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return (None, None);
    };
    let mut best: Option<std::path::PathBuf> = None;
    let mut inferred_author: Option<String> = None;
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|k| k.is_file()) {
            continue;
        }
        let lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if lower == "license-jonesing4space.txt" {
            best = Some(entry.path());
            inferred_author = Some("Jonesing4Space".into());
            break;
        }
        if best.is_none()
            && matches!(
                lower.as_str(),
                "license" | "license.txt" | "license.md" | "licence.txt" | "permissions.txt"
            )
            || (best.is_none() && lower.starts_with("license-") && lower.ends_with(".txt"))
        {
            if let Some(stem) = lower
                .strip_prefix("license-")
                .and_then(|s| s.strip_suffix(".txt"))
            {
                let cleaned = stem.trim();
                if cleaned.len() >= 2
                    && !matches!(cleaned, "mit" | "gpl" | "gplv3" | "apache" | "bsd" | "cc" | "mpl")
                {
                    inferred_author = Some(cleaned.to_string());
                }
            }
            best = Some(entry.path());
        }
    }
    let Some(path) = best else {
        return (None, inferred_author);
    };
    let mut buf = Vec::new();
    if std::fs::File::open(&path)
        .ok()
        .and_then(|f| f.take(4096).read_to_end(&mut buf).ok())
        .is_none()
    {
        return (None, inferred_author);
    }
    let text = String::from_utf8_lossy(&buf);
    if inferred_author.is_none() {
        for line in text.lines().take(20) {
            let trimmed = line.trim();
            let low = trimmed.to_ascii_lowercase();
            if low.contains("jonesing4space") {
                inferred_author = Some("Jonesing4Space".into());
                break;
            }
            if let Some(rest) = low.strip_prefix("copyright") {
                let tail = trimmed[trimmed.len() - rest.len()..]
                    .trim_start_matches(|c: char| !c.is_ascii_alphabetic() && c != '(')
                    .trim_start_matches("(c)")
                    .trim_start_matches("(C)")
                    .trim_start_matches(|c: char| c.is_ascii_digit() || matches!(c, ' ' | '-' | ',' | '©' | '.'))
                    .trim();
                let candidate = tail
                    .split(['.', ',', '|', '\t'])
                    .next()
                    .unwrap_or("")
                    .trim();
                if (2..=48).contains(&candidate.len())
                    && !candidate.to_ascii_lowercase().starts_with("all rights")
                {
                    inferred_author = Some(candidate.to_string());
                    break;
                }
            }
        }
    }
    let summary: Vec<&str> = text
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.chars().all(|c| c == '=' || c == '-' || c == '*'))
        .take(3)
        .collect();
    if summary.is_empty() {
        return (None, inferred_author);
    }
    let joined = summary.join(" · ");
    (Some(joined.chars().take(240).collect()), inferred_author)
}

fn read_json_manifest(root: &Path) -> Option<LocalMeta> {
    let path = ["mod.json", "manifest.json", "info.json"]
        .into_iter()
        .map(|name| root.join(name))
        .find(|p| p.is_file())?;
    let mut buf = Vec::new();
    std::fs::File::open(&path)
        .ok()?
        .take(128 * 1024)
        .read_to_end(&mut buf)
        .ok()?;
    let slice = buf.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&buf);
    let val: serde_json::Value = serde_json::from_slice(slice).ok()?;
    let obj = val.as_object()?;
    let str_field = |keys: &[&str]| {
        keys.iter()
            .find_map(|k| obj.get(*k).and_then(|v| v.as_str()))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let author = str_field(&["author", "creator", "by", "maintainer"]).or_else(|| {
        obj.get("authors")
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.iter().find_map(|x| x.as_str()))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    });
    let mut requires = Vec::new();
    for key in ["requires", "dependencies", "required"] {
        if let Some(arr) = obj.get(key).and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(s) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    if !requires.iter().any(|r: &String| r.eq_ignore_ascii_case(s)) {
                        requires.push(s.to_owned());
                    }
                }
            }
        } else if let Some(s) = obj.get(key).and_then(|v| v.as_str()) {
            for part in s.split([',', ';']).map(str::trim).filter(|p| !p.is_empty()) {
                if !requires.iter().any(|r: &String| r.eq_ignore_ascii_case(part)) {
                    requires.push(part.to_owned());
                }
            }
        }
    }
    Some(LocalMeta {
        id: str_field(&["id", "modId", "mod_id"]),
        name: str_field(&["name", "displayName", "title"]),
        author,
        version: str_field(&["version", "version_number"]),
        license: str_field(&["license", "licence", "permissions"]),
        requires,
    })
}

fn read_text_header_clues(root: &Path) -> (Option<String>, Option<String>, Option<i64>) {
    let candidates = [
        root.join("README.md"),
        root.join("README.txt"),
        root.join("readme.txt"),
        root.join("Scripts").join("main.lua"),
        root.join("scripts").join("main.lua"),
    ];
    let mut author: Option<String> = None;
    let mut github_repo: Option<String> = None;
    let mut nexus_id: Option<i64> = None;

    for path in candidates {
        if !path.is_file() {
            continue;
        }
        let mut buf = Vec::new();
        if std::fs::File::open(&path)
            .ok()
            .and_then(|f| f.take(4096).read_to_end(&mut buf).ok())
            .is_none()
        {
            continue;
        }
        let text = String::from_utf8_lossy(&buf);
        for raw_line in text.lines().take(40) {
            let line = raw_line
                .trim()
                .trim_start_matches("--")
                .trim_start_matches("//")
                .trim_start_matches('#')
                .trim_start_matches('*')
                .trim();
            if line.is_empty() {
                continue;
            }
            if author.is_none() {
                let low = line.to_ascii_lowercase();
                for prefix in ["author:", "author =", "created by:", "by:", "mod by:"] {
                    if let Some(rest) = low.strip_prefix(prefix) {
                        let value = line[line.len() - rest.len()..]
                            .trim()
                            .trim_matches(|c| matches!(c, '"' | '\'' | '*' | '`'))
                            .trim();
                        if (2..=48).contains(&value.len()) && !value.contains("://") {
                            author = Some(value.to_string());
                            break;
                        }
                    }
                }
            }
            if github_repo.is_none() {
                for word in line.split_whitespace() {
                    let clean = word.trim_matches(|c| matches!(c, '(' | ')' | '<' | '>' | '"' | '\'' | ',' | '.'));
                    if let Some(repo) = github_page(clean) {
                        github_repo = Some(repo);
                        break;
                    }
                }
            }
            if nexus_id.is_none() {
                if let Some(idx) = line.find("nexusmods.com/runescapedragonwilds/mods/") {
                    let rest = &line[idx + "nexusmods.com/runescapedragonwilds/mods/".len()..];
                    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
                    if let Ok(id) = digits.parse::<i64>() {
                        if id > 0 {
                            nexus_id = Some(id);
                        }
                    }
                }
            }
        }
        if author.is_some() && (github_repo.is_some() || nexus_id.is_some()) {
            break;
        }
    }
    (author, github_repo, nexus_id)
}

fn merge_local(id: &mut ModIdentity, root: &Path) {
    if let Some(sync_doc) = crate::sync_manifest::read_from_dir(root) {
        let sync_id = crate::sync_manifest::to_mod_identity(&sync_doc);
        if id.name.is_none() {
            id.name = sync_id.name;
        }
        if id.author.is_none() {
            id.author = sync_id.author;
        }
        if id.version.is_none() {
            id.version = sync_id.version;
        }
        if id.provider.is_none() {
            id.provider = sync_id.provider;
        }
        if id.project_url.is_none() {
            id.project_url = sync_id.project_url;
        }
        if id.github_repo.is_none() {
            id.github_repo = sync_id.github_repo;
        }
        if id.github_asset.is_none() {
            id.github_asset = sync_id.github_asset;
        }
        if id.project_id.is_none() {
            id.project_id = sync_id.project_id;
        }
        if id.file_id.is_none() {
            id.file_id = sync_id.file_id;
        }
        if id.runtime_role.is_none() {
            id.runtime_role = sync_id.runtime_role;
        }
        if id.hotload.is_none() {
            id.hotload = sync_id.hotload;
        }
        if id.license.is_none() {
            id.license = sync_id.license;
        }
        for req in sync_id.requires {
            if !id.requires.iter().any(|r| r.eq_ignore_ascii_case(&req)) {
                id.requires.push(req);
            }
        }
    }
    if let Some(meta) = read_json_manifest(root) {
        if id.author.is_none() {
            id.author = meta.author;
        }
        if id.version.is_none() {
            id.version = meta.version;
        }
        if id.license.is_none() {
            id.license = meta.license;
        }
        for req in meta.requires {
            if !id.requires.iter().any(|r| r.eq_ignore_ascii_case(&req)) {
                id.requires.push(req);
            }
        }
    }
    let (lic_text, lic_author) = read_license_file(root);
    if id.license.is_none() {
        id.license = lic_text;
    }
    if id.author.is_none() {
        id.author = lic_author;
    }
    if id.author.is_none() || (id.github_repo.is_none() && id.project_id.is_none()) {
        let (hdr_author, hdr_repo, hdr_nexus_id) = read_text_header_clues(root);
        if id.author.is_none() {
            id.author = hdr_author;
        }
        if id.github_repo.is_none() {
            id.github_repo = hdr_repo;
        }
        if id.project_id.is_none() {
            if let Some(nid) = hdr_nexus_id {
                id.provider = Some("nexus".into());
                id.project_id = Some(nid);
                id.project_url = Some(format!(
                    "https://www.nexusmods.com/runescapedragonwilds/mods/{nid}"
                ));
            }
        }
    }
}

fn is_generated_temp_folder(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    uuid::Uuid::parse_str(name).is_ok()
        || lower.starts_with(".tmp")
        || lower.starts_with(".sync-")
        || lower.starts_with("unit-")
        || lower.starts_with("__fomod")
}

/// Returns ONLY an explicitly declared mod ID (from `ID.txt`, `dragonwilds-sync.json`,
/// `mod.json`'s `id`/`modId` field, or built-in `SettingsMenu`). Never synthesizes an ID
/// from a staging UUID or parent folder name.
pub fn read_declared_id(root: &Path) -> Option<String> {
    let id = read(root)?;
    match id.source_kind.as_deref() {
        Some("id_txt" | "sync_manifest" | "mod_json" | "builtin") if !id.mod_id.is_empty() => {
            Some(id.mod_id)
        }
        _ => None,
    }
}

pub fn read(root: &Path) -> Option<ModIdentity> {
    let is_settings_menu_dir = root
        .file_name()
        .is_some_and(|n| n.eq_ignore_ascii_case("SettingsMenu"));
    let mut markers = std::fs::read_dir(root).ok()?.flatten().filter(|entry| {
        entry.file_name().eq_ignore_ascii_case("ID.txt")
            && entry.file_type().is_ok_and(|kind| kind.is_file())
    });
    if let Some(marker) = markers.next() {
        if markers.next().is_some() {
            return None;
        }
        let mut buffer = Vec::new();
        const LIMIT: u64 = 16 * 1024;
        std::fs::File::open(marker.path())
            .ok()?
            .take(LIMIT + 1)
            .read_to_end(&mut buffer)
            .ok()?;
        if buffer.len() as u64 > LIMIT {
            return None;
        }
        let mut parsed = parse(std::str::from_utf8(&buffer).ok()?)?;
        let is_sm = is_settings_menu_dir || parsed.mod_id.eq_ignore_ascii_case("SettingsMenu");
        if is_sm {
            if parsed.github_repo.is_none() {
                parsed.github_repo = Some(crate::loader_setup::SETTINGS_MENU_REPO.into());
            }
            if parsed.version.is_none() {
                let dll = root.join("dlls/main.dll");
                if dll.is_file() {
                    parsed.version = crate::loader_setup::file_version(&dll)
                        .or_else(|| crate::loader_setup::settings_menu_log_version(root, &dll));
                }
            }
        }
        merge_local(&mut parsed, root);
        return Some(parsed);
    }
    let dll = root.join("dlls/main.dll");
    if is_settings_menu_dir && dll.is_file() {
        let version = crate::loader_setup::file_version(&dll)
            .or_else(|| crate::loader_setup::settings_menu_log_version(root, &dll));
        let mut sm = ModIdentity {
            mod_id: "SettingsMenu".into(),
            name: Some("Settings Menu".into()),
            author: Some("Jonesing4Space".into()),
            version,
            provider: Some("nexus".into()),
            project_url: Some("https://www.nexusmods.com/runescapedragonwilds/mods/939".into()),
            github_repo: Some(crate::loader_setup::SETTINGS_MENU_REPO.into()),
            github_asset: None,
            project_id: Some(939),
            file_id: None,
            runtime_role: Some("both".into()),
            hotload: None,
            license: None,
            requires: Vec::new(),
            source_kind: Some("builtin".into()),
        };
        merge_local(&mut sm, root);
        return Some(sm);
    }
    if let Some(sync_doc) = crate::sync_manifest::read_from_dir(root) {
        let mut parsed = crate::sync_manifest::to_mod_identity(&sync_doc);
        parsed.source_kind = Some("sync_manifest".into());
        merge_local(&mut parsed, root);
        return Some(parsed);
    }
    let json_meta = read_json_manifest(root);
    let (lic_file, lic_author) = read_license_file(root);
    let (hdr_author, hdr_repo, hdr_nexus_id) = read_text_header_clues(root);
    if json_meta.is_some()
        || lic_file.is_some()
        || lic_author.is_some()
        || hdr_author.is_some()
        || hdr_repo.is_some()
        || hdr_nexus_id.is_some()
    {
        let folder = root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let meta = json_meta.unwrap_or_default();
        let explicit_json_id = meta.id.filter(|s| !s.trim().is_empty());
        let (mod_id, source_kind) = match explicit_json_id {
            Some(id) => (id, "mod_json"),
            None => {
                let safe_folder = if is_generated_temp_folder(&folder) {
                    String::new()
                } else {
                    folder.clone()
                };
                (safe_folder, "inferred")
            }
        };
        let display_name = meta
            .name
            .or_else(|| (!mod_id.is_empty()).then(|| mod_id.clone()));
        return Some(ModIdentity {
            mod_id,
            name: display_name,
            author: meta.author.or(lic_author).or(hdr_author),
            version: meta.version,
            provider: hdr_nexus_id.map(|_| "nexus".into()),
            project_url: hdr_nexus_id.map(|nid| {
                format!("https://www.nexusmods.com/runescapedragonwilds/mods/{nid}")
            }),
            github_repo: hdr_repo,
            github_asset: None,
            project_id: hdr_nexus_id,
            file_id: None,
            runtime_role: None,
            hotload: None,
            license: meta.license.or(lic_file),
            requires: meta.requires,
            source_kind: Some(source_kind.into()),
        });
    }
    None
}

impl ModIdentity {
    pub fn nexus_id(&self) -> Option<i64> {
        (self.provider.as_deref() == Some("nexus")).then_some(self.project_id).flatten()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn github_is_independent_of_store_identity() {
        let id = parse("ModId: One\nVersion: 1.0\nGitHub URL = https://github.com/Studio/Tools/releases/tag/v1?x\nGitHubAsset: One.zip\nNexus: https://www.nexusmods.com/runescapedragonwilds/mods/42").unwrap();
        assert_eq!(id.github_repo.as_deref(), Some("Studio/Tools"));
        assert_eq!(id.github_asset.as_deref(), Some("One.zip"));
        assert_eq!(id.nexus_id(), Some(42));
        let plain = parse("LocalName\nhttps://github.com/X/Y.git").unwrap();
        assert_eq!(plain.mod_id, "LocalName");
        assert_eq!(plain.github_repo.as_deref(), Some("X/Y"));
        assert_eq!(parse("https://github.com/X/Y/").unwrap().mod_id, "Y");
        for bad in ["http://github.com/a/b", "https://github.com.evil/a/b",
            "https://me@github.com/a/b", "https://github.com/a/../b", "https://github.com/a/b%2fc",
            "https://github.com/a/b/issues/4", "https://github.com:888/a/b"] {
            assert!(parse(&format!("ModID: ok\nProjectURL: {bad}")).unwrap().github_repo.is_none());
        }
    }

    #[test]
    fn reads_both_formats_and_keeps_provider_ids_distinct() {
        assert_eq!(parse("\u{feff}TurkeySuit\n").unwrap().mod_id, "TurkeySuit");
        let id = parse("# Sync v1\nModId: Example\nName = Display\nAuthor: Jonesing4Space\nInstalledVersion: 2\nProvider: CurseForge\nProjectID: 78\nProjectURL: https://www.curseforge.com/runescape-dragonwilds/mods/example\n").unwrap();
        assert_eq!(id.project_id, Some(78));
        assert_eq!(id.nexus_id(), None);
        assert_eq!(id.name.as_deref(), Some("Display"));
        assert_eq!(id.version.as_deref(), Some("2"));
        let id = parse("ModId: Example\nProjectURL: https://www.nexusmods.com/runescapedragonwilds/mods/123").unwrap();
        assert_eq!(id.nexus_id(), Some(123));
        assert!(parse("ModID: Example\nProjectURL: https://www.curseforge.com.example.org/runescape-dragonwilds/mods/fake").unwrap().project_url.is_none());
        assert!(parse("Author: Someone").is_none());
    }

    #[test]
    fn reads_mod_json_requires_and_license_file() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("mod.json"),
            r#"{"id":"DyeBronzeTrim","name":"Dye - Bronze Trim","author":"Jonesing4Space","version":"1.2.0","requires":["RuneSchema","DyeCore"]}"#,
        )
        .unwrap();
        std::fs::write(
            dir.path().join("license-jonesing4space.txt"),
            "Jonesing4Space Mod License\nAll rights reserved. Do not reupload without permission.\n",
        )
        .unwrap();
        let id = read(dir.path()).unwrap();
        assert_eq!(id.mod_id, "DyeBronzeTrim");
        assert_eq!(id.author.as_deref(), Some("Jonesing4Space"));
        assert_eq!(id.version.as_deref(), Some("1.2.0"));
        assert_eq!(id.requires, vec!["RuneSchema", "DyeCore"]);
        assert!(id
            .license
            .as_deref()
            .unwrap()
            .contains("Jonesing4Space Mod License"));
    }

    #[test]
    fn infers_author_and_nexus_link_from_license_and_lua_headers() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("Scripts")).unwrap();
        std::fs::write(
            dir.path().join("Scripts/main.lua"),
            "-- Author: ExampleAuthor\n-- https://www.nexusmods.com/runescapedragonwilds/mods/912\nprint('ok')\n",
        )
        .unwrap();
        let id = read(dir.path()).unwrap();
        assert_eq!(id.author.as_deref(), Some("ExampleAuthor"));
        assert_eq!(id.nexus_id(), Some(912));

        let dir2 = tempfile::tempdir().unwrap();
        std::fs::write(
            dir2.path().join("license-jonesing4space.txt"),
            "All rights reserved.\n",
        )
        .unwrap();
        let id2 = read(dir2.path()).unwrap();
        assert_eq!(id2.author.as_deref(), Some("Jonesing4Space"));
    }

    #[test]
    fn discovers_license_credits_usage_and_notice_docs_and_skips_binaries() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("license-jonesing4space.txt"),
            "Jonesing4Space License\nDo not reupload.",
        )
        .unwrap();
        std::fs::write(
            dir.path().join("CREDITS.md"),
            "# Credits\nSpecial thanks to testers.",
        )
        .unwrap();
        std::fs::write(
            dir.path().join("USAGE.txt"),
            "Install into RuneSchema/mods.",
        )
        .unwrap();
        std::fs::create_dir_all(dir.path().join("docs")).unwrap();
        std::fs::write(
            dir.path().join("docs/THIRD-PARTY-NOTICES.txt"),
            "Includes MIT helper.",
        )
        .unwrap();
        // Should be ignored: binary & ordinary scripts/manifests
        std::fs::write(dir.path().join("mod.json"), r#"{"id":"x"}"#).unwrap();
        std::fs::write(dir.path().join("license.pak"), [0u8, 1, 2, 3]).unwrap();

        let docs = read_legal_docs(dir.path());
        let names: Vec<&str> = docs.iter().map(|d| d.filename.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "license-jonesing4space.txt",
                "CREDITS.md",
                "USAGE.txt",
                "THIRD-PARTY-NOTICES.txt"
            ]
        );
        assert_eq!(docs[0].kind, "license");
        assert_eq!(docs[0].title, "License · Jonesing4Space");
        assert_eq!(docs[1].kind, "credits");
        assert_eq!(docs[2].kind, "usage");
        assert_eq!(docs[3].kind, "notice");
    }

    #[test]
    fn writes_matched_version_to_mod_json_and_id_txt() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("mod.json"),
            r#"{"id":"StainedGlass","name":"Stained Glass","version":"0.1.0-dev.3"}"#,
        )
        .unwrap();
        std::fs::write(
            dir.path().join("ID.txt"),
            "ModId: StainedGlass\r\nVersion: 0.1.0-dev.3\r\n",
        )
        .unwrap();
        let files = write_local_mod_version(dir.path(), "0.4.0").unwrap();
        assert_eq!(files, vec!["mod.json", "ID.txt"]);
        let id = read(dir.path()).unwrap();
        assert_eq!(id.version.as_deref(), Some("0.4.0"));
    }
}
