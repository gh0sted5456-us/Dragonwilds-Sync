//! Read only the Dragonwilds metadata needed for the save list. WGS also holds
//! input settings and mod-specific GVAS records. File size cannot identify a save.
use flate2::read::ZlibDecoder;
use serde::Deserialize;
use std::{
    collections::HashMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
struct Character {
    meta_data: CharacterMeta,
}
#[derive(Deserialize)]
struct CharacterMeta {
    char_name: String,
}

fn clean(s: &str) -> Option<String> {
    let s = s.trim();
    (!s.is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)).then(|| s.to_owned())
}

fn wide(bytes: &[u8]) -> Option<String> {
    if bytes.len() % 2 != 0 {
        return None;
    }
    String::from_utf16(
        &bytes
            .chunks_exact(2)
            .map(|v| u16::from_le_bytes([v[0], v[1]]))
            .collect::<Vec<_>>(),
    )
    .ok()
}

pub(super) fn character_name(bytes: &[u8]) -> Option<String> {
    let text;
    let data = if let Some(rest) = bytes.strip_prefix(&[255, 254]) {
        text = wide(rest)?;
        text.as_bytes()
    } else {
        bytes.strip_prefix(&[239, 187, 191]).unwrap_or(bytes)
    };
    let doc = serde_json::from_slice::<Character>(data).ok()?;
    clean(&doc.meta_data.char_name)
}

fn u(b: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?) as usize)
}

fn string(b: &[u8], pos: &mut usize) -> Option<String> {
    let n = u(b, *pos)? as i32;
    *pos += 4;
    if n == 0 || n.unsigned_abs() > 2048 {
        return None;
    }
    let end = *pos + if n < 0 { (-n as usize) * 2 } else { n as usize };
    let value = b.get(*pos..end)?;
    *pos = end;
    if n < 0 {
        wide(value.strip_suffix(&[0, 0])?)
    } else {
        Some(
            std::str::from_utf8(value.strip_suffix(&[0])?)
                .ok()?
                .to_owned(),
        )
    }
}

// INFO contains a CINF table of field names, offsets and a sized data block.
// Resolve WorldName by its key, even if the game changes the order or owner name.
fn world_name(bytes: &[u8]) -> Option<String> {
    if bytes.get(8..12)? != b"INFO" {
        return None;
    }
    let info = bytes.get(16..16 + u(bytes, 12)?)?;
    let at = info.windows(4).position(|w| w == b"CINF")?;
    let table = info.get(at + 8..at + 8 + u(info, at + 4)?)?;
    let count = u(table, 0)?;
    if !(1..=512).contains(&count) {
        return None;
    }
    let mut field = None;
    let mut p = 4;
    for i in 0..count {
        if string(table, &mut p)? == "WorldName" {
            field = Some(i)
        }
    }
    if u(table, p)? != count {
        return None;
    }
    let index = field?;
    let start = u(table, p + 4 + 4 * index)?;
    let end = u(table, p + 8 + 4 * index)?;
    p += 8 + 4 * count;
    let raw = table.get(p + start..p + end)?;
    clean(&string(raw, &mut 0)?)
}

fn gvas_name(data: &[u8]) -> Option<(&'static str, String)> {
    for (field, kind) in [("CharacterName", "player"), ("WorldName", "world")] {
        let mut tag = Vec::new();
        for s in [field, "StrProperty"] {
            tag.extend_from_slice(&((s.len() + 1) as u32).to_le_bytes());
            tag.extend_from_slice(s.as_bytes());
            tag.push(0);
        }
        if let Some(offset) = data.windows(tag.len()).position(|w| w == tag) {
            let body = data.get(offset + tag.len()..)?;
            if body.get(4..9)? != [0; 5] {
                continue;
            }
            let s = string(body.get(9..9 + u(body, 0)?)?, &mut 0)?;
            return Some((kind, clean(&s)?));
        }
    }
    None
}

