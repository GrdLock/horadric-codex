//! A build's compressed copy ("snapshot"): every export file the index knows plus the helper files, packed with
//! zstd into the app data folder, so the build stays readable after its folder is gone or replaced by a newer
//! export.
//!
//! `builds/<id>/snapshot.pack` is a header followed by one zstd frame per file (a dictionary trained per group
//! folder makes the many small files compress well); `builds/<id>/snapshot.sqlite` lists the frames. Making one
//! is a resumable job: frames are appended in chunks and listed once a chunk is on disk, and a later run picks up
//! where the last one stopped, reading only files that are new or whose size or timestamp changed.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use rayon::prelude::*;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use zstd::dict::{DecoderDictionary, EncoderDictionary};

use crate::util::{self, mtime_nanos, now_unix};
use crate::{layout, logic, registry, schema};

pub const PACK_FILE: &str = "snapshot.pack";
pub const DB_FILE: &str = "snapshot.sqlite";
/// Where the snapshot keeps the build's `attributeList*.json` (it sits next to the export folder, not in it).
pub const ATTRIBUTES: &str = "_hc/attributeList.json";

const MAGIC: &[u8; 8] = b"HCSNAP01";
/// Bump when the pack or list format changes; older snapshots are then made again from scratch.
const VERSION: &str = "1";
const LEVEL: i32 = 7;
const DICT_BYTES: usize = 112 * 1024;
/// Folders with fewer files get no dictionary (too few samples to train one).
const DICT_MIN_FILES: usize = 20;
const SAMPLE_FILES: usize = 1000;
const SAMPLE_BYTES: u64 = 8 << 20;
const SAMPLE_MAX_FILE: u64 = 1 << 20;
/// Helper files larger than this stay out (none of the known ones is).
const HELPER_MAX: u64 = 64 << 20;
const CHUNK_FILES: usize = 2000;
const CHUNK_BYTES: u64 = 96 << 20;
const PROGRESS_EVERY: Duration = Duration::from_millis(250);
const LINE_EVERY: Duration = Duration::from_secs(2);

const TABLES: &str = "
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS dict(id INTEGER PRIMARY KEY, folder TEXT NOT NULL UNIQUE, data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS entry(
    relpath TEXT PRIMARY KEY,
    dict INTEGER NOT NULL,
    off INTEGER NOT NULL,
    len INTEGER NOT NULL,
    size INTEGER NOT NULL,
    mtime INTEGER NOT NULL
) WITHOUT ROWID;
";

/// What Home shows about a build's snapshot.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotInfo {
    /// `ready`, `partial` (some files couldn't be read) or `writing` (unfinished; run again to resume).
    pub state: String,
    pub files: u64,
    /// Size of the files it holds.
    pub bytes: u64,
    /// Size on disk (pack and list).
    pub disk_bytes: u64,
    pub made_at: Option<i64>,
    /// Holds exactly the files the index was made from, so reads go to it first.
    pub current: bool,
}

/// One packed file.
#[derive(Debug, Clone, Copy)]
pub struct Entry {
    pub size: u64,
    pub mtime: i64,
    dict: i64,
    off: u64,
    len: u64,
}

fn file_len(p: &Path) -> u64 {
    fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

fn with_suffix(p: &Path, suffix: &str) -> PathBuf {
    let mut s = p.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

fn get_meta(conn: &Connection, key: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0))
        .optional()?)
}

fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO meta(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

/// The snapshot's state without opening the pack (None when the build has none).
pub fn info(build_dir: &Path, indexed_at: Option<i64>) -> Option<SnapshotInfo> {
    let db = build_dir.join(DB_FILE);
    if !db.is_file() {
        return None;
    }
    let conn = schema::open_read(&db).ok()?;
    let meta = |k: &str| get_meta(&conn, k).ok().flatten();
    let num = |k: &str| meta(k).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    let state = meta("state").unwrap_or_else(|| "writing".into());
    let stamp = meta("index_stamp").and_then(|v| v.parse::<i64>().ok());
    Some(SnapshotInfo {
        current: state == "ready" && stamp.is_some() && stamp == indexed_at,
        state,
        files: num("files"),
        bytes: num("bytes"),
        disk_bytes: file_len(&build_dir.join(PACK_FILE))
            + file_len(&db)
            + file_len(&with_suffix(&db, "-wal")),
        made_at: meta("made_at").and_then(|v| v.parse().ok()),
    })
}

/// An open snapshot, shared by every reader of the build.
pub struct Snapshot {
    /// The build's folder in the app data folder.
    pub dir: PathBuf,
    conn: Mutex<Connection>,
    pack: File,
    dicts: Mutex<HashMap<i64, Arc<DecoderDictionary<'static>>>>,
    /// The export folder it was made from.
    pub root: PathBuf,
    /// Sections that hold a `meta` folder, `base` first.
    pub sections: Vec<String>,
    pub build_version: Option<String>,
    pub state: String,
    pub index_stamp: Option<i64>,
}

fn cache() -> &'static Mutex<HashMap<PathBuf, Arc<Snapshot>>> {
    static OPEN: OnceLock<Mutex<HashMap<PathBuf, Arc<Snapshot>>>> = OnceLock::new();
    OPEN.get_or_init(Default::default)
}

/// Forgets the cached copy so the next `open` sees a snapshot that was just written or removed.
pub fn evict(build_dir: &Path) {
    if let Ok(mut map) = cache().lock() {
        map.remove(build_dir);
    }
}

impl Snapshot {
    /// The build's snapshot (cached), or None when it has none.
    pub fn open(build_dir: &Path) -> Result<Option<Arc<Snapshot>>> {
        if let Ok(map) = cache().lock()
            && let Some(s) = map.get(build_dir)
        {
            return Ok(Some(s.clone()));
        }
        let db = build_dir.join(DB_FILE);
        let pack_path = build_dir.join(PACK_FILE);
        if !db.is_file() || !pack_path.is_file() {
            return Ok(None);
        }
        let conn = schema::open_read(&db)?;
        if get_meta(&conn, "version")?.as_deref() != Some(VERSION) {
            return Ok(None);
        }
        let mut pack =
            File::open(&pack_path).with_context(|| format!("opening {}", pack_path.display()))?;
        let mut magic = [0u8; 8];
        pack.read_exact(&mut magic)
            .with_context(|| format!("reading {}", pack_path.display()))?;
        if &magic != MAGIC {
            bail!("{} isn't a snapshot pack", pack_path.display());
        }
        let meta = |k: &str| get_meta(&conn, k).ok().flatten();
        let snap = Arc::new(Snapshot {
            dir: build_dir.to_path_buf(),
            root: PathBuf::from(meta("root").unwrap_or_default()),
            sections: meta("sections")
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default(),
            build_version: meta("build_version").filter(|v| !v.is_empty()),
            state: meta("state").unwrap_or_else(|| "writing".into()),
            index_stamp: meta("index_stamp").and_then(|v| v.parse().ok()),
            conn: Mutex::new(conn),
            pack,
            dicts: Mutex::new(HashMap::new()),
        });
        if let Ok(mut map) = cache().lock() {
            map.insert(build_dir.to_path_buf(), snap.clone());
        }
        Ok(Some(snap))
    }

    /// Holds exactly what the index was made from.
    pub fn is_current(&self, indexed_at: Option<i64>) -> bool {
        self.state == "ready" && self.index_stamp.is_some() && self.index_stamp == indexed_at
    }

