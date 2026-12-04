//! How many files of each group fill in each field, and which files fill in the rare ones.
//!
//! The indexer stores, per file, the distinct field paths whose value isn't the default (`file_field`, a sorted list
//! of `path` ids packed as delta varints). After every index, `rebuild` counts them per group into `field_stat`
//! and lists the files behind the rare ones (`field_rare`). "What makes this file unusual" reads both.

use std::collections::HashMap;

use anyhow::Result;
use rusqlite::{Connection, params};

/// A field is rare in its group when fewer than 1 % of the group's files fill it in and at most this many do.
pub const RARE_MAX: i64 = 500;

/// Packs path ids (sorted, deduplicated here) as delta varints.
pub fn encode(ids: &mut Vec<i64>) -> Vec<u8> {
    ids.sort_unstable();
    ids.dedup();
    let mut out = Vec::with_capacity(ids.len() * 2);
    let mut prev = 0i64;
    for &id in ids.iter() {
        let mut d = (id - prev) as u64;
        prev = id;
        loop {
            let b = (d & 0x7f) as u8;
            d >>= 7;
            if d == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
    }
    out
}

/// Unpacks what `encode` wrote.
pub fn decode(bytes: &[u8]) -> Vec<i64> {
    let mut out = Vec::new();
    let mut prev = 0i64;
    let mut d = 0u64;
    let mut shift = 0;
    for &b in bytes {
        d |= u64::from(b & 0x7f) << shift;
        if b & 0x80 == 0 {
            prev += d as i64;
            out.push(prev);
            d = 0;
            shift = 0;
        } else {
            shift += 7;
        }
    }
    out
}

/// Whether `n` files out of a group of `group_files` makes a field rare.
pub fn is_rare(n: i64, group_files: i64) -> bool {
    n > 0 && n <= RARE_MAX && n * 100 < group_files
}

/// Recounts `field_stat` and `field_rare` from `file_field`.
pub fn rebuild(conn: &mut Connection) -> Result<()> {
    let group_files: HashMap<i64, i64> = {
        let mut stmt = conn.prepare("SELECT grp, COUNT(*) FROM file GROUP BY grp")?;
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?
    };
    let mut counts: HashMap<(i64, i64), i64> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT f.grp, ff.paths FROM file_field ff JOIN file f ON f.id = ff.file")?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let grp: i64 = r.get(0)?;
            let blob = r.get_ref(1)?.as_blob()?;
            for p in decode(blob) {
                *counts.entry((grp, p)).or_default() += 1;
            }
        }
    }
    let rare: HashMap<(i64, i64), ()> = counts
        .iter()
        .filter(|((g, _), n)| is_rare(**n, group_files.get(g).copied().unwrap_or(0)))
        .map(|(k, _)| (*k, ()))
        .collect();

    let tx = conn.transaction()?;
    tx.execute("DELETE FROM field_stat", [])?;
    tx.execute("DELETE FROM field_rare", [])?;
    {
        let mut ins = tx.prepare("INSERT INTO field_stat(grp, path, n) VALUES (?1, ?2, ?3)")?;
        for ((g, p), n) in &counts {
            ins.execute(params![g, p, n])?;
        }
    }
    if !rare.is_empty() {
        let mut ins =
            tx.prepare("INSERT OR IGNORE INTO field_rare(grp, path, file) VALUES (?1, ?2, ?3)")?;
        let mut stmt = tx.prepare(
            "SELECT f.grp, ff.file, ff.paths FROM file_field ff JOIN file f ON f.id = ff.file",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let grp: i64 = r.get(0)?;
            let file: i64 = r.get(1)?;
            let blob = r.get_ref(2)?.as_blob()?;
            for p in decode(blob) {
                if rare.contains_key(&(grp, p)) {
                    ins.execute(params![grp, p, file])?;
                }
            }
        }
    }
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn varints_round_trip() {
        let mut ids = vec![300, 5, 5, 1, 70000, 128];
        let bytes = encode(&mut ids);
        assert_eq!(decode(&bytes), vec![1, 5, 128, 300, 70000]);
        assert!(decode(&encode(&mut Vec::new())).is_empty());
    }

    #[test]
    fn rarity() {
        assert!(is_rare(17, 12_000));
        assert!(!is_rare(200, 12_000));
        assert!(!is_rare(0, 12_000));
        assert!(!is_rare(600, 1_000_000));
    }
}