pub(super) fn identify(path: &Path) -> Option<(&'static str, String)> {
    let mut file = File::open(path).ok()?;
    let mut head = [0; 14];
    file.read_exact(&mut head).ok()?;
    let wrapped = head[12] == 0x78
        && matches!(head[13], 1 | 94 | 156 | 218)
        && !matches!(head[0], b'{' | 0xff | 0xef)
        && !head.starts_with(b"SAVE")
        && !head.starts_with(b"GVAS");
    let prefix = if wrapped { &head[12..] } else { &head[..] };
    let stream = prefix.chain(file);
    let mut reader: Box<dyn Read> = if wrapped {
        Box::new(ZlibDecoder::new(stream))
    } else {
        Box::new(stream)
    };
    let mut data = vec![0; 8];
    reader.read_exact(&mut data).ok()?;
    if data.starts_with(b"SAVE") || data.starts_with(b"GVAS") {
        reader.take(64 * 1024).read_to_end(&mut data).ok()?;
        if data.starts_with(b"GVAS") {
            return gvas_name(&data);
        }
        return Some((
            "world",
            world_name(&data).unwrap_or_else(|| "Unnamed world".into()),
        ));
    }
    if !data.starts_with(&[255, 254])
        && !data.starts_with(&[239, 187, 191])
        && data.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{')
    {
        return None;
    }
    reader.take(64 * 1024 * 1024).read_to_end(&mut data).ok()?;
    Some(("player", character_name(&data)?))
}

#[derive(Default)]
pub(super) struct Indexes(HashMap<PathBuf, Vec<u8>>);

impl Indexes {
    // WGS indexes use Windows byte order for the container GUID. Associate only
    // the matching slot's suffix with that GUID, never the file's display name.
    pub(super) fn slot(&mut self, file: &Path) -> Option<&'static str> {
        let dir = file.parent()?;
        let guid = uuid::Uuid::parse_str(dir.file_name()?.to_str()?)
            .ok()?
            .to_bytes_le();
        let path = dir.parent()?.join("containers.index");
        let bytes = self.0.entry(path.clone()).or_insert_with(|| {
            let mut bytes = Vec::new();
            if let Ok(f) = File::open(path) {
                let _ = f.take(4 * 1024 * 1024).read_to_end(&mut bytes);
            }
            bytes
        });
        if bytes.is_empty() {
            return None;
        }
        let Some(pos) = bytes.windows(16).position(|w| w == guid) else {
            return Some("Unlisted");
        };
        // A length-prefixed UTF-16 ETag and five metadata bytes follow the slot.
        let pre = &bytes[..pos.checked_sub(5)?];
        for n in 0..=128.min(pre.len().saturating_sub(4) / 2) {
            let start = pre.len().checked_sub(4 + 2 * n)?;
            if u(pre, start)? != n {
                continue;
            }
            let slot = &pre[..start];
            if slot.ends_with(b"Q\0b\0a\0k\0") {
                return Some("Backup");
            }
            if slot.ends_with(b"Q\0j\0s\0o\0n\0") || slot.ends_with(b"Q\0x\0a\0v\0") {
                return Some("Current");
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::super::{collect_wgs_blobs, encode_sav_bytes_to_wgs_blob};
    use super::*;
    use std::fs;
    fn chunk(tag: &[u8], b: &[u8]) -> Vec<u8> {
        [tag, &(b.len() as u32).to_le_bytes(), b].concat()
    }
    #[test]
    fn lists_raw_and_wrapped_characters_and_named_worlds_only() {
        let d = tempfile::tempdir().unwrap();
        let char_data = r#"{"meta_data":{"char_name":"Mára"},"SaveCount":1}"#.as_bytes();
        let mut b = vec![255, 254];
        b.extend(
            std::str::from_utf8(char_data)
                .unwrap()
                .encode_utf16()
                .flat_map(u16::to_le_bytes),
        );
        fs::write(d.path().join("player1"), char_data).unwrap();
        fs::write(
            d.path().join("player2"),
            encode_sav_bytes_to_wgs_blob(&b, None).unwrap(),
        )
        .unwrap();
        fs::write(
            d.path().join("input"),
            b"GVAS EnhancedInputUserSettings CharacterGuid",
        )
        .unwrap();
        fs::write(
            d.path().join("profile"),
            br#"{"Mod":"Settings","name":"Profile"}"#,
        )
        .unwrap();
        let mut t = 2u32.to_le_bytes().to_vec();
        t.extend(chunk(b"", b"WorldNameOwner\0"));
        t.extend(chunk(b"", b"WorldName\0"));
        for n in [2u32, 0, 10, 20] {
            t.extend(n.to_le_bytes());
        }
        t.extend(chunk(b"", b"Owner\0"));
        t.extend(chunk(b"", b"Marsh\0"));
        let world = chunk(b"SAVE", &chunk(b"INFO", &chunk(b"CINF", &t)));
        fs::write(
            d.path().join("world"),
            encode_sav_bytes_to_wgs_blob(&world, None).unwrap(),
        )
        .unwrap();
        let mut out = vec![];
        collect_wgs_blobs(d.path(), &mut out);
        assert_eq!(out.len(), 3);
        assert_eq!(
            out.iter()
                .filter(|s| s.save_type == "player" && s.name == "Mára")
                .count(),
            2
        );
        assert!(out
            .iter()
            .any(|s| s.save_type == "world" && s.name == "Marsh"));
        for n in 0..world.len() {
            assert!(world_name(&world[..n]).is_none());
        }
    }
    #[test]
    fn distinguishes_backup_slots_without_using_their_filename_as_a_name() {
        let d = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4();
        let path = d.path().join(id.simple().to_string()).join("data");
        let mut b = b"Q\0j\0s\0o\0n\0Q\0b\0a\0k\0".to_vec();
        b.extend(3u32.to_le_bytes());
        b.extend(b"t\0a\0g\0");
        b.extend([1, 1, 0, 0, 0]);
        b.extend(id.to_bytes_le());
        fs::write(d.path().join("containers.index"), b).unwrap();
        assert_eq!(Indexes::default().slot(&path), Some("Backup"));
    }
}