    pub fn entry(&self, relpath: &str) -> Result<Option<Entry>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow!("snapshot lock poisoned"))?;
        Ok(conn
            .prepare_cached("SELECT dict, off, len, size, mtime FROM entry WHERE relpath = ?1")?
            .query_row([relpath], |r| {
                Ok(Entry {
                    dict: r.get(0)?,
                    off: r.get::<_, i64>(1)? as u64,
                    len: r.get::<_, i64>(2)? as u64,
                    size: r.get::<_, i64>(3)? as u64,
                    mtime: r.get(4)?,
                })
            })
            .optional()?)
    }

    /// A file's bytes, or None when the snapshot doesn't hold it.
    pub fn read(&self, relpath: &str) -> Result<Option<Vec<u8>>> {
        match self.entry(relpath)? {
            Some(e) => self
                .read_entry(&e)
                .with_context(|| format!("reading {relpath} from the snapshot"))
                .map(Some),
            None => Ok(None),
        }
    }

    pub fn read_entry(&self, e: &Entry) -> Result<Vec<u8>> {
        if e.size == 0 {
            return Ok(Vec::new());
        }
        let mut frame = vec![0u8; e.len as usize];
        read_at(&self.pack, e.off, &mut frame)?;
        let dict = self.dict(e.dict)?;
        let mut d = match &dict {
            Some(dict) => zstd::bulk::Decompressor::with_prepared_dictionary(dict)?,
            None => zstd::bulk::Decompressor::new()?,
        };
        let bytes = d.decompress(&frame, e.size as usize)?;
        if bytes.len() as u64 != e.size {
            bail!("the packed copy is damaged (size differs)");
        }
        Ok(bytes)
    }

    fn dict(&self, id: i64) -> Result<Option<Arc<DecoderDictionary<'static>>>> {
        if id == 0 {
            return Ok(None);
        }
        if let Some(d) = self.dicts.lock().ok().and_then(|m| m.get(&id).cloned()) {
            return Ok(Some(d));
        }
        let data: Vec<u8> = {
            let conn = self
                .conn
                .lock()
                .map_err(|_| anyhow!("snapshot lock poisoned"))?;
            conn.prepare_cached("SELECT data FROM dict WHERE id = ?1")?
                .query_row([id], |r| r.get(0))?
        };
        let dict = Arc::new(DecoderDictionary::copy(&data));
        if let Ok(mut m) = self.dicts.lock() {
            m.insert(id, dict.clone());
        }
        Ok(Some(dict))
    }

    /// Every packed export file (`<section>/meta/<Group>/<file>.json`) with its size and timestamp, by path.
    pub fn meta_files(&self) -> Result<Vec<(String, u64, i64)>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow!("snapshot lock poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT relpath, size, mtime FROM entry WHERE relpath LIKE '%/meta/%' ORDER BY relpath",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)? as u64,
                r.get::<_, i64>(2)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (rel, size, mtime) = row?;
            if rel.split('/').count() == 4 && rel.ends_with(".json") {
                out.push((rel, size, mtime));
            }
        }
        Ok(out)
    }
}

fn read_at(file: &File, mut off: u64, buf: &mut [u8]) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileExt;
        let mut done = 0;
        while done < buf.len() {
            let n = file.seek_read(&mut buf[done..], off)?;
            if n == 0 {
                return Err(std::io::ErrorKind::UnexpectedEof.into());
            }
            done += n;
            off += n as u64;
        }
        Ok(())
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileExt;
        file.read_exact_at(buf, off)
    }
}

