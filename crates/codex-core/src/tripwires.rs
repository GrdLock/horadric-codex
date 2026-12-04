//! Tripwires: saved facts about a build's contents, re-checked after each index.
//!
//! Watch lists match file names; a tripwire checks content: how many files reference a file, a field's value, a
//! GameBalance row's list, a Condition's or Quest's logic text, how many labels of a string list match a pattern, or
//! whether a file exists. They live in `<home>/tripwires.json` (they name game files, so never in the repo). Each
//! remembers the expected answer; [`check_all`] evaluates every tripwire on the newest build and the one before it.
use std::collections::BTreeSet;
use std::path::Path;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::doc::Doc;
use crate::entity;
use crate::enums::EnumTable;
use crate::fieldquery::{self, FieldQuery};
use crate::logic::{self, Ctx};
use crate::placement::PlacementCache;
use crate::source::Source;

pub const TRIPWIRE_FILE: &str = "tripwires.json";
/// Files larger than this aren't read for field, row or logic tripwires.
const MAX_READ: i64 = 64 << 20;
/// Values listed in a result before "and N more".
const SHOW: usize = 12;

/// What the referencing files must do.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "rule", rename_all = "camelCase")]
pub enum RefRule {
    /// No file references it.
    Zero,
    /// Exactly this many files reference it.
    Exactly { count: usize },
    /// Every referencing file is one of these (`Group/Name`).
    Within { files: Vec<String> },
}

/// One kind of fact. Every kind names its file by key (`Group/Name`, a name or an SNO id).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Check {
    /// The files referencing `file`.
    RefCount { file: String, rule: RefRule },
    /// Every value at the field-query path `path` in `file` equals `value`.
    FieldEquals {
        file: String,
        path: String,
        value: String,
    },
    /// The row `row` of the GameBalance table `file` has exactly these entries in `field`.
    RowList {
        file: String,
        row: String,
        field: String,
        entries: Vec<String>,
    },
    /// The plain-English logic of a Condition or Quest reads exactly `text` (rendered with the built-in enum
    /// names, so renaming an enum doesn't trip it).
    LogicText { file: String, text: String },
    /// The string list `file` has `count` labels matching `pattern` (`*` any text, `?` one character; any case).
    LabelCount {
        file: String,
        pattern: String,
        count: usize,
    },
    /// The file exists (or doesn't).
    FileExists { file: String, exists: bool },
}

