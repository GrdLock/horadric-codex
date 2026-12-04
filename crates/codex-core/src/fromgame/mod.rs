//! Builds d4data-format JSON from the user's own Diablo IV install (plan §9.2b): reads `base:meta\<SNO>`, the table
//! of contents and the combined StringList/Texture/wWiseSoundBank packs through the read-only CASC reader, then
//! decodes them with a port of d4data's parse.js (MIT, blizzhackers 2023), using the definitions from the user's d4data
//! folder. Encrypted files are skipped, never decrypted. The output goes only into a new or empty folder; a cancelled
//! or failed run deletes what it wrote.

pub mod defs;
pub mod disclaimer;
pub mod js;
pub mod parse;
pub mod toc;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Instant;

use anyhow::{Context, Result, bail};
use rayon::prelude::*;
use serde::Serialize;
use serde_json::Value;

use crate::casc::{Casc, CascError, PayloadKind};
use defs::{Defs, Gbid, Sources};
use js::{Obj, V};
use parse::{FileState, Parser};
use toc::Toc;

/// `JSON.stringify(value, null, ' ')` for the helper files (no trailing newline, as parse.js writes them).
pub(crate) fn pretty(v: &Value) -> Vec<u8> {
    let mut out = Vec::new();
    let fmt = serde_json::ser::PrettyFormatter::with_indent(b" ");
    let mut ser = serde_json::Serializer::with_formatter(&mut out, fmt);
    // writing JSON values into a Vec can't fail
    let _ = v.serialize(&mut ser);
    out
}

/// The image name the app refuses to run beside.
pub const GAME_PROCESS: &str = "Diablo IV.exe";

/// Space a full extraction needs (the JSON is about 20 GB).
pub const NEEDED_BYTES: u64 = 24 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Default)]
pub struct Options {
    /// The game install (read only).
    pub install: PathBuf,
    /// The d4data folder with definitions.json, attributeList.json and json/ (read only).
    pub defs: PathBuf,
    /// The output folder: must not exist yet or be empty. JSON goes to `<out>/json`.
    pub out: PathBuf,
    /// Only these meta folders / pack groups (by name, case-insensitive), for tests; helper files that need the whole
    /// set (references, GBID, eGameBalanceType) are still written from what was parsed.
    pub only: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// "Reading the table of contents", "Game balance tables", "Files", "Text and texture packs", "Helper files".
    pub phase: String,
    pub done: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub out: String,
    /// The install's build (`.build.info` Version).
    pub version: String,
    /// The d4data folder's buildVersion.txt, when it has one.
    pub definitions_version: Option<String>,
    pub files: usize,
    /// Files parse.js couldn't decode either (written as `{"err":{}}`).
    pub parse_errors: usize,
    /// Meta files listed as encrypted (EncryptedSNOs.dat) or with encrypted blocks: not written.
    pub encrypted: usize,
    /// Meta files the install lists but hasn't downloaded, or that aren't in the TOC / snoFileInfo.
    pub unavailable: usize,
    pub packs: usize,
    pub warnings: Vec<String>,
    pub seconds: f64,
}

#[derive(Debug)]
pub enum Outcome {
    Done(Summary),
    Cancelled,
}

/// Is Diablo IV running? Reads the process list only (`tasklist`), never touches the game.
pub fn game_running() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = std::process::Command::new("tasklist")
            .args([
                "/FI",
                &format!("IMAGENAME eq {GAME_PROCESS}"),
                "/NH",
                "/FO",
                "CSV",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        match out {
            Ok(o) => String::from_utf8_lossy(&o.stdout)
                .to_ascii_lowercase()
                .contains(&GAME_PROCESS.to_ascii_lowercase()),
            Err(_) => false,
        }
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// NTFS lists a folder in upper-case order; parse.js walks folders in that order, which decides the order of the
/// eGameBalanceType lists and GBID names.
pub fn ntfs_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    fn up(c: u16) -> u16 {
        match char::from_u32(u32::from(c)) {
            Some(ch) if ch.is_ascii_lowercase() => c - 32,
            Some(ch) if !ch.is_ascii() => {
                let mut u = ch.to_uppercase();
                match (u.next(), u.next()) {
                    (Some(one), None) if (one as u32) < 0x1_0000 => one as u32 as u16,
                    _ => c,
                }
            }
            _ => c,
        }
    }
    a.encode_utf16().map(up).cmp(b.encode_utf16().map(up))
}

/// A meta file to write: `base/meta/<Folder>/<Name>.<ext>`.
#[derive(Debug, Clone)]
struct MetaItem {
    sno: u32,
    rel: String,
}

/// A combined pack and where its files go.
#[derive(Debug, Clone)]
struct Pack {
    name: String,
    group: i64,
    ext: String,
    /// `base/meta/StringList` or `enUS_Text/meta/StringList`.
    dir: String,
}

/// What a parsed file adds to the helper files.
#[derive(Debug, Default)]
struct Parsed {
    /// (file's SNO, referenced SNOs in JavaScript key order), only for files that parsed.
    refs: Option<(i64, Vec<i64>)>,
    gb: Vec<(i64, Vec<(i64, String)>)>,
    /// The top-level eGameBalanceType.
    gb_type: Option<i64>,
    error: Option<String>,
    /// The JSON to write.
    bytes: Vec<u8>,
}

/// Is `p` inside (or equal to) `root`? Compared case-insensitively on the absolute paths.
fn inside(p: &Path, root: &Path) -> bool {
    let norm = |x: &Path| {
        std::path::absolute(x)
            .unwrap_or_else(|_| x.to_path_buf())
            .to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase()
    };
    let (p, r) = (norm(p), norm(root));
    p == r || p.starts_with(&format!("{r}\\"))
}

fn is_empty_dir(p: &Path) -> bool {
    std::fs::read_dir(p).is_ok_and(|mut d| d.next().is_none())
}

struct Run<'a> {
    casc: &'a Casc,
    defs: &'a Defs,
    toc: &'a Toc,
    json: PathBuf,
    cancel: &'a AtomicBool,
    progress: &'a (dyn Fn(Progress) + Sync),
    done: AtomicUsize,
    total: usize,
    phase: Mutex<String>,
    last_report: Mutex<Instant>,
    /// Combined-pack files written (their names are known only once a pack is read), for clean-up.
    pack_files: Mutex<Vec<String>>,
}