/// Deletes a build's snapshot (never the export folder).
pub fn remove(build_dir: &Path) -> Result<()> {
    evict(build_dir);
    let db = build_dir.join(DB_FILE);
    for p in [
        build_dir.join(PACK_FILE),
        with_suffix(&db, "-wal"),
        with_suffix(&db, "-shm"),
        db,
    ] {
        // A read that was already under way may hold the files for a moment.
        let mut tries = 0;
        loop {
            match fs::remove_file(&p) {
                Ok(()) => break,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                Err(e) if e.raw_os_error() == Some(32) && tries < 20 => {
                    tries += 1;
                    std::thread::sleep(Duration::from_millis(100));
                }
                Err(e) => return Err(e).with_context(|| format!("removing {}", p.display())),
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Listing,
    Packing,
    Done,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub phase: Phase,
    pub files_total: u64,
    pub files_done: u64,
    pub bytes_total: u64,
    pub bytes_done: u64,
    /// Size of the pack so far.
    pub pack_bytes: u64,
    pub errors: u64,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub state: String,
    pub files: u64,
    pub bytes: u64,
    pub pack_bytes: u64,
    /// Files read this run (new or changed).
    pub read: u64,
    pub removed: u64,
    pub errors: u64,
    /// Files whose size or timestamp in the folder differ from what the index read.
    pub changed_since_index: u64,
    pub elapsed_ms: u64,
}

/// A file the snapshot should hold.
struct Want {
    relpath: String,
    size: u64,
    mtime: i64,
    /// Listed by the index (as opposed to a helper file).
    indexed: bool,
    /// Read from here instead of the export folder.
    from: Option<PathBuf>,
}

/// `base/meta/Quest` for `base/meta/Quest/x.qst.json`; "" for helper files (no dictionary).
fn dict_folder(relpath: &str) -> &str {
    let mut parts = relpath.splitn(4, '/');
    match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some(s), Some("meta"), Some(g), Some(_)) => &relpath[..s.len() + 6 + g.len()],
        _ => "",
    }
}

/// Helper files next to the export's sections: top-level files of the folder and of each section.
fn helper_files(lay: &layout::BuildLayout) -> Vec<Want> {
    let mut out = Vec::new();
    let mut dirs = vec![(String::new(), lay.root.clone())];
    for s in &lay.sections {
        dirs.push((format!("{s}/"), lay.root.join(s)));
    }
    for (prefix, dir) in dirs {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for e in entries.filter_map(|e| e.ok()) {
            let name = e.file_name().to_string_lossy().into_owned();
            let lower = name.to_ascii_lowercase();
            if !(lower.ends_with(".json") || lower.ends_with(".txt")) {
                continue;
            }
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_file() && meta.len() <= HELPER_MAX {
                out.push(Want {
                    relpath: format!("{prefix}{name}"),
                    size: meta.len(),
                    mtime: mtime_nanos(&meta),
                    indexed: false,
                    from: None,
                });
            }
        }
    }
    if let Some(path) = logic::attribute_list_path(&lay.root)
        && let Ok(meta) = fs::metadata(&path)
    {
        out.push(Want {
            relpath: ATTRIBUTES.to_owned(),
            size: meta.len(),
            mtime: mtime_nanos(&meta),
            indexed: false,
            from: Some(path),
        });
    }
    out
}

/// A file's bytes with its size and timestamp at the time of reading.
type ReadFile = (Vec<u8>, u64, i64);

/// Reads a file from the folder.
fn read_file(root: &Path, want: &Want) -> Result<ReadFile> {
    let path = match &want.from {
        Some(p) => p.clone(),
        None => util::inside(root, &want.relpath)?,
    };
    let mut f = File::open(&path).with_context(|| format!("reading {}", path.display()))?;
    let meta = f.metadata()?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    f.read_to_end(&mut bytes)
        .with_context(|| format!("reading {}", path.display()))?;
    Ok((bytes, meta.len(), mtime_nanos(&meta)))
}

struct Writer {
    conn: Connection,
    pack: File,
    end: u64,
}

impl Writer {
    fn open(build_dir: &Path) -> Result<Writer> {
        let db = build_dir.join(DB_FILE);
        let pack_path = build_dir.join(PACK_FILE);
        let outdated = db.is_file()
            && Connection::open(&db)
                .ok()
                .and_then(|c| get_meta(&c, "version").ok().flatten())
                .as_deref()
                != Some(VERSION);
        if outdated {
            remove(build_dir)?;
        }
        let conn = Connection::open(&db).with_context(|| format!("opening {}", db.display()))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.execute_batch(TABLES)?;
        set_meta(&conn, "version", VERSION)?;
        let end = get_meta(&conn, "pack_len")?
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(0);
        let mut pack = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&pack_path)
            .with_context(|| format!("opening {}", pack_path.display()))?;
        let end = if end < MAGIC.len() as u64 {
            // A new pack (or one that never got past its header): start over.
            conn.execute("DELETE FROM entry", [])?;
            pack.set_len(0)?;
            pack.write_all(MAGIC)?;
            MAGIC.len() as u64
        } else {
            let mut magic = [0u8; 8];
            pack.seek(SeekFrom::Start(0))?;
            pack.read_exact(&mut magic).ok();
            if &magic != MAGIC || file_len(&pack_path) < end {
                bail!("the snapshot of this build is damaged; remove it and keep a new one");
            }
            // Drop frames written after the last listed chunk (a cancelled or interrupted run).
            pack.set_len(end)?;
            end
        };
        set_meta(&conn, "pack_len", &end.to_string())?;
        Ok(Writer { conn, pack, end })
    }
}

