//! Read-only access to a Diablo IV install's CASC storage.
//!
//! The chain is `.build.info` → build config → local indexes (`Data\data\*.idx`) → archives (`data.NNN`)
//! → BLTE → TVFS, down to `base:payload\<SNO>` and `base:paylow\<SNO>` (the binary payloads that the JSON
//! export describes: textures, meshes, heightfields, instance groups).
//!
//! The format follows CascLib (MIT, Ladislav Zezula), the reference implementation of CASC. Files are only
//! opened for reading, with Windows' default share flags, so a running game or Battle.net isn't disturbed.
//! Encrypted BLTE blocks are never decrypted: reading one returns [`CascError::Encrypted`] with its key name.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::Serialize;

/// The first 9 bytes of an encoding key: what local indexes and TVFS store.
pub type EKey = [u8; 9];

const LOCAL_HEADER: usize = 30;
const FOLDER_NODE: u32 = 0x8000_0000;

/// Why a file couldn't be read.
#[derive(Debug)]
pub enum CascError {
    /// The install doesn't list this file.
    Missing,
    /// Listed, but its data isn't in local storage (not downloaded).
    NotLocal,
    /// A block is encrypted with this key (key name in hex). Never decrypted.
    Encrypted {
        key: String,
    },
    /// A block uses a BLTE mode this reader doesn't handle.
    Unsupported(String),
    /// The storage doesn't look the way CASC should.
    Corrupt(String),
    Io(std::io::Error),
}

impl fmt::Display for CascError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CascError::Missing => write!(f, "not in this install"),
            CascError::NotLocal => write!(f, "listed but not downloaded"),
            CascError::Encrypted { key } => write!(f, "encrypted (key {key})"),
            CascError::Unsupported(what) => write!(f, "unsupported: {what}"),
            CascError::Corrupt(what) => write!(f, "unreadable storage: {what}"),
            CascError::Io(err) => write!(f, "{err}"),
        }
    }
}

impl std::error::Error for CascError {}

impl From<std::io::Error> for CascError {
    fn from(err: std::io::Error) -> Self {
        CascError::Io(err)
    }
}

impl CascError {
    /// Short machine-readable kind for the UI and CLI.
    pub fn kind(&self) -> &'static str {
        match self {
            CascError::Missing => "missing",
            CascError::NotLocal => "notLocal",
            CascError::Encrypted { .. } => "encrypted",
            CascError::Unsupported(_) => "unsupported",
            CascError::Corrupt(_) => "corrupt",
            CascError::Io(_) => "io",
        }
    }
}

fn corrupt(what: impl Into<String>) -> CascError {
    CascError::Corrupt(what.into())
}

// ---- small byte helpers ---------------------------------------------------------------------------------

fn be32(buf: &[u8], at: usize) -> Result<u32, CascError> {
    buf.get(at..at + 4)
        .map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
        .ok_or_else(|| corrupt("truncated"))
}

fn le32(buf: &[u8], at: usize) -> Result<u32, CascError> {
    buf.get(at..at + 4)
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .ok_or_else(|| corrupt("truncated"))
}

fn byte(buf: &[u8], at: usize) -> Result<u8, CascError> {
    buf.get(at).copied().ok_or_else(|| corrupt("truncated"))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) || !s.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
        .collect()
}

fn ekey_of(s: &str) -> Option<EKey> {
    let bytes = unhex(s)?;
    bytes.get(..9)?.try_into().ok()
}

#[cfg(windows)]
fn read_exact_at(file: &File, mut buf: &mut [u8], mut offset: u64) -> std::io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buf.is_empty() {
        match file.seek_read(buf, offset) {
            Ok(0) => return Err(std::io::ErrorKind::UnexpectedEof.into()),
            Ok(n) => {
                buf = &mut buf[n..];
                offset += n as u64;
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[cfg(unix)]
fn read_exact_at(file: &File, buf: &mut [u8], offset: u64) -> std::io::Result<()> {
    use std::os::unix::fs::FileExt;
    file.read_exact_at(buf, offset)
}

// ---- .build.info and configs ----------------------------------------------------------------------------

/// The active row of an install's `.build.info`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BuildInfo {
    pub branch: String,
    pub version: String,
    pub build_key: String,
    pub product: String,
}

/// Reads `<install>\.build.info` and returns its active row.
pub fn read_build_info(install: &Path) -> Result<BuildInfo, CascError> {
    let text = std::fs::read_to_string(install.join(".build.info"))?;
    parse_build_info(&text)
}

/// Parses a `.build.info` table (`Name!TYPE:len|…` header, then pipe-separated rows) and returns the first
/// row with `Active` = 1, or the first row.
pub fn parse_build_info(text: &str) -> Result<BuildInfo, CascError> {
    let mut lines = text.lines().filter(|l| !l.trim().is_empty());
    let head: Vec<&str> = lines
        .next()
        .ok_or_else(|| corrupt(".build.info is empty"))?
        .split('|')
        .map(|h| h.split('!').next().unwrap_or(h).trim())
        .collect();
    let col = |name: &str| head.iter().position(|h| h.eq_ignore_ascii_case(name));
    let rows: Vec<Vec<&str>> = lines.map(|l| l.split('|').collect()).collect();
    let active = col("Active");
    let row = rows
        .iter()
        .find(|r| {
            active
                .and_then(|i| r.get(i))
                .is_some_and(|v| v.trim() == "1")
        })
        .or(rows.first())
        .ok_or_else(|| corrupt(".build.info has no rows"))?;
    let get = |name: &str| {
        col(name)
            .and_then(|i| row.get(i))
            .map(|v| v.trim().to_string())
            .unwrap_or_default()
    };
    let info = BuildInfo {
        branch: get("Branch"),
        version: get("Version"),
        build_key: get("Build Key").to_ascii_lowercase(),
        product: get("Product"),
    };
    if info.build_key.len() != 32 || unhex(&info.build_key).is_none() {
        return Err(corrupt(".build.info has no valid Build Key"));
    }
    Ok(info)
}

/// Parses a CASC config file (`key = value value …` lines).
pub fn parse_config(text: &str) -> HashMap<String, Vec<String>> {
    let mut out = HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once(" = ") {
            out.insert(
                k.trim().to_string(),
                v.split_whitespace().map(str::to_string).collect(),
            );
        }
    }
    out
}

fn config_path(install: &Path, hash: &str) -> Result<PathBuf, CascError> {
    if hash.len() != 32 || unhex(hash).is_none() {
        return Err(corrupt(format!("bad config hash {hash:?}")));
    }
    Ok(install
        .join("Data")
        .join("config")
        .join(&hash[0..2])
        .join(&hash[2..4])
        .join(hash))
}

// ---- local indexes --------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Loc {
    archive: u16,
    offset: u32,
    /// Includes the 30-byte local header.
    size: u32,
}