impl Run<'_> {
    fn set_phase(&self, phase: &str) {
        if let Ok(mut p) = self.phase.lock() {
            *p = phase.to_owned();
        }
        self.report(true);
    }

    fn step(&self, n: usize) {
        self.done.fetch_add(n, Ordering::Relaxed);
        self.report(false);
    }

    fn report(&self, force: bool) {
        let Ok(mut last) = self.last_report.lock() else {
            return;
        };
        if !force && last.elapsed().as_millis() < 150 {
            return;
        }
        *last = Instant::now();
        let phase = self.phase.lock().map(|p| p.clone()).unwrap_or_default();
        (self.progress)(Progress {
            phase,
            done: self.done.load(Ordering::Relaxed).min(self.total),
            total: self.total,
        });
    }

    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    fn path(&self, rel: &str) -> PathBuf {
        debug_assert!(
            crate::util::inside(&self.json, rel).is_ok(),
            "unsafe path {rel}"
        );
        self.json.join(format!("{rel}.json"))
    }

    /// parse.js `parseFile`: the 16-byte header, then the definition for the file's format hash.
    fn parse_meta(&self, parser: &Parser<'_>, rel: &str, bytes: &[u8]) -> Parsed {
        let mut st = FileState::default();
        let result = (|| -> std::result::Result<(i64, V<'_>), String> {
            if bytes.len() < 16 {
                return Err("Error: File size < 16!".into());
            }
            let u32_at = |at: usize| -> std::result::Result<u32, String> {
                bytes
                    .get(at..at + 4)
                    .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
                    .ok_or_else(|| format!("RangeError: offset {at} is out of range"))
            };
            if u32_at(0)? != 0xdead_beef {
                return Err("Error: Invalid file signature!".into());
            }
            let sno = i64::from(u32_at(16)?);
            let mut format_hash = u32_at(4)?;
            if format_hash == 0 {
                let group = self
                    .toc
                    .flat
                    .get(&sno)
                    .map(|(_, g)| *g)
                    .ok_or_else(|| format!("TypeError: SNO {sno} isn't in the TOC"))?;
                format_hash = self.toc.format_hashes.get(&group).copied().unwrap_or(0);
            }
            let type_hash = self
                .defs
                .type_for_format
                .get(&format_hash)
                .copied()
                .ok_or_else(|| {
                    format!("Error: Couldn't get typeHash from formatHash: {format_hash}")
                })?;
            let data = parser
                .parse_file(&bytes[16..], type_hash, &mut st)
                .map_err(|e| e.0)?;
            Ok((sno, data))
        })();
        let mut parsed = Parsed {
            gb: std::mem::take(&mut st.gb),
            ..Parsed::default()
        };
        match result {
            Ok((sno, data)) => {
                parsed.gb_type = match data.get("eGameBalanceType") {
                    Some(V::Int(t)) => Some(*t),
                    _ => None,
                };
                parsed.refs = Some((sno, js::key_order(st.refs.iter().copied())));
                let payload = format!("base/payload{}", &rel["base/meta".len()..]);
                let over = if rel.starts_with("base/meta/") {
                    self.toc.shared_payload(&payload)
                } else {
                    None
                };
                parsed.bytes = file_json(rel, sno, over, data);
            }
            Err(e) => {
                parsed.error = Some(e);
                parsed.bytes = br#"{"err":{}}"#.to_vec();
            }
        }
        parsed
    }
}

/// `JSON.stringify(Object.assign({__fileName__, __snoID__[, __payloadOverride__]}, data), null, ' ') + '\n'`.
fn file_json(rel: &str, sno: i64, payload_override: Option<&str>, data: V<'_>) -> Vec<u8> {
    let mut o = Obj::default();
    o.set("__fileName__", V::Str(rel.to_owned()));
    o.set("__snoID__", V::Int(sno));
    if let Some(p) = payload_override {
        o.set("__payloadOverride__", V::Str(p.to_owned()));
    }
    if let V::Obj(d) = data {
        for (k, v) in d.0 {
            o.set(k, v);
        }
    }
    let mut out = Vec::with_capacity(4096);
    js::stringify_pretty(&V::Obj(o), &mut out);
    out.push(b'\n');
    out
}

/// `EncryptedNameDict-*.dat`: names of encrypted SNOs (only when the install can read the file).
fn read_name_dict(file: &[u8]) -> Option<Vec<(i64, i64, String)>> {
    let u32_at = |at: usize| {
        file.get(at..at + 4)
            .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    };
    if u32_at(0)? != 0xABCD_4567 {
        return None;
    }
    let n = u32_at(4)? as usize;
    let mut name_at = 8 + n * 8;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let group = i64::from(u32_at(8 + i * 8)? as i32);
        let sno = i64::from(u32_at(12 + i * 8)? as i32);
        let end = (name_at..(name_at + 256).min(file.len()))
            .find(|&j| file[j] == 0)
            .unwrap_or((name_at + 256).min(file.len()));
        let name = js::utf8(file.get(name_at..end).unwrap_or(&[]));
        name_at = end + 1;
        out.push((group, sno, name));
    }
    Some(out)
}

