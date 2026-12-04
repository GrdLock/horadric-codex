//! Marker-level comparison: what was placed, removed, moved or changed inside each modified MarkerSet (a port of
//! the 3.3.0 sweep's `mset.js`), and every entrance added, removed or changed in `global_markers` (`gm.py`).
//!
//! Markers are matched by name (`Group:Name`, or `typeN` for markers without a file) plus position on a 0.5 grid,
//! then by name alone ("moved"). Marker IDs, hashes and transforms are left out of field comparisons. The full
//! result is kept per file; the gameplay view hides lights, decals, effects and fog, plain spawn locations, prefab
//! fade and look overrides, baked mesh data and scale tweaks, which reproduces `markerset_gameplay_changes.txt`.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::compare::{self, Budget, FieldPhase, FieldProgress, FieldRequest};
use crate::source::Source;
use crate::{schema, util};

/// Bump when the matching, the comparison or the stored format changes (marker diffs are redone).
pub const MARKER_RULES_VERSION: i64 = 1;

/// Keys never compared (and left out of shown values, except `transform`).
const SKIP: [&str; 12] = [
    "__typeHash__",
    "dwType",
    "nID",
    "dwHash",
    "transform",
    "ptMarkerLinks",
    "arLines",
    "__targetFileName__",
    "__raw__",
    "__group__",
    "__type__",
    "nMarkerIndex",
];
/// Top-level keys that aren't part of the set's own settings.
const NOT_TOP: [&str; 3] = ["tMarkerSet", "unk_2bbd1d", "ptChunks"];
/// A comparison stops after this many rows.
const ROW_CAP: usize = 40;
/// Rows kept per changed marker.
const ROWS_PER_MARKER: usize = 8;
const VALUE_CHARS: usize = 300;
const COMMIT_EVERY: Duration = Duration::from_millis(1500);
const PROGRESS_EVERY: Duration = Duration::from_millis(150);
const LINE_EVERY: Duration = Duration::from_millis(2000);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldChange {
    pub path: String,
    /// Empty when the field is new.
    pub old: String,
    /// Empty when the field is gone.
    pub new: String,
}

