//! Lazy access to one export file for the entity page: the children of any node, a page at a time, and
//! raw lines. Only the file's text is kept in memory; each request parses just the levels it needs, so a
//! 79 MB file opens without building a tree.

use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use anyhow::{Context, bail};
use serde::de::{Deserializer, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use serde_json::value::RawValue;

use crate::entity::RefKind;
use crate::extract::is_handle_key;
use crate::source::{Source, Stamp};

/// Longest string value sent to the UI in a tree node (the raw view shows everything).
const MAX_TEXT_CHARS: usize = 1000;
/// Longest raw line sent to the UI.
const MAX_LINE_CHARS: usize = 2000;
/// Cached node ranges per document before the cache is reset.
const MAX_RANGES: usize = 20_000;

/// One export file's text, plus caches that make repeated requests cheap.
pub struct Doc {
    text: String,
    line_starts: OnceLock<Vec<usize>>,
    /// Byte ranges of nodes already located, keyed by pointer.
    ranges: Mutex<HashMap<String, (usize, usize)>>,
}

/// One level of a container: its entries with their raw (unparsed) values.
enum Level<'a> {
    Object(Vec<(String, &'a RawValue)>),
    Array(Vec<&'a RawValue>),
    Scalar,
}

impl<'de> Deserialize<'de> for Level<'de> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Level<'de>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a JSON value")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut m: A) -> Result<Level<'de>, A::Error> {
                let mut out = Vec::with_capacity(m.size_hint().unwrap_or(8));
                while let Some(entry) = m.next_entry::<String, &'de RawValue>()? {
                    out.push(entry);
                }
                Ok(Level::Object(out))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut s: A) -> Result<Level<'de>, A::Error> {
                let mut out = Vec::with_capacity(s.size_hint().unwrap_or(8));
                while let Some(v) = s.next_element::<&'de RawValue>()? {
                    out.push(v);
                }
                Ok(Level::Array(out))
            }
            fn visit_bool<E>(self, _: bool) -> Result<Level<'de>, E> {
                Ok(Level::Scalar)
            }
            fn visit_i64<E>(self, _: i64) -> Result<Level<'de>, E> {
                Ok(Level::Scalar)
            }
            fn visit_u64<E>(self, _: u64) -> Result<Level<'de>, E> {
                Ok(Level::Scalar)
            }
            fn visit_f64<E>(self, _: f64) -> Result<Level<'de>, E> {
                Ok(Level::Scalar)
            }
            fn visit_str<E>(self, _: &str) -> Result<Level<'de>, E> {
                Ok(Level::Scalar)
            }
            fn visit_unit<E>(self) -> Result<Level<'de>, E> {
                Ok(Level::Scalar)
            }
        }
        d.deserialize_any(V)
    }
}

/// Splits a path such as `ptData[0].tEntries[name=S15_Example]`, `ptData.0.tEntries.3` or
/// `.arPhases[2]/arCallbackSets` into segments; text inside brackets stays whole (it may hold dots or slashes).
pub fn parse_path(path: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = path.chars();
    let flush = |cur: &mut String, out: &mut Vec<String>| {
        let t = cur.trim();
        if !t.is_empty() {
            out.push(t.to_string());
        }
        cur.clear();
    };
    while let Some(c) = chars.next() {
        match c {
            '.' | '/' => flush(&mut cur, &mut out),
            '[' => {
                flush(&mut cur, &mut out);
                for d in chars.by_ref() {
                    if d == ']' {
                        break;
                    }
                    cur.push(d);
                }
                flush(&mut cur, &mut out);
            }
            _ => cur.push(c),
        }
    }
    flush(&mut cur, &mut out);
    out
}

fn dotted<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    key.split('.')
        .filter(|k| !k.is_empty())
        .try_fold(v, |v, k| match v {
            Value::Object(m) => m.get(k),
            Value::Array(a) => k.parse::<usize>().ok().and_then(|i| a.get(i)),
            _ => None,
        })
}

fn element_matches(v: &Value, key: &str, want: &str, exact: bool) -> bool {
    let same = |s: &str| {
        if exact {
            s == want
        } else {
            s.eq_ignore_ascii_case(want)
        }
    };
    let hit = |c: &Value| match c {
        Value::String(s) => same(s),
        Value::Number(n) => n.to_string() == want,
        Value::Bool(b) => b.to_string() == want,
        Value::Object(o) => o.get("name").and_then(Value::as_str).is_some_and(same),
        _ => false,
    };
    let candidates: Vec<&str> = if key == "name" {
        vec!["name", "tHeader.szName", "szName", "szLabel", "snoname"]
    } else {
        vec![key]
    };
    candidates.into_iter().filter_map(|k| dotted(v, k)).any(hit)
}