/// A combined pack's files: (SNO, data range) after parse.js's alignment rules.
fn pack_entries(file: &[u8], group: i64) -> std::result::Result<Vec<(i64, usize, usize)>, String> {
    let u32_at = |at: usize| {
        file.get(at..at + 4)
            .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
            .ok_or_else(|| format!("RangeError: offset {at} is out of range"))
    };
    if file.len() < 16 {
        return Err("Error: File size < 16!".into());
    }
    if u32_at(0)? != 0x44CF_00F5 {
        return Err("Error: Invalid file signature!".into());
    }
    let n = u32_at(4)? as usize;
    let mut list = Vec::with_capacity(n);
    for i in 0..n {
        list.push((u32_at(8 + i * 8)? as i32, u32_at(12 + i * 8)? as usize));
    }
    let mut at = 8 + n * 8;
    let mut out = Vec::with_capacity(n);
    for (sno, size) in list {
        at = at.div_ceil(8) * 8;
        if group != 42 {
            at += 8;
        }
        let found = u32_at(at)? as i32;
        if found != sno {
            return Err(format!(
                "Error: Invalid offset: {at}. Value: {found}, expected: {sno}."
            ));
        }
        let end = (at + size).min(file.len());
        out.push((i64::from(sno), at, end));
        at += size;
    }
    Ok(out)
}

/// Writes `{"k":[v,…],…}` (parse.js's compact reference files).
fn compact_map(map: &[(i64, Vec<i64>)]) -> Vec<u8> {
    let mut out = Vec::with_capacity(map.len() * 24);
    out.push(b'{');
    for (i, (k, vals)) in map.iter().enumerate() {
        if i > 0 {
            out.push(b',');
        }
        out.extend_from_slice(format!("\"{k}\":[").as_bytes());
        for (j, v) in vals.iter().enumerate() {
            if j > 0 {
                out.push(b',');
            }
            out.extend_from_slice(v.to_string().as_bytes());
        }
        out.push(b']');
    }
    out.push(b'}');
    out
}

/// SNO → SNOs, in the order the JSON object lists them.
type RefMap = Vec<(i64, Vec<i64>)>;

/// outgoing/incoming references from (source, targets) in processing order, keyed like JavaScript objects.
fn reference_maps(edges: &[(i64, Vec<i64>)]) -> (RefMap, RefMap) {
    let mut out_seq: HashMap<i64, Vec<i64>> = HashMap::new();
    let mut in_seq: HashMap<i64, Vec<i64>> = HashMap::new();
    let mut src_order = Vec::new();
    let mut dst_order = Vec::new();
    for (src, targets) in edges {
        for t in targets {
            dst_order.push(*t);
            in_seq.entry(*t).or_default().push(*src);
            src_order.push(*src);
            out_seq.entry(*src).or_default().push(*t);
        }
    }
    let outgoing = js::key_order(src_order)
        .into_iter()
        .map(|s| (s, js::key_order(out_seq.remove(&s).unwrap_or_default())))
        .collect();
    let incoming = js::key_order(dst_order)
        .into_iter()
        .map(|t| (t, js::key_order(in_seq.remove(&t).unwrap_or_default())))
        .collect();
    (outgoing, incoming)
}

