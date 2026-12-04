//! What the entity page shows: a file's header, its references in both directions, its strings, and the
//! index's view of links found in its JSON.

use std::collections::HashMap;

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use crate::doc::{Link, Node};
use crate::extract::status;
use crate::search::{BRIEF_COLS, FileBrief, brief};

/// Kinds of links between files.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RefKind {
    /// An SNO reference (`DT_SNO` / `DT_SNO_NAME`).
    Sno,
    /// A GameBalance row (`DT_GBID`).
    Gbid,
    /// A marker inside a MarkerSet (`MarkerHandle`).
    Marker,
    /// An `h*` field that isn't resolved (yet).
    Handle,
    /// An `h*` field matching a texture atlas frame.
    Image,
    /// An `h*` field matching a StringList label hash (can match several lists).
    Label,
    /// A `szString` value (server messages and other plain strings) shared with other files.
    Text,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    pub id: i64,
    pub sno: i64,
    pub group: String,
    pub name: String,
    pub display: Option<String>,
    pub type_name: Option<String>,
    pub size: i64,
    /// Path relative to the build's `json` folder.
    pub relpath: String,
    pub in_deg: i64,
    pub out_deg: i64,
    pub parse_error: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TocInfo {
    pub group_id: Option<i64>,
    pub group: Option<String>,
    pub name: Option<String>,
    pub encrypted: bool,
    pub key_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    pub sno: i64,
    /// The exported file, when this SNO has one in this build.
    pub file: Option<FileInfo>,
    /// The CoreTOC / EncryptedSNOs entry.
    pub toc: Option<TocInfo>,
    /// ok when the file is in this export; otherwise encrypted, notExported or missing.
    pub status: &'static str,
    /// StringLists that name this entity.
    pub string_lists: Vec<FileBrief>,
    /// For a StringList: the entity it names.
    pub entity: Option<FileBrief>,
    /// Which Logic view the file has: condition / quest / world / inline (see `logic::logic_kind`).
    pub logic: Option<&'static str>,
    /// The atlas frame the file shows as its icon (through one of its image handles).
    pub icon: Option<crate::texview::IconRef>,
    /// Files that reference this one, counted like the Referenced by tab: SNO references plus references to its
    /// GameBalance rows, atlas frames and StringList labels (one count per kind a file uses).
    pub referenced_by: i64,
}

