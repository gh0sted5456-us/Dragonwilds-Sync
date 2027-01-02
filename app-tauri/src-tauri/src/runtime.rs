//! One deployment plan per installation. Loader roots stay real directories.
//! Only the individual mod folders are linked into their respective loader.
use crate::{
    db::Database,
    deployer::{
        create_dir_link, detect_pak_conflicts, format_ordered_pak_filename,
        generate_runeschema_txt, generate_ue4ss_mods_txt, is_dir_link, remove_dir_link,
        DeploySummary,
    },
    models::{
        DeploymentRecord, GamePlatform, ModLane, ModRecord, ProfileModEntry, ServerWorldRecord,
    },
    server_mods, AppError, AppResult,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};
use walkdir::WalkDir;

fn bad(message: impl Into<String>) -> AppError {
    AppError::Deploy(message.into())
}
fn key(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/").to_lowercase()
}

// A missing or ambiguous signature label must never mean "try both".
pub(crate) fn compatible(m: &ModRecord, platform: GamePlatform) -> bool {
    let label = format!("{} {}", m.name, m.archive_name.as_deref().unwrap_or(""))
        .to_ascii_lowercase()
        .replace([' ', '-', '_'], "");
    let tagged = |options: &[&str]| {
        m.tags.iter().any(|t| {
            options.contains(&t.to_ascii_lowercase().replace([' ', '-', '_'], "").as_str())
        })
    };
    let gdk = tagged(&["wingdk", "gamepass", "xbox"])
        || ["wingdk", "gamepass", "xbox"]
            .iter()
            .any(|k| label.contains(k));
    let win = tagged(&["win64", "steam", "epic"])
        || ["win64", "steam", "epic"].iter().any(|k| label.contains(k));
    match (win, gdk) {
        (true, false) => platform != GamePlatform::GamePass,
        (false, true) => platform == GamePlatform::GamePass,
        (true, true) => false,
        _ => !tagged(&["sigpack", "signatures"]) && !has_signatures(Path::new(&m.staging_path)),
    }
}

fn has_signatures(root: &Path) -> bool {
    ["ue4ss/UE4SS_Signatures", "UE4SS_Signatures"]
        .iter()
        .any(|dir| root.join(dir).is_dir())
}

fn loader_files(m: &ModRecord) -> bool {
    let root = Path::new(&m.staging_path);
    [
        "ue4ss/UE4SS.dll",
        "UE4SS.dll",
        "dwmapi.dll",
        "xinput1_3.dll",
        "version.dll",
    ]
    .iter()
    .any(|n| root.join(n).is_file())
}

fn belongs(m: &ModRecord, platform: GamePlatform, server: bool) -> bool {
    let root = Path::new(&m.staging_path);
    if m.lane == ModLane::Ue4ssCore {
        if !compatible(m, platform) {
            return false;
        }
        let client_proxy =
            root.join("dwmapi.dll").is_file() || root.join("xinput1_3.dll").is_file();
        if (server && client_proxy && !root.join("version.dll").is_file())
            || (!server && root.join("version.dll").is_file() && !client_proxy)
        {
            return false;
        }
    }
    !crate::mod_identity::read(root).is_some_and(|i| {
        matches!(
            (i.runtime_role.as_deref(), server),
            (Some("client"), true) | (Some("server"), false)
        )
    })
}

pub(crate) fn profile_entries(
    db: &Database,
    id: &str,
    platform: GamePlatform,
    server: bool,
) -> AppResult<Vec<ProfileModEntry>> {
    let mut entries = db.list_profile_mods(id)?;
    if !db.get_profile(id)?.exclude_masters {
        // Older profiles only received cores matching their initial store. Fill missing
        // defaults at deployment time without overriding explicit disabled entries.
        let known: BTreeSet<_> = entries.iter().map(|e| e.mod_id.clone()).collect();
        for m in db
            .list_all_mods()?
            .into_iter()
            .filter(|m| m.is_master && !known.contains(&m.id))
        {
            entries.push(ProfileModEntry {
                profile_id: id.into(),
                mod_id: m.id.clone(),
                enabled: true,
                sort_order: -100,
                mod_record: m,
            });
        }
    }
    // The editor must see every movable row to reorder a full lane, even when
    // an older profile contains an add-on for the other runtime.
    entries.retain(|e| {
        (!e.mod_record.is_master && e.mod_record.lane != ModLane::Ue4ssCore)
            || belongs(&e.mod_record, platform, server)
    });
    entries.sort_by_key(|e| !e.mod_record.is_master);
    Ok(entries)
}

#[derive(Default)]
pub(crate) struct Plan {
    local: BTreeSet<String>,
    server: bool,
    receiver: bool,
    pub needs_loader: bool,
    rows: BTreeMap<String, DeploymentRecord>,
    lists: BTreeMap<String, String>,
    configs: Vec<(PathBuf, ModLane, String)>,
}

impl Plan {
    pub(crate) fn config_source(&self, path: &Path) -> Option<&Path> {
        self.rows.get(&key(path)).map(|r| Path::new(&r.source_path))
    }

    fn add(&mut self, m: &ModRecord, src: &Path, dst: &Path, kind: &str) {
        self.rows.insert(
            key(dst),
            DeploymentRecord {
                source_path: src.to_string_lossy().into_owned(),
                target_path: dst.to_string_lossy().into_owned(),
                link_type: kind.into(),
                mod_id: Some(m.id.clone()),
                mod_name: Some(m.name.clone()),
                lane: Some(m.lane),
                sha256: None,
                loader: None,
            },
        );
    }

    fn list(&mut self, dst: &Path, lane: ModLane, text: String) {
        self.lists.insert(key(dst), text);
        self.rows.insert(
            key(dst),
            DeploymentRecord {
                source_path: String::new(),
                target_path: dst.to_string_lossy().into_owned(),
                link_type: "generated".into(),
                mod_id: None,
                mod_name: Some(dst.file_name().unwrap().to_string_lossy().into_owned()),
                lane: Some(lane),
                sha256: None,
                loader: None,
            },
        );
    }
}

pub(crate) fn build(
    db: &Database,
    id: &str,
    platform: GamePlatform,
    bin: &Path,
    paks: &Path,
    world: Option<&ServerWorldRecord>,
    summary: &mut DeploySummary,
) -> AppResult<Plan> {
    build_selected(db,id,platform,bin,paks,world,summary,None)
}

