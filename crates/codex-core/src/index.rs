//! Builds or updates the index for one build.
//!
//! Pipeline: scan folders → compare with the existing index → parse new/changed files in parallel →
//! single writer thread → post-pass (indexes, TOC, reference status, display names, degrees, full-text).
//! A cancelled run keeps every committed file; the next run skips them, so "resume" is just another run.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use crossbeam_channel::{Receiver, bounded};
use rayon::prelude::*;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;
use xxhash_rust::xxh3::xxh3_128;

use crate::extract::{self, Extracted, status};
use crate::layout::{self, BuildLayout};
use crate::schema;
use crate::snapshot::Snapshot;
use crate::source::Source;
use crate::util::{self, mtime_nanos, now_unix};

/// Files at least this big are parsed one at a time on their own thread, so they don't stall the pool
/// or hold several huge JSON trees in memory at once.
const BIG_FILE: u64 = 8 * 1024 * 1024;
const COMMIT_EVERY_FILES: u64 = 4000;
const COMMIT_EVERY: Duration = Duration::from_millis(1500);
const PROGRESS_EVERY: Duration = Duration::from_millis(150);
/// How often a progress line goes to the activity log while files are read.
const LINE_EVERY: Duration = Duration::from_millis(1500);

/// Groups whose floats are mostly geometry or art parameters; skipped by default to keep the index small.
const FLOAT_SKIP_GROUPS: &[&str] = &[
    "Anim",
    "Anim2D",
    "AnimSet",
    "AnimTree",
    "Appearance",
    "AppearanceSet",
    "Cloth",
    "CollisionSettings",
    "Crowd",
    "CrowdPlacements",
    "CrowdTemplates",
    "Explosion",
    "Face",
    "FogVolume",
    "Font",
    "Global",
    "HoudiniParticlesSim",
    "Light",
    "MarkerSet",
    "Material",
    "MaterialValue",
    "MaterialValueSet",
    "Particle",
    "Physics",
    "Reverb",
    "Rope",
    "Scene",
    "Shader",
    "ShaderMap",
    "Shake",
    "Surface",
    "Texture",
    "TiledStyle",
    "Trail",
    "VectorField",
    "Vibration",
    "Wall",
    "Weather",
    "World",
];

/// File flags.
pub mod flags {
    pub const PARSE_ERROR: i64 = 1;
    pub const NO_SNO: i64 = 2;
}

pub struct IndexRequest<'a> {
    pub db_path: &'a Path,
    pub folder: &'a Path,
    pub label: &'a str,
    /// Worker threads for parsing (default: all logical CPUs).
    pub threads: Option<usize>,
    /// Index float values (outside art groups).
    pub floats: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Scanning,
    Parsing,
    Finalizing,
    Done,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub phase: Phase,
    /// Current post-pass step, e.g. "references".
    pub step: Option<String>,
    pub files_total: u64,
    pub files_done: u64,
    pub files_parsed: u64,
    pub files_unchanged: u64,
    pub files_removed: u64,
    pub bytes_total: u64,
    pub bytes_done: u64,
    pub errors: u64,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub state: String,
    pub wiped_old_schema: bool,
    pub files: u64,
    pub files_parsed: u64,
    pub files_unchanged: u64,
    pub files_removed: u64,
    pub errors: u64,
    pub elapsed_ms: u64,
}

struct DiskFile {
    relpath: String,
    group: i64,
    name: String,
    size: u64,
    mtime: i64,
    floats: bool,
}

struct Existing {
    id: i64,
    size: u64,
    mtime: i64,
    hash: Vec<u8>,
}

/// Index into the scanned files, plus (old row id, old hash) when the file was indexed before.
type WorkItem = (usize, Option<(i64, Vec<u8>)>);

enum Msg {
    /// A file that was parsed (or failed to parse). `replaces` is the old row of a changed file.
    Record {
        idx: usize,
        replaces: Option<i64>,
        hash: [u8; 16],
        parsed: Box<Result<Extracted, String>>,
    },
    /// Content unchanged even though the timestamp moved.
    Touch { idx: usize, id: i64 },
    /// The file could not be read; it stays out of the index so the next run retries it.
    ReadError { idx: usize, message: String },
}

struct Groups {
    by_name: HashMap<String, i64>,
    by_ext: HashMap<String, i64>,
    rows: Vec<(i64, String, String)>,
    next_synthetic: i64,
}

impl Groups {
    fn load(src: &Source) -> Result<Groups> {
        let mut g = Groups {
            by_name: HashMap::new(),
            by_ext: HashMap::new(),
            rows: Vec::new(),
            next_synthetic: -1000,
        };
        if let Some(bytes) = src.read_opt("snoFileInfo.json")? {
            let v: Value = serde_json::from_slice(&bytes).context("reading snoFileInfo.json")?;
            if let Some(map) = v.as_object() {
                for (id, entry) in map {
                    let (Ok(id), Some(arr)) = (id.parse::<i64>(), entry.as_array()) else {
                        continue;
                    };
                    let name = arr.first().and_then(Value::as_str).unwrap_or_default();
                    let ext = arr.get(1).and_then(Value::as_str).unwrap_or_default();
                    g.add(id, name, ext);
                }
            }
        }
        Ok(g)
    }

    fn add(&mut self, id: i64, name: &str, ext: &str) {
        self.by_name.insert(name.to_ascii_lowercase(), id);
        if !ext.is_empty() {
            self.by_ext.entry(ext.to_ascii_lowercase()).or_insert(id);
        }
        self.rows.push((id, name.to_owned(), ext.to_owned()));
    }

