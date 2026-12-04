//! One file's history across every indexed build: where it exists (a file, encrypted, not exported, absent)
//! and what changed between each build and the next (added, changed, noise only, renamed, removed,
//! encrypted, unlocked), with the field rows of each change. Builds are ordered by version; files are matched
//! by SNO, then by group + name. Read on demand: both files are read (folder or snapshot) and diffed with
//! the compare rules, so no compare pair has to exist.

use std::path::Path;

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use crate::compare::{self, StringDiff};
use crate::fielddiff::{self, Row};
use crate::registry::{self, BuildInfo};
use crate::schema;

/// Rows kept per step (all are counted).
pub const MAX_ROWS: usize = 400;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Presence {
    pub build: String,
    pub label: String,
    pub version: Option<String>,
    /// `file`, `encrypted`, `notExported` (in the TOC, no file) or `absent`.
    pub state: &'static str,
    pub sno: Option<i64>,
    pub group: Option<String>,
    pub name: Option<String>,
    /// The encryption key's name, when encrypted.
    pub key: Option<String>,
    /// Read from the build's snapshot because its folder is gone.
    pub snapshot_only: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub from: String,
    pub to: String,
    /// `added`, `removed`, `changed`, `noise` (only noise rules fired), `formatOnly` (bytes differ, values
    /// don't), `same`, `renamed` (name changed, no real field change), `encrypted`, `unlocked`, or `none`
    /// (absent or encrypted in both).
    pub status: &'static str,
    pub renamed_from: Option<String>,
    pub rows: Vec<Row>,
    pub total: u64,
    pub noise: u64,
    pub truncated: bool,
    pub strings: Option<StringDiff>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub sno: i64,
    /// Oldest build first.
    pub builds: Vec<Presence>,
    /// One per pair of neighbouring builds.
    pub steps: Vec<Step>,
}

/// The numbers of a version ("3.3.0.74415") or of the first version-like run in a label ("3.2.4 live").
fn version_key(b: &BuildInfo) -> Vec<u64> {
    let text = b.version.clone().unwrap_or_else(|| b.label.clone());
    let start = text
        .find(|c: char| c.is_ascii_digit())
        .unwrap_or(text.len());
    text[start..]
        .split(|c: char| !c.is_ascii_digit() && c != '.')
        .next()
        .unwrap_or("")
        .split('.')
        .filter_map(|p| p.parse().ok())
        .collect()
}

/// Builds in history order: by version, then by when they were indexed.
pub fn ordered(builds: Vec<BuildInfo>) -> Vec<BuildInfo> {
    let mut b: Vec<BuildInfo> = builds.into_iter().filter(|b| b.state == "ready").collect();
    b.sort_by(|x, y| {
        version_key(x)
            .cmp(&version_key(y))
            .then(x.indexed_at.cmp(&y.indexed_at))
            .then(x.label.cmp(&y.label))
    });
    b
}

/// The ready builds indexed before `id` in history order, oldest first.
pub fn earlier_builds(builds_dir: &Path, id: &str) -> Vec<BuildInfo> {
    let all = ordered(crate::registry::list(builds_dir));
    match all.iter().position(|b| b.id == id) {
        Some(i) => all[..i].to_vec(),
        None => Vec::new(),
    }
}

/// The ready build just before `id` in history order.
pub fn build_before(builds_dir: &Path, id: &str) -> Option<BuildInfo> {
    earlier_builds(builds_dir, id).pop()
}

/// `earlier_builds` with each index opened for reading (builds whose index won't open are skipped).
pub fn open_earlier(builds_dir: &Path, id: &str) -> Vec<(BuildInfo, Connection)> {
    earlier_builds(builds_dir, id)
        .into_iter()
        .filter_map(|b| {
            let c = crate::schema::open_read(&crate::registry::db_path(builds_dir, &b.id)).ok()?;
            Some((b, c))
        })
        .collect()
}

struct Found {
    sno: i64,
    group: String,
    name: String,
    relpath: String,
    hash: Vec<u8>,
}

