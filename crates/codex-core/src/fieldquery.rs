//! Field queries: files of a group whose field matches a condition, e.g. `Recipe.bRecipeIsHidden = 1`,
//! `Item.tRequirementsToBeActive.arSeasons contains Season/Season 15` or `Condition.eWorldTier >= 13`.
//!
//! The path after the group is matched against the end of each field's path, key by key, so it can be partial
//! (`eWorldTier` matches `.ptRootCondition[].arConditions[].eWorldTier`). Array indexes don't count (`[]`, `[3]`
//! and nothing are the same) and `*` stands for any one key. References (`DT_SNO`, `DT_GBID`) are leaves that
//! match their SNO/GBID, `Group/Name` or name.
//!
//! Field values aren't in the index, so the group's files are read (in parallel, through [`Source`]). When the
//! value is a number of 2 or more, a float or a `Group/Name`, the index narrows the files first. The "changed"
//! form reads the field diffs of a compare instead and needs no file reads.

use std::collections::{BTreeMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Instant;

use anyhow::{Result, bail};
use rayon::prelude::*;
use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::Value;

use crate::extract::round_float;
use crate::search::{BRIEF_COLS, FileBrief, brief};
use crate::source::Source;

/// Files larger than this are skipped (counted in `skipped`).
const MAX_READ_BYTES: u64 = 32 << 20;
/// Matches listed per file.
const MATCHES_PER_FILE: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Op {
    /// The field exists.
    Exists,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    /// An array holds the value (same as `=` on each element); for text, the text contains it.
    Contains,
    /// Text (or a reference's name) contains the value, ignoring case.
    Like,
}

impl Op {
    pub fn symbol(self) -> &'static str {
        match self {
            Op::Exists => "exists",
            Op::Eq => "=",
            Op::Ne => "!=",
            Op::Lt => "<",
            Op::Le => "<=",
            Op::Gt => ">",
            Op::Ge => ">=",
            Op::Contains => "contains",
            Op::Like => "~",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FieldQuery {
    pub group: String,
    /// Keys to match at the end of a field's path; `*` matches any key.
    pub keys: Vec<String>,
    pub op: Op,
    pub value: Option<String>,
}

impl FieldQuery {
    /// `Group.path op value`. Operators: `=`, `!=`, `<`, `<=`, `>`, `>=`, `contains`, `~`, or none (the field
    /// exists). The value may be quoted.
    pub fn parse(text: &str) -> Result<FieldQuery> {
        let t = text.trim();
        let (left, op, value) = split_op(t);
        let left = left.trim();
        let Some((group, path)) = left.split_once('.') else {
            bail!("start with a group and a field, e.g. Recipe.bRecipeIsHidden = 1");
        };
        let group = group.trim();
        if group.is_empty() || !group.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            bail!("'{group}' isn't a group name");
        }
        let keys = path_keys(path);
        if keys.is_empty() {
            bail!("name a field after the group, e.g. {group}.eType");
        }
        let value = value.map(|v| unquote(v.trim()).to_string());
        if op != Op::Exists && value.as_deref().is_none_or(str::is_empty) {
            bail!("give a value after '{}'", op.symbol());
        }
        Ok(FieldQuery {
            group: group.to_string(),
            keys,
            op,
            value,
        })
    }

    /// The query written back in its normal form.
    pub fn text(&self) -> String {
        let mut s = format!("{}.{}", self.group, self.keys.join("."));
        if self.op != Op::Exists {
            s.push_str(&format!(
                " {} {}",
                self.op.symbol(),
                self.value.as_deref().unwrap_or("")
            ));
        }
        s
    }

    /// Whether a field path (its keys, array indexes left out) ends with the query's keys.
    pub fn path_matches(&self, keys: &[&str]) -> bool {
        if keys.len() < self.keys.len() {
            return false;
        }
        let tail = &keys[keys.len() - self.keys.len()..];
        tail.iter()
            .zip(&self.keys)
            .all(|(k, q)| q == "*" || k.eq_ignore_ascii_case(q))
    }

    fn test(&self, leaf: &Leaf) -> bool {
        let Some(v) = self.value.as_deref() else {
            return true;
        };
        test_leaf(leaf, self.op, v)
    }
}

/// Splits at the first operator (the longest one where several start at the same place).
fn split_op(t: &str) -> (&str, Op, Option<&str>) {
    const OPS: [(&str, Op); 9] = [
        (" contains ", Op::Contains),
        (">=", Op::Ge),
        ("<=", Op::Le),
        ("!=", Op::Ne),
        ("==", Op::Eq),
        ("=", Op::Eq),
        ("<", Op::Lt),
        (">", Op::Gt),
        ("~", Op::Like),
    ];
    let lower = t.to_ascii_lowercase();
    for i in 0..t.len() {
        if !t.is_char_boundary(i) {
            continue;
        }
        for (sym, op) in OPS {
            if lower[i..].starts_with(sym) {
                return (&t[..i], op, Some(&t[i + sym.len()..]));
            }
        }
    }
    let t = t
        .strip_suffix(" exists")
        .or_else(|| t.strip_suffix(" EXISTS"))
        .unwrap_or(t);
    (t, Op::Exists, None)
}

fn unquote(v: &str) -> &str {
    for q in ['"', '\''] {
        if v.len() >= 2 && v.starts_with(q) && v.ends_with(q) {
            return &v[1..v.len() - 1];
        }
    }
    v
}

/// `.a[].b[3].c` → `a, b, c`.
fn path_keys(path: &str) -> Vec<String> {
    path.split('.')
        .map(|k| match k.find('[') {
            Some(i) => &k[..i],
            None => k,
        })
        .map(str::trim)
        .filter(|k| !k.is_empty())
        .map(String::from)
        .collect()
}

/// A field value as the query sees it.
#[derive(Debug, Clone, PartialEq)]
enum Leaf {
    Num(f64),
    Text(String),
    Null,
    /// An SNO or GBID reference: its raw id, group and name (either may be missing).
    Ref {
        raw: Option<i64>,
        group: Option<String>,
        name: Option<String>,
    },
}

impl Leaf {
    fn show(&self) -> String {
        match self {
            Leaf::Num(n) => num_text(*n),
            Leaf::Text(s) => s.clone(),
            Leaf::Null => "null".into(),
            Leaf::Ref { raw, group, name } => match (group, name) {
                (Some(g), Some(n)) => format!("{g}/{n}"),
                (None, Some(n)) => n.clone(),
                _ => raw.map(|r| r.to_string()).unwrap_or_else(|| "?".into()),
            },
        }
    }

    /// A compact value from a compare's field diff (`12`, `null`, `Power/Name`, text).
    fn from_compact(s: &str) -> Leaf {
        if s == "null" {
            Leaf::Null
        } else if let Ok(n) = s.parse::<f64>() {
            Leaf::Num(n)
        } else if let Some((g, n)) = s.split_once('/')
            && !g.is_empty()
            && g.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        {
            Leaf::Ref {
                raw: None,
                group: Some(g.into()),
                name: Some(n.into()),
            }
        } else {
            Leaf::Text(s.trim_matches('"').to_string())
        }
    }
}

fn num_text(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

fn as_num(v: &str) -> Option<f64> {
    match v.to_ascii_lowercase().as_str() {
        "true" => Some(1.0),
        "false" => Some(0.0),
        t => {
            if let Some(hex) = t.strip_prefix("0x") {
                i64::from_str_radix(hex, 16).ok().map(|i| i as f64)
            } else {
                t.parse::<f64>().ok().filter(|f| f.is_finite())
            }
        }
    }
}

fn num_eq(a: f64, b: f64) -> bool {
    a == b || (a - b).abs() <= 1e-6 * a.abs().max(b.abs())
}

fn ref_eq(raw: &Option<i64>, group: &Option<String>, name: &Option<String>, v: &str) -> bool {
    if let (Some(r), Ok(n)) = (raw, v.trim().parse::<i64>()) {
        return *r == n || (*r as u32 as i64) == n;
    }
    match v.split_once('/') {
        Some((g, n)) => {
            group
                .as_deref()
                .is_some_and(|x| x.eq_ignore_ascii_case(g.trim()))
                && name
                    .as_deref()
                    .is_some_and(|x| x.eq_ignore_ascii_case(n.trim()))
        }
        None => name
            .as_deref()
            .is_some_and(|x| x.eq_ignore_ascii_case(v.trim())),
    }
}

fn test_leaf(leaf: &Leaf, op: Op, v: &str) -> bool {
    match op {
        Op::Exists => true,
        Op::Ne => !test_leaf(leaf, Op::Eq, v),
        Op::Eq | Op::Contains => match leaf {
            Leaf::Num(n) => as_num(v).is_some_and(|x| num_eq(*n, x)),
            Leaf::Text(s) => {
                if op == Op::Contains {
                    s.to_lowercase().contains(&v.to_lowercase())
                } else {
                    s.eq_ignore_ascii_case(v)
                }
            }
            Leaf::Null => v.eq_ignore_ascii_case("null"),
            Leaf::Ref { raw, group, name } => ref_eq(raw, group, name, v),
        },
        Op::Like => {
            let v = v.to_lowercase();
            match leaf {
                Leaf::Text(s) => s.to_lowercase().contains(&v),
                Leaf::Ref { .. } => leaf.show().to_lowercase().contains(&v),
                Leaf::Num(n) => num_text(*n).contains(&v),
                Leaf::Null => false,
            }
        }
        Op::Lt | Op::Le | Op::Gt | Op::Ge => {
            let n = match leaf {
                Leaf::Num(n) => *n,
                Leaf::Text(s) => match as_num(s) {
                    Some(n) => n,
                    None => return false,
                },
                Leaf::Ref { raw: Some(r), .. } => *r as f64,
                _ => return false,
            };
            let Some(x) = as_num(v) else { return false };
            match op {
                Op::Lt => n < x,
                Op::Le => n <= x,
                Op::Gt => n > x,
                _ => n >= x,
            }
        }
    }
}

/// Calls `f(keys, indexed path, leaf)` for every leaf of a parsed file. `__*` keys are skipped; references are
/// leaves.
fn walk<'a>(
    v: &'a Value,
    keys: &mut Vec<&'a str>,
    path: &mut String,
    f: &mut dyn FnMut(&[&str], &str, Leaf),
) {
    match v {
        Value::Object(m) => {
            if let Some(Value::String(t)) = m.get("__type__")
                && matches!(t.as_str(), "DT_SNO" | "DT_SNO_NAME" | "DT_GBID")
            {
                let s = |k: &str| m.get(k).and_then(Value::as_str).map(String::from);
                let group = if t == "DT_GBID" { None } else { s("groupName") };
                f(
                    keys,
                    path,
                    Leaf::Ref {
                        raw: m.get("__raw__").and_then(Value::as_i64),
                        group,
                        name: s("name"),
                    },
                );
                return;
            }
            for (k, child) in m {
                if k.starts_with("__") {
                    continue;
                }
                let len = path.len();
                path.push('.');
                path.push_str(k);
                keys.push(k);
                walk(child, keys, path, f);
                keys.pop();
                path.truncate(len);
            }
        }
        Value::Array(a) => {
            for (i, child) in a.iter().enumerate() {
                let len = path.len();
                path.push_str(&format!("[{i}]"));
                if let Some(name) = crate::detective::row_name(child) {
                    path.push_str(&format!(" ({name})"));
                }
                walk(child, keys, path, f);
                path.truncate(len);
            }
        }
        Value::Number(n) => f(keys, path, Leaf::Num(n.as_f64().unwrap_or(f64::NAN))),
        Value::String(s) => f(keys, path, Leaf::Text(s.clone())),
        Value::Bool(b) => f(keys, path, Leaf::Num(if *b { 1.0 } else { 0.0 })),
        Value::Null => f(keys, path, Leaf::Null),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldMatch {
    /// The field's path with array indexes, e.g. `.arSeasons[0]` (from a compare: with `[]`).
    pub path: String,
    pub value: String,
    /// The older build's value (the "changed" form only).
    pub old: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldFile {
    pub file: FileBrief,
    pub matches: Vec<FieldMatch>,
    /// Further matches in the file, not listed.
    pub more: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldHits {
    /// The query in its normal form.
    pub query: String,
    pub group: String,
    /// Files in the group.
    pub group_files: usize,
    /// Files read (or, for a compare, changed files looked at).
    pub scanned: usize,
    /// Files that match.
    pub total: usize,
    pub files: Vec<FieldFile>,
    /// How the files were narrowed before reading, when the index could help.
    pub narrowed_by: Option<String>,
    /// Files too large or unreadable.
    pub skipped: usize,
    /// For a compare: the builds compared (older, newer).
    pub changed: Option<(String, String)>,
    /// Stopped before every file was read: the files hold what was found so far (callers shouldn't keep it as the
    /// query's answer).
    pub cancelled: bool,
    pub elapsed_ms: f64,
}

/// Runs a field query on one build. `progress(done, total)` is called as files are read; `cancel` stops the
/// read early (the result then holds what was found so far).
pub fn run(
    conn: &Connection,
    src: &Source,
    q: &FieldQuery,
    limit: usize,
    cancel: &AtomicBool,
    progress: &(dyn Fn(usize, usize) + Sync),
) -> Result<FieldHits> {
    let started = Instant::now();
    let Some((grp, group)) = group_id(conn, &q.group)? else {
        bail!("no group named '{}' in this build", q.group);
    };
    let group_files: usize =
        conn.query_row("SELECT COUNT(*) FROM file WHERE grp = ?1", [grp], |r| {
            r.get::<_, i64>(0).map(|n| n as usize)
        })?;
    let (candidates, narrowed_by) = candidates(conn, grp, q)?;
    let total_n = candidates.len();
    let done = AtomicUsize::new(0);
    let skipped = AtomicUsize::new(0);
    let mut found: Vec<FieldFile> = candidates
        .into_par_iter()
        .filter_map(|(file, relpath, size)| {
            if cancel.load(Ordering::Relaxed) {
                return None;
            }
            let n = done.fetch_add(1, Ordering::Relaxed) + 1;
            if n.is_multiple_of(200) || n == total_n {
                progress(n, total_n);
            }
            if size as u64 > MAX_READ_BYTES {
                skipped.fetch_add(1, Ordering::Relaxed);
                return None;
            }
            let parsed = src
                .read(&relpath)
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok());
            let Some(v) = parsed else {
                skipped.fetch_add(1, Ordering::Relaxed);
                return None;
            };
            let (matches, count) = match_file(&v, q, MATCHES_PER_FILE);
            (count > 0).then(|| FieldFile {
                file,
                more: count - matches.len(),
                matches,
            })
        })
        .collect();
    found.sort_by_key(|f| f.file.name.to_lowercase());
    let total = found.len();
    found.truncate(limit.max(1));
    Ok(FieldHits {
        query: q.text(),
        group,
        group_files,
        scanned: done.load(Ordering::Relaxed),
        total,
        files: found,
        narrowed_by,
        skipped: skipped.load(Ordering::Relaxed),
        changed: None,
        // a file is counted before it is read, so fewer counted than listed means the cancel cut the read short
        cancelled: done.load(Ordering::Relaxed) < total_n,
        elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
    })
}

/// The query's matches in one parsed file (the group isn't checked): up to `max` listed, and how many there are.
pub fn match_file(v: &Value, q: &FieldQuery, max: usize) -> (Vec<FieldMatch>, usize) {
    let mut matches = Vec::new();
    let mut count = 0usize;
    walk(
        v,
        &mut Vec::new(),
        &mut String::new(),
        &mut |keys, path, leaf| {
            if q.path_matches(keys) && q.test(&leaf) {
                count += 1;
                if matches.len() < max {
                    matches.push(FieldMatch {
                        path: path.to_string(),
                        value: leaf.show(),
                        old: None,
                    });
                }
            }
        },
    );
    (matches, count)
}

/// Every value at the query's field path in one parsed file (the operator and value are ignored), up to `max`.
pub fn values_in(v: &Value, q: &FieldQuery, max: usize) -> Vec<FieldMatch> {
    let any = FieldQuery {
        op: Op::Exists,
        value: None,
        ..q.clone()
    };
    match_file(v, &any, max).0
}

fn group_id(conn: &Connection, name: &str) -> Result<Option<(i64, String)>> {
    Ok(conn
        .query_row(
            "SELECT id, name FROM grp WHERE name = ?1 COLLATE NOCASE",
            [name],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok())
}

type Candidate = (FileBrief, String, i64);
/// A changed file: its SNOs in the two builds, its name, the matches listed and how many more there are.
type Changed = (Option<i64>, Option<i64>, String, Vec<FieldMatch>, usize);

/// The files to read: the whole group, or fewer when the index can say which files may hold the value.
fn candidates(
    conn: &Connection,
    grp: i64,
    q: &FieldQuery,
) -> Result<(Vec<Candidate>, Option<String>)> {
    let cols = format!("{BRIEF_COLS}, f.relpath, f.size");
    let map = |r: &rusqlite::Row| Ok((brief(r, 0)?, r.get(5)?, r.get(6)?));
    let narrow = matches!(q.op, Op::Eq | Op::Contains);
    let value = q.value.as_deref().unwrap_or("");
    let mut ids: Option<HashSet<i64>> = None;
    let mut how = None;
    if narrow {
        let int = value.parse::<i64>().ok().filter(|i| i.abs() >= 2);
        let float = (!value.parse::<i64>().is_ok())
            .then(|| value.parse::<f64>().ok())
            .flatten()
            .filter(|f| f.is_finite() && value.contains('.'));
        let sno = if value.contains('/') {
            crate::entity::resolve(conn, value).ok().flatten()
        } else {
            None
        };
        let mut set = HashSet::new();
        let mut known = false;
        if let Some(i) = int {
            known = true;
            collect_ids(
                conn,
                "SELECT x.file FROM num x JOIN file f ON f.id = x.file WHERE x.v = ?1 AND f.grp = ?2",
                params![i, grp],
                &mut set,
            )?;
            // an SNO id held by a reference (the index keeps those as references, not numbers)
            collect_ids(
                conn,
                "SELECT r.src FROM sno_ref r JOIN file f ON f.id = r.src WHERE r.dst = ?1 AND f.grp = ?2",
                params![i, grp],
                &mut set,
            )?;
            how = Some(format!("files holding {i}"));
        } else if let Some(fl) = float {
            known = true;
            collect_ids(
                conn,
                "SELECT x.file FROM numf x JOIN file f ON f.id = x.file WHERE x.v = ?1 AND f.grp = ?2",
                params![round_float(fl), grp],
                &mut set,
            )?;
            how = Some(format!("files holding {fl}"));
        } else if let Some(s) = sno {
            known = true;
            collect_ids(
                conn,
                "SELECT r.src FROM sno_ref r JOIN file f ON f.id = r.src WHERE r.dst = ?1 AND f.grp = ?2",
                params![s, grp],
                &mut set,
            )?;
            how = Some(format!("files referencing {value}"));
        }
        if known {
            ids = Some(set);
        }
    }
    let rows: Vec<Candidate> = match ids {
        None => conn
            .prepare(&format!(
                "SELECT {cols} FROM file f JOIN grp g ON g.id = f.grp WHERE f.grp = ?1 ORDER BY f.id"
            ))?
            .query_map([grp], map)?
            .collect::<rusqlite::Result<_>>()?,
        Some(set) => {
            let list: Vec<i64> = set.into_iter().collect();
            conn.prepare(&format!(
                "SELECT {cols} FROM file f JOIN grp g ON g.id = f.grp
                 WHERE f.id IN (SELECT value FROM json_each(?1)) ORDER BY f.id"
            ))?
            .query_map([serde_json::to_string(&list)?], map)?
            .collect::<rusqlite::Result<_>>()?
        }
    };
    Ok((rows, how))
}

fn collect_ids(
    conn: &Connection,
    sql: &str,
    p: impl rusqlite::Params,
    out: &mut HashSet<i64>,
) -> Result<()> {
    let mut stmt = conn.prepare_cached(sql)?;
    let mut rows = stmt.query(p)?;
    while let Some(r) = rows.next()? {
        out.insert(r.get(0)?);
    }
    Ok(())
}

/// The query over a compare's field diffs: files of the group where a matching field changed (and, with a
/// value, whose new value passes the test). `conn` is the newer build's index (`b` in the compare).
pub fn run_changed(
    compare: &Connection,
    conn: &Connection,
    q: &FieldQuery,
    limit: usize,
) -> Result<FieldHits> {
    let started = Instant::now();
    let meta = |k: &str| -> Option<String> {
        compare
            .query_row("SELECT value FROM meta WHERE key = ?1", [k], |r| r.get(0))
            .ok()
    };
    if meta("fields_at").is_none() {
        bail!(
            "this compare has no field diffs yet: open it on the Compare page and let the field pass finish"
        );
    }
    let labels = (
        meta("a_label").unwrap_or_default(),
        meta("b_label").unwrap_or_default(),
    );
    let Some(cgrp) = compare
        .query_row(
            "SELECT id FROM grp WHERE name = ?1 COLLATE NOCASE",
            [&q.group],
            |r| r.get::<_, i64>(0),
        )
        .ok()
    else {
        bail!("no group named '{}' in this compare", q.group);
    };
    let group = group_id(conn, &q.group)?
        .map(|g| g.1)
        .unwrap_or(q.group.clone());
    let group_files: usize = compare.query_row(
        "SELECT COUNT(*) FROM change WHERE grp = ?1 AND diff_state <> 0",
        [cgrp],
        |r| r.get::<_, i64>(0).map(|n| n as usize),
    )?;
    // paths of the group whose keys end with the query's keys
    let mut paths: BTreeMap<i64, String> = BTreeMap::new();
    {
        let last = q.keys.last().map(|k| k.as_str()).unwrap_or("");
        let pattern = if last == "*" {
            "%".to_string()
        } else {
            format!("%{last}%")
        };
        let mut stmt = compare.prepare("SELECT id, path FROM fpath WHERE path LIKE ?1")?;
        let mut rows = stmt.query([pattern])?;
        while let Some(r) = rows.next()? {
            let (id, path): (i64, String) = (r.get(0)?, r.get(1)?);
            let keys = path_keys(&path);
            let keys: Vec<&str> = keys.iter().map(String::as_str).collect();
            if q.path_matches(&keys) {
                paths.insert(id, path);
            }
        }
    }
    let mut by_file: BTreeMap<i64, Changed> = BTreeMap::new();
    if !paths.is_empty() {
        let list: Vec<i64> = paths.keys().copied().collect();
        let mut stmt = compare.prepare(
            "SELECT c.id, c.sno_a, c.sno_b, c.name, d.path, d.old, d.new
             FROM fdiff d JOIN change c ON c.id = d.change
             WHERE c.grp = ?1 AND +d.path IN (SELECT value FROM json_each(?2)) AND d.noise IS NULL
             ORDER BY c.id, d.ord",
        )?;
        let mut rows = stmt.query(params![cgrp, serde_json::to_string(&list)?])?;
        while let Some(r) = rows.next()? {
            let (id, sno_a, sno_b, name): (i64, Option<i64>, Option<i64>, String) =
                (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?);
            let (path, old, new): (i64, String, String) = (r.get(4)?, r.get(5)?, r.get(6)?);
            if q.op != Op::Exists && !q.test(&Leaf::from_compact(&new)) {
                continue;
            }
            let e = by_file
                .entry(id)
                .or_insert_with(|| (sno_a, sno_b, name, Vec::new(), 0));
            if e.3.len() < MATCHES_PER_FILE {
                e.3.push(FieldMatch {
                    path: paths.get(&path).cloned().unwrap_or_default(),
                    value: new,
                    old: Some(old),
                });
            } else {
                e.4 += 1;
            }
        }
    }
    let mut lookup = conn.prepare_cached(&format!(
        "SELECT {BRIEF_COLS} FROM file f JOIN grp g ON g.id = f.grp WHERE f.sno = ?1"
    ))?;
    let mut files: Vec<FieldFile> = Vec::new();
    for (_, (sno_a, sno_b, name, matches, more)) in by_file {
        let sno = sno_b.or(sno_a).unwrap_or(0);
        let file = lookup
            .query_row([sno], |r| brief(r, 0))
            .unwrap_or_else(|_| FileBrief {
                id: 0,
                sno,
                group: group.clone(),
                name: name.clone(),
                display: None,
            });
        files.push(FieldFile {
            file,
            matches,
            more,
        });
    }
    files.sort_by_key(|f| f.file.name.to_lowercase());
    let total = files.len();
    files.truncate(limit.max(1));
    Ok(FieldHits {
        query: q.text(),
        group,
        group_files,
        scanned: group_files,
        total,
        files,
        narrowed_by: None,
        skipped: 0,
        changed: Some(labels),
        cancelled: false,
        elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldStat {
    /// The field's path with `[]` for arrays, e.g. `tRequirementsToBeActive.arSeasons[]`.
    pub path: String,
    /// Sampled files holding it.
    pub files: usize,
    /// number, text, reference, null or mixed.
    pub kind: &'static str,
    /// Up to 4 distinct values seen.
    pub examples: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupFields {
    pub group: String,
    pub group_files: usize,
    pub sampled: usize,
    pub fields: Vec<FieldStat>,
}

/// The fields of a group, from up to `sample` of its files spread across the group: each path with how many of
/// them hold it, its kind and a few values. Feeds the query builder.
pub fn group_fields(
    conn: &Connection,
    src: &Source,
    group: &str,
    sample: usize,
) -> Result<GroupFields> {
    let Some((grp, group)) = group_id(conn, group)? else {
        bail!("no group named '{group}' in this build");
    };
    let all: Vec<(String, i64)> = conn
        .prepare("SELECT relpath, size FROM file WHERE grp = ?1 ORDER BY id")?
        .query_map([grp], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let want = sample.max(1);
    let step = (all.len() as f64 / want as f64).max(1.0);
    let picked: Vec<&(String, i64)> = (0..want)
        .map(|i| (i as f64 * step) as usize)
        .take_while(|&i| i < all.len())
        .map(|i| &all[i])
        .filter(|(_, size)| (*size as u64) <= MAX_READ_BYTES / 4)
        .collect();
    let per_file: Vec<BTreeMap<String, (u8, Vec<String>)>> = picked
        .par_iter()
        .filter_map(|(relpath, _)| {
            let v: Value = serde_json::from_slice(&src.read(relpath).ok()?).ok()?;
            let mut seen: BTreeMap<String, (u8, Vec<String>)> = BTreeMap::new();
            walk(
                &v,
                &mut Vec::new(),
                &mut String::new(),
                &mut |_, path, leaf| {
                    let key = folded(path);
                    let kind = match leaf {
                        Leaf::Num(_) => 1,
                        Leaf::Text(_) => 2,
                        Leaf::Ref { .. } => 4,
                        Leaf::Null => 8,
                    };
                    let e = seen.entry(key).or_insert((0, Vec::new()));
                    e.0 |= kind;
                    if e.1.len() < 4 {
                        let s = leaf.show();
                        if !e.1.contains(&s) {
                            e.1.push(s);
                        }
                    }
                },
            );
            Some(seen)
        })
        .collect();
    let mut stats: BTreeMap<String, (usize, u8, Vec<String>)> = BTreeMap::new();
    for f in &per_file {
        for (path, (kind, ex)) in f {
            let e = stats.entry(path.clone()).or_insert((0, 0, Vec::new()));
            e.0 += 1;
            e.1 |= kind;
            for x in ex {
                if e.2.len() < 4 && !e.2.contains(x) {
                    e.2.push(x.clone());
                }
            }
        }
    }
    let mut fields: Vec<FieldStat> = stats
        .into_iter()
        .map(|(path, (files, kind, examples))| FieldStat {
            path,
            files,
            kind: match kind & !8 {
                0 => "null",
                1 => "number",
                2 => "text",
                4 => "reference",
                _ => "mixed",
            },
            examples,
        })
        .collect();
    fields.sort_by(|a, b| b.files.cmp(&a.files).then_with(|| a.path.cmp(&b.path)));
    Ok(GroupFields {
        group,
        group_files: all.len(),
        sampled: per_file.len(),
        fields,
    })
}

/// `.a[3].b[0].c` → `a[].b[].c`.
fn folded(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    let mut in_index = false;
    for c in path.trim_start_matches('.').chars() {
        match c {
            '[' => {
                in_index = true;
                out.push_str("[]");
            }
            ']' => in_index = false,
            _ if in_index => {}
            _ => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_queries() {
        let q = FieldQuery::parse("Recipe.bRecipeIsHidden = 1").unwrap();
        assert_eq!(q.group, "Recipe");
        assert_eq!(q.keys, vec!["bRecipeIsHidden"]);
        assert_eq!((q.op, q.value.as_deref()), (Op::Eq, Some("1")));
        let q =
            FieldQuery::parse("Item.tRequirementsToBeActive.arSeasons[] contains Season/Season 15")
                .unwrap();
        assert_eq!(q.keys, vec!["tRequirementsToBeActive", "arSeasons"]);
        assert_eq!(
            (q.op, q.value.as_deref()),
            (Op::Contains, Some("Season/Season 15"))
        );
        let q = FieldQuery::parse("Condition.eWorldTier >= 13").unwrap();
        assert_eq!(q.op, Op::Ge);
        let q = FieldQuery::parse("Quest.szName ~ \"secret\"").unwrap();
        assert_eq!((q.op, q.value.as_deref()), (Op::Like, Some("secret")));
        let q = FieldQuery::parse("World.ptServerData").unwrap();
        assert_eq!(q.op, Op::Exists);
        assert_eq!(q.text(), "World.ptServerData");
        assert!(FieldQuery::parse("bRecipeIsHidden = 1").is_err());
        assert!(FieldQuery::parse("Recipe.x =").is_err());
    }

    #[test]
    fn one_file_matches_and_values() {
        let v = serde_json::json!({
            "__synthetic__": true,
            "__snoID__": 9001,
            "arRows": [ { "eType": 2, "nValue": 5 }, { "eType": 0, "nValue": 7 } ]
        });
        let q = FieldQuery::parse("Thing.eType = 2").unwrap();
        let (m, n) = match_file(&v, &q, 5);
        assert_eq!(n, 1);
        assert_eq!(m[0].path, ".arRows[0].eType");
        let all = values_in(&v, &q, 5);
        assert_eq!(
            all.iter().map(|m| m.value.as_str()).collect::<Vec<_>>(),
            vec!["2", "0"]
        );
    }

    #[test]
    fn matches_partial_paths_and_wildcards() {
        let q = FieldQuery::parse("Condition.arConditions.*.eWorldTier exists").unwrap();
        assert!(!q.path_matches(&["ptRootCondition", "arConditions", "eWorldTier"]));
        assert!(q.path_matches(&["ptRootCondition", "arConditions", "x", "eWorldTier"]));
        let q = FieldQuery::parse("Condition.eworldtier >= 13").unwrap();
        assert!(q.path_matches(&["ptRootCondition", "arConditions", "eWorldTier"]));
        assert!(!q.path_matches(&["eWorldTierMax"]));
    }

    #[test]
    fn tests_values() {
        let r = Leaf::Ref {
            raw: Some(9001),
            group: Some("Season".into()),
            name: Some("Season 15".into()),
        };
        assert!(test_leaf(&r, Op::Contains, "Season/Season 15"));
        assert!(test_leaf(&r, Op::Eq, "season 15"));
        assert!(test_leaf(&r, Op::Eq, "9001"));
        assert!(!test_leaf(&r, Op::Eq, "Season/Season 1"));
        assert!(test_leaf(&r, Op::Like, "season 1"));
        assert!(test_leaf(&Leaf::Num(13.0), Op::Ge, "13"));
        assert!(!test_leaf(&Leaf::Num(12.0), Op::Ge, "13"));
        assert!(test_leaf(&Leaf::Num(1.0), Op::Eq, "true"));
        assert!(test_leaf(
            &Leaf::Text("Hello There".into()),
            Op::Contains,
            "there"
        ));
        assert!(test_leaf(&Leaf::Null, Op::Ne, "3"));
        assert_eq!(
            Leaf::from_compact("Power/X"),
            Leaf::Ref {
                raw: None,
                group: Some("Power".into()),
                name: Some("X".into())
            }
        );
        assert_eq!(folded(".a[3].b[10].c"), "a[].b[].c");
    }
}