    fn resolve(&mut self, folder: &str, ext: &str) -> i64 {
        if let Some(id) = self.by_name.get(&folder.to_ascii_lowercase()) {
            return *id;
        }
        if let Some(id) = self.by_ext.get(&ext.to_ascii_lowercase()) {
            return *id;
        }
        let id = self.next_synthetic;
        self.next_synthetic -= 1;
        self.add(id, folder, ext);
        id
    }

    fn id_of(&self, name: &str) -> Option<i64> {
        self.by_name.get(&name.to_ascii_lowercase()).copied()
    }
}

struct Ctx<'a> {
    progress: Progress,
    started: Instant,
    last_emit: Instant,
    /// When the last progress line went to the activity log.
    last_line: Instant,
    report: &'a (dyn Fn(&Progress) + Sync),
}

impl Ctx<'_> {
    fn emit(&mut self, force: bool) {
        if force || self.last_emit.elapsed() >= PROGRESS_EVERY {
            self.progress.elapsed_ms = self.started.elapsed().as_millis() as u64;
            (self.report)(&self.progress);
            self.last_emit = Instant::now();
        }
        let p = &self.progress;
        if p.phase == Phase::Parsing && self.last_line.elapsed() >= LINE_EVERY && p.files_done > 0 {
            let secs = self.started.elapsed().as_secs_f64().max(0.001);
            log::info!(
                target: "index",
                "read {} / {} files · {} / {} · {:.0} files/s",
                util::count(p.files_done),
                util::count(p.files_total),
                util::bytes(p.bytes_done),
                util::bytes(p.bytes_total),
                p.files_parsed as f64 / secs
            );
            self.last_line = Instant::now();
        }
    }

    fn step(&mut self, phase: Phase, step: Option<&str>) {
        self.progress.phase = phase;
        self.progress.step = step.map(str::to_owned);
        if let Some(what) = step.and_then(step_text) {
            log::info!(target: "index", "post-pass: {what}");
        }
        self.emit(true);
    }
}

/// What each post-pass step does, for the activity log.
fn step_text(step: &str) -> Option<&'static str> {
    Some(match step {
        "cleanup" => "dropping rows of changed and removed files",
        "indexes" => "building table indexes",
        "toc" => "reading CoreTOC and the encrypted SNO list",
        "references" => {
            "resolving reference targets (ok, encrypted, replaced, not exported, missing)"
        }
        "strings" => "linking string lists to their files",
        "degrees" => "counting references in and out of every file",
        "search" => "building the full-text search tables",
        "fields" => "counting which fields each group fills in",
        "stats" => "counting rows for the build summary",
        "checks" => "checking our edges against outgoingSnoReferences.json",
        _ => return None,
    })
}