/// Markers of one kind added or removed, with their positions (rounded to 0.1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Placed {
    /// `Group:Name`, or `typeN` for a marker without a file (spawn locations, volumes…).
    pub name: String,
    pub at: Vec<[f64; 3]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkerChange {
    pub name: String,
    pub at: [f64; 3],
    /// Where it is in the newer build when it also moved.
    pub to: Option<[f64; 3]>,
    pub rows: Vec<FieldChange>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkerDiff {
    pub markers_a: usize,
    pub markers_b: usize,
    /// Markers found again under the same name at another position.
    pub moved: usize,
    /// Changes to the set's own fields (layer conditions and the like).
    pub top: Vec<FieldChange>,
    pub added: Vec<Placed>,
    pub removed: Vec<Placed>,
    pub changed: Vec<MarkerChange>,
}

impl MarkerDiff {
    pub fn is_empty(&self) -> bool {
        self.top.is_empty()
            && self.added.is_empty()
            && self.removed.is_empty()
            && self.changed.is_empty()
    }

    /// Entries shown: field changes, kinds added or removed, changed markers.
    pub fn entries(&self) -> usize {
        self.top.len() + self.added.len() + self.removed.len() + self.changed.len()
    }
}

fn kind_of(v: &Value) -> u8 {
    match v {
        Value::Null => 0,
        Value::Bool(_) => 1,
        Value::Number(_) => 2,
        Value::String(_) => 3,
        Value::Array(_) => 4,
        Value::Object(_) => 5,
    }
}

/// The value without bookkeeping keys (`transform` stays), for display.
fn strip(v: &Value) -> Value {
    match v {
        Value::Object(m) => Value::Object(
            m.iter()
                .filter(|(k, _)| k.as_str() == "transform" || !SKIP.contains(&k.as_str()))
                .map(|(k, x)| (k.clone(), strip(x)))
                .collect(),
        ),
        Value::Array(a) => Value::Array(a.iter().map(strip).collect()),
        other => other.clone(),
    }
}

fn short(v: &Value) -> String {
    let s = match v {
        Value::String(s) => s.clone(),
        other => serde_json::to_string(&strip(other)).unwrap_or_default(),
    };
    if s.chars().count() > VALUE_CHARS {
        let mut cut: String = s.chars().take(VALUE_CHARS - 3).collect();
        cut.push_str("...");
        cut
    } else {
        s
    }
}

fn push(out: &mut Vec<FieldChange>, path: &str, old: String, new: String) {
    out.push(FieldChange {
        path: path.to_owned(),
        old,
        new,
    });
}

/// Field comparison as in mset.js: arrays by index, objects by key, numbers within 1e-4 (relative).
fn diff(a: &Value, b: &Value, path: &str, out: &mut Vec<FieldChange>) {
    if out.len() > ROW_CAP {
        return;
    }
    match (a, b) {
        (Value::Null, Value::Null) => return,
        (Value::Bool(x), Value::Bool(y)) if x == y => return,
        (Value::String(x), Value::String(y)) if x == y => return,
        (Value::Number(x), Value::Number(y)) => {
            let (x, y) = (x.as_f64().unwrap_or(0.0), y.as_f64().unwrap_or(0.0));
            if x == y || (x - y).abs() <= 1e-4 * 1f64.max(x.abs()).max(y.abs()) {
                return;
            }
        }
        _ => {}
    }
    if kind_of(a) != kind_of(b) {
        push(out, path, short(a), short(b));
        return;
    }
    match (a, b) {
        (Value::Array(x), Value::Array(y)) => {
            let p = format!("{path}[]");
            for i in 0..x.len().max(y.len()) {
                match (x.get(i), y.get(i)) {
                    (Some(u), Some(v)) => diff(u, v, &p, out),
                    (None, Some(v)) => push(out, &p, String::new(), short(v)),
                    (Some(u), None) => push(out, &p, short(u), String::new()),
                    (None, None) => {}
                }
            }
        }
        (Value::Object(x), Value::Object(y)) => {
            let keys = x.keys().chain(y.keys().filter(|k| !x.contains_key(*k)));
            for k in keys {
                if SKIP.contains(&k.as_str()) {
                    continue;
                }
                let p = format!("{path}.{k}");
                match (x.get(k), y.get(k)) {
                    (Some(u), Some(v)) => diff(u, v, &p, out),
                    (None, Some(v)) => push(out, &p, String::new(), short(v)),
                    (Some(u), None) => push(out, &p, short(u), String::new()),
                    (None, None) => {}
                }
            }
        }
        _ => push(out, path, short(a), short(b)),
    }
}

/// `Group:Name` of the marker's file, or `typeN`.
fn marker_name(m: &Value) -> String {
    let sn = &m["snoname"];
    match sn["name"].as_str() {
        Some(name) if !name.is_empty() => {
            format!("{}:{name}", sn["groupName"].as_str().unwrap_or(""))
        }
        _ => match &m["eType"] {
            Value::Number(n) => format!("type{n}"),
            _ => "typeundefined".into(),
        },
    }
}

fn position(m: &Value) -> [f64; 3] {
    let wp = &m["transform"]["wp"];
    let c = |k: &str| wp[k].as_f64().filter(|v| v.is_finite()).unwrap_or(0.0);
    [c("x"), c("y"), c("z")]
}

/// Math.round(v / step), as JS rounds halves (towards +∞).
fn grid(v: f64, step: f64) -> i64 {
    (v / step + 0.5).floor() as i64
}

fn round1(p: [f64; 3]) -> [f64; 3] {
    p.map(|v| grid(v, 0.1) as f64 / 10.0)
}

fn match_key(name: &str, p: [f64; 3]) -> String {
    format!(
        "{name}@{},{},{}",
        grid(p[0], 0.5),
        grid(p[1], 0.5),
        grid(p[2], 0.5)
    )
}

fn add_placed(
    list: &mut Vec<Placed>,
    index: &mut HashMap<String, usize>,
    name: String,
    at: [f64; 3],
) {
    match index.get(&name) {
        Some(&i) => list[i].at.push(at),
        None => {
            index.insert(name.clone(), list.len());
            list.push(Placed { name, at: vec![at] });
        }
    }
}

/// The nIDs of the markers of `set` named `name` (`Group:Name` or `typeN`) at `at` (rounded to 0.1, as in
/// [`Placed::at`]).
pub fn nids_at(set: &Value, name: &str, at: [f64; 3]) -> Vec<i64> {
    set["tMarkerSet"]
        .as_array()
        .map(|l| {
            l.iter()
                .filter(|m| marker_name(m) == name && round1(position(m)) == at)
                .map(|m| m["nID"].as_i64().unwrap_or(0))
                .collect()
        })
        .unwrap_or_default()
}

/// How many markers of each kind a set holds (`Group:Name` or `typeN`), most first.
pub fn marker_kinds(set: &Value) -> Vec<(String, usize)> {
    let mut counts: HashMap<String, usize> = HashMap::new();
    for m in set["tMarkerSet"].as_array().into_iter().flatten() {
        *counts.entry(marker_name(m)).or_default() += 1;
    }
    let mut out: Vec<(String, usize)> = counts.into_iter().collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    out
}

/// Compares two versions of a MarkerSet file.
pub fn diff_marker_sets(a: &Value, b: &Value) -> MarkerDiff {
    let empty = Vec::new();
    let ma = a["tMarkerSet"].as_array().unwrap_or(&empty);
    let mb = b["tMarkerSet"].as_array().unwrap_or(&empty);
    let mut d = MarkerDiff {
        markers_a: ma.len(),
        markers_b: mb.len(),
        ..MarkerDiff::default()
    };
    let top_of = |v: &Value| -> Value {
        let m: Map<String, Value> = v
            .as_object()
            .map(|o| {
                o.iter()
                    .filter(|(k, _)| !NOT_TOP.contains(&k.as_str()))
                    .map(|(k, x)| (k.clone(), x.clone()))
                    .collect()
            })
            .unwrap_or_default();
        Value::Object(m)
    };
    diff(&top_of(a), &top_of(b), "", &mut d.top);

    let names_b: Vec<String> = mb.iter().map(marker_name).collect();
    let pos_b: Vec<[f64; 3]> = mb.iter().map(position).collect();
    let mut by_key: HashMap<String, std::collections::VecDeque<usize>> = HashMap::new();
    for j in 0..mb.len() {
        by_key
            .entry(match_key(&names_b[j], pos_b[j]))
            .or_default()
            .push_back(j);
    }
    let mut used = vec![false; mb.len()];
    let mut rest_a = Vec::new();
    for (i, m) in ma.iter().enumerate() {
        let (name, p) = (marker_name(m), position(m));
        match by_key
            .get_mut(&match_key(&name, p))
            .and_then(|q| q.pop_front())
        {
            Some(j) => {
                used[j] = true;
                let mut rows = Vec::new();
                diff(m, &mb[j], "", &mut rows);
                if !rows.is_empty() {
                    rows.truncate(ROWS_PER_MARKER);
                    d.changed.push(MarkerChange {
                        name,
                        at: round1(p),
                        to: None,
                        rows,
                    });
                }
            }
            None => rest_a.push(i),
        }
    }
    let mut by_name: HashMap<&str, std::collections::VecDeque<usize>> = HashMap::new();
    for j in 0..mb.len() {
        if !used[j] {
            by_name.entry(names_b[j].as_str()).or_default().push_back(j);
        }
    }
    let mut removed_index = HashMap::new();
    let mut moved_to = Vec::new();
    for i in rest_a {
        let m = &ma[i];
        let (name, p) = (marker_name(m), position(m));
        match by_name.get_mut(name.as_str()).and_then(|q| q.pop_front()) {
            Some(j) => {
                moved_to.push(j);
                d.moved += 1;
                let mut rows = Vec::new();
                diff(m, &mb[j], "", &mut rows);
                if !rows.is_empty() {
                    rows.truncate(ROWS_PER_MARKER);
                    d.changed.push(MarkerChange {
                        name,
                        at: round1(p),
                        to: Some(round1(pos_b[j])),
                        rows,
                    });
                }
            }
            None => add_placed(&mut d.removed, &mut removed_index, name, round1(p)),
        }
    }
    for j in moved_to {
        used[j] = true;
    }
    let mut added_index = HashMap::new();
    for j in 0..mb.len() {
        if !used[j] {
            add_placed(
                &mut d.added,
                &mut added_index,
                names_b[j].clone(),
                round1(pos_b[j]),
            );
        }
    }
    d
}

// ---- the gameplay view ----

const TOP_HIDDEN: [&str; 4] = [
    ".arPrefabDataInfo",
    ".__payloadOverride__",
    ".dwMarkerSetFlags",
    ".ptMergedMsgTriggeredEvents",
];
const VISUAL_GROUPS: [&str; 4] = ["Light", "FogVolume", "Particle", "EffectGroup"];
const ROW_HIDDEN: [&str; 9] = [
    ".vecScale.",
    "flAngleThreshold",
    "tInstanceData",
    "arIndices",
    "arAtlasTextures",
    ".dataOffset",
    ".dataSize",
    "unk_615a884",
    "ptRunTimeMaterialValues",
];

fn top_hidden(path: &str) -> bool {
    TOP_HIDDEN.iter().any(|p| {
        path.strip_prefix(p)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('.') || rest.starts_with('['))
    })
}

fn row_hidden(path: &str) -> bool {
    path.starts_with(".tPrefabData.") || ROW_HIDDEN.iter().any(|p| path.contains(p))
}

/// Placed objects only count when they are actors or prefabs.
fn placed_shown(name: &str) -> bool {
    name.starts_with("Actor:") || name.starts_with("MarkerSet:")
}

fn group_of(name: &str) -> &str {
    name.split(':').next().unwrap_or("")
}