/// Parses one `.idx` file (version 7: 9-byte keys, 5-byte locations with 30 offset bits, 4-byte sizes).
fn parse_idx(buf: &[u8], out: &mut Vec<(EKey, Loc)>) -> Result<(), CascError> {
    let hhs = le32(buf, 0)? as usize;
    let version = buf.get(8..10).map(|b| u16::from_le_bytes([b[0], b[1]]));
    if version != Some(7) {
        return Err(corrupt(format!("index version {version:?}, expected 7")));
    }
    let spec = buf.get(12..16).ok_or_else(|| corrupt("index header"))?;
    if spec != [4, 5, 9, 30] {
        return Err(corrupt(format!("index layout {spec:?}")));
    }
    let start = ((8 + hhs + 15) & !15) + 8;
    let size = le32(buf, start - 8)? as usize;
    let entries = buf
        .get(start..start + size)
        .ok_or_else(|| corrupt("index entries truncated"))?;
    out.reserve(size / 18);
    for e in entries.as_chunks::<18>().0 {
        let mut key = [0u8; 9];
        key.copy_from_slice(&e[..9]);
        let v =
            (u64::from(e[9]) << 32) | u64::from(u32::from_be_bytes([e[10], e[11], e[12], e[13]]));
        let loc = Loc {
            archive: (v >> 30) as u16,
            offset: (v & 0x3FFF_FFFF) as u32,
            size: u32::from_le_bytes([e[14], e[15], e[16], e[17]]),
        };
        out.push((key, loc));
    }
    Ok(())
}

/// Loads the newest `.idx` file of each bucket in `Data\data`, sorted by key.
fn load_indexes(data_dir: &Path) -> Result<Vec<(EKey, Loc)>, CascError> {
    let mut best: BTreeMap<String, (u32, PathBuf)> = BTreeMap::new();
    for entry in std::fs::read_dir(data_dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        let Some(stem) = name.strip_suffix(".idx") else {
            continue;
        };
        if stem.len() != 10 || !stem.bytes().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        let bucket = stem[..2].to_string();
        let version = u32::from_str_radix(&stem[2..], 16).unwrap_or(0);
        if best.get(&bucket).is_none_or(|(v, _)| version > *v) {
            best.insert(bucket, (version, entry.path()));
        }
    }
    if best.is_empty() {
        return Err(corrupt(format!("no .idx files in {}", data_dir.display())));
    }
    let mut out = Vec::new();
    for (_, path) in best.values() {
        parse_idx(&std::fs::read(path)?, &mut out)
            .map_err(|e| corrupt(format!("{}: {e}", path.display())))?;
    }
    out.sort_by_key(|(k, _)| *k);
    out.dedup_by_key(|(k, _)| *k);
    Ok(out)
}

struct Archives {
    dir: PathBuf,
    open: Mutex<HashMap<u16, Arc<File>>>,
}

impl Archives {
    fn file(&self, archive: u16) -> Result<Arc<File>, CascError> {
        let mut open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(f) = open.get(&archive) {
            return Ok(f.clone());
        }
        let f = Arc::new(File::open(self.dir.join(format!("data.{archive:03}")))?);
        open.insert(archive, f.clone());
        Ok(f)
    }

    /// The BLTE bytes at `loc`, without the local header.
    fn read(&self, loc: Loc) -> Result<Vec<u8>, CascError> {
        let size = loc.size as usize;
        if size < LOCAL_HEADER + 8 {
            return Err(corrupt("archive entry too small"));
        }
        let file = self.file(loc.archive)?;
        let mut buf = vec![0u8; size - LOCAL_HEADER];
        read_exact_at(&file, &mut buf, u64::from(loc.offset) + LOCAL_HEADER as u64)?;
        Ok(buf)
    }

    fn count(&self) -> usize {
        std::fs::read_dir(&self.dir)
            .map(|rd| {
                rd.filter_map(Result::ok)
                    .filter(|e| {
                        let n = e.file_name().to_string_lossy().to_ascii_lowercase();
                        n.len() == 8
                            && n.starts_with("data.")
                            && n[5..].bytes().all(|c| c.is_ascii_digit())
                    })
                    .count()
            })
            .unwrap_or(0)
    }
}

// ---- BLTE -----------------------------------------------------------------------------------------------

/// Decodes a BLTE stream. Modes `N` (raw) and `Z` (zlib) are handled; an `E` block returns
/// [`CascError::Encrypted`] and is never decrypted.
pub fn blte_decode(buf: &[u8]) -> Result<Vec<u8>, CascError> {
    if buf.len() < 8 || &buf[..4] != b"BLTE" {
        return Err(corrupt("not a BLTE stream"));
    }
    let header = be32(buf, 4)? as usize;
    let mut out = Vec::new();
    if header == 0 {
        decode_block(&buf[8..], None, &mut out)?;
        return Ok(out);
    }
    if header < 12 || header > buf.len() {
        return Err(corrupt("BLTE header size"));
    }
    let count = (be32(buf, 8)? & 0x00FF_FFFF) as usize;
    if 12 + count * 24 > header {
        return Err(corrupt("BLTE block table"));
    }
    let mut total = 0usize;
    for i in 0..count {
        total = total.saturating_add(be32(buf, 12 + i * 24 + 4)? as usize);
    }
    out.reserve(total.min(1 << 30));
    let mut pos = header;
    for i in 0..count {
        let comp = be32(buf, 12 + i * 24)? as usize;
        let dec = be32(buf, 12 + i * 24 + 4)? as usize;
        let block = buf
            .get(pos..pos + comp)
            .ok_or_else(|| corrupt("BLTE block truncated"))?;
        decode_block(block, Some(dec), &mut out)?;
        pos += comp;
    }
    Ok(out)
}