/// Indexes (or updates) a build. Returns when done or cancelled.
pub fn run(
    req: &IndexRequest,
    cancel: &AtomicBool,
    report: &(dyn Fn(&Progress) + Sync),
) -> Result<Summary> {
    // The folder, or the build's snapshot when the folder is gone (a build kept only as a snapshot can still be
    // indexed again, e.g. after an update that needs new index tables).
    let (layout, src) = match layout::detect(req.folder) {
        Ok(l) => {
            let src = Source::folder(&l.root);
            (l, src)
        }
        Err(e) => {
            let build_dir = req.db_path.parent().unwrap_or(Path::new("."));
            match Snapshot::open(build_dir)? {
                Some(s) if s.state != "writing" && !s.sections.is_empty() => {
                    log::info!(
                        target: "index",
                        "{} isn't there; reading the build's snapshot instead",
                        req.folder.display()
                    );
                    let l = BuildLayout {
                        root: s.root.clone(),
                        version: s.build_version.clone(),
                        sections: s.sections.clone(),
                        group_folders: 0,
                        helpers: Vec::new(),
                    };
                    (l, Source::snapshot_only(s))
                }
                _ => return Err(e),
            }
        }
    };
    let (mut conn, wiped) = schema::open_for_write(req.db_path)?;
    let mut ctx = Ctx {
        progress: Progress {
            phase: Phase::Scanning,
            step: None,
            files_total: 0,
            files_done: 0,
            files_parsed: 0,
            files_unchanged: 0,
            files_removed: 0,
            bytes_total: 0,
            bytes_done: 0,
            errors: 0,
            elapsed_ms: 0,
        },
        started: Instant::now(),
        last_emit: Instant::now() - PROGRESS_EVERY,
        last_line: Instant::now(),
        report,
    };
    log::info!(target: "index", "indexing '{}' from {}", req.label, layout.root.display());
    if wiped {
        log::info!(target: "index", "the old index was made by an earlier version; starting fresh");
    }
    ctx.emit(true);

    let was_ready = !wiped
        && schema::get_meta(&conn, "state")?.as_deref() == Some("ready")
        && schema::get_meta(&conn, "indexed_at")?.is_some();
    let helpers = helpers_signature(&src);
    let helpers_same = schema::get_meta(&conn, "helpers_sig")?.as_deref() == Some(helpers.as_str());

    for (k, v) in [
        ("label", req.label.to_owned()),
        ("folder", req.folder.display().to_string()),
        ("root", layout.root.display().to_string()),
        ("version", layout.version.clone().unwrap_or_default()),
        ("state", "indexing".to_owned()),
        ("started_at", now_unix().to_string()),
        ("floats", req.floats.to_string()),
    ] {
        schema::set_meta(&conn, k, &v)?;
    }

    // Scan.
    let mut groups = Groups::load(&src)?;
    let disk = match src.snapshot().filter(|_| src.prefers_snapshot()) {
        Some(snap) => scan_snapshot(snap, &mut groups, req.floats)?,
        None => scan(&layout, &mut groups, req.floats)?,
    };
    write_groups(&conn, &groups)?;
    ctx.progress.files_total = disk.len() as u64;
    ctx.progress.bytes_total = disk.iter().map(|f| f.size).sum();
    log::info!(
        target: "index",
        "found {} files ({}) in {} groups",
        util::count(ctx.progress.files_total),
        util::bytes(ctx.progress.bytes_total),
        disk.iter().map(|f| f.group).collect::<HashSet<_>>().len()
    );
    if cancel.load(Ordering::Relaxed) {
        return finish_cancelled(&conn, &mut ctx, wiped);
    }

    // Compare with what's already indexed.
    let mut existing = load_existing(&conn)?;
    let mut work: Vec<WorkItem> = Vec::new();
    for (idx, f) in disk.iter().enumerate() {
        match existing.remove(&f.relpath) {
            None => work.push((idx, None)),
            Some(e) if e.size == f.size && e.mtime == f.mtime => {
                ctx.progress.files_unchanged += 1;
                ctx.progress.files_done += 1;
                ctx.progress.bytes_done += f.size;
            }
            Some(e) => work.push((idx, Some((e.id, e.hash)))),
        }
    }
    // Whatever is left in `existing` is gone from disk.
    if !existing.is_empty() {
        let tx = conn.transaction()?;
        for e in existing.values() {
            tx.execute("DELETE FROM file WHERE id = ?1", [e.id])?;
            tx.execute("INSERT OR IGNORE INTO dead(id) VALUES (?1)", [e.id])?;
        }
        tx.commit()?;
        ctx.progress.files_removed = existing.len() as u64;
    }
    log::info!(
        target: "index",
        "{} files to read, {} unchanged since the last run, {} removed",
        util::count(work.len() as u64),
        util::count(ctx.progress.files_unchanged),
        util::count(ctx.progress.files_removed)
    );

    // Parse and write.
    ctx.step(Phase::Parsing, None);
    let (small, big): (Vec<_>, Vec<_>) = work.iter().partition(|(i, _)| disk[*i].size < BIG_FILE);
    let threads = req
        .threads
        .unwrap_or_else(|| std::thread::available_parallelism().map_or(4, |n| n.get()))
        .max(1);
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .thread_name(|i| format!("hc-parse-{i}"))
        .build()?;
    let (tx, rx) = bounded::<Msg>(2048);
    let root = &src;
    let disk_ref = &disk;

    let write_result = std::thread::scope(|s| {
        let tx_big = tx.clone();
        s.spawn(move || {
            pool.install(|| {
                small.par_iter().for_each_with(tx, |tx, (idx, known)| {
                    if cancel.load(Ordering::Relaxed) {
                        return;
                    }
                    let _ = tx.send(process(root, disk_ref, *idx, known.as_ref()));
                });
            });
        });
        s.spawn(move || {
            for (idx, known) in big {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                let _ = tx_big.send(process(root, disk_ref, *idx, known.as_ref()));
            }
        });
        write_all(&conn, &disk, rx, &mut ctx, cancel)
    });
    write_result?;

    if cancel.load(Ordering::Relaxed) {
        return finish_cancelled(&conn, &mut ctx, wiped);
    }

    let unchanged = was_ready
        && helpers_same
        && ctx.progress.files_parsed == 0
        && ctx.progress.files_removed == 0;
    if unchanged {
        // Nothing that feeds the derived tables changed: keep them as they are.
        schema::set_meta(&conn, "state", "ready")?;
        schema::log(&conn, "info", "update found no changed files")?;
    } else {
        finalize(&mut conn, &src, &groups, &mut ctx)?;
        schema::set_meta(&conn, "helpers_sig", &helpers)?;
    }
    ctx.step(Phase::Done, None);
    log::info!(
        target: "index",
        "'{}' is ready: {} files read, {} unchanged, {} errors, in {}",
        req.label,
        util::count(ctx.progress.files_parsed),
        util::count(ctx.progress.files_unchanged),
        util::count(ctx.progress.errors),
        util::elapsed(ctx.started.elapsed())
    );
    Ok(summary(&ctx, "ready", wiped))
}

/// Size and modification time of the helper files the post-pass reads; a change forces a full post-pass.
fn helpers_signature(src: &Source) -> String {
    [
        "snoFileInfo.json",
        "base/CoreTOC.dat.json",
        "base/EncryptedSNOs.dat.json",
    ]
    .iter()
    .map(|rel| match src.stamp(rel) {
        Ok(Some(st)) => format!("{rel}:{}:{}", st.size, st.mtime),
        _ => format!("{rel}:-"),
    })
    .collect::<Vec<_>>()
    .join("|")
}

fn summary(ctx: &Ctx, state: &str, wiped: bool) -> Summary {
    let p = &ctx.progress;
    Summary {
        state: state.to_owned(),
        wiped_old_schema: wiped,
        files: p.files_total,
        files_parsed: p.files_parsed,
        files_unchanged: p.files_unchanged,
        files_removed: p.files_removed,
        errors: p.errors,
        elapsed_ms: ctx.started.elapsed().as_millis() as u64,
    }
}

fn finish_cancelled(conn: &Connection, ctx: &mut Ctx, wiped: bool) -> Result<Summary> {
    schema::set_meta(conn, "state", "cancelled")?;
    schema::log(conn, "info", "indexing cancelled; run again to resume")?;
    ctx.step(Phase::Cancelled, None);
    Ok(summary(ctx, "cancelled", wiped))
}

