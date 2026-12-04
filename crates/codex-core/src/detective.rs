//! Detective tools over one build: the SNO ids next to a given one (the export has no timestamps, so neighbouring
//! ids are the best "created around the same time" proxy), every file holding a raw number together with the fields
//! that hold it, references that point at no exported file, and files nothing references.

use anyhow::{Result, bail};
use rayon::prelude::*;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;

use crate::extract::{round_float, status as ref_status};
use crate::reports::GroupCount;
use crate::search::{BRIEF_COLS, FileBrief, brief, parse_float, parse_int};
use crate::source::Source;

// ---- ID neighbours ----

/// (sno, group, name, encrypted, key id) from the TOC.
type TocRow = (i64, Option<String>, Option<String>, bool, Option<String>);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NeighbourRow {
    pub sno: i64,
    pub group: Option<String>,
    /// Empty for encrypted entries.
    pub name: Option<String>,
    /// The exported file, when there is one.
    pub file: Option<FileBrief>,
    pub encrypted: bool,
    pub key_id: Option<String>,
    /// Not in the TOC of the older build given (None when no build was given).
    pub new: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Neighbours {
    pub center: i64,
    /// Ids in order; the ones before `center`, then `center` itself when the build knows it, then the ones after.
    pub rows: Vec<NeighbourRow>,
    /// Number of rows before the center.
    pub before: usize,
}

/// The `count` SNO ids on each side of `sno` that the build knows (exported or not), optionally of one group,
/// marked new when `older` doesn't know them.
pub fn neighbours(
    conn: &Connection,
    sno: i64,
    count: usize,
    group: Option<&str>,
    older: Option<&Connection>,
) -> Result<Neighbours> {
    let count = count.clamp(1, 500) as i64;
    let grp: Option<i64> = match group {
        Some(g) => match conn
            .query_row(
                "SELECT id FROM grp WHERE name = ?1 COLLATE NOCASE",
                [g],
                |r| r.get(0),
            )
            .optional()?
        {
            Some(id) => Some(id),
            None => bail!("no group called {g}"),
        },
        None => None,
    };
    let cols = "t.sno, g.name, NULLIF(t.name, ''), t.encrypted, t.key_id";
    let filter = "(?3 IS NULL OR t.grp = ?3)";
    let read = |sql: &str| -> Result<Vec<TocRow>> {
        Ok(conn
            .prepare(sql)?
            .query_map(params![sno, count, grp], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })?
            .collect::<rusqlite::Result<_>>()?)
    };
    let mut before = read(&format!(
        "SELECT {cols} FROM toc t LEFT JOIN grp g ON g.id = t.grp WHERE t.sno < ?1 AND {filter}
         ORDER BY t.sno DESC LIMIT ?2"
    ))?;
    before.reverse();
    let mut after = read(&format!(
        "SELECT {cols} FROM toc t LEFT JOIN grp g ON g.id = t.grp WHERE t.sno >= ?1 AND {filter}
         ORDER BY t.sno LIMIT ?2 + 1"
    ))?;
    // one extra row was read for the center itself; drop it when the build doesn't know the center
    if after.first().is_some_and(|r| r.0 != sno) {
        after.truncate(count as usize);
    }
    let n_before = before.len();
    let mut file_q = conn.prepare_cached(&format!(
        "SELECT {BRIEF_COLS} FROM file f JOIN grp g ON g.id = f.grp WHERE f.sno = ?1 LIMIT 1"
    ))?;
    let mut older_q = match older {
        Some(o) => Some(o.prepare("SELECT 1 FROM toc WHERE sno = ?1")?),
        None => None,
    };
    let mut rows = Vec::with_capacity(before.len() + after.len());
    for (sno, group, name, encrypted, key_id) in before.into_iter().chain(after) {
        let file = file_q.query_row([sno], |r| brief(r, 0)).optional()?;
        let new = match older_q.as_mut() {
            Some(q) => Some(!q.exists([sno])?),
            None => None,
        };
        rows.push(NeighbourRow {
            sno,
            group,
            name,
            file,
            encrypted,
            key_id,
            new,
        });
    }
    Ok(Neighbours {
        center: sno,
        rows,
        before: n_before,
    })
}

// ---- raw values ----

/// Fields listed per file.
const PATHS_PER_FILE: usize = 12;
/// Files larger than this aren't re-read for field paths.
const MAX_SCAN_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq)]
enum Wanted {
    Int(i64),
    Float(f64),
}