fn decode_block(block: &[u8], dec: Option<usize>, out: &mut Vec<u8>) -> Result<(), CascError> {
    let before = out.len();
    match block.first() {
        Some(b'N') => out.extend_from_slice(&block[1..]),
        Some(b'Z') => {
            flate2::read::ZlibDecoder::new(&block[1..])
                .read_to_end(out)
                .map_err(|e| corrupt(format!("zlib: {e}")))?;
        }
        Some(b'E') => {
            let len = usize::from(byte(block, 1)?);
            let mut name = block
                .get(2..2 + len)
                .ok_or_else(|| corrupt("encrypted block header"))?
                .to_vec();
            name.reverse();
            return Err(CascError::Encrypted { key: hex(&name) });
        }
        Some(m) => {
            return Err(CascError::Unsupported(format!(
                "BLTE mode '{}'",
                *m as char
            )));
        }
        None => return Err(corrupt("empty BLTE block")),
    }
    if let Some(dec) = dec
        && out.len() - before != dec
    {
        return Err(corrupt("BLTE block size mismatch"));
    }
    Ok(())
}

// ---- TVFS -----------------------------------------------------------------------------------------------

/// One span of a TVFS file: an encoding key and the span's content size.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Span {
    pub ekey: EKey,
    pub size: u32,
}

/// Called with each file's path and spans while walking a TVFS table.
type Visit<'v> = dyn FnMut(&[u8], &[Span]) -> Result<(), CascError> + 'v;

struct Tvfs<'a> {
    buf: &'a [u8],
    eks: usize,
    path: (usize, usize),
    vfs: (usize, usize),
    cft: (usize, usize),
    cft_width: usize,
}

impl<'a> Tvfs<'a> {
    fn new(buf: &'a [u8]) -> Result<Self, CascError> {
        if buf.len() < 38 || &buf[..4] != b"TVFS" {
            return Err(corrupt("not a TVFS table"));
        }
        let eks = usize::from(buf[6]);
        if eks < 9 {
            return Err(corrupt("TVFS key size"));
        }
        let table = |at: usize| -> Result<(usize, usize), CascError> {
            let off = be32(buf, at)? as usize;
            let size = be32(buf, at + 4)? as usize;
            if off.checked_add(size).is_none_or(|end| end > buf.len()) {
                return Err(corrupt("TVFS table bounds"));
            }
            Ok((off, off + size))
        };
        let path = table(12)?;
        let vfs = table(20)?;
        let cft = table(28)?;
        let cft_size = cft.1 - cft.0;
        let cft_width = match cft_size {
            s if s > 0xFF_FFFF => 4,
            s if s > 0xFFFF => 3,
            s if s > 0xFF => 2,
            _ => 1,
        };
        Ok(Tvfs {
            buf,
            eks,
            path,
            vfs,
            cft,
            cft_width,
        })
    }

    fn spans(&self, offset: usize, out: &mut Vec<Span>) -> Result<(), CascError> {
        out.clear();
        let mut p = self.vfs.0 + offset;
        if p >= self.vfs.1 {
            return Err(corrupt("TVFS entry offset"));
        }
        let n = byte(self.buf, p)?;
        if !(1..=224).contains(&n) {
            return Err(corrupt("TVFS span count"));
        }
        p += 1;
        for _ in 0..n {
            let size = be32(self.buf, p + 4)?;
            let mut cft_off = 0usize;
            for i in 0..self.cft_width {
                cft_off = (cft_off << 8) | usize::from(byte(self.buf, p + 8 + i)?);
            }
            p += 8 + self.cft_width;
            let at = self.cft.0 + cft_off;
            if at + self.eks > self.cft.1 {
                return Err(corrupt("TVFS key offset"));
            }
            let mut ekey = [0u8; 9];
            ekey.copy_from_slice(&self.buf[at..at + 9]);
            out.push(Span { ekey, size });
        }
        Ok(())
    }

    /// Calls `visit(path, spans)` for every file, with `\` between path parts.
    fn walk(&self, visit: &mut Visit<'_>) -> Result<(), CascError> {
        let mut path = Vec::with_capacity(256);
        let mut spans = Vec::with_capacity(4);
        self.walk_range(self.path.0, self.path.1, &mut path, &mut spans, visit, 0)
    }

    fn walk_range(
        &self,
        mut p: usize,
        end: usize,
        path: &mut Vec<u8>,
        spans: &mut Vec<Span>,
        visit: &mut Visit<'_>,
        depth: usize,
    ) -> Result<(), CascError> {
        if depth > 64 {
            return Err(corrupt("TVFS folders nested too deep"));
        }
        let b = self.buf;
        // like CascLib, names accumulate until a node value, then the path returns to this folder's own
        let base = path.len();
        while p < end {
            // a zero byte before the name: separator
            if b[p] == 0 {
                path.push(b'\\');
                p += 1;
            }
            if p < end && b[p] != 0xFF {
                let len = usize::from(b[p]);
                let name = b
                    .get(p + 1..p + 1 + len)
                    .filter(|_| p + 1 + len <= end)
                    .ok_or_else(|| corrupt("TVFS name"))?;
                path.extend_from_slice(name);
                p += 1 + len;
            }
            // a zero byte after the name, or a name followed directly by another name: separator (once)
            let mut post = false;
            if p < end && b[p] == 0 {
                post = true;
                p += 1;
            }
            let mut value = None;
            if p < end {
                if b[p] == 0xFF {
                    value = Some(be32(b, p + 1)?);
                    p += 5;
                } else {
                    post = true;
                }
            }
            if post {
                path.push(b'\\');
            }
            let Some(value) = value else {
                continue;
            };
            if value & FOLDER_NODE != 0 {
                let size = (value & !FOLDER_NODE) as usize;
                let dir_end = (p + size)
                    .checked_sub(4)
                    .filter(|e| size >= 4 && *e <= end)
                    .ok_or_else(|| corrupt("TVFS folder size"))?;
                self.walk_range(p, dir_end, path, spans, visit, depth + 1)?;
                p = dir_end;
            } else {
                self.spans(value as usize, spans)?;
                visit(path, spans)?;
            }
            path.truncate(base);
        }
        Ok(())
    }
}

// ---- ENCODING -----------------------------------------------------------------------------------------

/// A content key: the MD5 of a file's decoded bytes, the same whichever way it is compressed.
pub type CKey = [u8; 16];