fn scan(layout: &BuildLayout, groups: &mut Groups, floats: bool) -> Result<Vec<DiskFile>> {
    let mut dirs: Vec<(String, String, PathBuf)> = Vec::new();
    for section in &layout.sections {
        let meta = layout.root.join(section).join("meta");
        for entry in fs::read_dir(&meta)? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                let folder = entry.file_name().to_string_lossy().into_owned();
                dirs.push((section.clone(), folder, entry.path()));
            }
        }
    }

    // List every folder in parallel.
    let listings: Vec<Result<Listing>> = dirs
        .into_par_iter()
        .map(|(section, folder, path)| {
            let mut files = Vec::new();
            for entry in fs::read_dir(&path)? {
                let entry = entry?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if !name.ends_with(".json") {
                    continue;
                }
                let meta = entry.metadata()?;
                if meta.is_file() {
                    files.push((name, meta.len(), mtime_nanos(&meta)));
                }
            }
            files.sort_by(|a, b| a.0.cmp(&b.0));
            Ok((section, folder, files))
        })
        .collect();

    let listings = listings.into_iter().collect::<Result<Vec<_>>>()?;
    Ok(disk_files(listings, groups, floats))
}

/// The export files a snapshot holds, listed like `scan` lists a folder.
fn scan_snapshot(snap: &Snapshot, groups: &mut Groups, floats: bool) -> Result<Vec<DiskFile>> {
    let mut listings: Vec<Listing> = Vec::new();
    for (rel, size, mtime) in snap.meta_files()? {
        let mut parts = rel.splitn(4, '/');
        let (Some(section), Some(_meta), Some(folder), Some(file)) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        match listings.last_mut() {
            Some((s, f, files)) if s == section && f == folder => {
                files.push((file.to_owned(), size, mtime))
            }
            _ => listings.push((
                section.to_owned(),
                folder.to_owned(),
                vec![(file.to_owned(), size, mtime)],
            )),
        }
    }
    Ok(disk_files(listings, groups, floats))
}

/// (section, folder, [(file name, size, mtime)]) for one group folder.
type Listing = (String, String, Vec<(String, u64, i64)>);

fn disk_files(listings: Vec<Listing>, groups: &mut Groups, floats: bool) -> Vec<DiskFile> {
    let mut out = Vec::new();
    for (section, folder, files) in listings {
        let ext = files
            .first()
            .and_then(|(n, _, _)| layout::split_file_name(n))
            .map(|(_, e)| e.to_owned())
            .unwrap_or_default();
        let group = groups.resolve(&folder, &ext);
        let group_floats = floats
            && !FLOAT_SKIP_GROUPS
                .iter()
                .any(|g| g.eq_ignore_ascii_case(&folder));
        for (file_name, size, mtime) in files {
            let name = layout::split_file_name(&file_name)
                .map(|(n, _)| n.to_owned())
                .unwrap_or_else(|| file_name.clone());
            out.push(DiskFile {
                relpath: format!("{section}/meta/{folder}/{file_name}"),
                group,
                name,
                size,
                mtime,
                floats: group_floats,
            });
        }
    }
    out
}

fn write_groups(conn: &Connection, groups: &Groups) -> Result<()> {
    conn.execute("DELETE FROM grp", [])?;
    let mut stmt = conn.prepare("INSERT OR REPLACE INTO grp(id, name, ext) VALUES (?1, ?2, ?3)")?;
    for (id, name, ext) in &groups.rows {
        stmt.execute(params![id, name, ext])?;
    }
    Ok(())
}

fn load_existing(conn: &Connection) -> Result<HashMap<String, Existing>> {
    let mut stmt = conn.prepare("SELECT id, relpath, size, mtime, hash FROM file")?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(1)?,
            Existing {
                id: r.get(0)?,
                size: r.get::<_, i64>(2)? as u64,
                mtime: r.get(3)?,
                hash: r.get(4)?,
            },
        ))
    })?;
    let mut map = HashMap::new();
    for row in rows {
        let (k, v) = row?;
        map.insert(k, v);
    }
    Ok(map)
}

fn process(src: &Source, disk: &[DiskFile], idx: usize, known: Option<&(i64, Vec<u8>)>) -> Msg {
    let f = &disk[idx];
    let bytes = match src.read(&f.relpath) {
        Ok(b) => b,
        Err(e) => {
            return Msg::ReadError {
                idx,
                message: format!("{e:#}"),
            };
        }
    };
    let hash = xxh3_128(&bytes).to_le_bytes();
    if let Some((id, old_hash)) = known
        && old_hash.as_slice() == hash.as_slice()
    {
        return Msg::Touch { idx, id: *id };
    }
    let parsed = serde_json::from_slice::<Value>(&bytes)
        .map(|v| extract::extract(&v, extract::Options { floats: f.floats }))
        .map_err(|e| e.to_string());
    Msg::Record {
        idx,
        replaces: known.map(|(id, _)| *id),
        hash,
        parsed: Box::new(parsed),
    }
}

struct Writer {
    paths: HashMap<String, i64>,
    errors_logged: u32,
}

impl Writer {
    fn path_id(&mut self, conn: &Connection, path: &str) -> Result<i64> {
        if let Some(id) = self.paths.get(path) {
            return Ok(*id);
        }
        conn.prepare_cached("INSERT INTO path(path) VALUES (?1)")?
            .execute([path])?;
        let id = conn.last_insert_rowid();
        self.paths.insert(path.to_owned(), id);
        Ok(id)
    }

