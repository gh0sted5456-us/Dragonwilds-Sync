//! Copy-only manager migration. Never open Vortex's live LevelDB or run collection tools.
use crate::{
    archive,
    db::Database,
    game_detect, importer, mod_identity,
    models::{GamePlatform, ModLane, ModRecord},
    server_install::{guard, hash},
    AppError, AppResult,
};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
};
fn bad(s: impl Into<String>) -> AppError {
    AppError::Config(s.into())
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Unit {
    name: String,
    folder: String,
    lane: ModLane,
    enabled: bool,
    paths: Vec<PathBuf>,
    source: String,
    version: String,
    author: String,
    project: Option<i64>,
    file: Option<i64>,
    reason: String,
    categories: Vec<String>,
}
impl Unit {
    fn new(
        folder: String,
        lane: ModLane,
        enabled: bool,
        paths: Vec<PathBuf>,
        source: String,
    ) -> Self {
        let p = &paths[0];
        let info = mod_identity::read(p);
        let name = info
            .as_ref()
            .and_then(|i| i.name.clone())
            .unwrap_or_else(|| folder.clone());
        let project = info.as_ref().and_then(|i| i.nexus_id());
        let file = info
            .as_ref()
            .filter(|_| project.is_some())
            .and_then(|i| i.file_id);
        let version = info
            .as_ref()
            .and_then(|i| i.version.clone())
            .unwrap_or_else(|| "Imported".into());
        let author = info
            .as_ref()
            .and_then(|i| i.author.clone())
            .unwrap_or_default();
        let reason = if info.as_ref().and_then(|i| i.runtime_role.as_deref()) == Some("server") {
            "Server-only package"
        } else if paths
            .iter()
            .any(|x| guard(x.parent().unwrap_or(x), x).is_err())
        {
            "Linked source. Choose the original staging folder."
        } else {
            ""
        }
        .into();
        Self {
            name,
            folder,
            lane,
            enabled,
            paths,
            source,
            project,
            file,
            version,
            author,
            reason,
            categories: vec![],
        }
    }
}
fn live(root: &Path, platform: GamePlatform, data: &Path) -> AppResult<(Vec<Unit>, GamePlatform)> {
    let scan = importer::preview_game_import(root, platform, Some(data));
    let mut rows = vec![];
    let inst = game_detect::build_installation(scan.detected_platform, root);
    let bin = Path::new(&inst.binaries_dir);
    if scan.has_ue4ss_core {
        let mut files = vec![];
        for name in [
            "ue4ss",
            "dwmapi.dll",
            "xinput1_3.dll",
            "UE4SS.dll",
            "UE4SS-settings.ini",
            "UE4SS_Signatures",
            "CustomGameConfigs",
        ] {
            let path = bin.join(name);
            if path.exists() {
                files.push(path)
            }
        }
        if !files.is_empty() {
            let mut unit = Unit::new(
                "UE4SS".into(),
                ModLane::Ue4ssCore,
                true,
                files,
                "UE4SS framework".into(),
            );
            if scan.ue4ss_core_managed {
                unit.reason = "Already managed by Sync".into()
            }
            rows.push(unit);
        }
    }
    if scan.has_runeschema_core {
        if let Some(dir) = [
            PathBuf::from(&inst.runeschema_dir),
            bin.join("Mods/RuneSchema"),
        ]
        .into_iter()
        .find(|p| p.is_dir())
        {
            let mut unit = Unit::new(
                "RuneSchema".into(),
                ModLane::RuneschemaCore,
                true,
                vec![dir],
                "RuneSchema framework".into(),
            );
            if scan.runeschema_core_managed {
                unit.reason = "Already managed by Sync".into()
            }
            if let Ok(s) = fs::read_to_string(unit.paths[0].parent().unwrap().join("mods.txt")) {
                for l in s.lines() {
                    if let Some((key, v)) = l.trim_start_matches('\u{feff}').split_once(':') {
                        if key.trim().eq_ignore_ascii_case("RuneSchema") {
                            unit.enabled = crate::server_mods::loader_flag(v.trim()).unwrap_or(true)
                        }
                    }
                }
            }
            rows.push(unit)
        }
    }
    for m in scan
        .ue4ss_mods
        .into_iter()
        .chain(scan.runeschema_mods)
        .chain(scan.pak_mods)
    {
        let mut unit = Unit::new(
            m.folder_name,
            m.lane,
            m.enabled,
            m.paths.into_iter().map(PathBuf::from).collect(),
            m.source_location,
        );
        if m.is_managed {
            unit.reason = "Already managed by Sync".into()
        }
        rows.push(unit)
    }
    Ok((rows, scan.detected_platform))
}
/// Read Vortex's open-source `vortex.deployment.json` manifests from any known Dragonwilds
/// game directory to discover custom Vortex staging paths and active deployed mod folder names.
fn read_vortex_deployment_manifests() -> (Option<PathBuf>, BTreeSet<String>) {
    let mut staging_path: Option<PathBuf> = None;
    let mut deployed_sources: BTreeSet<String> = BTreeSet::new();
    let installs = game_detect::detect_installations(None, None, None);
    for inst in installs {
        let root = PathBuf::from(&inst.root_path);
        let candidates = [
            root.join("vortex.deployment.json"),
            root.join("RSDragonwilds/vortex.deployment.json"),
            PathBuf::from(&inst.paks_dir).join("vortex.deployment.json"),
            PathBuf::from(&inst.paks_dir).join("~mods/vortex.deployment.json"),
            PathBuf::from(&inst.binaries_dir).join("vortex.deployment.json"),
            PathBuf::from(&inst.ue4ss_mods_dir).join("vortex.deployment.json"),
            PathBuf::from(&inst.runeschema_mods_dir).join("vortex.deployment.json"),
        ];
        for manifest_file in candidates {
            if !manifest_file.is_file() {
                continue;
            }
            let Ok(raw) = text_file(&manifest_file, 16 * 1024 * 1024) else {
                continue;
            };
            let Ok(doc) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            if staging_path.is_none() {
                if let Some(sp) = doc["stagingPath"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    let p = PathBuf::from(sp);
                    if p.is_absolute() && p.is_dir() && !sp.starts_with(r"\\") {
                        staging_path = Some(p);
                    }
                }
            }
            if let Some(files) = doc["files"].as_array() {
                for entry in files {
                    if let Some(src) = entry["source"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                        deployed_sources.insert(src.to_ascii_lowercase());
                    }
                }
            }
        }
    }
    (staging_path, deployed_sources)
}

fn vortex(root: &Path, platform: GamePlatform, data: &Path) -> AppResult<Vec<Unit>> {
    let (_, deployed_sources) = read_vortex_deployment_manifests();
    let mut rows = vec![];
    for e in fs::read_dir(root)? {
        let e = e?;
        let p = e.path();
        if !e.file_type()?.is_dir() || guard(root, &p).is_err() {
            continue;
        }
        let label = e.file_name().to_string_lossy().to_string();
        if label.starts_with(['.', '_']) || p.join("collection.json").exists() {
            continue;
        }
        let is_deployed = deployed_sources.contains(&label.to_ascii_lowercase());
        for mut unit in staged_folder(&p, &label, platform, data)? {
            if is_deployed {
                unit.enabled = true;
            }
            rows.push(unit);
        }
    }
    rows.sort_by_cached_key(|m| m.name.to_lowercase());
    Ok(rows)
}
fn staged_folder(
    p: &Path,
    label: &str,
    platform: GamePlatform,
    data: &Path,
) -> AppResult<Vec<Unit>> {
    let mut rows = vec![];
    let id = archive::infer_nexus_mod_id_from_filename(&label);
    let mut found = if p.join("RSDragonwilds").is_dir()
        || p.join("Binaries").is_dir()
        || p.join("Content/Paks").is_dir()
    {
        live(&p, platform, data)?.0
    } else {
        vec![]
    };
    if found.is_empty() {
        let fallback = archive::clean_mod_display_name(&label);
        let (lane, _, dir, folder, _) = archive::classify_directory(&p, &fallback);
        let trusted = match lane {
            ModLane::Ue4ssMod | ModLane::VanillaPak => true,
            ModLane::RuneschemaMod => {
                mod_identity::read(&dir).is_some()
                    || dir
                        .components()
                        .any(|c| c.as_os_str().eq_ignore_ascii_case("RuneSchema"))
            }
            _ => false,
        };
        if !trusted {
            return Ok(vec![]);
        }
        let mut unit = Unit::new(folder, lane, false, vec![dir], "Vortex staging".into());
        if p.join("fomod/ModuleConfig.xml").is_file() {
            unit.reason = "Use Install archive for FOMOD choices".into()
        }
        found.push(unit)
    }
    for mut u in found {
        u.enabled = false;
        if u.project.is_none() && mod_identity::read(&u.paths[0]).is_none() {
            u.project = id
        }
        u.source = format!("{} · {}", label, u.source);
        rows.push(u)
    }
    Ok(rows)
}

fn text_file(p: &Path, max: u64) -> AppResult<String> {
    let mut bytes = vec![];
    fs::File::open(p)?.take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Err(bad("Metadata file is too large."));
    }
    Ok(String::from_utf8_lossy(&bytes)
        .trim_start_matches('\u{feff}')
        .to_string())
}
fn ini(text: &str, key: &str) -> String {
    text.lines()
        .filter_map(|l| l.split_once('='))
        .find(|(k, _)| k.trim().eq_ignore_ascii_case(key))
        .map(|(_, v)| v.trim().trim_matches('"').to_string())
        .unwrap_or_default()
}
fn add_category(u: &mut Unit, value: &str) {
    let value = value.trim();
    if !value.is_empty()
        && value != "*"
        && value.len() <= 128
        && !u.categories.iter().any(|c| c.eq_ignore_ascii_case(value))
    {
        u.categories.push(value.to_owned())
    }
}
fn ident(x: &Value) -> String {
    x.as_str()
        .map(str::to_owned)
        .or_else(|| x.as_i64().map(|id| id.to_string()))
        .unwrap_or_default()
}
fn metadata(p: &Path) -> AppResult<Value> {
    serde_json::from_str(&text_file(p, 128 * 1024 * 1024)?).map_err(Into::into)
}
fn label_matches(u: &Unit, k: &str) -> bool {
    let test = |s: &str| {
        s.eq_ignore_ascii_case(&u.name)
            || s.eq_ignore_ascii_case(&u.folder)
            || u.paths
                .iter()
                .any(|p| p.to_string_lossy().eq_ignore_ascii_case(s))
    };
    test(k) || k.rsplit(['/', '\\', ':', '|']).next().is_some_and(test)
}
fn apply_relic(units: &mut [Unit], path: &Path) -> AppResult<()> {
    let doc = metadata(path)?;
    let categories = doc["All"]
        .as_array()
        .ok_or_else(|| bad("Expected Relic categories.json with All and Mods."))?;
    let assignments = doc["Mods"]
        .as_object()
        .ok_or_else(|| bad("Relic category assignments are missing."))?;
    let records = path.with_file_name("installed-mods.json");
    let records = if records.is_file() {
        metadata(&records)?
    } else {
        Value::Null
    };
    for (key, v) in assignments {
        let id = ident(v);
        let Some(name) = categories
            .iter()
            .find(|c| !id.is_empty() && ident(&c["Id"]) == id)
            .and_then(|c| c["Name"].as_str())
        else {
            continue;
        };
        let record = records
            .as_array()
            .or_else(|| records["Mods"].as_array())
            .and_then(|r| r.iter().find(|m| m["Key"] == *key));
        let mut matches = units.iter_mut().filter(|u| {
            label_matches(u, key)
                || record.is_some_and(|m| {
                    m["Name"].as_str().is_some_and(|n| label_matches(u, n))
                        || u.project.is_some() && m["NexusId"].as_i64() == u.project
                })
        });
        if let Some(u) = matches.next() {
            if matches.next().is_none() {
                add_category(u, name)
            }
        }
    }
    Ok(())
}
fn apply_vortex(units: &mut [Unit], path: &Path) -> AppResult<()> {
    let doc = metadata(path)?;
    if let Some(ms) = doc["mods"].as_array() {
        if !doc["info"]["domainName"]
            .as_str()
            .is_some_and(|s| s.eq_ignore_ascii_case("runescapedragonwilds"))
        {
            return Err(bad("Choose a Dragonwilds collection or Vortex state JSON."));
        }
        for m in ms {
            if let (Some(id), Some(cat)) = (
                m["source"]["modId"].as_i64(),
                m["details"]["category"].as_str(),
            ) {
                for u in units.iter_mut().filter(|u| u.project == Some(id)) {
                    add_category(u, cat)
                }
            }
        }
        return Ok(());
    }
    let state = doc.get("persistent").unwrap_or(&doc);
    let game = ["runescapedragonwilds", "rsdragonwilds", "dragonwilds"]
        .into_iter()
        .find(|g| state["mods"][*g].is_object())
        .ok_or_else(|| bad("No Dragonwilds mods in the selected Vortex state JSON."))?;
    let cats = &state["categories"][game];
    for (id, m) in state["mods"][game].as_object().unwrap() {
        let a = &m["attributes"];
        let category = ident(&a["category"]);
        let project = ident(&a["modId"]).parse::<i64>().ok();
        let name = cats[&category]["name"]
            .as_str()
            .or(cats[&category].as_str())
            .or_else(|| {
                if category.parse::<i64>().is_err() {
                    Some(category.as_str())
                } else {
                    None
                }
            });
        let folder = m["installationPath"].as_str().unwrap_or(id);
        for u in units.iter_mut() {
            if u.source
                .split(" · ")
                .next()
                .is_some_and(|s| s.eq_ignore_ascii_case(folder))
                || project.is_some() && u.project == project
                || label_matches(u, folder)
            {
                if let Some(cat) = name {
                    add_category(u, cat)
                }
            }
        }
    }
    Ok(())
}
fn mo2(
    list: &Path,
    mods_dir: Option<&str>,
    platform: GamePlatform,
    data: &Path,
) -> AppResult<Vec<Unit>> {
    if !list
        .file_name()
        .is_some_and(|n| n.eq_ignore_ascii_case("modlist.txt"))
    {
        return Err(bad("Select the modlist.txt in an MO2 profile."));
    }
    let instance = list
        .ancestors()
        .nth(3)
        .ok_or_else(|| bad("Choose profiles / profile name / modlist.txt."))?;
    let cfg = text_file(&instance.join("ModOrganizer.ini"), 2 * 1024 * 1024).unwrap_or_default();
    let game = ini(&cfg, "gameName");
    if !game.is_empty() && !game.to_lowercase().contains("dragonwilds") {
        return Err(bad("This MO2 instance is for a different game."));
    }
    let mut base = ini(&cfg, "base_directory");
    if base.is_empty() {
        base = instance.to_string_lossy().to_string()
    }
    let mut location = mods_dir
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| ini(&cfg, "mod_directory"));
    if location.is_empty() {
        location = "%BASE_DIR%/mods".into()
    }
    let mods = PathBuf::from(location.replace("%BASE_DIR%", &base));
    if !mods.is_dir() || !mods.is_absolute() {
        return Err(bad(
            "Choose the MO2 mods folder, then select the profile again.",
        ));
    }
    let mut cat = std::collections::BTreeMap::new();
    for l in text_file(&instance.join("categories.dat"), 4 * 1024 * 1024)
        .unwrap_or_default()
        .lines()
    {
        let mut cells = l.split('|');
        if let (Some(id), Some(name)) = (cells.next(), cells.next()) {
            cat.insert(id.trim().to_string(), name.trim().to_string());
        }
    }
    let list = text_file(list, 4 * 1024 * 1024)?;
    let mut rows = vec![];
    let mut section = String::new();
    for l in list
        .lines()
        .rev()
        .map(str::trim)
        .filter(|s| s.starts_with(['+', '-', '*']))
    {
        let name = l[1..].trim();
        if let Some(label) = name.strip_suffix("_separator") {
            section = label.to_string();
            continue;
        }
        if name.is_empty() || name.contains(['\\', '/', ':']) || name == ".." || name == "." {
            return Err(bad("Invalid mod folder in MO2 profile."));
        }
        let p = mods.join(name);
        guard(&mods, &p)?;
        let meta = text_file(&p.join("meta.ini"), 2 * 1024 * 1024).unwrap_or_default();
        let other = ini(&meta, "gameName");
        let reason = if l.starts_with('*') {
            "Unmanaged by MO2"
        } else if !other.is_empty() && !other.to_lowercase().contains("dragonwilds") {
            "Other game"
        } else if !p.is_dir() {
            "Missing folder"
        } else {
            ""
        };
        let mut items = if reason.is_empty() {
            staged_folder(&p, name, platform, data)?
        } else {
            vec![]
        };
        if items.is_empty() {
            let mut missing = Unit::new(
                name.into(),
                ModLane::LooseConfig,
                false,
                vec![p],
                "MO2".into(),
            );
            missing.reason = if reason.is_empty() {
                "Unrecognized layout"
            } else {
                reason
            }
            .into();
            items.push(missing)
        }
        for mut u in items {
            u.enabled = l.starts_with('+');
            u.project = u
                .project
                .or_else(|| ini(&meta, "modid").parse().ok().filter(|id| *id > 0));
            let version = ini(&meta, "version");
            if u.version == "Imported" && !version.is_empty() {
                u.version = version
            }
            for id in ini(&meta, "category").split([',', ';']) {
                if let Some(c) = cat.get(id.trim()) {
                    add_category(&mut u, c)
                }
            }
            add_category(&mut u, &section);
            rows.push(u)
        }
    }
    Ok(rows)
}

