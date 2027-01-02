use crate::error::{AppError, AppResult};
use base64::Engine;
use quick_xml::events::Event;
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FomodFileMapping {
    pub source: String,
    pub destination: String,
    pub is_folder: bool,
    pub priority: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FomodFlagSet {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FomodFlagDependency {
    pub flag: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FomodPlugin {
    pub name: String,
    pub description: String,
    pub image_path: Option<String>,
    pub image_data_uri: Option<String>,
    pub default_type: String, // Required | Recommended | Optional | CouldBeUsable | NotUsable
    pub files: Vec<FomodFileMapping>,
    pub condition_flags: Vec<FomodFlagSet>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FomodGroup {
    pub name: String,
    pub group_type: String, // SelectExactlyOne | SelectAtMostOne | SelectAtLeastOne | SelectAny | SelectAll
    pub plugins: Vec<FomodPlugin>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FomodStep {
    pub name: String,
    pub visible_operator: String, // And | Or
    pub visible_flags: Vec<FomodFlagDependency>,
    pub groups: Vec<FomodGroup>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FomodConditionalPattern {
    pub operator: String, // And | Or
    pub flag_dependencies: Vec<FomodFlagDependency>,
    pub files: Vec<FomodFileMapping>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FomodConfig {
    pub module_name: String,
    pub fomod_root: String,
    pub required_files: Vec<FomodFileMapping>,
    pub steps: Vec<FomodStep>,
    pub conditional_installs: Vec<FomodConditionalPattern>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FomodSelection {
    /// step_index -> group_index -> selected plugin indices
    pub selected: HashMap<usize, HashMap<usize, Vec<usize>>>,
}

pub fn find_fomod_xml(extract_dir: &Path) -> Option<(PathBuf, PathBuf)> {
    // Accept provider wrappers above fomod/ModuleConfig.xml (case-insensitive).
    for entry in walkdir::WalkDir::new(extract_dir)
        .max_depth(10)
        .into_iter()
        .flatten()
    {
        if entry.file_type().is_file()
            && entry
                .file_name()
                .to_string_lossy()
                .eq_ignore_ascii_case("ModuleConfig.xml")
        {
            if let Some(fomod_dir) = entry.path().parent() {
                if fomod_dir
                    .file_name()
                    .map(|n| n.to_string_lossy().eq_ignore_ascii_case("fomod"))
                    .unwrap_or(false)
                {
                    let root = fomod_dir.parent().unwrap_or(extract_dir).to_path_buf();
                    return Some((root, entry.path().to_path_buf()));
                }
            }
        }
    }
    None
}

pub fn decode_xml_bytes(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (cow, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return cow.into_owned();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (cow, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return cow.into_owned();
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    // Detect UTF-16LE without BOM (lots of NUL bytes at odd indices)
    if bytes.len() >= 4 && bytes[1] == 0 && bytes[3] == 0 {
        let (cow, _, _) = encoding_rs::UTF_16LE.decode(bytes);
        return cow.into_owned();
    }
    String::from_utf8_lossy(bytes).into_owned()
}

pub fn parse_fomod(fomod_root: &Path, xml_path: &Path) -> AppResult<FomodConfig> {
    let raw = std::fs::read(xml_path)?;
    let xml = decode_xml_bytes(&raw);
    let mut config = parse_fomod_xml_str(&xml, fomod_root)?;

    // Resolve preview images into data URIs so WebView can display them directly
    for step in &mut config.steps {
        for group in &mut step.groups {
            for plugin in &mut group.plugins {
                if let Some(ref rel) = plugin.image_path {
                    if let Some(img_path) = resolve_case_insensitive_path(fomod_root, rel) {
                        if let Ok(bytes) = std::fs::read(&img_path) {
                            if bytes.len() <= 4 * 1024 * 1024 {
                                let mime = match img_path
                                    .extension()
                                    .and_then(|e| e.to_str())
                                    .unwrap_or("")
                                    .to_lowercase()
                                    .as_str()
                                {
                                    "jpg" | "jpeg" => "image/jpeg",
                                    "webp" => "image/webp",
                                    "gif" => "image/gif",
                                    _ => "image/png",
                                };
                                let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
                                plugin.image_data_uri = Some(format!("data:{mime};base64,{b64}"));
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(config)
}

pub fn parse_fomod_xml_str(xml: &str, fomod_root: &Path) -> AppResult<FomodConfig> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);

    let mut config = FomodConfig {
        module_name: String::new(),
        fomod_root: fomod_root.to_string_lossy().to_string(),
        required_files: Vec::new(),
        steps: Vec::new(),
        conditional_installs: Vec::new(),
    };

    let mut path_stack: Vec<String> = Vec::new();
    let mut current_step: Option<FomodStep> = None;
    let mut current_group: Option<FomodGroup> = None;
    let mut current_plugin: Option<FomodPlugin> = None;
    let mut current_pattern: Option<FomodConditionalPattern> = None;
    let mut current_flag_name: Option<String> = None;

    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_lowercase();
                let attrs = collect_attrs(e);
                path_stack.push(tag.clone());

                match tag.as_str() {
                    "installstep" => {
                        current_step = Some(FomodStep {
                            name: attrs.get("name").cloned().unwrap_or_else(|| "Step".into()),
                            visible_operator: "And".into(),
                            visible_flags: Vec::new(),
                            groups: Vec::new(),
                        });
                    }
                    "group" => {
                        current_group = Some(FomodGroup {
                            name: attrs.get("name").cloned().unwrap_or_else(|| "Options".into()),
                            group_type: attrs
                                .get("type")
                                .cloned()
                                .unwrap_or_else(|| "SelectAny".into()),
                            plugins: Vec::new(),
                        });
                    }
                    "plugin" => {
                        current_plugin = Some(FomodPlugin {
                            name: attrs.get("name").cloned().unwrap_or_else(|| "Option".into()),
                            description: String::new(),
                            image_path: None,
                            image_data_uri: None,
                            default_type: "Optional".into(),
                            files: Vec::new(),
                            condition_flags: Vec::new(),
                        });
                    }
                    "pattern" if in_section(&path_stack, "conditionalfileinstalls") => {
                        current_pattern = Some(FomodConditionalPattern {
                            operator: "And".into(),
                            flag_dependencies: Vec::new(),
                            files: Vec::new(),
                        });
                    }
                    "dependencies" => {
                        if let Some(op) = attrs.get("operator") {
                            if in_section(&path_stack, "visible") {
                                if let Some(ref mut step) = current_step {
                                    step.visible_operator = op.clone();
                                }
                            } else if let Some(ref mut pat) = current_pattern {
                                pat.operator = op.clone();
                            }
                        }
                    }
                    "flag" if in_section(&path_stack, "conditionflags") => {
                        current_flag_name = attrs.get("name").cloned();
                    }
                    "file" | "folder" => {
                        handle_file_tag(
                            &tag,
                            &attrs,
                            &path_stack,
                            &mut config,
                            &mut current_plugin,
                            &mut current_pattern,
                        );
                    }
                    "image" => {
                        if let Some(ref mut p) = current_plugin {
                            if let Some(path) = attrs.get("path") {
                                if !path.trim().is_empty() {
                                    p.image_path = Some(path.clone());
                                }
                            }
                        }
                    }
                    "type" if in_section(&path_stack, "typedescriptor") => {
                        if let Some(ref mut p) = current_plugin {
                            if let Some(name) = attrs.get("name") {
                                p.default_type = name.clone();
                            }
                        }
                    }
                    "flagdependency" => {
                        let dep = FomodFlagDependency {
                            flag: attrs.get("flag").cloned().unwrap_or_default(),
                            value: attrs.get("value").cloned().unwrap_or_default(),
                        };
                        if in_section(&path_stack, "visible") {
                            if let Some(ref mut step) = current_step {
                                step.visible_flags.push(dep);
                            }
                        } else if let Some(ref mut pat) = current_pattern {
                            pat.flag_dependencies.push(dep);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(ref e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_lowercase();
                let attrs = collect_attrs(e);
                match tag.as_str() {
                    "file" | "folder" => {
                        handle_file_tag(
                            &tag,
                            &attrs,
                            &path_stack,
                            &mut config,
                            &mut current_plugin,
                            &mut current_pattern,
                        );
                    }
                    "image" => {
                        if let Some(ref mut p) = current_plugin {
                            if let Some(path) = attrs.get("path") {
                                if !path.trim().is_empty() {
                                    p.image_path = Some(path.clone());
                                }
                            }
                        }
                    }
                    "type" if in_section(&path_stack, "typedescriptor") => {
                        if let Some(ref mut p) = current_plugin {
                            if let Some(name) = attrs.get("name") {
                                p.default_type = name.clone();
                            }
                        }
                    }
                    "flagdependency" => {
                        let dep = FomodFlagDependency {
                            flag: attrs.get("flag").cloned().unwrap_or_default(),
                            value: attrs.get("value").cloned().unwrap_or_default(),
                        };
                        if in_section(&path_stack, "visible") {
                            if let Some(ref mut step) = current_step {
                                step.visible_flags.push(dep);
                            }
                        } else if let Some(ref mut pat) = current_pattern {
                            pat.flag_dependencies.push(dep);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(ref e)) => {
                let text = e.unescape().unwrap_or_default().trim().to_string();
                if text.is_empty() {
                    continue;
                }
                if let Some(current_tag) = path_stack.last() {
                    match current_tag.as_str() {
                        "modulename" => config.module_name = text,
                        "description" => {
                            if let Some(ref mut p) = current_plugin {
                                p.description = text;
                            }
                        }
                        "flag" if in_section(&path_stack, "conditionflags") => {
                            if let (Some(ref mut p), Some(flag_name)) =
                                (&mut current_plugin, current_flag_name.take())
                            {
                                p.condition_flags.push(FomodFlagSet {
                                    name: flag_name,
                                    value: text,
                                });
                            }
                        }
                        _ => {}
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_lowercase();
                match tag.as_str() {
                    "plugin" => {
                        if let (Some(ref mut g), Some(p)) =
                            (&mut current_group, current_plugin.take())
                        {
                            g.plugins.push(p);
                        }
                    }
                    "group" => {
                        if let (Some(ref mut s), Some(g)) =
                            (&mut current_step, current_group.take())
                        {
                            s.groups.push(g);
                        }
                    }
                    "installstep" => {
                        if let Some(s) = current_step.take() {
                            config.steps.push(s);
                        }
                    }
                    "pattern" => {
                        if let Some(pat) = current_pattern.take() {
                            config.conditional_installs.push(pat);
                        }
                    }
                    "flag" => {
                        current_flag_name = None;
                    }
                    _ => {}
                }
                path_stack.pop();
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(AppError::Fomod(format!("Failed to parse ModuleConfig.xml: {e}"))),
            _ => {}
        }
        buf.clear();
    }

    Ok(config)
}

fn collect_attrs(e: &quick_xml::events::BytesStart<'_>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for attr in e.attributes().flatten() {
        let k = String::from_utf8_lossy(attr.key.as_ref()).to_lowercase();
        let v = attr.unescape_value().unwrap_or_default().to_string();
        map.insert(k, v);
    }
    map
}

fn in_section(stack: &[String], name: &str) -> bool {
    stack.iter().any(|s| s == name)
}

fn handle_file_tag(
    tag: &str,
    attrs: &HashMap<String, String>,
    stack: &[String],
    config: &mut FomodConfig,
    current_plugin: &mut Option<FomodPlugin>,
    current_pattern: &mut Option<FomodConditionalPattern>,
) {
    let source = attrs.get("source").cloned().unwrap_or_default();
    if source.is_empty() {
        return;
    }
    let destination = attrs
        .get("destination")
        .cloned()
        .unwrap_or_else(|| source.clone());
    let priority = attrs
        .get("priority")
        .and_then(|p| p.parse::<i32>().ok())
        .unwrap_or(0);

    let mapping = FomodFileMapping {
        source,
        destination,
        is_folder: tag == "folder",
        priority,
    };

    if in_section(stack, "requiredinstallfiles") {
        config.required_files.push(mapping);
    } else if in_section(stack, "conditionalfileinstalls") {
        if let Some(ref mut pat) = current_pattern {
            pat.files.push(mapping);
        }
    } else if let Some(ref mut plugin) = current_plugin {
        plugin.files.push(mapping);
    }
}

pub fn evaluate_fomod_mappings(
    config: &FomodConfig,
    selection: &FomodSelection,
) -> Vec<FomodFileMapping> {
    let mut flags: HashMap<String, String> = HashMap::new();
    let mut mappings: Vec<FomodFileMapping> = config.required_files.clone();

    for (step_idx, step) in config.steps.iter().enumerate() {
        if !step.visible_flags.is_empty()
            && !dependencies_match(&step.visible_operator, &step.visible_flags, &flags)
        {
            continue;
        }
        let step_sel = selection.selected.get(&step_idx);
        for (group_idx, group) in step.groups.iter().enumerate() {
            let chosen_indices: Vec<usize> = if group.group_type.eq_ignore_ascii_case("SelectAll") {
                (0..group.plugins.len()).collect()
            } else {
                step_sel
                    .and_then(|m| m.get(&group_idx))
                    .cloned()
                    .unwrap_or_default()
            };

            for p_idx in chosen_indices {
                if let Some(plugin) = group.plugins.get(p_idx) {
                    for f in &plugin.condition_flags {
                        flags.insert(f.name.clone(), f.value.clone());
                    }
                    mappings.extend(plugin.files.clone());
                }
            }
        }
    }

    for pat in &config.conditional_installs {
        if dependencies_match(&pat.operator, &pat.flag_dependencies, &flags) {
            mappings.extend(pat.files.clone());
        }
    }

    mappings.sort_by_key(|m| m.priority);
    mappings
}

fn dependencies_match(
    operator: &str,
    deps: &[FomodFlagDependency],
    flags: &HashMap<String, String>,
) -> bool {
    if deps.is_empty() {
        return true;
    }
    let check = |d: &FomodFlagDependency| {
        let val = flags.get(&d.flag).map(|s| s.as_str()).unwrap_or("");
        val.eq_ignore_ascii_case(&d.value)
    };
    if operator.eq_ignore_ascii_case("Or") {
        deps.iter().any(check)
    } else {
        deps.iter().all(check)
    }
}

pub fn apply_fomod_to_dir(
    config: &FomodConfig,
    selection: &FomodSelection,
    output_dir: &Path,
) -> AppResult<usize> {
    let fomod_root = Path::new(&config.fomod_root);
    let mappings = evaluate_fomod_mappings(config, selection);
    std::fs::create_dir_all(output_dir)?;

    let mut copied = 0usize;
    for m in mappings {
        sanitize_relative_path(&m.source)?;
        let src_path = resolve_case_insensitive_path(fomod_root, &m.source)
            .ok_or_else(||AppError::Archive(format!("FOMOD source is missing: {}",m.source)))?;
        let safe_dest = sanitize_relative_path(&m.destination)?;
        let dst_path = if safe_dest.as_os_str().is_empty() {
            output_dir.to_path_buf()
        } else {
            output_dir.join(&safe_dest)
        };

        if m.is_folder || src_path.is_dir() {
            copied += copy_dir_recursive(&src_path, &dst_path)?;
        } else if src_path.is_file() {
            crate::server_install::guard(fomod_root, &src_path)?;
            let dst_path=if safe_dest.as_os_str().is_empty() || m.destination.ends_with(['/', '\\']) || dst_path.is_dir() {
                dst_path.join(src_path.file_name().ok_or_else(||AppError::Archive("Missing FOMOD file name.".into()))?)
            }else{dst_path};
            crate::server_install::guard(output_dir, &dst_path)?;
            if let Some(parent) = dst_path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::copy(&src_path, &dst_path)?;
            copied += 1;
        }
    }
    Ok(copied)
}

pub fn sanitize_relative_path(raw: &str) -> AppResult<PathBuf> {
    let normalized = raw.replace('\\', "/");
    // A Windows drive or alternate data stream is unsafe even on a Unix staging host.
    if normalized.contains(':') {
        return Err(AppError::Archive(format!("Unsafe path rejected: {raw}")));
    }
    let mut clean = PathBuf::new();
    for comp in Path::new(&normalized).components() {
        match comp {
            Component::Normal(p) => {
                // Trim trailing spaces/dots (invalid on Windows NTFS) from macOS/Linux-packaged archives.
                let s = p.to_string_lossy();
                let trimmed = s.trim_end_matches(['.', ' ']);
                if trimmed.is_empty() || matches!(trimmed, "." | "..") {
                    continue;
                }
                clean.push(trimmed);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::Archive(format!(
                    "Unsafe path rejected: {raw}"
                )));
            }
        }
    }
    Ok(clean)
}

pub fn resolve_case_insensitive_path(root: &Path, rel: &str) -> Option<PathBuf> {
    let safe = sanitize_relative_path(rel).ok()?;
    let canon_root = std::fs::canonicalize(root).ok()?;
    let mut current = root.to_path_buf();
    for comp in safe.components() {
        let Component::Normal(seg_os) = comp else {
            return None;
        };
        let segment = seg_os.to_string_lossy();
        let direct = current.join(seg_os);
        if direct.exists() {
            crate::server_install::guard(root, &direct).ok()?;
            current = direct;
            continue;
        }
        let entries = std::fs::read_dir(&current).ok()?;
        let matched = entries.flatten().find(|e| {
            e.file_name()
                .to_string_lossy()
                .eq_ignore_ascii_case(&segment)
        })?;
        let next = matched.path();
        crate::server_install::guard(root, &next).ok()?;
        current = next;
    }
    let canon_target = std::fs::canonicalize(&current).ok()?;
    if !canon_target.starts_with(&canon_root) {
        return None;
    }
    Some(current)
}

pub fn copy_dir_recursive(src: &Path, dst: &Path) -> AppResult<usize> {
    copy_dir_recursive_with_progress(src, dst, "", "", |_| {})
}

pub fn copy_dir_recursive_with_progress<F>(
    src: &Path,
    dst: &Path,
    mod_name: &str,
    provider: &str,
    mut on_progress: F,
) -> AppResult<usize>
where
    F: FnMut(crate::nexus::DownloadProgressEvent),
{
    use std::io::{Read, Write};
    use std::time::{Duration, Instant};

    std::fs::create_dir_all(dst)?;

    // Fast pre-scan to compute total files & total bytes for accurate progress reporting
    let mut total_files = 0usize;
    let mut total_bytes = 0u64;
    let mut entries = Vec::new();
    for entry in walkdir::WalkDir::new(src).into_iter().flatten() {
        if entry.path_is_symlink() {
            return Err(AppError::Archive("Symlinks are not allowed inside mod folders.".into()));
        }
        crate::server_install::guard(src, entry.path())?;
        let is_file = entry.file_type().is_file();
        let is_dir = entry.file_type().is_dir();
        let len = if is_file {
            entry.metadata().map(|m| m.len()).unwrap_or(0)
        } else {
            0
        };
        if is_file {
            total_files += 1;
            total_bytes = total_bytes.saturating_add(len);
        }
        entries.push((entry.into_path(), is_dir, is_file));
    }

    let emit = |on_p: &mut F, copied_bytes: u64, files_done: usize, current_file: Option<String>| {
        on_p(crate::nexus::DownloadProgressEvent {
            mod_id: 0,
            file_id: 0,
            file_name: mod_name.to_string(),
            downloaded_bytes: copied_bytes,
            total_bytes: (total_bytes > 0).then_some(total_bytes),
            status: "installing".into(),
            provider: (!provider.is_empty()).then(|| provider.to_string()),
            current_file,
            files_done: Some(files_done),
            total_files: Some(total_files),
        });
    };

    if total_files > 0 && !mod_name.is_empty() {
        emit(&mut on_progress, 0, 0, None);
    }

    let mut count = 0usize;
    let mut copied_bytes = 0u64;
    let mut last_emit = Instant::now();
    let mut buf = vec![0u8; 256 * 1024];

    for (entry_path, is_dir, is_file) in entries {
        let rel = entry_path
            .strip_prefix(src)
            .map_err(|e| AppError::Other(e.to_string()))?;
        let target = dst.join(rel);
        crate::server_install::guard(dst, &target)?;
        if is_dir {
            std::fs::create_dir_all(&target)?;
        } else if is_file {
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let rel_label = rel.to_string_lossy().replace('\\', "/");
            let mut reader = std::fs::File::open(&entry_path)?;
            let mut writer = std::fs::File::create(&target)?;
            loop {
                let n = reader.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                writer.write_all(&buf[..n])?;
                copied_bytes = copied_bytes.saturating_add(n as u64);
                if !mod_name.is_empty() && last_emit.elapsed() >= Duration::from_millis(60) {
                    last_emit = Instant::now();
                    emit(&mut on_progress, copied_bytes, count, Some(rel_label.clone()));
                }
            }
            count += 1;
            if !mod_name.is_empty()
                && (last_emit.elapsed() >= Duration::from_millis(60) || count == total_files)
            {
                last_emit = Instant::now();
                emit(&mut on_progress, copied_bytes, count, Some(rel_label));
            }
        }
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn parses_fomod_steps_flags_and_conditionals() {
        let xml = r#"
        <config>
            <moduleName>Dragonwilds Overhaul</moduleName>
            <requiredInstallFiles>
                <folder source="00_Core" destination="" priority="0" />
            </requiredInstallFiles>
            <installSteps>
                <installStep name="Choose Variant">
                    <optionalFileGroups>
                        <group name="Balance" type="SelectExactlyOne">
                            <plugins>
                                <plugin name="Vanilla Plus">
                                    <description>Light tweaks</description>
                                    <files>
                                        <file source="01_Light\Light_P.pak" destination="Light_P.pak" priority="1" />
                                    </files>
                                    <conditionFlags>
                                        <flag name="Mode">Light</flag>
                                    </conditionFlags>
                                    <typeDescriptor><type name="Recommended"/></typeDescriptor>
                                </plugin>
                                <plugin name="Hardcore">
                                    <description>Tough survival</description>
                                    <conditionFlags>
                                        <flag name="Mode">Hardcore</flag>
                                    </conditionFlags>
                                </plugin>
                            </plugins>
                        </group>
                    </optionalFileGroups>
                </installStep>
            </installSteps>
            <conditionalFileInstalls>
                <patterns>
                    <pattern>
                        <dependencies operator="And">
                            <flagDependency flag="Mode" value="Light" />
                        </dependencies>
                        <files>
                            <file source="02_Patch\LightPatch_P.pak" destination="LightPatch_P.pak" priority="5" />
                        </files>
                    </pattern>
                </patterns>
            </conditionalFileInstalls>
        </config>
        "#;

        let tmp = tempdir().unwrap();
        let cfg = parse_fomod_xml_str(xml, tmp.path()).unwrap();
        assert_eq!(cfg.module_name, "Dragonwilds Overhaul");
        assert_eq!(cfg.steps.len(), 1);
        assert_eq!(cfg.steps[0].groups[0].plugins.len(), 2);

        let mut step_map = HashMap::new();
        step_map.insert(0usize, vec![0usize]);
        let mut selected = HashMap::new();
        selected.insert(0usize, step_map);

        let mappings = evaluate_fomod_mappings(&cfg, &FomodSelection { selected });
        assert_eq!(mappings.len(), 3);
        assert_eq!(mappings[0].source, "00_Core");
        assert_eq!(mappings[1].destination, "Light_P.pak");
        assert_eq!(mappings[2].destination, "LightPatch_P.pak");
    }

    #[test]
    fn decodes_utf16le_bom_xml() {
        let sample = "<config><moduleName>TestUTF16</moduleName></config>";
        let mut bytes = vec![0xFFu8, 0xFEu8];
        for unit in sample.encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let decoded = decode_xml_bytes(&bytes);
        assert_eq!(decoded, sample);
    }

    #[test]
    fn rejects_zip_slip_paths() {
        assert!(sanitize_relative_path("../../Windows/System32/evil.dll").is_err());
        assert!(sanitize_relative_path("C:\\evil.dll").is_err());
        assert_eq!(
            sanitize_relative_path("Scripts\\main.lua").unwrap(),
            PathBuf::from("Scripts").join("main.lua")
        );
        let tmp = tempfile::tempdir().unwrap();
        assert!(resolve_case_insensitive_path(tmp.path(), "C:\\Windows\\win.ini").is_none());
        assert!(resolve_case_insensitive_path(tmp.path(), "../outside.png").is_none());
    }
}