fn be(buf: &[u8], at: usize, n: usize) -> Result<u64, CascError> {
    let b = buf
        .get(at..at + n)
        .ok_or_else(|| corrupt("ENCODING table is cut short"))?;
    Ok(b.iter().fold(0u64, |v, &x| (v << 8) | u64::from(x)))
}

/// Reads the ENCODING table's content-key pages: each encoding key (first 9 bytes) → its content key. With
/// `wanted`, only those encoding keys are kept.
pub fn parse_encoding(
    buf: &[u8],
    wanted: Option<&HashSet<EKey>>,
) -> Result<HashMap<EKey, CKey>, CascError> {
    if buf.len() < 22 || &buf[..2] != b"EN" {
        return Err(corrupt("not an ENCODING table"));
    }
    let ck = buf[3] as usize;
    let ek = buf[4] as usize;
    if ck != 16 || ek < 9 {
        return Err(corrupt(format!("ENCODING key sizes {ck}/{ek}")));
    }
    let page = be(buf, 5, 2)? as usize * 1024;
    let pages = be(buf, 9, 4)? as usize;
    let espec = be(buf, 18, 4)? as usize;
    let index_at = 22 + espec;
    let pages_at = index_at + pages * (ck + 16);
    let mut out = HashMap::new();
    for p in 0..pages {
        let start = pages_at + p * page;
        let end = start + page;
        if end > buf.len() {
            return Err(corrupt("ENCODING page past the end"));
        }
        let mut at = start;
        while at + 6 + ck <= end {
            let count = buf[at] as usize;
            if count == 0 {
                break;
            }
            let ckey: CKey = buf[at + 6..at + 6 + ck]
                .try_into()
                .map_err(|_| corrupt("ENCODING key"))?;
            let mut k = at + 6 + ck;
            for _ in 0..count {
                let e = buf
                    .get(k..k + 9)
                    .ok_or_else(|| corrupt("ENCODING entry past its page"))?;
                let e: EKey = e.try_into().map_err(|_| corrupt("ENCODING key"))?;
                if wanted.is_none_or(|w| w.contains(&e)) {
                    out.insert(e, ckey);
                }
                k += ek;
            }
            at = k;
        }
    }
    Ok(out)
}

// ---- the storage ----------------------------------------------------------------------------------------

/// Which per-SNO table to read: `payload` (full data), `paylow` (the low mips of a texture) or `meta` (the
/// serialized definition that d4data turns into JSON).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PayloadKind {
    Payload,
    Paylow,
    Meta,
}

impl PayloadKind {
    pub fn parse(s: &str) -> Option<Self> {
        match s.to_ascii_lowercase().as_str() {
            "payload" => Some(PayloadKind::Payload),
            "paylow" => Some(PayloadKind::Paylow),
            "meta" => Some(PayloadKind::Meta),
            _ => None,
        }
    }
}

/// What opening the storage found.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CascStats {
    pub index_entries: usize,
    pub archives: usize,
    /// Mount name → whether it was read.
    pub mounts: BTreeMap<String, bool>,
    /// File counts per top folder of the mounts that were read, e.g. `base:payload`.
    pub folders: BTreeMap<String, usize>,
    /// Files outside any mount (the game's own executables and libraries).
    pub root_files: usize,
    pub payloads: usize,
    pub paylows: usize,
    pub metas: usize,
    pub open_ms: u128,
}

/// One span of a file, located in local storage.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpanInfo {
    pub ekey: String,
    pub size: u32,
    /// `None` when the data isn't in local storage.
    pub archive: Option<u16>,
    pub offset: Option<u32>,
    pub encoded_size: Option<u32>,
}

/// An opened install: build info, the local index and the payload tables of the `base` mount.
pub struct Casc {
    pub install: PathBuf,
    pub info: BuildInfo,
    pub stats: CascStats,
    index: Vec<(EKey, Loc)>,
    archives: Archives,
    spans: Vec<Span>,
    payload: HashMap<u32, (u32, u16)>,
    paylow: HashMap<u32, (u32, u16)>,
    meta: HashMap<u32, (u32, u16)>,
    /// Files at the top of the `base` mount (`CoreTOC.dat`, the combined `StringList-…dat` packs…).
    files: HashMap<String, (u32, u16)>,
    /// The ENCODING table's encoding key, from the build config.
    encoding: Option<EKey>,
}

impl Casc {
    /// Opens an install read-only and reads the TVFS tables of the `base` mount (a few seconds).
    pub fn open(install: &Path) -> Result<Casc, CascError> {
        let t0 = Instant::now();
        let info = read_build_info(install)?;
        let config = parse_config(&std::fs::read_to_string(config_path(
            install,
            &info.build_key,
        )?)?);
        let root_key = config
            .get("vfs-root")
            .and_then(|v| v.get(1))
            .and_then(|s| ekey_of(s))
            .ok_or_else(|| corrupt("build config has no vfs-root"))?;
        let mount_keys: HashSet<EKey> = config
            .iter()
            .filter(|(k, _)| {
                k.strip_prefix("vfs-")
                    .is_some_and(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()))
            })
            .filter_map(|(_, v)| v.get(1).and_then(|s| ekey_of(s)))
            .collect();
        let data_dir = install.join("Data").join("data");
        let index = load_indexes(&data_dir)?;
        let archives = Archives {
            dir: data_dir,
            open: Mutex::new(HashMap::new()),
        };
        let mut casc = Casc {
            install: install.to_path_buf(),
            info,
            stats: CascStats {
                index_entries: index.len(),
                archives: archives.count(),
                mounts: BTreeMap::new(),
                folders: BTreeMap::new(),
                root_files: 0,
                payloads: 0,
                paylows: 0,
                metas: 0,
                open_ms: 0,
            },
            index,
            archives,
            spans: Vec::new(),
            payload: HashMap::new(),
            paylow: HashMap::new(),
            meta: HashMap::new(),
            files: HashMap::new(),
            encoding: config
                .get("encoding")
                .and_then(|v| v.get(1))
                .and_then(|s| ekey_of(s)),
        };