// A toggle must not deploy unrelated pending installs or profile settings.
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_selected(
    db: &Database, id: &str, platform: GamePlatform, bin: &Path, paks: &Path,
    world: Option<&ServerWorldRecord>, summary: &mut DeploySummary, selected: Option<&ModRecord>,
) -> AppResult<Plan> {
    let server = world.is_some();
    let receiver=server && crate::network::receives_into(db,id)?;
    // A previous manual uninstall leaves a local override. On an opted-in
    // receiver, check the actual destination instead. Existing files still win.
    let local = world
        .filter(|_|!receiver)
        .map(|w| server_mods::local(db, w))
        .transpose()?
        .unwrap_or_default();
    let mut entries = profile_entries(db, id, platform, server)?;
    entries.retain(|e| {
        belongs(&e.mod_record, platform, server) && !server_mods::local_mod(&local, &e.mod_record)
    });
    let mut pak_offset=0;
    if let Some(m)=selected {
        if !belongs(m,platform,server) || server_mods::local_mod(&local,m) {
            return Err(bad("This installation uses a different runtime or a local server copy. Review its mods first."));
        }
        pak_offset=entries.iter().take_while(|e|e.mod_id!=m.id)
            .filter(|e|e.enabled && e.mod_record.lane==ModLane::VanillaPak).count();
        entries=vec![ProfileModEntry{profile_id:id.into(),mod_id:m.id.clone(),enabled:true,sort_order:0,mod_record:m.clone()}];
    }
    let mut plan = Plan::default();
    let ue = bin.join("ue4ss");
    let mods = ue.join("Mods");
    let schema = mods.join("RuneSchema");
    let rs = schema.join("mods");
    let lane = |kind| {
        entries
            .iter()
            .filter(|e| e.mod_record.lane == kind)
            .collect::<Vec<_>>()
    };
    let lua = lane(ModLane::Ue4ssMod);
    let schema_mods = lane(ModLane::RuneschemaMod);
    let enabled = |kind| {
        lane(kind)
            .into_iter()
            .filter(|e| e.enabled)
            .map(|e| &e.mod_record)
            .collect::<Vec<_>>()
    };
    if receiver {
        let schema_needed=schema_mods.iter().any(|e|e.enabled);
        let ue_needed=schema_needed || lua.iter().any(|e|e.enabled);
        let installed=|path:PathBuf| path.metadata().is_ok_and(|m|m.is_file()&&m.len()>0);
        if ue_needed && (!installed(bin.join("version.dll")) || bin.join("dwmapi.dll").exists() || bin.join("xinput1_3.dll").exists() ||
            (!installed(ue.join("UE4SS.dll")) && enabled(ModLane::Ue4ssCore).is_empty())) {
            return Err(bad("Install or repair UE4SS with the server version.dll in Host before deploying these mods."));
        }
        if schema_needed && enabled(ModLane::RuneschemaCore).is_empty() && !installed(schema.join("dlls/main.dll")) {
            return Err(bad("Install RuneSchema in Host before deploying RuneSchema mods."));
        }
    }
    let mut cores = enabled(ModLane::Ue4ssCore);
    // A specific installed build takes precedence over a generic base. A dedicated
    // signature pack overlays only the matching architecture.
    cores.sort_by_key(|m| {
        (
            !loader_files(m),
            m.tags
                .iter()
                .any(|t| matches!(t.as_str(), "Win64" | "WinGDK")),
            &m.installed_at,
        )
    });
    let core = cores
        .iter()
        .copied()
        .filter(|m| loader_files(m))
        .next_back();
    let schema_core = enabled(ModLane::RuneschemaCore)
        .into_iter()
        .max_by_key(|m| &m.installed_at);
    let mut defaults = String::new();
    for m in cores
        .iter()
        .copied()
        .filter(|m| !loader_files(m) || core.is_some_and(|c| c.id == m.id))
    {
        let src = Path::new(&m.staging_path);
        for item in files(src)? {
            let rel = item.strip_prefix(src).unwrap();
            let path = key(rel);
            let leaf = item.file_name().unwrap().to_string_lossy().to_lowercase();
            if server && matches!(leaf.as_str(), "dwmapi.dll" | "xinput1_3.dll")
                || !server && leaf == "version.dll"
            {
                continue;
            }
            if path.starts_with("ue4ss/mods/runeschema/mods/")
                || path.starts_with("mods/runeschema/mods/")
            {
                continue;
            }
            if path == "ue4ss/mods/mods.txt" || path == "mods/mods.txt" {
                // Never write the generated profile order through a hardlink to staging.
                defaults = fs::read_to_string(&item)?;
                continue;
            }
            let dst = if path.starts_with("ue4ss_signatures/")
                || path.starts_with("customgameconfigs/")
                || path.starts_with("mods/")
            {
                ue.join(rel)
            } else {
                bin.join(rel)
            };
            if server && leaf == "version.dll" && dst.exists() {
                continue;
            }
            if path.starts_with("ue4ss/mods/") || path.starts_with("mods/") {
                let path = path.strip_prefix("ue4ss/").unwrap_or(&path);
                let folder = path.split('/').nth(1).unwrap_or("");
                if (folder == "runeschema" && schema_core.is_some())
                    || lua
                        .iter()
                        .any(|e| e.mod_record.folder_name.eq_ignore_ascii_case(folder))
                {
                    continue;
                }
            }
            plan.add(m, &item, &dst, "file");
        }
    }
    if let Some(m) = schema_core {
        for child in fs::read_dir(&m.staging_path)? {
            let child = child?;
            if child.file_name().eq_ignore_ascii_case("mods") {
                continue;
            }
            if child.file_name().eq_ignore_ascii_case("settings") && child.file_type()?.is_dir() {
                // Keep a real settings directory so no profile writes through a shared junction.
                for entry in fs::read_dir(child.path())? {
                    let entry = entry?;
                    let dest = schema.join("settings").join(entry.file_name());
                    let kind = if entry.file_type()?.is_dir() {
                        "junction"
                    } else {
                        "file"
                    };
                    plan.add(m, &entry.path(), &dest, kind);
                }
                continue;
            }
            let kind = if child.file_type()?.is_dir() {
                "junction"
            } else {
                "file"
            };
            plan.add(m, &child.path(), &schema.join(child.file_name()), kind);
        }
    }
    for (rows, dir) in [(&lua, &mods), (&schema_mods, &rs)] {
        for entry in rows.iter().filter(|e| e.enabled) {
            let m = &entry.mod_record;
            if m.folder_name.is_empty()
                || matches!(m.folder_name.as_str(), "." | "..")
                || m.folder_name.contains(['/', '\\', ':', '\r', '\n'])
                || (dir == &mods && m.folder_name.eq_ignore_ascii_case("RuneSchema"))
            {
                return Err(bad(format!("Invalid mod folder for {}", m.name)));
            }
            plan.add(
                m,
                Path::new(&m.staging_path),
                &dir.join(&m.folder_name),
                "junction",
            );
        }
    }
    let pak_entries = lane(ModLane::VanillaPak)
        .into_iter()
        .filter(|e| e.enabled)
        .collect::<Vec<_>>();
    summary.pak_conflicts = detect_pak_conflicts(&pak_entries);
    for (index, entry) in pak_entries.into_iter().enumerate() {
        let m = &entry.mod_record;
        let is_logic_mod = m.tags.iter().any(|t| t.eq_ignore_ascii_case("LogicMods"));
        let target_pak_dir = if is_logic_mod {
            paks.parent().unwrap_or(paks).join("LogicMods")
        } else {
            paks.to_path_buf()
        };
        for file in files(Path::new(&m.staging_path))? {
            let ext = file
                .extension()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase();
            if !matches!(ext.as_str(), "pak" | "utoc" | "ucas" | "sig") {
                continue;
            }
            let orig_name = file.file_name().unwrap().to_string_lossy().into_owned();
            // UE4SS BPModLoaderMod expects exact filenames inside Content/Paks/LogicMods/ without a 000_ prefix.
            let name = if is_logic_mod {
                orig_name
            } else {
                format_ordered_pak_filename(
                    &format!("{:03}_", (index + pak_offset) * 10),
                    &orig_name,
                )
            };
            if is_logic_mod || !server_mods::local_pak(&local, &name) {
                plan.add(m, &file, &target_pak_dir.join(name), "file");
            }
        }
    }
    if !server {
        for m in enabled(ModLane::LooseConfig) {
            let src = Path::new(&m.staging_path);
            for item in files(src)? {
                let rel = item.strip_prefix(src).unwrap();
                let path = key(rel);
                if path.split('/').any(|s| {
                    matches!(
                        s,
                        "ue4ss_signatures"
                            | "customgameconfigs"
                            | "mods"
                            | "ue4ss.dll"
                            | "dwmapi.dll"
                            | "version.dll"
                            | "xinput1_3.dll"
                    )
                }) {
                    return Err(bad(format!(
                        "{} contains loader files. Install them as a platform-specific package.",
                        m.name
                    )));
                }
                plan.add(m, &item, &bin.join(rel), "file");
            }
        }
    }
    if !cores.is_empty() || schema_core.is_some() || !lua.is_empty() || !schema_mods.is_empty() {
        plan.needs_loader = true;
        let generated = generate_ue4ss_mods_txt(schema_core.is_some(), &lua);
        let builtin = defaults
            .lines()
            .filter(|l| {
                l.split_once(':').is_some_and(|(k, _)| {
                    let folder = k.trim().trim_start_matches('\u{feff}');
                    !folder.eq_ignore_ascii_case("Keybinds")
                        && !folder.eq_ignore_ascii_case("RuneSchema")
                        && plan.rows.values().any(|r| {
                            r.lane == Some(ModLane::Ue4ssCore)
                                && Path::new(&r.target_path).starts_with(mods.join(folder))
                        })
                })
            })
            .collect::<Vec<_>>();
        let mut text = if builtin.is_empty() {
            generated
        } else {
            format!("{}\r\n{generated}", builtin.join("\r\n"))
        };
        // The shipped load order is a default. An explicit local choice for
        // a bundled mod must survive deployment, including Keybinds.
        let list = mods.join("mods.txt");
        if selected.is_none() && list.is_file() {
            crate::server_install::guard(bin,&list)?;
            let existing=fs::read_to_string(&list)?;
            for line in existing.lines() {
                let Some(name)=row_name(line) else {continue};
                if !crate::loader_setup::bundled_mod(&name)
                    || lua.iter().any(|e|e.mod_record.folder_name.eq_ignore_ascii_case(&name))
                    || !text.lines().any(|l|row_name(l).as_ref()==Some(&name)) {continue}
                let flag=server_mods::loader_flag(line.split_once(':').unwrap().1);
                text=server_mods::loader(&text,&name,flag,false)?;
            }
        }
        plan.list(&list, ModLane::Ue4ssCore, text);
    }
    if schema_core.is_some() || !schema_mods.is_empty() {
        plan.list(
            &rs.join("runeschema.txt"),
            ModLane::RuneschemaCore,
            generate_runeschema_txt(&schema_mods),
        );
    }
    if selected.is_some() {
        plan.rows.retain(|_, row| row.mod_id.is_some());
        plan.lists.clear();
        if plan.rows.is_empty(){return Err(bad("No deployable files found for this mod."));}
    } else {
        plan.configure(db, id, platform, bin)?;
    }
    plan.local = local;
    plan.server = server;
    plan.receiver = receiver;
    Ok(plan)
}
impl Plan {
    pub(crate) fn configure(
        &mut self,
        db: &Database,
        id: &str,
        platform: GamePlatform,
        bin: &Path,
    ) -> AppResult<()> {
        let overrides = crate::loader_config::Overrides::load(db, id, platform)?;
        let paths = crate::loader_config::paths(bin, |path| self.config_source(path).is_some());
        for ((path, lane), value) in paths
            .into_iter()
            .zip([overrides.ue4ss, overrides.runeschema])
        {
            if let Some(text) = value {
                self.configs.push((path, lane, text));
            }
        }
        Ok(())
    }
}