const LIMIT: u64 = 8 * 1024 * 1024;
fn manifest(path: &Path) -> AppResult<Value> {
    let mut bytes = vec![];
    let matches = |n: &str| {
        n.rsplit(['/', '\\'])
            .next()
            .is_some_and(|s| s.eq_ignore_ascii_case("collection.json"))
    };
    match path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase()
        .as_str()
    {
        "json" => {
            fs::File::open(path)?
                .take(LIMIT + 1)
                .read_to_end(&mut bytes)?;
        }
        "zip" => {
            let mut z =
                zip::ZipArchive::new(fs::File::open(path)?).map_err(|e| bad(e.to_string()))?;
            for i in 0..z.len() {
                let f = z.by_index(i).map_err(|e| bad(e.to_string()))?;
                if matches(f.name()) {
                    f.take(LIMIT + 1).read_to_end(&mut bytes)?;
                    break;
                }
            }
        }
        "7z" => {
            let temp = tempfile::tempdir()?;
            sevenz_rust::decompress_file_with_extract_fn(
                path,
                temp.path(),
                |entry, mut reader, _| {
                    if matches(entry.name()) && bytes.is_empty() {
                        std::io::Read::by_ref(&mut reader)
                            .take(LIMIT + 1)
                            .read_to_end(&mut bytes)
                            .map_err(sevenz_rust::Error::io)?;
                        return Ok(false);
                    }
                    std::io::copy(reader, &mut std::io::sink()).map_err(sevenz_rust::Error::io)?;
                    Ok(true)
                },
            )
            .map_err(|e| bad(e.to_string()))?;
        }
        _ => return Err(bad("Select collection.json, a ZIP or a 7z collection.")),
    }
    if bytes.is_empty() || bytes.len() as u64 > LIMIT {
        return Err(bad("Missing collection.json or manifest over 8 MiB."));
    }
    let doc: Value =
        serde_json::from_slice(bytes.strip_prefix(&[239, 187, 191]).unwrap_or(&bytes))?;
    if !doc["info"]["domainName"]
        .as_str()
        .is_some_and(|s| s.eq_ignore_ascii_case("runescapedragonwilds"))
    {
        return Err(bad("Choose a RuneScape Dragonwilds collection."));
    }
    crate::collection::plan(&doc, hex::encode(Sha256::digest(&bytes)))
}
fn folder(kind: &str, path: &str) -> AppResult<PathBuf> {
    let p = if !path.trim().is_empty() {
        PathBuf::from(path.trim())
    } else if kind == "relic" {
        let marker = dirs::data_local_dir()
            .unwrap_or_default()
            .join("RelicModInstaller/game-folder.txt");
        let text = fs::read_to_string(marker)
            .map_err(|_| bad("Relic has no saved path. Select your Dragonwilds game folder."))?;
        PathBuf::from(text.trim_start_matches('\u{feff}').trim().trim_matches('"'))
    } else {
        let dir = dirs::data_dir().unwrap_or_default().join("Vortex");
        ["runescapedragonwilds", "rsdragonwilds", "dragonwilds"]
            .iter()
            .map(|s| dir.join(s).join("mods"))
            .find(|p| p.is_dir())
            .or_else(|| read_vortex_deployment_manifests().0)
            .ok_or_else(|| {
                bad("No default Dragonwilds staging folder found. Choose the Mods staging folder from Vortex settings.")
            })?
    };
    if !p.is_absolute()
        || !p.is_dir()
        || p.parent().is_none()
        || p.to_string_lossy().starts_with(r"\\")
    {
        return Err(bad("Choose a local game or staging folder."));
    }
    Ok(p)
}
fn copy_source(unit: &Unit, src: &Path, dst: &Path) -> AppResult<()> {
    let base = src.parent().ok_or_else(|| bad("Cannot copy a drive."))?;
    guard(base, src)?;
    if src.is_dir() && dst.starts_with(src) {
        return Err(bad("Staging must be separate from the source."));
    }
    let mut count = 0;
    let framework = matches!(unit.lane, ModLane::RuneschemaCore | ModLane::Ue4ssCore);
    let mut prefix = dst.to_owned();
    if unit.lane == ModLane::Ue4ssCore {
        if src.is_dir() {
            prefix.push(src.file_name().unwrap())
        } else if src
            .file_name()
            .unwrap()
            .to_string_lossy()
            .to_lowercase()
            .starts_with("ue4ss")
        {
            prefix.push("ue4ss")
        }
    }
    let dst = prefix.as_path();
    for e in walkdir::WalkDir::new(src)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| {
            !(framework && e.depth() == 1 && e.file_name().eq_ignore_ascii_case("mods"))
        })
    {
        let e = e.map_err(|err| bad(err.to_string()))?;
        guard(base, e.path())?;
        if !e.file_type().is_file() {
            continue;
        }
        let leaf = e.file_name().to_string_lossy().to_ascii_lowercase();
        if leaf == "meta.ini"
            || leaf.ends_with(".mohidden")
            || leaf.starts_with("__folder_managed_by_vortex")
            || leaf == "vortex.deployment.json"
            || leaf.ends_with(".vortex_backup")
            || leaf.ends_with(".log")
            || leaf.ends_with(".dmp")
            || leaf.ends_with(".mdmp")
        {
            continue;
        }
        if unit.lane == ModLane::VanillaPak
            && !matches!(
                leaf.rsplit('.').next(),
                Some("pak" | "utoc" | "ucas" | "sig")
            )
        {
            continue;
        }
        let to = if src.is_file() {
            dst.join(e.file_name())
        } else {
            dst.join(e.path().strip_prefix(src).unwrap())
        };
        guard(dst, &to)?;
        fs::create_dir_all(to.parent().unwrap())?;
        let mut out = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&to)?;
        std::io::copy(&mut fs::File::open(e.path())?, &mut out)?;
        drop(out);
        if hash(e.path())? != hash(&to)? {
            return Err(bad("Source changed during copy."));
        }
        count += 1;
    }
    if count == 0 {
        return Err(bad(format!("No usable files in {}", src.display())));
    }
    Ok(())
}
fn migrate(
    db: &Database,
    stage: &Path,
    platform: GamePlatform,
    kind: &str,
    name: &str,
    units: Vec<Unit>,
) -> AppResult<String> {
    if name.trim().is_empty() || units.is_empty() {
        return Err(bad("Choose a profile name and at least one mod."));
    }
    fs::create_dir_all(stage)?;
    let work = tempfile::tempdir_in(stage)?;
    let mut dests = BTreeSet::new();
    let mut records = Vec::<(ModRecord, bool)>::new();
    for (i, u) in units.iter().enumerate() {
        if !u.reason.is_empty() {
            return Err(bad(&u.reason));
        }
        let source = work.path().join(format!("source-{i}"));
        fs::create_dir(&source)?;
        for p in &u.paths {
            copy_source(u, p, &source)?
        }
        let req = archive::InstallModRequest {
            session_id: String::new(),
            temp_extract_dir: String::new(),
            content_root: source.to_string_lossy().to_string(),
            name: u.name.clone(),
            folder_name: u.folder.clone(),
            version: u.version.clone(),
            author: u.author.clone(),
            lane: u.lane,
            is_master: false,
            archive_name: None,
            nexus_mod_id: u.project,
            nexus_file_id: u.file,
            profile_id: None,
            fomod_config: None,
            fomod_selection: None,
            store_variant: None,
            keep_extract: false,
        };
        let mut m = archive::prepare_install(&req, work.path())?;
        if !dests.insert((m.lane.as_str(), m.folder_name.to_lowercase())) {
            return Err(bad(format!(
                "Duplicate target {}. Select one version.",
                m.folder_name
            )));
        }
        m.tags.push(
            match kind {
                "relic" => "Relic",
                "mo2" => "MO2",
                _ => "Vortex",
            }
            .into(),
        );
        m.tags.extend(u.categories.iter().cloned());
        if m.lane == ModLane::VanillaPak && u.source.to_lowercase().contains("logicmods") {
            m.tags.push("LogicMods".into())
        }
        records.push((m, u.enabled))
    }
    let mods = stage.join("mods");
    fs::create_dir_all(&mods)?;
    let profile = db.create_profile(
        name.trim(),
        "Imported copies · review loaders and dependencies before deploying",
        true,
        None,
    )?;
    let mut added = vec![];
    let result = (|| -> AppResult<()> {
        db.set_profile_store(&profile.id, platform)?;
        for (mut m, enabled) in records {
            let target = mods.join(&m.id);
            let original = PathBuf::from(&m.staging_path);
            fs::rename(&original, &target)?;
            m.staging_path = target.to_string_lossy().to_string();
            added.push((m.id.clone(), target, original));
            db.insert_mod(&m, Some(&profile.id))?;
            if !enabled {
                db.set_profile_mod_enabled(&profile.id, &m.id, false)?
            }
        }
        Ok(())
    })();
    if let Err(err) = result {
        for (id, target, from) in added {
            let _ = db.delete_mod(&id);
            let _ = fs::rename(target, from);
        }
        let _ = db.delete_profile(&profile.id);
        return Err(err);
    }
    Ok(profile.id)
}
#[tauri::command]
pub async fn manager_import(
    state: tauri::State<'_, crate::AppState>,
    kind: String,
    path: String,
    selection: Option<Vec<usize>>,
    stamp: Option<String>,
    name: Option<String>,
    category_file: Option<String>,
    mods_dir: Option<String>,
) -> AppResult<Value> {
    let settings = state.get_settings()?;
    let data = state.data_dir.clone();
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        if kind == "collection" {
            return manifest(Path::new(&path));
        }
        let root = if kind == "mo2" {
            PathBuf::from(&path)
        } else {
            folder(&kind, &path)?
        };
        let (mut units, store) = match kind.as_str() {
            "mo2" => (
                mo2(&root, mods_dir.as_deref(), settings.active_platform, &data)?,
                settings.active_platform,
            ),
            "relic" | "deployed" => live(&root, settings.active_platform, &data)?,
            "vortex" => (
                vortex(&root, settings.active_platform, &data)?,
                settings.active_platform,
            ),
            _ => return Err(bad("Unknown manager.")),
        };
        if kind == "relic" {
            let location = category_file.as_ref().map(PathBuf::from).or_else(|| {
                let local = dirs::data_local_dir()?.join("RelicModInstaller");
                [
                    local.join("categories.json"),
                    root.join("categories.json"),
                    root.join("RelicModInstaller/categories.json"),
                ]
                .into_iter()
                .find(|p| p.is_file())
            });
            if let Some(p) = location {
                apply_relic(&mut units, &p)?
            }
        } else if matches!(kind.as_str(), "vortex" | "deployed") {
            if let Some(file) = category_file {
                apply_vortex(&mut units, Path::new(&file))?
            }
        }
        let digest = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(&units, store))?)
        );
        let Some(indices) = selection else {
            return Ok(json!({"stamp":digest,"path":root,"units":units,"store":store}));
        };
        if stamp.as_deref() != Some(&digest) {
            return Err(bad("Source list changed. Preview again before copying."));
        }
        let mut selected = vec![];
        for (i, u) in units.into_iter().enumerate() {
            if indices.contains(&i) {
                selected.push(u)
            }
        }
        if selected.len() != indices.len() {
            return Err(bad("Invalid selection."));
        }
        let labels = selected
            .iter()
            .map(|u| u.categories.first().cloned())
            .collect::<Vec<_>>();
        let id = migrate(
            &db,
            Path::new(&settings.staging_dir),
            store,
            &kind,
            &name.unwrap_or_default(),
            selected,
        )?;
        let mut categories = std::collections::BTreeMap::new();
        for (entry, label) in db.list_profile_mods(&id)?.into_iter().zip(labels) {
            if let Some(name) = label {
                categories.insert(entry.mod_id, name);
            }
        }
        Ok(json!({"id":id,"categories":categories}))
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn category_import_and_mo2_priority() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        let list = root.join("profiles/Normal/modlist.txt");
        fs::create_dir_all(list.parent().unwrap()).unwrap();
        fs::write(
            &list,
            "# header\n+Light\n-Dark\n-Magic_separator\n*Unknown\n",
        )
        .unwrap();
        fs::write(
            root.join("categories.dat"),
            "1|Spells|77|0\n2|Favorites|4|0",
        )
        .unwrap();
        for name in ["Light", "Dark"] {
            let p = root.join("mods").join(name);
            fs::create_dir_all(p.join("Scripts")).unwrap();
            fs::write(p.join("Scripts/main.lua"), "test").unwrap();
            fs::write(
                p.join("meta.ini"),
                "[General]\ncategory=2,1,\nversion=7.5\nmodid=29",
            )
            .unwrap();
        }
        let mut rows = mo2(&list, None, GamePlatform::Steam, root).unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[1].folder, "Dark");
        assert!(!rows[1].enabled);
        assert!(rows[2].enabled);
        assert_eq!(rows[2].categories, ["Favorites", "Spells", "Magic"]);
        let path = root.join("categories.json");
        fs::write(
            &path,
            r#"{"All":[{"Name":"Night","Id":"cat-1"}],"Mods":{"Dark":"cat-1"}}"#,
        )
        .unwrap();
        apply_relic(&mut rows, &path).unwrap();
        assert!(rows[1].categories.contains(&"Night".to_owned()));
        fs::write(&path,r#"{"persistent":{"categories":{"runescapedragonwilds":{"5":{"name":"Light spells"}}},"mods":{"runescapedragonwilds":{"Light":{"attributes":{"category":5}}}}}}"#).unwrap();
        apply_vortex(&mut rows, &path).unwrap();
        assert!(rows[2].categories.contains(&"Light spells".to_owned()));
        assert!(!rows[1].categories.contains(&"Light spells".to_owned()));
    }
    #[test]
    fn collection_details_and_game_filter() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("collection.json");
        let mut doc = json!({"info":{"name":"Travel","domainName":"runescapedragonwilds"},"mods":[{"name":"Map","source":{"type":"nexus","modId":92,"fileId":50},"optional":true},{"name":"Other","source":{"type":"manual","instructions":"read this"}}],"modRules":[{"type":"after"}]});
        fs::write(&path, doc.to_string()).unwrap();
        let m = manifest(&path).unwrap();
        assert_eq!(m["mods"][0]["project"], 92);
        assert_eq!(m["mods"][1]["notes"], "read this");
        assert_eq!(m["rules"]["after"], 1);
        doc["info"]["domainName"] = "othergame".into();
        fs::write(&path, doc.to_string()).unwrap();
        assert!(manifest(&path).is_err())
    }
    #[test]
    fn migrate_live_and_staging() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let path = root.join("mods/Woods-89-1-0-1700000000/RSDragonwilds");
        let mods = path.join("Binaries/Win64/ue4ss/Mods");
        let m = mods.join("Woods");
        fs::create_dir_all(m.join("Scripts")).unwrap();
        fs::write(m.join("Scripts/main.lua"), "dummy").unwrap();
        fs::write(mods.join("mods.txt"), "Woods : 1").unwrap();
        fs::write(
            m.join("ID.txt"),
            "ModID: Woods\nName: Extra Trees\nVersion: 1.2",
        )
        .unwrap();
        let db = Database::open_in_memory().unwrap();
        let data = root.join("data");
        let (units, platform) = live(&path, GamePlatform::Steam, &data).unwrap();
        assert_eq!(units.len(), 1);
        assert!(units[0].enabled);
        let pid = migrate(&db, &data, platform, "relic", "Copied", units).unwrap();
        let entries = db.list_profile_mods(&pid).unwrap();
        assert_eq!(entries.len(), 1);
        assert!(!entries[0].mod_record.is_master);
        assert_eq!(entries[0].mod_record.version, "1.2");
        let staged = PathBuf::from(&entries[0].mod_record.staging_path).join("Scripts/main.lua");
        fs::write(staged, "changed").unwrap();
        assert_eq!(
            fs::read_to_string(m.join("Scripts/main.lua")).unwrap(),
            "dummy"
        );
        let found = vortex(&root.join("mods"), platform, &data).unwrap();
        assert_eq!(found.len(), 1);
        assert!(!found[0].enabled);
        let v = migrate(&db, &data, platform, "vortex", "Vortex profile", found).unwrap();
        assert!(!db.list_profile_mods(&v).unwrap()[0].enabled);
    }
}