/// Builds the JSON. `progress` is called at most every 150 ms; set `cancel` to stop (what was written is removed).
pub fn extract(
    opts: &Options,
    cancel: &AtomicBool,
    progress: &(dyn Fn(Progress) + Sync),
) -> Result<Outcome> {
    let started = Instant::now();
    let install = &opts.install;
    let out = &opts.out;
    if !out.is_absolute() {
        bail!("pick a full folder path for the output");
    }
    if inside(out, install) || inside(install, out) {
        bail!("the output can't go inside the game install");
    }
    if inside(out, &opts.defs) {
        bail!("the output can't go inside the d4data folder");
    }
    if out.exists() && !is_empty_dir(out) {
        bail!("{} isn't empty; pick a new or empty folder", out.display());
    }
    if game_running() {
        bail!("Diablo IV is running. Close the game, then try again.");
    }

    let sources = defs::find_sources(&opts.defs)?;
    let mut defs = Defs::load(&sources)?;
    log::info!(target: "extract", "opening the install at {}", install.display());
    let casc = Casc::open(install).map_err(|e| anyhow::anyhow!("can't read the install: {e}"))?;
    let version = casc.info.version.clone();
    let mut warnings = Vec::new();
    if let Some(dv) = &sources.version
        && dv != &version
    {
        warnings.push(format!(
            "The d4data folder's definitions are for {dv}; the install is {version}. Files whose layout changed \
             will fail to parse (written as {{\"err\":{{}}}}). Update your d4data folder for this patch."
        ));
    }

    let read_top = |name: &str| -> Result<Option<Vec<u8>>> {
        match casc.read_file(name) {
            Ok(b) => Ok(Some(b)),
            Err(CascError::Missing) => Ok(None),
            Err(e) => Err(anyhow::anyhow!("{name}: {e}")),
        }
    };
    let core = read_top("CoreTOC.dat")?.context("the install has no CoreTOC.dat")?;
    let mut toc = Toc::parse(&core)?;
    // parse.js writes these two before it adds the encrypted names
    let toc_json = toc.toc_json();
    let flat_json = toc.flat_json();
    if let Some(b) = read_top("CoreTOCReplacedSnosMapping.dat")? {
        toc.read_replaced(&b)?;
    }
    if let Some(b) = read_top("EncryptedSNOs.dat")? {
        toc.read_encrypted(&b)?;
    }
    let shared = read_top("CoreTOCSharedPayloadsMapping.dat")?;
    if let Some(b) = &shared {
        toc.read_shared_payloads(b, &defs.sno_file_info)?;
    }

    // meta files to write, named from CoreTOC.dat alone (as the extraction step does)
    let only: Option<HashSet<String>> = opts
        .only
        .as_ref()
        .map(|l| l.iter().map(|s| s.to_lowercase()).collect());
    let mut folder_info = defs.sno_file_info.clone();
    folder_info.insert(101, ("HoudiniParticlesSim".into(), "hps".into()));
    let mut metas = casc.snos(PayloadKind::Meta);
    metas.sort_unstable_by_key(|s| s.to_string());
    let mut items: Vec<MetaItem> = Vec::with_capacity(metas.len());
    let mut encrypted = 0usize;
    let mut unavailable = 0usize;
    let mut by_path: HashMap<String, usize> = HashMap::new();
    let mut collisions = 0usize;
    let mut unsafe_names = 0usize;
    for sno in metas {
        let key = i64::from(sno as i32);
        let entry = toc.flat.get(&key);
        let info = entry.and_then(|(_, g)| folder_info.get(g));
        if let Some(only) = &only
            && !info.is_some_and(|(dir, _)| only.contains(&dir.to_lowercase()))
        {
            continue;
        }
        if toc.encrypted.contains_key(&key) {
            encrypted += 1;
            continue;
        }
        let (Some((name, _)), Some((dir, ext))) = (entry, info) else {
            unavailable += 1;
            continue;
        };
        if !safe_name(name) || !safe_name(dir) || !safe_name(ext) {
            unsafe_names += 1;
            continue;
        }
        let rel = format!("base/meta/{dir}/{name}.{ext}");
        // NTFS names are case-insensitive: a later file with the same name replaces the earlier one's contents
        match by_path.entry(rel.to_lowercase()) {
            std::collections::hash_map::Entry::Occupied(e) => {
                collisions += 1;
                items[*e.get()].sno = sno;
            }
            std::collections::hash_map::Entry::Vacant(e) => {
                e.insert(items.len());
                items.push(MetaItem { sno, rel });
            }
        }
    }
    if unsafe_names > 0 {
        warnings.push(format!(
            "{unsafe_names} files have a name that can't be a file name (a path separator, \"..\" or a character Windows refuses); they were skipped."
        ));
    }
    if collisions > 0 {
        warnings.push(format!(
            "{collisions} files share a name (ignoring case) with another file of their group; the last one was kept."
        ));
    }
    let split = |rel: &str| -> (String, String) {
        let (dir, file) = rel.rsplit_once('/').unwrap_or(("", rel));
        (dir.to_owned(), file.to_owned())
    };
    items.sort_by(|a, b| {
        let (ad, af) = split(&a.rel);
        let (bd, bf) = split(&b.rel);
        ntfs_cmp(&ad, &bd).then_with(|| ntfs_cmp(&af, &bf))
    });
    let (gb_items, other_items): (Vec<MetaItem>, Vec<MetaItem>) = items
        .into_iter()
        .partition(|i| i.rel.starts_with("base/meta/GameBalance/"));

    // the encrypted-name dictionaries (usually encrypted themselves)
    let mut name_dicts = Vec::new();
    let mut encrypted_names: Vec<(i64, i64, String)> = Vec::new();
    for name in casc.file_names() {
        if !name.starts_with("EncryptedNameDict-") {
            continue;
        }
        match casc.read_file(&name) {
            Ok(b) => match read_name_dict(&b) {
                Some(list) => {
                    name_dicts.push(name);
                    encrypted_names.extend(list);
                }
                None => log::warn!(target: "extract", "{name} has an unexpected signature"),
            },
            Err(e) => log::info!(target: "extract", "{name}: {e} (skipped)"),
        }
    }
    for (g, s, n) in &encrypted_names {
        toc.flat.insert(*s, (n.clone(), *g));
        toc.entries.push((*g, *s, n.clone()));
    }

    defs.auto_map(&toc.format_hashes);
    let mapped = defs.map_unknown_formats(&toc.format_hashes);
    if !mapped.is_empty() {
        let names: Vec<&str> = mapped
            .iter()
            .filter_map(|g| defs.sno_groups.get(g).map(String::as_str))
            .collect();
        warnings.push(format!(
            "The definitions don't know this build's layout for {} groups ({}); their files were read with the \
             group's own definition. Update your d4data folder if they fail to parse.",
            mapped.len(),
            names.join(", ")
        ));
    }

    // combined packs, as the extraction step lists them and parse.js picks them up (by group, then NTFS order)
    let mut packs = Vec::new();
    let names = casc.file_names();
    for group in [42i64, 44, 71] {
        let Some(group_name) = defs.sno_groups.get(&group) else {
            continue;
        };
        if let Some(only) = &only
            && !only.contains(&group_name.to_lowercase())
        {
            continue;
        }
        let ext = defs
            .sno_file_info
            .get(&group)
            .map(|(_, e)| e.clone())
            .unwrap_or_default();
        let mut list: Vec<&String> = names
            .iter()
            .filter(|n| extracted_pack(n) && n.starts_with(&format!("{group_name}-")))
            .collect();
        list.sort_by(|a, b| ntfs_cmp(a, b));
        for name in list {
            let parts: Vec<&str> = name.trim_end_matches(".dat").split('-').collect();
            if parts.len() < 3 || parts.len() > 4 {
                continue;
            }
            let (category, language) = (parts[1], parts[2]);
            if !safe_name(group_name) || !safe_name(category) || !safe_name(&ext) {
                continue;
            }
            let dir = if language == "Global" {
                format!("base/meta/{group_name}")
            } else if language == "enUS" {
                format!("{language}_{category}/meta/{group_name}")
            } else {
                continue;
            };
            packs.push(Pack {
                name: name.clone(),
                group,
                ext: ext.clone(),
                dir,
            });
        }
    }
    let pack_estimate: usize = toc
        .entries
        .iter()
        .filter(|(g, s, _)| {
            [42, 44, 71].contains(g)
                && !toc.encrypted.contains_key(s)
                && packs.iter().any(|p| p.group == *g)
        })
        .count();

    let gbid = Gbid::load(&sources.json("GBID.json"))?;
    let json_dir = out.join("json");
    let run = Run {
        casc: &casc,
        defs: &defs,
        toc: &toc,
        json: json_dir.clone(),
        cancel,
        progress,
        done: AtomicUsize::new(0),
        total: gb_items.len() * 2 + other_items.len() + pack_estimate,
        phase: Mutex::new(String::new()),
        last_report: Mutex::new(Instant::now()),
        pack_files: Mutex::new(Vec::new()),
    };
    let created_out = !out.exists();
    let summary_base = Summary {
        out: out.display().to_string(),
        version: version.clone(),
        definitions_version: sources.version.clone(),
        encrypted,
        unavailable,
        ..Summary::default()
    };
    let result = write_all(
        &run,
        &sources,
        gbid,
        &gb_items,
        &other_items,
        &packs,
        Helpers {
            toc_json,
            flat_json,
            shared: shared.is_some(),
            name_dicts: !name_dicts.is_empty(),
            encrypted_names,
            version: &version,
        },
        summary_base,
        warnings,
    );
    let failed = !matches!(result, Ok(Outcome::Done(_)));
    if failed {
        run.set_phase("Removing what this run wrote");
        cleanup(&run, out, created_out, &gb_items, &other_items);
    }
    match result {
        Ok(Outcome::Done(mut s)) => {
            s.seconds = started.elapsed().as_secs_f64();
            if !casc.is_current() {
                s.warnings.push(
                    "The install was patched while this ran; some files may be from the new build. Run it again."
                        .into(),
                );
            }
            log::info!(target: "extract", "wrote {} files in {:.0} s ({} parse errors, {} encrypted skipped)",
                s.files, s.seconds, s.parse_errors, s.encrypted);
            Ok(Outcome::Done(s))
        }
        other => other,
    }
}

