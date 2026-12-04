//! Texture captures: a record of every texture in an install at one moment, so later patches can be compared.
//!
//! A capture keeps, for every Texture SNO of a build, the content keys of its `payload` and `paylow` (from the
//! install's ENCODING table: no decoding, encrypted ones included), plus a small copy of the watched textures (the
//! stored mip bytes of the largest mip no bigger than `max_side`, zstd-compressed). Comparing two captures lists
//! the textures whose content changed and, for kept copies, outlines the changed regions.
//!
//! Captures live in `<home>/captures/<id>/capture.sqlite`; the watch settings in `<home>/texture-watch.json`.
//! Both name game files, so they never go in the repo.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use anyhow::{Context, Result, bail};
use regex::Regex;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::assets::{Assets, SharedPayloads};
use crate::casc::{CKey, Casc, EKey, PayloadKind, hex};
use crate::source::Source;
use crate::tex::{self, Codec, Image, TextureDoc};

pub const CAPTURES_DIR: &str = "captures";
pub const WATCH_FILE: &str = "texture-watch.json";
const DB_FILE: &str = "capture.sqlite";
/// Bump when the capture tables change (older captures still list, but won't compare with newer ones).
pub const CAPTURE_VERSION: i64 = 1;

/// Which textures get a small copy kept, and how big.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatchSettings {
    /// Name patterns (`*` any text, `?` one character), case ignored.
    pub patterns: Vec<String>,
    /// Texture SNOs added by hand.
    #[serde(default)]
    pub extra: Vec<i64>,
    /// The longest side of a kept copy.
    #[serde(default = "default_side")]
    pub max_side: u32,
}

fn default_side() -> u32 {
    256
}

impl Default for WatchSettings {
    fn default() -> Self {
        // the world map's painted art
        WatchSettings {
            patterns: vec!["zmap_*".into()],
            extra: Vec::new(),
            max_side: default_side(),
        }
    }
}

pub fn load_watch(home: &Path) -> WatchSettings {
    std::fs::read_to_string(home.join(WATCH_FILE))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

pub fn save_watch(home: &Path, w: &WatchSettings) -> Result<()> {
    if !(16..=2048).contains(&w.max_side) {
        bail!("the kept size must be 16 to 2048 pixels");
    }
    patterns_regex(&w.patterns)?;
    std::fs::create_dir_all(home)?;
    crate::util::write_atomic(
        &home.join(WATCH_FILE),
        serde_json::to_string_pretty(w)?.as_bytes(),
    )
}

/// One case-insensitive regex for a list of name patterns; None when the list is empty.
pub fn patterns_regex(patterns: &[String]) -> Result<Option<Regex>> {
    let parts: Vec<String> = patterns
        .iter()
        .map(|p| p.trim())
        .filter(|p| !p.is_empty())
        .map(|p| {
            let mut r = String::new();
            for c in p.chars() {
                match c {
                    '*' => r.push_str(".*"),
                    '?' => r.push('.'),
                    c => r.push_str(&regex::escape(&c.to_string())),
                }
            }
            r
        })
        .collect();
    if parts.is_empty() {
        return Ok(None);
    }
    Ok(Some(Regex::new(&format!("(?i)^(?:{})$", parts.join("|")))?))
}

/// What a capture is.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CaptureInfo {
    pub id: String,
    pub label: String,
    /// The indexed build that named the textures.
    pub build_id: String,
    pub build_label: String,
    /// The install's version and build key.
    pub version: String,
    pub build_key: String,
    pub install: String,
    /// Unix seconds.
    pub created: i64,
    pub textures: i64,
    /// Textures whose keys are content keys (the rest fall back to encoding keys).
    pub content_keyed: i64,
    pub kept: i64,
    pub kept_bytes: i64,
    /// Kept copies that couldn't be made (unsupported format, encrypted…).
    pub kept_failed: i64,
    pub max_side: u32,
    pub patterns: Vec<String>,
    pub elapsed_ms: u64,
    pub format: i64,
}