fn files(src: &Path) -> AppResult<Vec<PathBuf>> {
    WalkDir::new(src)
        .into_iter()
        .filter_map(|i| match i {
            Ok(e) if e.file_type().is_file() => Some(Ok(e.into_path())),
            Ok(_) => None,
            Err(e) => Some(Err(bad(e.to_string()))),
        })
        .collect()
}

fn row_name(line: &str) -> Option<String> {
    let (name, flag) = line.trim_start_matches('\u{feff}').split_once(':')?;
    server_mods::loader_flag(flag)?;
    Some(name.trim().to_lowercase())
}

// Preserve rows owned by the installation (including locally managed server mods).
// Only rows previously generated by Sync may disappear on a profile switch.
fn merge_order(
    original: Option<String>,
    generated: &str,
    old: Option<&DeploymentRecord>,
    local: &BTreeSet<String>,
    lane: ModLane,
) -> (Option<String>, crate::models::LoaderState) {
    let previous = old.and_then(|r| r.loader.as_ref());
    let prefix = if lane == ModLane::Ue4ssCore {
        "UE4SS"
    } else {
        "RuneSchema"
    };
    let mut base = previous.and_then(|s| s.original.clone()).or_else(|| {
        if old.is_none() {
            original.clone()
        } else {
            None
        }
    });
    let rows: Vec<_> = generated.lines().filter_map(row_name).collect();
    if let (Some(last), Some(text)) = (previous, original.as_ref()) {
        if text != &last.rendered {
            let preserved = text
                .lines()
                .filter(|line| {
                    !matches!(
                        *line,
                        "; Generated by Dragonwilds: Sync" | "; Built-in keybinds"
                    ) && row_name(line).is_none_or(|n| {
                        !last.rows.contains(&n) || local.contains(&format!("{prefix}:{n}"))
                            || (lane==ModLane::Ue4ssCore && crate::loader_setup::bundled_mod(&n)
                                && !last.rendered.lines().any(|prior|prior==*line))
                    })
                })
                .collect::<Vec<_>>();
            base = (!preserved.is_empty()).then(|| preserved.join("\r\n") + "\r\n");
        }
    }
    let mut rendered = String::new();
    if let Some(text) = &base {
        for line in text.lines() {
            if row_name(line).is_none_or(|n| !rows.contains(&n)) {
                rendered.push_str(line);
                rendered.push_str("\r\n");
            }
        }
    }
    rendered.push_str(generated);
    let output = if generated.is_empty() {
        base.clone()
    } else {
        Some(rendered.clone())
    };
    (
        output,
        crate::models::LoaderState {
            original: base,
            rendered,
            rows,
        },
    )
}

