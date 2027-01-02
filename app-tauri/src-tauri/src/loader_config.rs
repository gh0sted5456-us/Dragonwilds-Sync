//! Settings belong to one profile and one store. Saving them never edits a
//! staged package or the currently running client. Deployment owns the INIs.
use crate::{
    db::Database,
    models::{DeploymentRecord, GamePlatform, ModLane},
    runtime, AppError, AppResult, AppState,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
const MAX: u64 = 512 * 1024;
fn bad(s: &str) -> AppError {
    AppError::Config(s.into())
}
#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Overrides {
    pub ue4ss: Option<String>,
    pub runeschema: Option<String>,
}
impl Overrides {
    pub(crate) fn load(db: &Database, id: &str, platform: GamePlatform) -> AppResult<Self> {
        Ok(db
            .loader_configs(id, platform)?
            .map(|text| serde_json::from_str(&text))
            .transpose()?
            .unwrap_or_default())
    }
}
pub(crate) fn paths(bin: &Path, staged: impl Fn(&Path) -> bool) -> [(PathBuf, ModLane); 2] {
    let resolve = |names: &[&str]| {
        let options: Vec<_> = names.iter().map(|s| bin.join(s)).collect();
        options
            .iter()
            .find(|p| staged(p))
            .or_else(|| options.iter().find(|p| p.is_file()))
            .unwrap_or(&options[0])
            .clone()
    };
    let ue = resolve(&[
        "ue4ss/UE4SS-settings.ini",
        "UE4SS-settings.ini",
        "ue4ss/UE4SS.ini",
        "UE4SS.ini",
    ]);
    let rs = resolve(&[
        "ue4ss/Mods/RuneSchema/settings/settings.ini",
        "ue4ss/Mods/RuneSchema/settings/RuneSchema.ini",
        "ue4ss/Mods/RuneSchema/RuneSchema.ini",
    ]);
    [(ue, ModLane::Ue4ssCore), (rs, ModLane::RuneschemaCore)]
}
pub(crate) fn read(path: &Path) -> AppResult<Option<String>> {
    if !path.try_exists()? {
        return Ok(None);
    }
    let m = path.symlink_metadata()?;
    if !m.is_file() || m.len() > MAX {
        return Err(bad("This loader configuration is linked or too large."));
    }
    Ok(Some(fs::read_to_string(path).map_err(|_| {
        bad("Cannot read this loader configuration as UTF-8.")
    })?))
}
pub(crate) fn validate(text: &str) -> AppResult<()> {
    if text.len() as u64 > MAX || text.contains('\0') {
        return Err(bad("Use a plain INI file under 512 KB."));
    }
    let mut any = false;
    for (i, line) in text
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .enumerate()
    {
        if line.is_empty() || line.starts_with([';', '#']) {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') && line.len() > 2 {
            continue;
        }
        if !line
            .split_once('=')
            .is_some_and(|(k, _)| !k.trim().is_empty())
        {
            return Err(bad(&format!(
                "Check line {}. Expected a section or key = value.",
                i + 1
            )));
        }
        any = true;
    }
    if !any {
        return Err(bad("Choose Use default to remove an override."));
    }
    Ok(())
}
#[derive(Serialize)]
pub struct View {
    paths: Overrides,
    defaults: Overrides,
    local: Overrides,
    saved: Overrides,
    scope: String,
    version: String,
}
fn version(v: &View) -> AppResult<String> {
    Ok(hex::encode(Sha256::digest(serde_json::to_vec(v)?)))
}
fn view(state: &AppState, id: &str, edit: Option<(String, Overrides)>) -> AppResult<View> {
    let db = &state.db;
    let profile = db.get_profile(id)?;
    let server = profile.is_server_profile
        && profile.sync_endpoint.is_none()
        && profile.server_world_id.is_some();
    let world = if server {
        Some(db.get_server_world(profile.server_world_id.as_ref().unwrap())?)
    } else {
        None
    };
    let (platform, bin, paks, previous, scope): (
        GamePlatform,
        PathBuf,
        PathBuf,
        Vec<DeploymentRecord>,
        String,
    ) = if let Some(w) = &world {
        if w.profile_id != id {
            return Err(bad("This server profile changed. Reopen it."));
        }
        let mut base = PathBuf::from(&w.install_dir);
        if !base.is_absolute() {
            return Err(bad("Install the server first."));
        }
        if base.join("RSDragonwilds").exists() {
            base.push("RSDragonwilds")
        }
        let prior = db
            .get_setting(&format!("server-deployment:{}", w.id))?
            .map(|s| serde_json::from_str(&s))
            .transpose()?
            .unwrap_or_default();
        (
            GamePlatform::Steam,
            base.join("Binaries/Win64"),
            base.join("Content/Paks/~mods"),
            prior,
            "Dedicated server".to_string(),
        )
    } else {
        let inst = state.active_installation()?;
        // Match switch_and_deploy_profile, including an existing profile selected
        // before the user switched stores. Each store has separate overrides.
        let prior = crate::deployer::read_manifest_for_platform(&state.data_dir, inst.platform)?
            .map(|m| m.entries)
            .unwrap_or_default();
        let scope = match inst.platform {
            GamePlatform::GamePass => "Game Pass",
            GamePlatform::Steam => "Steam",
            GamePlatform::Epic => "Epic",
        };
        (
            inst.platform,
            inst.binaries_dir.into(),
            inst.mods_pak_dir.into(),
            prior,
            scope.into(),
        )
    };
    let plan = if world
        .as_ref()
        .is_some_and(|w| w.inherited || !w.mods_enabled)
    {
        runtime::Plan::default()
    } else {
        runtime::build(
            db,
            id,
            platform,
            &bin,
            &paks,
            world.as_ref(),
            &mut Default::default(),
        )?
    };
    let base = |path: &Path| -> AppResult<Option<String>> {
        let prior = previous
            .iter()
            .find(|row| Path::new(&row.target_path) == path);
        let staged = plan.config_source(path);
        if let Some(p) = prior.filter(|p| p.link_type == "profile_ini") {
            if let Some(value) = p.loader.as_ref().and_then(|l| l.original.clone()) {
                return Ok(Some(value));
            }
            return staged.map(read).transpose().map(Option::flatten);
        }
        if prior.is_none() && !crate::deployer::is_dir_link(path.parent().unwrap()) {
            crate::server_install::guard(&bin, path)?;
            if let Some(text) = read(path)? {
                return Ok(Some(text));
            }
        }
        if let Some(source) = staged {
            return read(source);
        }
        Ok(None)
    };
    let [(ue, _), (rs, _)] = paths(&bin, |p| plan.config_source(p).is_some());
    let defaults = Overrides {
        ue4ss: base(&ue)?,
        runeschema: base(&rs)?,
    };
    let external = |p: &Path| -> AppResult<Option<String>> {
        if let Some(row) = previous
            .iter()
            .find(|r| r.link_type == "profile_ini" && Path::new(&r.target_path) == p)
        {
            crate::server_install::guard(&bin, p)?;
            if p.exists() && !runtime::owns_file(row) {
                return read(p);
            }
        }
        Ok(None)
    };
    let local = Overrides {
        ue4ss: external(&ue)?,
        runeschema: external(&rs)?,
    };
    let saved = Overrides::load(db, id, platform)?;
    let mut data = View {
        paths: Overrides {
            ue4ss: Some(ue.to_string_lossy().into_owned()),
            runeschema: Some(rs.to_string_lossy().into_owned()),
        },
        defaults,
        local,
        saved,
        scope,
        version: String::new(),
    };
    if let Some((expected, mut values)) = edit {
        if expected != version(&data)? {
            return Err(bad("Settings changed. Reopen the editor before saving."));
        }
        for (text, default, local) in [
            (&mut values.ue4ss, &data.defaults.ue4ss, &data.local.ue4ss),
            (
                &mut values.runeschema,
                &data.defaults.runeschema,
                &data.local.runeschema,
            ),
        ] {
            if let Some(s) = text {
                validate(s)?;
                let base = default.as_deref().unwrap_or("");
                if local.as_deref() == Some(s.as_str()) {
                    continue;
                }
                if base.contains("\r\n") {
                    *s = s.replace("\r\n", "\n").replace('\n', "\r\n");
                }
                if base.starts_with('\u{feff}') && !s.starts_with('\u{feff}') {
                    s.insert(0, '\u{feff}');
                }
            }
        }
        db.save_loader_configs(id, platform, &serde_json::to_string(&values)?)?;
        data.saved = values;
    }
    data.version = version(&data)?;
    Ok(data)
}
#[tauri::command]
pub async fn profile_loader_settings(
    state: tauri::State<'_, AppState>,
    profile_id: String,
    expected: Option<String>,
    values: Option<Overrides>,
) -> AppResult<View> {
    let _lock = state
        .deployment
        .try_lock()
        .map_err(|_| bad("Wait for deployment to finish."))?;
    let _server = state.servers.exclusive()?;
    let edit = match (expected, values) {
        (None, None) => None,
        (Some(e), Some(v)) => Some((e, v)),
        _ => return Err(bad("Reopen the editor.")),
    };
    view(&state, &profile_id, edit)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn loader_filenames_match_installed_and_staged_layouts() {
        let temp = tempfile::tempdir().unwrap();
        let bin = temp.path();
        let ue = bin.join("UE4SS.ini");
        let rs = bin.join("ue4ss/Mods/RuneSchema/RuneSchema.ini");
        fs::create_dir_all(rs.parent().unwrap()).unwrap();
        fs::write(&ue, "A=1").unwrap();
        fs::write(&rs, "B=2").unwrap();
        let [(u, _), (r, _)] = paths(bin, |_| false);
        assert_eq!(u, ue);
        assert_eq!(r, rs);
        let staged = bin.join("ue4ss/UE4SS-settings.ini");
        assert_eq!(paths(bin, |p| p == staged)[0].0, staged);
    }
    #[test]
    fn checks_config_syntax() {
        validate("\u{feff}[General]\r\n; comment\r\nKey = x=y\r\n+Path =\r\n").unwrap();
        for bad in [
            "[invalid",
            "wrong syntax",
            "[Empty]\n; comment",
            "=missing",
            "ok=\0",
        ] {
            assert!(validate(bad).is_err())
        }
    }
}
