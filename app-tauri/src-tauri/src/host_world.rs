//! Server profiles may activate a world copy. Only the two matching mode
//! fields of a verified Dragonwilds SAVE may change. Never patch a live save.
use crate::{AppError, AppResult};
use serde::Serialize;
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};

fn unsupported() -> AppError {
    AppError::Config(
        "This save has an unrecognized world layout. Its world type cannot be edited.".into(),
    )
}
fn u(data: &[u8], off: usize) -> Option<usize> {
    Some(u32::from_le_bytes(data.get(off..off + 4)?.try_into().ok()?) as usize)
}
fn chunk(data: &[u8], start: usize, marker: &[u8; 4], limit: usize) -> Option<usize> {
    if data.get(start..start + 4)? != marker {
        return None;
    }
    let end = start + 8 + u(data, start + 4)?;
    (end <= limit).then_some(end)
}
fn field(data: &[u8], start: usize, end: usize) -> Option<usize> {
    let marker = b"\x08\x00\x00\x00L_World\x00";
    let mut positions = data
        .get(start..end)?
        .windows(marker.len())
        .enumerate()
        .filter(|(_, part)| *part == marker)
        .map(|(i, _)| start + i + marker.len() + 1);
    let offset = positions.next()?;
    (positions.next().is_none() && offset + 8 <= end).then_some(offset)
}
fn fields(data: &[u8], len: usize) -> Option<(usize, usize)> {
    if chunk(data, 0, b"SAVE", len)? != len {
        return None;
    }
    let glob = chunk(data, 8, b"INFO", len)?;
    let levels = chunk(data, glob, b"GLOB", len)?;
    if data.get(glob + 8..glob + 20)? != b"\x08\x00\x00\x00L_World\x00" {
        return None;
    }
    let objects = chunk(data, glob + 20, b"META", levels)?;
    let stop = chunk(data, objects, b"GOBS", levels)?;
    let object_end = chunk(data, objects + 8, b"NOBJ", stop)?;
    let name = objects + 20;
    if data.get(name + 4..name + 4 + u(data, name)?)? != b"DomPersistence\x00" {
        return None;
    }
    let props = name + 4 + u(data, name)? + 12;
    let end = chunk(data, props, b"PROP", object_end)?;
    let a = field(data, 16, glob)?;
    let b = field(data, props + 8, end)?;
    let mode = u(data, a)?;
    if mode > 3 || data[b] as usize != mode || data[a - 1] != data[b - 1] {
        return None;
    }
    Some((a, b))
}
const TYPES: [&str; 4] = ["Standard", "Hard", "Creative", "Custom"];
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct World {
    pub name: String,
    pub mode: Option<String>,
    pub rules: Vec<String>,
}

fn open(path: &Path) -> AppResult<(fs::File, usize)> {
    let md = path.symlink_metadata()?;
    if !path.is_absolute()
        || !md.is_file()
        || !path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("sav"))
        || md.len() > 512 * 1024 * 1024
    {
        return Err(unsupported());
    }
    Ok((fs::File::open(path)?, md.len() as usize))
}

pub fn describe(path: &Path) -> AppResult<World> {
    let (f, len) = open(path)?;
    let mut data = Vec::new();
    f.take(1024 * 1024).read_to_end(&mut data)?;
    let mut rules = Vec::new();
    let mode = fields(&data, len).map(|(a, _)| {
        let info_end = 16 + u(&data, 12).unwrap();
        for s in data[..info_end]
            .split(|b| *b == 0)
            .filter_map(|s| std::str::from_utf8(s).ok())
        {
            if let Some(i) = s.find("Difficulty.") {
                let r = &s[i + 11..];
                if !r.is_empty()
                    && r.len() <= 100
                    && r.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._".contains(&c))
                {
                    rules.push(r.replace('.', " · "));
                }
            }
        }
        TYPES[data[a] as usize].into()
    });
    Ok(World {
        name: path
            .file_stem()
            .ok_or_else(unsupported)?
            .to_string_lossy()
            .into_owned(),
        mode,
        rules,
    })
}