    fn log_error(&mut self, conn: &Connection, message: &str) -> Result<()> {
        if self.errors_logged < 2000 {
            schema::log(conn, "error", message)?;
            self.errors_logged += 1;
        }
        Ok(())
    }

    fn record(
        &mut self,
        conn: &Connection,
        f: &DiskFile,
        replaces: Option<i64>,
        hash: [u8; 16],
        parsed: Result<Extracted, String>,
    ) -> Result<()> {
        if let Some(old) = replaces {
            conn.prepare_cached("DELETE FROM file WHERE id = ?1")?
                .execute([old])?;
            conn.prepare_cached("INSERT OR IGNORE INTO dead(id) VALUES (?1)")?
                .execute([old])?;
        }
        let (ex, mut flag) = match parsed {
            Ok(ex) => (ex, 0),
            Err(message) => {
                self.log_error(conn, &format!("{}: couldn't parse: {message}", f.relpath))?;
                (Extracted::default(), flags::PARSE_ERROR)
            }
        };
        if ex.sno.is_none() && flag == 0 {
            flag |= flags::NO_SNO;
        }
        conn.prepare_cached(
            "INSERT INTO file(sno, grp, name, relpath, size, mtime, hash, type, type_hash, flags)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )?
        .execute(params![
            ex.sno.unwrap_or(-1),
            f.group,
            f.name,
            f.relpath,
            f.size as i64,
            f.mtime,
            &hash[..],
            ex.type_name,
            ex.type_hash,
            flag
        ])?;
        let id = conn.last_insert_rowid();

        let mut seen: HashSet<(i64, i64)> = HashSet::new();
        for r in &ex.sno_refs {
            let p = self.path_id(conn, &r.path)?;
            if seen.insert((r.dst, p)) {
                conn.prepare_cached(
                    "INSERT INTO sno_ref(src, dst, dst_grp, path, status) VALUES (?1, ?2, ?3, ?4, ?5)",
                )?
                .execute(params![id, r.dst, r.dst_group, p, r.status])?;
            }
        }
        let mut seen: HashSet<(i64, i64, i64)> = HashSet::new();
        for r in &ex.gbid_refs {
            let p = self.path_id(conn, &r.path)?;
            if seen.insert((r.gb_type, r.gbid, p)) {
                conn.prepare_cached(
                    "INSERT INTO gbid_ref(src, gb_type, gbid, path) VALUES (?1, ?2, ?3, ?4)",
                )?
                .execute(params![id, r.gb_type, r.gbid, p])?;
            }
        }
        let mut seen: HashSet<(i64, i64, i64)> = HashSet::new();
        for r in &ex.marker_refs {
            let p = self.path_id(conn, &r.path)?;
            if seen.insert((r.marker_set, r.nid, p)) {
                conn.prepare_cached(
                    "INSERT INTO marker_ref(src, marker_set, nid, path) VALUES (?1, ?2, ?3, ?4)",
                )?
                .execute(params![id, r.marker_set, r.nid, p])?;
            }
        }
        let mut seen: HashSet<(i64, i64)> = HashSet::new();
        for r in &ex.hash_links {
            let p = self.path_id(conn, &r.path)?;
            if seen.insert((r.hash, p)) {
                conn.prepare_cached("INSERT INTO hash_link(src, hash, path) VALUES (?1, ?2, ?3)")?
                    .execute(params![id, r.hash, p])?;
            }
        }
        let mut seen: HashSet<(&str, i64)> = HashSet::new();
        for r in &ex.str_links {
            let p = self.path_id(conn, &r.path)?;
            if seen.insert((r.value.as_str(), p)) {
                conn.prepare_cached("INSERT INTO str_link(src, value, path) VALUES (?1, ?2, ?3)")?
                    .execute(params![id, r.value, p])?;
            }
        }
        let mut seen: HashSet<(i64, &str, i64)> = HashSet::new();
        for r in &ex.label_refs {
            let p = self.path_id(conn, &r.path)?;
            if seen.insert((r.list, r.label.as_str(), p)) {
                conn.prepare_cached(
                    "INSERT INTO label_ref(src, list, label, path) VALUES (?1, ?2, ?3, ?4)",
                )?
                .execute(params![id, r.list, r.label, p])?;
            }
        }
        if !ex.fields.is_empty() {
            let mut ids = Vec::with_capacity(ex.fields.len());
            for f in &ex.fields {
                ids.push(self.path_id(conn, f)?);
            }
            conn.prepare_cached("INSERT INTO file_field(file, paths) VALUES (?1, ?2)")?
                .execute(params![id, crate::fieldstats::encode(&mut ids)])?;
        }
        for r in &ex.gb_rows {
            conn.prepare_cached(
                "INSERT INTO gb_row(file, gb_type, gbid, name, ordinal) VALUES (?1, ?2, ?3, ?4, ?5)",
            )?
            .execute(params![id, r.gb_type, r.gbid, r.name, r.ordinal])?;
        }
        for r in &ex.labels {
            conn.prepare_cached(
                "INSERT INTO label(file, label, hash, text) VALUES (?1, ?2, ?3, ?4)",
            )?
            .execute(params![id, r.label, r.hash, r.text])?;
        }
        for r in &ex.images {
            conn.prepare_cached(
                "INSERT INTO image(handle, tex, frame, u0, v0, u1, v1) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )?
            .execute(params![r.handle, id, r.frame, r.uv[0], r.uv[1], r.uv[2], r.uv[3]])?;
        }
        if !ex.ints.is_empty() {
            let mut stmt = conn.prepare_cached("INSERT INTO num(v, file) VALUES (?1, ?2)")?;
            for v in &ex.ints {
                stmt.execute(params![v, id])?;
            }
        }
        if !ex.floats.is_empty() {
            let mut stmt = conn.prepare_cached("INSERT INTO numf(v, file) VALUES (?1, ?2)")?;
            for v in &ex.floats {
                stmt.execute(params![v, id])?;
            }
        }
        Ok(())
    }
}

fn load_paths(conn: &Connection) -> Result<HashMap<String, i64>> {
    let mut stmt = conn.prepare("SELECT id, path FROM path")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(1)?, r.get::<_, i64>(0)?)))?;
    let mut map = HashMap::new();
    for row in rows {
        let (k, v) = row?;
        map.insert(k, v);
    }
    Ok(map)
}