/// The packs the extraction step copies out of the install.
fn extracted_pack(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".dat") else {
        return false;
    };
    let rest = [
        "StringList-Text-",
        "Texture-Base-",
        "Texture-Text-",
        "wWiseSoundBank-Speech-",
    ]
    .iter()
    .find_map(|p| stem.strip_prefix(p));
    let Some(rest) = rest else { return false };
    let (lang, tail) = match rest.split_once('-') {
        Some((l, t)) => (l, Some(t)),
        None => (rest, None),
    };
    if lang != "Global" && lang != "enUS" {
        return false;
    }
    match tail {
        None => true,
        Some(t) => t.strip_prefix("0x").is_some_and(|h| {
            !h.is_empty()
                && h.bytes()
                    .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        }),
    }
}

struct Helpers<'a> {
    toc_json: Vec<u8>,
    flat_json: Vec<u8>,
    shared: bool,
    name_dicts: bool,
    encrypted_names: Vec<(i64, i64, String)>,
    version: &'a str,
}

const HELPER_FILES: [&str; 14] = [
    "json/base/CoreTOC.dat.json",
    "json/CoreTOC_flat.json",
    "json/base/CoreTOCSharedPayloadsMapping.dat.json",
    "json/base/CoreTOCReplacedSnosMapping.dat.json",
    "json/base/EncryptedSNOs.dat.json",
    "json/base/EncryptedNameDict.dat.json",
    "json/eGameBalanceType.json",
    "json/GBID.json",
    "json/outgoingSnoReferences.json",
    "json/incomingSnoReferences.json",
    "json/snoGroups.json",
    "json/snoFileInfo.json",
    "json/eActorType.json",
    "json/eGizmoType.json",
];
const ROOT_FILES: [&str; 3] = ["definitions.json", "attributeList.json", "buildVersion.txt"];

fn write(path: &Path, bytes: &[u8]) -> Result<()> {
    std::fs::write(path, bytes).with_context(|| format!("writing {}", path.display()))
}