fn file_info(r: &Row) -> rusqlite::Result<FileInfo> {
    Ok(FileInfo {
        id: r.get(0)?,
        sno: r.get(1)?,
        group: r.get(2)?,
        name: r.get(3)?,
        display: r.get(4)?,
        type_name: r.get(5)?,
        size: r.get(6)?,
        relpath: r.get(7)?,
        in_deg: r.get(8)?,
        out_deg: r.get(9)?,
        parse_error: r.get::<_, i64>(10)? & crate::index::flags::PARSE_ERROR != 0,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupCount {
    pub group: String,
    pub files: i64,
}

/// Files per group, largest first.
pub fn group_counts(conn: &Connection) -> Result<Vec<GroupCount>> {
    let mut stmt = conn.prepare_cached(
        "SELECT g.name, x.n FROM (SELECT grp, count(*) AS n FROM file GROUP BY grp) x
         JOIN grp g ON g.id = x.grp ORDER BY x.n DESC, g.name",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(GroupCount {
            group: r.get(0)?,
            files: r.get(1)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Finds an SNO from user input: an SNO id, `Group/Name`, an exact internal name, or a GameBalance row name (the
/// table that holds it).
pub fn resolve(conn: &Connection, key: &str) -> Result<Option<i64>> {
    let key = key.trim();
    if let Ok(sno) = key.parse::<i64>() {
        return Ok(Some(sno));
    }
    if let Some((group, name)) = key.split_once('/') {
        let found = conn
            .query_row(
                "SELECT f.sno FROM file f JOIN grp g ON g.id = f.grp
                 WHERE g.name = ?1 COLLATE NOCASE AND f.name = ?2 COLLATE NOCASE LIMIT 1",
                params![group, name],
                |r| r.get(0),
            )
            .optional()?;
        if found.is_some() {
            return Ok(found);
        }
    }
    let by_name = conn
        .query_row(
            "SELECT sno FROM file WHERE name = ?1 COLLATE NOCASE ORDER BY grp LIMIT 1",
            [key],
            |r| r.get(0),
        )
        .optional()?;
    if by_name.is_some() {
        return Ok(by_name);
    }
    Ok(conn
        .query_row(
            "SELECT f.sno FROM gb_row r JOIN file f ON f.id = r.file WHERE r.name = ?1 COLLATE NOCASE
             ORDER BY f.id LIMIT 1",
            [key],
            |r| r.get(0),
        )
        .optional()?)
}

pub fn file_by_sno(conn: &Connection, sno: i64) -> Result<Option<FileInfo>> {
    Ok(conn
        .query_row(
            "SELECT f.id, f.sno, g.name, f.name, f.display, f.type, f.size, f.relpath, f.in_deg, f.out_deg, f.flags
             FROM file f JOIN grp g ON g.id = f.grp WHERE f.sno = ?1 ORDER BY f.id LIMIT 1",
            [sno],
            file_info,
        )
        .optional()?)
}

fn toc_info(conn: &Connection, sno: i64) -> Result<Option<TocInfo>> {
    Ok(conn
        .query_row(
            "SELECT t.grp, g.name, t.name, t.encrypted, t.key_id FROM toc t LEFT JOIN grp g ON g.id = t.grp
             WHERE t.sno = ?1",
            [sno],
            |r| {
                Ok(TocInfo {
                    group_id: r.get(0)?,
                    group: r.get(1)?,
                    name: r.get(2)?,
                    encrypted: r.get::<_, i64>(3)? != 0,
                    key_id: r.get(4)?,
                })
            },
        )
        .optional()?)
}

fn missing_status(toc: Option<&TocInfo>) -> &'static str {
    match toc {
        Some(t) if t.encrypted => status::name(status::ENCRYPTED),
        Some(t) if t.name.is_some() => status::name(status::NOT_EXPORTED),
        _ => status::name(status::MISSING),
    }
}

/// The entity page header. `None` when the SNO is unknown to this build (no file, no TOC entry and
/// nothing references it).
pub fn header(conn: &Connection, sno: i64) -> Result<Option<Header>> {
    let file = file_by_sno(conn, sno)?;
    let toc = toc_info(conn, sno)?;
    if file.is_none() && toc.is_none() {
        let referenced = conn
            .query_row(
                "SELECT 1 FROM sno_ref WHERE dst = ?1 LIMIT 1",
                [sno],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
        if !referenced {
            return Ok(None);
        }
    }
    let status = if file.is_some() {
        status::name(status::OK)
    } else {
        missing_status(toc.as_ref())
    };
    let (string_lists, entity) = match &file {
        Some(f) => {
            let mut stmt = conn.prepare_cached(&format!(
                "SELECT {BRIEF_COLS} FROM strlist s JOIN file f ON f.id = s.stl JOIN grp g ON g.id = f.grp
                 WHERE s.entity = ?1 ORDER BY f.name"
            ))?;
            let lists = stmt
                .query_map([f.id], |r| brief(r, 0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let entity = conn
                .query_row(
                    &format!(
                        "SELECT {BRIEF_COLS} FROM strlist s JOIN file f ON f.id = s.entity JOIN grp g ON g.id = f.grp
                         WHERE s.stl = ?1"
                    ),
                    [f.id],
                    |r| brief(r, 0),
                )
                .optional()?;
            (lists, entity)
        }
        None => (Vec::new(), None),
    };
    let logic = match &file {
        Some(f) => crate::logic::logic_kind(conn, f.id, &f.group)?,
        None => None,
    };
    let icon = match &file {
        Some(f) => crate::texview::icon_of(conn, f.id)?,
        None => None,
    };
    let referenced_by = incoming_count(conn, sno, file.as_ref().map(|f| f.id))?;
    Ok(Some(Header {
        sno,
        file,
        toc,
        status,
        string_lists,
        entity,
        logic,
        icon,
        referenced_by,
    }))
}

/// Where a reference points.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub sno: Option<i64>,
    pub group: Option<String>,
    pub name: Option<String>,
    pub display: Option<String>,
    /// ok / encrypted / replaced / notExported / missing.
    pub status: &'static str,
}

/// References from this file to one target, with every field path that holds them.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutRef {
    pub kind: RefKind,
    pub target: Target,
    pub paths: Vec<String>,
    pub count: i64,
    /// GameBalance row name, `#nID`, frame number, label text or the shared string.
    pub detail: Option<String>,
    /// GBID, handle, marker nID, or (for strings) how many other files use the same string.
    pub value: Option<i64>,
    /// Marker references: what the marker places (filled by `placement::describe_out`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker: Option<Box<Target>>,
}

fn split_paths(s: Option<String>) -> Vec<String> {
    let mut paths: Vec<String> = s
        .unwrap_or_default()
        .split(',')
        .filter(|p| !p.is_empty())
        .map(str::to_owned)
        .collect();
    paths.sort();
    paths
}

fn split_names(s: Option<String>, max: usize) -> Option<String> {
    let s = s?;
    let mut names: Vec<&str> = s.split('\u{1f}').filter(|n| !n.is_empty()).collect();
    names.sort_unstable();
    names.dedup();
    let more = names.len().saturating_sub(max);
    let mut out = names.into_iter().take(max).collect::<Vec<_>>().join(", ");
    if more > 0 {
        out.push_str(&format!(" +{more} more"));
    }
    (!out.is_empty()).then_some(out)
}

/// Everything this file references, one row per target (sorted by kind, group and name).
pub fn outgoing(conn: &Connection, file_id: i64) -> Result<Vec<OutRef>> {
    let mut out = Vec::new();

    let mut stmt = conn.prepare_cached(
        "SELECT r.dst, MIN(r.status), group_concat(DISTINCT p.path), count(*),
                f.id, COALESCE(g.name, tg.name), COALESCE(f.name, t.name), f.display, t.encrypted
         FROM sno_ref r
         JOIN path p ON p.id = r.path
         LEFT JOIN file f ON f.sno = r.dst
         LEFT JOIN grp g ON g.id = f.grp
         LEFT JOIN toc t ON t.sno = r.dst
         LEFT JOIN grp tg ON tg.id = r.dst_grp
         WHERE r.src = ?1
         GROUP BY r.dst",
    )?;
    let rows = stmt.query_map([file_id], |r| {
        let st: i64 = if r.get::<_, Option<i64>>(4)?.is_some() {
            status::OK
        } else {
            r.get(1)?
        };
        Ok(OutRef {
            kind: RefKind::Sno,
            target: Target {
                sno: Some(r.get(0)?),
                group: r.get(5)?,
                name: r.get(6)?,
                display: r.get(7)?,
                status: status::name(st),
            },
            paths: split_paths(r.get(2)?),
            count: r.get(3)?,
            detail: None,
            value: None,
            marker: None,
        })
    })?;
    for row in rows {
        out.push(row?);
    }

    let mut stmt = conn.prepare_cached(
        "SELECT x.gb_type, x.gbid, x.paths, x.n, x.rname, f.sno, g.name, f.name, f.display
         FROM (SELECT r.gb_type, r.gbid, group_concat(DISTINCT p.path) AS paths, count(*) AS n,
                      (SELECT b.file FROM gb_row b WHERE b.gbid = r.gbid AND b.gb_type = r.gb_type LIMIT 1) AS fid,
                      (SELECT b.name FROM gb_row b WHERE b.gbid = r.gbid AND b.gb_type = r.gb_type LIMIT 1) AS rname
               FROM gbid_ref r JOIN path p ON p.id = r.path
               WHERE r.src = ?1 GROUP BY r.gb_type, r.gbid) AS x
         LEFT JOIN file f ON f.id = x.fid LEFT JOIN grp g ON g.id = f.grp",
    )?;
    let rows = stmt.query_map([file_id], |r| {
        let gb_type: i64 = r.get(0)?;
        let gbid: i64 = r.get(1)?;
        let row_name: Option<String> = r.get(4)?;
        let found: Option<i64> = r.get(5)?;
        Ok(OutRef {
            kind: RefKind::Gbid,
            target: Target {
                sno: found,
                group: r.get(6)?,
                name: r.get(7)?,
                display: r.get(8)?,
                status: if found.is_some() {
                    status::name(status::OK)
                } else {
                    status::name(status::MISSING)
                },
            },
            paths: split_paths(r.get(2)?),
            count: r.get(3)?,
            detail: Some(match row_name {
                Some(n) => format!("{n} (type {gb_type})"),
                None => format!("GBID {gbid} (type {gb_type})"),
            }),
            value: Some(gbid),
            marker: None,
        })
    })?;
    for row in rows {
        out.push(row?);
    }

    let mut stmt = conn.prepare_cached(
        "SELECT r.marker_set, r.nid, group_concat(DISTINCT p.path), count(*),
                f.id, COALESCE(g.name, tg.name), COALESCE(f.name, t.name), f.display, t.encrypted, t.name
         FROM marker_ref r
         JOIN path p ON p.id = r.path
         LEFT JOIN file f ON f.sno = r.marker_set
         LEFT JOIN grp g ON g.id = f.grp
         LEFT JOIN toc t ON t.sno = r.marker_set
         LEFT JOIN grp tg ON tg.id = t.grp
         WHERE r.src = ?1
         GROUP BY r.marker_set, r.nid",
    )?;
    let rows = stmt.query_map([file_id], |r| {
        let nid: i64 = r.get(1)?;
        let st = if r.get::<_, Option<i64>>(4)?.is_some() {
            status::OK
        } else if r.get::<_, Option<i64>>(8)? == Some(1) {
            status::ENCRYPTED
        } else if r.get::<_, Option<String>>(9)?.is_some() {
            status::NOT_EXPORTED
        } else {
            status::MISSING
        };
        Ok(OutRef {
            kind: RefKind::Marker,
            target: Target {
                sno: Some(r.get(0)?),
                group: r.get(5)?,
                name: r.get(6)?,
                display: r.get(7)?,
                status: status::name(st),
            },
            paths: split_paths(r.get(2)?),
            count: r.get(3)?,
            detail: Some(format!("marker #{nid}")),
            value: Some(nid),
            marker: None,
        })
    })?;
    for row in rows {
        out.push(row?);
    }

    // Handles: image frames, else StringList labels (preferring this entity's own lists).
    let handles: Vec<(i64, Option<String>, i64)> = {
        let mut stmt = conn.prepare_cached(
            "SELECT h.hash, group_concat(DISTINCT p.path), count(*) FROM hash_link h JOIN path p ON p.id = h.path
             WHERE h.src = ?1 GROUP BY h.hash",
        )?;
        stmt.query_map([file_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?
    };
    for (hash, paths, count) in handles {
        if let Some(link) = resolve_handle(conn, Some(file_id), hash)? {
            out.push(OutRef {
                kind: link.kind,
                target: Target {
                    sno: link.sno,
                    group: link.group,
                    name: link.name,
                    display: link.display,
                    status: status::name(status::OK),
                },
                paths: split_paths(paths),
                count,
                detail: link.detail,
                value: Some(hash),
                marker: None,
            });
        }
    }

    let mut stmt = conn.prepare_cached(
        "SELECT s.value, group_concat(DISTINCT p.path), count(*),
                (SELECT count(DISTINCT s2.src) FROM str_link s2 WHERE s2.value = s.value) - 1
         FROM str_link s JOIN path p ON p.id = s.path
         WHERE s.src = ?1 GROUP BY s.value",
    )?;
    let rows = stmt.query_map([file_id], |r| {
        Ok(OutRef {
            kind: RefKind::Text,
            target: Target {
                sno: None,
                group: None,
                name: None,
                display: None,
                status: status::name(status::OK),
            },
            paths: split_paths(r.get(1)?),
            count: r.get(2)?,
            detail: Some(r.get(0)?),
            value: Some(r.get(3)?),
            marker: None,
        })
    })?;
    for row in rows {
        out.push(row?);
    }

    out.sort_by(|a, b| {
        let key = |r: &OutRef| {
            (
                kind_order(r.kind),
                r.target.group.clone().unwrap_or_default().to_lowercase(),
                r.target.name.clone().unwrap_or_default().to_lowercase(),
                r.detail.clone().unwrap_or_default(),
            )
        };
        key(a).cmp(&key(b))
    });
    Ok(out)
}

fn kind_order(kind: RefKind) -> u8 {
    match kind {
        RefKind::Sno => 0,
        RefKind::Marker => 1,
        RefKind::Gbid => 2,
        RefKind::Image => 3,
        RefKind::Label => 4,
        RefKind::Handle => 5,
        RefKind::Text => 6,
    }
}

/// Looks up an `h*` value: a texture atlas frame first, then StringList labels with that hash.
fn resolve_handle(conn: &Connection, file_id: Option<i64>, hash: i64) -> Result<Option<Link>> {
    let image = conn
        .prepare_cached(
            "SELECT i.frame, f.sno, g.name, f.name, f.display FROM image i
             JOIN file f ON f.id = i.tex JOIN grp g ON g.id = f.grp WHERE i.handle = ?1 LIMIT 1",
        )?
        .query_row([hash], |r| {
            Ok(Link {
                kind: RefKind::Image,
                sno: r.get(1)?,
                group: r.get(2)?,
                name: r.get(3)?,
                display: r.get(4)?,
                status: Some(status::name(status::OK)),
                value: Some(hash),
                gb_type: None,
                detail: Some(format!("frame {}", r.get::<_, i64>(0)?)),
                marker: None,
            })
        })
        .optional()?;
    if image.is_some() {
        return Ok(image);
    }
    let mut stmt = conn.prepare_cached(
        "SELECT l.label, l.text, f.sno, g.name, f.name, f.display FROM label l
         JOIN file f ON f.id = l.file JOIN grp g ON g.id = f.grp
         WHERE l.hash = ?1
         ORDER BY (l.file IN (SELECT stl FROM strlist WHERE entity = ?2)) DESC, f.name
         LIMIT 6",
    )?;
    let candidates: Vec<(String, String, i64, String, String, Option<String>)> = stmt
        .query_map(params![hash, file_id.unwrap_or(-1)], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let Some((label, text, sno, group, name, display)) = candidates.first().cloned() else {
        return Ok(None);
    };
    let mut detail = if text.is_empty() {
        label
    } else {
        format!("{label}: {text}")
    };
    if candidates.len() > 1 {
        let more = if candidates.len() == 6 {
            "5+".to_owned()
        } else {
            (candidates.len() - 1).to_string()
        };
        detail.push_str(&format!(" (also in {more} other lists)"));
    }
    Ok(Some(Link {
        kind: RefKind::Label,
        sno: Some(sno),
        group: Some(group),
        name: Some(name),
        display,
        status: Some(status::name(status::OK)),
        value: Some(hash),
        gb_type: None,
        detail: Some(detail),
        marker: None,
    }))
}

/// Counts of incoming references for one kind and source group.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InGroup {
    pub kind: RefKind,
    pub group: String,
    /// Distinct source files.
    pub files: i64,
    /// Reference count (a file can reference the target from several fields).
    pub refs: i64,
}

/// Incoming SQL per kind: (FROM/JOIN clause producing `r_src` and `r_path`, the WHERE key column).
fn incoming_from(kind: RefKind) -> Option<(&'static str, &'static str)> {
    Some(match kind {
        RefKind::Sno => ("sno_ref r", "r.dst = ?1"),
        RefKind::Gbid => (
            "gb_row b JOIN gbid_ref r ON r.gbid = b.gbid AND r.gb_type = b.gb_type",
            "b.file = ?1",
        ),
        RefKind::Image => (
            "image b JOIN hash_link r ON r.hash = b.handle",
            "b.tex = ?1",
        ),
        RefKind::Label => ("label b JOIN hash_link r ON r.hash = b.hash", "b.file = ?1"),
        _ => return None,
    })
}

const IN_KINDS: [RefKind; 4] = [RefKind::Sno, RefKind::Gbid, RefKind::Image, RefKind::Label];

fn incoming_key(kind: RefKind, sno: i64, file_id: Option<i64>) -> Option<i64> {
    if kind == RefKind::Sno {
        Some(sno)
    } else {
        file_id
    }
}

/// Distinct files referencing this SNO, per kind, summed (what the Referenced by tab lists).
pub fn incoming_count(conn: &Connection, sno: i64, file_id: Option<i64>) -> Result<i64> {
    let mut total = 0;
    for kind in IN_KINDS {
        let (Some((from, wh)), Some(key)) = (incoming_from(kind), incoming_key(kind, sno, file_id))
        else {
            continue;
        };
        let n: i64 = conn
            .prepare_cached(&format!(
                "SELECT count(DISTINCT r.src) FROM {from} WHERE {wh}"
            ))?
            .query_row([key], |r| r.get(0))?;
        total += n;
    }
    Ok(total)
}

/// Who references this SNO, counted by kind and source group (largest first).
pub fn incoming_groups(conn: &Connection, sno: i64) -> Result<Vec<InGroup>> {
    let file_id = file_by_sno(conn, sno)?.map(|f| f.id);
    let mut out = Vec::new();
    for kind in IN_KINDS {
        let (Some((from, wh)), Some(key)) = (incoming_from(kind), incoming_key(kind, sno, file_id))
        else {
            continue;
        };
        let mut stmt = conn.prepare_cached(&format!(
            "SELECT g.name, count(DISTINCT r.src), count(*) FROM {from}
             JOIN file f ON f.id = r.src JOIN grp g ON g.id = f.grp
             WHERE {wh} GROUP BY g.name"
        ))?;
        let rows = stmt.query_map([key], |r| {
            Ok(InGroup {
                kind,
                group: r.get(0)?,
                files: r.get(1)?,
                refs: r.get(2)?,
            })
        })?;
        for row in rows {
            out.push(row?);
        }
    }
    out.sort_by(|a, b| {
        (kind_order(a.kind), -a.files, a.group.to_lowercase()).cmp(&(
            kind_order(b.kind),
            -b.files,
            b.group.to_lowercase(),
        ))
    });
    Ok(out)
}

/// One file that references the target.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InRef {
    pub kind: RefKind,
    pub source: FileBrief,
    pub paths: Vec<String>,
    pub count: i64,
    /// GameBalance rows, frames or labels that are referenced.
    pub detail: Option<String>,
}

/// A page of files referencing `sno` with one kind, from one source group, sorted by name.
pub fn incoming(
    conn: &Connection,
    sno: i64,
    kind: RefKind,
    group: &str,
    offset: usize,
    limit: usize,
) -> Result<Vec<InRef>> {
    let file_id = file_by_sno(conn, sno)?.map(|f| f.id);
    let (Some((from, wh)), Some(key)) = (incoming_from(kind), incoming_key(kind, sno, file_id))
    else {
        return Ok(Vec::new());
    };
    let detail_col = match kind {
        RefKind::Gbid => "group_concat(b.name, char(31))",
        RefKind::Image => "group_concat('frame ' || b.frame, char(31))",
        RefKind::Label => "group_concat(b.label, char(31))",
        _ => "NULL",
    };
    // Page through the distinct source files first (hubs have ~100k references), then collect the
    // paths of just that page.
    let sources: Vec<FileBrief> = conn
        .prepare_cached(&format!(
            "SELECT {BRIEF_COLS} FROM (SELECT DISTINCT r.src AS src FROM {from} WHERE {wh}) s
             JOIN file f ON f.id = s.src JOIN grp g ON g.id = f.grp
             WHERE f.grp = (SELECT id FROM grp WHERE name = ?2)
             ORDER BY f.name COLLATE NOCASE, f.id LIMIT ?3 OFFSET ?4"
        ))?
        .query_map(params![key, group, limit as i64, offset as i64], |r| {
            brief(r, 0)
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut detail = conn.prepare_cached(&format!(
        "SELECT group_concat(DISTINCT p.path), count(*), {detail_col}
         FROM {from} JOIN path p ON p.id = r.path WHERE {wh} AND r.src = ?2"
    ))?;
    let mut out = Vec::with_capacity(sources.len());
    for source in sources {
        let (paths, count, names) = detail.query_row(params![key, source.id], |r| {
            Ok((
                r.get::<_, Option<String>>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })?;
        out.push(InRef {
            kind,
            source,
            paths: split_paths(paths),
            count,
            detail: split_names(names, 4),
        });
    }
    Ok(out)
}

/// One row of a GameBalance table and how many files read it by GBID.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RowIn {
    pub name: String,
    pub gbid: i64,
    pub gb_type: i64,
    pub files: i64,
    pub refs: i64,
}

/// Every row of the GameBalance table `file_id`, in file order, with its reader counts.
pub fn incoming_rows(conn: &Connection, file_id: i64) -> Result<Vec<RowIn>> {
    let mut stmt = conn.prepare_cached(
        "SELECT b.name, b.gbid, b.gb_type, count(DISTINCT r.src), count(r.src)
         FROM gb_row b LEFT JOIN gbid_ref r ON r.gbid = b.gbid AND r.gb_type = b.gb_type
         WHERE b.file = ?1 GROUP BY b.ordinal, b.gbid ORDER BY b.ordinal",
    )?;
    let rows = stmt.query_map([file_id], |r| {
        Ok(RowIn {
            name: r.get(0)?,
            gbid: r.get(1)?,
            gb_type: r.get(2)?,
            files: r.get(3)?,
            refs: r.get(4)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The row named `name` (exact, then ignoring case) in GameBalance table `file_id`: (gbid, gb type).
pub fn row_key(conn: &Connection, file_id: i64, name: &str) -> Result<Option<(i64, i64)>> {
    Ok(conn
        .prepare_cached(
            "SELECT gbid, gb_type FROM gb_row WHERE file = ?1 AND name = ?2 COLLATE NOCASE
             ORDER BY name = ?2 DESC LIMIT 1",
        )?
        .query_row(params![file_id, name], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?)
}

/// Files that read one GameBalance row by GBID, with the fields that do.
pub fn row_readers(conn: &Connection, gbid: i64, gb_type: i64, limit: usize) -> Result<Vec<InRef>> {
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT {BRIEF_COLS}, group_concat(DISTINCT p.path), count(*)
         FROM gbid_ref r JOIN file f ON f.id = r.src JOIN grp g ON g.id = f.grp JOIN path p ON p.id = r.path
         WHERE r.gbid = ?1 AND r.gb_type = ?2 GROUP BY r.src ORDER BY g.name, f.name COLLATE NOCASE LIMIT ?3"
    ))?;
    let rows = stmt.query_map(params![gbid, gb_type, limit as i64], |r| {
        Ok(InRef {
            kind: RefKind::Gbid,
            source: brief(r, 0)?,
            paths: split_paths(r.get(5)?),
            count: r.get(6)?,
            detail: None,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Files whose `szString` fields hold exactly `value` (e.g. every quest using one server message).
pub fn files_with_string(conn: &Connection, value: &str, limit: usize) -> Result<Vec<InRef>> {
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT {BRIEF_COLS}, group_concat(DISTINCT p.path), count(*)
         FROM str_link s JOIN file f ON f.id = s.src JOIN grp g ON g.id = f.grp JOIN path p ON p.id = s.path
         WHERE s.value = ?1 GROUP BY s.src ORDER BY g.name, f.name COLLATE NOCASE LIMIT ?2"
    ))?;
    let rows = stmt.query_map(params![value, limit as i64], |r| {
        Ok(InRef {
            kind: RefKind::Text,
            source: brief(r, 0)?,
            paths: split_paths(r.get(5)?),
            count: r.get(6)?,
            detail: None,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StringRow {
    pub label: String,
    pub text: String,
    pub hash: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StringTable {
    pub list: FileBrief,
    pub rows: Vec<StringRow>,
}

/// The file's own rows (for a StringList) and the rows of every StringList that names it.
pub fn strings(conn: &Connection, file_id: i64) -> Result<Vec<StringTable>> {
    let mut lists: Vec<FileBrief> = conn
        .prepare_cached(&format!(
            "SELECT {BRIEF_COLS} FROM file f JOIN grp g ON g.id = f.grp
             WHERE f.id = ?1 AND EXISTS (SELECT 1 FROM label l WHERE l.file = f.id)"
        ))?
        .query_map([file_id], |r| brief(r, 0))?
        .collect::<rusqlite::Result<_>>()?;
    lists.extend(
        conn.prepare_cached(&format!(
            "SELECT {BRIEF_COLS} FROM strlist s JOIN file f ON f.id = s.stl JOIN grp g ON g.id = f.grp
             WHERE s.entity = ?1 ORDER BY f.name"
        ))?
        .query_map([file_id], |r| brief(r, 0))?
        .collect::<rusqlite::Result<Vec<_>>>()?,
    );
    let mut stmt =
        conn.prepare_cached("SELECT label, text, hash FROM label WHERE file = ?1 ORDER BY id")?;
    let mut out = Vec::new();
    for list in lists {
        let rows = stmt
            .query_map([list.id], |r| {
                Ok(StringRow {
                    label: r.get(0)?,
                    text: r.get(1)?,
                    hash: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        out.push(StringTable { list, rows });
    }
    Ok(out)
}

/// Fills in what the index knows about the links in a page of JSON nodes (recursively).
pub fn resolve_links(conn: &Connection, file_id: Option<i64>, nodes: &mut [Node]) -> Result<()> {
    let mut seen: HashMap<(RefKind, i64, i64), Option<Link>> = HashMap::new();
    resolve_rec(conn, file_id, nodes, &mut seen)
}

/// What the index said about links already resolved, so repeated targets are looked up once.
pub type LinkCache = HashMap<(RefKind, i64, i64), Option<Link>>;

/// Fills in one link outside a file page (logic views); handles aren't resolved without a file.
pub fn resolve_link_cached(
    conn: &Connection,
    link: &mut Link,
    cache: &mut LinkCache,
) -> Result<()> {
    resolve_link(conn, None, link, cache)
}

fn resolve_rec(
    conn: &Connection,
    file_id: Option<i64>,
    nodes: &mut [Node],
    seen: &mut LinkCache,
) -> Result<()> {
    for node in nodes {
        if let Some(link) = node.link.as_mut() {
            resolve_link(conn, file_id, link, seen)?;
            if link.kind == RefKind::Handle && link.status.is_none() {
                // Unresolved handles are ordinary numbers; don't show them as links.
                node.link = None;
            }
        }
        // "Item_Name × 1" → "Rusted Bardiche × 1"
        if let (Some(mut link), Some(summary)) = (node.summary_link.take(), node.summary.as_mut()) {
            let name = link.name.clone().unwrap_or_default();
            let name = name.rsplit('/').next().unwrap_or(&name).to_string();
            resolve_link(conn, file_id, &mut link, seen)?;
            if let Some(display) = link.display.as_deref().map(crate::mapfind::plain)
                && !display.trim().is_empty()
                && summary.starts_with(&name)
            {
                *summary = format!("{}{}", display.trim(), &summary[name.len()..]);
            }
        }
        if let Some(children) = node.children.as_mut() {
            resolve_rec(conn, file_id, children, seen)?;
        }
    }
    Ok(())
}

fn resolve_link(
    conn: &Connection,
    file_id: Option<i64>,
    link: &mut Link,
    seen: &mut LinkCache,
) -> Result<()> {
    match link.kind {
        RefKind::Sno | RefKind::Marker => {
            let Some(sno) = link.sno else {
                return Ok(());
            };
            let key = (RefKind::Sno, sno, 0);
            let found = match seen.get(&key) {
                Some(v) => v.clone(),
                None => {
                    let v = sno_target(conn, sno)?;
                    seen.insert(key, v.clone());
                    v
                }
            };
            if let Some(t) = found {
                link.group = t.group.or(link.group.take());
                link.name = t.name.or(link.name.take());
                link.display = t.display;
                // The JSON's own flags (encrypted, replaced) win over "not exported / missing".
                if t.status == Some(status::name(status::OK)) || link.status.is_none() {
                    link.status = t.status;
                }
            }
            if link.kind == RefKind::Marker
                && let Some(nid) = link.value
            {
                link.detail = Some(format!("marker #{nid}"));
            }
        }
        RefKind::Gbid => {
            let (Some(gbid), Some(gb_type)) = (link.value, link.gb_type) else {
                return Ok(());
            };
            let row = conn
                .prepare_cached(
                    "SELECT b.name, f.sno, g.name, f.name, f.display FROM gb_row b
                     JOIN file f ON f.id = b.file JOIN grp g ON g.id = f.grp
                     WHERE b.gbid = ?1 AND b.gb_type = ?2 LIMIT 1",
                )?
                .query_row(params![gbid, gb_type], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, Option<String>>(4)?,
                    ))
                })
                .optional()?;
            match row {
                Some((row_name, sno, group, file_name, display)) => {
                    // For GBIDs `name` is the row name; `detail` names the GameBalance file holding it.
                    link.name = link.name.take().or(Some(row_name));
                    link.sno = Some(sno);
                    link.detail = Some(format!("{group}/{file_name}"));
                    link.group = Some(group);
                    link.display = display;
                    link.status = Some(status::name(status::OK));
                }
                None => link.status = Some(status::name(status::MISSING)),
            }
        }
        RefKind::Handle => {
            let Some(hash) = link.value else {
                return Ok(());
            };
            let key = (RefKind::Handle, hash, file_id.unwrap_or(-1));
            let found = match seen.get(&key) {
                Some(v) => v.clone(),
                None => {
                    let v = resolve_handle(conn, file_id, hash)?;
                    seen.insert(key, v.clone());
                    v
                }
            };
            if let Some(found) = found {
                *link = found;
            }
        }
        _ => {}
    }
    Ok(())
}

/// An SNO as a reference target (group, name, display name, status); None when nothing is known about it.
pub fn target_of(conn: &Connection, sno: i64) -> Result<Option<Target>> {
    Ok(sno_target(conn, sno)?.map(|l| Target {
        sno: l.sno,
        group: l.group,
        name: l.name,
        display: l.display,
        status: l.status.unwrap_or("missing"),
    }))
}

/// Group, name, display name and status of an SNO, from the file table or the TOC.
fn sno_target(conn: &Connection, sno: i64) -> Result<Option<Link>> {
    let file = conn
        .prepare_cached(
            "SELECT g.name, f.name, f.display FROM file f JOIN grp g ON g.id = f.grp WHERE f.sno = ?1 LIMIT 1",
        )?
        .query_row([sno], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })
        .optional()?;
    let mut link = Link {
        kind: RefKind::Sno,
        sno: Some(sno),
        group: None,
        name: None,
        display: None,
        status: None,
        value: None,
        gb_type: None,
        detail: None,
        marker: None,
    };
    if let Some((group, name, display)) = file {
        link.group = Some(group);
        link.name = Some(name);
        link.display = display;
        link.status = Some(status::name(status::OK));
        return Ok(Some(link));
    }
    let toc = toc_info(conn, sno)?;
    link.status = Some(missing_status(toc.as_ref()));
    if let Some(t) = toc {
        link.group = t.group;
        link.name = t.name;
    }
    Ok(Some(link))
}