/// Makes or updates a build's snapshot from its folder. Returns when done or cancelled.
pub fn write(
    build_dir: &Path,
    cancel: &AtomicBool,
    report: &(dyn Fn(&Progress) + Sync),
) -> Result<Summary> {
    let started = Instant::now();
    let index = schema::open_read(&build_dir.join(registry::DB_FILE))?;
    if schema::get_meta(&index, "state")?.as_deref() != Some("ready") {
        bail!("finish indexing this build before keeping a snapshot of it");
    }
    let root = PathBuf::from(schema::get_meta(&index, "root")?.unwrap_or_default());
    let indexed_at: Option<i64> =
        schema::get_meta(&index, "indexed_at")?.and_then(|v| v.parse().ok());
    let lay = layout::detect(&root).ok();

    evict(build_dir);
    let mut w = Writer::open(build_dir)?;
    set_meta(&w.conn, "state", "writing")?;
    set_meta(&w.conn, "root", &root.display().to_string())?;
    if let Some(l) = &lay {
        set_meta(&w.conn, "sections", &serde_json::to_string(&l.sections)?)?;
        set_meta(
            &w.conn,
            "build_version",
            l.version.as_deref().unwrap_or_default(),
        )?;
    }

    let mut p = Progress {
        phase: Phase::Listing,
        files_total: 0,
        files_done: 0,
        bytes_total: 0,
        bytes_done: 0,
        pack_bytes: w.end,
        errors: 0,
        elapsed_ms: 0,
    };
    report(&p);
    log::info!(target: "snapshot", "keeping a compressed copy of {}", root.display());

    // What it should hold: the index's files, plus the helper files when the folder is there.
    let mut wants: Vec<Want> = {
        let mut stmt = index.prepare("SELECT relpath, size, mtime FROM file ORDER BY relpath")?;
        let rows = stmt.query_map([], |r| {
            Ok(Want {
                relpath: r.get(0)?,
                size: r.get::<_, i64>(1)? as u64,
                mtime: r.get(2)?,
                indexed: true,
                from: None,
            })
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    if let Some(l) = &lay {
        wants.extend(helper_files(l));
    }
    drop(index);

    let have: HashMap<String, (u64, i64, u64)> = {
        let mut stmt = w
            .conn
            .prepare("SELECT relpath, size, mtime, len FROM entry")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                (
                    r.get::<_, i64>(1)? as u64,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)? as u64,
                ),
            ))
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };

    // Entries nothing wants any more. Helper files stay when the folder is gone (they can't be checked).
    let wanted: HashSet<&str> = wants.iter().map(|w| w.relpath.as_str()).collect();
    let stale: Vec<&String> = have
        .keys()
        .filter(|k| !wanted.contains(k.as_str()) && (lay.is_some() || !dict_folder(k).is_empty()))
        .collect();
    let mut dead: u64 = get_meta(&w.conn, "dead")?
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    if !stale.is_empty() {
        let tx = w.conn.transaction()?;
        for k in &stale {
            dead += have[*k].2;
            tx.execute("DELETE FROM entry WHERE relpath = ?1", [k.as_str()])?;
        }
        set_meta(&tx, "dead", &dead.to_string())?;
        tx.commit()?;
    }
    let removed = stale.len() as u64;

    let todo: Vec<&Want> = wants
        .iter()
        .filter(|w| match have.get(&w.relpath) {
            Some((size, mtime, _)) => !(w.size == *size && w.mtime == *mtime),
            None => true,
        })
        .collect();
    p.phase = Phase::Packing;
    p.files_total = todo.len() as u64;
    p.bytes_total = todo.iter().map(|w| w.size).sum();
    log::info!(
        target: "snapshot",
        "{} files to pack ({}), {} already packed, {} dropped",
        util::count(p.files_total),
        util::bytes(p.bytes_total),
        util::count((wants.len() - todo.len()) as u64),
        util::count(removed)
    );
    report(&p);

    // By dictionary folder, in path order.
    let mut merged: BTreeMap<&str, Vec<&Want>> = BTreeMap::new();
    for want in &todo {
        merged
            .entry(dict_folder(&want.relpath))
            .or_default()
            .push(want);
    }
    let folder_sizes: HashMap<&str, usize> = wants.iter().fold(HashMap::new(), |mut m, w| {
        *m.entry(dict_folder(&w.relpath)).or_default() += 1;
        m
    });

    let mut read = 0u64;
    let mut changed_since_index = 0u64;
    let mut last_emit = Instant::now();
    let mut last_line = Instant::now();
    let source_root = root.clone();
    'folders: for (folder, list) in merged {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        // The folder's dictionary: the one made earlier, or a new one trained on a spread of its files.
        let mut pre_read: HashMap<&str, ReadFile> = HashMap::new();
        let mut dict_id: i64 = if folder.is_empty() {
            0
        } else {
            w.conn
                .query_row("SELECT id FROM dict WHERE folder = ?1", [folder], |r| {
                    r.get(0)
                })
                .optional()?
                .unwrap_or(0)
        };
        if dict_id == 0
            && !folder.is_empty()
            && list.len() >= DICT_MIN_FILES
            && folder_sizes.get(folder).copied().unwrap_or(0) >= DICT_MIN_FILES
        {
            let stride = (list.len() / SAMPLE_FILES).max(1);
            let mut picked = Vec::new();
            let mut total = 0;
            for want in list.iter().step_by(stride) {
                if want.size > SAMPLE_MAX_FILE || want.size == 0 {
                    continue;
                }
                if total + want.size > SAMPLE_BYTES {
                    break;
                }
                total += want.size;
                picked.push(*want);
            }
            let samples: Vec<(&str, Result<ReadFile>)> = picked
                .par_iter()
                .map(|want| (want.relpath.as_str(), read_file(&source_root, want)))
                .collect();
            for (rel, r) in samples {
                if let Ok(v) = r {
                    pre_read.insert(rel, v);
                }
            }
            if pre_read.len() >= DICT_MIN_FILES {
                let bufs: Vec<&[u8]> = pre_read.values().map(|v| v.0.as_slice()).collect();
                match zstd::dict::from_samples(&bufs, DICT_BYTES) {
                    Ok(data) => {
                        w.conn.execute(
                            "INSERT INTO dict(folder, data) VALUES (?1, ?2)",
                            params![folder, data],
                        )?;
                        dict_id = w.conn.last_insert_rowid();
                    }
                    Err(e) => {
                        log::warn!(target: "snapshot", "no dictionary for {folder}: {e}");
                    }
                }
            }
        }
        let dict_data: Option<Vec<u8>> = if dict_id == 0 {
            None
        } else {
            Some(
                w.conn
                    .query_row("SELECT data FROM dict WHERE id = ?1", [dict_id], |r| {
                        r.get(0)
                    })?,
            )
        };
        let edict = dict_data
            .as_deref()
            .map(|d| EncoderDictionary::copy(d, LEVEL));

        let mut start = 0;
        while start < list.len() {
            if cancel.load(Ordering::Relaxed) {
                break 'folders;
            }
            let mut end = start;
            let mut bytes = 0;
            while end < list.len()
                && (end == start || (end - start < CHUNK_FILES && bytes < CHUNK_BYTES))
            {
                bytes += list[end].size;
                end += 1;
            }
            let chunk = &list[start..end];
            start = end;

            type Packed = Result<ReadFile>;
            let packed: Vec<Packed> = chunk
                .par_iter()
                .map_init(
                    || match &edict {
                        Some(d) => zstd::bulk::Compressor::with_prepared_dictionary(d),
                        None => zstd::bulk::Compressor::new(LEVEL),
                    },
                    |comp, want| -> Packed {
                        if cancel.load(Ordering::Relaxed) {
                            bail!("cancelled");
                        }
                        let (raw, size, mtime) = match pre_read.get(want.relpath.as_str()) {
                            Some((b, s, m)) => (b.clone(), *s, *m),
                            None => read_file(&source_root, want)?,
                        };
                        let comp = comp.as_mut().map_err(|e| anyhow!("{e}"))?;
                        Ok((comp.compress(&raw)?, size, mtime))
                    },
                )
                .collect();
            if cancel.load(Ordering::Relaxed) {
                break 'folders;
            }

            let tx = w.conn.transaction()?;
            {
                let mut put = tx.prepare_cached(
                    "INSERT OR REPLACE INTO entry(relpath, dict, off, len, size, mtime) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                )?;
                w.pack.seek(SeekFrom::Start(w.end))?;
                let mut out = std::io::BufWriter::with_capacity(4 << 20, &mut w.pack);
                for (want, result) in chunk.iter().zip(packed) {
                    p.files_done += 1;
                    p.bytes_done += want.size;
                    match result {
                        Ok((frame, size, mtime)) => {
                            out.write_all(&frame)?;
                            put.execute(params![
                                want.relpath,
                                dict_id,
                                w.end as i64,
                                frame.len() as i64,
                                size as i64,
                                mtime
                            ])?;
                            if let Some((_, _, old_len)) = have.get(&want.relpath) {
                                dead += old_len;
                            }
                            w.end += frame.len() as u64;
                            read += 1;
                            if want.indexed && (size != want.size || mtime != want.mtime) {
                                changed_since_index += 1;
                            }
                        }
                        Err(e) => {
                            p.errors += 1;
                            if p.errors <= 5 {
                                log::warn!(target: "snapshot", "{e:#}");
                            }
                        }
                    }
                }
                out.flush()?;
            }
            w.pack.sync_data()?;
            set_meta(&tx, "pack_len", &w.end.to_string())?;
            set_meta(&tx, "dead", &dead.to_string())?;
            tx.commit()?;
            p.pack_bytes = w.end;

            if last_emit.elapsed() >= PROGRESS_EVERY {
                p.elapsed_ms = started.elapsed().as_millis() as u64;
                report(&p);
                last_emit = Instant::now();
            }
            if last_line.elapsed() >= LINE_EVERY {
                log::info!(
                    target: "snapshot",
                    "packed {} / {} files · {} → {}",
                    util::count(p.files_done),
                    util::count(p.files_total),
                    util::bytes(p.bytes_done),
                    util::bytes(p.pack_bytes)
                );
                last_line = Instant::now();
            }
        }
    }

    let (files, bytes): (i64, i64) = w.conn.query_row(
        "SELECT count(*), coalesce(sum(size), 0) FROM entry",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    set_meta(&w.conn, "files", &files.to_string())?;
    set_meta(&w.conn, "bytes", &bytes.to_string())?;
    p.elapsed_ms = started.elapsed().as_millis() as u64;
    let cancelled = cancel.load(Ordering::Relaxed);
    let state = if cancelled {
        "writing"
    } else if p.errors > 0 {
        "partial"
    } else {
        "ready"
    };
    set_meta(&w.conn, "state", state)?;
    // Reads go to the snapshot first only when it holds exactly what the index read.
    let current = state == "ready" && changed_since_index == 0;
    match (current, indexed_at) {
        (true, Some(at)) => set_meta(&w.conn, "index_stamp", &at.to_string())?,
        _ => {
            w.conn
                .execute("DELETE FROM meta WHERE key = 'index_stamp'", [])?;
        }
    }
    if !cancelled {
        set_meta(&w.conn, "made_at", &now_unix().to_string())?;
    }
    let _ = w.conn.pragma_update(None, "wal_checkpoint", "TRUNCATE");
    drop(w);
    evict(build_dir);

    p.phase = if cancelled {
        Phase::Cancelled
    } else {
        Phase::Done
    };
    report(&p);
    let pack_bytes = file_len(&build_dir.join(PACK_FILE));
    if cancelled {
        log::info!(target: "snapshot", "snapshot paused; run it again to continue");
    } else {
        log::info!(
            target: "snapshot",
            "snapshot ready: {} files, {} packed into {}, in {}",
            util::count(files as u64),
            util::bytes(bytes as u64),
            util::bytes(pack_bytes),
            util::elapsed(started.elapsed())
        );
    }
    if changed_since_index > 0 {
        log::warn!(
            target: "snapshot",
            "{} files changed in the folder since the build was indexed; update the index, then the snapshot",
            util::count(changed_since_index)
        );
    }
    Ok(Summary {
        state: state.to_owned(),
        files: files as u64,
        bytes: bytes as u64,
        pack_bytes,
        read,
        removed,
        errors: p.errors,
        changed_since_index,
        elapsed_ms: p.elapsed_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dictionary_folders() {
        assert_eq!(dict_folder("base/meta/Quest/A.qst.json"), "base/meta/Quest");
        assert_eq!(
            dict_folder("enUS_Text/meta/StringList/B.stl.json"),
            "enUS_Text/meta/StringList"
        );
        assert_eq!(dict_folder("base/CoreTOC.dat.json"), "");
        assert_eq!(dict_folder("snoFileInfo.json"), "");
    }
}