        // the root table lists the mounts (files whose single span is another vfs-N table)
        let root = casc.read_ekey(&root_key)?;
        let mut mounts: Vec<(String, EKey)> = Vec::new();
        let mut folders = BTreeMap::new();
        let mut root_files = 0usize;
        Tvfs::new(&root)?.walk(&mut |path, spans| {
            let name = String::from_utf8_lossy(path).into_owned();
            match spans {
                [one] if mount_keys.contains(&one.ekey) => mounts.push((name, one.ekey)),
                _ => root_files += 1,
            }
            Ok(())
        })?;
        for (name, key) in &mounts {
            let wanted = name.eq_ignore_ascii_case("base");
            casc.stats.mounts.insert(name.clone(), wanted);
            if wanted {
                let table = casc.read_ekey(key)?;
                casc.read_mount(name, &table, &mut folders)?;
            }
        }
        casc.stats.folders = folders;
        casc.stats.root_files = root_files;
        casc.stats.payloads = casc.payload.len();
        casc.stats.paylows = casc.paylow.len();
        casc.stats.metas = casc.meta.len();
        casc.stats.open_ms = t0.elapsed().as_millis();
        log::info!(
            target: "casc",
            "opened the {} install: {} payloads, {} low mips ({} ms)",
            casc.info.version,
            casc.stats.payloads,
            casc.stats.paylows,
            casc.stats.open_ms
        );
        Ok(casc)
    }

    fn read_mount(
        &mut self,
        mount: &str,
        table: &[u8],
        folders: &mut BTreeMap<String, usize>,
    ) -> Result<(), CascError> {
        if table.len() < 4 || &table[..4] != b"TVFS" {
            return Err(corrupt(format!("mount {mount} isn't a TVFS table")));
        }
        let spans = &mut self.spans;
        let payload = &mut self.payload;
        let paylow = &mut self.paylow;
        let meta = &mut self.meta;
        let files = &mut self.files;
        let mut counts: HashMap<Vec<u8>, usize> = HashMap::new();
        Tvfs::new(table)?.walk(&mut |path, file_spans| {
            let (folder, rest) = match path.iter().position(|&c| c == b'\\') {
                Some(i) => (&path[..i], &path[i + 1..]),
                None => (&b"(files)"[..], path),
            };
            match counts.get_mut(folder) {
                Some(n) => *n += 1,
                None => {
                    counts.insert(folder.to_vec(), 1);
                }
            }
            if folder == b"(files)" {
                let start = u32::try_from(spans.len()).map_err(|_| corrupt("too many spans"))?;
                spans.extend_from_slice(file_spans);
                files.insert(
                    String::from_utf8_lossy(rest).into_owned(),
                    (start, file_spans.len() as u16),
                );
                return Ok(());
            }
            let target = match folder {
                b"payload" => Some(&mut *payload),
                b"paylow" => Some(&mut *paylow),
                b"meta" => Some(&mut *meta),
                _ => None,
            };
            if let Some(map) = target
                && let Some(sno) = std::str::from_utf8(rest)
                    .ok()
                    .and_then(|s| s.parse::<u32>().ok())
            {
                let start = u32::try_from(spans.len()).map_err(|_| corrupt("too many spans"))?;
                spans.extend_from_slice(file_spans);
                map.insert(sno, (start, file_spans.len() as u16));
            }
            Ok(())
        })?;
        for (folder, n) in counts {
            folders.insert(format!("{mount}:{}", String::from_utf8_lossy(&folder)), n);
        }
        Ok(())
    }

    fn locate(&self, ekey: &EKey) -> Option<Loc> {
        self.index
            .binary_search_by(|(k, _)| k.cmp(ekey))
            .ok()
            .map(|i| self.index[i].1)
    }

    /// Reads and decodes the file with this encoding key.
    pub fn read_ekey(&self, ekey: &EKey) -> Result<Vec<u8>, CascError> {
        let loc = self.locate(ekey).ok_or(CascError::NotLocal)?;
        blte_decode(&self.archives.read(loc)?)
    }

    fn file_spans(&self, kind: PayloadKind, sno: u32) -> Option<&[Span]> {
        let map = match kind {
            PayloadKind::Payload => &self.payload,
            PayloadKind::Paylow => &self.paylow,
            PayloadKind::Meta => &self.meta,
        };
        map.get(&sno)
            .map(|&(start, n)| &self.spans[start as usize..start as usize + usize::from(n)])
    }

    /// A payload's spans (encoding keys and sizes), without reading anything.
    pub fn spans(&self, kind: PayloadKind, sno: u32) -> Option<&[Span]> {
        self.file_spans(kind, sno)
    }

    /// Content keys for these encoding keys, from the install's ENCODING table (read once, a few seconds).
    pub fn content_keys(&self, wanted: &HashSet<EKey>) -> Result<HashMap<EKey, CKey>, CascError> {
        let key = self
            .encoding
            .ok_or_else(|| corrupt("build config has no encoding key"))?;
        parse_encoding(&self.read_ekey(&key)?, Some(wanted))
    }

    /// Whether the install lists this payload.
    pub fn has(&self, kind: PayloadKind, sno: u32) -> bool {
        self.file_spans(kind, sno).is_some()
    }

    /// Reads `base:payload\<sno>` or `base:paylow\<sno>`.
    pub fn read(&self, kind: PayloadKind, sno: u32) -> Result<Vec<u8>, CascError> {
        let spans = self.file_spans(kind, sno).ok_or(CascError::Missing)?;
        if let [one] = spans {
            return self.read_ekey(&one.ekey);
        }
        let mut out = Vec::with_capacity(spans.iter().map(|s| s.size as usize).sum());
        for span in spans {
            out.extend_from_slice(&self.read_ekey(&span.ekey)?);
        }
        Ok(out)
    }

    /// Where a payload's spans live, without reading them.
    pub fn stat(&self, kind: PayloadKind, sno: u32) -> Option<Vec<SpanInfo>> {
        self.file_spans(kind, sno).map(|spans| {
            spans
                .iter()
                .map(|s| {
                    let loc = self.locate(&s.ekey);
                    SpanInfo {
                        ekey: hex(&s.ekey),
                        size: s.size,
                        archive: loc.map(|l| l.archive),
                        offset: loc.map(|l| l.offset),
                        encoded_size: loc.map(|l| l.size),
                    }
                })
                .collect()
        })
    }

    /// The SNOs listed in a per-SNO table, in no particular order.
    pub fn snos(&self, kind: PayloadKind) -> Vec<u32> {
        let map = match kind {
            PayloadKind::Payload => &self.payload,
            PayloadKind::Paylow => &self.paylow,
            PayloadKind::Meta => &self.meta,
        };
        map.keys().copied().collect()
    }

    /// Names of the files at the top of the `base` mount.
    pub fn file_names(&self) -> Vec<String> {
        let mut names: Vec<String> = self.files.keys().cloned().collect();
        names.sort();
        names
    }

    /// Reads a file at the top of the `base` mount, e.g. `CoreTOC.dat`.
    pub fn read_file(&self, name: &str) -> Result<Vec<u8>, CascError> {
        let &(start, n) = self.files.get(name).ok_or(CascError::Missing)?;
        let spans = &self.spans[start as usize..start as usize + usize::from(n)];
        if let [one] = spans {
            return self.read_ekey(&one.ekey);
        }
        let mut out = Vec::with_capacity(spans.iter().map(|s| s.size as usize).sum());
        for span in spans {
            out.extend_from_slice(&self.read_ekey(&span.ekey)?);
        }
        Ok(out)
    }

    /// False when the install has been patched to another build since it was opened.
    pub fn is_current(&self) -> bool {
        read_build_info(&self.install).is_ok_and(|b| b.build_key == self.info.build_key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn reads_encoding_pages() {
        // header: EN, v1, 16/16 key sizes, 1 KB pages, 1 content page, 0 spec pages, espec block of 3 bytes
        let mut b =
            b"EN\x01\x10\x10\x00\x01\x00\x01\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x03"
                .to_vec();
        b.extend_from_slice(b"z:\0");
        b.extend_from_slice(&[0u8; 32]); // page index (first key + md5), not checked
        let mut page = Vec::new();
        page.push(2u8); // two encoding keys for one content key
        page.extend_from_slice(&[0, 0, 0, 0, 9]);
        page.extend_from_slice(&[0xC1; 16]);
        page.extend_from_slice(&[0xE1; 16]);
        page.extend_from_slice(&[0xE2; 16]);
        page.push(1u8);
        page.extend_from_slice(&[0, 0, 0, 0, 4]);
        page.extend_from_slice(&[0xC2; 16]);
        page.extend_from_slice(&[0xE3; 16]);
        page.resize(1024, 0);
        b.extend_from_slice(&page);
        let all = parse_encoding(&b, None).unwrap();
        assert_eq!(all.len(), 3);
        assert_eq!(all[&[0xE2; 9]], [0xC1; 16]);
        assert_eq!(all[&[0xE3; 9]], [0xC2; 16]);
        let wanted: HashSet<EKey> = [[0xE3; 9]].into_iter().collect();
        assert_eq!(parse_encoding(&b, Some(&wanted)).unwrap().len(), 1);
        assert!(parse_encoding(b"XX", None).is_err());
        assert!(parse_encoding(&b[..b.len() - 10], None).is_err());
    }

    fn key(n: u8) -> EKey {
        [n, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0xA6, n]
    }

    fn blte_raw(content: &[u8]) -> Vec<u8> {
        let mut out = b"BLTE".to_vec();
        out.extend_from_slice(&0u32.to_be_bytes());
        out.push(b'N');
        out.extend_from_slice(content);
        out
    }

    /// A BLTE stream with a block table; each block is (mode byte + payload, decoded size).
    fn blte_blocks(blocks: &[(Vec<u8>, usize)]) -> Vec<u8> {
        let header = 12 + 24 * blocks.len();
        let mut out = b"BLTE".to_vec();
        out.extend_from_slice(&(header as u32).to_be_bytes());
        out.push(0x0F);
        out.extend_from_slice(&(blocks.len() as u32).to_be_bytes()[1..]);
        for (b, dec) in blocks {
            out.extend_from_slice(&(b.len() as u32).to_be_bytes());
            out.extend_from_slice(&(*dec as u32).to_be_bytes());
            out.extend_from_slice(&[0u8; 16]);
        }
        for (b, _) in blocks {
            out.extend_from_slice(b);
        }
        out
    }

    fn zlib(data: &[u8]) -> Vec<u8> {
        let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(data).unwrap();
        let mut out = vec![b'Z'];
        out.extend(enc.finish().unwrap());
        out
    }

    #[test]
    fn build_info_picks_the_active_row() {
        let text = "Branch!STRING:0|Active!DEC:1|Build Key!HEX:16|Version!STRING:0|KeyRing!HEX:16|Product!STRING:0\n\
                    eu|0|00000000000000000000000000000001|1.0.0.1||fenris\n\
                    us|1|5F6EA9BA0FD524C06D97EEB730EC7E54|3.3.0.74415|ffff|fenris\n";
        let b = parse_build_info(text).unwrap();
        assert_eq!(b.branch, "us");
        assert_eq!(b.version, "3.3.0.74415");
        assert_eq!(b.build_key, "5f6ea9ba0fd524c06d97eeb730ec7e54");
        assert_eq!(b.product, "fenris");
        assert!(parse_build_info("Active!DEC:1\n1\n").is_err());
    }

    #[test]
    fn config_lines() {
        let c = parse_config("# comment\nroot = 00\nvfs-root = aa bb\nvfs-2-size = 1 2\n");
        assert_eq!(c["vfs-root"], vec!["aa", "bb"]);
        assert_eq!(c["vfs-2-size"].len(), 2);
    }

    fn idx_file(entries: &[(EKey, u16, u32, u32)]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&0x10u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&7u16.to_le_bytes());
        out.extend_from_slice(&[0, 0, 4, 5, 9, 30]);
        out.extend_from_slice(&0x40000000u64.to_le_bytes());
        out.extend_from_slice(&[0u8; 8]);
        out.extend_from_slice(&((entries.len() * 18) as u32).to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        assert_eq!(out.len(), 0x28);
        for (k, archive, offset, size) in entries {
            out.extend_from_slice(k);
            let v = (u64::from(*archive) << 30) | u64::from(*offset);
            out.push((v >> 32) as u8);
            out.extend_from_slice(&(v as u32).to_be_bytes());
            out.extend_from_slice(&size.to_le_bytes());
        }
        out
    }

    #[test]
    fn idx_entries() {
        let buf = idx_file(&[(key(1), 3, 0x3FFF_FFF0, 99), (key(2), 195, 30, 1000)]);
        let mut out = Vec::new();
        parse_idx(&buf, &mut out).unwrap();
        assert_eq!(out.len(), 2);
        assert_eq!(
            out[0].1,
            Loc {
                archive: 3,
                offset: 0x3FFF_FFF0,
                size: 99
            }
        );
        assert_eq!(out[1].1.archive, 195);
        let mut bad = buf.clone();
        bad[8] = 6;
        assert!(parse_idx(&bad, &mut out).is_err());
    }

    #[test]
    fn blte_modes() {
        assert_eq!(blte_decode(&blte_raw(b"hello")).unwrap(), b"hello");
        let s = blte_blocks(&[(b"Nabc".to_vec(), 3), (zlib(b"defdefdef"), 9)]);
        assert_eq!(blte_decode(&s).unwrap(), b"abcdefdefdef");
        // decoded size mismatch
        assert!(blte_decode(&blte_blocks(&[(b"Nabc".to_vec(), 4)])).is_err());
        // encrypted: key name bytes are stored reversed
        let mut e = vec![b'E', 8];
        e.extend_from_slice(&[1, 2, 3, 4, 5, 6, 7, 8]);
        e.extend_from_slice(&[4, 9, 9, 9, 9, b'S', 0, 0]);
        match blte_decode(&blte_blocks(&[(b"Nok".to_vec(), 2), (e, 4)])) {
            Err(CascError::Encrypted { key }) => assert_eq!(key, "0807060504030201"),
            other => panic!("expected encrypted, got {other:?}"),
        }
        assert!(matches!(
            blte_decode(&blte_blocks(&[(b"4xx".to_vec(), 2)])),
            Err(CascError::Unsupported(_))
        ));
        assert!(blte_decode(b"BLTX\0\0\0\0N").is_err());
    }

    /// Builds a TVFS table from a raw path table and files' span lists.
    fn tvfs(path_table: &[u8], vfs: &[u8], cft: &[u8]) -> Vec<u8> {
        let header = 38usize;
        let path_off = header;
        let vfs_off = path_off + path_table.len();
        let cft_off = vfs_off + vfs.len();
        let mut out = b"TVFS".to_vec();
        out.extend_from_slice(&[1, header as u8, 9, 9]);
        out.extend_from_slice(&0u32.to_be_bytes());
        for (off, len) in [
            (path_off, path_table.len()),
            (vfs_off, vfs.len()),
            (cft_off, cft.len()),
        ] {
            out.extend_from_slice(&(off as u32).to_be_bytes());
            out.extend_from_slice(&(len as u32).to_be_bytes());
        }
        out.extend_from_slice(&[0, 4]);
        out.extend_from_slice(path_table);
        out.extend_from_slice(vfs);
        out.extend_from_slice(cft);
        out
    }

    fn name(s: &str) -> Vec<u8> {
        let mut v = vec![s.len() as u8];
        v.extend_from_slice(s.as_bytes());
        v
    }

    fn node(value: u32) -> Vec<u8> {
        let mut v = vec![0xFF];
        v.extend_from_slice(&value.to_be_bytes());
        v
    }

    /// A VFS entry: spans of (content size, cft offset) with 1-byte cft offsets.
    fn vfs_entry(spans: &[(u32, u8)]) -> Vec<u8> {
        let mut v = vec![spans.len() as u8];
        for (size, cft) in spans {
            v.extend_from_slice(&0u32.to_be_bytes());
            v.extend_from_slice(&size.to_be_bytes());
            v.push(*cft);
        }
        v
    }

    fn cft(keys: &[EKey]) -> Vec<u8> {
        let mut v = Vec::new();
        for k in keys {
            v.extend_from_slice(k);
            v.extend_from_slice(&[0, 0, 0, 0]);
        }
        v
    }

    /// The `base` mount: payload\9001 (two spans), payload\9002 (encrypted), paylow\9001, meta\7 and a
    /// top-level CoreTOC.dat.
    fn base_table() -> Vec<u8> {
        // payload and a folder node whose files start with a separator byte
        let mut folder = vec![0];
        folder.extend(name("9001"));
        folder.extend(node(0));
        folder.push(0);
        folder.extend(name("9002"));
        folder.extend(node(19));
        let mut pt = name("payload");
        pt.extend(node(FOLDER_NODE | (folder.len() as u32 + 4)));
        pt.extend(folder);
        // paylow followed directly by a name: an implied separator
        pt.extend(name("paylow"));
        pt.extend(name("9001"));
        pt.extend(node(29));
        // a separator byte after a name, then another name: still one separator
        pt.extend(name("meta"));
        pt.push(0);
        pt.extend(name("7"));
        pt.extend(node(39));
        // a file at the top of the mount
        pt.extend(name("CoreTOC.dat"));
        pt.extend(node(39));
        // spans are 9 bytes each (with 1-byte cft offsets); cft entries are 13 bytes
        let mut vfs = vfs_entry(&[(5, 0), (3, 13)]); // at 0, 19 bytes
        vfs.extend(vfs_entry(&[(4, 26)])); // at 19
        vfs.extend(vfs_entry(&[(2, 39)])); // at 29
        vfs.extend(vfs_entry(&[(1, 39)])); // at 39
        tvfs(&pt, &vfs, &cft(&[key(10), key(11), key(12), key(13)]))
    }

    #[test]
    fn tvfs_paths_and_spans() {
        let table = base_table();
        let mut got = Vec::new();
        Tvfs::new(&table)
            .unwrap()
            .walk(&mut |p, s| {
                got.push((String::from_utf8_lossy(p).into_owned(), s.to_vec()));
                Ok(())
            })
            .unwrap();
        let paths: Vec<&str> = got.iter().map(|(p, _)| p.as_str()).collect();
        assert_eq!(
            paths,
            [
                "payload\\9001",
                "payload\\9002",
                "paylow\\9001",
                "meta\\7",
                "CoreTOC.dat"
            ]
        );
        assert_eq!(
            got[0].1,
            [
                Span {
                    ekey: key(10),
                    size: 5
                },
                Span {
                    ekey: key(11),
                    size: 3
                }
            ]
        );
        assert_eq!(got[2].1[0].ekey, key(13));
    }

    #[test]
    fn opens_a_synthetic_install() {
        let dir = tempfile::tempdir().unwrap();
        let install = dir.path();
        let build_key = "0123456789abcdef0123456789abcdef";
        std::fs::write(
            install.join(".build.info"),
            format!("Branch!STRING:0|Active!DEC:1|Build Key!HEX:16|Version!STRING:0|Product!STRING:0\nus|1|{build_key}|9.9.9.1|fenris\n"),
        )
        .unwrap();
        let mount_key = key(2);
        let root_key = key(1);
        let cfg_dir = install.join("Data").join("config").join("01").join("23");
        std::fs::create_dir_all(&cfg_dir).unwrap();
        std::fs::write(
            cfg_dir.join(build_key),
            format!(
                "root = 00000000000000000000000000000000\nvfs-root = {} {}0000000000000000\nvfs-1 = 00 {}0000000000000000\nvfs-2 = 00 {}0000000000000000\nvfs-2-size = 1 2\n",
                "ff".repeat(16),
                hex(&root_key),
                hex(&root_key),
                hex(&mount_key)
            ),
        )
        .unwrap();

        // root table: the base mount plus one plain file
        let mut pt = name("base");
        pt.extend(node(0));
        pt.extend(name("readme"));
        pt.extend(node(10));
        let mut vfs = vfs_entry(&[(1, 0)]);
        vfs.extend(vfs_entry(&[(1, 13)]));
        let root = tvfs(&pt, &vfs, &cft(&[mount_key, key(3)]));

        let mut enc = vec![b'E', 8];
        enc.extend_from_slice(&[0xEF, 0xCD, 0xAB, 0x89, 0x67, 0x45, 0x23, 0x01]);
        let blobs: Vec<(EKey, Vec<u8>)> = vec![
            (root_key, blte_raw(&root)),
            (
                mount_key,
                blte_blocks(&[(zlib(&base_table()), base_table().len())]),
            ),
            (key(10), blte_raw(b"hello")),
            (key(11), blte_raw(b"abc")),
            (key(12), blte_blocks(&[(enc, 16)])),
            (key(13), blte_raw(b"lo")),
        ];
        let data_dir = install.join("Data").join("data");
        std::fs::create_dir_all(&data_dir).unwrap();
        let mut archive = Vec::new();
        let mut entries = Vec::new();
        for (k, blob) in &blobs {
            let offset = archive.len() as u32;
            archive.extend_from_slice(&[0u8; LOCAL_HEADER]);
            archive.extend_from_slice(blob);
            entries.push((*k, 0u16, offset, (LOCAL_HEADER + blob.len()) as u32));
        }
        std::fs::write(data_dir.join("data.000"), archive).unwrap();
        std::fs::write(data_dir.join("0000000001.idx"), idx_file(&entries)).unwrap();
        // an older version of the same bucket is ignored
        std::fs::write(data_dir.join("0000000000.idx"), b"junk").unwrap();

        let casc = Casc::open(install).unwrap();
        assert_eq!(casc.info.version, "9.9.9.1");
        assert_eq!(casc.stats.mounts.get("base"), Some(&true));
        assert_eq!(casc.stats.folders.get("base:payload"), Some(&2));
        assert_eq!(casc.stats.root_files, 1);
        assert_eq!(casc.stats.archives, 1);
        assert_eq!(casc.read(PayloadKind::Payload, 9001).unwrap(), b"helloabc");
        assert_eq!(casc.read(PayloadKind::Paylow, 9001).unwrap(), b"lo");
        assert_eq!(casc.read(PayloadKind::Meta, 7).unwrap(), b"lo");
        assert_eq!(casc.snos(PayloadKind::Meta), [7]);
        assert_eq!(casc.file_names(), ["CoreTOC.dat"]);
        assert_eq!(casc.read_file("CoreTOC.dat").unwrap(), b"lo");
        assert!(matches!(
            casc.read_file("nope.dat"),
            Err(CascError::Missing)
        ));
        match casc.read(PayloadKind::Payload, 9002) {
            Err(CascError::Encrypted { key }) => assert_eq!(key, "0123456789abcdef"),
            other => panic!("expected encrypted, got {other:?}"),
        }
        assert!(matches!(
            casc.read(PayloadKind::Payload, 1),
            Err(CascError::Missing)
        ));
        let stat = casc.stat(PayloadKind::Payload, 9001).unwrap();
        assert_eq!(stat.len(), 2);
        assert_eq!(stat[0].archive, Some(0));
        assert!(casc.is_current());
    }

    /// Run with `HC_INSTALL=<Diablo IV folder> cargo test -p codex-core casc -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs a Diablo IV install (HC_INSTALL)"]
    fn opens_the_real_install() {
        let Some(install) = std::env::var_os("HC_INSTALL") else {
            return;
        };
        let casc = Casc::open(Path::new(&install)).unwrap();
        eprintln!("{}", serde_json::to_string_pretty(&casc.stats).unwrap());
        assert!(casc.stats.payloads > 100_000);
        assert!(casc.stats.paylows > 10_000);
    }

    /// Compares reads with files another tool extracted (`<sno>` and `<sno>.low`), e.g.
    /// `HC_INSTALL=… HC_PAYLOADS=<folder> cargo test -p codex-core --release casc -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs a Diablo IV install (HC_INSTALL) and extracted payloads (HC_PAYLOADS)"]
    fn matches_extracted_payloads() {
        let (Some(install), Some(dir)) = (
            std::env::var_os("HC_INSTALL"),
            std::env::var_os("HC_PAYLOADS"),
        ) else {
            return;
        };
        let casc = Casc::open(Path::new(&install)).unwrap();
        let (mut same, mut differ, mut failed) = (0, 0, 0);
        let mut entries: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries.iter().take(3000) {
            let name = e.file_name().to_string_lossy().into_owned();
            let (sno, kind) = match name.strip_suffix(".low") {
                Some(s) => (s, PayloadKind::Paylow),
                None => (name.as_str(), PayloadKind::Payload),
            };
            let Ok(sno) = sno.parse::<u32>() else {
                continue;
            };
            let want = std::fs::read(e.path()).unwrap();
            match casc.read(kind, sno) {
                Ok(got) if got == want => same += 1,
                Ok(_) => differ += 1,
                Err(err) => {
                    failed += 1;
                    eprintln!("{name}: {err}");
                }
            }
        }
        eprintln!("same {same}, different {differ}, failed {failed}");
        assert_eq!(differ, 0);
        assert!(same > 0);
    }
}
