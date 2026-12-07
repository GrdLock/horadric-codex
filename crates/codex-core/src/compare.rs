//! Comparing two indexed builds (`compare/<a>__<b>.sqlite` in the app data folder).
//!
//! Two passes:
//! 1. **Files** (seconds): files are paired by their path in the export. Same path and hash → identical;
//!    same path, other hash → modified; a path only in one build → added or removed, unless the same SNO sits
//!    at another path on the other side, which is a rename (flagged when only the letter case differs).
//! 2. **Fields** (background, cancellable, resumable): every modified or renamed-and-changed file pair is
//!    read from both export folders and diffed field by field ([`crate::fielddiff`]). Each pair is judged
//!    *real* (at least one change that isn't noise), *noise* (only format changes) or *same* (only ignored
//!    keys differ).
//!
//! Results are kept per pair of builds. When either index is updated, the file pass runs again and field
//! diffs of pairs whose two files are unchanged are kept.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Row as SqlRow, params};
use serde::Serialize;
use serde_json::Value;

use crate::fielddiff::{self, Diff, Kind, RULES_VERSION, Row};
use crate::noise::NoiseRules;
use crate::source::Source;
use crate::{graph, registry, schema, util};

/// Bump when the tables or the file pairing change; older compare databases are rebuilt.
pub const COMPARE_VERSION: i64 = 1;
/// Diff rows kept per file (all are counted).
pub const MAX_ROWS: usize = 1000;
/// File bytes (both sides) being diffed at once; a larger pair runs alone.
const BYTE_BUDGET: u64 = 768 * 1024 * 1024;
const COMMIT_EVERY: Duration = Duration::from_millis(1500);
const PROGRESS_EVERY: Duration = Duration::from_millis(150);
/// How often the field diff writes a progress line to the activity log.
const LINE_EVERY: Duration = Duration::from_millis(2000);

/// Audio and effect groups, judged like art (diffed, but left out of the "real changes" list).
pub(crate) const AUDIO_GROUPS: &[&str] = &["EffectGroup", "Sound", "SoundTable", "wWiseSoundBank"];

pub fn is_art(group: &str) -> bool {
    graph::ART_GROUPS.contains(&group) || AUDIO_GROUPS.contains(&group)
}

pub mod status {
    pub const IDENTICAL: i64 = 0;
    pub const MODIFIED: i64 = 1;
    pub const ADDED: i64 = 2;
    pub const REMOVED: i64 = 3;
    pub const RENAMED: i64 = 4;

    pub fn name(s: i64) -> &'static str {
        match s {
            MODIFIED => "modified",
            ADDED => "added",
            REMOVED => "removed",
            RENAMED => "renamed",
            _ => "identical",
        }
    }

    pub fn parse(s: &str) -> Option<i64> {
        Some(match s {
            "identical" => IDENTICAL,
            "modified" => MODIFIED,
            "added" => ADDED,
            "removed" => REMOVED,
            "renamed" => RENAMED,
            _ => return None,
        })
    }
}

pub mod flag {
    /// A rename that only changes the letter case of the path.
    pub const CASE_ONLY: i64 = 1;
    /// Same path, but the file's SNO changed.
    pub const SNO_CHANGED: i64 = 2;
    /// A rename whose content is byte-identical.
    pub const CONTENT_SAME: i64 = 4;
}

/// Field-diff state of a change.
pub mod diff_state {
    pub const PENDING: i64 = 0;
    pub const DONE: i64 = 1;
    pub const ERROR: i64 = 2;
    /// Nothing to diff (added, removed, or a rename with identical content).
    pub const NONE: i64 = 3;
}

pub mod verdict {
    pub const REAL: i64 = 1;
    pub const NOISE: i64 = 2;
    pub const SAME: i64 = 3;

    pub fn name(v: Option<i64>) -> Option<&'static str> {
        match v {
            Some(REAL) => Some("real"),
            Some(NOISE) => Some("noise"),
            Some(SAME) => Some("same"),
            _ => None,
        }
    }
}