/// The changes that matter for gameplay: what `markerset_gameplay_changes.txt` lists.
pub fn gameplay_only(d: &MarkerDiff) -> MarkerDiff {
    MarkerDiff {
        markers_a: d.markers_a,
        markers_b: d.markers_b,
        moved: d.moved,
        top: d
            .top
            .iter()
            .filter(|r| !top_hidden(&r.path))
            .cloned()
            .collect(),
        added: d
            .added
            .iter()
            .filter(|p| placed_shown(&p.name))
            .cloned()
            .collect(),
        removed: d
            .removed
            .iter()
            .filter(|p| placed_shown(&p.name))
            .cloned()
            .collect(),
        changed: d
            .changed
            .iter()
            .filter(|c| !VISUAL_GROUPS.contains(&group_of(&c.name)))
            .filter_map(|c| {
                let rows: Vec<FieldChange> = c
                    .rows
                    .iter()
                    .filter(|r| !row_hidden(&r.path))
                    .cloned()
                    .collect();
                (!rows.is_empty()).then(|| MarkerChange { rows, ..c.clone() })
            })
            .collect(),
    }
}

// ---- the stored pass ----

const CREATE: &str = "CREATE TABLE IF NOT EXISTS mdiff (
    change INTEGER PRIMARY KEY, markers_a INTEGER, markers_b INTEGER, json TEXT, error TEXT);";

/// Which changes are marker sets to compare: modified or renamed with different content.
const TODO_WHERE: &str =
    "g.name = 'MarkerSet' COLLATE NOCASE AND c.relpath_a IS NOT NULL AND c.relpath_b IS NOT NULL
     AND c.status IN (1, 4) AND (c.flags & 4) = 0";

fn has_table(conn: &Connection) -> Result<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mdiff'",
            [],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

fn current(conn: &Connection) -> Result<bool> {
    Ok(has_table(conn)?
        && schema::get_meta(conn, "marker_rules_version")?
            == Some(MARKER_RULES_VERSION.to_string()))
}

/// Marker sets not compared yet (all of them when the stored results are from older rules).
pub fn pending(conn: &Connection) -> Result<i64> {
    let sql = if current(conn)? {
        format!(
            "SELECT count(*) FROM change c JOIN grp g ON g.id = c.grp WHERE {TODO_WHERE}
             AND NOT EXISTS (SELECT 1 FROM mdiff m WHERE m.change = c.id)"
        )
    } else {
        format!("SELECT count(*) FROM change c JOIN grp g ON g.id = c.grp WHERE {TODO_WHERE}")
    };
    Ok(conn.query_row(&sql, [], |r| r.get(0))?)
}

fn read_json(src: &Source, rel: &str) -> Result<Value> {
    let bytes = src.read(rel)?;
    serde_json::from_slice(&bytes).with_context(|| format!("parsing {rel}"))
}

struct Todo {
    id: i64,
    relpath_a: String,
    relpath_b: String,
    bytes: u64,
}

