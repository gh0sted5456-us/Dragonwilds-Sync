//! Bounded parser for the game's SAVE / LVLS format. No in-place saves.
//! Only change known, sized records and their ancestors, then reparse the output.
use crate::{AppError, AppResult};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
};
fn err() -> AppError {
    AppError::Config("Unsupported or incomplete world. Choose a Dragonwilds SAVE with a supported building manager. No files were changed.".into())
}
fn check(ok: bool) -> AppResult<()> {
    if ok {
        Ok(())
    } else {
        Err(err())
    }
}
fn u(b: &[u8], i: usize) -> AppResult<usize> {
    Ok(u32::from_le_bytes(b.get(i..i + 4).ok_or_else(err)?.try_into().unwrap()) as usize)
}
fn put(b: &mut [u8], i: usize, n: usize) {
    b[i..i + 4].copy_from_slice(&(n as u32).to_le_bytes())
}
fn end(b: &[u8], i: usize, name: &[u8], limit: usize) -> AppResult<usize> {
    check(b.get(i..i + 4) == Some(name))?;
    let e = i + 8 + u(b, i + 4)?;
    check(e <= limit && limit <= b.len())?;
    Ok(e)
}
fn string(b: &[u8], i: usize) -> AppResult<&str> {
    let len = u(b, i)?;
    check((1..=2048).contains(&len))?;
    let value = b.get(i + 4..i + 4 + len).ok_or_else(err)?;
    check(value.last() == Some(&0))?;
    std::str::from_utf8(&value[..len - 1]).map_err(|_| err())
}
fn id(b: &[u8], i: usize) -> AppResult<&str> {
    let s = string(b, i)?;
    check(
        s.len() == 22
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c)),
    )?;
    Ok(s)
}
fn position(b: &[u8], i: usize) -> AppResult<[f64; 3]> {
    let mut xyz = [0.; 3];
    for (k, v) in xyz.iter_mut().enumerate() {
        let j = i + 8 * k;
        *v = f64::from_le_bytes(b.get(j..j + 8).ok_or_else(err)?.try_into().unwrap());
        check(v.is_finite() && v.abs() < 1e9)?;
    }
    Ok(xyz)
}
#[derive(Clone)]
struct Piece {
    key: usize,
    kind: String,
    xyz: [f64; 3],
    start: usize,
    links: usize,
    end: usize,
}
struct Actor {
    kind: String,
    xyz: [f64; 3],
    span: std::ops::Range<usize>,
    level: usize,
    sats: usize,
}
struct World {
    info_end: usize,
    levels: usize,
    objects: usize,
    manager: usize,
    pces: usize,
    repair: bool,
    pieces: Vec<Piece>,
    actors: Vec<Actor>,
}
impl World {
    fn parse(b: &[u8]) -> AppResult<Self> {
        check(end(b, 0, b"SAVE", b.len())? == b.len())?;
        let g = end(b, 8, b"INFO", b.len())?;
        check(g >= 26)?;
        let lv = end(b, g, b"GLOB", b.len())?;
        check(end(b, lv, b"LVLS", b.len())? == b.len())?;
        let mut result = Self {
            info_end: g,
            levels: lv,
            objects: 0,
            manager: 0,
            pces: 0,
            repair: false,
            pieces: vec![],
            actors: vec![],
        };
        let mut level = lv + 8;
        while level < b.len() {
            let stop = end(b, level, b"LEVL", b.len())?;
            let meta = level + 20 + u(b, level + 8)?;
            let objects = end(b, meta, b"META", stop)?;
            let sats = end(b, objects, b"LATS", stop)?;
            let sat_end = end(b, sats, b"SATS", stop)?;
            let mut o = objects + 8;
            while o < sats {
                let mut e = end(b, o, b"NOBJ", sats)?;
                if b.get(o + 16..o + 37) == Some(b"GlobalBuildingManager")
                    && string(b, o + 12)?.starts_with("GlobalBuildingManager_")
                {
                    check(result.pces == 0)?;
                    let child = o + 16 + u(b, o + 12)?;
                    let core = child + 12 + 4 * u(b, child)?;
                    let prop = end(b, core, b"CORA", sats)?;
                    let cust = end(b, prop, b"PROP", sats)?;
                    let ce = end(b, cust, b"CUST", sats)?;
                    check(cust + 12 + u(b, cust + 8)? == ce && b.get(cust + 12) == Some(&0))?;
                    let p = cust + 13;
                    let pe = end(b, p, b"Pces", ce)?;
                    let tree = end(b, pe, b"Plts", ce)?;
                    check(end(b, tree, b"Tree", ce)? == ce)?;
                    // Some third-party edits resize CUST but leave the outer NOBJ size stale.
                    // Accept only an independently bounded tree ending exactly at the next record.
                    if e != ce {
                        check(
                            e > p && e < ce && (ce == sats || b.get(ce..ce + 4) == Some(b"NOBJ")),
                        )?;
                        result.repair = true;
                        e = ce;
                    }
                    result.objects = objects;
                    result.manager = o;
                    result.pces = p;
                    let mut a = p + 8;
                    let mut keys = BTreeSet::new();
                    while a < pe {
                        let key = u(b, a)?;
                        check(keys.insert(key) && keys.len() <= 100000)?;
                        let kind = id(b, a + 4)?.to_owned();
                        let xyz = position(b, a + 31)?;
                        let mats = u(b, a + 67)?;
                        check(mats <= 1024)?;
                        let flag = a + 71 + 35 * mats;
                        check(flag < pe && b[flag] <= 1)?;
                        for j in 0..mats {
                            id(b, a + 71 + 27 * j)?;
                        }
                        let links = flag + 1;
                        let z = links + 4 + 4 * u(b, links)?;
                        check(z <= pe)?;
                        result.pieces.push(Piece {
                            key,
                            kind,
                            xyz,
                            start: a,
                            links,
                            end: z,
                        });
                        a = z;
                    }
                }
                o = e;
            }
            let mut a = sats + 8;
            while a < sat_end {
                let z = end(b, a, b"SPWN", sat_end)?;
                if let Ok(n) = u(b, a + 85) {
                    let core = a + 89 + 4 * n;
                    if let Ok(prop) = end(b, core, b"CORA", z) {
                        if let Ok(cust) = end(b, prop, b"PROP", z) {
                            if cust < z && b.get(cust + 43..cust + 47) == Some(b"Cmpl") {
                                check(
                                    end(b, cust, b"CUST", z)? == z
                                        && end(b, cust + 43, b"Cmpl", z)? == z
                                        && cust + 12 + u(b, cust + 8)? == z
                                        && core + 71 <= prop,
                                )?;
                                result.actors.push(Actor {
                                    kind: id(b, cust + 16)?.to_owned(),
                                    xyz: position(b, core + 47)?,
                                    span: a..z,
                                    level,
                                    sats,
                                });
                            }
                        }
                    }
                }
                a = z;
            }
            level = stop;
        }
        check(result.pces != 0)?;
        Ok(result)
    }
    fn edit(
        &self,
        b: &[u8],
        selected: &BTreeSet<usize>,
        prune: bool,
    ) -> AppResult<(Vec<u8>, usize, usize)> {
        let mut out = b.to_vec();
        let p = self.pces;
        let pe = p + 8 + u(b, p + 4)?;
        let keep: BTreeSet<_> = self
            .pieces
            .iter()
            .filter(|r| !selected.contains(&r.key))
            .map(|r| r.key)
            .collect();
        check(keep.len() + selected.len() == self.pieces.len())?;
        let mut counts = BTreeMap::new();
        let mut rows = vec![];
        let mut links = 0;
        for r in &self.pieces {
            if selected.contains(&r.key) {
                continue;
            }
            rows.extend_from_slice(&b[r.start..r.links]);
            let pos = rows.len();
            rows.extend_from_slice(&[0; 4]);
            let mut n = 0;
            for j in (r.links + 4..r.end).step_by(4) {
                let other = u(b, j)?;
                if selected.contains(&other) || (prune && !keep.contains(&other)) {
                    links += 1;
                    continue;
                }
                rows.extend_from_slice(&b[j..j + 4]);
                n += 1;
            }
            put(&mut rows, pos, n);
        }
        let removed = pe - p - 8 - rows.len();
        for idx in [4, self.levels + 4, self.objects + 4, p - 9, p - 5, p + 4] {
            counts.insert(idx, removed);
        }
        let level = self.level_for_manager(b)?;
        counts.insert(level + 4, removed);
        let ce = p - 5 + u(b, p - 9)?;
        put(&mut out, self.manager + 4, ce - self.manager - 8 - removed);
        // Match placed actors by both ID and world coordinates. Never delete all
        // objects of the same type (e.g. a permanent station elsewhere on the map).
        let mut cuts = vec![];
        let mut coords = BTreeMap::new();
        for r in &self.pieces {
            coords
                .entry((&r.kind, r.xyz[0].round() as i64))
                .or_insert_with(Vec::new)
                .push(r);
        }
        for actor in &self.actors {
            let mut found = None;
            let x = actor.xyz[0].round() as i64;
            for dx in -1..=1 {
                for r in coords.get(&(&actor.kind, x + dx)).into_iter().flatten() {
                    if r.xyz
                        .iter()
                        .zip(actor.xyz)
                        .all(|(v, a)| (v - a).abs() < 0.1)
                    {
                        check(found.is_none())?;
                        found = Some(r.key);
                    }
                }
            }
            if found.is_some_and(|k| selected.contains(&k)) {
                for idx in [4, self.levels + 4, actor.level + 4, actor.sats + 4] {
                    *counts.entry(idx).or_default() += actor.span.len();
                }
                cuts.push(actor.span.clone());
            }
        }
        for (i, n) in counts {
            put(&mut out, i, u(b, i)?.checked_sub(n).ok_or_else(err)?)
        }
        let actors = cuts.len();
        let mut rebuilt = Vec::with_capacity(out.len());
        let mut start = 0;
        let mut edits: Vec<_> = cuts.into_iter().map(|span| (span, &[][..])).collect();
        edits.push((p + 8..pe, rows.as_slice()));
        edits.sort_by_key(|e| e.0.start);
        for (span, data) in edits {
            rebuilt.extend_from_slice(&out[start..span.start]);
            rebuilt.extend_from_slice(data);
            start = span.end;
        }
        rebuilt.extend_from_slice(&out[start..]);
        let verify = Self::parse(&rebuilt)?;
        check(
            !verify.repair
                && verify.pieces.iter().map(|r| r.key).collect::<BTreeSet<_>>() == keep
                && verify.actors.len() + actors == self.actors.len(),
        )?;
        Ok((rebuilt, links, actors))
    }
    fn level_for_manager(&self, b: &[u8]) -> AppResult<usize> {
        let mut i = self.levels + 8;
        while i < b.len() {
            let z = end(b, i, b"LEVL", b.len())?;
            if self.manager < z {
                return Ok(i);
            }
            i = z;
        }
        Err(err())
    }
}
const MAX: u64 = 128 * 1024 * 1024;
pub(crate) fn payload(path: &Path) -> AppResult<Vec<u8>> {
    let mut bytes = vec![];
    let file = fs::File::open(path)?;
    check(file.metadata()?.is_file())?;
    file.take(MAX + 1).read_to_end(&mut bytes)?;
    check(bytes.len() as u64 <= MAX)?;
    if bytes.get(12) == Some(&0x78) && !bytes.starts_with(b"SAVE") && !bytes.starts_with(b"{") {
        let mut raw = vec![];
        flate2::read::ZlibDecoder::new(&bytes[12..])
            .take(MAX + 1)
            .read_to_end(&mut raw)?;
        check(raw.len() as u64 <= MAX)?;
        return Ok(raw);
    }
    Ok(bytes)
}
pub(crate) fn ids(b: &[u8]) -> AppResult<BTreeSet<String>> {
    Ok(World::parse(b)?
        .pieces
        .into_iter()
        .map(|r| r.kind)
        .collect())
}
fn review(
    path: &Path,
    mode: &str,
    mut selected: BTreeSet<usize>,
    template: Option<&Path>,
    export: Option<(String, PathBuf)>,
) -> AppResult<Value> {
    let b = payload(path)?;
    let world = World::parse(&b)?;
    let (out, links, actors) = match mode {
        "reset" => {
            let fresh = payload(template.ok_or_else(|| {
                AppError::Config("Choose a fresh world created in the game.".into())
            })?)?;
            let other = World::parse(&fresh)?;
            if other.repair
                || !other.pieces.is_empty()
                || b[16..26] != fresh[16..26]
                || string(&b, world.info_end + 8)? != string(&fresh, other.info_end + 8)?
                || b == fresh
            {
                return Err(AppError::Config(
                    "Use a different, empty world of the same map and save format.".into(),
                ));
            }
            let mut bytes = b[..world.info_end].to_vec();
            bytes.extend_from_slice(&fresh[other.info_end..]);
            let len = bytes.len();
            put(&mut bytes, 4, len - 8);
            World::parse(&bytes)?;
            selected = world.pieces.iter().map(|r| r.key).collect();
            (bytes, 0, 0)
        }
        "clear" | "clean" | "pieces" => {
            if mode == "clear" {
                selected = world.pieces.iter().map(|r| r.key).collect();
            }
            if mode == "clean" {
                selected.clear()
            }
            world.edit(&b, &selected, mode == "clean")?
        }
        _ => return Err(err()),
    };
    let ticket = hex::encode(Sha256::digest(serde_json::to_vec(&(
        mode,
        &selected,
        hex::encode(Sha256::digest(&b)),
        hex::encode(Sha256::digest(&out)),
    ))?));
    let mut destination = None;
    if let Some((expected, dir)) = export {
        if expected != ticket || b != payload(path)? || !dir.is_dir() || out == b {
            return Err(AppError::Config(
                "World or preview changed, or nothing to export. Preview again.".into(),
            ));
        }
        let file = dir.join(format!("World-{}.sav", uuid::Uuid::new_v4()));
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&file)?;
        std::io::Write::write_all(&mut f, &out)?;
        f.sync_all()?;
        drop(f);
        check(payload(&file)? == out)?;
        destination = Some(file);
    }
    let pieces = world
        .pieces
        .iter()
        .map(|r| json!({"key":r.key,"id":r.kind,"xyz":r.xyz.map(|v|v.round() as i64)}))
        .collect::<Vec<_>>();
    Ok(
        json!({"pieces":pieces,"links":links,"actors":actors,"repair":world.repair,"count":selected.len(),"changed":out!=b,"ticket":ticket,"destination":destination}),
    )
}
#[tauri::command]
pub async fn world_cleanup(
    state: tauri::State<'_, crate::AppState>,
    path: PathBuf,
    mode: String,
    selected: BTreeSet<usize>,
    template: Option<PathBuf>,
    export: Option<(String, PathBuf)>,
) -> AppResult<Value> {
    let root = state.data_dir.clone();
    let staged = state
        .db
        .list_all_mods()?
        .into_iter()
        .filter(|m| !m.is_master)
        .map(|m| (PathBuf::from(m.staging_path), m.folder_name))
        .collect::<Vec<_>>();
    let runtime = state
        .active_installation()
        .ok()
        .filter(|i| i.is_valid)
        .map(|i| PathBuf::from(i.runeschema_mods_dir));
    tokio::task::spawn_blocking(move || {
        let _ = crate::save_manifest::index_installed(&root, &staged, runtime.as_deref());
        let mut r = review(&path, &mode, selected, template.as_deref(), export)?;
        let owned = crate::save_manifest::collect(&root).unwrap_or_default();
        let buildings_owned = owned.get("Building");
        let mod_labels = crate::save_manifest::load_mod_labels(&root);
        let live_archive = crate::rsdw_archive::load_live_cache(&root);
        let mut vanilla_count = 0usize;
        let mut modded_count = 0usize;
        let mut unknown_count = 0usize;
        let mut by_mod: BTreeMap<String, usize> = BTreeMap::new();

        for row in r["pieces"].as_array_mut().ok_or_else(err)? {
            let pid = row["id"].as_str().ok_or_else(err)?.to_string();
            let is_native = crate::clean_save::native_building(&pid)?
                || live_archive
                    .as_ref()
                    .and_then(|l| l.ids.get("Building"))
                    .is_some_and(|s| s.contains(&pid));
            if is_native {
                vanilla_count += 1;
                row["status"] = json!("vanilla");
                if let Some(lbl) = live_archive
                    .as_ref()
                    .and_then(|l| crate::rsdw_archive::lookup_label(&l.labels, "Building", &pid))
                    .or_else(|| {
                        crate::rsdw_archive::lookup_label(
                            &crate::rsdw_archive::BUNDLED_ARCHIVE.labels,
                            "Building",
                            &pid,
                        )
                    })
                {
                    row["name"] = json!(lbl.name);
                    if let Some(ref g) = lbl.group {
                        row["group"] = json!(g);
                    }
                }
            } else {
                let owners = buildings_owned.and_then(|b| b.get(&pid));
                let mod_lbl = crate::rsdw_archive::lookup_label(&mod_labels, "Building", &pid);
                if let Some(o) = owners {
                    modded_count += 1;
                    row["status"] = json!("modded");
                    row["owners"] = json!(o);
                    for m in o {
                        *by_mod.entry(m.clone()).or_default() += 1;
                    }
                } else if let Some(lbl) = mod_lbl {
                    modded_count += 1;
                    row["status"] = json!("modded");
                    if let Some(ref m) = lbl.mod_name {
                        row["owners"] = json!([m]);
                        *by_mod.entry(m.clone()).or_default() += 1;
                    }
                } else {
                    unknown_count += 1;
                    row["status"] = json!("unknown");
                }
                if let Some(lbl) = mod_lbl {
                    row["name"] = json!(lbl.name);
                }
            }
        }
        r["summary"] = json!({
            "vanilla": vanilla_count,
            "modded": modded_count,
            "unknown": unknown_count,
            "byMod": by_mod,
        });
        Ok(r)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn block(name: &[u8], data: &[u8]) -> Vec<u8> {
        [name, &(data.len() as u32).to_le_bytes(), data].concat()
    }
    fn sample() -> Vec<u8> {
        let mut rows = vec![];
        for (k, link) in [(1u32, 2u32), (2, 1), (3, 99)] {
            let mut row = vec![0u8; 80];
            put(&mut row, 0, k as usize);
            put(&mut row, 4, 23);
            row[8..30].fill(b'a' + k as u8);
            put(&mut row, 72, 1);
            put(&mut row, 76, link as usize);
            rows.extend(row);
        }
        let records = [
            vec![0u8],
            block(b"Pces", &rows),
            block(b"Plts", &[]),
            block(b"Tree", &[]),
        ]
        .concat();
        let mut head = vec![0; 12];
        let name = b"GlobalBuildingManager_Test\0";
        put(&mut head, 4, name.len());
        head.splice(8..8, name.iter().copied());
        head.extend_from_slice(&[0; 8]);
        let obj = block(
            b"NOBJ",
            &[
                head,
                block(b"CORA", &[]),
                block(b"PROP", &[]),
                block(
                    b"CUST",
                    &[&(records.len() as u32).to_le_bytes()[..], &records].concat(),
                ),
            ]
            .concat(),
        );
        let mut actor = vec![0u8; 81];
        actor.extend(block(b"CORA", &[0; 70]));
        actor.extend(block(b"PROP", &[]));
        let mut custom = vec![0; 35];
        put(&mut custom, 0, 39);
        put(&mut custom, 8, 23);
        custom[12..34].fill(b'b');
        custom.extend(block(b"Cmpl", &[]));
        actor.extend(block(b"CUST", &custom));
        let lvl = block(
            b"LEVL",
            &[
                vec![0; 12],
                block(b"META", &[]),
                block(b"LATS", &obj),
                block(b"SATS", &block(b"SPWN", &actor)),
            ]
            .concat(),
        );
        block(
            b"SAVE",
            &[
                block(b"INFO", &[0; 16]),
                block(b"GLOB", &[2, 0, 0, 0, 65, 0]),
                block(b"LVLS", &lvl),
            ]
            .concat(),
        )
    }
    #[test]
    fn repairs_only_dangling_links_and_removes_matching_actor() {
        let b = sample();
        let world = World::parse(&b).unwrap();
        let (intact, _, _) = world.edit(&b, &BTreeSet::new(), false).unwrap();
        assert_eq!(b, intact);
        let (_, links, actors) = world.edit(&b, &BTreeSet::new(), true).unwrap();
        assert_eq!((links, actors), (1, 0));
        let (copy, links, actors) = world.edit(&b, &BTreeSet::from([1]), false).unwrap();
        assert_eq!((links, actors), (1, 1));
        assert_eq!(World::parse(&copy).unwrap().pieces.len(), 2);
        assert!(World::parse(&b[..b.len() - 1]).is_err());
        assert!(world.edit(&b, &BTreeSet::from([99]), false).is_err());
    }
    #[test]
    fn world_export_is_bound_to_preview() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("World.sav");
        let b = sample();
        fs::write(&p, &b).unwrap();
        let r = review(&p, "clear", Default::default(), None, None).unwrap();
        let exp = Some((r["ticket"].as_str().unwrap().into(), tmp.path().into()));
        assert!(review(&p, "clean", Default::default(), None, exp.clone()).is_err());
        let out = review(&p, "clear", Default::default(), None, exp).unwrap();
        let fresh = Path::new(out["destination"].as_str().unwrap());
        assert!(review(&p, "reset", Default::default(), Some(fresh), None).is_ok());
        assert_eq!(fs::read(p).unwrap(), b);
    }
    #[test]
    #[ignore]
    fn local_read_only_worlds() {
        let dir = std::env::var_os("SYNC_QA_WORLDS").unwrap();
        let mut count = 0;
        for item in fs::read_dir(dir).unwrap() {
            let path = item.unwrap().path();
            if path.extension().is_some_and(|x| x == "sav") {
                let b = payload(&path).unwrap();
                if !b.starts_with(b"SAVE") {
                    continue;
                }
                let w = World::parse(&b).unwrap();
                let (copy, _, actors) = w
                    .edit(&b, &w.pieces.iter().map(|p| p.key).collect(), true)
                    .unwrap();
                assert!(ids(&copy).unwrap().is_empty());
                println!(
                    "{} pieces, {} actors, repair {}",
                    w.pieces.len(),
                    actors,
                    w.repair
                );
                count += 1;
            }
        }
        assert!(count > 0);
    }
}