fn level(raw: &str) -> anyhow::Result<Level<'_>> {
    Ok(serde_json::from_str(raw)?)
}

fn first_byte(raw: &str) -> u8 {
    raw.as_bytes().first().copied().unwrap_or(b'n')
}

fn cut_chars(s: &str, max: usize) -> (&str, bool) {
    match s.char_indices().nth(max) {
        Some((i, _)) => (&s[..i], true),
        None => (s, false),
    }
}

fn pointer_key(pointer: &[String]) -> String {
    pointer.join("\u{1}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NodeKind {
    Object,
    Array,
    String,
    Number,
    Bool,
    Null,
}

/// A reference found in the file. `doc` fills in what the JSON says; `entity::resolve_links` adds what
/// the index knows (display name, whether the target exists, the GameBalance row, the texture frame).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub kind: RefKind,
    /// Target SNO (SNO references, the marker set of a marker handle).
    pub sno: Option<i64>,
    pub group: Option<String>,
    pub name: Option<String>,
    pub display: Option<String>,
    /// ok / encrypted / replaced / notExported / missing.
    pub status: Option<&'static str>,
    /// GBID, handle value or marker nID.
    pub value: Option<i64>,
    pub gb_type: Option<i64>,
    /// Extra text: a GameBalance row name, "frame 3", a label's text.
    pub detail: Option<String>,
    /// Marker handles: what the marker places (`tMarkerSet[nID].snoname`, usually an actor).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker: Option<Box<crate::entity::Target>>,
}