const TABLES: &str = r#"
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS grp (id INTEGER PRIMARY KEY, name TEXT NOT NULL, art INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS change (
    id INTEGER PRIMARY KEY,
    status INTEGER NOT NULL,
    grp INTEGER NOT NULL,
    sno_a INTEGER, sno_b INTEGER,
    name TEXT NOT NULL,
    relpath_a TEXT, relpath_b TEXT,
    size_a INTEGER, size_b INTEGER,
    hash_a BLOB, hash_b BLOB,
    flags INTEGER NOT NULL DEFAULT 0,
    diff_state INTEGER NOT NULL DEFAULT 0,
    n_total INTEGER, n_noise INTEGER, truncated INTEGER,
    verdict INTEGER,
    error TEXT
);
CREATE INDEX IF NOT EXISTS change_grp ON change(grp, status);
CREATE INDEX IF NOT EXISTS change_a ON change(relpath_a);
CREATE INDEX IF NOT EXISTS change_b ON change(relpath_b);
CREATE INDEX IF NOT EXISTS change_sno_a ON change(sno_a);
CREATE INDEX IF NOT EXISTS change_sno_b ON change(sno_b);
CREATE INDEX IF NOT EXISTS change_state ON change(diff_state);
CREATE TABLE IF NOT EXISTS grp_count (grp INTEGER NOT NULL, status INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (grp, status)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS fpath (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS fdiff (
    change INTEGER NOT NULL, ord INTEGER NOT NULL,
    path INTEGER NOT NULL, kind INTEGER NOT NULL, old TEXT NOT NULL, new TEXT NOT NULL, noise TEXT,
    PRIMARY KEY (change, ord)
) WITHOUT ROWID;
"#;

/// Folder for compare databases.
pub fn compare_dir() -> Option<PathBuf> {
    crate::paths::app_data_dir().map(|d| d.join("compare"))
}

pub fn db_path(compare_dir: &Path, a: &str, b: &str) -> PathBuf {
    compare_dir.join(format!("{a}__{b}.sqlite"))
}

/// After build `id` was renamed: updates the build name each of its compares stores (shown by field searches).
/// Returns how many compares were updated. Build ids hold no `_`, so the `<a>__<b>` split is exact.
pub fn relabel(compare_dir: &Path, id: &str, label: &str) -> Result<usize> {
    let Ok(entries) = fs::read_dir(compare_dir) else {
        return Ok(0);
    };
    let mut updated = 0;
    for entry in entries.filter_map(|e| e.ok()) {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some((a, b)) = name
            .strip_suffix(".sqlite")
            .and_then(|s| s.split_once("__"))
        else {
            continue;
        };
        let key = match (a == id, b == id) {
            (true, false) => "a_label",
            (false, true) => "b_label",
            _ => continue,
        };
        let conn = Connection::open(entry.path())?;
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.execute("UPDATE meta SET value = ?2 WHERE key = ?1", [key, label])?;
        updated += 1;
    }
    Ok(updated)
}

pub(crate) fn open_write(path: &Path) -> Result<Connection> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    if path.exists() {
        let old = Connection::open(path)?;
        let version: Option<i64> = old
            .query_row(
                "SELECT value FROM meta WHERE key = 'compare_version'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
            .and_then(|v| v.parse().ok());
        drop(old);
        if version != Some(COMPARE_VERSION) {
            schema::remove_db_files(path)?;
        }
    }
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_URI
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .with_context(|| format!("opening {}", path.display()))?;
    conn.busy_timeout(Duration::from_secs(30))?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "temp_store", "MEMORY")?;
    conn.pragma_update(None, "cache_size", -131_072)?;
    conn.set_prepared_statement_cache_capacity(64);
    conn.execute_batch(TABLES)?;
    schema::set_meta(&conn, "compare_version", &COMPARE_VERSION.to_string())?;
    Ok(conn)
}

/// Opens a compare database for reading (after [`ensure`]).
pub fn open_read(path: &Path) -> Result<Connection> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .with_context(|| format!("opening {}", path.display()))?;
    conn.busy_timeout(Duration::from_secs(10))?;
    conn.set_prepared_statement_cache_capacity(64);
    Ok(conn)
}

/// Serialises file passes within the process (the app may ask for a summary and a list at the same time).
static ENSURE: Mutex<()> = Mutex::new(());

/// Runs the file pass if the compare database is missing or older than either index, and returns its path.
pub fn ensure(builds_dir: &Path, compare_dir: &Path, a: &str, b: &str) -> Result<PathBuf> {
    if a == b {
        bail!("pick two different builds to compare");
    }
    let ia = registry::info(builds_dir, a)?;
    let ib = registry::info(builds_dir, b)?;
    for info in [&ia, &ib] {
        if info.state != "ready" {
            bail!(
                "'{}' isn't ready to compare (it's {}); finish indexing it first",
                info.label,
                info.state
            );
        }
    }
    let path = db_path(compare_dir, &ia.id, &ib.id);
    let stamp = |i: &registry::BuildInfo| i.indexed_at.unwrap_or(0).to_string();
    let (stamp_a, stamp_b) = (stamp(&ia), stamp(&ib));
    let current = || -> bool {
        let Ok(conn) = open_read(&path) else {
            return false;
        };
        let meta = |k: &str| schema::get_meta(&conn, k).ok().flatten();
        meta("compare_version") == Some(COMPARE_VERSION.to_string())
            && meta("a_stamp") == Some(stamp_a.clone())
            && meta("b_stamp") == Some(stamp_b.clone())
    };
    if path.exists() && current() {
        return Ok(path);
    }
    let _guard = ENSURE.lock().unwrap_or_else(|e| e.into_inner());
    // Another caller may have finished the pass while this one waited.
    if path.exists() && current() {
        return Ok(path);
    }

    let started = Instant::now();
    log::info!(target: "compare", "pairing the files of '{}' and '{}'", ia.label, ib.label);
    let (files_a, files_b) = std::thread::scope(|scope| {
        let la = scope.spawn(|| load_side(&registry::db_path(builds_dir, &ia.id)));
        let lb = scope.spawn(|| load_side(&registry::db_path(builds_dir, &ib.id)));
        (
            la.join()
                .unwrap_or_else(|_| Err(anyhow::anyhow!("loading {} failed", ia.label))),
            lb.join()
                .unwrap_or_else(|_| Err(anyhow::anyhow!("loading {} failed", ib.label))),
        )
    });
    let (side_a, side_b) = (files_a?, files_b?);
    log::info!(
        target: "compare",
        "read both file lists: {} and {} files",
        util::count(side_a.files.len() as u64),
        util::count(side_b.files.len() as u64)
    );
    let pairing = pair(&side_a.files, &side_b.files);
    let by_status = |s: i64| pairing.changes.iter().filter(|c| c.status == s).count() as u64;
    log::info!(
        target: "compare",
        "paired by path and SNO: {} identical, {} modified, {} added, {} removed, {} renamed",
        util::count(pairing.identical.values().sum::<i64>().max(0) as u64),
        util::count(by_status(status::MODIFIED)),
        util::count(by_status(status::ADDED)),
        util::count(by_status(status::REMOVED)),
        util::count(by_status(status::RENAMED))
    );
    log::info!(target: "compare", "writing the compare database");

    let conn = open_write(&path)?;
    conn.execute_batch("BEGIN IMMEDIATE")?;
    let result = (|| -> Result<()> {
        store_pairing(&conn, &side_a, &side_b, &pairing)?;
        for (k, v) in [
            ("a", ia.id.as_str()),
            ("b", ib.id.as_str()),
            ("a_label", ia.label.as_str()),
            ("b_label", ib.label.as_str()),
            ("a_version", ia.version.as_deref().unwrap_or("")),
            ("b_version", ib.version.as_deref().unwrap_or("")),
            ("a_stamp", stamp_a.as_str()),
            ("b_stamp", stamp_b.as_str()),
        ] {
            schema::set_meta(&conn, k, v)?;
        }
        schema::set_meta(&conn, "compared_at", &util::now_unix().to_string())?;
        schema::set_meta(
            &conn,
            "file_pass_ms",
            &started.elapsed().as_millis().to_string(),
        )?;
        Ok(())
    })();
    match result {
        Ok(()) => conn.execute_batch("COMMIT")?,
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            return Err(e);
        }
    }
    log::info!(target: "compare", "file pass done in {}", util::elapsed(started.elapsed()));
    Ok(path)
}