fn link_target(path: &Path) -> std::io::Result<PathBuf> {
    #[cfg(windows)]
    {
        junction::get_target(path)
    }
    #[cfg(not(windows))]
    {
        fs::read_link(path)
    }
}

// A user or another manager may have replaced a file since the last deploy.
pub(crate) fn owns_file(row: &DeploymentRecord) -> bool {
    let dst = Path::new(&row.target_path);
    if !dst.is_file() || dst.is_symlink() {
        return false;
    }
    match row.link_type.as_str() {
        "hardlink" => {
            let src = Path::new(&row.source_path);
            matches!(src.try_exists(), Ok(false))
                || same_file::is_same_file(src, dst).unwrap_or(false)
        }
        "copy" => row.sha256.as_ref().is_none_or(|hash| {
            crate::deployer::quick_sha256(dst).is_ok_and(|actual| &actual == hash)
        }),
        "generated" | "profile_ini" => row
            .loader
            .as_ref()
            .is_none_or(|loader| fs::read_to_string(dst).is_ok_and(|text| text == loader.rendered)),
        _ => false,
    }
}

pub(crate) fn same_link(src: &Path, dst: &Path) -> bool {
    is_dir_link(dst)
        && link_target(dst).is_ok_and(|p| {
            key(&p).trim_start_matches("//?/") == key(src).trim_start_matches("//?/")
                || src
                    .canonicalize()
                    .is_ok_and(|s| p.canonicalize().is_ok_and(|d| d == s))
        })
}

// The rollback set contains only changed files and junction targets. Never rename an
// installation, a profile directory, or a staged mod. Persist ownership last.
#[derive(Default)]
pub(crate) struct Changes {
    saved: Vec<(PathBuf, PathBuf)>,
    removed_links: Vec<(PathBuf, PathBuf)>,
    files: Vec<PathBuf>,
    links: Vec<PathBuf>,
    dirs: Vec<PathBuf>,
    done: bool,
}
impl Changes {
    // Share the same rollback semantics with setup, without exposing the link operations.
    pub(crate) fn replace_verified(&mut self, source: &Path, dest: &Path) -> AppResult<()> {
        self.ensure(dest.parent().ok_or_else(|| bad("Missing loader directory."))?)?;
        self.take(dest)?;
        let mut out = fs::File::create_new(dest)?;
        self.files.push(dest.to_owned());
        std::io::copy(&mut fs::File::open(source)?, &mut out)?;
        out.sync_all()?;
        drop(out);
        if crate::server_install::hash(source)? != crate::server_install::hash(dest)? {
            return Err(bad("Could not verify the installed loader file."));
        }
        Ok(())
    }

    pub(crate) fn commit(mut self) {
        self.done = true;
    }

    fn ensure(&mut self, p: &Path) -> AppResult<()> {
        if p.is_dir() {
            return Ok(());
        }
        if let Some(parent) = p.parent() {
            self.ensure(parent)?;
        }
        fs::create_dir(p)?;
        self.dirs.push(p.into());
        Ok(())
    }
    pub(crate) fn take(&mut self, p: &Path) -> AppResult<()> {
        if is_dir_link(p) {
            let source = link_target(p)?;
            remove_dir_link(p)?;
            self.removed_links.push((p.into(), source));
        } else if p.is_file() {
            let temp = p.with_file_name(format!(".sync-{}.tmp", uuid::Uuid::new_v4()));
            fs::rename(p, &temp)?;
            self.saved.push((p.into(), temp));
        }
        Ok(())
    }
}
impl Drop for Changes {
    fn drop(&mut self) {
        if self.done {
            for (_, tmp) in &self.saved {
                if let Ok(meta) = fs::metadata(tmp) {
                    let mut perms = meta.permissions();
                    if perms.readonly() {
                        perms.set_readonly(false);
                        let _ = fs::set_permissions(tmp, perms);
                    }
                }
                let _ = fs::remove_file(tmp);
            }
            return;
        }
        for p in self.links.iter().rev() {
            let _ = remove_dir_link(p);
        }
        for p in self.files.iter().rev() {
            let _ = fs::remove_file(p);
        }
        for p in self.dirs.iter().rev() {
            let _ = fs::remove_dir(p);
        }
        for (p, src) in self.removed_links.iter().rev() {
            let _ = create_dir_link(src, p);
        }
        for (p, tmp) in self.saved.iter().rev() {
            let _ = fs::rename(tmp, p);
        }
    }
}

impl Plan {
    pub(crate) fn apply(
        self,
        root: &Path,
        previous: Vec<DeploymentRecord>,
        summary: &mut DeploySummary,
        commit: impl FnOnce(Vec<DeploymentRecord>) -> AppResult<()>,
    ) -> AppResult<()> {
        let mut tx = Changes::default();
        commit(self.apply_in(root, previous, summary, &mut tx)?)?;
        tx.commit();
        Ok(())
    }