fn write_all(
    conn: &Connection,
    disk: &[DiskFile],
    rx: Receiver<Msg>,
    ctx: &mut Ctx,
    cancel: &AtomicBool,
) -> Result<()> {
    conn.pragma_update(None, "synchronous", "OFF")?;
    let mut writer = Writer {
        paths: load_paths(conn)?,
        errors_logged: 0,
    };
    conn.execute_batch("BEGIN")?;
    let mut pending = 0u64;
    let mut last_commit = Instant::now();
    let mut result = Ok(());

    for msg in rx {
        if result.is_err() {
            continue; // drain so the workers can finish
        }
        let step = (|| -> Result<()> {
            match msg {
                Msg::Record {
                    idx,
                    replaces,
                    hash,
                    parsed,
                } => {
                    let f = &disk[idx];
                    if parsed.is_err() {
                        ctx.progress.errors += 1;
                    }
                    writer.record(conn, f, replaces, hash, *parsed)?;
                    ctx.progress.files_parsed += 1;
                    ctx.progress.bytes_done += f.size;
                }
                Msg::Touch { idx, id } => {
                    let f = &disk[idx];
                    conn.prepare_cached("UPDATE file SET mtime = ?1, size = ?2 WHERE id = ?3")?
                        .execute(params![f.mtime, f.size as i64, id])?;
                    ctx.progress.files_unchanged += 1;
                    ctx.progress.bytes_done += f.size;
                }
                Msg::ReadError { idx, message } => {
                    let f = &disk[idx];
                    ctx.progress.errors += 1;
                    writer.log_error(conn, &format!("{}: couldn't read: {message}", f.relpath))?;
                    ctx.progress.bytes_done += f.size;
                }
            }
            Ok(())
        })();
        if let Err(e) = step {
            result = Err(e);
            cancel.store(true, Ordering::Relaxed);
            continue;
        }
        ctx.progress.files_done += 1;
        pending += 1;
        if pending >= COMMIT_EVERY_FILES || last_commit.elapsed() >= COMMIT_EVERY {
            conn.execute_batch("COMMIT; BEGIN")?;
            pending = 0;
            last_commit = Instant::now();
        }
        ctx.emit(false);
    }
    conn.execute_batch("COMMIT")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    ctx.emit(true);
    result
}

fn finalize(conn: &mut Connection, src: &Source, groups: &Groups, ctx: &mut Ctx) -> Result<()> {
    ctx.step(Phase::Finalizing, Some("cleanup"));
    let dead: i64 = conn.query_row("SELECT COUNT(*) FROM dead", [], |r| r.get(0))?;
    if dead > 0 {
        let tx = conn.transaction()?;
        for (table, col) in schema::CHILD_TABLES {
            tx.execute(
                &format!("DELETE FROM {table} WHERE {col} IN (SELECT id FROM dead)"),
                [],
            )?;
        }
        tx.execute("DELETE FROM strlist WHERE stl IN (SELECT id FROM dead) OR entity IN (SELECT id FROM dead)", [])?;
        tx.execute("DELETE FROM dead", [])?;
        tx.commit()?;
    }

    ctx.step(Phase::Finalizing, Some("indexes"));
    schema::create_indexes(conn)?;

    ctx.step(Phase::Finalizing, Some("toc"));
    let toc = load_toc(conn, src)?;

    ctx.step(Phase::Finalizing, Some("references"));
    resolve_ref_status(conn)?;

    ctx.step(Phase::Finalizing, Some("strings"));
    link_string_lists(conn, groups)?;

    ctx.step(Phase::Finalizing, Some("degrees"));
    conn.execute_batch(
        r#"
        BEGIN;
        UPDATE file SET in_deg = 0, out_deg = 0 WHERE in_deg <> 0 OR out_deg <> 0;
        UPDATE file SET out_deg = x.c
          FROM (SELECT src, COUNT(DISTINCT dst) AS c FROM sno_ref GROUP BY src) AS x
          WHERE file.id = x.src;
        UPDATE file SET in_deg = x.c
          FROM (SELECT dst, COUNT(DISTINCT src) AS c FROM sno_ref GROUP BY dst) AS x
          WHERE file.sno = x.dst;
        COMMIT;
        "#,
    )?;

    ctx.step(Phase::Finalizing, Some("search"));
    schema::rebuild_fts(conn)?;

    ctx.step(Phase::Finalizing, Some("fields"));
    crate::fieldstats::rebuild(conn)?;

    ctx.step(Phase::Finalizing, Some("stats"));
    let count = |sql: &str| -> Result<i64> { Ok(conn.query_row(sql, [], |r| r.get(0))?) };
    let files = count("SELECT COUNT(*) FROM file")?;
    let stats = [
        ("files", files),
        ("sno_refs", count("SELECT COUNT(*) FROM sno_ref")?),
        ("gbid_refs", count("SELECT COUNT(*) FROM gbid_ref")?),
        ("marker_refs", count("SELECT COUNT(*) FROM marker_ref")?),
        ("labels", count("SELECT COUNT(*) FROM label")?),
        ("gb_rows", count("SELECT COUNT(*) FROM gb_row")?),
        ("images", count("SELECT COUNT(*) FROM image")?),
        ("nums", count("SELECT COUNT(*) FROM num")?),
        ("floats", count("SELECT COUNT(*) FROM numf")?),
        (
            "parse_errors",
            count(&format!(
                "SELECT COUNT(*) FROM file WHERE flags & {} <> 0",
                flags::PARSE_ERROR
            ))?,
        ),
        ("bytes", count("SELECT COALESCE(SUM(size), 0) FROM file")?),
        ("toc", toc.named + toc.encrypted),
        ("toc_encrypted", toc.encrypted),
    ];
    for (k, v) in stats {
        schema::set_meta(conn, k, &v.to_string())?;
    }
    // A build is "partial" when far fewer files are exported than its TOC lists by name.
    let partial = toc.named > 0 && files * 2 < toc.named;
    schema::set_meta(conn, "partial", &partial.to_string())?;

    ctx.step(Phase::Finalizing, Some("checks"));
    run_checks(conn, src, toc.named)?;

    schema::set_meta(conn, "state", "ready")?;
    schema::set_meta(conn, "indexed_at", &now_unix().to_string())?;
    schema::set_meta(
        conn,
        "index_ms",
        &ctx.started.elapsed().as_millis().to_string(),
    )?;
    conn.execute_batch("PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE);")?;
    Ok(())
}