/// A file as the pairing sees it.
struct FileKey {
    relpath: String,
    sno: i64,
    grp: i64,
    name: String,
    size: i64,
    hash: Vec<u8>,
}

struct SideFiles {
    /// Sorted by `relpath` (byte order, like SQLite's).
    files: Vec<FileKey>,
    groups: Vec<(i64, String)>,
}

fn load_side(db: &Path) -> Result<SideFiles> {
    let conn = schema::open_read(db)?;
    let mut files: Vec<FileKey> = conn
        .prepare("SELECT relpath, sno, grp, name, size, hash FROM file")?
        .query_map([], |r| {
            Ok(FileKey {
                relpath: r.get(0)?,
                sno: r.get(1)?,
                grp: r.get(2)?,
                name: r.get(3)?,
                size: r.get(4)?,
                hash: r.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    files.sort_unstable_by(|x, y| x.relpath.cmp(&y.relpath));
    let groups = conn
        .prepare("SELECT id, name FROM grp")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(SideFiles { files, groups })
}

/// One change found by the file pass (`a`/`b` index into the two sorted file lists).
struct Paired {
    status: i64,
    a: Option<usize>,
    b: Option<usize>,
    flags: i64,
}

struct Pairing {
    changes: Vec<Paired>,
    /// Identical files per group.
    identical: HashMap<i64, i64>,
}

/// Pairs two sorted file lists by path, then pairs leftovers with the same SNO as renames.
fn pair(a: &[FileKey], b: &[FileKey]) -> Pairing {
    let mut changes = Vec::new();
    let mut identical: HashMap<i64, i64> = HashMap::new();
    let (mut added, mut removed) = (Vec::new(), Vec::new());
    let (mut i, mut j) = (0, 0);
    while i < a.len() || j < b.len() {
        let order = match (a.get(i), b.get(j)) {
            (Some(x), Some(y)) => x.relpath.cmp(&y.relpath),
            (Some(_), None) => std::cmp::Ordering::Less,
            _ => std::cmp::Ordering::Greater,
        };
        match order {
            std::cmp::Ordering::Equal => {
                let (x, y) = (&a[i], &b[j]);
                if x.hash == y.hash {
                    *identical.entry(y.grp).or_default() += 1;
                } else {
                    changes.push(Paired {
                        status: status::MODIFIED,
                        a: Some(i),
                        b: Some(j),
                        flags: if x.sno != y.sno { flag::SNO_CHANGED } else { 0 },
                    });
                }
                i += 1;
                j += 1;
            }
            std::cmp::Ordering::Less => {
                removed.push(i);
                i += 1;
            }
            std::cmp::Ordering::Greater => {
                added.push(j);
                j += 1;
            }
        }
    }
    // Renames: an SNO that is the only leftover with that SNO on both sides.
    let count = |files: &[FileKey], idx: &[usize]| {
        let mut m: HashMap<i64, (usize, u32)> = HashMap::new();
        for &k in idx {
            let e = m.entry(files[k].sno).or_insert((k, 0));
            e.1 += 1;
        }
        m
    };
    let removed_by_sno = count(a, &removed);
    let added_by_sno = count(b, &added);
    let mut renamed_a = std::collections::HashSet::new();
    for &j in &added {
        let sno = b[j].sno;
        if let (Some(&(i, 1)), Some(&(_, 1))) = (removed_by_sno.get(&sno), added_by_sno.get(&sno)) {
            let (x, y) = (&a[i], &b[j]);
            let mut flags = 0;
            if x.relpath.to_lowercase() == y.relpath.to_lowercase() {
                flags |= flag::CASE_ONLY;
            }
            if x.hash == y.hash {
                flags |= flag::CONTENT_SAME;
            }
            changes.push(Paired {
                status: status::RENAMED,
                a: Some(i),
                b: Some(j),
                flags,
            });
            renamed_a.insert(i);
        } else {
            changes.push(Paired {
                status: status::ADDED,
                a: None,
                b: Some(j),
                flags: 0,
            });
        }
    }
    for &i in &removed {
        if !renamed_a.contains(&i) {
            changes.push(Paired {
                status: status::REMOVED,
                a: Some(i),
                b: None,
                flags: 0,
            });
        }
    }
    Pairing { changes, identical }
}

/// Merges a pairing into `change`, keeping the field diffs of pairs whose two files are unchanged.
fn store_pairing(conn: &Connection, a: &SideFiles, b: &SideFiles, pairing: &Pairing) -> Result<()> {
    conn.execute_batch(
        "DROP TABLE IF EXISTS temp.nc;
         CREATE TEMP TABLE nc (status INTEGER, grp INTEGER, sno_a INTEGER, sno_b INTEGER, name TEXT,
             relpath_a TEXT, relpath_b TEXT, size_a INTEGER, size_b INTEGER, hash_a BLOB, hash_b BLOB, flags INTEGER);",
    )?;
    {
        let mut ins =
            conn.prepare("INSERT INTO nc VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)")?;
        for c in &pairing.changes {
            let fa = c.a.map(|i| &a.files[i]);
            let fb = c.b.map(|j| &b.files[j]);
            let Some(main) = fb.or(fa) else { continue };
            ins.execute(params![
                c.status,
                main.grp,
                fa.map(|f| f.sno),
                fb.map(|f| f.sno),
                main.name,
                fa.map(|f| &f.relpath),
                fb.map(|f| &f.relpath),
                fa.map(|f| f.size),
                fb.map(|f| f.size),
                fa.map(|f| &f.hash),
                fb.map(|f| &f.hash),
                c.flags
            ])?;
        }
    }
    conn.execute_batch(
        r#"
        CREATE INDEX temp.nc_a ON nc(relpath_a);
        CREATE INDEX temp.nc_b ON nc(relpath_b);
        DELETE FROM fdiff WHERE change IN (
            SELECT c.id FROM change c WHERE NOT EXISTS (
                SELECT 1 FROM nc WHERE nc.status = c.status AND nc.relpath_a IS c.relpath_a
                  AND nc.relpath_b IS c.relpath_b AND nc.hash_a IS c.hash_a AND nc.hash_b IS c.hash_b));
        DELETE FROM change WHERE NOT EXISTS (
            SELECT 1 FROM nc WHERE nc.status = change.status AND nc.relpath_a IS change.relpath_a
              AND nc.relpath_b IS change.relpath_b AND nc.hash_a IS change.hash_a AND nc.hash_b IS change.hash_b);
        INSERT INTO change (status, grp, sno_a, sno_b, name, relpath_a, relpath_b, size_a, size_b, hash_a, hash_b,
                            flags, diff_state)
            SELECT status, grp, sno_a, sno_b, name, relpath_a, relpath_b, size_a, size_b, hash_a, hash_b, flags,
                   CASE WHEN status IN (1, 4) AND (flags & 4) = 0 THEN 0 ELSE 3 END
            FROM nc WHERE NOT EXISTS (
                SELECT 1 FROM change c WHERE nc.status = c.status AND nc.relpath_a IS c.relpath_a
                  AND nc.relpath_b IS c.relpath_b AND nc.hash_a IS c.hash_a AND nc.hash_b IS c.hash_b);
        DELETE FROM grp_count;
        INSERT INTO grp_count (grp, status, n) SELECT grp, status, count(*) FROM change GROUP BY grp, status;
        DELETE FROM grp;
        DROP TABLE temp.nc;
        "#,
    )?;
    let mut ins = conn.prepare("INSERT INTO grp_count (grp, status, n) VALUES (?1, 0, ?2)")?;
    for (grp, n) in &pairing.identical {
        ins.execute(params![grp, n])?;
    }
    let mut ins = conn.prepare("INSERT OR IGNORE INTO grp (id, name, art) VALUES (?1, ?2, ?3)")?;
    for (id, name) in b.groups.iter().chain(a.groups.iter()) {
        ins.execute(params![id, name, is_art(name)])?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------
// Field pass

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FieldPhase {
    Diffing,
    /// Comparing the markers of modified MarkerSets (after the field diff).
    Markers,
    Done,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldProgress {
    pub phase: FieldPhase,
    pub files_total: u64,
    pub files_done: u64,
    pub bytes_total: u64,
    pub bytes_done: u64,
    pub errors: u64,
    pub elapsed_ms: u64,
}

pub struct FieldRequest<'a> {
    pub db_path: &'a Path,
    pub a_root: &'a Source,
    pub b_root: &'a Source,
    pub threads: Option<usize>,
    /// The noise rules to judge changes with (usually [`crate::noise::active`]).
    pub rules: &'a NoiseRules,
}

struct Pending {
    id: i64,
    relpath_a: String,
    relpath_b: String,
    bytes: u64,
}

pub(crate) struct Budget {
    used: Mutex<u64>,
    freed: Condvar,
}

impl Budget {
    pub(crate) fn new() -> Budget {
        Budget {
            used: Mutex::new(0),
            freed: Condvar::new(),
        }
    }

    pub(crate) fn take(&self, n: u64) {
        let mut used = self.used.lock().unwrap_or_else(|e| e.into_inner());
        while *used > 0 && *used + n > BYTE_BUDGET {
            used = self.freed.wait(used).unwrap_or_else(|e| e.into_inner());
        }
        *used += n;
    }

    pub(crate) fn give(&self, n: u64) {
        let mut used = self.used.lock().unwrap_or_else(|e| e.into_inner());
        *used -= n;
        self.freed.notify_all();
    }
}

/// Reads and diffs one pair of files.
pub fn diff_files(
    a_root: &Source,
    b_root: &Source,
    relpath_a: &str,
    relpath_b: &str,
    rules: &NoiseRules,
) -> Result<Diff> {
    let read = |src: &Source, rel: &str| -> Result<Value> {
        let bytes = src.read(rel)?;
        serde_json::from_slice(&bytes).with_context(|| format!("parsing {rel}"))
    };
    let a = read(a_root, relpath_a)?;
    let b = read(b_root, relpath_b)?;
    Ok(fielddiff::diff(&a, &b, MAX_ROWS, rules))
}

/// Drops field diffs made with other rules.
fn reset_if_rules_changed(conn: &Connection, rules: &NoiseRules) -> Result<()> {
    let current = schema::get_meta(conn, "rules_version")?;
    if current.as_deref() != Some(rules.key()) {
        conn.execute_batch(
            "BEGIN;
             DELETE FROM fdiff;
             DELETE FROM fpath;
             UPDATE change SET diff_state = 0, n_total = NULL, n_noise = NULL, truncated = NULL,
                               verdict = NULL, error = NULL
               WHERE diff_state IN (1, 2);
             COMMIT;",
        )?;
        schema::set_meta(conn, "rules_version", rules.key())?;
    }
    Ok(())
}

struct Writer<'c> {
    conn: &'c Connection,
    paths: HashMap<String, i64>,
}

impl Writer<'_> {
    fn path_id(&mut self, path: &str) -> Result<i64> {
        if let Some(id) = self.paths.get(path) {
            return Ok(*id);
        }
        self.conn
            .prepare_cached("INSERT OR IGNORE INTO fpath(path) VALUES (?1)")?
            .execute([path])?;
        let id: i64 = self
            .conn
            .prepare_cached("SELECT id FROM fpath WHERE path = ?1")?
            .query_row([path], |r| r.get(0))?;
        self.paths.insert(path.to_owned(), id);
        Ok(id)
    }

    fn store(&mut self, id: i64, result: &Result<Diff, String>) -> Result<()> {
        self.conn
            .prepare_cached("DELETE FROM fdiff WHERE change = ?1")?
            .execute([id])?;
        match result {
            Ok(d) => {
                for (ord, row) in d.rows.iter().enumerate() {
                    let path = self.path_id(&row.path)?;
                    self.conn
                        .prepare_cached(
                            "INSERT INTO fdiff(change, ord, path, kind, old, new, noise) VALUES (?1,?2,?3,?4,?5,?6,?7)",
                        )?
                        .execute(params![id, ord as i64, path, row.kind.code(), row.old, row.new, row.noise])?;
                }
                let verdict = if d.total == 0 {
                    verdict::SAME
                } else if d.real() > 0 {
                    verdict::REAL
                } else {
                    verdict::NOISE
                };
                self.conn
                    .prepare_cached(
                        "UPDATE change SET diff_state = 1, n_total = ?2, n_noise = ?3, truncated = ?4, verdict = ?5,
                         error = NULL WHERE id = ?1",
                    )?
                    .execute(params![id, d.total as i64, d.noise as i64, d.truncated(), verdict])?;
            }
            Err(e) => {
                self.conn
                    .prepare_cached(
                        "UPDATE change SET diff_state = 2, verdict = NULL, error = ?2 WHERE id = ?1",
                    )?
                    .execute(params![id, e])?;
            }
        }
        Ok(())
    }
}

/// Diffs every pending modified pair. Stops early (keeping what's done) when `cancel` is set.
pub fn run_fields(
    req: &FieldRequest,
    cancel: &AtomicBool,
    report: &(dyn Fn(&FieldProgress) + Sync),
) -> Result<FieldProgress> {
    let started = Instant::now();
    let conn = open_write(req.db_path)?;
    reset_if_rules_changed(&conn, req.rules)?;
    let mut todo: Vec<Pending> = conn
        .prepare(
            "SELECT id, relpath_a, relpath_b, coalesce(size_a, 0) + coalesce(size_b, 0) FROM change
             WHERE diff_state = 0 AND relpath_a IS NOT NULL AND relpath_b IS NOT NULL",
        )?
        .query_map([], |r| {
            Ok(Pending {
                id: r.get(0)?,
                relpath_a: r.get(1)?,
                relpath_b: r.get(2)?,
                bytes: r.get::<_, i64>(3)? as u64,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    // Largest first, so a big file doesn't hold up the end of the run.
    todo.sort_by_key(|p| std::cmp::Reverse(p.bytes));
    let mut progress = FieldProgress {
        phase: FieldPhase::Diffing,
        files_total: todo.len() as u64,
        files_done: 0,
        bytes_total: todo.iter().map(|p| p.bytes).sum(),
        bytes_done: 0,
        errors: 0,
        elapsed_ms: 0,
    };
    report(&progress);
    if progress.files_total > 0 {
        log::info!(
            target: "compare",
            "field diff: {} modified files to compare ({})",
            util::count(progress.files_total),
            util::bytes(progress.bytes_total)
        );
    }

    let threads = req
        .threads
        .unwrap_or_else(|| std::thread::available_parallelism().map_or(4, |n| n.get()))
        .max(1);
    let next = AtomicUsize::new(0);
    let budget = Budget::new();
    let (tx, rx) = crossbeam_channel::bounded::<(usize, Result<Diff, String>)>(256);
    let mut writer = Writer {
        conn: &conn,
        paths: HashMap::new(),
    };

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
                    let Some(p) = todo.get(i) else { break };
                    budget.take(p.bytes);
                    let result = diff_files(
                        req.a_root,
                        req.b_root,
                        &p.relpath_a,
                        &p.relpath_b,
                        req.rules,
                    )
                    .map_err(|e| format!("{e:#}"));
                    budget.give(p.bytes);
                    if tx.send((i, result)).is_err() {
                        break;
                    }
                }
            });
        }
        drop(tx);

        let mut last_commit = Instant::now();
        let mut last_report = Instant::now();
        let mut last_line = Instant::now();
        conn.execute_batch("BEGIN")?;
        for (i, result) in rx {
            let p = &todo[i];
            writer.store(p.id, &result)?;
            progress.files_done += 1;
            progress.bytes_done += p.bytes;
            if result.is_err() {
                progress.errors += 1;
            }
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
                    "field diff: {} / {} files · {}",
                    util::count(progress.files_done),
                    util::count(progress.files_total),
                    p.relpath_b
                );
                last_line = Instant::now();
            }
        }
        conn.execute_batch("COMMIT")?;
        Ok(())
    });
    if let Err(e) = outcome {
        let _ = conn.execute_batch("ROLLBACK");
        return Err(e);
    }
    progress.phase = if progress.files_done < progress.files_total {
        FieldPhase::Cancelled
    } else {
        FieldPhase::Done
    };
    progress.elapsed_ms = started.elapsed().as_millis() as u64;
    if progress.files_total > 0 {
        log::info!(
            target: "compare",
            "field diff {} after {}: {} / {} files, {} errors",
            if progress.phase == FieldPhase::Done { "done" } else { "stopped" },
            util::elapsed(started.elapsed()),
            util::count(progress.files_done),
            util::count(progress.files_total),
            util::count(progress.errors)
        );
    }
    schema::set_meta(&conn, "fields_at", &util::now_unix().to_string())?;
    report(&progress);
    Ok(progress)
}