fn dir(home: &Path) -> PathBuf {
    home.join(CAPTURES_DIR)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn db_path(home: &Path, id: &str) -> Result<PathBuf> {
    if !valid_id(id) {
        bail!("not a capture id: {id}");
    }
    Ok(dir(home).join(id).join(DB_FILE))
}

fn read_info(conn: &Connection) -> Result<CaptureInfo> {
    let json: String = conn.query_row("SELECT value FROM meta WHERE key = 'info'", [], |r| {
        r.get(0)
    })?;
    Ok(serde_json::from_str(&json)?)
}

fn open(home: &Path, id: &str) -> Result<Connection> {
    let p = db_path(home, id)?;
    if !p.exists() {
        bail!("no capture {id}");
    }
    let conn = Connection::open_with_flags(&p, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    Ok(conn)
}

/// Every finished capture, oldest first.
pub fn list(home: &Path) -> Result<Vec<CaptureInfo>> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir(home)) else {
        return Ok(out);
    };
    for e in entries.flatten() {
        let id = e.file_name().to_string_lossy().into_owned();
        if !valid_id(&id) {
            continue;
        }
        match open(home, &id).and_then(|c| read_info(&c)) {
            Ok(i) => out.push(i),
            Err(err) => log::warn!(target: "index", "skipped texture capture {id}: {err:#}"),
        }
    }
    out.sort_by_key(|c| c.created);
    Ok(out)
}