    pub(crate) fn apply_in(
        mut self, root: &Path, previous: Vec<DeploymentRecord>,
        summary: &mut DeploySummary, tx: &mut Changes,
    ) -> AppResult<Vec<DeploymentRecord>> {
        let mut retained = Vec::new();
        let mut old = BTreeMap::new();
        for row in previous {
            let p = Path::new(&row.target_path);
            if !p.starts_with(root) {
                continue;
            }
            let k = key(p);
            if row.link_type == "managed_dir" {
                if p.is_dir() && !is_dir_link(p) {
                    retained.push(row);
                }
                continue;
            }
            if self.server
                && (p
                    .file_name()
                    .is_some_and(|n| n.eq_ignore_ascii_case("version.dll"))
                    || (row.lane == Some(ModLane::VanillaPak)
                        && server_mods::local_pak(
                            &self.local,
                            &p.file_name().unwrap_or_default().to_string_lossy(),
                        )))
            {
                continue;
            }
            old.insert(k, row);
        }
        // Convert a previously managed RuneSchema settings junction inside the
        // same rollback transaction, before validating the child destinations.
        for (k, row) in &old {
            if row.link_type == "junction" && k.ends_with("/ue4ss/mods/runeschema/settings") {
                let dst = Path::new(&row.target_path);
                crate::server_install::guard(root, dst.parent().unwrap())?;
                if same_link(Path::new(&row.source_path), dst) {
                    tx.take(dst)?;
                }
            }
        }
        for (path, lane, text) in self.configs {
            let k = key(&path);
            self.lists.insert(k.clone(), text);
            self.rows.insert(
                k,
                DeploymentRecord {
                    link_type: "profile_ini".into(),
                    source_path: String::new(),
                    target_path: path.to_string_lossy().into(),
                    mod_id: None,
                    mod_name: Some("Profile settings".into()),
                    lane: Some(lane),
                    sha256: None,
                    loader: None,
                },
            );
        }
        // If a running loader changed its own INI, keep it intact on relaunch.
        // To adopt it, the user must review the bytes in Profile settings.
        let mut edited = Vec::new();
        // An untracked INI takes precedence over staged defaults on reset.
        for (k, row) in &old {
            if row.link_type != "profile_ini" {
                continue;
            }
            let target = Path::new(&row.target_path);
            crate::server_install::guard(root, target)?;
            if target.try_exists()? && !owns_file(row) {
                let requested = self.lists.get(k);
                let current = crate::loader_config::read(target)?;
                if requested != current.as_ref() {
                    if requested == row.loader.as_ref().map(|s| &s.rendered) {
                        summary.warnings.push(format!(
                            "Kept local edits in {}. Review them in Profile settings.",
                            target.display()
                        ));
                        edited.push(k.clone());
                        continue;
                    }
                    return Err(bad(format!("{} changed outside Sync. In the deployed profile, choose Use local file, save and deploy before switching.",target.display())));
                }
            }
            if !self.lists.contains_key(k)
                && (row.loader.as_ref().is_some_and(|l| l.original.is_some())
                    || !self.rows.contains_key(k))
            {
                self.rows.insert(k.clone(), row.clone());
            }
        }
        for k in edited {
            self.rows.remove(&k);
            retained.push(old.remove(&k).unwrap());
        }
        // A profile without a loader must also release that loader's old order.
        for (k, row) in &old {
            if row.link_type == "generated" && !self.rows.contains_key(k) {
                self.lists.insert(k.clone(), String::new());
                self.rows.insert(k.clone(), row.clone());
            }
        }
        let mut pending = Vec::new();
        for (k, mut row) in self.rows {
            let dst = PathBuf::from(&row.target_path);
            let parent = dst
                .parent()
                .ok_or_else(|| bad("Missing deployment directory"))?;
            crate::server_install::guard(root, parent)?;
            let prior = old.remove(&k);
            let src = Path::new(&row.source_path);
            let exists = dst.try_exists()? || is_dir_link(&dst);
            let mut text = None;
            if row.link_type == "profile_ini" {
                crate::server_install::guard(root, &dst)?;
                let current = crate::loader_config::read(&dst)?;
                let original = match prior.as_ref() {
                    Some(prev) if prev.link_type == "profile_ini" => {
                        prev.loader.as_ref().and_then(|l| l.original.clone())
                    }
                    Some(prev) if !exists || owns_file(prev) => None,
                    Some(_) => {
                        return Err(bad(
                            "The loader configuration is now owned by another program.",
                        ))
                    }
                    None => current.clone(),
                };
                text = self.lists.get(&k).cloned().or_else(|| original.clone());
                row.loader = Some(crate::models::LoaderState {
                    original,
                    rendered: text.clone().unwrap_or_default(),
                    rows: vec![],
                });
                if current == text && prior.as_ref().is_none_or(|p| p.link_type == "profile_ini") {
                    if self.lists.contains_key(&k) {
                        retained.push(row)
                    }
                    continue;
                }
            } else if row.link_type == "generated" {
                crate::server_install::guard(root, &dst)?;
                let current = if exists {
                    Some(fs::read_to_string(&dst)?)
                } else {
                    None
                };
                let (next, loader) = merge_order(
                    current.clone(),
                    &self.lists[&k],
                    prior.as_ref(),
                    &self.local,
                    row.lane.unwrap(),
                );
                row.loader = Some(loader);
                let releasing = self.lists[&k].is_empty();
                if next == current && prior.as_ref().is_none_or(|p| p.link_type == "generated") {
                    if !releasing {
                        retained.push(row);
                    }
                    continue;
                }
                text = next;
            } else {
                let junction = row.link_type == "junction";
                if (junction && !src.is_dir()) || (!junction && !src.is_file()) {
                    return Err(bad(format!("Missing staged mod at {}", src.display())));
                }
                if !junction {
                    crate::server_install::guard(root, &dst)?;
                }
                if exists {
                    let identical = if junction {
                        same_link(src, &dst)
                    } else {
                        same_file::is_same_file(src, &dst).unwrap_or(false)
                    };
                    if identical {
                        row.link_type = if junction { "junction" } else { "hardlink" }.into();
                        retained.push(row);
                        continue;
                    }
                    if let Some(prev) = &prior {
                        if junction && !same_link(Path::new(&prev.source_path), &dst)
                            || !junction && !owns_file(prev)
                        {
                            return Err(bad(format!(
                                "A local mod now owns {}. Review the folder first.",
                                dst.display()
                            )));
                        }
                        if prev.source_path == row.source_path
                            && prev.link_type == "copy"
                            && prev.sha256.is_some()
                            && Some(crate::deployer::quick_sha256(src)?) == prev.sha256
                        {
                            retained.push(prev.clone());
                            continue;
                        }
                    } else if self.receiver && matches!(row.lane, Some(ModLane::Ue4ssMod | ModLane::RuneschemaMod | ModLane::VanillaPak)) {
                        return Err(bad(format!("An existing server mod owns {}. Review it in Host before deploying the shared copy.",dst.display())));
                    } else if self.server
                        || matches!(row.lane, Some(ModLane::Ue4ssCore | ModLane::RuneschemaCore))
                    {
                        // An existing, untracked installation owns its runtime files.
                        continue;
                    } else {
                        return Err(bad(format!(
                            "Unmanaged file or mod at {}. Review the game folder first.",
                            dst.display()
                        )));
                    }
                }
            }
            pending.push((dst, row, text));
        }
        for row in old.into_values() {
            let dst = Path::new(&row.target_path);
            crate::server_install::guard(
                root,
                dst.parent().ok_or_else(|| bad("Invalid destination"))?,
            )?;
            if row.link_type == "junction" {
                if !same_link(Path::new(&row.source_path), dst) {
                    continue;
                }
            } else {
                crate::server_install::guard(root, dst)?;
                if !owns_file(&row) {
                    continue;
                }
            }
            tx.take(dst)?;
        }
        for (dst, mut row, text) in pending {
            tx.ensure(dst.parent().unwrap())?;
            tx.take(&dst)?;
            let src = Path::new(&row.source_path);
            match row.link_type.as_str() {
                "junction" => {
                    create_dir_link(src, &dst)
                        .map_err(|err| bad(format!("Cannot link {}: {err}", dst.display())))?;
                    tx.links.push(dst);
                    summary.junctions_created += 1;
                }
                "generated" | "profile_ini" => {
                    if let Some(text) = text {
                        tx.files.push(dst.clone());
                        fs::write(&dst, text)?;
                        summary.generated_files += 1;
                    }
                    if self.lists.get(&key(&dst)).is_none_or(String::is_empty) {
                        continue;
                    }
                }
                _ => {
                    if fs::hard_link(src, &dst).is_ok() {
                        row.link_type = "hardlink".into();
                        tx.files.push(dst);
                        summary.hardlinks_created += 1;
                    } else {
                        tx.files.push(dst.clone());
                        fs::copy(src, &dst)?;
                        row.sha256 = Some(crate::deployer::quick_sha256(src)?);
                        row.link_type = "copy".into();
                        summary.copies_created += 1;
                        summary.cross_drive_fallback_used = true;
                    }
                }
            }
            retained.push(row);
        }
        Ok(retained)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        deployer::{deploy_profile, read_manifest_for_platform},
        game_detect::build_installation,
        models::{EndorseStatus, GameInstallation},
        server_host::deploy_mods_to_server,
    };