struct TocCounts {
    named: i64,
    encrypted: i64,
}

fn load_toc(conn: &mut Connection, src: &Source) -> Result<TocCounts> {
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM toc", [])?;
    let mut counts = TocCounts {
        named: 0,
        encrypted: 0,
    };
    if let Some(bytes) = src.read_opt("base/CoreTOC.dat.json")? {
        let v: Value = serde_json::from_slice(&bytes).context("reading base/CoreTOC.dat.json")?;
        let mut stmt =
            tx.prepare("INSERT OR REPLACE INTO toc(sno, grp, name) VALUES (?1, ?2, ?3)")?;
        for (grp, entries) in v.as_object().into_iter().flatten() {
            let Ok(grp) = grp.parse::<i64>() else {
                continue;
            };
            for (sno, name) in entries.as_object().into_iter().flatten() {
                let Ok(sno) = sno.parse::<i64>() else {
                    continue;
                };
                let name = name.as_str().filter(|n| !n.is_empty());
                if name.is_some() {
                    counts.named += 1;
                }
                stmt.execute(params![sno, grp, name])?;
            }
        }
    }
    if let Some(bytes) = src.read_opt("base/EncryptedSNOs.dat.json")? {
        let v: Value =
            serde_json::from_slice(&bytes).context("reading base/EncryptedSNOs.dat.json")?;
        let mut stmt = tx.prepare(
            "INSERT INTO toc(sno, grp, name, encrypted, key_id) VALUES (?1, ?2, NULL, 1, ?3)
             ON CONFLICT(sno) DO UPDATE SET encrypted = 1, key_id = excluded.key_id",
        )?;
        for (sno, entry) in v.as_object().into_iter().flatten() {
            let Ok(sno) = sno.parse::<i64>() else {
                continue;
            };
            let grp = entry.get(0).and_then(Value::as_i64);
            let key = entry.get(1).and_then(Value::as_str);
            stmt.execute(params![sno, grp, key])?;
            counts.encrypted += 1;
        }
    }
    tx.commit()?;
    Ok(counts)
}

fn resolve_ref_status(conn: &Connection) -> Result<()> {
    conn.execute_batch(&format!(
        r#"
        DROP TABLE IF EXISTS temp.dst_status;
        CREATE TEMP TABLE dst_status (dst INTEGER PRIMARY KEY, st INTEGER NOT NULL);
        INSERT INTO dst_status(dst, st)
          SELECT d.dst,
            CASE WHEN EXISTS (SELECT 1 FROM file f WHERE f.sno = d.dst) THEN {ok}
                 WHEN EXISTS (SELECT 1 FROM toc t WHERE t.sno = d.dst AND t.encrypted = 1) THEN {enc}
                 WHEN EXISTS (SELECT 1 FROM toc t WHERE t.sno = d.dst AND t.name IS NOT NULL) THEN {nexp}
                 ELSE {missing} END
          FROM (SELECT DISTINCT dst FROM sno_ref) AS d;
        BEGIN;
        UPDATE sno_ref SET status = {ok}
          WHERE status <> {ok} AND dst IN (SELECT dst FROM dst_status WHERE st = {ok});
        UPDATE sno_ref SET status = (SELECT st FROM dst_status s WHERE s.dst = sno_ref.dst)
          WHERE status NOT IN ({enc}, {repl})
            AND dst IN (SELECT dst FROM dst_status WHERE st <> {ok});
        COMMIT;
        DROP TABLE temp.dst_status;
        "#,
        ok = status::OK,
        enc = status::ENCRYPTED,
        repl = status::REPLACED,
        nexp = status::NOT_EXPORTED,
        missing = status::MISSING,
    ))?;
    Ok(())
}