// ---------------------------------------------------------------------------------------------------------
// Queries

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Side {
    pub id: String,
    pub label: String,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub identical: i64,
    pub modified: i64,
    pub added: i64,
    pub removed: i64,
    pub renamed: i64,
    /// Field-diff verdicts of modified and renamed files.
    pub real: i64,
    pub noise: i64,
    pub same: i64,
    pub pending: i64,
    pub errors: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupDelta {
    pub grp: i64,
    pub group: String,
    /// Art and audio groups: diffed, but left out of the real-change list by default.
    pub art: bool,
    #[serde(flatten)]
    pub counts: Counts,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub a: Side,
    pub b: Side,
    pub compared_at: Option<i64>,
    pub file_pass_ms: Option<i64>,
    pub rules_version: i64,
    /// Field diffs were made with older rules and will be redone on the next run.
    pub rules_outdated: bool,
    /// Modified marker sets whose markers haven't been compared yet.
    pub markers_pending: i64,
    pub totals: Counts,
    pub groups: Vec<GroupDelta>,
}

pub fn summary(conn: &Connection, rules: &NoiseRules) -> Result<Summary> {
    let meta = |k: &str| schema::get_meta(conn, k).ok().flatten();
    let side = |p: &str| Side {
        id: meta(p).unwrap_or_default(),
        label: meta(&format!("{p}_label")).unwrap_or_default(),
        version: meta(&format!("{p}_version")).filter(|v| !v.is_empty()),
    };
    let rules_outdated = meta("rules_version").is_some_and(|v| v != rules.key());
    let mut groups: HashMap<i64, GroupDelta> = HashMap::new();
    let names: HashMap<i64, (String, bool)> = conn
        .prepare("SELECT id, name, art FROM grp")?
        .query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?))))?
        .collect::<rusqlite::Result<_>>()?;
    fn entry<'g>(
        groups: &'g mut HashMap<i64, GroupDelta>,
        names: &HashMap<i64, (String, bool)>,
        grp: i64,
    ) -> &'g mut Counts {
        &mut groups
            .entry(grp)
            .or_insert_with(|| {
                let (group, art) = names
                    .get(&grp)
                    .cloned()
                    .unwrap_or_else(|| (format!("#{grp}"), false));
                GroupDelta {
                    grp,
                    group,
                    art,
                    counts: Counts::default(),
                }
            })
            .counts
    }
    let mut stmt = conn.prepare("SELECT grp, status, n FROM grp_count")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let (grp, st, n): (i64, i64, i64) = (r.get(0)?, r.get(1)?, r.get(2)?);
        let c = entry(&mut groups, &names, grp);
        match st {
            status::IDENTICAL => c.identical += n,
            status::MODIFIED => c.modified += n,
            status::ADDED => c.added += n,
            status::REMOVED => c.removed += n,
            status::RENAMED => c.renamed += n,
            _ => {}
        }
    }
    let mut stmt = conn.prepare(
        "SELECT grp, diff_state, verdict, count(*) FROM change WHERE diff_state <> 3 GROUP BY grp, diff_state, verdict",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let (grp, state, v, n): (i64, i64, Option<i64>, i64) =
            (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?);
        let c = entry(&mut groups, &names, grp);
        match (state, v) {
            (diff_state::PENDING, _) => c.pending += n,
            (diff_state::ERROR, _) => c.errors += n,
            (_, Some(verdict::REAL)) => c.real += n,
            (_, Some(verdict::NOISE)) => c.noise += n,
            (_, Some(verdict::SAME)) => c.same += n,
            _ => {}
        }
    }
    let mut groups: Vec<GroupDelta> = groups.into_values().collect();
    groups.sort_by_key(|x| x.group.to_lowercase());
    let mut totals = Counts::default();
    for g in &groups {
        let (t, c) = (&mut totals, &g.counts);
        t.identical += c.identical;
        t.modified += c.modified;
        t.added += c.added;
        t.removed += c.removed;
        t.renamed += c.renamed;
        t.real += c.real;
        t.noise += c.noise;
        t.same += c.same;
        t.pending += c.pending;
        t.errors += c.errors;
    }
    Ok(Summary {
        a: side("a"),
        b: side("b"),
        compared_at: meta("compared_at").and_then(|v| v.parse().ok()),
        file_pass_ms: meta("file_pass_ms").and_then(|v| v.parse().ok()),
        rules_version: RULES_VERSION,
        rules_outdated,
        markers_pending: crate::markerdiff::pending(conn)?,
        totals,
        groups,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub id: i64,
    pub status: &'static str,
    pub group: String,
    pub art: bool,
    pub name: String,
    pub sno_a: Option<i64>,
    pub sno_b: Option<i64>,
    pub relpath_a: Option<String>,
    pub relpath_b: Option<String>,
    pub size_a: Option<i64>,
    pub size_b: Option<i64>,
    pub case_only: bool,
    pub sno_changed: bool,
    pub content_same: bool,
    /// `pending`, `done`, `error` or `none` (nothing to diff).
    pub diff_state: &'static str,
    pub verdict: Option<&'static str>,
    pub n_total: Option<i64>,
    pub n_noise: Option<i64>,
    pub truncated: bool,
    pub error: Option<String>,
}

const CHANGE_COLS: &str = "c.id, c.status, g.name, g.art, c.name, c.sno_a, c.sno_b, c.relpath_a, c.relpath_b,
    c.size_a, c.size_b, c.flags, c.diff_state, c.verdict, c.n_total, c.n_noise, c.truncated, c.error";

fn change_of(r: &SqlRow) -> rusqlite::Result<Change> {
    let flags: i64 = r.get(11)?;
    Ok(Change {
        id: r.get(0)?,
        status: status::name(r.get(1)?),
        group: r.get(2)?,
        art: r.get(3)?,
        name: r.get(4)?,
        sno_a: r.get(5)?,
        sno_b: r.get(6)?,
        relpath_a: r.get(7)?,
        relpath_b: r.get(8)?,
        size_a: r.get(9)?,
        size_b: r.get(10)?,
        case_only: flags & flag::CASE_ONLY != 0,
        sno_changed: flags & flag::SNO_CHANGED != 0,
        content_same: flags & flag::CONTENT_SAME != 0,
        diff_state: match r.get::<_, i64>(12)? {
            diff_state::PENDING => "pending",
            diff_state::DONE => "done",
            diff_state::ERROR => "error",
            _ => "none",
        },
        verdict: verdict::name(r.get(13)?),
        n_total: r.get(14)?,
        n_noise: r.get(15)?,
        truncated: r.get::<_, Option<bool>>(16)?.unwrap_or(false),
        error: r.get(17)?,
    })
}

/// What to list.
#[derive(Debug, Clone, Default)]
pub struct Filter {
    /// `added`, `removed`, `modified` or `renamed`; `None` for all.
    pub status: Option<i64>,
    /// `real`, `noise` (noise or same), or `pending`; `None` for any.
    pub verdict: Option<String>,
    pub group: Option<String>,
    /// Substring of the file name (case-insensitive).
    pub text: Option<String>,
    /// Include art and audio groups (always included when a group is given).
    pub art: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangePage {
    pub total: i64,
    pub offset: i64,
    pub rows: Vec<Change>,
}

pub fn changes(conn: &Connection, f: &Filter, offset: i64, limit: i64) -> Result<ChangePage> {
    let mut wh = vec!["1 = 1".to_owned()];
    let mut args: Vec<rusqlite::types::Value> = Vec::new();
    if let Some(s) = f.status {
        args.push(s.into());
        wh.push(format!("c.status = ?{}", args.len()));
    }
    match f.verdict.as_deref() {
        Some("real") => wh.push(format!("c.verdict = {}", verdict::REAL)),
        Some("noise") => wh.push(format!(
            "c.verdict IN ({}, {})",
            verdict::NOISE,
            verdict::SAME
        )),
        Some("pending") => wh.push(format!("c.diff_state = {}", diff_state::PENDING)),
        Some("error") => wh.push(format!("c.diff_state = {}", diff_state::ERROR)),
        Some(other) => {
            bail!("unknown verdict filter '{other}' (use real, noise, pending or error)")
        }
        None => {}
    }
    if let Some(g) = &f.group {
        args.push(g.clone().into());
        wh.push(format!("g.name = ?{} COLLATE NOCASE", args.len()));
    } else if !f.art {
        wh.push("g.art = 0".into());
    }
    if let Some(t) = f.text.as_deref().filter(|t| !t.trim().is_empty()) {
        let escaped = t
            .trim()
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        args.push(format!("%{escaped}%").into());
        wh.push(format!("c.name LIKE ?{} ESCAPE '\\'", args.len()));
    }
    let wh = wh.join(" AND ");
    let total: i64 = conn.query_row(
        &format!("SELECT count(*) FROM change c JOIN grp g ON g.id = c.grp WHERE {wh}"),
        rusqlite::params_from_iter(args.iter()),
        |r| r.get(0),
    )?;
    let mut all = args.clone();
    all.push(limit.into());
    all.push(offset.into());
    let n = all.len();
    let rows = conn
        .prepare(&format!(
            "SELECT {CHANGE_COLS} FROM change c JOIN grp g ON g.id = c.grp WHERE {wh}
             ORDER BY g.name COLLATE NOCASE, c.name COLLATE NOCASE LIMIT ?{} OFFSET ?{}",
            n - 1,
            n
        ))?
        .query_map(rusqlite::params_from_iter(all.iter()), change_of)?
        .collect::<rusqlite::Result<_>>()?;
    Ok(ChangePage {
        total,
        offset,
        rows,
    })
}

pub fn change(conn: &Connection, id: i64) -> Result<Option<Change>> {
    Ok(conn
        .query_row(
            &format!(
                "SELECT {CHANGE_COLS} FROM change c JOIN grp g ON g.id = c.grp WHERE c.id = ?1"
            ),
            [id],
            change_of,
        )
        .optional()?)
}

/// The change recorded for a file, found by its SNO in either build.
pub fn change_for_sno(conn: &Connection, sno: i64) -> Result<Option<Change>> {
    Ok(conn
        .query_row(
            &format!(
                "SELECT {CHANGE_COLS} FROM change c JOIN grp g ON g.id = c.grp
                 WHERE c.sno_b = ?1 OR c.sno_a = ?1 ORDER BY c.sno_b = ?1 DESC LIMIT 1"
            ),
            [sno],
            change_of,
        )
        .optional()?)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub change: Change,
    pub rows: Vec<Row>,
}

/// The stored diff rows of a change.
pub fn file_diff(conn: &Connection, id: i64) -> Result<Option<FileDiff>> {
    let Some(change) = change(conn, id)? else {
        return Ok(None);
    };
    let rows = conn
        .prepare_cached(
            "SELECT p.path, d.kind, d.old, d.new, d.noise FROM fdiff d JOIN fpath p ON p.id = d.path
             WHERE d.change = ?1 ORDER BY d.ord",
        )?
        .query_map([id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .map(|(path, kind, old, new, noise)| Row {
            path,
            kind: Kind::from_code(kind),
            old,
            new,
            noise,
        })
        .collect();
    Ok(Some(FileDiff { change, rows }))
}

/// Diffs one change now (if it's still pending) and stores the result.
pub fn diff_now(
    db_path: &Path,
    a_root: &Source,
    b_root: &Source,
    id: i64,
    rules: &NoiseRules,
) -> Result<Option<FileDiff>> {
    let conn = open_write(db_path)?;
    reset_if_rules_changed(&conn, rules)?;
    let Some(c) = change(&conn, id)? else {
        return Ok(None);
    };
    if c.diff_state == "pending"
        && let (Some(ra), Some(rb)) = (&c.relpath_a, &c.relpath_b)
    {
        let result = diff_files(a_root, b_root, ra, rb, rules).map_err(|e| format!("{e:#}"));
        let mut writer = Writer {
            conn: &conn,
            paths: HashMap::new(),
        };
        conn.execute_batch("BEGIN")?;
        writer.store(id, &result)?;
        conn.execute_batch("COMMIT")?;
    }
    file_diff(&conn, id)
}

// ---------------------------------------------------------------------------------------------------------
// StringList text, label by label

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabelChange {
    pub label: String,
    /// `None` when the label is new.
    pub old: Option<String>,
    /// `None` when the label was removed.
    pub new: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StringDiff {
    pub unchanged: usize,
    pub changes: Vec<LabelChange>,
}

fn labels(conn: &Connection, sno: Option<i64>) -> Result<Vec<(String, String)>> {
    let Some(sno) = sno else {
        return Ok(Vec::new());
    };
    Ok(conn
        .prepare_cached(
            "SELECT l.label, l.text FROM label l JOIN file f ON f.id = l.file WHERE f.sno = ?1 ORDER BY l.id",
        )?
        .query_map([sno], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

/// Compares the StringList rows of a file in build A (`sno_a`) and build B (`sno_b`), label by label, in
/// B's order with removed labels after.
pub fn string_diff(
    a: &Connection,
    b: &Connection,
    sno_a: Option<i64>,
    sno_b: Option<i64>,
) -> Result<StringDiff> {
    let old = labels(a, sno_a)?;
    let new = labels(b, sno_b)?;
    let old_map: HashMap<&str, &str> = old.iter().map(|(l, t)| (l.as_str(), t.as_str())).collect();
    let new_map: HashMap<&str, &str> = new.iter().map(|(l, t)| (l.as_str(), t.as_str())).collect();
    let mut out = StringDiff {
        unchanged: 0,
        changes: Vec::new(),
    };
    for (label, text) in &new {
        match old_map.get(label.as_str()) {
            Some(prev) if *prev == text => out.unchanged += 1,
            prev => out.changes.push(LabelChange {
                label: label.clone(),
                old: prev.map(|p| (*p).to_owned()),
                new: Some(text.clone()),
            }),
        }
    }
    for (label, text) in &old {
        if !new_map.contains_key(label.as_str()) {
            out.changes.push(LabelChange {
                label: label.clone(),
                old: Some(text.clone()),
                new: None,
            });
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {

    #[test]
    fn relabel_updates_the_renamed_side_only() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        for (a, b) in [("one", "two"), ("two", "three"), ("three", "one")] {
            let conn = Connection::open(db_path(dir, a, b)).unwrap();
            conn.execute_batch("CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)")
                .unwrap();
            for (k, v) in [("a_label", a), ("b_label", b)] {
                conn.execute("INSERT INTO meta VALUES (?1, ?2)", [k, v])
                    .unwrap();
            }
        }
        assert_eq!(relabel(dir, "one", "First __synthetic__").unwrap(), 2);
        let labels = |a: &str, b: &str| -> (String, String) {
            let conn = Connection::open(db_path(dir, a, b)).unwrap();
            let get = |k: &str| {
                conn.query_row("SELECT value FROM meta WHERE key = ?1", [k], |r| r.get(0))
                    .unwrap()
            };
            (get("a_label"), get("b_label"))
        };
        assert_eq!(
            labels("one", "two"),
            ("First __synthetic__".into(), "two".into())
        );
        assert_eq!(labels("two", "three"), ("two".into(), "three".into()));
        assert_eq!(
            labels("three", "one"),
            ("three".into(), "First __synthetic__".into())
        );
        assert_eq!(relabel(&dir.join("missing"), "one", "x").unwrap(), 0);
    }

    use super::*;

    fn key(relpath: &str, sno: i64, hash: u8) -> FileKey {
        FileKey {
            relpath: relpath.into(),
            sno,
            grp: 1,
            name: relpath.into(),
            size: 1,
            hash: vec![hash; 16],
        }
    }

    #[test]
    fn pairs_by_path_then_sno() {
        let mut a = vec![
            key("g/Same", 1, 1),
            key("g/Edited", 2, 1),
            key("g/OldName", 3, 1),
            key("g/lower", 4, 1),
            key("g/Gone", 5, 1),
            key("g/Reused", 6, 1),
            key("g/DupA", 8, 1),
            key("g/DupB", 8, 1),
        ];
        let mut b = vec![
            key("g/Same", 1, 1),
            key("g/Edited", 2, 2),
            key("g/NewName", 3, 1),
            key("g/LOWER", 4, 2),
            key("g/Fresh", 7, 1),
            key("g/Reused", 60, 2),
            key("g/DupC", 8, 1),
        ];
        a.sort_by(|x, y| x.relpath.cmp(&y.relpath));
        b.sort_by(|x, y| x.relpath.cmp(&y.relpath));
        let p = pair(&a, &b);
        assert_eq!(p.identical.get(&1), Some(&1));
        let mut got: Vec<(i64, Option<&str>, Option<&str>, i64)> = p
            .changes
            .iter()
            .map(|c| {
                (
                    c.status,
                    c.a.map(|i| a[i].relpath.as_str()),
                    c.b.map(|j| b[j].relpath.as_str()),
                    c.flags,
                )
            })
            .collect();
        got.sort();
        use status::*;
        assert_eq!(
            got,
            vec![
                (MODIFIED, Some("g/Edited"), Some("g/Edited"), 0),
                (
                    MODIFIED,
                    Some("g/Reused"),
                    Some("g/Reused"),
                    flag::SNO_CHANGED
                ),
                (ADDED, None, Some("g/DupC"), 0),
                (ADDED, None, Some("g/Fresh"), 0),
                (REMOVED, Some("g/DupA"), None, 0),
                (REMOVED, Some("g/DupB"), None, 0),
                (REMOVED, Some("g/Gone"), None, 0),
                (
                    RENAMED,
                    Some("g/OldName"),
                    Some("g/NewName"),
                    flag::CONTENT_SAME
                ),
                (RENAMED, Some("g/lower"), Some("g/LOWER"), flag::CASE_ONLY),
            ]
        );
    }

    #[test]
    fn art_groups() {
        assert!(is_art("Texture"));
        assert!(is_art("wWiseSoundBank"));
        assert!(!is_art("Quest"));
    }
}