    fn fixture(
        root: &Path,
        id: &str,
        lane: ModLane,
        master: bool,
        files: &[(&str, &str)],
    ) -> ModRecord {
        let dir = root.join("staging").join(id);
        for (name, data) in files {
            let p = dir.join(name);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, data).unwrap();
        }
        ModRecord {
            id: id.into(),
            name: id.into(),
            folder_name: id.into(),
            version: "1".into(),
            author: String::new(),
            lane,
            is_master: master,
            staging_path: dir.to_string_lossy().into_owned(),
            archive_name: None,
            nexus_mod_id: None,
            nexus_file_id: None,
            nexus_url: None,
            endorse_status: EndorseStatus::Unknown,
            launched_with_mod: false,
            fomod_choices_json: None,
            tags: vec![],
            installed_at: id.into(),
        }
    }

    fn installation(root: &Path, platform: GamePlatform) -> GameInstallation {
        let dir = root.join(platform.as_str());
        let base = if platform == GamePlatform::GamePass {
            dir.join("Content")
        } else {
            dir.clone()
        };
        fs::create_dir_all(
            base.join("RSDragonwilds/Binaries")
                .join(platform.binary_subdir()),
        )
        .unwrap();
        build_installation(platform, &dir)
    }

    #[test]
    fn profile_settings_isolate_staged_files_and_store_defaults() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let db = Database::open_in_memory().unwrap();
        let p = db.get_active_profile().unwrap().id;
        let other = db.create_profile("Other", "", false, None).unwrap().id;
        let game = installation(root, GamePlatform::Steam);
        let gp = installation(root, GamePlatform::GamePass);
        let ue = Path::new(&game.ue4ss_dir).join("UE4SS-settings.ini");
        let rs = Path::new(&game.runeschema_dir).join("settings/settings.ini");
        for record in [
            fixture(
                root,
                "Core",
                ModLane::Ue4ssCore,
                true,
                &[
                    ("ue4ss/UE4SS.dll", "core"),
                    ("ue4ss/UE4SS-settings.ini", "Key=1"),
                ],
            ),
            fixture(
                root,
                "Schema",
                ModLane::RuneschemaCore,
                true,
                &[
                    ("settings/settings.ini", "a=false"),
                    ("settings/helpers/x", "hello"),
                ],
            ),
        ] {
            db.insert_mod(&record, Some(&p)).unwrap();
        }
        deploy_profile(&db, root, &game, &p, true).unwrap();
        assert_eq!(fs::read_to_string(&ue).unwrap(), "Key=1");
        assert_eq!(fs::read_to_string(&rs).unwrap(), "a=false");
        db.save_loader_configs(
            &p,
            GamePlatform::Steam,
            r#"{"ue4ss":"Key=2","runeschema":"a=true"}"#,
        )
        .unwrap();
        for _ in 0..2 {
            deploy_profile(&db, root, &game, &p, true).unwrap();
            assert_eq!(fs::read_to_string(&ue).unwrap(), "Key=2");
            assert_eq!(fs::read_to_string(&rs).unwrap(), "a=true");
            assert_eq!(
                fs::read_to_string(root.join("staging/Schema/settings/settings.ini")).unwrap(),
                "a=false"
            );
            assert_eq!(
                fs::read_to_string(root.join("staging/Core/ue4ss/UE4SS-settings.ini")).unwrap(),
                "Key=1"
            );
        }
        deploy_profile(&db, root, &gp, &p, true).unwrap();
        assert_eq!(
            fs::read_to_string(Path::new(&gp.ue4ss_dir).join("UE4SS-settings.ini")).unwrap(),
            "Key=1"
        );
        deploy_profile(&db, root, &game, &other, true).unwrap();
        assert_eq!(fs::read_to_string(&ue).unwrap(), "Key=1");
        assert_eq!(fs::read_to_string(&rs).unwrap(), "a=false");
    }
    #[test]
    fn external_settings_survive_launch_and_can_be_adopted() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let db = Database::open_in_memory().unwrap();
        let p = db.get_active_profile().unwrap().id;
        let other = db.create_profile("Other", "", false, None).unwrap().id;
        let game = installation(root, GamePlatform::Steam);
        let ue = Path::new(&game.ue4ss_dir).join("UE4SS-settings.ini");
        fs::create_dir_all(ue.parent().unwrap()).unwrap();
        fs::write(&ue, "Key=A").unwrap();
        db.save_loader_configs(&p, GamePlatform::Steam, r#"{"ue4ss":"Key=B"}"#)
            .unwrap();
        deploy_profile(&db, root, &game, &p, true).unwrap();
        fs::write(&ue, "Key=C").unwrap();
        let summary = deploy_profile(&db, root, &game, &p, true).unwrap();
        assert!(!summary.warnings.is_empty());
        assert!(deploy_profile(&db, root, &game, &other, true).is_err());
        assert_eq!(fs::read_to_string(&ue).unwrap(), "Key=C");
        db.save_loader_configs(&p, GamePlatform::Steam, r#"{"ue4ss":"Key=C"}"#)
            .unwrap();
        deploy_profile(&db, root, &game, &p, true).unwrap();
        deploy_profile(&db, root, &game, &other, true).unwrap();
        assert_eq!(fs::read_to_string(&ue).unwrap(), "Key=A");
    }

    #[test]
    fn an_unmanaged_ini_returns_on_reset_or_purge() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let db = Database::open_in_memory().unwrap();
        let id = db.get_active_profile().unwrap().id;
        let game = installation(root, GamePlatform::Steam);
        let ue = Path::new(&game.ue4ss_dir).join("UE4SS-settings.ini");
        fs::create_dir_all(ue.parent().unwrap()).unwrap();
        fs::write(&ue, "; keep\r\nHotkey=F2\r\n").unwrap();
        for purge in [false, true] {
            db.save_loader_configs(&id, GamePlatform::Steam, r#"{"ue4ss":"Hotkey=F3"}"#)
                .unwrap();
            deploy_profile(&db, root, &game, &id, true).unwrap();
            assert_eq!(fs::read_to_string(&ue).unwrap(), "Hotkey=F3");
            if purge {
                crate::deployer::purge_deployment_for_platform(root, GamePlatform::Steam, true)
                    .unwrap();
            } else {
                db.save_loader_configs(&id, GamePlatform::Steam, "{}")
                    .unwrap();
                deploy_profile(&db, root, &game, &id, true).unwrap();
            }
            assert_eq!(fs::read_to_string(&ue).unwrap(), "; keep\r\nHotkey=F2\r\n");
        }
    }
    #[test]
    fn client_switch_retains_base_masters_and_switches_only_profile_links() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let db = Database::open_in_memory().unwrap();
        let active = db.get_active_profile().unwrap().id;
        let other = db.create_profile("Second", "", false, None).unwrap().id;
        let vanilla = db.create_profile("No loaders", "", true, None).unwrap().id;
        let game = installation(root, GamePlatform::Steam);
        let mods = Path::new(&game.ue4ss_mods_dir);
        let rs = Path::new(&game.runeschema_mods_dir);
        let defaults = "Provided : 1\r\nKeybinds : 1\r\n";
        for m in [
            fixture(
                root,
                "SteamUE",
                ModLane::Ue4ssCore,
                true,
                &[
                    ("ue4ss/UE4SS.dll", "runtime"),
                    ("ue4ss/Mods/Provided/init.txt", "builtin"),
                    ("ue4ss/Mods/mods.txt", defaults),
                ],
            ),
            fixture(
                root,
                "Schema",
                ModLane::RuneschemaCore,
                true,
                &[
                    ("Scripts/main.lua", "framework"),
                    ("mods/NotAMaster/stale.txt", "ignored"),
                ],
            ),
            fixture(
                root,
                "LuaMaster",
                ModLane::Ue4ssMod,
                true,
                &[("test.txt", "shared")],
            ),
            fixture(
                root,
                "RSMaster",
                ModLane::RuneschemaMod,
                true,
                &[("test.txt", "shared")],
            ),
            fixture(root, "LuaA", ModLane::Ue4ssMod, false, &[("test.txt", "A")]),
            fixture(
                root,
                "SchemaA",
                ModLane::RuneschemaMod,
                false,
                &[("test.txt", "A")],
            ),
        ] {
            db.insert_mod(&m, Some(&active)).unwrap();
        }
        let switch = |id: &str| deploy_profile(&db, root, &game, id, true).unwrap();
        switch(&active);
        assert!(is_dir_link(&mods.join("LuaA")) && is_dir_link(&rs.join("SchemaA")));
        assert!(!is_dir_link(mods) && !is_dir_link(rs) && !rs.join("NotAMaster").exists());
        let second = switch(&other);
        assert_eq!(
            (
                second.junctions_created,
                second.hardlinks_created,
                second.generated_files
            ),
            (0, 0, 2)
        );
        assert!(!mods.join("LuaA").exists() && !rs.join("SchemaA").exists());
        assert!(is_dir_link(&mods.join("LuaMaster")) && is_dir_link(&rs.join("RSMaster")));
        let order = fs::read_to_string(mods.join("mods.txt")).unwrap();
        assert!(
            order.contains("Provided : 1")
                && order.contains("LuaMaster : 1")
                && !order.contains("LuaA")
        );
        assert_eq!(order.matches("Keybinds : 1").count(), 1);
        assert_eq!(
            fs::read_to_string(root.join("staging/SteamUE/ue4ss/Mods/mods.txt")).unwrap(),
            defaults
        );
        assert_eq!(switch(&other).generated_files, 0);
        switch(&vanilla);
        assert!(!mods.join("LuaMaster").exists() && !rs.join("RSMaster").exists());
        assert!(!mods.join("mods.txt").exists() && !rs.join("runeschema.txt").exists());
        assert!(!Path::new(&game.ue4ss_dir).join("UE4SS.dll").exists());
        assert!(root.join("staging/RSMaster/test.txt").is_file());
    }

    #[test]
    fn switching_preserves_locally_replaced_files() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let db = Database::open_in_memory().unwrap();
        let active = db.get_active_profile().unwrap().id;
        let vanilla = db.create_profile("No loaders", "", true, None).unwrap().id;
        let game = installation(root, GamePlatform::Steam);
        let m = fixture(
            root,
            "SteamUE",
            ModLane::Ue4ssCore,
            true,
            &[("ue4ss/UE4SS.dll", "staged")],
        );
        db.insert_mod(&m, Some(&active)).unwrap();
        deploy_profile(&db, root, &game, &active, true).unwrap();
        let dll = Path::new(&game.ue4ss_dir).join("UE4SS.dll");
        fs::remove_file(&dll).unwrap();
        fs::write(&dll, "local").unwrap();
        assert!(deploy_profile(&db, root, &game, &active, true).is_err());
        deploy_profile(&db, root, &game, &vanilla, true).unwrap();
        assert_eq!(fs::read_to_string(&dll).unwrap(), "local");
    }

    #[test]
    fn signatures_never_cross_architectures_or_fall_back_on_servers() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let db = Database::open_in_memory().unwrap();
        let active = db.get_active_profile().unwrap().id;
        let game = installation(root, GamePlatform::GamePass);
        let steam = installation(root, GamePlatform::Steam);
        let epic = installation(root, GamePlatform::Epic);
        let srv = root.join("server");
        let bin = srv.join("RSDragonwilds/Binaries/Win64");
        fs::create_dir_all(&bin).unwrap();
        fs::write(bin.join("version.dll"), "original").unwrap();
        let w = db
            .create_server_world("Test", srv.to_str().unwrap(), None, 7777, 8, "")
            .unwrap();
        let sig = "UE4SS_Signatures/Test.lua";
        let deployed = |i: &GameInstallation| Path::new(&i.ue4ss_dir).join(sig);
        let gdk = fixture(root, "Game Pass", ModLane::Ue4ssCore, true, &[(sig, "gdk")]);
        db.insert_mod(&gdk, Some(&active)).unwrap();
        deploy_profile(&db, root, &steam, &active, true).unwrap();
        deploy_mods_to_server(&db, &w).unwrap();
        assert!(!deployed(&steam).exists() && !bin.join("ue4ss").join(sig).exists());
        let win = fixture(root, "Win64", ModLane::Ue4ssCore, true, &[(sig, "win")]);
        db.insert_mod(&win, Some(&active)).unwrap();
        let unknown = fixture(
            root,
            "Unknown",
            ModLane::Ue4ssCore,
            true,
            &[(sig, "unknown")],
        );
        assert!(
            !compatible(&unknown, GamePlatform::Steam)
                && !compatible(&unknown, GamePlatform::GamePass)
        );
        for inst in [&steam, &game, &epic, &game] {
            deploy_profile(&db, root, inst, &active, true).unwrap();
        }
        deploy_mods_to_server(&db, &w).unwrap();
        assert_eq!(fs::read_to_string(deployed(&steam)).unwrap(), "win");
        assert_eq!(fs::read_to_string(deployed(&epic)).unwrap(), "win");
        assert_eq!(fs::read_to_string(deployed(&game)).unwrap(), "gdk");
        assert_eq!(
            fs::read_to_string(bin.join("ue4ss").join(sig)).unwrap(),
            "win"
        );
        assert_eq!(
            fs::read_to_string(bin.join("version.dll")).unwrap(),
            "original"
        );
    }

    #[test]
    fn server_releases_old_links_and_preserves_local_entries() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let db = Database::open_in_memory().unwrap();
        let srv = root.join("server");
        let mods = srv.join("RSDragonwilds/Binaries/Win64/ue4ss/Mods");
        fs::create_dir_all(mods.join("Native")).unwrap();
        fs::write(mods.join("mods.txt"), "Native : 1\r\n").unwrap();
        let mut world = db
            .create_server_world("Test", srv.to_str().unwrap(), None, 7777, 8, "")
            .unwrap();
        for m in [
            fixture(root, "Keep", ModLane::Ue4ssMod, true, &[("keep.txt", "K")]),
            fixture(
                root,
                "Remove",
                ModLane::Ue4ssMod,
                false,
                &[("old.txt", "O")],
            ),
        ] {
            db.insert_mod(&m, Some(&world.profile_id)).unwrap();
        }
        deploy_mods_to_server(&db, &world).unwrap();
        assert!(is_dir_link(&mods.join("Remove")));
        world.profile_id = db.create_profile("Other", "", false, None).unwrap().id;
        assert_eq!(deploy_mods_to_server(&db, &world).unwrap(), 0);
        assert!(is_dir_link(&mods.join("Keep")) && !mods.join("Remove").exists());
        let order = fs::read_to_string(mods.join("mods.txt")).unwrap();
        assert!(
            order.contains("Native : 1") && order.contains("Keep : 1") && !order.contains("Remove")
        );
        assert!(mods.join("Native").is_dir());
    }

    #[test]
    fn failed_manifest_write_restores_original_links_and_loader_order() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let db = Database::open_in_memory().unwrap();
        let a = db.get_active_profile().unwrap().id;
        let b = db.create_profile("Other", "", false, None).unwrap().id;
        let game = installation(root, GamePlatform::Steam);
        for (name, id) in [("A", &a), ("B", &b)] {
            db.insert_mod(
                &fixture(root, name, ModLane::Ue4ssMod, false, &[("a.txt", name)]),
                Some(id),
            )
            .unwrap();
        }
        deploy_profile(&db, root, &game, &a, true).unwrap();
        let old = read_manifest_for_platform(root, game.platform)
            .unwrap()
            .unwrap();
        let mut summary = DeploySummary::default();
        let plan = build(
            &db,
            &b,
            game.platform,
            Path::new(&game.binaries_dir),
            Path::new(&game.mods_pak_dir),
            None,
            &mut summary,
        )
        .unwrap();
        let result = plan.apply(
            Path::new(&game.root_path),
            old.entries,
            &mut summary,
            |_| Err(bad("simulated commit failure")),
        );
        assert!(result.is_err());
        let mods = Path::new(&game.ue4ss_mods_dir);
        assert_eq!(fs::read_to_string(mods.join("A/a.txt")).unwrap(), "A");
        assert!(!mods.join("B").exists());
        assert!(fs::read_to_string(mods.join("mods.txt"))
            .unwrap()
            .contains("A : 1"));
    }
}