pub fn list(dir: &Path) -> AppResult<Vec<World>> {
    if !dir.is_dir() {
        return Ok(vec![]);
    }
    let mut worlds = fs::read_dir(dir)?
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| describe(&e.path()).ok())
        .collect::<Vec<_>>();
    worlds.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(worlds)
}

pub(crate) fn mode(data: &[u8]) -> Option<&'static str> {
    let (a, b) = fields(data, data.len())?;
    let lv = chunk(data, 16 + u(data, 12)?, b"GLOB", data.len())?;
    (data[b + 1] == 0 && chunk(data, lv, b"LVLS", data.len()) == Some(data.len()))
        .then(|| TYPES[data[a] as usize])
}

pub(crate) fn convert(data: &mut [u8], mode: &str) -> AppResult<()> {
    let (a, b) = fields(data, data.len()).ok_or_else(unsupported)?;
    let to = TYPES
        .iter()
        .position(|&t| t == mode)
        .ok_or_else(unsupported)? as u8;
    if data[b + 1] != 0 {
        return Err(AppError::Config(
            "This world has a hardcore state. Use the original world settings.".into(),
        ));
    }
    let lv = chunk(data, 16 + u(data, 12).unwrap(), b"GLOB", data.len()).ok_or_else(unsupported)?;
    if chunk(data, lv, b"LVLS", data.len()) != Some(data.len()) {
        return Err(unsupported());
    }
    data[a] = to;
    data[b] = to;
    if fields(data, data.len()) != Some((a, b)) {
        return Err(unsupported());
    }
    Ok(())
}

pub fn copy_world(path: &Path, dir: &Path, change: Option<&str>) -> AppResult<PathBuf> {
    let (file, len) = open(path)?;
    let mut data = Vec::new();
    file.take(len as u64 + 1).read_to_end(&mut data)?;
    if len != data.len() || fields(&data, len).is_none() {
        return Err(unsupported());
    }
    if let Some(mode) = change {
        convert(&mut data, mode)?
    }
    let name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(unsupported)?;
    let suffix = change.unwrap_or("Copy");
    let dest = (1..1000)
        .map(|i| {
            dir.join(if i == 1 {
                format!("{name}_{suffix}.sav")
            } else {
                format!("{name}_{suffix}_{i}.sav")
            })
        })
        .find(|p| !p.exists())
        .ok_or_else(unsupported)?;
    fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(&data)?;
    tmp.as_file().sync_all()?;
    if fs::read(tmp.path())? != data {
        return Err(AppError::Config(
            "Could not verify the new world copy.".into(),
        ));
    }
    tmp.persist_noclobber(&dest)
        .map_err(|e| AppError::Io(e.error))?;
    Ok(dest)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "Read-only local worlds fixture"]
    fn mode_copies_only_change_verified_fields() {
        let d = std::env::var("SYNC_QA_WORLDS").unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let mut checked = 0;
        for file in fs::read_dir(d).unwrap().flatten() {
            let p = file.path();
            let Ok(world) = describe(&p) else { continue };
            let Some(mode) = world.mode else { continue };
            let original = fs::read(&p).unwrap();
            let (a, b) = fields(&original, original.len()).unwrap();
            if original[b + 1] != 0 {
                continue;
            }
            let target = if mode == "Standard" {
                "Creative"
            } else {
                "Standard"
            };
            let path = copy_world(&p, tmp.path(), Some(target)).unwrap();
            assert_eq!(describe(&path).unwrap().mode.as_deref(), Some(target));
            let mut result = fs::read(path).unwrap();
            assert_eq!(
                result.iter().zip(&original).filter(|(x, y)| x != y).count(),
                2
            );
            result[a] = original[a];
            result[b] = original[b];
            assert_eq!(result, original);
            result[b] = 10;
            assert!(convert(&mut result, "Custom").is_err());
            checked += 1;
        }
        assert!(checked > 0, "No recognized world fixtures");
    }
}