impl Wanted {
    fn parse(q: &str) -> Option<Wanted> {
        let q = q.trim();
        parse_int(q).map(Wanted::Int).or_else(|| {
            parse_float(q).map(|f| {
                // "12.0" is stored as the integer 12
                if f.fract() == 0.0 && f.abs() < 9.0e15 {
                    Wanted::Int(f as i64)
                } else {
                    Wanted::Float(round_float(f))
                }
            })
        })
    }

    fn matches(self, n: &serde_json::Number) -> bool {
        match self {
            Wanted::Int(want) => {
                if let Some(i) = n.as_i64() {
                    i == want
                } else if let Some(u) = n.as_u64() {
                    u as i64 == want
                } else {
                    n.as_f64()
                        .is_some_and(|f| f.fract() == 0.0 && f.abs() < 9.0e15 && f as i64 == want)
                }
            }
            Wanted::Float(want) => n
                .as_f64()
                .is_some_and(|f| f.fract() != 0.0 && round_float(f) == want),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValueFile {
    pub file: FileBrief,
    /// Fields holding the value, with array indices (".arPhases[3].dwUID").
    pub paths: Vec<String>,
    /// Matching fields past the ones listed.
    pub more: usize,
    /// Why no fields are listed (file too large, unreadable).
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValueHits {
    /// The value searched for, as the index stores it.
    pub value: String,
    /// "integer" or "float".
    pub kind: &'static str,
    pub total: usize,
    pub groups: Vec<GroupCount>,
    pub offset: usize,
    pub files: Vec<ValueFile>,
}

/// The `tHeader.szName` of a GameBalance row.
pub(crate) fn row_name(v: &Value) -> Option<&str> {
    v.get("tHeader")?
        .get("szName")?
        .as_str()
        .filter(|s| !s.is_empty())
}

fn find_paths(
    v: &Value,
    want: Wanted,
    path: &mut String,
    out: &mut Vec<String>,
    found: &mut usize,
) {
    match v {
        Value::Number(n) => {
            if want.matches(n) {
                *found += 1;
                if out.len() < PATHS_PER_FILE {
                    out.push(path.clone());
                }
            }
        }
        Value::Object(m) => {
            for (k, child) in m {
                if k == "__typeHash__" {
                    continue;
                }
                let len = path.len();
                path.push('.');
                path.push_str(k);
                find_paths(child, want, path, out, found);
                path.truncate(len);
            }
        }
        Value::Array(a) => {
            for (i, child) in a.iter().enumerate() {
                let len = path.len();
                path.push_str(&format!("[{i}]"));
                // GameBalance rows are named after their header: `.tEntries[17] (Row_Name)`
                if let Some(name) = row_name(child) {
                    path.push_str(&format!(" ({name})"));
                }
                find_paths(child, want, path, out, found);
                path.truncate(len);
            }
        }
        _ => {}
    }
}

fn scan_file(src: &Source, relpath: &str, want: Wanted) -> (Vec<String>, usize, Option<String>) {
    match src.stamp(relpath) {
        Ok(Some(st)) if st.size > MAX_SCAN_BYTES => {
            return (
                Vec::new(),
                0,
                Some(format!(
                    "{} MB: too large to scan for fields",
                    st.size / (1024 * 1024)
                )),
            );
        }
        Ok(None) => return (Vec::new(), 0, Some("the file isn't there".to_owned())),
        Err(e) => return (Vec::new(), 0, Some(format!("can't read the file: {e:#}"))),
        _ => {}
    }
    let parsed = src
        .read(relpath)
        .map_err(|e| format!("{e:#}"))
        .and_then(|b| serde_json::from_slice::<Value>(&b).map_err(|e| e.to_string()));
    match parsed {
        Ok(v) => {
            let (mut out, mut found) = (Vec::new(), 0);
            find_paths(&v, want, &mut String::new(), &mut out, &mut found);
            let more = found.saturating_sub(out.len());
            let note = (found == 0).then(|| "only inside fields the index skips".to_owned());
            (out, more, note)
        }
        Err(e) => (Vec::new(), 0, Some(format!("can't read the file: {e}"))),
    }
}

/// Every file of the build holding the number `q` (an integer, or a float compared at 6 significant digits), a
/// page at a time, each with the fields that hold it (read from the export file now).
pub fn value_files(
    conn: &Connection,
    root: &Source,
    q: &str,
    group: Option<&str>,
    offset: usize,
    limit: usize,
) -> Result<ValueHits> {
    let Some(want) = Wanted::parse(q) else {
        bail!("'{}' isn't a number", q.trim());
    };
    let (table, value, kind): (&str, rusqlite::types::Value, &'static str) = match want {
        Wanted::Int(i) => ("num", i.into(), "integer"),
        Wanted::Float(f) => ("numf", f.into(), "float"),
    };
    let groups: Vec<GroupCount> = conn
        .prepare(&format!(
            "SELECT g.name, COUNT(*) FROM {table} x JOIN file f ON f.id = x.file JOIN grp g ON g.id = f.grp
             WHERE x.v = ?1 GROUP BY g.name ORDER BY COUNT(*) DESC, g.name"
        ))?
        .query_map([&value], |r| {
            Ok(GroupCount {
                group: r.get(0)?,
                files: r.get::<_, i64>(1)? as usize,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let total = groups
        .iter()
        .filter(|g| group.is_none_or(|w| g.group.eq_ignore_ascii_case(w)))
        .map(|g| g.files)
        .sum();
    let page: Vec<(FileBrief, String)> = conn
        .prepare(&format!(
            "SELECT {BRIEF_COLS}, f.relpath FROM {table} x JOIN file f ON f.id = x.file JOIN grp g ON g.id = f.grp
             WHERE x.v = ?1 AND (?2 IS NULL OR g.name = ?2 COLLATE NOCASE)
             ORDER BY g.name, f.name COLLATE NOCASE LIMIT ?3 OFFSET ?4"
        ))?
        .query_map(
            params![value, group, limit.clamp(1, 200) as i64, offset as i64],
            |r| Ok((brief(r, 0)?, r.get(5)?)),
        )?
        .collect::<rusqlite::Result<_>>()?;
    let files = page
        .into_par_iter()
        .map(|(file, relpath)| {
            let (paths, more, note) = scan_file(root, &relpath, want);
            ValueFile {
                file,
                paths,
                more,
                note,
            }
        })
        .collect();
    let value = match want {
        Wanted::Int(i) => i.to_string(),
        Wanted::Float(f) => f.to_string(),
    };
    Ok(ValueHits {
        value,
        kind,
        total,
        groups,
        offset,
        files,
    })
}

// ---- dangling references ----

/// Referring files listed per target.
const SAMPLE_SOURCES: usize = 5;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusCount {
    pub status: &'static str,
    pub targets: usize,
    pub references: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DanglingRow {
    pub sno: i64,
    pub group: Option<String>,
    pub name: Option<String>,
    pub status: &'static str,
    pub key_id: Option<String>,
    /// Files referring to it.
    pub sources: usize,
    pub sample: Vec<FileBrief>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DanglingReport {
    pub statuses: Vec<StatusCount>,
    pub groups: Vec<GroupCount>,
    pub total: usize,
    pub offset: usize,
    pub rows: Vec<DanglingRow>,
}

/// Targets that references point at but the build doesn't export, most referenced first. `status` keeps one
/// status (`missing`, `notExported`, `encrypted`, `replaced`); `group` keeps targets of one group.
pub fn dangling(
    conn: &Connection,
    status: Option<&str>,
    group: Option<&str>,
    text: Option<&str>,
    offset: usize,
    limit: usize,
) -> Result<DanglingReport> {
    // an SNO id, or part of a name or group (case-insensitive)
    let text = text.map(str::trim).filter(|t| !t.is_empty());
    let text_sno = text.and_then(|t| t.parse::<i64>().ok());
    let text_lower = text.map(str::to_lowercase);
    if let Some(w) = status
        && !["missing", "notExported", "encrypted", "replaced"].contains(&w)
    {
        bail!("status must be missing, notExported, encrypted or replaced (got '{w}')");
    }
    // one pass over sno_ref; the few non-ok rows probe file(sno)
    let all: Vec<(i64, i64, usize, usize)> = conn
        .prepare(
            "SELECT r.dst, MIN(r.status), COUNT(DISTINCT r.src), COUNT(*) FROM sno_ref r
             WHERE r.status <> 0 AND NOT EXISTS (SELECT 1 FROM file t WHERE t.sno = r.dst)
             GROUP BY r.dst",
        )?
        .query_map([], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get::<_, i64>(2)? as usize,
                r.get::<_, i64>(3)? as usize,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut toc = conn.prepare_cached(
        "SELECT g.name, NULLIF(t.name, ''), t.key_id FROM toc t LEFT JOIN grp g ON g.id = t.grp WHERE t.sno = ?1",
    )?;
    // the TOC names the group of most targets; references carry the group of the rest
    let mut ref_grp = conn.prepare_cached(
        "SELECT g.name FROM sno_ref r JOIN grp g ON g.id = r.dst_grp WHERE r.dst = ?1 LIMIT 1",
    )?;
    let mut statuses: Vec<StatusCount> = Vec::new();
    let mut by_group: std::collections::BTreeMap<String, usize> = Default::default();
    let mut rows: Vec<DanglingRow> = Vec::new();
    for (dst, st, sources, refs) in all {
        let st = ref_status::name(st);
        match statuses.iter_mut().find(|s| s.status == st) {
            Some(s) => {
                s.targets += 1;
                s.references += refs;
            }
            None => statuses.push(StatusCount {
                status: st,
                targets: 1,
                references: refs,
            }),
        }
        if status.is_some_and(|w| w != st) {
            continue;
        }
        let (g, name, key_id): (Option<String>, Option<String>, Option<String>) = toc
            .query_row([dst], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()?
            .unwrap_or((None, None, None));
        let g = match g {
            Some(g) => Some(g),
            None => ref_grp.query_row([dst], |r| r.get(0)).optional()?,
        };
        let gname = g.clone().unwrap_or_else(|| "?".to_owned());
        if let Some(t) = &text_lower {
            let hit = text_sno == Some(dst)
                || name
                    .as_deref()
                    .is_some_and(|n| n.to_lowercase().contains(t.as_str()))
                || gname.to_lowercase().contains(t.as_str())
                || dst.to_string().contains(t.as_str());
            if !hit {
                continue;
            }
        }
        *by_group.entry(gname.clone()).or_default() += 1;
        if group.is_some_and(|w| !gname.eq_ignore_ascii_case(w)) {
            continue;
        }
        rows.push(DanglingRow {
            sno: dst,
            group: g,
            name,
            status: st,
            key_id,
            sources,
            sample: Vec::new(),
        });
    }
    statuses.sort_by_key(|s| std::cmp::Reverse(s.targets));
    let mut groups: Vec<GroupCount> = by_group
        .into_iter()
        .map(|(group, files)| GroupCount { group, files })
        .collect();
    groups.sort_by(|x, y| y.files.cmp(&x.files).then_with(|| x.group.cmp(&y.group)));
    rows.sort_by(|x, y| y.sources.cmp(&x.sources).then_with(|| x.sno.cmp(&y.sno)));
    let total = rows.len();
    let mut rows: Vec<DanglingRow> = rows
        .into_iter()
        .skip(offset)
        .take(limit.clamp(1, 500))
        .collect();
    let mut sample = conn.prepare_cached(&format!(
        "SELECT {BRIEF_COLS} FROM file f JOIN grp g ON g.id = f.grp
         WHERE f.id IN (SELECT DISTINCT src FROM sno_ref WHERE dst = ?1 LIMIT ?2)
         ORDER BY g.name, f.name COLLATE NOCASE"
    ))?;
    for row in &mut rows {
        row.sample = sample
            .query_map(params![row.sno, SAMPLE_SOURCES as i64], |r| brief(r, 0))?
            .collect::<rusqlite::Result<_>>()?;
    }
    Ok(DanglingReport {
        statuses,
        groups,
        total,
        offset,
        rows,
    })
}

// ---- orphans ----

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrphanGroup {
    pub group: String,
    pub orphans: usize,
    pub files: usize,
    /// 90 % or more of the group is unreferenced: the game most likely loads these files by type, not by
    /// reference (hidden unless asked for).
    pub by_type: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Orphans {
    pub groups: Vec<OrphanGroup>,
    /// Orphans in the groups shown.
    pub total: usize,
    pub offset: usize,
    pub rows: Vec<FileBrief>,
}

/// A file nothing references: no SNO reference points at it, it isn't the StringList of an entity, and (for
/// GameBalance tables) no GBID reference points at one of its rows. The "Axe Bad Data" placeholder most groups
/// carry isn't counted.
const ORPHAN: &str = "f.in_deg = 0 AND f.name <> 'Axe Bad Data'
    AND NOT EXISTS (SELECT 1 FROM strlist s WHERE s.stl = f.id)
    AND NOT EXISTS (SELECT 1 FROM gb_row b JOIN gbid_ref x ON x.gbid = b.gbid AND x.gb_type = b.gb_type
                    WHERE b.file = f.id)";

fn is_by_type(orphans: usize, files: usize) -> bool {
    files >= 5 && orphans * 10 >= files * 9
}

/// Files nothing references, per group, and a page of them: of one group, or of every group except the ones the
/// game seems to load by type (unless `all`).
pub fn orphans(
    conn: &Connection,
    group: Option<&str>,
    all: bool,
    offset: usize,
    limit: usize,
) -> Result<Orphans> {
    let mut groups: Vec<OrphanGroup> = conn
        .prepare(&format!(
            "SELECT g.name, SUM(CASE WHEN {ORPHAN} THEN 1 ELSE 0 END), COUNT(*)
             FROM file f JOIN grp g ON g.id = f.grp GROUP BY g.name"
        ))?
        .query_map([], |r| {
            let (orphans, files) = (r.get::<_, i64>(1)? as usize, r.get::<_, i64>(2)? as usize);
            Ok(OrphanGroup {
                group: r.get(0)?,
                orphans,
                files,
                by_type: is_by_type(orphans, files),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    groups.retain(|g| g.orphans > 0);
    groups.sort_by(|x, y| {
        y.orphans
            .cmp(&x.orphans)
            .then_with(|| x.group.cmp(&y.group))
    });
    let shown: Vec<&str> = groups
        .iter()
        .filter(|g| match group {
            Some(w) => g.group.eq_ignore_ascii_case(w),
            None => all || !g.by_type,
        })
        .map(|g| g.group.as_str())
        .collect();
    let total = groups
        .iter()
        .filter(|g| shown.contains(&g.group.as_str()))
        .map(|g| g.orphans)
        .sum();
    let names = serde_json::to_string(&shown)?;
    let rows = conn
        .prepare(&format!(
            "SELECT {BRIEF_COLS} FROM file f JOIN grp g ON g.id = f.grp
             WHERE g.name IN (SELECT value FROM json_each(?1)) AND {ORPHAN}
             ORDER BY g.name, f.name COLLATE NOCASE LIMIT ?2 OFFSET ?3"
        ))?
        .query_map(
            params![names, limit.clamp(1, 500) as i64, offset as i64],
            |r| brief(r, 0),
        )?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Orphans {
        groups,
        total,
        offset,
        rows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_match_like_the_index() {
        let w = Wanted::parse("1240").unwrap();
        let v: Value = serde_json::from_str(
            r#"{"__synthetic__": true, "a": 1240, "b": [3, {"c": 1240.0}], "__typeHash__": 1240, "d": "1240", "e": 1240.5}"#,
        )
        .unwrap();
        let (mut out, mut found) = (Vec::new(), 0);
        find_paths(&v, w, &mut String::new(), &mut out, &mut found);
        assert_eq!(out, vec![".a", ".b[1].c"]);
        assert_eq!(found, 2);
        // floats compare at 6 significant digits
        let w = Wanted::parse("0.333333").unwrap();
        let v: Value = serde_json::from_str(r#"{"x": 0.33333334, "y": 0.3334}"#).unwrap();
        let (mut out, mut found) = (Vec::new(), 0);
        find_paths(&v, w, &mut String::new(), &mut out, &mut found);
        assert_eq!(out, vec![".x"]);
        let w = Wanted::parse("600").unwrap();
        let v: Value = serde_json::from_str(
            r#"{"ptData": [{"tEntries": [{"tHeader": {"szName": "Kill_Counter"}, "nResetDuration": 600}]}]}"#,
        )
        .unwrap();
        let (mut out, mut found) = (Vec::new(), 0);
        find_paths(&v, w, &mut String::new(), &mut out, &mut found);
        assert_eq!(
            out,
            vec![".ptData[0].tEntries[0] (Kill_Counter).nResetDuration"]
        );
        assert!(Wanted::parse("abc").is_none());
        assert_eq!(Wanted::parse("0x10"), Some(Wanted::Int(16)));
    }

    #[test]
    fn groups_loaded_by_type() {
        assert!(is_by_type(40, 40));
        assert!(is_by_type(158, 162));
        assert!(!is_by_type(2, 3));
        assert!(!is_by_type(62, 100));
    }
}
