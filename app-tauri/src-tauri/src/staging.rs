//! New installations use the chosen root. Existing junctions, archives and installed
//! mod records keep their paths, including after switching back to the default.
use crate::{db::Database, server_install::guard, AppError, AppResult};
use std::path::{Component, Path, PathBuf};

const HISTORY: &str = "previous_staging_dirs";

pub fn previous(db: &Database) -> AppResult<Vec<PathBuf>> {
    Ok(serde_json::from_str(
        &db.get_setting(HISTORY)?.unwrap_or_else(|| "[]".into()),
    )?)
}

fn contains(a: &Path, b: &Path) -> bool {
    Path::new(&b.to_string_lossy().to_lowercase()).starts_with(a.to_string_lossy().to_lowercase())
}

pub fn prepare(
    db: &Database,
    data: &Path,
    current: &str,
    chosen: &str,
    backups: &str,
    games: &[&str],
) -> AppResult<String> {
    let invalid = |msg: &str| AppError::Config(msg.into());
    let dir = if chosen.trim().is_empty() {
        data.join("staging")
    } else {
        PathBuf::from(chosen.trim())
    };
    if !dir.is_absolute()
        || dir.parent().is_none()
        || dir.components().any(|c| c == Component::ParentDir)
    {
        return Err(invalid(
            "Choose an absolute staging folder below the drive root.",
        ));
    }
    let conflict = |p: &Path| contains(p, &dir) || contains(&dir, p);
    if contains(&dir, data)
        || (!backups.is_empty() && conflict(Path::new(backups)))
        || games
            .iter()
            .filter(|g| !g.is_empty())
            .any(|g| conflict(Path::new(g)))
    {
        return Err(invalid(
            "Keep staging separate from game installations, backups and the launcher data root.",
        ));
    }
    let mut history = previous(db)?;
    let old = PathBuf::from(current);
    if old.is_absolute() && !history.contains(&old) {
        history.push(old);
    }
    if history
        .iter()
        .any(|p| conflict(p) && !(contains(p, &dir) && contains(&dir, p)))
    {
        return Err(invalid(
            "Choose a separate folder outside existing staging folders.",
        ));
    }
    let drive = dir.ancestors().last().unwrap();
    for child in [
        "mods",
        "downloads",
        "downloads/nexus",
        "downloads/curseforge",
        "tmp_extract",
    ] {
        let path = dir.join(child);
        if guard(drive, &path).is_err() || (path.exists() && !path.is_dir()) {
            return Err(invalid(
                "Use a staging folder without linked folders or conflicting files.",
            ));
        }
    }
    let write_error = |e: std::io::Error| {
        invalid(&format!(
            "Cannot write to {}. Choose a writable staging folder. {e}",
            dir.display()
        ))
    };
    std::fs::create_dir_all(&dir).map_err(write_error)?;
    tempfile::NamedTempFile::new_in(&dir).map_err(write_error)?;
    // Record the former root before changing the active setting, so interrupted
    // saves cannot make existing managed mods ineligible for updates.
    db.set_setting(HISTORY, &serde_json::to_string(&history)?)?;
    Ok(dir.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_before_switch_and_keeps_previous_roots() {
        let t = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let data = t.path();
        let old = data.join("staging");
        let backup = data.join("backups");
        let game = data.join("game");
        let change = |p: &Path| {
            prepare(
                &db,
                data,
                old.to_str().unwrap(),
                p.to_str().unwrap(),
                backup.to_str().unwrap(),
                &[game.to_str().unwrap()],
            )
        };
        let file = data.join("occupied");
        std::fs::write(&file, "untouched").unwrap();
        for bad in [
            Path::new("relative"),
            data,
            &old.join("mods"),
            &backup.join("duplicate"),
            &game.join("mods"),
            &file,
        ] {
            assert!(change(bad).is_err());
        }
        assert!(previous(&db).unwrap().is_empty());
        assert_eq!(std::fs::read_to_string(file).unwrap(), "untouched");
        let new = data.join("New mods");
        assert_eq!(PathBuf::from(change(&new).unwrap()), new);
        assert!(new.is_dir());
        assert_eq!(previous(&db).unwrap(), [old.clone()]);
        assert_eq!(PathBuf::from(change(Path::new("")).unwrap()), old);
    }
}