/// Compares the markers of every modified MarkerSet not compared yet. Resumable: what's stored is kept.
pub fn run_markers(
    req: &FieldRequest,
    cancel: &AtomicBool,
    report: &(dyn Fn(&FieldProgress) + Sync),
) -> Result<FieldProgress> {
    let started = Instant::now();
    let conn = compare::open_write(req.db_path)?;
    conn.execute_batch(CREATE)?;
    if schema::get_meta(&conn, "marker_rules_version")? != Some(MARKER_RULES_VERSION.to_string()) {
        conn.execute_batch("DELETE FROM mdiff")?;
        schema::set_meta(
            &conn,
            "marker_rules_version",
            &MARKER_RULES_VERSION.to_string(),
        )?;
    }
    let mut todo: Vec<Todo> = conn
        .prepare(&format!(
            "SELECT c.id, c.relpath_a, c.relpath_b, coalesce(c.size_a, 0) + coalesce(c.size_b, 0)
             FROM change c JOIN grp g ON g.id = c.grp WHERE {TODO_WHERE}
             AND NOT EXISTS (SELECT 1 FROM mdiff m WHERE m.change = c.id)"
        ))?
        .query_map([], |r| {
            Ok(Todo {
                id: r.get(0)?,
                relpath_a: r.get(1)?,
                relpath_b: r.get(2)?,
                bytes: r.get::<_, i64>(3)? as u64,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    todo.sort_by_key(|t| std::cmp::Reverse(t.bytes));
    let mut progress = FieldProgress {
        phase: FieldPhase::Markers,
        files_total: todo.len() as u64,
        files_done: 0,
        bytes_total: todo.iter().map(|t| t.bytes).sum(),
        bytes_done: 0,
        errors: 0,
        elapsed_ms: 0,
    };
    if todo.is_empty() {
        progress.phase = FieldPhase::Done;
        return Ok(progress);
    }
    report(&progress);
    log::info!(
        target: "compare",
        "marker diff: {} marker sets to compare ({})",
        util::count(progress.files_total),
        util::bytes(progress.bytes_total)
    );
    let threads = req
        .threads
        .unwrap_or_else(|| std::thread::available_parallelism().map_or(4, |n| n.get()))
        .max(1);
    let next = AtomicUsize::new(0);
    let budget = Budget::new();
    let (tx, rx) = crossbeam_channel::bounded::<(usize, Result<MarkerDiff, String>)>(256);
    let outcome = std::thread::scope(|scope| -> Result<()> {
        for _ in 0..threads {
            let tx = tx.clone();
            let (todo, next, budget) = (&todo, &next, &budget);
            scope.spawn(move || {
                loop {
                    if cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some(t) = todo.get(i) else { break };
                    budget.take(t.bytes);
                    let result = (|| -> Result<MarkerDiff> {
                        let a = read_json(req.a_root, &t.relpath_a)?;
                        let b = read_json(req.b_root, &t.relpath_b)?;
                        Ok(diff_marker_sets(&a, &b))
                    })()
                    .map_err(|e| format!("{e:#}"));
                    budget.give(t.bytes);
                    if tx.send((i, result)).is_err() {
                        break;
                    }
                }
            });
        }
        drop(tx);
        let (mut last_commit, mut last_report, mut last_line) =
            (Instant::now(), Instant::now(), Instant::now());
        conn.execute_batch("BEGIN")?;
        let mut insert = conn.prepare_cached(
            "INSERT OR REPLACE INTO mdiff(change, markers_a, markers_b, json, error) VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        for (i, result) in rx {
            let t = &todo[i];
            match &result {
                Ok(d) => {
                    let json = if d.is_empty() {
                        None
                    } else {
                        Some(serde_json::to_string(d)?)
                    };
                    insert.execute(params![
                        t.id,
                        d.markers_a as i64,
                        d.markers_b as i64,
                        json,
                        None::<String>
                    ])?;
                }
                Err(e) => {
                    progress.errors += 1;
                    insert.execute(params![t.id, None::<i64>, None::<i64>, None::<String>, e])?;
                }
            }
            progress.files_done += 1;
            progress.bytes_done += t.bytes;
            if last_commit.elapsed() >= COMMIT_EVERY {
                conn.execute_batch("COMMIT; BEGIN")?;
                last_commit = Instant::now();
            }
            if last_report.elapsed() >= PROGRESS_EVERY {
                progress.elapsed_ms = started.elapsed().as_millis() as u64;
                report(&progress);
                last_report = Instant::now();
            }
            if last_line.elapsed() >= LINE_EVERY {
                log::info!(
                    target: "compare",
                    "marker diff: {} / {} marker sets · {}",
                    util::count(progress.files_done),
                    util::count(progress.files_total),
                    t.relpath_b
                );
                last_line = Instant::now();
            }
        }
        drop(insert);
        conn.execute_batch("COMMIT")?;
        Ok(())
    });
    if let Err(e) = outcome {
        let _ = conn.execute_batch("ROLLBACK");
        return Err(e);
    }
    progress.elapsed_ms = started.elapsed().as_millis() as u64;
    progress.phase = if progress.files_done < progress.files_total {
        FieldPhase::Cancelled
    } else {
        FieldPhase::Done
    };
    log::info!(
        target: "compare",
        "marker diff: {} of {} marker sets compared in {}{}",
        util::count(progress.files_done),
        util::count(progress.files_total),
        util::elapsed(started.elapsed()),
        if progress.errors > 0 { format!(", {} unreadable", progress.errors) } else { String::new() }
    );
    report(&progress);
    Ok(progress)
}

// ---- reading the results ----

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkerSetRow {
    /// The change's id in the compare database.
    pub id: i64,
    pub name: String,
    pub diff: MarkerDiff,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkerReport {
    /// Marker sets compared.
    pub compared: i64,
    /// Marker sets not compared yet.
    pub pending: i64,
    pub errors: i64,
    /// Whether only gameplay changes are shown.
    pub gameplay: bool,
    /// Marker sets with something shown, by name.
    pub sets: Vec<MarkerSetRow>,
}

/// Every compared MarkerSet with changes (gameplay changes only unless `gameplay` is false).
pub fn marker_report(
    conn: &Connection,
    gameplay: bool,
    text: Option<&str>,
) -> Result<MarkerReport> {
    let pending = pending(conn)?;
    if !current(conn)? {
        return Ok(MarkerReport {
            compared: 0,
            pending,
            errors: 0,
            gameplay,
            sets: Vec::new(),
        });
    }
    let (compared, errors): (i64, i64) =
        conn.query_row("SELECT count(*), count(error) FROM mdiff", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
    let needle = text
        .map(|t| t.trim().to_lowercase())
        .filter(|t| !t.is_empty());
    let mut sets = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT c.id, c.name, m.json FROM mdiff m JOIN change c ON c.id = m.change
         WHERE m.json IS NOT NULL ORDER BY c.name",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })?;
    for row in rows {
        let (id, name, json) = row?;
        if needle
            .as_ref()
            .is_some_and(|n| !name.to_lowercase().contains(n))
        {
            continue;
        }
        let full: MarkerDiff = serde_json::from_str(&json)?;
        let diff = if gameplay { gameplay_only(&full) } else { full };
        if !diff.is_empty() {
            sets.push(MarkerSetRow { id, name, diff });
        }
    }
    Ok(MarkerReport {
        compared,
        pending,
        errors,
        gameplay,
        sets,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkerFile {
    /// Not compared yet (or compared with older rules).
    pub pending: bool,
    pub error: Option<String>,
    /// Everything that changed.
    pub diff: MarkerDiff,
    /// Entries the gameplay view hides.
    pub hidden: usize,
}

/// The marker comparison of one change, when it is a MarkerSet.
pub fn marker_file(conn: &Connection, change: i64) -> Result<Option<MarkerFile>> {
    let is_set: bool = conn
        .query_row(
            &format!(
                "SELECT 1 FROM change c JOIN grp g ON g.id = c.grp WHERE c.id = ?1 AND {TODO_WHERE}"
            ),
            [change],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if !is_set {
        return Ok(None);
    }
    let pending_file = || MarkerFile {
        pending: true,
        error: None,
        diff: MarkerDiff::default(),
        hidden: 0,
    };
    if !current(conn)? {
        return Ok(Some(pending_file()));
    }
    type Stored = (Option<i64>, Option<i64>, Option<String>, Option<String>);
    let row: Option<Stored> = conn
        .query_row(
            "SELECT markers_a, markers_b, json, error FROM mdiff WHERE change = ?1",
            [change],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((na, nb, json, error)) = row else {
        return Ok(Some(pending_file()));
    };
    let mut diff = match json {
        Some(j) => serde_json::from_str(&j)?,
        None => MarkerDiff::default(),
    };
    diff.markers_a = na.unwrap_or(0) as usize;
    diff.markers_b = nb.unwrap_or(0) as usize;
    let hidden = diff.entries() - gameplay_only(&diff).entries();
    Ok(Some(MarkerFile {
        pending: false,
        error,
        diff,
        hidden,
    }))
}

// ---- global markers ----

pub const GLOBAL_MARKERS: &str = "base/meta/Global/global_markers.glo.json";

/// The fields of a global marker the comparison looks at (gm.py's list).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GmEntry {
    /// Position in its build's `arGlobalMarkerActors` (shown as #N).
    pub index: usize,
    pub marker_set: Option<String>,
    pub path_id: Option<i64>,
    pub actor: Option<String>,
    pub world: Option<String>,
    pub world_sno: Option<i64>,
    /// snoCampaignEnableCondition
    pub enable: Option<String>,
    /// PortalData: snoSpecifiedWorld
    pub dest: Option<String>,
    /// gbidDungeonArchetype
    pub archetype: Option<String>,
    /// snoPhasingVisibilityCondition
    pub visibility: Option<String>,
    /// snoGizmoCondition
    pub gizmo: Option<String>,
    /// snoPortalDestObjectiveQuest
    pub objective: Option<String>,
    /// dwWorldFeatureFlags
    pub flags: Option<String>,
    /// fHiddenMapIcon
    pub hidden_icon: Option<String>,
    /// World position rounded to 0.1.
    pub pos: Option<[f64; 3]>,
    #[serde(skip)]
    raw: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GmField {
    pub field: &'static str,
    pub old: Option<String>,
    pub new: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GmKind {
    Added,
    Removed,
    Changed,
    /// Something outside the compared fields changed.
    Other,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GmChange {
    pub kind: GmKind,
    /// The newer entry (the older one for a removal).
    pub entry: GmEntry,
    pub fields: Vec<GmField>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GmReport {
    pub entries_a: usize,
    pub entries_b: usize,
    pub changes: Vec<GmChange>,
}

fn name_of(v: &Value) -> Option<String> {
    v.as_object()
        .and_then(|o| o.get("name"))
        .and_then(Value::as_str)
        .map(str::to_owned)
}

fn scalar(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::Number(n) if n.as_f64() == Some(0.0) => None,
        Value::Bool(false) => None,
        Value::String(s) => Some(s.clone()),
        other => Some(other.to_string()),
    }
}

fn gm_entry(index: usize, e: &Value) -> GmEntry {
    let pd = &e["ptData"][0];
    let wp = &e["tWorldTransform"]["wp"];
    let pos = wp.is_object().then(|| {
        let c = |k: &str| (wp[k].as_f64().unwrap_or(0.0) * 10.0).round() / 10.0;
        [c("x"), c("y"), c("z")]
    });
    GmEntry {
        index,
        marker_set: name_of(&e["snoMarkerSet"]),
        path_id: e["dwMarkerPathID"].as_i64(),
        actor: name_of(&e["snoActor"]),
        world: name_of(&e["snoWorld"]),
        world_sno: e["snoWorld"]["__raw__"].as_i64(),
        enable: name_of(&e["snoCampaignEnableCondition"]),
        dest: name_of(&pd["snoSpecifiedWorld"]),
        archetype: name_of(&pd["gbidDungeonArchetype"]),
        visibility: name_of(&pd["snoPhasingVisibilityCondition"]),
        gizmo: name_of(&pd["snoGizmoCondition"]),
        objective: name_of(&pd["snoPortalDestObjectiveQuest"]),
        flags: scalar(&pd["dwWorldFeatureFlags"]),
        hidden_icon: scalar(&pd["fHiddenMapIcon"]),
        pos,
        raw: e.clone(),
    }
}

fn gm_fields(a: &GmEntry, b: &GmEntry) -> Vec<GmField> {
    let pos = |p: &Option<[f64; 3]>| p.map(|p| format!("({}, {}, {})", p[0], p[1], p[2]));
    let pairs: [(&'static str, Option<String>, Option<String>); 11] = [
        ("actor", a.actor.clone(), b.actor.clone()),
        ("world", a.world.clone(), b.world.clone()),
        ("enable", a.enable.clone(), b.enable.clone()),
        ("dest", a.dest.clone(), b.dest.clone()),
        ("archetype", a.archetype.clone(), b.archetype.clone()),
        ("visibility", a.visibility.clone(), b.visibility.clone()),
        ("gizmo", a.gizmo.clone(), b.gizmo.clone()),
        ("objective", a.objective.clone(), b.objective.clone()),
        ("flags", a.flags.clone(), b.flags.clone()),
        ("hiddenIcon", a.hidden_icon.clone(), b.hidden_icon.clone()),
        ("pos", pos(&a.pos), pos(&b.pos)),
    ];
    pairs
        .into_iter()
        .filter(|(_, o, n)| o != n)
        .map(|(field, old, new)| GmField { field, old, new })
        .collect()
}

fn gm_entries(doc: &Value) -> Vec<GmEntry> {
    doc["ptContent"][0]["arGlobalMarkerActors"]
        .as_array()
        .map(|a| a.iter().enumerate().map(|(i, e)| gm_entry(i, e)).collect())
        .unwrap_or_default()
}

/// Every global marker added, removed or changed, keyed by (marker set, marker path ID) as in gm.py. Entries
/// sharing a key are paired in order; unpaired extras count as added or removed.
pub fn diff_global_markers(a: &Value, b: &Value) -> GmReport {
    let (ea, eb) = (gm_entries(a), gm_entries(b));
    type Key = (Option<String>, Option<i64>);
    let group = |list: &[GmEntry]| {
        let mut m: HashMap<Key, Vec<usize>> = HashMap::new();
        for (i, e) in list.iter().enumerate() {
            m.entry((e.marker_set.clone(), e.path_id))
                .or_default()
                .push(i);
        }
        m
    };
    let (ga, gb) = (group(&ea), group(&eb));
    let mut keys: Vec<&Key> = ga
        .keys()
        .chain(gb.keys())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    keys.sort_by(|x, y| x.0.cmp(&y.0).then(x.1.cmp(&y.1)));
    let mut changes = Vec::new();
    for k in keys {
        let la = ga.get(k).map(Vec::as_slice).unwrap_or(&[]);
        let lb = gb.get(k).map(Vec::as_slice).unwrap_or(&[]);
        for n in 0..la.len().max(lb.len()) {
            match (la.get(n), lb.get(n)) {
                (Some(&i), Some(&j)) => {
                    let (x, y) = (&ea[i], &eb[j]);
                    if x.raw != y.raw {
                        let fields = gm_fields(x, y);
                        let kind = if fields.is_empty() {
                            GmKind::Other
                        } else {
                            GmKind::Changed
                        };
                        changes.push(GmChange {
                            kind,
                            entry: y.clone(),
                            fields,
                        });
                    }
                }
                (None, Some(&j)) => changes.push(GmChange {
                    kind: GmKind::Added,
                    entry: eb[j].clone(),
                    fields: Vec::new(),
                }),
                (Some(&i), None) => changes.push(GmChange {
                    kind: GmKind::Removed,
                    entry: ea[i].clone(),
                    fields: Vec::new(),
                }),
                (None, None) => {}
            }
        }
    }
    GmReport {
        entries_a: ea.len(),
        entries_b: eb.len(),
        changes,
    }
}

/// Reads `global_markers` from both build folders and compares them.
pub fn global_marker_changes(a_root: &Source, b_root: &Source) -> Result<GmReport> {
    let a = read_json(a_root, GLOBAL_MARKERS)?;
    let b = read_json(b_root, GLOBAL_MARKERS)?;
    Ok(diff_global_markers(&a, &b))
}

// ---- global marker patterns and odd ones out ----

/// A global marker, briefly.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GmBrief {
    pub index: usize,
    pub actor: Option<String>,
    pub marker_set: Option<String>,
    pub world: Option<String>,
    pub world_sno: Option<i64>,
    pub dest: Option<String>,
    pub pos: Option<[f64; 3]>,
}

impl GmBrief {
    fn of(e: &GmEntry) -> GmBrief {
        GmBrief {
            index: e.index,
            actor: e.actor.clone(),
            marker_set: e.marker_set.clone(),
            world: e.world.clone(),
            world_sno: e.world_sno,
            dest: e.dest.clone(),
            pos: e.pos,
        }
    }
}

/// Global markers whose compared fields changed the same way (values that differ are shown as a shared prefix
/// plus `*`, or as a count).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GmPattern {
    pub signature: String,
    pub fields: Vec<GmField>,
    pub entries: Vec<GmBrief>,
}

/// A marker that didn't change a field most of its siblings changed.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OddOne {
    pub entry: GmBrief,
    /// The field the siblings changed.
    pub field: &'static str,
    /// What they changed it to (generalised as in patterns).
    pub old: String,
    pub new: String,
    /// actor / markerSetFamily / dungeonType / sameChange
    pub sibling_key: &'static str,
    /// The shared actor, family, archetype or change.
    pub sibling_value: String,
    pub changed: usize,
    pub siblings: usize,
    /// The siblings that changed it (at most 12).
    pub others: Vec<GmBrief>,
    /// The odd one's own changes, if any.
    pub own: Vec<GmField>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GmPatterns {
    /// Changed global markers (added and removed ones aren't grouped).
    pub changed: usize,
    pub patterns: Vec<GmPattern>,
    pub odd: Vec<OddOne>,
}

/// Siblings need at least this many members, and this share of them (in tenths) changing a field.
const SIBLINGS_MIN: usize = 3;
const SIBLINGS_SHARE: usize = 6;

/// Several values as one: the value when all agree, else a shared prefix plus `*`, else "N values".
fn general(values: &[Option<String>]) -> String {
    let set: BTreeSet<&str> = values.iter().map(|v| v.as_deref().unwrap_or("")).collect();
    if set.len() == 1 {
        return set.into_iter().next().unwrap_or_default().to_string();
    }
    let first = *set.iter().next().expect("two or more");
    let mut prefix = first.len();
    for v in &set {
        prefix = prefix.min(
            first
                .char_indices()
                .zip(v.chars())
                .take_while(|((_, a), b)| a == b)
                .count(),
        );
    }
    let prefix: String = first.chars().take(prefix).collect();
    if prefix.chars().count() >= 4 && !set.contains("") {
        format!("{prefix}*")
    } else {
        format!("{} values", set.len())
    }
}

/// The text inside a marker set name's last parentheses: "Scos_Moors (S15_NightmareRifts)" → "S15_NightmareRifts".
fn family(set: &str) -> Option<&str> {
    let open = set.rfind('(')?;
    set[open + 1..].strip_suffix(')').filter(|f| !f.is_empty())
}

/// A field's old and new value.
type OldNew = (Option<String>, Option<String>);

/// Splits changes that share a set of fields by the values of a field whenever some of those values repeat
/// (1 < distinct < members): "enable A > B" and "enable C > D" become two patterns, while eight different
/// visibility conditions added alongside one shared change stay together.
fn split_by_values<'a>(list: Vec<&'a GmChange>, fields: &[&'static str]) -> Vec<Vec<&'a GmChange>> {
    let value = |c: &GmChange, field: &str| {
        c.fields
            .iter()
            .find(|f| f.field == field)
            .map(|f| (f.old.clone(), f.new.clone()))
    };
    for (k, &field) in fields.iter().enumerate() {
        let mut parts: BTreeMap<Option<OldNew>, Vec<&GmChange>> = BTreeMap::new();
        for &c in &list {
            parts.entry(value(c, field)).or_default().push(c);
        }
        if parts.len() > 1 && parts.len() < list.len() {
            return parts
                .into_values()
                .flat_map(|p| split_by_values(p, &fields[k + 1..]))
                .collect();
        }
    }
    vec![list]
}

/// Global marker changes grouped into patterns, plus the odd ones out among siblings.
pub fn global_marker_patterns(a: &Value, b: &Value, text: Option<&str>) -> GmPatterns {
    let report = diff_global_markers(a, b);
    let entries_b = gm_entries(b);
    let needle = text
        .map(|t| t.trim().to_lowercase())
        .filter(|t| !t.is_empty());
    let shown = |e: &GmEntry| match &needle {
        None => true,
        Some(n) => [&e.actor, &e.marker_set, &e.world, &e.dest]
            .iter()
            .any(|v| v.as_deref().is_some_and(|v| v.to_lowercase().contains(n))),
    };
    // index in B → its field changes (changed entries only)
    let changes: HashMap<usize, &Vec<GmField>> = report
        .changes
        .iter()
        .filter(|c| c.kind == GmKind::Changed)
        .map(|c| (c.entry.index, &c.fields))
        .collect();
    let added: HashSet<usize> = report
        .changes
        .iter()
        .filter(|c| c.kind == GmKind::Added)
        .map(|c| c.entry.index)
        .collect();

    // patterns: by the set of changed fields
    let mut by_fields: BTreeMap<Vec<&'static str>, Vec<&GmChange>> = BTreeMap::new();
    for c in report.changes.iter().filter(|c| c.kind == GmKind::Changed) {
        if shown(&c.entry) {
            by_fields
                .entry(c.fields.iter().map(|f| f.field).collect())
                .or_default()
                .push(c);
        }
    }
    let groups: Vec<(Vec<&'static str>, Vec<&GmChange>)> = by_fields
        .into_iter()
        .flat_map(|(names, list)| {
            split_by_values(list, &names)
                .into_iter()
                .map(move |l| (names.clone(), l))
                .collect::<Vec<_>>()
        })
        .collect();
    let mut patterns: Vec<GmPattern> = groups
        .into_iter()
        .map(|(names, list)| {
            let fields: Vec<GmField> = names
                .iter()
                .map(|&field| {
                    let pick = |old: bool| -> Vec<Option<String>> {
                        list.iter()
                            .map(|c| {
                                c.fields
                                    .iter()
                                    .find(|f| f.field == field)
                                    .and_then(|f| if old { f.old.clone() } else { f.new.clone() })
                            })
                            .collect()
                    };
                    let (old, new) = (general(&pick(true)), general(&pick(false)));
                    GmField {
                        field,
                        old: (!old.is_empty()).then_some(old),
                        new: (!new.is_empty()).then_some(new),
                    }
                })
                .collect();
            let signature = fields
                .iter()
                .map(|f| {
                    format!(
                        "{}: {} > {}",
                        f.field,
                        f.old.as_deref().unwrap_or("∅"),
                        f.new.as_deref().unwrap_or("∅")
                    )
                })
                .collect::<Vec<_>>()
                .join(" ; ");
            GmPattern {
                signature,
                fields,
                entries: list.iter().map(|c| GmBrief::of(&c.entry)).collect(),
            }
        })
        .collect();
    patterns.sort_by(|x, y| {
        y.entries
            .len()
            .cmp(&x.entries.len())
            .then_with(|| x.signature.cmp(&y.signature))
    });

    // sibling groups among the newer build's entries (new entries left out: everything about them is new)
    let mut siblings: BTreeMap<(&'static str, String), Vec<usize>> = BTreeMap::new();
    for e in entries_b.iter().filter(|e| !added.contains(&e.index)) {
        if let Some(a) = &e.actor {
            siblings
                .entry(("actor", a.clone()))
                .or_default()
                .push(e.index);
        }
        if let Some(f) = e.marker_set.as_deref().and_then(family) {
            siblings
                .entry(("markerSetFamily", f.to_string()))
                .or_default()
                .push(e.index);
        }
        if let Some(t) = &e.archetype {
            siblings
                .entry(("dungeonType", t.clone()))
                .or_default()
                .push(e.index);
        }
        for f in changes.get(&e.index).into_iter().copied().flatten() {
            let what = format!(
                "{}: {} > {}",
                f.field,
                f.old.as_deref().unwrap_or("∅"),
                f.new.as_deref().unwrap_or("∅")
            );
            siblings
                .entry(("sameChange", what))
                .or_default()
                .push(e.index);
        }
    }
    // (entry, field) → the strongest reason
    let mut odd: BTreeMap<(usize, &'static str), OddOne> = BTreeMap::new();
    for ((key, value), members) in &siblings {
        let n = members.len();
        if n < SIBLINGS_MIN {
            continue;
        }
        let mut by_field: BTreeMap<&'static str, Vec<usize>> = BTreeMap::new();
        for &i in members {
            for f in changes.get(&i).into_iter().copied().flatten() {
                by_field.entry(f.field).or_default().push(i);
            }
        }
        for (field, changed) in by_field {
            if *key == "sameChange" && value.starts_with(&format!("{field}: ")) {
                continue; // the group is defined by this field
            }
            let c = changed.len();
            if c < 2 || c >= n || c * 10 < n * SIBLINGS_SHARE {
                continue;
            }
            let vals = |old: bool| -> Vec<Option<String>> {
                changed
                    .iter()
                    .filter_map(|i| changes.get(i))
                    .filter_map(|fs| fs.iter().find(|f| f.field == field))
                    .map(|f| if old { f.old.clone() } else { f.new.clone() })
                    .collect()
            };
            let (old, new) = (general(&vals(true)), general(&vals(false)));
            for &i in members.iter().filter(|i| !changed.contains(i)) {
                let e = &entries_b[i];
                if !shown(e) {
                    continue;
                }
                let better = odd.get(&(i, field)).is_none_or(|o| {
                    c * o.siblings > o.changed * n
                        || (c * o.siblings == o.changed * n && n > o.siblings)
                });
                if better {
                    odd.insert(
                        (i, field),
                        OddOne {
                            entry: GmBrief::of(e),
                            field,
                            old: old.clone(),
                            new: new.clone(),
                            sibling_key: key,
                            sibling_value: value.clone(),
                            changed: c,
                            siblings: n,
                            others: changed
                                .iter()
                                .take(12)
                                .map(|&j| GmBrief::of(&entries_b[j]))
                                .collect(),
                            own: changes.get(&i).map(|f| (*f).clone()).unwrap_or_default(),
                        },
                    );
                }
            }
        }
    }
    let mut odd: Vec<OddOne> = odd.into_values().collect();
    odd.sort_by(|x, y| {
        (y.changed * x.siblings)
            .cmp(&(x.changed * y.siblings))
            .then_with(|| y.siblings.cmp(&x.siblings))
            .then_with(|| x.entry.index.cmp(&y.entry.index))
    });
    GmPatterns {
        changed: changes.len(),
        patterns,
        odd,
    }
}

/// Reads `global_markers` from both build folders and groups the changes ([`global_marker_patterns`]).
pub fn global_marker_pattern_report(
    a_root: &Source,
    b_root: &Source,
    text: Option<&str>,
) -> Result<GmPatterns> {
    let a = read_json(a_root, GLOBAL_MARKERS)?;
    let b = read_json(b_root, GLOBAL_MARKERS)?;
    Ok(global_marker_patterns(&a, &b, text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn marker(name: Option<&str>, etype: i64, x: f64, extra: Value) -> Value {
        let mut m = json!({
            "__type__": "Marker",
            "nID": 1,
            "dwHash": 99,
            "eType": etype,
            "transform": {"wp": {"x": x, "y": 2.0, "z": 0.0}},
            "snoname": name.map(|n| json!({"__raw__": 1, "groupName": "Actor", "name": n})).unwrap_or(Value::Null),
        });
        if let Value::Object(e) = extra {
            for (k, v) in e {
                m[k] = v;
            }
        }
        m
    }

    #[test]
    fn matches_markers_by_name_and_position_then_by_name() {
        let a = json!({
            "snoCampaignEnableCondition": {"__raw__": 5, "groupName": "Condition", "name": "Old_Cond"},
            "tMarkerSet": [
                marker(Some("Kept"), 1, 0.0, json!({})),
                marker(Some("Moves"), 1, 10.0, json!({})),
                marker(Some("Changes"), 1, 20.0, json!({"ptBase": [{"bOn": 0}]})),
                marker(Some("Gone"), 1, 30.0, json!({})),
                marker(None, 50, 40.0, json!({})),
            ]
        });
        let b = json!({
            "snoCampaignEnableCondition": {"__raw__": 6, "groupName": "Condition", "name": "New_Cond"},
            "tMarkerSet": [
                // renumbered IDs and hashes are ignored
                marker(Some("Kept"), 1, 0.2, json!({"nID": 7, "dwHash": 3})),
                marker(Some("Moves"), 1, 15.0, json!({})),
                marker(Some("Changes"), 1, 20.0, json!({"ptBase": [{"bOn": 1}]})),
                marker(Some("New"), 1, 50.0, json!({})),
                marker(Some("New"), 1, 51.0, json!({})),
            ]
        });
        let d = diff_marker_sets(&a, &b);
        assert_eq!((d.markers_a, d.markers_b, d.moved), (5, 5, 1));
        assert_eq!(d.top.len(), 1);
        assert_eq!(d.top[0].path, ".snoCampaignEnableCondition.name");
        assert_eq!(
            (d.top[0].old.as_str(), d.top[0].new.as_str()),
            ("Old_Cond", "New_Cond")
        );
        assert_eq!(d.changed.len(), 1);
        assert_eq!(d.changed[0].name, "Actor:Changes");
        assert_eq!(d.changed[0].rows[0].path, ".ptBase[].bOn");
        assert_eq!(
            d.added,
            vec![Placed {
                name: "Actor:New".into(),
                at: vec![[50.0, 2.0, 0.0], [51.0, 2.0, 0.0]]
            }]
        );
        let removed: Vec<&str> = d.removed.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(removed, vec!["Actor:Gone", "type50"]);

        // the gameplay view keeps actors and the layer condition, drops the bare spawn location
        let g = gameplay_only(&d);
        assert_eq!(g.removed.len(), 1);
        assert_eq!(g.top.len(), 1);
        assert_eq!(g.changed.len(), 1);
    }

    #[test]
    fn gameplay_view_hides_visual_changes() {
        let row = |p: &str| FieldChange {
            path: p.into(),
            old: "1".into(),
            new: "2".into(),
        };
        let d = MarkerDiff {
            top: vec![
                row(".arPrefabDataInfo[].x"),
                row(".dwMarkerSetFlags"),
                row(".snoCampaignEnableCondition.name"),
            ],
            added: vec![
                Placed {
                    name: "Light:L".into(),
                    at: vec![[0.0; 3]],
                },
                Placed {
                    name: "MarkerSet:Prefab".into(),
                    at: vec![[0.0; 3]],
                },
            ],
            changed: vec![
                MarkerChange {
                    name: "Light:L".into(),
                    at: [0.0; 3],
                    to: None,
                    rows: vec![row(".ptBase[].bOn")],
                },
                MarkerChange {
                    name: "type5".into(),
                    at: [0.0; 3],
                    to: None,
                    rows: vec![row(".tPrefabData.nFadeGroup"), row(".vecScale.x")],
                },
                MarkerChange {
                    name: "Actor:A".into(),
                    at: [0.0; 3],
                    to: None,
                    rows: vec![
                        row(".vecScale.x"),
                        row(".ptBase[].ptServerData[].snoPhasingVisibilityCondition"),
                    ],
                },
            ],
            ..MarkerDiff::default()
        };
        let g = gameplay_only(&d);
        assert_eq!(g.top.len(), 1);
        assert_eq!(g.added.len(), 1);
        assert_eq!(g.changed.len(), 1);
        assert_eq!(g.changed[0].rows.len(), 1);
        assert_eq!(d.entries() - g.entries(), 5);
    }

    #[test]
    fn values_are_shown_without_bookkeeping_and_cut() {
        let v = json!({"__raw__": 1, "__type__": "DT_SNO", "groupName": "Actor", "name": "X", "transform": {"wp": 1}});
        assert_eq!(
            short(&v),
            r#"{"groupName":"Actor","name":"X","transform":{"wp":1}}"#
        );
        let long = Value::String("a".repeat(400));
        assert_eq!(short(&long).chars().count(), 300);
        assert!(short(&long).ends_with("..."));
        assert_eq!(grid(-0.25, 0.5), 0);
        assert_eq!(grid(0.25, 0.5), 1);
        assert_eq!(round1([1.04, -1.05, 2.0]), [1.0, -1.0, 2.0]);
    }

    #[test]
    fn compares_global_markers_by_set_and_path() {
        let entry = |set: &str, path: i64, cond: &str, x: f64| {
            json!({
                "snoMarkerSet": {"__raw__": 1, "name": set},
                "dwMarkerPathID": path,
                "snoActor": {"__raw__": 2, "name": "Portal_Test"},
                "snoWorld": {"__raw__": 9001, "name": "Test_World"},
                "snoCampaignEnableCondition": {"__raw__": 3, "name": cond},
                "tWorldTransform": {"wp": {"x": x, "y": 1.0, "z": 0.0}},
                "ptData": [{"snoSpecifiedWorld": {"__raw__": 4, "name": "Test_Dest"}, "dwWorldFeatureFlags": 0}]
            })
        };
        let doc = |entries: Vec<Value>| json!({"ptContent": [{"arGlobalMarkerActors": entries}]});
        let a = doc(vec![
            entry("Set_A", 1, "Cond_Old", 0.0),
            entry("Set_B", 1, "C", 0.0),
            {
                let mut e = entry("Set_C", 2, "C", 0.0);
                e["unk"] = json!(1);
                e
            },
        ]);
        let b = doc(vec![
            entry("Set_A", 1, "Cond_New", 0.04),
            entry("Set_D", 5, "C", 3.0),
            {
                let mut e = entry("Set_C", 2, "C", 0.0);
                e["unk"] = json!(2);
                e
            },
        ]);
        let r = diff_global_markers(&a, &b);
        assert_eq!((r.entries_a, r.entries_b), (3, 3));
        let kinds: Vec<(GmKind, Option<&str>)> = r
            .changes
            .iter()
            .map(|c| (c.kind, c.entry.marker_set.as_deref()))
            .collect();
        assert_eq!(
            kinds,
            vec![
                (GmKind::Changed, Some("Set_A")),
                (GmKind::Removed, Some("Set_B")),
                (GmKind::Other, Some("Set_C")),
                (GmKind::Added, Some("Set_D")),
            ]
        );
        // a 0.04 move rounds away; the condition change is what's listed
        assert_eq!(
            r.changes[0].fields,
            vec![GmField {
                field: "enable",
                old: Some("Cond_Old".into()),
                new: Some("Cond_New".into())
            }]
        );
        assert_eq!(r.changes[0].entry.world_sno, Some(9001));
    }

    #[test]
    fn flags_the_odd_one_out_among_siblings() {
        // four portals of one actor: all change enable, three also gain a visibility condition, one doesn't
        let entry = |set: &str, path: i64, actor: &str, cond: &str, vis: Option<&str>| {
            json!({
                "snoMarkerSet": {"__raw__": 1, "name": set},
                "dwMarkerPathID": path,
                "snoActor": {"__raw__": 2, "name": actor},
                "snoWorld": {"__raw__": 9001, "name": "Test_World"},
                "snoCampaignEnableCondition": {"__raw__": 3, "name": cond},
                "ptData": [{
                    "snoSpecifiedWorld": {"__raw__": 4, "name": format!("Dest_{set}")},
                    "snoPhasingVisibilityCondition": vis.map(|v| json!({"__raw__": 5, "name": v})),
                }]
            })
        };
        let doc = |entries: Vec<Value>| json!({"ptContent": [{"arGlobalMarkerActors": entries}]});
        let sets = [
            "A (Test_Family)",
            "B (Test_Family)",
            "C (Test_Family)",
            "D (Test_Family)",
        ];
        let a = doc(sets
            .iter()
            .enumerate()
            .map(|(i, s)| entry(s, i as i64, "Test_Portal", "Old_Cond", None))
            .chain([entry("Other", 9, "Test_Other", "Old_Cond", None)])
            .collect());
        let b = doc(sets
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let vis = format!("Test_IsKeyActive_{i}");
                entry(
                    s,
                    i as i64,
                    "Test_Portal",
                    "New_Cond",
                    (i != 3).then_some(vis.as_str()),
                )
            })
            .chain([entry("Other", 9, "Test_Other", "Old_Cond", None)])
            .collect());
        let r = global_marker_patterns(&a, &b, None);
        assert_eq!(r.changed, 4);
        let sigs: Vec<(&str, usize)> = r
            .patterns
            .iter()
            .map(|p| (p.signature.as_str(), p.entries.len()))
            .collect();
        assert_eq!(
            sigs,
            [
                (
                    "enable: Old_Cond > New_Cond ; visibility: ∅ > Test_IsKeyActive_*",
                    3
                ),
                ("enable: Old_Cond > New_Cond", 1),
            ]
        );
        assert_eq!(r.odd.len(), 1);
        let o = &r.odd[0];
        assert_eq!(o.entry.marker_set.as_deref(), Some("D (Test_Family)"));
        assert_eq!((o.field, o.changed, o.siblings), ("visibility", 3, 4));
        assert_eq!(o.new, "Test_IsKeyActive_*");
        assert_eq!(o.own.len(), 1);
        // the text filter narrows both lists
        let none = global_marker_patterns(&a, &b, Some("Other"));
        assert!(none.patterns.is_empty() && none.odd.is_empty());
        assert_eq!(
            general(&[Some("Abcdef_1".into()), Some("Abcdef_2".into())]),
            "Abcdef_*"
        );
        assert_eq!(general(&[Some("X1".into()), Some("Y2".into())]), "2 values");
        assert_eq!(family("Scos_Moors (S15_Test)"), Some("S15_Test"));
    }
}