pub fn remove(home: &Path, id: &str) -> Result<()> {
    let p = db_path(home, id)?;
    match std::fs::remove_dir_all(p.parent().context("capture folder")?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// What to capture.
pub struct CaptureRequest<'a> {
    pub home: &'a Path,
    pub label: &'a str,
    pub build_id: &'a str,
    pub build_label: &'a str,
    pub conn: &'a Connection,
    pub src: &'a Source,
    /// The opened install.
    pub casc: &'a Casc,
    pub watch: &'a WatchSettings,
}

/// Keys of a payload: `c` + content keys when every span has one, else `e` + encoding keys.
fn key_text(
    spans: &[crate::casc::Span],
    ckeys: &std::collections::HashMap<EKey, CKey>,
) -> (String, bool) {
    if spans.iter().all(|s| ckeys.contains_key(&s.ekey)) {
        let mut t = String::from("c");
        for s in spans {
            t.push_str(&hex(&ckeys[&s.ekey]));
        }
        (t, true)
    } else {
        let mut t = String::from("e");
        for s in spans {
            t.push_str(&hex(&s.ekey));
        }
        (t, false)
    }
}

/// Format, width, height, level and the stored bytes of one mip, or why it couldn't be read.
type MipBytes = std::result::Result<(u32, u32, u32, usize, Vec<u8>), String>;

/// The stored bytes of the largest mip no bigger than `max_side` (falling back to larger ones when the low mips
/// aren't there).
fn mip_bytes(assets: &Assets, sno: i64, max_side: u32) -> Result<MipBytes> {
    let Some((_, doc)) = assets.json::<TextureDoc>(sno)? else {
        return Ok(Err("not in this export".into()));
    };
    let Some(codec) = Codec::of(doc.format) else {
        return Ok(Err(tex::TexError::Unsupported(doc.format).to_string()));
    };
    let src = assets.payload_sno(sno, doc.payload_override.as_deref())?;
    let mips = doc.mips();
    let Some(want) = doc.pick(max_side) else {
        return Ok(Err("no mips".into()));
    };
    let mut last = String::from("no mips");
    for mip in mips[..=want.level].iter().rev() {
        let kind = if mip.low {
            PayloadKind::Paylow
        } else {
            PayloadKind::Payload
        };
        match assets.payload(src, kind) {
            Ok(data) => {
                let size = codec.mip_bytes(mip.width, mip.height);
                match data.get(mip.offset..mip.offset + size) {
                    Some(b) => {
                        return Ok(Ok((
                            doc.format,
                            mip.width,
                            mip.height,
                            mip.level,
                            b.to_vec(),
                        )));
                    }
                    None => last = "mip past the end of its payload".into(),
                }
            }
            Err(p) => last = format!("{}: {}", p.kind, p.detail),
        }
    }
    Ok(Err(last))
}

const SCHEMA: &str = "
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE tex (sno INTEGER PRIMARY KEY, name TEXT NOT NULL, payload TEXT, paylow TEXT);
CREATE TABLE img (sno INTEGER PRIMARY KEY, format INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
                  level INTEGER NOT NULL, data BLOB NOT NULL);
CREATE TABLE img_fail (sno INTEGER PRIMARY KEY, why TEXT NOT NULL);
";

/// Takes a capture. `progress(stage, done, total)`; a cancel removes what was written.
pub fn capture(
    req: &CaptureRequest,
    cancel: &AtomicBool,
    progress: &dyn Fn(&str, usize, usize),
) -> Result<CaptureInfo> {
    let t0 = Instant::now();
    let casc = req.casc;
    let tex_grp: Option<i64> = req
        .conn
        .query_row("SELECT id FROM grp WHERE name = 'Texture'", [], |r| {
            r.get(0)
        })
        .optional()?;
    let Some(tex_grp) = tex_grp else {
        bail!("this build has no Texture group")
    };
    let textures: Vec<(i64, String)> = req
        .conn
        .prepare("SELECT sno, coalesce(name, '') FROM toc WHERE grp = ?1 ORDER BY sno")?
        .query_map([tex_grp], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut wanted: HashSet<EKey> = HashSet::new();
    for (sno, _) in &textures {
        for kind in [PayloadKind::Payload, PayloadKind::Paylow] {
            if let Some(spans) = casc.spans(kind, *sno as u32) {
                wanted.extend(spans.iter().map(|s| s.ekey));
            }
        }
    }
    progress("keys", 0, 1);
    let ckeys = match casc.content_keys(&wanted) {
        Ok(k) => k,
        Err(e) => {
            log::warn!(target: "index", "texture capture: no content keys ({e}); using encoding keys");
            Default::default()
        }
    };
    let created = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let slug: String = crate::util::slugify(req.label).chars().take(40).collect();
    let id = format!(
        "{}-{:x}",
        if slug.is_empty() {
            "capture"
        } else {
            slug.as_str()
        },
        created.as_nanos() & 0xffff_ffff
    )
    .trim_start_matches('-')
    .to_string();
    let path = db_path(req.home, &id)?;
    let folder = path.parent().context("capture folder")?.to_path_buf();
    std::fs::create_dir_all(&folder)?;
    let result = (|| -> Result<CaptureInfo> {
        let mut db = Connection::open(&path)?;
        db.execute_batch("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;")?;
        db.execute_batch(SCHEMA)?;
        let watch = patterns_regex(&req.watch.patterns)?;
        let extra: HashSet<i64> = req.watch.extra.iter().copied().collect();
        let mut keep: Vec<i64> = Vec::new();
        let mut content_keyed = 0i64;
        let mut listed = 0i64;
        {
            let tx = db.transaction()?;
            {
                let mut ins = tx.prepare(
                    "INSERT INTO tex (sno, name, payload, paylow) VALUES (?1, ?2, ?3, ?4)",
                )?;
                for (i, (sno, name)) in textures.iter().enumerate() {
                    if i % 20_000 == 0 {
                        if cancel.load(Ordering::Relaxed) {
                            bail!("cancelled");
                        }
                        progress("keys", i, textures.len());
                    }
                    let p = casc
                        .spans(PayloadKind::Payload, *sno as u32)
                        .map(|s| key_text(s, &ckeys));
                    let l = casc
                        .spans(PayloadKind::Paylow, *sno as u32)
                        .map(|s| key_text(s, &ckeys));
                    if p.is_none() && l.is_none() {
                        continue;
                    }
                    listed += 1;
                    if p.as_ref().is_none_or(|k| k.1) && l.as_ref().is_none_or(|k| k.1) {
                        content_keyed += 1;
                    }
                    ins.execute(params![sno, name, p.map(|k| k.0), l.map(|k| k.0)])?;
                    if extra.contains(sno) || watch.as_ref().is_some_and(|w| w.is_match(name)) {
                        keep.push(*sno);
                    }
                }
            }
            tx.commit()?;
        }
        let shared = SharedPayloads::default();
        let assets = Assets::new(req.conn, req.src, Some(casc), &shared);
        let (mut kept, mut kept_bytes, mut kept_failed) = (0i64, 0i64, 0i64);
        {
            let tx = db.transaction()?;
            {
                let mut ins = tx.prepare(
                    "INSERT INTO img (sno, format, width, height, level, data) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                )?;
                let mut fail = tx.prepare("INSERT INTO img_fail (sno, why) VALUES (?1, ?2)")?;
                let mut last = Instant::now();
                for (i, sno) in keep.iter().enumerate() {
                    if cancel.load(Ordering::Relaxed) {
                        bail!("cancelled");
                    }
                    if last.elapsed().as_millis() >= 150 {
                        last = Instant::now();
                        progress("copies", i, keep.len());
                    }
                    match mip_bytes(&assets, *sno, req.watch.max_side)? {
                        Ok((format, w, h, level, bytes)) => {
                            let z = zstd::bulk::compress(&bytes, 3)?;
                            kept_bytes += z.len() as i64;
                            kept += 1;
                            ins.execute(params![sno, format, w, h, level as i64, z])?;
                        }
                        Err(why) => {
                            kept_failed += 1;
                            fail.execute(params![sno, why])?;
                        }
                    }
                }
            }
            tx.commit()?;
        }
        let info = CaptureInfo {
            id: id.clone(),
            label: req.label.to_string(),
            build_id: req.build_id.to_string(),
            build_label: req.build_label.to_string(),
            version: casc.info.version.clone(),
            build_key: casc.info.build_key.clone(),
            install: casc.install.display().to_string(),
            created: created.as_secs() as i64,
            textures: listed,
            content_keyed,
            kept,
            kept_bytes,
            kept_failed,
            max_side: req.watch.max_side,
            patterns: req.watch.patterns.clone(),
            elapsed_ms: t0.elapsed().as_millis() as u64,
            format: CAPTURE_VERSION,
        };
        db.execute(
            "INSERT INTO meta (key, value) VALUES ('info', ?1)",
            [serde_json::to_string(&info)?],
        )?;
        progress("done", 1, 1);
        Ok(info)
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&folder);
    } else if let Ok(i) = &result {
        log::info!(
            target: "index",
            "texture capture {}: {} textures ({} by content key), {} copies kept, {:.1} s",
            i.label,
            i.textures,
            i.content_keyed,
            i.kept,
            i.elapsed_ms as f64 / 1000.0
        );
    }
    result
}

// ---- comparing ------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffCounts {
    pub same: i64,
    /// Content keys differ: the pixels changed.
    pub changed: i64,
    /// Only encoding keys to compare, and they differ: maybe the same pixels compressed again.
    pub recoded: i64,
    pub added: i64,
    pub removed: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffRow {
    pub sno: i64,
    pub name: String,
    /// changed / recoded / added / removed / same.
    pub status: String,
    /// Which mips changed: payload (the large mip), paylow (the small ones) or both.
    pub parts: String,
    /// Both captures kept a copy, so the changed regions can be shown.
    pub kept: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureDiff {
    pub a: CaptureInfo,
    pub b: CaptureInfo,
    pub counts: DiffCounts,
    /// Changed textures that both captures kept a copy of.
    pub kept_changed: i64,
    pub rows: Vec<DiffRow>,
    pub total: i64,
    pub elapsed_ms: u64,
}

pub struct DiffFilter<'a> {
    /// changed / recoded / added / removed / same; None = everything but same.
    pub status: Option<&'a str>,
    pub name: Option<&'a str>,
    pub kept_only: bool,
}

/// Compares capture `a` (older) with `b` (newer).
pub fn compare(
    home: &Path,
    a: &str,
    b: &str,
    filter: &DiffFilter,
    offset: i64,
    limit: i64,
) -> Result<CaptureDiff> {
    let t0 = Instant::now();
    let conn = Connection::open_in_memory()?;
    conn.execute("ATTACH DATABASE ?1 AS a", [db_uri(home, a)?])?;
    conn.execute("ATTACH DATABASE ?1 AS b", [db_uri(home, b)?])?;
    let ia: String = conn.query_row("SELECT value FROM a.meta WHERE key = 'info'", [], |r| {
        r.get(0)
    })?;
    let ib: String = conn.query_row("SELECT value FROM b.meta WHERE key = 'info'", [], |r| {
        r.get(0)
    })?;
    let (ia, ib): (CaptureInfo, CaptureInfo) =
        (serde_json::from_str(&ia)?, serde_json::from_str(&ib)?);
    // one row per texture in either capture, with its status
    conn.execute_batch(
        "CREATE TEMP TABLE d AS
         SELECT x.sno, coalesce(nb, na) AS name,
           CASE WHEN na IS NULL THEN 'added' WHEN nb IS NULL THEN 'removed'
                WHEN coalesce(pa,'') = coalesce(pb,'') AND coalesce(la,'') = coalesce(lb,'') THEN 'same'
                WHEN (pa LIKE 'e%' OR pb LIKE 'e%' OR la LIKE 'e%' OR lb LIKE 'e%') THEN 'recoded'
                ELSE 'changed' END AS status,
           CASE WHEN coalesce(pa,'') <> coalesce(pb,'') AND coalesce(la,'') <> coalesce(lb,'') THEN 'both'
                WHEN coalesce(pa,'') <> coalesce(pb,'') THEN 'payload'
                WHEN coalesce(la,'') <> coalesce(lb,'') THEN 'paylow' ELSE '' END AS parts,
           (EXISTS (SELECT 1 FROM a.img WHERE sno = x.sno) AND EXISTS (SELECT 1 FROM b.img WHERE sno = x.sno)) AS kept
         FROM (SELECT ta.sno, ta.name AS na, ta.payload AS pa, ta.paylow AS la, tb.name AS nb, tb.payload AS pb, tb.paylow AS lb
               FROM a.tex ta LEFT JOIN b.tex tb ON tb.sno = ta.sno
               UNION ALL
               SELECT tb.sno, NULL, NULL, NULL, tb.name, tb.payload, tb.paylow
               FROM b.tex tb WHERE NOT EXISTS (SELECT 1 FROM a.tex WHERE sno = tb.sno)) x;",
    )?;
    let mut counts = DiffCounts::default();
    for (status, n) in conn
        .prepare("SELECT status, count(*) FROM d GROUP BY status")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?
    {
        match status.as_str() {
            "same" => counts.same = n,
            "changed" => counts.changed = n,
            "recoded" => counts.recoded = n,
            "added" => counts.added = n,
            "removed" => counts.removed = n,
            _ => {}
        }
    }
    let kept_changed: i64 = conn.query_row(
        "SELECT count(*) FROM d WHERE status IN ('changed', 'recoded') AND kept",
        [],
        |r| r.get(0),
    )?;
    let mut sql = String::from("FROM d WHERE 1");
    let mut args: Vec<String> = Vec::new();
    match filter.status {
        Some(s) => {
            sql.push_str(" AND status = ?");
            args.push(s.to_string());
        }
        None => sql.push_str(" AND status <> 'same'"),
    }
    if let Some(n) = filter.name.filter(|n| !n.trim().is_empty()) {
        sql.push_str(" AND name LIKE ? ESCAPE '\\'");
        args.push(format!(
            "%{}%",
            n.trim()
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        ));
    }
    if filter.kept_only {
        sql.push_str(" AND kept");
    }
    let total: i64 = conn.query_row(
        &format!("SELECT count(*) {sql}"),
        rusqlite::params_from_iter(args.iter()),
        |r| r.get(0),
    )?;
    let rows = conn
        .prepare(&format!(
            "SELECT sno, name, status, parts, kept {sql}
             ORDER BY kept DESC, CASE status WHEN 'changed' THEN 0 WHEN 'added' THEN 1 WHEN 'removed' THEN 2 ELSE 3 END, name
             LIMIT {} OFFSET {}",
            limit.clamp(1, 5000),
            offset.max(0)
        ))?
        .query_map(rusqlite::params_from_iter(args.iter()), |r| {
            Ok(DiffRow {
                sno: r.get(0)?,
                name: r.get(1)?,
                status: r.get(2)?,
                parts: r.get(3)?,
                kept: r.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(CaptureDiff {
        a: ia,
        b: ib,
        counts,
        kept_changed,
        rows,
        total,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    })
}

fn db_uri(home: &Path, id: &str) -> Result<String> {
    let p = db_path(home, id)?;
    if !p.exists() {
        bail!("no capture {id}");
    }
    Ok(p.display().to_string())
}

/// A capture's kept copy of a texture, decoded.
pub fn kept_image(home: &Path, id: &str, sno: i64) -> Result<Option<Image>> {
    let conn = open(home, id)?;
    let row: Option<(u32, u32, u32, Vec<u8>)> = conn
        .query_row(
            "SELECT format, width, height, data FROM img WHERE sno = ?1",
            [sno],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((format, w, h, z)) = row else {
        return Ok(None);
    };
    let codec = Codec::of(format).context("format not decodable")?;
    let bytes = zstd::bulk::decompress(&z, codec.mip_bytes(w, h).max(1) * 2)?;
    Ok(Some(tex::decode(format, w, h, &bytes)?))
}

/// The changed regions between two copies of one texture.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Regions {
    pub width: u32,
    pub height: u32,
    /// x0, y0, x1, y1 in pixels of the copies (end exclusive).
    pub boxes: Vec<[u32; 4]>,
    /// Share of pixels that changed.
    pub changed: f64,
    pub note: Option<String>,
}

/// How far apart two pixels must be (largest channel difference) to count as changed. Block compression moves
/// values by a few steps, so small differences are left out.
const PIXEL_THRESHOLD: u8 = 24;
const CELL: u32 = 4;

/// Boxes around the changed pixels: cells of 4×4 with a changed pixel, joined with their neighbours (8-way,
/// one cell of slack), one box per group.
pub fn changed_regions(a: &Image, b: &Image) -> Regions {
    if a.width != b.width || a.height != b.height {
        return Regions {
            width: b.width,
            height: b.height,
            boxes: vec![[0, 0, b.width, b.height]],
            changed: 1.0,
            note: Some(format!(
                "size changed: {}×{} → {}×{}",
                a.width, a.height, b.width, b.height
            )),
        };
    }
    let (w, h) = (a.width, a.height);
    let (cw, ch) = (w.div_ceil(CELL), h.div_ceil(CELL));
    let mut cells = vec![false; (cw * ch) as usize];
    let mut changed = 0u64;
    for y in 0..h {
        for x in 0..w {
            let i = ((y * w + x) * 4) as usize;
            let d = (0..4)
                .map(|k| a.rgba[i + k].abs_diff(b.rgba[i + k]))
                .max()
                .unwrap_or(0);
            if d > PIXEL_THRESHOLD {
                changed += 1;
                cells[((y / CELL) * cw + x / CELL) as usize] = true;
            }
        }
    }
    let mut seen = vec![false; cells.len()];
    let mut boxes = Vec::new();
    for start in 0..cells.len() {
        if !cells[start] || seen[start] {
            continue;
        }
        let (mut x0, mut y0, mut x1, mut y1) = (u32::MAX, u32::MAX, 0, 0);
        let mut stack = vec![start];
        seen[start] = true;
        while let Some(c) = stack.pop() {
            let (cx, cy) = (c as u32 % cw, c as u32 / cw);
            x0 = x0.min(cx);
            y0 = y0.min(cy);
            x1 = x1.max(cx);
            y1 = y1.max(cy);
            for dy in -2i64..=2 {
                for dx in -2i64..=2 {
                    let (nx, ny) = (cx as i64 + dx, cy as i64 + dy);
                    if nx < 0 || ny < 0 || nx >= cw as i64 || ny >= ch as i64 {
                        continue;
                    }
                    let n = (ny as u32 * cw + nx as u32) as usize;
                    if cells[n] && !seen[n] {
                        seen[n] = true;
                        stack.push(n);
                    }
                }
            }
        }
        boxes.push([
            x0 * CELL,
            y0 * CELL,
            ((x1 + 1) * CELL).min(w),
            ((y1 + 1) * CELL).min(h),
        ]);
    }
    boxes.sort_by_key(|b| std::cmp::Reverse((b[2] - b[0]) * (b[3] - b[1])));
    Regions {
        width: w,
        height: h,
        boxes,
        changed: changed as f64 / (w as f64 * h as f64).max(1.0),
        note: None,
    }
}

/// The changed regions of one texture between two captures' kept copies.
pub fn regions(home: &Path, a: &str, b: &str, sno: i64) -> Result<Option<Regions>> {
    let (Some(ia), Some(ib)) = (kept_image(home, a, sno)?, kept_image(home, b, sno)?) else {
        return Ok(None);
    };
    Ok(Some(changed_regions(&ia, &ib)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn img(w: u32, h: u32, f: impl Fn(u32, u32) -> u8) -> Image {
        let mut rgba = Vec::new();
        for y in 0..h {
            for x in 0..w {
                let v = f(x, y);
                rgba.extend_from_slice(&[v, v, v, 255]);
            }
        }
        Image {
            width: w,
            height: h,
            rgba,
        }
    }

    #[test]
    fn outlines_changed_regions() {
        let a = img(64, 64, |x, y| ((x + y) % 7) as u8 * 10);
        // a block painted over, plus a one-step change everywhere (compression noise)
        let b = img(64, 64, |x, y| {
            if (8..20).contains(&x) && (40..50).contains(&y) {
                250
            } else {
                ((x + y) % 7) as u8 * 10 + 3
            }
        });
        let r = changed_regions(&a, &b);
        assert_eq!(r.boxes, vec![[8, 40, 20, 52]], "{r:?}");
        assert!((r.changed - 120.0 / 4096.0).abs() < 1e-9);
        assert!(changed_regions(&a, &a).boxes.is_empty());
        let c = changed_regions(&a, &img(32, 32, |_, _| 0));
        assert!(c.note.unwrap().contains("size changed"));
    }

    #[test]
    fn name_patterns() {
        let r = patterns_regex(&["zmap_*".into(), "Test?Icon".into()])
            .unwrap()
            .unwrap();
        assert!(r.is_match("ZMAP_Test_World_01_02"));
        assert!(r.is_match("Test_Icon"));
        assert!(!r.is_match("mmap_Test"));
        assert!(!r.is_match("a.zmap_x"));
        assert!(patterns_regex(&[" ".into()]).unwrap().is_none());
    }
}