/// StringList files are named `<Group>_<Entity>` (with a few aliases such as `Conv_` for Conversation).
fn link_string_lists(conn: &mut Connection, groups: &Groups) -> Result<()> {
    let Some(stl_group) = groups.id_of("StringList") else {
        return Ok(());
    };
    let aliases: HashMap<&str, &str> = [("conv", "Conversation")].into_iter().collect();
    let lists: Vec<(i64, String)> = {
        let mut stmt = conn.prepare("SELECT id, name FROM file WHERE grp = ?1")?;
        stmt.query_map([stl_group], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?
    };
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM strlist", [])?;
    {
        let mut find = tx.prepare(
            "SELECT id FROM file WHERE grp = ?1 AND name = ?2 COLLATE NOCASE ORDER BY id LIMIT 1",
        )?;
        let mut insert =
            tx.prepare("INSERT OR REPLACE INTO strlist(stl, entity) VALUES (?1, ?2)")?;
        for (stl, name) in &lists {
            let Some((prefix, rest)) = name.split_once('_') else {
                continue;
            };
            let lower = prefix.to_ascii_lowercase();
            let group_name = aliases.get(lower.as_str()).copied().unwrap_or(prefix);
            let Some(group) = groups.id_of(group_name) else {
                continue;
            };
            if let Some(entity) = find
                .query_row(params![group, rest], |r| r.get::<_, i64>(0))
                .optional()?
            {
                insert.execute(params![stl, entity])?;
            }
        }
    }
    tx.execute(
        "UPDATE file SET display = NULL WHERE display IS NOT NULL",
        [],
    )?;
    tx.execute(
        "UPDATE file SET display = x.text
           FROM (SELECT s.entity AS entity, MIN(l.text) AS text
                   FROM strlist s JOIN label l ON l.file = s.stl
                  WHERE l.label = 'Name' AND l.text <> ''
                  GROUP BY s.entity) AS x
          WHERE file.id = x.entity",
        [],
    )?;
    tx.commit()?;
    Ok(())
}

/// Checks a finished index against `outgoingSnoReferences.json` (d4data's own file-level graph).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeReport {
    pub theirs: u64,
    pub ours: u64,
    pub both: u64,
    /// Edges d4data lists that we didn't find (first few, as (src, dst) SNOs).
    pub only_theirs: u64,
    pub only_ours: u64,
    pub sample_only_theirs: Vec<(i64, i64)>,
    pub sample_only_ours: Vec<(i64, i64)>,
}

/// Logs how the index compares with d4data's own helper files (shown under "Show log" in the app).
fn run_checks(conn: &Connection, src: &Source, toc_named: i64) -> Result<()> {
    if src.exists(OUTGOING) {
        match validate_edges(conn, src) {
            Ok(r) if r.only_theirs == 0 && r.only_ours == 0 => schema::log(
                conn,
                "info",
                &format!(
                    "check: all {} file-to-file references match outgoingSnoReferences.json",
                    r.both
                ),
            )?,
            Ok(r) => schema::log(
                conn,
                "warn",
                &format!(
                    "check: references differ from outgoingSnoReferences.json: {} match, {} only there (e.g. {:?}), {} only here (e.g. {:?})",
                    r.both, r.only_theirs, r.sample_only_theirs, r.only_ours, r.sample_only_ours
                ),
            )?,
            Err(e) => schema::log(
                conn,
                "warn",
                &format!("check: couldn't compare references: {e:#}"),
            )?,
        }
    }
    if toc_named > 0 {
        let missing: i64 = conn.query_row(
            "SELECT COUNT(*) FROM toc t WHERE t.name IS NOT NULL AND t.encrypted = 0
               AND NOT EXISTS (SELECT 1 FROM file f WHERE f.sno = t.sno)",
            [],
            |r| r.get(0),
        )?;
        schema::log(
            conn,
            "info",
            &format!(
                "check: {toc_named} named files in CoreTOC; {missing} of them have no exported JSON"
            ),
        )?;
    }
    Ok(())
}

const OUTGOING: &str = "outgoingSnoReferences.json";

pub fn validate_edges(conn: &Connection, src: &Source) -> Result<EdgeReport> {
    let Some(bytes) = src.read_opt(OUTGOING)? else {
        bail!("{} not found", src.root().join(OUTGOING).display());
    };
    let v: Value = serde_json::from_slice(&bytes)?;
    let mut theirs: HashSet<(i64, i64)> = HashSet::new();
    for (src, dsts) in v.as_object().into_iter().flatten() {
        let Ok(src) = src.parse::<i64>() else {
            continue;
        };
        for d in dsts.as_array().into_iter().flatten() {
            if let Some(d) = d.as_i64() {
                theirs.insert((src, d));
            }
        }
    }
    let mut ours: HashSet<(i64, i64)> = HashSet::new();
    let mut stmt =
        conn.prepare("SELECT DISTINCT f.sno, r.dst FROM sno_ref r JOIN file f ON f.id = r.src")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?;
    for row in rows {
        ours.insert(row?);
    }
    let both = theirs.intersection(&ours).count() as u64;
    let mut only_theirs: Vec<_> = theirs.difference(&ours).copied().collect();
    let mut only_ours: Vec<_> = ours.difference(&theirs).copied().collect();
    only_theirs.sort_unstable();
    only_ours.sort_unstable();
    Ok(EdgeReport {
        theirs: theirs.len() as u64,
        ours: ours.len() as u64,
        both,
        only_theirs: only_theirs.len() as u64,
        only_ours: only_ours.len() as u64,
        sample_only_theirs: only_theirs.into_iter().take(20).collect(),
        sample_only_ours: only_ours.into_iter().take(20).collect(),
    })
}