fn find(
    conn: &Connection,
    sno: i64,
    group: Option<&str>,
    name: Option<&str>,
) -> Result<Option<Found>> {
    let map = |r: &rusqlite::Row| {
        Ok(Found {
            sno: r.get(0)?,
            group: r.get(1)?,
            name: r.get(2)?,
            relpath: r.get(3)?,
            hash: r.get(4)?,
        })
    };
    let by_sno = conn
        .prepare_cached(
            "SELECT f.sno, g.name, f.name, f.relpath, f.hash FROM file f JOIN grp g ON g.id = f.grp
             WHERE f.sno = ?1 ORDER BY f.id LIMIT 1",
        )?
        .query_row([sno], map)
        .optional()?;
    if by_sno.is_some() {
        return Ok(by_sno);
    }
    let (Some(group), Some(name)) = (group, name) else {
        return Ok(None);
    };
    Ok(conn
        .prepare_cached(
            "SELECT f.sno, g.name, f.name, f.relpath, f.hash FROM file f JOIN grp g ON g.id = f.grp
             WHERE g.name = ?1 AND f.name = ?2 COLLATE NOCASE ORDER BY f.id LIMIT 1",
        )?
        .query_row([group, name], map)
        .optional()?)
}

/// The StringList holding a file's text: the file itself for a StringList, else the list linked to it.
fn strings_sno(conn: &Connection, sno: i64, group: &str) -> Result<Option<i64>> {
    if group == "StringList" {
        return Ok(Some(sno));
    }
    Ok(conn
        .prepare_cached(
            "SELECT s.sno FROM strlist l JOIN file s ON s.id = l.stl JOIN file e ON e.id = l.entity
             WHERE e.sno = ?1 LIMIT 1",
        )?
        .query_row([sno], |r| r.get(0))
        .optional()?)
}

/// A TOC entry: group, name, encrypted, key.
type TocRow = (Option<String>, Option<String>, i64, Option<String>);

struct Side {
    info: BuildInfo,
    conn: Option<Connection>,
    found: Option<Found>,
    presence: Presence,
}