impl Check {
    pub fn file(&self) -> &str {
        match self {
            Check::RefCount { file, .. }
            | Check::FieldEquals { file, .. }
            | Check::RowList { file, .. }
            | Check::LogicText { file, .. }
            | Check::LabelCount { file, .. }
            | Check::FileExists { file, .. } => file,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tripwire {
    pub id: String,
    pub check: Check,
    /// The user's own "why I set it".
    #[serde(default)]
    pub note: String,
    /// Unix seconds.
    #[serde(default)]
    pub created: i64,
    /// The build the expected answer was taken from.
    #[serde(default)]
    pub created_on: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Store {
    #[serde(default)]
    tripwires: Vec<Tripwire>,
}

pub fn read(home: &Path) -> Result<Vec<Tripwire>> {
    let path = home.join(TRIPWIRE_FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    let s: Store =
        serde_json::from_str(&text).with_context(|| format!("reading {}", path.display()))?;
    Ok(s.tripwires)
}

fn write(home: &Path, tripwires: Vec<Tripwire>) -> Result<()> {
    std::fs::create_dir_all(home)?;
    crate::util::write_atomic(
        &home.join(TRIPWIRE_FILE),
        serde_json::to_string_pretty(&Store { tripwires })?.as_bytes(),
    )
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

/// Adds `tw` (a new id when its id is empty) or replaces the tripwire with its id.
pub fn save(home: &Path, mut tw: Tripwire) -> Result<Vec<Tripwire>> {
    if tw.check.file().trim().is_empty() {
        bail!("a tripwire needs a file");
    }
    if let Check::LabelCount { pattern, .. } = &tw.check
        && pattern.trim().is_empty()
    {
        bail!("give a label pattern, e.g. Test_*");
    }
    let _lock = crate::util::lock_file(&home.join(TRIPWIRE_FILE));
    let mut all = read(home)?;
    if tw.id.is_empty() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        tw.id = format!("tw-{nanos:x}");
        if tw.created == 0 {
            tw.created = now_secs();
        }
        all.push(tw);
    } else {
        match all.iter_mut().find(|t| t.id == tw.id) {
            Some(t) => *t = tw,
            None => all.push(tw),
        }
    }
    write(home, all.clone())?;
    Ok(all)
}

pub fn remove(home: &Path, id: &str) -> Result<Vec<Tripwire>> {
    let _lock = crate::util::lock_file(&home.join(TRIPWIRE_FILE));
    let mut all = read(home)?;
    all.retain(|t| t.id != id);
    write(home, all.clone())?;
    Ok(all)
}

/// The fact as a sentence: "Tell me when the files referencing X stop being 0".
pub fn describe(c: &Check) -> String {
    match c {
        Check::RefCount { file, rule } => match rule {
            RefRule::Zero => format!("Tell me when anything starts referencing {file}"),
            RefRule::Exactly { count } => {
                format!("Tell me when the number of files referencing {file} stops being {count}")
            }
            RefRule::Within { files } => format!(
                "Tell me when a file other than {} references {file}",
                list_text(files)
            ),
        },
        Check::FieldEquals { file, path, value } => {
            format!("Tell me when {path} in {file} stops being {value}")
        }
        Check::RowList {
            file,
            row,
            field,
            entries,
        } => format!(
            "Tell me when {field} of row {row} in {file} stops being {}",
            if entries.is_empty() {
                "empty".to_string()
            } else {
                list_text(entries)
            }
        ),
        Check::LogicText { file, .. } => format!("Tell me when the logic of {file} changes"),
        Check::LabelCount {
            file,
            pattern,
            count,
        } => format!(
            "Tell me when the number of labels matching {pattern} in {file} stops being {count}"
        ),
        Check::FileExists { file, exists } => {
            if *exists {
                format!("Tell me when {file} disappears")
            } else {
                format!("Tell me when {file} appears")
            }
        }
    }
}

fn list_text(items: &[String]) -> String {
    let shown: Vec<&str> = items.iter().take(SHOW).map(String::as_str).collect();
    let mut s = shown.join(", ");
    if items.len() > SHOW {
        s.push_str(&format!(" and {} more", items.len() - SHOW));
    }
    s
}

/// What a build says about a check.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    /// The expected answer still holds.
    pub holds: bool,
    /// The answer in a few words ("3 files", "0", "the text changed").
    pub text: String,
    /// The answer's values (referencing files, field values, row entries, logic lines, labels).
    pub values: Vec<String>,
}

struct FileRow {
    sno: i64,
    id: i64,
    group: String,
    name: String,
    relpath: String,
    size: i64,
}

fn file_of(conn: &Connection, key: &str) -> Result<Option<FileRow>> {
    let Some(sno) = entity::resolve(conn, key)? else {
        return Ok(None);
    };
    Ok(conn
        .query_row(
            "SELECT f.sno, f.id, g.name, f.name, f.relpath, f.size FROM file f JOIN grp g ON g.id = f.grp
             WHERE f.sno = ?1",
            [sno],
            |r| {
                Ok(FileRow {
                    sno: r.get(0)?,
                    id: r.get(1)?,
                    group: r.get(2)?,
                    name: r.get(3)?,
                    relpath: r.get(4)?,
                    size: r.get(5)?,
                })
            },
        )
        .optional()?)
}

fn read_json(src: &Source, f: &FileRow) -> Result<Value> {
    anyhow::ensure!(
        f.size <= MAX_READ,
        "{} is too large to check ({})",
        f.name,
        crate::util::bytes(f.size as u64)
    );
    let bytes = src.read(&f.relpath)?;
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
    Ok(serde_json::from_slice(bytes)?)
}

/// The files referencing `sno` (`Group/Name`), in name order.
fn referencing(conn: &Connection, sno: i64) -> Result<Vec<String>> {
    let set: BTreeSet<String> = conn
        .prepare_cached(
            "SELECT DISTINCT g.name || '/' || f.name FROM sno_ref r JOIN file f ON f.id = r.src
             JOIN grp g ON g.id = f.grp WHERE r.dst = ?1 AND f.sno <> ?1",
        )?
        .query_map([sno], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(set.into_iter().collect())
}

/// A `*`/`?` pattern as a LIKE pattern (escape `\`).
fn like_of(pattern: &str) -> String {
    let mut s = String::with_capacity(pattern.len());
    for c in pattern.trim().chars() {
        match c {
            '*' => s.push('%'),
            '?' => s.push('_'),
            '%' | '_' | '\\' => {
                s.push('\\');
                s.push(c);
            }
            c => s.push(c),
        }
    }
    s
}

fn labels_matching(conn: &Connection, file_id: i64, pattern: &str) -> Result<Vec<String>> {
    Ok(conn
        .prepare_cached(
            "SELECT label FROM label WHERE file = ?1 AND label LIKE ?2 ESCAPE '\\' ORDER BY id",
        )?
        .query_map(params![file_id, like_of(pattern)], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

/// A value as an entry: a reference by its target's name, a scalar as written.
fn entry_text(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::Object(o) => match o.get("__type__").and_then(Value::as_str) {
            Some("DT_SNO" | "DT_SNO_NAME" | "DT_GBID") => o
                .get("name")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| o.get("__raw__").map(Value::to_string)),
            _ => None,
        },
        Value::String(s) => Some(s.clone()),
        other => Some(other.to_string()),
    }
}

/// The entries of a row's field: one per array element (references by name), or the single value.
fn row_entries(field: &Value) -> Vec<String> {
    let mut out = Vec::new();
    fn walk(v: &Value, out: &mut Vec<String>) {
        match v {
            Value::Array(a) => a.iter().for_each(|x| walk(x, out)),
            Value::Object(o)
                if !o.contains_key("__type__")
                    || o.get("__type__")
                        .and_then(Value::as_str)
                        .is_some_and(|t| !t.starts_with("DT_")) =>
            {
                o.iter()
                    .filter(|(k, _)| !k.starts_with("__"))
                    .for_each(|(_, x)| walk(x, out));
            }
            other => out.extend(entry_text(other)),
        }
    }
    walk(field, &mut out);
    out
}

fn row_field(src: &Source, f: &FileRow, row: &str, field: &str) -> Result<Option<Value>> {
    let doc = Doc::from_bytes(src.read(&f.relpath)?)?;
    let Some(pointer) = doc.find_row(row)? else {
        return Ok(None);
    };
    let v = read_json(src, f)?;
    let ptr: String = pointer
        .iter()
        .map(|s| format!("/{}", s.replace('~', "~0").replace('/', "~1")))
        .collect();
    let Some(row_v) = v.pointer(&ptr) else {
        return Ok(None);
    };
    let segs = crate::doc::parse_path(field);
    let mut at = row_v;
    for s in &segs {
        at = match at {
            Value::Array(a) => match s.parse::<usize>() {
                Ok(i) => match a.get(i) {
                    Some(x) => x,
                    None => return Ok(None),
                },
                Err(_) => return Ok(None),
            },
            Value::Object(o) => match o.get(s.as_str()) {
                Some(x) => x,
                None => return Ok(None),
            },
            _ => return Ok(None),
        };
    }
    Ok(Some(at.clone()))
}

/// The logic of a Condition or Quest as plain text, with the built-in enum names.
fn logic_text(conn: &Connection, src: &Source, f: &FileRow) -> Result<String> {
    anyhow::ensure!(
        f.group == "Condition" || f.group == "Quest",
        "{}/{} is not a Condition or a Quest",
        f.group,
        f.name
    );
    let enums = EnumTable::seed();
    let mut ctx = Ctx::new(conn, &enums, logic::attributes(src), Some(src));
    let text = src.read_string(&f.relpath)?;
    let view = logic::logic_view(
        &mut ctx,
        src,
        &PlacementCache::new(),
        f.sno,
        f.id,
        &f.group,
        Some(&text),
    )?;
    Ok(logic::plain_view(&view).trim_end().to_string())
}

/// Lines only in `old` (prefixed "- ") and only in `new` ("+ "), compared without their indentation.
pub fn line_diff(old: &str, new: &str) -> Vec<String> {
    let o: Vec<&str> = old
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let n: Vec<&str> = new
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let mut out: Vec<String> = o
        .iter()
        .filter(|l| !n.contains(l))
        .map(|l| format!("- {l}"))
        .collect();
    out.extend(
        n.iter()
            .filter(|l| !o.contains(l))
            .map(|l| format!("+ {l}")),
    );
    out
}

fn count_text(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

fn missing(key: &str) -> Found {
    Found {
        holds: false,
        text: format!("{key} is not in this build"),
        values: Vec::new(),
    }
}

/// What the build says about `c`.
pub fn evaluate(conn: &Connection, src: &Source, c: &Check) -> Result<Found> {
    let key = c.file();
    let file = file_of(conn, key)?;
    Ok(match c {
        Check::FileExists { exists, .. } => {
            // an SNO with no file (encrypted, not exported) counts as not existing
            let here = file.is_some();
            Found {
                holds: here == *exists,
                text: if here {
                    "it exists".into()
                } else {
                    "it doesn't exist".into()
                },
                values: Vec::new(),
            }
        }
        Check::RefCount { rule, .. } => {
            let Some(sno) = entity::resolve(conn, key)? else {
                return Ok(missing(key));
            };
            let refs = referencing(conn, sno)?;
            let holds = match rule {
                RefRule::Zero => refs.is_empty(),
                RefRule::Exactly { count } => refs.len() == *count,
                RefRule::Within { files } => refs
                    .iter()
                    .all(|r| files.iter().any(|f| f.eq_ignore_ascii_case(r))),
            };
            let outside: Vec<String> = match rule {
                RefRule::Within { files } => refs
                    .iter()
                    .filter(|r| !files.iter().any(|f| f.eq_ignore_ascii_case(r)))
                    .cloned()
                    .collect(),
                _ => Vec::new(),
            };
            Found {
                holds,
                text: if outside.is_empty() {
                    count_text(refs.len(), "file", "files")
                } else {
                    format!(
                        "{}, also {}",
                        count_text(refs.len(), "file", "files"),
                        list_text(&outside)
                    )
                },
                values: refs,
            }
        }
        Check::FieldEquals { path, value, .. } => {
            let Some(f) = file else {
                return Ok(missing(key));
            };
            let v = read_json(src, &f)?;
            let q = FieldQuery::parse(&format!("{}.{} = {}", f.group, path.trim(), quote(value)))?;
            let values: Vec<String> = fieldquery::values_in(&v, &q, 200)
                .into_iter()
                .map(|m| m.value)
                .collect();
            let (_, equal) = fieldquery::match_file(&v, &q, 0);
            Found {
                holds: !values.is_empty() && equal == values.len(),
                text: if values.is_empty() {
                    "the field is gone".into()
                } else {
                    list_text(&values)
                },
                values,
            }
        }
        Check::RowList {
            row,
            field,
            entries,
            ..
        } => {
            let Some(f) = file else {
                return Ok(missing(key));
            };
            match row_field(src, &f, row, field)? {
                None => Found {
                    holds: false,
                    text: format!("no row {row} with a field {field}"),
                    values: Vec::new(),
                },
                Some(v) => {
                    let got = row_entries(&v);
                    Found {
                        holds: got == *entries,
                        text: if got.is_empty() {
                            "empty".into()
                        } else {
                            list_text(&got)
                        },
                        values: got,
                    }
                }
            }
        }
        Check::LogicText { text, .. } => {
            let Some(f) = file else {
                return Ok(missing(key));
            };
            let now = logic_text(conn, src, &f)?;
            let holds = now == *text;
            Found {
                holds,
                text: if holds {
                    "the same text".into()
                } else {
                    let d = line_diff(text, &now);
                    if d.is_empty() {
                        "the same lines, nested differently".to_string()
                    } else {
                        format!(
                            "the text changed ({})",
                            count_text(d.len(), "line", "lines")
                        )
                    }
                },
                values: if holds {
                    Vec::new()
                } else {
                    line_diff(text, &now)
                },
            }
        }
        Check::LabelCount { pattern, count, .. } => {
            let Some(f) = file else {
                return Ok(missing(key));
            };
            let labels = labels_matching(conn, f.id, pattern)?;
            Found {
                holds: labels.len() == *count,
                text: count_text(labels.len(), "label", "labels"),
                values: labels,
            }
        }
    })
}

fn quote(v: &str) -> String {
    let v = v.trim();
    if v.contains(' ') && !v.starts_with('"') {
        format!("\"{v}\"")
    } else {
        v.to_string()
    }
}

/// `c` with its expected answer taken from this build (the count, the value, the entries, the text). Fields the
/// user gave (the rule's kind, the path, the pattern) are kept.
pub fn capture(conn: &Connection, src: &Source, c: &Check) -> Result<Check> {
    let key = c.file();
    let file = file_of(conn, key)?;
    let canonical = file.as_ref().map_or_else(
        || key.trim().to_string(),
        |f| format!("{}/{}", f.group, f.name),
    );
    let need = || {
        file.as_ref()
            .with_context(|| format!("{key} is not in this build"))
    };
    Ok(match c {
        Check::FileExists { .. } => Check::FileExists {
            file: canonical,
            exists: file.is_some(),
        },
        Check::RefCount { rule, .. } => {
            let sno = entity::resolve(conn, key)?
                .with_context(|| format!("{key} is not in this build"))?;
            let refs = referencing(conn, sno)?;
            Check::RefCount {
                file: canonical,
                rule: match rule {
                    RefRule::Zero if refs.is_empty() => RefRule::Zero,
                    RefRule::Zero | RefRule::Exactly { .. } => {
                        RefRule::Exactly { count: refs.len() }
                    }
                    RefRule::Within { .. } => RefRule::Within { files: refs },
                },
            }
        }
        Check::FieldEquals { path, .. } => {
            let f = need()?;
            let v = read_json(src, f)?;
            let q = FieldQuery::parse(&format!("{}.{}", f.group, path.trim()))?;
            let values = fieldquery::values_in(&v, &q, 2);
            let first = values
                .first()
                .with_context(|| format!("{} has no field {path}", f.name))?;
            Check::FieldEquals {
                file: canonical,
                path: path.trim().to_string(),
                value: first.value.clone(),
            }
        }
        Check::RowList { row, field, .. } => {
            let f = need()?;
            let v = row_field(src, f, row, field)?
                .with_context(|| format!("no row {row} with a field {field} in {}", f.name))?;
            Check::RowList {
                file: canonical,
                row: row.clone(),
                field: field.clone(),
                entries: row_entries(&v),
            }
        }
        Check::LogicText { .. } => Check::LogicText {
            text: logic_text(conn, src, need()?)?,
            file: canonical,
        },
        Check::LabelCount { pattern, .. } => {
            let f = need()?;
            Check::LabelCount {
                count: labels_matching(conn, f.id, pattern)?.len(),
                file: canonical,
                pattern: pattern.trim().to_string(),
            }
        }
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Changed,
    StillTrue,
    /// The check failed to run (a file too large, a source folder gone).
    Unknown,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TripwireRow {
    pub tripwire: Tripwire,
    pub sentence: String,
    pub status: Status,
    pub found: Option<Found>,
    /// The build before, when there is one.
    pub before: Option<Found>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TripwireReport {
    pub build: String,
    pub before: Option<String>,
    pub changed: usize,
    /// Changed first, then the rest in the order they were made.
    pub rows: Vec<TripwireRow>,
    pub elapsed_ms: u64,
}

/// Evaluates every tripwire on `now` (label, index, source) and, when given, the build before it.
pub fn check_all(
    tripwires: &[Tripwire],
    now: (&str, &Connection, &Source),
    before: Option<(&str, &Connection, &Source)>,
) -> TripwireReport {
    let started = std::time::Instant::now();
    let mut rows: Vec<TripwireRow> = tripwires
        .iter()
        .map(|t| {
            let (found, error) = match evaluate(now.1, now.2, &t.check) {
                Ok(f) => (Some(f), None),
                Err(e) => (None, Some(format!("{e:#}"))),
            };
            let before = before.and_then(|b| evaluate(b.1, b.2, &t.check).ok());
            TripwireRow {
                sentence: describe(&t.check),
                status: match &found {
                    Some(f) if f.holds => Status::StillTrue,
                    Some(_) => Status::Changed,
                    None => Status::Unknown,
                },
                tripwire: t.clone(),
                found,
                before,
                error,
            }
        })
        .collect();
    rows.sort_by_key(|r| match r.status {
        Status::Changed => 0,
        Status::Unknown => 1,
        Status::StillTrue => 2,
    });
    TripwireReport {
        build: now.0.to_string(),
        before: before.map(|b| b.0.to_string()),
        changed: rows.iter().filter(|r| r.status == Status::Changed).count(),
        rows,
        elapsed_ms: started.elapsed().as_millis() as u64,
    }
}

/// Checks every saved tripwire on `build` (default: the newest ready build) against `vs` (default: the build
/// before it). An empty report when there are no tripwires or no builds.
pub fn check_saved(
    builds_dir: &Path,
    home: &Path,
    build: Option<&str>,
    vs: Option<&str>,
) -> Result<TripwireReport> {
    use crate::{history, registry, schema};
    let tripwires = read(home)?;
    let all = history::ordered(registry::list(builds_dir));
    let now = match build {
        Some(k) => registry::find(builds_dir, k)?,
        None => match all.last() {
            Some(b) => b.clone(),
            None => {
                return Ok(TripwireReport {
                    build: String::new(),
                    before: None,
                    changed: 0,
                    rows: Vec::new(),
                    elapsed_ms: 0,
                });
            }
        },
    };
    let before = match vs {
        Some(k) => Some(registry::find(builds_dir, k)?),
        None => history::build_before(builds_dir, &now.id),
    };
    let open = |b: &registry::BuildInfo| -> Result<(Connection, Source)> {
        Ok((
            schema::open_read(&registry::db_path(builds_dir, &b.id))?,
            registry::source(builds_dir, b),
        ))
    };
    let (nc, ns) = open(&now)?;
    let old = match &before {
        Some(b) => open(b).ok(),
        None => None,
    };
    Ok(check_all(
        &tripwires,
        (&now.label, &nc, &ns),
        match (&before, &old) {
            (Some(b), Some((c, s))) => Some((b.label.as_str(), c, s)),
            _ => None,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patterns_and_sentences() {
        assert_eq!(like_of("Test_*Gem?"), "Test\\_%Gem_");
        let c = Check::RefCount {
            file: "Item/Test".into(),
            rule: RefRule::Zero,
        };
        assert_eq!(
            describe(&c),
            "Tell me when anything starts referencing Item/Test"
        );
        assert_eq!(
            line_diff("a\nb\nc", "a\nc\nd"),
            ["- b".to_string(), "+ d".to_string()]
        );
        let json = serde_json::to_value(&c).unwrap();
        assert_eq!(json["kind"], "refCount");
        assert_eq!(json["rule"]["rule"], "zero");
    }
}