#[allow(clippy::too_many_arguments)]
fn write_all(
    run: &Run<'_>,
    sources: &Sources,
    mut gbid: Gbid,
    gb_items: &[MetaItem],
    other_items: &[MetaItem],
    packs: &[Pack],
    helpers: Helpers<'_>,
    mut summary: Summary,
    mut warnings: Vec<String>,
) -> Result<Outcome> {
    let out = run.json.parent().unwrap_or(&run.json).to_path_buf();
    // folders first
    let mut dirs: Vec<PathBuf> = gb_items
        .iter()
        .chain(other_items)
        .map(|i| run.path(&i.rel))
        .filter_map(|p| p.parent().map(Path::to_path_buf))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    dirs.extend(packs.iter().map(|p| run.json.join(&p.dir)));
    dirs.push(run.json.join("base"));
    for d in &dirs {
        std::fs::create_dir_all(d).with_context(|| format!("creating {}", d.display()))?;
    }

    // what parse.js writes before parsing
    let toc = run.toc;
    write(&run.json.join("base/CoreTOC.dat.json"), &helpers.toc_json)?;
    write(&run.json.join("CoreTOC_flat.json"), &helpers.flat_json)?;
    if helpers.shared {
        write(
            &run.json.join("base/CoreTOCSharedPayloadsMapping.dat.json"),
            &toc.shared_payloads_json(),
        )?;
    }
    write(
        &run.json.join("base/CoreTOCReplacedSnosMapping.dat.json"),
        &toc.replaced_json(),
    )?;
    write(
        &run.json.join("base/EncryptedSNOs.dat.json"),
        &toc.encrypted_json(),
    )?;
    if helpers.name_dicts {
        let mut by_group: Vec<(i64, Vec<(i64, String)>)> = Vec::new();
        for (g, s, n) in &helpers.encrypted_names {
            match by_group.iter_mut().find(|(k, _)| k == g) {
                Some((_, l)) => l.push((*s, n.clone())),
                None => by_group.push((*g, vec![(*s, n.clone())])),
            }
        }
        let mut map = serde_json::Map::new();
        for g in js::key_order(by_group.iter().map(|(g, _)| *g)) {
            let list = &by_group
                .iter()
                .find(|(k, _)| *k == g)
                .map(|(_, l)| l)
                .cloned()
                .unwrap_or_default();
            let mut last: HashMap<i64, &str> = HashMap::new();
            for (s, n) in list {
                last.insert(*s, n);
            }
            let mut inner = serde_json::Map::new();
            for s in js::key_order(list.iter().map(|(s, _)| *s)) {
                inner.insert(s.to_string(), Value::from(last[&s]));
            }
            map.insert(g.to_string(), Value::Object(inner));
        }
        write(
            &run.json.join("base/EncryptedNameDict.dat.json"),
            &pretty(&Value::Object(map)),
        )?;
    }

    let mut edges: Vec<(i64, Vec<i64>)> = Vec::new();
    let mut gb_map: Vec<(i64, Vec<String>)> = Vec::new();
    let merge_gb = |gbid: &mut Gbid, gb: &[(i64, Vec<(i64, String)>)]| {
        for (t, rows) in gb {
            gbid.ensure_group(*t);
            for (h, n) in rows {
                gbid.add(*t, *h, n);
            }
        }
    };

    // read the game balance tables once; they're parsed twice
    run.set_phase("Reading game balance tables");
    let gb_bytes: Vec<Option<Vec<u8>>> = gb_items
        .par_iter()
        .map(|i| run.casc.read(PayloadKind::Meta, i.sno).ok())
        .collect();
    if run.cancelled() {
        return Ok(Outcome::Cancelled);
    }

    // DataAttributes first: its table renames attributes for everything after it
    let mut attributes = run.defs.attributes.clone();
    if let Some(pos) = gb_items
        .iter()
        .position(|i| i.rel.ends_with("DataAttributes.gam"))
        && let Some(bytes) = &gb_bytes[pos]
    {
        let parser = Parser {
            defs: run.defs,
            toc,
            gbid: &gbid,
            attributes: &run.defs.attributes,
        };
        let parsed = run.parse_meta(&parser, &gb_items[pos].rel, bytes);
        if let Some(e) = &parsed.error {
            bail!(
                "{} couldn't be parsed ({e}); the definitions don't match this build",
                gb_items[pos].rel
            );
        }
        let value: Value = serde_json::from_slice(&parsed.bytes)?;
        if let Some(entries) = value
            .pointer("/ptData/0/tEntries")
            .and_then(Value::as_array)
        {
            for a in entries {
                let key = a
                    .get("nDataAttribKey")
                    .and_then(Value::as_i64)
                    .map(|k| k as i32);
                if let (Some(key), Some(name)) = (key, a.get("szName").and_then(Value::as_str)) {
                    attributes.insert(i64::from(key), name.to_owned());
                }
            }
        }
        if let Some(t) = parsed.gb_type {
            add_gb_map(t, &gb_items[pos].rel, &mut gb_map);
        }
        merge_gb(&mut gbid, &parsed.gb);
        edges.extend(parsed.refs);
    }

    // collect pass: every table's GBIDs, before anything that names them is parsed
    run.set_phase("Game balance tables");
    {
        let parser = Parser {
            defs: run.defs,
            toc,
            gbid: &gbid,
            attributes: &attributes,
        };
        let collected: Vec<Parsed> = gb_items
            .par_iter()
            .zip(gb_bytes.par_iter())
            .map(|(item, bytes)| {
                let p = match bytes {
                    Some(b) => {
                        let mut p = run.parse_meta(&parser, &item.rel, b);
                        p.bytes = Vec::new();
                        p
                    }
                    None => Parsed::default(),
                };
                run.step(1);
                p
            })
            .collect();
        for p in collected {
            merge_gb(&mut gbid, &p.gb);
            edges.extend(p.refs);
        }
    }
    if run.cancelled() {
        return Ok(Outcome::Cancelled);
    }

    // parse pass: tables, then every other folder, in chunks
    run.set_phase("Files");
    let mut files = 0usize;
    let mut errors = 0usize;
    let mut first_errors: Vec<String> = Vec::new();
    let mut skipped = 0usize;
    let all: Vec<(&MetaItem, Option<&Vec<u8>>)> = gb_items
        .iter()
        .zip(gb_bytes.iter().map(Option::as_ref))
        .chain(other_items.iter().map(|i| (i, None)))
        .collect();
    let gb_count = gb_items.len();
    for (chunk_no, chunk) in all.chunks(2048).enumerate() {
        if run.cancelled() {
            return Ok(Outcome::Cancelled);
        }
        let parser = Parser {
            defs: run.defs,
            toc,
            gbid: &gbid,
            attributes: &attributes,
        };
        let results: Vec<Result<Option<Parsed>>> = chunk
            .par_iter()
            .enumerate()
            .map(|(i, (item, cached))| {
                let owned;
                let bytes = match cached {
                    Some(b) => *b,
                    None => {
                        let is_gb = chunk_no * 2048 + i < gb_count;
                        match (is_gb, run.casc.read(PayloadKind::Meta, item.sno)) {
                            (true, _) => {
                                run.step(1);
                                return Ok(None);
                            }
                            (false, Ok(b)) => {
                                owned = b;
                                &owned
                            }
                            (false, Err(_)) => {
                                run.step(1);
                                return Ok(None);
                            }
                        }
                    }
                };
                let mut p = run.parse_meta(&parser, &item.rel, bytes);
                write(&run.path(&item.rel), &p.bytes)?;
                p.bytes = Vec::new();
                run.step(1);
                Ok(Some(p))
            })
            .collect();
        for (r, (item, _)) in results.into_iter().zip(chunk) {
            match r? {
                None => skipped += 1,
                Some(p) => {
                    files += 1;
                    if let Some(e) = p.error {
                        errors += 1;
                        if first_errors.len() < 20 {
                            first_errors.push(format!("{}: {e}", item.rel));
                        }
                    }
                    if let Some(t) = p.gb_type {
                        add_gb_map(t, &item.rel, &mut gb_map);
                    }
                    merge_gb(&mut gbid, &p.gb);
                    edges.extend(p.refs);
                }
            }
        }
    }

    // combined packs
    run.set_phase("Text and texture packs");
    let mut pack_count = 0usize;
    let mut encrypted_packs = 0usize;
    let mut pack_unsafe = 0usize;
    for pack in packs {
        if run.cancelled() {
            return Ok(Outcome::Cancelled);
        }
        let bytes = match run.casc.read_file(&pack.name) {
            Ok(b) => b,
            Err(CascError::Encrypted { key }) => {
                // whole packs of text for unreleased content; d4data has none of their files either
                log::info!(target: "extract", "{}: encrypted (key {key}), skipped", pack.name);
                encrypted_packs += 1;
                continue;
            }
            Err(e) => {
                warnings.push(format!("{}: {e}; its files were skipped", pack.name));
                continue;
            }
        };
        let entries = match pack_entries(&bytes, pack.group) {
            Ok(e) => e,
            Err(e) => {
                warnings.push(format!("{}: {e}; its files were skipped", pack.name));
                continue;
            }
        };
        pack_count += 1;
        let format_hash = toc.format_hashes.get(&pack.group).copied().unwrap_or(0);
        let type_hash = run.defs.type_for_format.get(&format_hash).copied();
        let mut stop = false;
        for chunk in entries.chunks(2048) {
            if run.cancelled() {
                return Ok(Outcome::Cancelled);
            }
            let parser = Parser {
                defs: run.defs,
                toc,
                gbid: &gbid,
                attributes: &attributes,
            };
            let name_of = |sno: &i64| {
                toc.flat
                    .get(sno)
                    .filter(|(_, g)| *g == pack.group)
                    .map_or("undefined", |(n, _)| n.as_str())
            };
            // a name that can't be a file name is skipped (never written or cleaned up outside the export)
            pack_unsafe += chunk
                .iter()
                .filter(|(sno, _, _)| !safe_name(name_of(sno)))
                .count();
            let parsed: Vec<(String, Parsed)> = chunk
                .par_iter()
                .filter(|(sno, _, _)| safe_name(name_of(sno)))
                .map(|&(sno, start, end)| {
                    let name = name_of(&sno);
                    let rel = format!("{}/{name}.{}", pack.dir, pack.ext);
                    let data = &bytes[start..end];
                    let mut st = FileState::default();
                    let result = match type_hash {
                        Some(th) => parser.parse_file(data, th, &mut st).map_err(|e| e.0),
                        None => Err(format!(
                            "Error: Couldn't get typeHash from formatHash: {format_hash}"
                        )),
                    };
                    let mut p = Parsed {
                        gb: std::mem::take(&mut st.gb),
                        ..Parsed::default()
                    };
                    match result {
                        Ok(v) => {
                            let own = data
                                .get(..4)
                                .map_or(0, |b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
                            p.refs = Some((i64::from(own), js::key_order(st.refs.iter().copied())));
                            p.bytes = file_json(&rel, sno, None, v);
                        }
                        Err(e) => p.error = Some(e),
                    }
                    (rel, p)
                })
                .collect();
            // parse.js stops a pack at its first failing file
            let cut = parsed
                .iter()
                .position(|(_, p)| p.error.is_some())
                .unwrap_or(parsed.len());
            parsed[..cut]
                .par_iter()
                .try_for_each(|(rel, p)| write(&run.path(rel), &p.bytes))?;
            if let Ok(mut l) = run.pack_files.lock() {
                l.extend(parsed[..cut].iter().map(|(r, _)| r.clone()));
            }
            run.step(chunk.len());
            for (rel, p) in parsed.into_iter().take(cut + 1) {
                if let Some(e) = p.error {
                    errors += 1;
                    warnings.push(format!(
                        "{}: {rel} couldn't be parsed ({e}); the rest of this pack was skipped",
                        pack.name
                    ));
                    stop = true;
                    break;
                }
                files += 1;
                merge_gb(&mut gbid, &p.gb);
                edges.extend(p.refs);
            }
            if stop {
                break;
            }
        }
    }

    if pack_unsafe > 0 {
        warnings.push(format!(
            "{pack_unsafe} text or texture files have a name that can't be a file name; they were skipped."
        ));
    }
    if encrypted_packs > 0 {
        warnings.push(format!(
            "{encrypted_packs} text and texture packs are encrypted, so their files were skipped (never decrypted)."
        ));
    }

    run.set_phase("Helper files");
    if run.cancelled() {
        return Ok(Outcome::Cancelled);
    }
    if !gb_map.is_empty() {
        let mut map = serde_json::Map::new();
        for t in js::key_order(gb_map.iter().map(|(t, _)| *t)) {
            let list = gb_map
                .iter()
                .find(|(k, _)| *k == t)
                .map(|(_, l)| l.clone())
                .unwrap_or_default();
            map.insert(t.to_string(), Value::from(list));
        }
        write(
            &run.json.join("eGameBalanceType.json"),
            &pretty(&Value::Object(map)),
        )?;
    }
    if !gbid.groups.is_empty() {
        write(&run.json.join("GBID.json"), &gbid.to_json())?;
    }
    let (outgoing, incoming) = reference_maps(&edges);
    write(
        &run.json.join("outgoingSnoReferences.json"),
        &compact_map(&outgoing),
    )?;
    write(
        &run.json.join("incomingSnoReferences.json"),
        &compact_map(&incoming),
    )?;
    for name in [
        "snoGroups.json",
        "snoFileInfo.json",
        "eActorType.json",
        "eGizmoType.json",
    ] {
        let src = sources.json(name);
        if src.is_file() {
            std::fs::copy(&src, run.json.join(name))
                .with_context(|| format!("copying {}", src.display()))?;
        }
    }
    std::fs::copy(sources.definitions(), out.join("definitions.json"))
        .context("copying definitions.json")?;
    std::fs::copy(sources.attribute_list(), out.join("attributeList.json"))
        .context("copying attributeList.json")?;
    write(&out.join("buildVersion.txt"), helpers.version.as_bytes())?;

    if errors > 0 {
        warnings.push(format!(
            "{errors} files couldn't be parsed (written as {{\"err\":{{}}}}), e.g. {}",
            first_errors.first().map_or("", String::as_str)
        ));
        for e in &first_errors {
            log::warn!(target: "extract", "{e}");
        }
    }
    summary.files = files;
    summary.parse_errors = errors;
    summary.unavailable += skipped;
    summary.packs = pack_count;
    summary.warnings = warnings;
    Ok(Outcome::Done(summary))
}

/// `gbMap[type].push(newFileName)` unless it's already listed.
fn add_gb_map(t: i64, rel: &str, gb_map: &mut Vec<(i64, Vec<String>)>) {
    let name = format!("json/{rel}.json");
    match gb_map.iter_mut().find(|(k, _)| *k == t) {
        Some((_, l)) => {
            if !l.contains(&name) {
                l.push(name);
            }
        }
        None => gb_map.push((t, vec![name])),
    }
}

/// Deletes the files this run wrote (and the folders it made, when they end up empty).
fn cleanup(run: &Run<'_>, out: &Path, created_out: bool, gb: &[MetaItem], other: &[MetaItem]) {
    let pack_files = run.pack_files.lock().map(|l| l.clone()).unwrap_or_default();
    let mut dirs = HashSet::new();
    gb.par_iter()
        .chain(other.par_iter())
        .map(|i| run.path(&i.rel))
        .chain(pack_files.par_iter().map(|r| run.path(r)))
        .for_each(|p| {
            let _ = std::fs::remove_file(&p);
        });
    for p in gb
        .iter()
        .chain(other)
        .map(|i| run.path(&i.rel))
        .chain(pack_files.iter().map(|r| run.path(r)))
    {
        if let Some(d) = p.parent() {
            dirs.insert(d.to_path_buf());
        }
    }
    for f in HELPER_FILES {
        let _ = std::fs::remove_file(out.join(f));
    }
    for f in ROOT_FILES {
        let _ = std::fs::remove_file(out.join(f));
    }
    // remove empty folders, deepest first, up to and including <out>/json
    let mut all: Vec<PathBuf> = Vec::new();
    for d in dirs {
        let mut cur = Some(d.as_path());
        while let Some(c) = cur {
            if !c.starts_with(&run.json) {
                break;
            }
            all.push(c.to_path_buf());
            cur = c.parent();
        }
    }
    all.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
    all.dedup();
    for d in all {
        let _ = std::fs::remove_dir(&d);
    }
    let _ = std::fs::remove_dir(&run.json);
    if created_out {
        let _ = std::fs::remove_dir(out);
    }
}

/// A TOC name, folder or extension that can be one part of a path in the export: no separators, no `.`/`..`, no
/// characters Windows refuses in file names (`:` would open an alternate stream), nothing longer than 200 bytes. Real
/// names always pass (d4data's own export exists on Windows); this keeps a damaged TOC from writing, or a cancel from
/// deleting, anything outside the export folder.
fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && name != "."
        && name != ".."
        && !name
            .chars()
            .any(|c| c < ' ' || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsafe_names_are_refused() {
        for ok in [
            "QST_Test_01",
            "Axe Bad Data",
            "Name (2)",
            "x.y",
            "__synthetic__ é",
        ] {
            assert!(safe_name(ok), "{ok}");
        }
        for bad in [
            "",
            ".",
            "..",
            "..\\x",
            "a/b",
            "a\\b",
            "C:x",
            "a:stream",
            "a*b",
            "a\u{1}b",
            &"x".repeat(201),
        ] {
            assert!(!safe_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn ntfs_order_is_upper_case() {
        let mut v = vec!["b_x", "B", "a_b", "AB", "a", "_z"];
        v.sort_by(|a, b| ntfs_cmp(a, b));
        // '_' (0x5F) sorts after the upper-case letters
        assert_eq!(v, ["a", "AB", "a_b", "B", "b_x", "_z"]);
    }

    #[test]
    fn packs_the_extraction_copies() {
        assert!(extracted_pack("StringList-Text-enUS.dat"));
        assert!(extracted_pack("Texture-Base-Global-0x1a2b.dat"));
        assert!(extracted_pack("wWiseSoundBank-Speech-enUS.dat"));
        assert!(!extracted_pack("StringList-Text-deDE.dat"));
        assert!(!extracted_pack("Texture-Base-Global-0xZZ.dat"));
        assert!(!extracted_pack("StringList-Base-enUS.dat"));
    }

    #[test]
    fn reference_maps_like_javascript() {
        let edges = vec![(20, vec![5, -3, 1]), (10, vec![5, -7]), (20, vec![2])];
        let (out, inc) = reference_maps(&edges);
        assert_eq!(out, vec![(10, vec![5, -7]), (20, vec![1, 2, 5, -3])]);
        assert_eq!(
            inc,
            vec![
                (1, vec![20]),
                (2, vec![20]),
                (5, vec![10, 20]),
                (-3, vec![20]),
                (-7, vec![10])
            ]
        );
        assert_eq!(
            String::from_utf8(compact_map(&out)).unwrap(),
            r#"{"10":[5,-7],"20":[1,2,5,-3]}"#
        );
    }

    #[test]
    fn pack_alignment() {
        // two entries in a non-StringList pack: each starts 8-aligned plus 8 bytes, with its SNO first
        let mut f = Vec::new();
        f.extend_from_slice(&0x44CF_00F5u32.to_le_bytes());
        f.extend_from_slice(&2u32.to_le_bytes());
        for (sno, size) in [(9001u32, 4u32), (9002, 6)] {
            f.extend_from_slice(&sno.to_le_bytes());
            f.extend_from_slice(&size.to_le_bytes());
        }
        // header is 24 bytes; first data at align8(24) + 8 = 32
        f.resize(32, 0);
        f.extend_from_slice(&9001u32.to_le_bytes());
        // next: align8(36) + 8 = 48
        f.resize(48, 0);
        f.extend_from_slice(&9002u32.to_le_bytes());
        f.extend_from_slice(&[1, 2]);
        let e = pack_entries(&f, 44).unwrap();
        assert_eq!(e, vec![(9001, 32, 36), (9002, 48, 54)]);
        assert!(pack_entries(&f, 42).is_err());
    }
}