/// The history of the file with this SNO (or, in builds where that SNO has no file, the file with the same
/// group and name).
pub fn history(builds_dir: &Path, sno: i64) -> Result<History> {
    let builds = ordered(registry::list(builds_dir));
    // the group and name, from the newest build that has the file
    let mut ident: Option<(String, String)> = None;
    let mut conns = Vec::new();
    for b in &builds {
        let conn = schema::open_read(&registry::db_path(builds_dir, &b.id)).ok();
        conns.push(conn);
    }
    for conn in conns.iter().rev().flatten() {
        if let Some(f) = find(conn, sno, None, None)? {
            ident = Some((f.group, f.name));
            break;
        }
    }
    let (group, name) = match &ident {
        Some((g, n)) => (Some(g.as_str()), Some(n.as_str())),
        None => (None, None),
    };

    let mut sides = Vec::new();
    for (b, conn) in builds.into_iter().zip(conns) {
        let found = match &conn {
            Some(c) => find(c, sno, group, name)?,
            None => None,
        };
        let toc: Option<TocRow> = match (&conn, &found) {
            (Some(c), None) => c
                .prepare_cached(
                    "SELECT g.name, t.name, t.encrypted, t.key_id FROM toc t LEFT JOIN grp g ON g.id = t.grp
                     WHERE t.sno = ?1",
                )?
                .query_row([sno], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .optional()?,
            _ => None,
        };
        let presence = Presence {
            build: b.id.clone(),
            label: b.label.clone(),
            version: b.version.clone(),
            state: match (&found, &toc) {
                (Some(_), _) => "file",
                (None, Some((_, _, enc, _))) if *enc != 0 => "encrypted",
                (None, Some(_)) => "notExported",
                (None, None) => "absent",
            },
            sno: found.as_ref().map(|f| f.sno).or(toc.as_ref().map(|_| sno)),
            group: found
                .as_ref()
                .map(|f| f.group.clone())
                .or(toc.as_ref().and_then(|t| t.0.clone())),
            name: found.as_ref().map(|f| f.name.clone()).or(toc
                .as_ref()
                .and_then(|t| t.1.clone())
                .filter(|n| !n.is_empty())),
            key: toc.as_ref().and_then(|t| t.3.clone()),
            snapshot_only: b.folder_missing && b.snapshot.is_some(),
        };
        sides.push(Side {
            info: b,
            conn,
            found,
            presence,
        });
    }

    let mut steps = Vec::new();
    for pair in sides.windows(2) {
        steps.push(step(builds_dir, &pair[0], &pair[1]));
    }
    Ok(History {
        sno,
        builds: sides.into_iter().map(|s| s.presence).collect(),
        steps,
    })
}

fn step(builds_dir: &Path, a: &Side, b: &Side) -> Step {
    let mut s = Step {
        from: a.info.id.clone(),
        to: b.info.id.clone(),
        status: "none",
        renamed_from: None,
        rows: Vec::new(),
        total: 0,
        noise: 0,
        truncated: false,
        strings: None,
        error: None,
    };
    let (pa, pb) = (a.presence.state, b.presence.state);
    match (&a.found, &b.found) {
        (Some(fa), Some(fb)) => {
            if fa.name != fb.name {
                s.renamed_from = Some(fa.name.clone());
            }
            if let (Some(ca), Some(cb)) = (&a.conn, &b.conn) {
                let sa = strings_sno(ca, fa.sno, &fa.group).ok().flatten();
                let sb = strings_sno(cb, fb.sno, &fb.group).ok().flatten();
                if sa.is_some() || sb.is_some() {
                    match compare::string_diff(ca, cb, sa, sb) {
                        Ok(d) if !d.changes.is_empty() => s.strings = Some(d),
                        Ok(_) => {}
                        Err(e) => s.error = Some(format!("{e:#}")),
                    }
                }
            }
            if fa.hash == fb.hash {
                s.status = "same";
            } else {
                let read = |side: &Side, rel: &str| -> Result<Value> {
                    let src = registry::source(builds_dir, &side.info);
                    Ok(serde_json::from_slice(&src.read(rel)?)?)
                };
                match (read(a, &fa.relpath), read(b, &fb.relpath)) {
                    (Ok(va), Ok(vb)) => {
                        let d = fielddiff::diff(&va, &vb, MAX_ROWS, &crate::noise::active());
                        s.truncated = d.truncated();
                        s.total = d.total;
                        s.noise = d.noise;
                        s.status = if d.real() > 0 {
                            "changed"
                        } else if d.total > 0 {
                            "noise"
                        } else {
                            "formatOnly"
                        };
                        s.rows = d.rows;
                    }
                    (Err(e), _) | (_, Err(e)) => {
                        s.status = "changed";
                        s.error = Some(format!("couldn't read the file: {e:#}"));
                    }
                }
            }
            // a rename always changes __fileName__; nothing else real changed
            let only_name = s.status == "changed"
                && !s.truncated
                && s.error.is_none()
                && s.rows
                    .iter()
                    .all(|r| r.noise.is_some() || r.path == ".__fileName__");
            if s.renamed_from.is_some()
                && (only_name || matches!(s.status, "same" | "noise" | "formatOnly"))
            {
                s.status = "renamed";
            }
            if s.strings.is_some() && matches!(s.status, "same" | "noise" | "formatOnly") {
                s.status = "changed";
            }
        }
        (None, Some(_)) => {
            s.status = if pa == "encrypted" {
                "unlocked"
            } else {
                "added"
            }
        }
        (Some(_), None) => {
            s.status = if pb == "encrypted" {
                "encrypted"
            } else {
                "removed"
            }
        }
        (None, None) => {
            if pa != "encrypted" && pb == "encrypted" {
                s.status = "encrypted";
            } else if pa == "encrypted" && pb != "encrypted" && pb != "absent" {
                s.status = "unlocked";
            }
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build(label: &str, version: Option<&str>, at: i64) -> BuildInfo {
        BuildInfo {
            id: label.replace(' ', "-"),
            label: label.into(),
            folder: String::new(),
            root: String::new(),
            version: version.map(String::from),
            state: "ready".into(),
            files: 0,
            bytes: 0,
            index_bytes: 0,
            indexed_at: Some(at),
            index_ms: None,
            partial: false,
            encrypted: 0,
            folder_missing: false,
            snapshot: None,
        }
    }

    #[test]
    fn orders_by_version_then_time() {
        let b = ordered(vec![
            build("3.3.0 own", Some("3.3.0.74415"), 5),
            build("3.2.4 live", None, 9),
            build("3.3.0 PTR", Some("3.3.0.74145"), 1),
            build("3.3.0 d4data", Some("3.3.0.74415"), 7),
        ]);
        let labels: Vec<&str> = b.iter().map(|b| b.label.as_str()).collect();
        assert_eq!(
            labels,
            ["3.2.4 live", "3.3.0 PTR", "3.3.0 own", "3.3.0 d4data"]
        );
    }
}