impl Link {
    fn new(kind: RefKind) -> Link {
        Link {
            kind,
            sno: None,
            group: None,
            name: None,
            display: None,
            status: None,
            value: None,
            gb_type: None,
            detail: None,
            marker: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    /// Field name, or the index inside an array.
    pub key: String,
    pub kind: NodeKind,
    /// Scalars: the value as written (strings unquoted and cut to 1,000 characters).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
    /// Containers: number of children shown (in clean mode `__*` fields are not counted).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<usize>,
    /// Objects: the `__type__` value.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub type_name: Option<String>,
    /// Objects: a short label such as a row name, `UID 12` or `#4`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    /// The reference a summary was made from ("Name × 2"), so the resolver can show its display name.
    #[serde(skip)]
    pub summary_link: Option<Link>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<Link>,
    /// Filled when children were requested eagerly (`depth > 1`). May hold only the first page.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<Node>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Children {
    pub pointer: Vec<String>,
    /// Number of children shown in this mode.
    pub total: usize,
    pub offset: usize,
    pub nodes: Vec<Node>,
    /// `__*` fields hidden in clean mode.
    pub hidden: usize,
}

#[derive(Debug, Clone, Copy)]
pub struct ChildOptions {
    pub offset: usize,
    pub limit: usize,
    /// Hide `__*` fields (the reference and header internals).
    pub clean: bool,
    /// 1 = just these children; more = also their children, down to this many levels.
    pub depth: u32,
    /// Maximum number of nodes returned when `depth > 1`.
    pub budget: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lines {
    pub total: usize,
    pub start: usize,
    pub lines: Vec<String>,
}

impl Doc {
    pub fn from_bytes(bytes: Vec<u8>) -> anyhow::Result<Doc> {
        let mut text = String::from_utf8(bytes).context("the file is not valid UTF-8")?;
        if text.starts_with('\u{feff}') {
            text.drain(..'\u{feff}'.len_utf8());
        }
        Ok(Doc {
            text,
            line_starts: OnceLock::new(),
            ranges: Mutex::new(HashMap::new()),
        })
    }

    pub fn len(&self) -> usize {
        self.text.len()
    }

    /// The whole file (without a byte-order mark).
    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }

    fn root_range(&self) -> (usize, usize) {
        let start = self.text.len() - self.text.trim_start().len();
        let end = self.text.trim_end().len();
        (start, end.max(start))
    }

    fn offset_of(&self, raw: &RawValue) -> (usize, usize) {
        let start = raw.get().as_ptr() as usize - self.text.as_ptr() as usize;
        (start, start + raw.get().len())
    }

    /// Byte range of the node at `pointer` (field names and array indexes from the root).
    fn locate(&self, pointer: &[String]) -> anyhow::Result<(usize, usize)> {
        let (mut depth, mut range) = {
            let ranges = self.ranges.lock().unwrap_or_else(|e| e.into_inner());
            let mut depth = pointer.len();
            loop {
                if depth == 0 {
                    break (0, self.root_range());
                }
                if let Some(r) = ranges.get(&pointer_key(&pointer[..depth])) {
                    break (depth, *r);
                }
                depth -= 1;
            }
        };
        let mut found = Vec::new();
        while depth < pointer.len() {
            let seg = &pointer[depth];
            let raw = &self.text[range.0..range.1];
            let child = match level(raw)? {
                Level::Object(entries) => entries.into_iter().find(|(k, _)| k == seg).map(|e| e.1),
                Level::Array(items) => seg
                    .parse::<usize>()
                    .ok()
                    .and_then(|i| items.get(i).copied()),
                Level::Scalar => None,
            };
            let Some(child) = child else {
                bail!("the file has no field at {}", pointer[..=depth].join("."));
            };
            range = self.offset_of(child);
            depth += 1;
            found.push((pointer_key(&pointer[..depth]), range));
        }
        if !found.is_empty() {
            let mut ranges = self.ranges.lock().unwrap_or_else(|e| e.into_inner());
            if ranges.len() > MAX_RANGES {
                ranges.clear();
            }
            ranges.extend(found);
        }
        Ok(range)
    }

    /// Turns a parsed path ([`parse_path`]) into a pointer: on an array, a segment `key=value` picks the first
    /// element whose `key` (a dotted path inside the element) is `value`, and a bare name that isn't a number
    /// picks the element named so (its `name`, `tHeader.szName`, `szName` or reference `name`). Exact matches
    /// win over ones ignoring case.
    pub fn resolve_path(&self, segs: &[String]) -> anyhow::Result<Vec<String>> {
        let mut pointer: Vec<String> = Vec::new();
        for seg in segs {
            let (start, end) = self.locate(&pointer)?;
            let raw = &self.text[start..end];
            let picked = match level(raw)? {
                Level::Array(items) if seg.parse::<usize>().is_err() => {
                    let (key, want) = match seg.split_once('=') {
                        Some((k, v)) => (k.trim(), v.trim()),
                        None => ("name", seg.as_str()),
                    };
                    let values: Vec<Value> = items
                        .iter()
                        .map(|v| serde_json::from_str(v.get()).unwrap_or(Value::Null))
                        .collect();
                    let find = |exact: bool| {
                        values
                            .iter()
                            .position(|v| element_matches(v, key, want, exact))
                    };
                    let Some(i) = find(true).or_else(|| find(false)) else {
                        bail!(
                            "no element of {} has {key} = {want}",
                            if pointer.is_empty() {
                                "the root".to_string()
                            } else {
                                pointer.join(".")
                            }
                        );
                    };
                    i.to_string()
                }
                _ => seg.clone(),
            };
            pointer.push(picked);
        }
        self.locate(&pointer)?;
        Ok(pointer)
    }

    /// The children of the node at `pointer`, a page at a time.
    pub fn children(&self, pointer: &[String], opts: &ChildOptions) -> anyhow::Result<Children> {
        let (start, end) = self.locate(pointer)?;
        let mut budget = opts.budget.max(opts.limit);
        let (total, hidden, nodes) = list(
            &self.text[start..end],
            opts.offset,
            opts.limit,
            opts.clean,
            opts.depth.max(1),
            &mut budget,
        )?;
        Ok(Children {
            pointer: pointer.to_vec(),
            total,
            offset: opts.offset,
            nodes,
            hidden,
        })
    }

    /// The node at `pointer` itself (used for the root summary and for links to a sub-node).
    pub fn node(&self, pointer: &[String], clean: bool) -> anyhow::Result<Node> {
        let (start, end) = self.locate(pointer)?;
        node_of(
            pointer.last().cloned().unwrap_or_default(),
            &self.text[start..end],
            clean,
        )
    }

    /// The pointer of the deepest node whose text contains byte `offset`.
    fn pointer_at(&self, offset: usize) -> anyhow::Result<Vec<String>> {
        let mut range = self.root_range();
        let mut pointer = Vec::new();
        loop {
            let raw = &self.text[range.0..range.1];
            let next = match level(raw)? {
                Level::Object(entries) => entries.into_iter().find_map(|(k, v)| {
                    let r = self.offset_of(v);
                    (r.0 <= offset && offset < r.1).then_some((k, r))
                }),
                Level::Array(items) => items.into_iter().enumerate().find_map(|(i, v)| {
                    let r = self.offset_of(v);
                    (r.0 <= offset && offset < r.1).then_some((i.to_string(), r))
                }),
                Level::Scalar => None,
            };
            match next {
                Some((key, r)) => {
                    pointer.push(key);
                    range = r;
                }
                None => return Ok(pointer),
            }
        }
    }

    /// Byte offsets where `"<key>"` is followed (after `:` and spaces) by text starting with `value`.
    fn key_value_hits(&self, key: &str, value: &str) -> Vec<usize> {
        let needle = format!("\"{key}\"");
        self.text
            .match_indices(needle.as_str())
            .filter_map(|(i, _)| {
                let rest = &self.text[i + needle.len()..];
                let after_colon = rest.trim_start().strip_prefix(':')?.trim_start();
                let at = self.text.len() - after_colon.len();
                after_colon.starts_with(value).then_some(at)
            })
            .collect()
    }

    /// The pointer of the GameBalance row named `name` (the object holding `tHeader.szName`), exact match
    /// first, then ignoring case.
    pub fn find_row(&self, name: &str) -> anyhow::Result<Option<Vec<String>>> {
        let quoted = serde_json::to_string(name)?;
        let from_hit = |at: usize| -> anyhow::Result<Option<Vec<String>>> {
            let mut p = self.pointer_at(at)?;
            if p.len() >= 2 && p[p.len() - 1] == "szName" && p[p.len() - 2] == "tHeader" {
                p.truncate(p.len() - 2);
                return Ok(Some(p));
            }
            Ok(None)
        };
        for at in self.key_value_hits("szName", &quoted) {
            let tail = &self.text[at + quoted.len()..];
            if !tail.trim_start().starts_with([',', '}']) {
                continue;
            }
            if let Some(p) = from_hit(at)? {
                return Ok(Some(p));
            }
        }
        let wanted = name.to_lowercase();
        for at in self.key_value_hits("szName", "\"") {
            let Some(end) = self.text[at + 1..].find('"') else {
                continue;
            };
            if self.text[at + 1..at + 1 + end].to_lowercase() == wanted
                && let Some(p) = from_hit(at)?
            {
                return Ok(Some(p));
            }
        }
        Ok(None)
    }

    /// The pointer of marker `nid` in a MarkerSet (`tMarkerSet[i]`), preferring the top level over
    /// markers nested deeper.
    pub fn find_marker(&self, nid: i64) -> anyhow::Result<Option<Vec<String>>> {
        let value = nid.to_string();
        let mut best: Option<Vec<String>> = None;
        for at in self.key_value_hits("nID", &value) {
            let next = self
                .text
                .as_bytes()
                .get(at + value.len())
                .copied()
                .unwrap_or(b',');
            if next.is_ascii_digit() || next == b'.' {
                continue;
            }
            let mut p = self.pointer_at(at)?;
            if p.len() < 3 || p[p.len() - 1] != "nID" || p[p.len() - 3] != "tMarkerSet" {
                continue;
            }
            p.pop();
            if best.as_ref().is_none_or(|b| p.len() < b.len()) {
                let top = p.len() == 2;
                best = Some(p);
                if top {
                    break;
                }
            }
        }
        Ok(best)
    }

    fn line_starts(&self) -> &[usize] {
        self.line_starts.get_or_init(|| {
            let mut starts = vec![0];
            starts.extend(
                self.text
                    .bytes()
                    .enumerate()
                    .filter(|(_, b)| *b == b'\n')
                    .map(|(i, _)| i + 1),
            );
            if starts.len() > 1 && starts.last() == Some(&self.text.len()) {
                starts.pop();
            }
            starts
        })
    }

    /// Raw lines `start..start+count` (long lines are cut).
    pub fn lines(&self, start: usize, count: usize) -> Lines {
        let starts = self.line_starts();
        let total = if self.text.is_empty() {
            0
        } else {
            starts.len()
        };
        let end = (start + count).min(total);
        let lines = (start.min(end)..end)
            .map(|i| {
                let a = starts[i];
                let b = starts.get(i + 1).copied().unwrap_or(self.text.len());
                let line = self.text[a..b].trim_end_matches(['\r', '\n']);
                let (shown, cut) = cut_chars(line, MAX_LINE_CHARS);
                if cut {
                    format!("{shown} …")
                } else {
                    shown.to_owned()
                }
            })
            .collect();
        Lines {
            total,
            start,
            lines,
        }
    }
}

/// Lists the children of a container. Returns (total shown, hidden, the requested page).
fn list(
    raw: &str,
    offset: usize,
    limit: usize,
    clean: bool,
    depth: u32,
    budget: &mut usize,
) -> anyhow::Result<(usize, usize, Vec<Node>)> {
    let mut nodes = Vec::new();
    let mut add = |key: String, child: &RawValue, nodes: &mut Vec<Node>| -> anyhow::Result<()> {
        let mut node = node_of(key, child.get(), clean)?;
        *budget = budget.saturating_sub(1);
        if depth > 1 && *budget > 0 && node.count.unwrap_or(0) > 0 {
            let (_, _, kids) = list(child.get(), 0, limit, clean, depth - 1, budget)?;
            node.children = Some(kids);
        }
        nodes.push(node);
        Ok(())
    };
    match first_byte(raw) {
        b'{' => {
            let Level::Object(entries) = level(raw)? else {
                return Ok((0, 0, nodes));
            };
            let all = entries.len();
            let visible: Vec<_> = entries
                .into_iter()
                .filter(|(k, _)| !(clean && k.starts_with("__")))
                .collect();
            let (total, hidden) = (visible.len(), all - visible.len());
            for (k, v) in visible.into_iter().skip(offset).take(limit) {
                add(k, v, &mut nodes)?;
            }
            Ok((total, hidden, nodes))
        }
        b'[' => {
            let Level::Array(items) = level(raw)? else {
                return Ok((0, 0, nodes));
            };
            let total = items.len();
            for (i, v) in items.into_iter().enumerate().skip(offset).take(limit) {
                add(i.to_string(), v, &mut nodes)?;
            }
            Ok((total, 0, nodes))
        }
        _ => Ok((0, 0, nodes)),
    }
}

fn get<'a>(entries: &'a [(String, &'a RawValue)], key: &str) -> Option<&'a str> {
    entries.iter().find(|(k, _)| k == key).map(|(_, v)| v.get())
}

fn get_str(entries: &[(String, &RawValue)], key: &str) -> Option<String> {
    get(entries, key)
        .and_then(|raw| serde_json::from_str::<String>(raw).ok())
        .filter(|s| !s.is_empty())
}

fn get_i64(entries: &[(String, &RawValue)], key: &str) -> Option<i64> {
    let raw = get(entries, key)?;
    raw.parse::<i64>()
        .ok()
        .or_else(|| raw.parse::<u64>().ok().map(|u| u as i64))
}

fn node_of(key: String, raw: &str, clean: bool) -> anyhow::Result<Node> {
    let mut node = Node {
        key,
        kind: NodeKind::Null,
        text: None,
        cut: false,
        count: None,
        type_name: None,
        summary: None,
        summary_link: None,
        link: None,
        children: None,
    };
    match first_byte(raw) {
        b'{' => {
            node.kind = NodeKind::Object;
            if let Level::Object(entries) = level(raw)? {
                node.count = Some(
                    entries
                        .iter()
                        .filter(|(k, _)| !(clean && k.starts_with("__")))
                        .count(),
                );
                node.type_name = get_str(&entries, "__type__");
                node.link = link_of(node.type_name.as_deref(), &entries);
                node.summary = summary_of(&entries);
                if node.summary.is_none()
                    && node.link.is_none()
                    && let Some((text, link)) = ref_summary(&entries)
                {
                    node.summary = Some(text);
                    node.summary_link = Some(link);
                }
            }
        }
        b'[' => {
            node.kind = NodeKind::Array;
            if let Level::Array(items) = level(raw)? {
                node.count = Some(items.len());
            }
        }
        b'"' => {
            node.kind = NodeKind::String;
            let s: String = serde_json::from_str(raw)?;
            let (shown, cut) = cut_chars(&s, MAX_TEXT_CHARS);
            node.cut = cut;
            node.text = Some(shown.to_owned());
        }
        b't' | b'f' => {
            node.kind = NodeKind::Bool;
            node.text = Some(raw.to_owned());
        }
        b'n' => node.kind = NodeKind::Null,
        _ => {
            node.kind = NodeKind::Number;
            node.text = Some(raw.to_owned());
            if is_handle_key(&node.key) {
                let value = raw
                    .parse::<i64>()
                    .ok()
                    .or_else(|| raw.parse::<u64>().ok().map(|u| u as i64));
                if let Some(v) = value.filter(|v| *v != 0) {
                    let mut link = Link::new(RefKind::Handle);
                    link.value = Some(v);
                    node.link = Some(link);
                }
            }
        }
    }
    Ok(node)
}

fn link_of(type_name: Option<&str>, entries: &[(String, &RawValue)]) -> Option<Link> {
    match type_name? {
        "DT_SNO" | "DT_SNO_NAME" => {
            let sno = get_i64(entries, "__raw__").filter(|v| *v > 0)?;
            let mut link = Link::new(RefKind::Sno);
            link.sno = Some(sno);
            link.group = get_str(entries, "groupName");
            link.name = get_str(entries, "name").or_else(|| get_str(entries, "__targetFileName__"));
            if get(entries, "__encrypted__").is_some() {
                link.status = Some("encrypted");
            } else if get(entries, "__replaced__").is_some() {
                link.status = Some("replaced");
            }
            Some(link)
        }
        "DT_GBID" => {
            let gbid = get_i64(entries, "__raw__")?;
            if gbid == 0 || gbid == -1 || gbid == 0xFFFF_FFFF {
                return None;
            }
            let mut link = Link::new(RefKind::Gbid);
            link.value = Some(gbid);
            link.gb_type = get_i64(entries, "group");
            link.name = get_str(entries, "name");
            Some(link)
        }
        "MarkerHandle" => {
            let set = get(entries, "snoMarkerSet")?;
            let Ok(Level::Object(inner)) = level(set) else {
                return None;
            };
            let sno = get_i64(&inner, "__raw__").filter(|v| *v > 0)?;
            let mut link = Link::new(RefKind::Marker);
            link.sno = Some(sno);
            link.name = get_str(&inner, "name");
            link.value = get_i64(entries, "nID");
            Some(link)
        }
        _ => None,
    }
}

const SUMMARY_MAX: usize = 80;

/// A short label for an object row: its name, label or id.
fn summary_of(entries: &[(String, &RawValue)]) -> Option<String> {
    let cut = |s: String| cut_chars(&s, SUMMARY_MAX).0.to_owned();
    if let Some(s) = get_str(entries, "szName") {
        return Some(cut(s));
    }
    if let Some(raw) = get(entries, "tHeader")
        && let Ok(Level::Object(header)) = level(raw)
        && let Some(s) = get_str(&header, "szName")
    {
        return Some(cut(s));
    }
    if let Some(label) = get_str(entries, "szLabel") {
        return Some(cut(match get_str(entries, "szText") {
            Some(text) => format!("{label}: {text}"),
            None => label,
        }));
    }
    for (key, prefix) in [
        ("dwUID", "UID "),
        ("uID", "UID "),
        ("nID", "#"),
        ("dwID", "ID "),
    ] {
        // -1 (and the u32 form of it) mean "none", e.g. an empty marker handle.
        if let Some(v) = get_i64(entries, key)
            && v != -1
            && v != 0xFFFF_FFFF
        {
            return Some(format!("{prefix}{v}"));
        }
    }
    for key in ["snoname", "snoName", "snoActor"] {
        if let Some(raw) = get(entries, key)
            && let Ok(Level::Object(inner)) = level(raw)
            && let Some(name) = get_str(&inner, "name")
        {
            return Some(cut(name));
        }
    }
    None
}

/// Objects with more fields than this get no reference summary (they are more than a reference).
const REF_SUMMARY_MAX_FIELDS: usize = 16;

/// A count next to the reference: `nQuantity`, `nCount`, `nStackCount`, `nAmount`, ...
fn is_quantity_key(key: &str) -> bool {
    key.starts_with('n')
        && ["Quantity", "Count", "Amount", "Stack"]
            .iter()
            .any(|w| key.contains(w))
}

/// A short label for a small struct that holds a named reference: "Item_Name × 1" (the resolver swaps in the
/// display name). Returns the label and the reference.
fn ref_summary(entries: &[(String, &RawValue)]) -> Option<(String, Link)> {
    if entries.len() > REF_SUMMARY_MAX_FIELDS {
        return None;
    }
    let link = entries
        .iter()
        .filter(|(k, _)| !k.starts_with("__"))
        .find_map(|(_, raw)| {
            if first_byte(raw.get()) != b'{' {
                return None;
            }
            let Ok(Level::Object(inner)) = level(raw.get()) else {
                return None;
            };
            let link = link_of(get_str(&inner, "__type__").as_deref(), &inner)?;
            (matches!(link.kind, RefKind::Sno | RefKind::Gbid) && link.name.is_some())
                .then_some(link)
        })?;
    let name = link.name.clone()?;
    let name = name.rsplit('/').next().unwrap_or(&name).to_string();
    let quantity = entries
        .iter()
        .find(|(k, _)| is_quantity_key(k))
        .and_then(|(k, _)| get_i64(entries, k));
    let text = match quantity {
        Some(q) => format!("{name} × {q}"),
        None => name,
    };
    Some((cut_chars(&text, SUMMARY_MAX).0.to_owned(), link))
}

/// Recently opened files, newest first, up to a total size.
pub struct DocCache {
    entries: Mutex<Vec<CacheEntry>>,
    max_bytes: usize,
}

/// Files at least this big are announced in the activity log when read.
const LOG_FROM: u64 = 1024 * 1024;

/// `Group/Name.ext.json` for log lines (the folders above stay out of the log).
fn short_name(path: &Path) -> String {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy())
        .unwrap_or_default();
    match path.parent().and_then(Path::file_name) {
        Some(group) => format!("{}/{name}", group.to_string_lossy()),
        None => name.into_owned(),
    }
}

struct CacheEntry {
    path: PathBuf,
    stamp: Stamp,
    doc: Arc<Doc>,
}

impl DocCache {
    pub fn new(max_bytes: usize) -> DocCache {
        DocCache {
            entries: Mutex::new(Vec::new()),
            max_bytes,
        }
    }

    /// Opens an export file read-only (or returns the cached copy if it hasn't changed).
    pub fn open(&self, src: &Source, relpath: &str) -> anyhow::Result<Arc<Doc>> {
        let path = src.path(relpath)?;
        let path = path.as_path();
        let stamp = src
            .stamp(relpath)?
            .with_context(|| format!("reading {}: the file isn't there", path.display()))?;
        let size = stamp.size;
        {
            let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(pos) = entries.iter().position(|e| e.path == path) {
                let entry = entries.remove(pos);
                if entry.stamp == stamp {
                    let doc = entry.doc.clone();
                    entries.insert(0, entry);
                    return Ok(doc);
                }
            }
        }
        let started = std::time::Instant::now();
        let loud = size >= LOG_FROM;
        if loud {
            log::info!(target: "doc", "reading {} ({})", short_name(path), crate::util::bytes(size));
        }
        let bytes = src.read(relpath)?;
        let doc = Arc::new(
            Doc::from_bytes(bytes).with_context(|| format!("reading {}", path.display()))?,
        );
        if loud {
            log::info!(
                target: "doc",
                "{} ready in {}",
                short_name(path),
                crate::util::elapsed(started.elapsed())
            );
        }
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        entries.retain(|e| e.path != path);
        entries.insert(
            0,
            CacheEntry {
                path: path.to_path_buf(),
                stamp,
                doc: doc.clone(),
            },
        );
        let mut total = 0;
        let mut keep = 0;
        for e in entries.iter() {
            total += e.doc.len();
            if keep > 0 && total > self.max_bytes {
                break;
            }
            keep += 1;
        }
        entries.truncate(keep);
        Ok(doc)
    }
}

// __synthetic__: every JSON value in these tests is invented; none comes from game files.
#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"{
 "__snoID__": 5,
 "__type__": "TestDefinition",
 "szName": "Sample",
 "hIcon": 77,
 "hZero": 0,
 "big": 18446744073709551615,
 "arRows": [
  { "__type__": "Row", "tHeader": { "__type__": "GBIDHeader", "szName": "First" }, "nValue": 1 },
  { "__type__": "Row", "dwUID": 12, "snoTarget": { "__raw__": 42, "__group__": 9, "__type__": "DT_SNO", "groupName": "Quest", "name": "Q" } },
  { "snoGone": { "__raw__": 43, "__group__": 9, "__type__": "DT_SNO", "__encrypted__": "aa" } },
  { "gbidThing": { "__raw__": 99, "__type__": "DT_GBID", "group": 7, "name": "Row_A" } },
  { "tMarker": { "__type__": "MarkerHandle", "snoMarkerSet": { "__raw__": 50, "__group__": 33, "__type__": "DT_SNO", "name": "M" }, "nID": 3 } }
 ],
 "szLong": "é"
}"#;

    fn doc() -> Doc {
        Doc::from_bytes(SAMPLE.as_bytes().to_vec()).unwrap()
    }

    fn opts(clean: bool) -> ChildOptions {
        ChildOptions {
            offset: 0,
            limit: 100,
            clean,
            depth: 1,
            budget: 1000,
        }
    }

    fn ptr(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn root_children_clean_and_raw() {
        let d = doc();
        let clean = d.children(&[], &opts(true)).unwrap();
        let keys: Vec<_> = clean.nodes.iter().map(|n| n.key.as_str()).collect();
        assert_eq!(
            keys,
            ["szName", "hIcon", "hZero", "big", "arRows", "szLong"]
        );
        assert_eq!(clean.hidden, 2);
        let raw = d.children(&[], &opts(false)).unwrap();
        assert_eq!(raw.total, 8);
        // Big integers keep their exact text.
        assert_eq!(clean.nodes[3].text.as_deref(), Some("18446744073709551615"));
        // h* fields become handle links; zero handles don't.
        assert_eq!(
            clean.nodes[1].link.as_ref().map(|l| l.kind),
            Some(RefKind::Handle)
        );
        assert!(clean.nodes[2].link.is_none());
        assert_eq!(clean.nodes[4].count, Some(5));
    }

    #[test]
    fn links_and_summaries() {
        let d = doc();
        let rows = d.children(&ptr(&["arRows"]), &opts(true)).unwrap();
        assert_eq!(rows.nodes[0].summary.as_deref(), Some("First"));
        assert_eq!(rows.nodes[1].summary.as_deref(), Some("UID 12"));
        let target = d.children(&ptr(&["arRows", "1"]), &opts(true)).unwrap();
        let link = target.nodes[1].link.as_ref().unwrap();
        assert_eq!(
            (link.kind, link.sno, link.name.as_deref()),
            (RefKind::Sno, Some(42), Some("Q"))
        );
        let gone = d.children(&ptr(&["arRows", "2"]), &opts(true)).unwrap();
        assert_eq!(
            gone.nodes[0].link.as_ref().unwrap().status,
            Some("encrypted")
        );
        let gbid = d.children(&ptr(&["arRows", "3"]), &opts(true)).unwrap();
        let link = gbid.nodes[0].link.as_ref().unwrap();
        assert_eq!(
            (link.kind, link.value, link.gb_type),
            (RefKind::Gbid, Some(99), Some(7))
        );
        let marker = d.children(&ptr(&["arRows", "4"]), &opts(true)).unwrap();
        let link = marker.nodes[0].link.as_ref().unwrap();
        assert_eq!(
            (link.kind, link.sno, link.value),
            (RefKind::Marker, Some(50), Some(3))
        );
    }

    #[test]
    fn paths_pick_elements_by_value() {
        assert_eq!(
            parse_path("ptData[0].tEntries[name=Test_A.b/c]"),
            ["ptData", "0", "tEntries", "name=Test_A.b/c"]
        );
        assert_eq!(
            parse_path(".arPhases[2]/arCallbackSets"),
            ["arPhases", "2", "arCallbackSets"]
        );
        let d = Doc::from_bytes(
            br#"{"__synthetic__": true, "ptData": [{"tEntries": [
                {"tHeader": {"szName": "Test_First"}, "nValue": 1},
                {"tHeader": {"szName": "Test_Second"}, "nValue": 2,
                 "snoWorld": {"__raw__": 5, "__type__": "DT_SNO", "name": "Test_World"}}
            ]}]}"#
                .to_vec(),
        )
        .unwrap();
        let at = |p: &str| d.resolve_path(&parse_path(p)).map(|v| v.join("."));
        assert_eq!(
            at("ptData[0].tEntries[name=Test_Second]").unwrap(),
            "ptData.0.tEntries.1"
        );
        assert_eq!(
            at("ptData.0.tEntries.test_first").unwrap(),
            "ptData.0.tEntries.0"
        );
        assert_eq!(
            at("ptData[0].tEntries[nValue=2]").unwrap(),
            "ptData.0.tEntries.1"
        );
        assert_eq!(
            at("ptData[0].tEntries[snoWorld=Test_World].nValue").unwrap(),
            "ptData.0.tEntries.1.nValue"
        );
        assert!(at("ptData[0].tEntries[name=Missing]").is_err());
        assert!(at("ptData[0].nothing").is_err());
    }

    #[test]
    fn small_structs_are_summed_up_by_their_reference() {
        let d = Doc::from_bytes(
            br#"{"__synthetic__": true, "arIngredients": [
                {"__type__": "RecipeIngredient", "snoCondition": null,
                 "snoItem": {"__raw__": 77, "__type__": "DT_SNO", "groupName": "Item", "name": "Test_Rusty_Pole"},
                 "nQuantity": 3},
                {"__type__": "Holder", "gbidRow": {"__raw__": 5, "__type__": "DT_GBID", "group": 7, "name": "Test_Row"}},
                {"__type__": "Empty", "snoItem": null, "nQuantity": 1}
            ]}"#
            .to_vec(),
        )
        .unwrap();
        let rows = d.children(&ptr(&["arIngredients"]), &opts(true)).unwrap();
        assert_eq!(
            rows.nodes[0].summary.as_deref(),
            Some("Test_Rusty_Pole × 3")
        );
        assert_eq!(
            rows.nodes[0].summary_link.as_ref().and_then(|l| l.sno),
            Some(77)
        );
        assert_eq!(rows.nodes[1].summary.as_deref(), Some("Test_Row"));
        assert_eq!(rows.nodes[2].summary, None);
    }

    #[test]
    fn paging_depth_and_errors() {
        let d = doc();
        let page = d
            .children(
                &ptr(&["arRows"]),
                &ChildOptions {
                    offset: 3,
                    limit: 1,
                    ..opts(true)
                },
            )
            .unwrap();
        assert_eq!(
            (page.total, page.nodes.len(), page.nodes[0].key.as_str()),
            (5, 1, "3")
        );
        let deep = d
            .children(
                &[],
                &ChildOptions {
                    depth: 8,
                    ..opts(true)
                },
            )
            .unwrap();
        let rows = deep.nodes[4].children.as_ref().unwrap();
        assert_eq!(rows.len(), 5);
        assert!(rows[1].children.as_ref().unwrap()[1].children.is_some());
        assert!(d.children(&ptr(&["nope"]), &opts(true)).is_err());
        assert!(d.children(&ptr(&["arRows", "9"]), &opts(true)).is_err());
    }

    #[test]
    fn lines() {
        let d = doc();
        let all = d.lines(0, 1000);
        assert_eq!(all.total, SAMPLE.lines().count());
        assert_eq!(all.lines[0], "{");
        let tail = d.lines(all.total - 1, 10);
        assert_eq!(tail.lines, ["}"]);
        assert!(d.lines(all.total + 5, 10).lines.is_empty());
    }
}
