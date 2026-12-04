//! Readable logic: conditions in plain English, quest flow, and "how do I get in?" for worlds.
//!
//! Sentences come from templates in `rules/conditions.toml` (subconditions) and `rules/quest-events.toml`
//! (quest callback filters); enum names come from [`crate::enums`]. Types without a template are shown by
//! name with their fields, so nothing is hidden. Files are read on demand; nothing here is in the index.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::doc::Link;
use crate::entity::{self, InRef, LinkCache, OutRef, RefKind, Target};
use crate::enums::{self, EnumTable};
use crate::placement::{self, PlacementCache, Vec3};
use crate::search::{BRIEF_COLS, FileBrief, brief};
use crate::snapshot;
use crate::source::Source;

const CONDITION_RULES: &str = include_str!("../../../rules/conditions.toml");
const EVENT_RULES: &str = include_str!("../../../rules/quest-events.toml");

/// Deepest condition nesting rendered (real data goes 4 deep).
const MAX_DEPTH: usize = 32;
/// Inline conditions listed for one file.
const MAX_INLINE: usize = 200;
/// MarkerSets read when looking for portal markers into a world.
const MAX_MARKER_SETS: usize = 40;
/// Files listed per group as evidence that mentions a world.
const MAX_EVIDENCE: usize = 50;
/// Largest file scanned for inline conditions.
const MAX_INLINE_FILE: i64 = 16 << 20;

// ---- Templates -------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
enum Fmt {
    Auto,
    Enum(String),
    Phase(String),
    Callback(String),
    Flags(String),
    Attr,
    Sno,
    Hash,
    If(String, String),
}

#[derive(Debug, Clone, PartialEq)]
enum Seg {
    Lit(String),
    Field { path: Vec<String>, fmt: Fmt },
    Opt(Vec<Seg>),
}

fn parse_template(s: &str) -> Result<Vec<Seg>> {
    let chars: Vec<char> = s.chars().collect();
    let mut pos = 0;
    let segs = parse_segs(&chars, &mut pos, false).with_context(|| format!("template {s:?}"))?;
    Ok(segs)
}

fn parse_segs(c: &[char], pos: &mut usize, in_opt: bool) -> Result<Vec<Seg>> {
    let mut out = Vec::new();
    let mut lit = String::new();
    let flush = |lit: &mut String, out: &mut Vec<Seg>| {
        if !lit.is_empty() {
            out.push(Seg::Lit(std::mem::take(lit)));
        }
    };
    while *pos < c.len() {
        match c[*pos] {
            '[' => {
                flush(&mut lit, &mut out);
                *pos += 1;
                out.push(Seg::Opt(parse_segs(c, pos, true)?));
            }
            ']' => {
                if !in_opt {
                    bail!("']' without '['");
                }
                *pos += 1;
                flush(&mut lit, &mut out);
                return Ok(out);
            }
            '{' => {
                flush(&mut lit, &mut out);
                let Some(len) = c[*pos..].iter().position(|&ch| ch == '}') else {
                    bail!("'{{' without '}}'");
                };
                let spec: String = c[*pos + 1..*pos + len].iter().collect();
                *pos += len + 1;
                out.push(parse_field(&spec)?);
            }
            ch => {
                lit.push(ch);
                *pos += 1;
            }
        }
    }
    if in_opt {
        bail!("'[' without ']'");
    }
    flush(&mut lit, &mut out);
    Ok(out)
}

fn parse_field(spec: &str) -> Result<Seg> {
    let (name, fmt) = match spec.split_once(':') {
        Some((n, f)) => (n, Some(f)),
        None => (spec, None),
    };
    let path: Vec<String> = name.split('.').map(str::to_string).collect();
    if path.iter().any(|p| p.is_empty()) {
        bail!("empty field name in {{{spec}}}");
    }
    let fmt = match fmt {
        None => Fmt::Auto,
        Some("attr") => Fmt::Attr,
        Some("sno") => Fmt::Sno,
        Some("hash") => Fmt::Hash,
        Some(f) => {
            if let Some(q) = f.strip_prefix("phase=") {
                Fmt::Phase(q.to_string())
            } else if let Some(q) = f.strip_prefix("callback=") {
                Fmt::Callback(q.to_string())
            } else if let Some(k) = f.strip_prefix("flags=") {
                Fmt::Flags(k.to_string())
            } else if let Some(rest) = f.strip_prefix("if=") {
                let (yes, no) = rest
                    .split_once('|')
                    .with_context(|| format!("{{{spec}}} needs 'yes|no'"))?;
                Fmt::If(yes.to_string(), no.to_string())
            } else if f.is_empty() {
                bail!("empty format in {{{spec}}}");
            } else {
                Fmt::Enum(f.to_string())
            }
        }
    };
    Ok(Seg::Field { path, fmt })
}

#[derive(Deserialize)]
struct RawRule {
    text: Option<String>,
    not: Option<String>,
    #[serde(default)]
    skip: bool,
}

struct Rule {
    text: Vec<Seg>,
    not: Option<Vec<Seg>>,
    skip: bool,
}

type Rules = HashMap<String, Rule>;

fn load_rules(src: &str) -> Result<Rules> {
    let raw: HashMap<String, RawRule> = toml::from_str(src)?;
    let mut out = HashMap::with_capacity(raw.len());
    for (ty, r) in raw {
        if !r.skip && r.text.is_none() {
            bail!("{ty} has no text");
        }
        let text = match &r.text {
            Some(t) => parse_template(t).with_context(|| ty.clone())?,
            None => Vec::new(),
        };
        let not = r
            .not
            .as_deref()
            .map(parse_template)
            .transpose()
            .with_context(|| ty.clone())?;
        out.insert(
            ty,
            Rule {
                text,
                not,
                skip: r.skip,
            },
        );
    }
    Ok(out)
}

fn condition_rules() -> &'static Rules {
    static R: OnceLock<Rules> = OnceLock::new();
    R.get_or_init(|| {
        load_rules(CONDITION_RULES).unwrap_or_else(|e| {
            log::error!("rules/conditions.toml can't be read: {e:#}");
            HashMap::new()
        })
    })
}

fn event_rules() -> &'static Rules {
    static R: OnceLock<Rules> = OnceLock::new();
    R.get_or_init(|| {
        load_rules(EVENT_RULES).unwrap_or_else(|e| {
            log::error!("rules/quest-events.toml can't be read: {e:#}");
            HashMap::new()
        })
    })
}

// ---- Output ----------------------------------------------------------------------------------------

/// One piece of a sentence.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "t", rename_all = "camelCase")]
pub enum Part {
    Text {
        text: String,
    },
    /// A number, string or list as written.
    Value {
        text: String,
    },
    /// A reference (SNO, GameBalance row, marker).
    Link {
        link: Link,
    },
    /// An enum value: its name when one is known, otherwise the field and number.
    Enum {
        field: String,
        key: Option<String>,
        value: i64,
        name: Option<String>,
        /// Inferred with less than high confidence: shown with a "?".
        uncertain: bool,
        confidence: Option<String>,
        note: Option<String>,
        source: Option<enums::Source>,
    },
    /// A server message (`ScriptEventParamString.szString`): the UI lists the files sending or listening for it.
    Message {
        text: String,
    },
    /// A quest phase or callback by UID, with its journal or objective text when the quest has one.
    Step {
        kind: &'static str,
        quest: Option<i64>,
        uid: i64,
        text: Option<String>,
    },
}

/// A node of a condition tree.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CondNode {
    /// The subcondition's `__type__`.
    pub ty: String,
    /// all / any / atLeast / not / leaf / ref
    pub kind: &'static str,
    pub negate: bool,
    /// The sentence already reads negatively (a `not` template or a group header), so no NOT tag is needed.
    pub negation_in_text: bool,
    pub parts: Vec<Part>,
    pub children: Vec<CondNode>,
    /// False when the type has no template and is shown by name with its fields.
    pub templated: bool,
    /// The node's own fields as written, for "show fields".
    pub fields: Vec<(String, String)>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConditionView {
    pub roots: Vec<CondNode>,
    pub unknown_types: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Callback {
    pub uid: i64,
    /// The event it waits for (an enum part).
    pub event: Part,
    /// How many times it must happen.
    pub needed: i64,
    /// One sentence fragment per filter ("conversation X", "by a player").
    pub filters: Vec<Vec<Part>>,
    pub condition: Option<Link>,
    pub world: Option<Link>,
    /// `Callback<UID>Header` text from the quest's string list.
    pub objective: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallbackSet {
    pub uid: i64,
    /// Phases this set moves the quest to when its callbacks are done (empty: left to the server script).
    pub goes_to: Vec<i64>,
    pub callbacks: Vec<Callback>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestPhase {
    pub uid: i64,
    /// The phase type (an enum part).
    pub kind: Part,
    pub kind_value: i64,
    /// `Phase<UID>Description` text from the quest's string list.
    pub text: Option<String>,
    pub sets: Vec<CallbackSet>,
    pub linked_from: Vec<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestFlow {
    pub start_condition: Option<Link>,
    pub required_quests: Vec<Link>,
    pub phases: Vec<QuestPhase>,
    pub unknown_types: Vec<String>,
}

/// A `global_markers` portal that leads into the world.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortalIn {
    pub index: usize,
    pub from_world: Option<Target>,
    pub level_area: Option<Target>,
    pub actor: Option<Target>,
    pub marker_set: Option<Target>,
    pub pos: Option<Vec3>,
    pub archetype: Option<Link>,
    pub dest_level_area: Option<Target>,
    pub dest_subzone: Option<Target>,
    pub objective_quest: Option<Target>,
    /// Conditions on the portal: role (enable / visibility / gizmo) and the Condition file.
    pub conditions: Vec<(&'static str, Target)>,
    /// `dwEntranceNameToFind`: the arrival point it looks for (none: the world's default start).
    pub entrance: Option<u32>,
    /// Arrival points in [`Entrances::arrivals`] with that entrance name.
    pub arrivals: Vec<usize>,
}

/// A `global_markers` arrival point (PortalDest) inside the world.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Arrival {
    pub index: usize,
    pub actor: Option<Target>,
    pub marker_set: Option<Target>,
    pub level_area: Option<Target>,
    pub pos: Option<Vec3>,
    pub entrance: Option<u32>,
}

/// A marker in a MarkerSet whose data names the world (usually a portal gizmo).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkerPortal {
    pub marker_set: FileBrief,
    pub nid: i64,
    pub actor: Option<Target>,
    /// The marker data type, e.g. `MarkerPortalGizmoData`.
    pub kind: Option<String>,
    pub pos: Option<Vec3>,
    /// True when a Subzone lists the set as authored in world coordinates.
    pub world_coords: bool,
    /// The world those coordinates are in, when known.
    pub world: Option<i64>,
    /// Its conditions, lock and the markers linking to it (e.g. the gizmo that opens a hidden portal).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gates: Option<placement::MarkerGates>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entrances {
    pub portals: Vec<PortalIn>,
    pub arrivals: Vec<Arrival>,
    pub marker_portals: Vec<MarkerPortal>,
    /// The world's dungeon type, key lists and badges.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dungeon: Option<Box<crate::dungeontype::DungeonType>>,
    /// Quests and conditions that name the world.
    pub referenced_by: Vec<InRef>,
    pub notes: Vec<String>,
}

/// Conditions inside a file of another group: inline ones (ConditionWrapper, ptRootCondition) and the
/// Condition files it references.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InlineConditions {
    pub inline: Vec<InlineCondition>,
    pub referenced: Vec<OutRef>,
    pub unknown_types: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InlineCondition {
    /// Field path of the condition inside the file.
    pub path: String,
    pub nodes: Vec<CondNode>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LogicView {
    Condition(ConditionView),
    Quest(QuestFlow),
    World(Entrances),
    Inline(InlineConditions),
}

// ---- JSON helpers ----------------------------------------------------------------------------------

fn as_i64(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_u64().map(|u| u as i64))
}

fn type_of(v: &Value) -> Option<&str> {
    v.get("__type__").and_then(Value::as_str)
}

fn get_path<'v>(obj: &'v Value, path: &[String]) -> Option<&'v Value> {
    path.iter().try_fold(obj, |v, k| v.get(k))
}

fn sno_of(v: &Value) -> Option<i64> {
    match type_of(v) {
        Some("DT_SNO" | "DT_SNO_NAME") => v.get("__raw__").and_then(as_i64).filter(|&s| s > 0),
        _ => None,
    }
}

/// A reference written in the JSON, before the index fills it in (mirrors what the Fields view shows).
pub(crate) fn link_of_value(v: &Value) -> Option<Link> {
    let blank = |kind| Link {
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
    };
    let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    match type_of(v)? {
        "DT_SNO" | "DT_SNO_NAME" => {
            let mut link = blank(RefKind::Sno);
            link.sno = Some(sno_of(v)?);
            link.group = s(v, "groupName");
            link.name = s(v, "name").or_else(|| s(v, "__targetFileName__"));
            if v.get("__encrypted__").is_some() {
                link.status = Some("encrypted");
            } else if v.get("__replaced__").is_some() {
                link.status = Some("replaced");
            }
            Some(link)
        }
        "DT_GBID" => {
            let gbid = v.get("__raw__").and_then(as_i64)?;
            if gbid == 0 || gbid == -1 || gbid == 0xFFFF_FFFF {
                return None;
            }
            let mut link = blank(RefKind::Gbid);
            link.value = Some(gbid);
            link.gb_type = v.get("group").and_then(as_i64);
            link.name = s(v, "name");
            Some(link)
        }
        "MarkerHandle" => {
            let set = v.get("snoMarkerSet")?;
            let mut link = blank(RefKind::Marker);
            link.sno = Some(sno_of(set)?);
            link.name = s(set, "name");
            link.value = v.get("nID").and_then(as_i64);
            Some(link)
        }
        _ => None,
    }
}

fn is_none_number(i: i64) -> bool {
    i == -1 || i == 0xFFFF_FFFF
}

fn is_empty(v: Option<&Value>, fmt: &Fmt) -> bool {
    if matches!(fmt, Fmt::If(..)) {
        return false;
    }
    match v {
        None | Some(Value::Null) => true,
        Some(Value::String(s)) => s.is_empty(),
        Some(Value::Array(a)) => a.is_empty(),
        Some(Value::Bool(_)) => false,
        Some(o @ Value::Object(_)) => match type_of(o) {
            Some("DT_SNO" | "DT_SNO_NAME" | "DT_GBID" | "MarkerHandle") => {
                link_of_value(o).is_none()
            }
            _ => false,
        },
        Some(n @ Value::Number(_)) => match as_i64(n) {
            Some(i) => is_none_number(i) || (matches!(fmt, Fmt::Hash) && i == 0),
            None => false,
        },
    }
}

/// A float with at most 6 significant digits (the export writes f32 values like 0.10000000149).
fn fmt_float(f: f64) -> String {
    if f == f.trunc() && f.abs() < 1e15 {
        return format!("{}", f as i64);
    }
    let magnitude = if f == 0.0 {
        0
    } else {
        f.abs().log10().floor() as i32 + 1
    };
    let decimals = (6 - magnitude).clamp(0, 12) as usize;
    let s = format!("{f:.decimals$}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    s.to_string()
}

fn fmt_number(v: &Value) -> String {
    match as_i64(v) {
        Some(i) => i.to_string(),
        None => v.as_f64().map(fmt_float).unwrap_or_else(|| v.to_string()),
    }
}

/// A short form of any value for "show fields".
fn compact(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(_) => fmt_number(v),
        Value::String(s) => format!("{s:?}"),
        Value::Array(a) => {
            let mut items: Vec<String> = a.iter().take(8).map(compact).collect();
            if a.len() > 8 {
                items.push(format!("… {} more", a.len() - 8));
            }
            format!("[{}]", items.join(", "))
        }
        Value::Object(o) => {
            if let Some(l) = link_of_value(v) {
                return match (l.kind, l.group, l.name) {
                    (RefKind::Gbid, _, Some(n)) => n,
                    (RefKind::Marker, _, n) => {
                        format!("{} #{}", n.unwrap_or_default(), l.value.unwrap_or(-1))
                    }
                    (_, Some(g), Some(n)) => format!("{g}/{n}"),
                    (_, _, Some(n)) => n,
                    _ => format!("SNO {}", l.sno.unwrap_or_default()),
                };
            }
            match type_of(v) {
                Some("DT_SNO" | "DT_SNO_NAME" | "DT_GBID") => "none".into(),
                Some(t) => format!("{t} {{…}}"),
                None => format!("{{{} fields}}", o.len()),
            }
        }
    }
}

/// Fields that only describe the encoding (type ids, depth, padding).
fn technical(key: &str) -> bool {
    key.starts_with("__") || matches!(key, "dwType" | "nMaxDepth" | "dwPaddingSub" | "bNegate")
}

/// `PlayerHasFoundHiddenCache` → `Player has found hidden cache`.
fn humanize(name: &str) -> String {
    let chars: Vec<char> = name.chars().collect();
    let mut words: Vec<String> = Vec::new();
    let mut cur = String::new();
    for (i, &c) in chars.iter().enumerate() {
        let next_lower = chars.get(i + 1).is_some_and(|n| n.is_lowercase());
        let prev = if i > 0 { Some(chars[i - 1]) } else { None };
        let boundary = c.is_uppercase()
            && prev.is_some_and(|p| {
                p.is_lowercase() || p.is_ascii_digit() || (p.is_uppercase() && next_lower)
            });
        if (boundary || c == '_') && !cur.is_empty() {
            words.push(std::mem::take(&mut cur));
        }
        if c != '_' {
            cur.push(c);
        }
    }
    if !cur.is_empty() {
        words.push(cur);
    }
    let mut out = String::new();
    for (i, w) in words.iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        let acronym = w.len() > 1 && w.chars().all(|c| c.is_uppercase() || c.is_ascii_digit());
        if i == 0 || acronym {
            out.push_str(w);
        } else {
            out.push_str(&w.to_lowercase());
        }
    }
    out
}

/// `gbidHiddenCache` → `hidden cache` (the type prefix goes).
fn humanize_field(key: &str) -> String {
    let start = key.find(|c: char| c.is_uppercase()).unwrap_or(0);
    let base = if start > 0 && start <= 4 {
        &key[start..]
    } else {
        key
    };
    let h = humanize(base);
    let mut chars = h.chars();
    match chars.next() {
        Some(first) if !h.chars().nth(1).is_some_and(|c| c.is_uppercase()) => {
            first.to_lowercase().chain(chars).collect()
        }
        _ => h,
    }
}

fn push_text(out: &mut Vec<Part>, s: &str) {
    if s.is_empty() {
        return;
    }
    if let Some(Part::Text { text }) = out.last_mut() {
        text.push_str(s);
    } else {
        out.push(Part::Text {
            text: s.to_string(),
        });
    }
}

// ---- Attribute names -------------------------------------------------------------------------------

/// `attributeList*.json` near a build's json folder: for `json_3.2.4`, `attributeList_3.2.4.json` first.
pub fn attribute_list_path(root: &Path) -> Option<PathBuf> {
    let suffix = root
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| n.strip_prefix("json_"))
        .map(str::to_string);
    let parent = root.parent();
    let mut candidates = Vec::new();
    if let (Some(s), Some(p)) = (&suffix, parent) {
        candidates.push(p.join(format!("attributeList_{s}.json")));
    }
    candidates.push(root.join("attributeList.json"));
    if let Some(p) = parent {
        candidates.push(p.join("attributeList.json"));
    }
    candidates.into_iter().find(|p| p.is_file())
}

#[derive(Deserialize)]
struct RawAttribute {
    #[serde(rename = "eAttrib")]
    id: i64,
    name: String,
}

/// Attribute names by id.
pub type Attributes = Arc<HashMap<i64, String>>;

/// Attribute names by id, read once per file. A current snapshot's copy (the list the build was indexed with) comes
/// first, then the list next to the folder, then an older snapshot's copy.
pub fn attributes(src: &Source) -> Option<Attributes> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Attributes>>> = OnceLock::new();
    let snap = src
        .snapshot()
        .filter(|s| matches!(s.entry(snapshot::ATTRIBUTES), Ok(Some(_))));
    let folder = attribute_list_path(src.root());
    let (path, snap) = match (snap, folder) {
        (Some(s), _) if src.prefers_snapshot() => (s.dir.join(snapshot::ATTRIBUTES), Some(s)),
        (_, Some(p)) => (p, None),
        (Some(s), None) => (s.dir.join(snapshot::ATTRIBUTES), Some(s)),
        (None, None) => return None,
    };
    let cache = CACHE.get_or_init(Default::default);
    if let Some(hit) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&path) {
        return Some(hit.clone());
    }
    let text = match snap {
        Some(s) => String::from_utf8(s.read(snapshot::ATTRIBUTES).ok()??).ok()?,
        None => std::fs::read_to_string(&path).ok()?,
    };
    let list: Vec<RawAttribute> = match serde_json::from_str(text.trim_start_matches('\u{feff}')) {
        Ok(l) => l,
        Err(e) => {
            log::warn!("{} can't be read: {e}", path.display());
            return None;
        }
    };
    let map = Arc::new(
        list.into_iter()
            .map(|a| (a.id, a.name))
            .collect::<HashMap<_, _>>(),
    );
    cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(path, map.clone());
    Some(map)
}

// ---- Rendering -------------------------------------------------------------------------------------

/// Everything a render needs: the index (to resolve references and quest text), enum names and attributes.
pub struct Ctx<'a> {
    conn: &'a Connection,
    /// The build's files, to name what marker handles point at.
    src: Option<&'a Source>,
    enums: &'a EnumTable,
    attrs: Option<Attributes>,
    links: LinkCache,
    labels: HashMap<i64, HashMap<String, String>>,
    unknown: BTreeSet<String>,
}

impl<'a> Ctx<'a> {
    pub fn new(
        conn: &'a Connection,
        enums: &'a EnumTable,
        attrs: Option<Attributes>,
        src: Option<&'a Source>,
    ) -> Ctx<'a> {
        Ctx {
            conn,
            src,
            enums,
            attrs,
            links: LinkCache::new(),
            labels: HashMap::new(),
            unknown: BTreeSet::new(),
        }
    }

    pub(crate) fn resolve(&mut self, mut link: Link) -> Link {
        if let Err(e) = entity::resolve_link_cached(self.conn, &mut link, &mut self.links) {
            log::warn!("can't resolve a reference: {e:#}");
        }
        if let Some(src) = self.src
            && let Err(e) = placement::describe_marker(self.conn, src, &mut link)
        {
            log::warn!("can't name a marker: {e:#}");
        }
        link
    }

    fn target(&mut self, sno: Option<i64>) -> Option<Target> {
        let sno = sno?;
        entity::target_of(self.conn, sno).ok().flatten()
    }

    /// A string label of a quest (`Phase8Description`, `Callback5Header`) from its string lists.
    pub(crate) fn quest_label(&mut self, quest: i64, label: &str) -> Option<String> {
        if !self.labels.contains_key(&quest) {
            let map = self.load_labels(quest).unwrap_or_default();
            self.labels.insert(quest, map);
        }
        self.labels.get(&quest).and_then(|m| m.get(label)).cloned()
    }

    fn load_labels(&self, quest: i64) -> Result<HashMap<String, String>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT l.label, l.text FROM file f JOIN strlist s ON s.entity = f.id JOIN label l ON l.file = s.stl
             WHERE f.sno = ?1",
        )?;
        let rows = stmt.query_map([quest], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn enum_part(&self, field: &str, keys: &[&str], value: i64) -> Part {
        match self.enums.find(keys, value) {
            Some((key, Some(name))) => Part::Enum {
                field: field.to_string(),
                key: Some(key.to_string()),
                value,
                name: Some(name.name.clone()),
                uncertain: name.uncertain(),
                confidence: name.confidence.clone(),
                note: name.note.clone(),
                source: Some(name.source),
            },
            found => Part::Enum {
                field: field.to_string(),
                key: found.map(|(k, _)| k.to_string()),
                value,
                name: None,
                uncertain: false,
                confidence: None,
                note: None,
                source: None,
            },
        }
    }

    fn render_template(&mut self, obj: &Value, ty: &str, segs: &[Seg]) -> Vec<Part> {
        let mut out = Vec::new();
        for seg in segs {
            match seg {
                Seg::Lit(s) => push_text(&mut out, s),
                Seg::Field { path, fmt } => self.render_field(obj, ty, path, fmt, &mut out),
                Seg::Opt(inner) => {
                    let empty = inner.iter().any(|s| match s {
                        Seg::Field { path, fmt } => is_empty(get_path(obj, path), fmt),
                        _ => false,
                    });
                    if !empty {
                        for p in self.render_template(obj, ty, inner) {
                            match p {
                                Part::Text { text } => push_text(&mut out, &text),
                                other => out.push(other),
                            }
                        }
                    }
                }
            }
        }
        out
    }

    fn render_field(
        &mut self,
        obj: &Value,
        ty: &str,
        path: &[String],
        fmt: &Fmt,
        out: &mut Vec<Part>,
    ) {
        let v = get_path(obj, path);
        let field = path.last().map(String::as_str).unwrap_or("");
        match fmt {
            Fmt::Phase(qf) | Fmt::Callback(qf) => {
                let uid = v.and_then(as_i64).unwrap_or(-1);
                let quest = obj.get(qf).and_then(sno_of);
                let (kind, label) = if matches!(fmt, Fmt::Phase(_)) {
                    ("phase", format!("Phase{uid}Description"))
                } else {
                    ("callback", format!("Callback{uid}Header"))
                };
                let text = quest.and_then(|q| self.quest_label(q, &label));
                out.push(Part::Step {
                    kind,
                    quest,
                    uid,
                    text,
                });
            }
            Fmt::Flags(key) => {
                let names: Vec<String> = v
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .enumerate()
                            .filter(|(_, x)| as_i64(x).unwrap_or(0) != 0)
                            .map(|(i, _)| {
                                self.enums
                                    .get(key, i as i64)
                                    .map(|n| n.name.clone())
                                    .unwrap_or_else(|| format!("#{i}"))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let text = match names.as_slice() {
                    [] => "(none)".to_string(),
                    [one] => one.clone(),
                    [rest @ .., last] => format!("{} or {last}", rest.join(", ")),
                };
                out.push(Part::Value { text });
            }
            Fmt::Attr => {
                let Some(id) = v.and_then(as_i64) else {
                    out.push(Part::Value { text: "?".into() });
                    return;
                };
                // Some ids carry a flag in the top bit; the name belongs to the rest.
                let base = id & 0x7FFF_FFFF;
                let name = self.attrs.as_ref().and_then(|a| a.get(&base)).cloned();
                out.push(Part::Enum {
                    field: field.to_string(),
                    key: Some("eAttribute".into()),
                    value: id,
                    name,
                    uncertain: false,
                    confidence: None,
                    note: (base != id).then(|| format!("attribute {base} with the top bit set")),
                    source: Some(enums::Source::Export),
                });
            }
            Fmt::Sno => {
                let id = v.and_then(as_i64).filter(|&i| i > 0);
                match id
                    .and_then(|i| self.target(Some(i)))
                    .filter(|t| t.status == "ok")
                {
                    Some(t) => {
                        let link = Link {
                            kind: RefKind::Sno,
                            sno: t.sno,
                            group: t.group,
                            name: t.name,
                            display: t.display,
                            status: Some(t.status),
                            value: None,
                            gb_type: None,
                            detail: None,
                            marker: None,
                        };
                        out.push(Part::Link { link });
                    }
                    None => out.push(Part::Value {
                        text: v.map(fmt_number).unwrap_or_else(|| "?".into()),
                    }),
                }
            }
            Fmt::Hash => out.push(Part::Value {
                text: v.map(fmt_number).unwrap_or_else(|| "?".into()),
            }),
            Fmt::If(yes, no) => {
                let on = v.and_then(as_i64).unwrap_or(0) != 0
                    || v.and_then(Value::as_bool).unwrap_or(false);
                push_text(out, if on { yes } else { no });
            }
            Fmt::Enum(key) => match v.and_then(as_i64) {
                Some(i) => out.push(self.enum_part(field, &[key.as_str()], i)),
                None => out.push(Part::Value {
                    text: v.map(compact).unwrap_or_else(|| "?".into()),
                }),
            },
            Fmt::Auto => self.render_auto(ty, field, v, out),
        }
    }

    fn render_auto(&mut self, ty: &str, field: &str, v: Option<&Value>, out: &mut Vec<Part>) {
        match v {
            None | Some(Value::Null) => out.push(Part::Value {
                text: "none".into(),
            }),
            Some(o @ Value::Object(_)) => match link_of_value(o) {
                Some(link) => {
                    let link = self.resolve(link);
                    out.push(Part::Link { link });
                }
                None => out.push(Part::Value { text: compact(o) }),
            },
            Some(n @ Value::Number(_)) => {
                let enum_like = field.len() > 1
                    && field.starts_with('e')
                    && field[1..].starts_with(|c: char| c.is_uppercase());
                match as_i64(n) {
                    Some(i) if enum_like => {
                        let typed = format!("{ty}.{field}");
                        out.push(self.enum_part(field, &[typed.as_str(), field], i));
                    }
                    _ => out.push(Part::Value {
                        text: fmt_number(n),
                    }),
                }
            }
            Some(Value::String(s)) if ty == "ScriptEventParamString" && field == "szString" => {
                out.push(Part::Message { text: s.clone() })
            }
            Some(Value::String(s)) => out.push(Part::Value { text: s.clone() }),
            Some(other) => out.push(Part::Value {
                text: compact(other),
            }),
        }
    }

    /// `Type name: field value, field value` for types without a template.
    fn generic(&mut self, obj: &Value, ty: &str, strip: &str) -> Vec<Part> {
        let mut out = Vec::new();
        push_text(
            &mut out,
            &humanize(
                ty.strip_prefix(strip)
                    .unwrap_or(ty)
                    .trim_end_matches("Subcondition"),
            ),
        );
        let Some(map) = obj.as_object() else {
            return out;
        };
        let mut first = true;
        for (k, v) in map {
            if technical(k)
                || k.starts_with("unk_")
                || k == "arConditions"
                || is_condition_container(v)
            {
                continue;
            }
            push_text(&mut out, if first { ": " } else { ", " });
            first = false;
            push_text(&mut out, &format!("{} ", humanize_field(k)));
            self.render_auto(ty, k, Some(v), &mut out);
        }
        out
    }

    fn fields_of(obj: &Value) -> Vec<(String, String)> {
        obj.as_object()
            .map(|m| {
                m.iter()
                    .filter(|(k, v)| {
                        !technical(k) && *k != "arConditions" && !is_condition_container(v)
                    })
                    .map(|(k, v)| (k.clone(), compact(v)))
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Condition trees from a `ptRootCondition`-style list of subconditions.
    pub fn conditions(&mut self, roots: &Value) -> Vec<CondNode> {
        let mut out = Vec::new();
        if let Some(list) = roots.as_array() {
            for c in list {
                out.extend(self.node(c, 0));
            }
        } else if roots.is_object() {
            out.extend(self.node(roots, 0));
        }
        out
    }

    fn node(&mut self, v: &Value, depth: usize) -> Vec<CondNode> {
        if depth > MAX_DEPTH {
            return Vec::new();
        }
        let Some(ty) = type_of(v) else {
            return Vec::new();
        };
        if ty == "ConditionWrapper" {
            return self.wrapper(v, depth);
        }
        let negate = v.get("bNegate").and_then(as_i64).unwrap_or(0) != 0;
        let group = |kind| CondNode {
            ty: ty.to_string(),
            kind,
            negate,
            negation_in_text: negate,
            parts: Vec::new(),
            children: Vec::new(),
            templated: true,
            fields: Vec::new(),
        };
        match ty {
            "AllLogicSubcondition" | "AnyLogicSubcondition" | "AtLeastLogicSubcondition" => {
                let children: Vec<CondNode> = v
                    .get("arConditions")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().flat_map(|c| self.node(c, depth + 1)).collect())
                    .unwrap_or_default();
                if !negate && children.len() == 1 && ty != "AtLeastLogicSubcondition" {
                    return children;
                }
                let (kind, header) = match (ty, negate) {
                    ("AllLogicSubcondition", false) => ("all", "All of".to_string()),
                    ("AllLogicSubcondition", true) => ("all", "Not all of".to_string()),
                    ("AnyLogicSubcondition", false) => ("any", "Any of".to_string()),
                    ("AnyLogicSubcondition", true) => ("any", "None of".to_string()),
                    (_, n) => {
                        let min = v.get("nMinimum").and_then(as_i64).unwrap_or(1);
                        (
                            "atLeast",
                            if n {
                                format!("Fewer than {min} of")
                            } else {
                                format!("At least {min} of")
                            },
                        )
                    }
                };
                let mut node = group(kind);
                node.parts = vec![Part::Text { text: header }];
                node.children = children;
                vec![node]
            }
            "NotLogicSubcondition" => {
                let mut node = group("not");
                node.negation_in_text = true;
                node.parts = vec![Part::Text {
                    text: if negate {
                        "Not (negated)".into()
                    } else {
                        "Not".into()
                    },
                }];
                node.children = v
                    .get("ptCondition")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().flat_map(|c| self.node(c, depth + 1)).collect())
                    .unwrap_or_default();
                vec![node]
            }
            _ => {
                let (parts, templated, negation_in_text) = match condition_rules().get(ty) {
                    Some(rule) => match (&rule.not, negate) {
                        (Some(not), true) => (self.render_template(v, ty, not), true, true),
                        _ => (self.render_template(v, ty, &rule.text), true, false),
                    },
                    None => {
                        self.unknown.insert(ty.to_string());
                        (self.generic(v, ty, ""), false, false)
                    }
                };
                let mut children = Vec::new();
                if let Some(map) = v.as_object() {
                    for (k, fv) in map {
                        if k == "arConditions" {
                            continue;
                        }
                        children.extend(self.nested(fv, depth + 1));
                    }
                }
                vec![CondNode {
                    ty: ty.to_string(),
                    kind: "leaf",
                    negate,
                    negation_in_text,
                    parts,
                    children,
                    templated,
                    fields: Self::fields_of(v),
                }]
            }
        }
    }

    /// Conditions held inside a field: a ConditionWrapper or a list of subconditions.
    fn nested(&mut self, v: &Value, depth: usize) -> Vec<CondNode> {
        match v {
            Value::Object(_) if type_of(v) == Some("ConditionWrapper") => self.wrapper(v, depth),
            Value::Array(a) if a.iter().any(is_subcondition) => {
                a.iter().flat_map(|c| self.node(c, depth)).collect()
            }
            _ => Vec::new(),
        }
    }

    /// A `ConditionWrapper`: a referenced Condition file and/or inline subconditions.
    fn wrapper(&mut self, v: &Value, depth: usize) -> Vec<CondNode> {
        let mut out = Vec::new();
        if let Some(link) = v.get("snoCondition").and_then(link_of_value) {
            let link = self.resolve(link);
            out.push(CondNode {
                ty: "ConditionWrapper".into(),
                kind: "ref",
                negate: false,
                negation_in_text: false,
                parts: vec![
                    Part::Text {
                        text: "Condition ".into(),
                    },
                    Part::Link { link },
                ],
                children: Vec::new(),
                templated: true,
                fields: Vec::new(),
            });
        }
        if let Some(list) = v.get("ptInlineCondition").and_then(Value::as_array) {
            for c in list {
                out.extend(self.node(c, depth + 1));
            }
        }
        out
    }

    pub(crate) fn take_unknown(&mut self) -> Vec<String> {
        std::mem::take(&mut self.unknown).into_iter().collect()
    }

    /// One callback filter (a ScriptEventParam*) as a sentence fragment; None for filters that add nothing.
    pub(crate) fn filter(&mut self, p: &Value) -> Option<Vec<Part>> {
        let ty = type_of(p)?;
        match event_rules().get(ty) {
            Some(rule) if rule.skip => None,
            Some(rule) => Some(self.render_template(p, ty, &rule.text)),
            None => {
                self.unknown.insert(ty.to_string());
                let mut parts = self.generic(p, ty, "ScriptEventParam");
                if let Some(Part::Text { text }) = parts.first_mut() {
                    *text = text.to_lowercase();
                }
                Some(parts)
            }
        }
        .filter(|parts| !parts.is_empty())
    }
}

fn is_subcondition(v: &Value) -> bool {
    type_of(v).is_some_and(|t| t.ends_with("Subcondition"))
}

fn is_condition_container(v: &Value) -> bool {
    match v {
        Value::Object(_) => type_of(v) == Some("ConditionWrapper"),
        Value::Array(a) => a.iter().any(is_subcondition),
        _ => false,
    }
}

fn parse_json(text: &str) -> Result<Value> {
    Ok(serde_json::from_str(text.trim_start_matches('\u{feff}'))?)
}

// ---- Views -----------------------------------------------------------------------------------------

/// A Condition file's tree.
pub fn condition_view(ctx: &mut Ctx, text: &str) -> Result<ConditionView> {
    let doc = parse_json(text)?;
    let roots = ctx.conditions(doc.get("ptRootCondition").unwrap_or(&Value::Null));
    Ok(ConditionView {
        roots,
        unknown_types: ctx.take_unknown(),
    })
}

/// A quest's phases, the callbacks each waits for, and where each callback set leads.
pub fn quest_flow(ctx: &mut Ctx, sno: i64, text: &str) -> Result<QuestFlow> {
    let doc = parse_json(text)?;
    let link_at =
        |ctx: &mut Ctx, v: Option<&Value>| v.and_then(link_of_value).map(|l| ctx.resolve(l));
    let start_condition = link_at(ctx, doc.get("snoStartCondition"));
    let required_quests = doc
        .get("arRequiredCompletedQuests")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(link_of_value).collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .map(|l| ctx.resolve(l))
        .collect();
    let mut phases = Vec::new();
    for ph in doc
        .get("arQuestPhases")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let uid = ph.get("dwUID").and_then(as_i64).unwrap_or(-1);
        let kind_value = ph.get("eType").and_then(as_i64).unwrap_or(-1);
        let mut sets = Vec::new();
        for cs in ph
            .get("arCallbackSets")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let goes_to = cs
                .get("ptLink")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(|l| l.get("dwDestinationPhaseUID").and_then(as_i64))
                        .collect()
                })
                .unwrap_or_default();
            let mut callbacks = Vec::new();
            for cb in cs
                .get("arCallbacks")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let cuid = cb.get("dwUID").and_then(as_i64).unwrap_or(-1);
                let map = cb.get("tScriptMessageMap").unwrap_or(&Value::Null);
                let ev = map.get("eEventType").and_then(as_i64).unwrap_or(-1);
                let mut filters = Vec::new();
                for f in map
                    .get("arEventFilters")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    for p in f
                        .get("pMessageFilter")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                    {
                        if let Some(parts) = ctx.filter(p) {
                            filters.push(parts);
                        }
                    }
                }
                let condition = link_at(ctx, map.get("snoCondition"));
                let world = link_at(ctx, cb.get("snoWorld"));
                callbacks.push(Callback {
                    uid: cuid,
                    event: ctx.enum_part("eEventType", &["ScriptMessageMap.eEventType"], ev),
                    needed: cb.get("nNeeded").and_then(as_i64).unwrap_or(1),
                    filters,
                    condition,
                    world,
                    objective: ctx.quest_label(sno, &format!("Callback{cuid}Header")),
                });
            }
            sets.push(CallbackSet {
                uid: cs.get("dwUID").and_then(as_i64).unwrap_or(-1),
                goes_to,
                callbacks,
            });
        }
        phases.push(QuestPhase {
            uid,
            kind: ctx.enum_part("eType", &["QuestPhase.eType"], kind_value),
            kind_value,
            text: ctx.quest_label(sno, &format!("Phase{uid}Description")),
            sets,
            linked_from: Vec::new(),
        });
    }
    let links: Vec<(i64, i64)> = phases
        .iter()
        .flat_map(|p| {
            p.sets
                .iter()
                .flat_map(move |s| s.goes_to.iter().map(move |&to| (p.uid, to)))
        })
        .collect();
    for p in &mut phases {
        let mut from: Vec<i64> = links
            .iter()
            .filter(|(_, to)| *to == p.uid)
            .map(|(f, _)| *f)
            .collect();
        from.sort_unstable();
        from.dedup();
        p.linked_from = from;
    }
    Ok(QuestFlow {
        start_condition,
        required_quests,
        phases,
        unknown_types: ctx.take_unknown(),
    })
}

/// Field paths (`.a.b[3].c`) of inline conditions in any file.
fn find_inline(v: &Value, path: &mut String, out: &mut Vec<(String, Value)>) {
    if out.len() >= MAX_INLINE {
        return;
    }
    match v {
        Value::Object(map) => {
            if type_of(v) == Some("ConditionWrapper") {
                let has_inline = v
                    .get("ptInlineCondition")
                    .and_then(Value::as_array)
                    .is_some_and(|a| !a.is_empty());
                if has_inline {
                    out.push((path.clone(), v.clone()));
                }
                return;
            }
            for (k, child) in map {
                if k.starts_with("__") {
                    continue;
                }
                let len = path.len();
                path.push('.');
                path.push_str(k);
                if k == "ptRootCondition" && child.as_array().is_some_and(|a| !a.is_empty()) {
                    out.push((path.clone(), child.clone()));
                } else {
                    find_inline(child, path, out);
                }
                path.truncate(len);
            }
        }
        Value::Array(a) => {
            for (i, child) in a.iter().enumerate() {
                let len = path.len();
                path.push_str(&format!("[{i}]"));
                find_inline(child, path, out);
                path.truncate(len);
            }
        }
        _ => {}
    }
}

/// Conditions inside a file of any group: inline ones, and the Condition files it references.
pub fn inline_conditions(ctx: &mut Ctx, file_id: i64, text: &str) -> Result<InlineConditions> {
    let doc = parse_json(text)?;
    let mut found = Vec::new();
    find_inline(&doc, &mut String::new(), &mut found);
    let inline = found
        .into_iter()
        .map(|(path, v)| InlineCondition {
            nodes: ctx.conditions(&v),
            path,
        })
        .filter(|c| !c.nodes.is_empty())
        .collect();
    let referenced = entity::outgoing(ctx.conn, file_id)?
        .into_iter()
        .filter(|r| r.kind == RefKind::Sno && r.target.group.as_deref() == Some("Condition"))
        .collect();
    Ok(InlineConditions {
        inline,
        referenced,
        unknown_types: ctx.take_unknown(),
    })
}

/// A marker found by [`markers_naming`]: nID, placed SNO, data type, position.
type NamingMarker = (i64, Option<i64>, Option<String>, Option<Vec3>);

/// Markers of a MarkerSet whose data names `world` (e.g. portal gizmos), with their positions.
fn markers_naming(doc: &Value, world: i64) -> Vec<NamingMarker> {
    fn names(v: &Value, world: i64) -> bool {
        match v {
            Value::Object(m) => sno_of(v) == Some(world) || m.values().any(|c| names(c, world)),
            Value::Array(a) => a.iter().any(|c| names(c, world)),
            _ => false,
        }
    }
    let mut out = Vec::new();
    for m in doc
        .get("tMarkerSet")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(base) = m.get("ptBase") else {
            continue;
        };
        if !names(base, world) {
            continue;
        }
        let kind = match base {
            Value::Array(a) => a.first().and_then(type_of),
            other => type_of(other),
        }
        .map(str::to_string);
        let pos = m
            .get("transform")
            .and_then(|t| t.get("wp"))
            .and_then(|wp| serde_json::from_value::<Vec3>(wp.clone()).ok());
        out.push((
            m.get("nID").and_then(as_i64).unwrap_or(-1),
            m.get("snoname").and_then(sno_of),
            kind,
            pos,
        ));
    }
    out
}

/// "How do I get in?": portals in `global_markers` that lead into the world, arrival points inside it,
/// portal markers in MarkerSets that name it, and the quests and conditions that mention it.
pub fn entrances(
    ctx: &mut Ctx,
    root: &Source,
    cache: &PlacementCache,
    world: i64,
) -> Result<Entrances> {
    let mut out = Entrances {
        portals: Vec::new(),
        arrivals: Vec::new(),
        marker_portals: Vec::new(),
        dungeon: None,
        referenced_by: Vec::new(),
        notes: Vec::new(),
    };
    match placement::global_markers_of(ctx.conn, root, cache) {
        Err(e) => out
            .notes
            .push(format!("Couldn't read global_markers: {e:#}")),
        Ok(None) => out
            .notes
            .push("This build has no global_markers file.".into()),
        Ok(Some(list)) => {
            for (index, m) in list.iter().enumerate() {
                if m.world == Some(world) && m.data.as_deref() == Some("PortalDest") {
                    out.arrivals.push(Arrival {
                        index,
                        actor: ctx.target(m.actor),
                        marker_set: ctx.target(m.marker_set),
                        level_area: ctx.target(m.level_area),
                        pos: m.pos,
                        entrance: m.entrance_name,
                    });
                }
            }
            for (index, m) in list.iter().enumerate() {
                let Some(portal) = m.portal.as_ref() else {
                    continue;
                };
                if portal.world != Some(world) {
                    continue;
                }
                let mut conditions = Vec::new();
                for (role, c) in [
                    ("enable", m.condition),
                    ("visibility", portal.visibility_condition),
                    ("gizmo", portal.gizmo_condition),
                ] {
                    if let Some(t) = ctx.target(c) {
                        conditions.push((role, t));
                    }
                }
                let arrivals = match portal.entrance {
                    Some(e) => out
                        .arrivals
                        .iter()
                        .enumerate()
                        .filter(|(_, a)| a.entrance == Some(e))
                        .map(|(i, _)| i)
                        .collect(),
                    None => Vec::new(),
                };
                let archetype = portal.archetype.clone().map(|l| ctx.resolve(l));
                out.portals.push(PortalIn {
                    index,
                    from_world: ctx.target(m.world),
                    level_area: ctx.target(m.level_area),
                    actor: ctx.target(m.actor),
                    marker_set: ctx.target(m.marker_set),
                    pos: m.pos,
                    archetype,
                    dest_level_area: ctx.target(portal.dest_level_area),
                    dest_subzone: ctx.target(portal.dest_subzone),
                    objective_quest: ctx.target(portal.objective_quest),
                    conditions,
                    entrance: portal.entrance,
                    arrivals,
                });
            }
        }
    }

    // Portal markers inside MarkerSets that name the world.
    let sets: Vec<(FileBrief, String)> = ctx
        .conn
        .prepare_cached(&format!(
            "SELECT {BRIEF_COLS}, f.relpath FROM (SELECT DISTINCT src FROM sno_ref WHERE dst = ?1) s
             JOIN file f ON f.id = s.src JOIN grp g ON g.id = f.grp
             WHERE g.name = 'MarkerSet' ORDER BY f.name COLLATE NOCASE LIMIT ?2"
        ))?
        .query_map(params![world, MAX_MARKER_SETS as i64 + 1], |r| {
            Ok((brief(r, 0)?, r.get::<_, String>(5)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    if sets.len() > MAX_MARKER_SETS {
        out.notes.push(format!(
            "More than {MAX_MARKER_SETS} MarkerSets name this world; only the first {MAX_MARKER_SETS} were read."
        ));
    }
    for (set, relpath) in sets.into_iter().take(MAX_MARKER_SETS) {
        let world_coords = placement::is_world_set(ctx.conn, set.sno)?;
        let set_world = if world_coords {
            placement::world_of_set(ctx.conn, set.sno)?
        } else {
            None
        };
        let read = root.read_string(&relpath).and_then(|t| parse_json(&t));
        match read {
            Err(e) => out.notes.push(format!("{}: {e:#}", set.name)),
            Ok(doc) => {
                for (nid, actor, kind, pos) in markers_naming(&doc, world) {
                    let actor = ctx.target(actor);
                    let gates =
                        placement::marker_gates(ctx.conn, &doc, nid)?.filter(|g| !g.is_empty());
                    out.marker_portals.push(MarkerPortal {
                        marker_set: set.clone(),
                        nid,
                        actor,
                        kind,
                        pos,
                        world_coords,
                        world: set_world,
                        gates,
                    });
                }
            }
        }
    }

    let gates: Vec<(&str, i64)> = out
        .portals
        .iter()
        .flat_map(|p| p.conditions.iter())
        .filter_map(|(role, t)| t.sno.map(|s| (*role, s)))
        .collect();
    match crate::dungeontype::dungeon_type(ctx.conn, root, world, &gates) {
        Ok(d) => out.dungeon = d.map(Box::new),
        Err(e) => out
            .notes
            .push(format!("Couldn't read the dungeon type: {e:#}")),
    }

    for group in ["Quest", "Condition"] {
        out.referenced_by.extend(entity::incoming(
            ctx.conn,
            world,
            RefKind::Sno,
            group,
            0,
            MAX_EVIDENCE,
        )?);
    }
    Ok(out)
}

/// What the Logic tab shows for a file of `group`: a condition tree, a quest flow, a world's entrances,
/// or the conditions inside any other file. `text` is the file's contents (not needed for worlds).
pub fn logic_view(
    ctx: &mut Ctx,
    root: &Source,
    cache: &PlacementCache,
    sno: i64,
    file_id: i64,
    group: &str,
    text: Option<&str>,
) -> Result<LogicView> {
    let need_text = || text.context("the file's contents are needed");
    Ok(match group {
        "Condition" => LogicView::Condition(condition_view(ctx, need_text()?)?),
        "Quest" => LogicView::Quest(quest_flow(ctx, sno, need_text()?)?),
        "World" => LogicView::World(entrances(ctx, root, cache, sno)?),
        _ => LogicView::Inline(inline_conditions(ctx, file_id, need_text()?)?),
    })
}

/// Which logic view a file gets, if any: condition / quest / world, or inline for files that reference
/// Condition files. Cheap (no file reads).
pub fn logic_kind(conn: &Connection, file_id: i64, group: &str) -> Result<Option<&'static str>> {
    Ok(match group {
        "Condition" => Some("condition"),
        "Quest" => Some("quest"),
        "World" => Some("world"),
        _ => {
            let refs = conn
                .prepare_cached(
                    "SELECT 1 FROM sno_ref r JOIN file f ON f.sno = r.dst JOIN grp g ON g.id = f.grp
                     WHERE r.src = ?1 AND g.name = 'Condition' LIMIT 1",
                )?
                .exists([file_id])?;
            refs.then_some("inline")
        }
    })
}

/// The condition tree of a Condition file by SNO.
pub fn condition_by_sno(ctx: &mut Ctx, root: &Source, sno: i64) -> Result<ConditionView> {
    let file = entity::file_by_sno(ctx.conn, sno)?
        .with_context(|| format!("SNO {sno} has no file in this build"))?;
    anyhow::ensure!(
        file.group == "Condition",
        "{}/{} is not a Condition",
        file.group,
        file.name
    );
    let text = root.read_string(&file.relpath)?;
    condition_view(ctx, &text)
}

/// The Logic view of a file, or None when its group has none. `home` holds the user's enum names.
pub fn logic_for(
    conn: &Connection,
    root: &Source,
    home: Option<&Path>,
    cache: &PlacementCache,
    sno: i64,
) -> Result<Option<LogicView>> {
    let Some(file) = entity::file_by_sno(conn, sno)? else {
        return Ok(None);
    };
    let Some(kind) = logic_kind(conn, file.id, &file.group)? else {
        return Ok(None);
    };
    let enums = EnumTable::load(home, Some(root));
    let mut ctx = Ctx::new(conn, &enums, attributes(root), Some(root));
    let text = if kind == "world" {
        None
    } else {
        anyhow::ensure!(
            file.size <= MAX_INLINE_FILE,
            "{} is too large to look for conditions in ({})",
            file.name,
            crate::util::bytes(file.size as u64)
        );
        Some(root.read_string(&file.relpath)?)
    };
    logic_view(
        &mut ctx,
        root,
        cache,
        sno,
        file.id,
        &file.group,
        text.as_deref(),
    )
    .map(Some)
}

/// One Condition file's tree for [`conditions_for`], or why it couldn't be read.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConditionEntry {
    pub sno: i64,
    pub view: Option<ConditionView>,
    pub error: Option<String>,
}

/// Condition trees for several Condition files at once (placements show the conditions on each marker).
pub fn conditions_for(
    conn: &Connection,
    root: &Source,
    home: Option<&Path>,
    snos: &[i64],
) -> Vec<ConditionEntry> {
    let enums = EnumTable::load(home, Some(root));
    let mut ctx = Ctx::new(conn, &enums, attributes(root), Some(root));
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for &sno in snos {
        if !seen.insert(sno) {
            continue;
        }
        let (view, error) = match condition_by_sno(&mut ctx, root, sno) {
            Ok(v) => (Some(v), None),
            Err(e) => (None, Some(format!("{e:#}"))),
        };
        out.push(ConditionEntry { sno, view, error });
    }
    out
}

/// Every type the templates cover (for tests and the CLI).
pub fn templated_types() -> Vec<String> {
    let mut v: Vec<String> = condition_rules()
        .keys()
        .chain(event_rules().keys())
        .cloned()
        .collect();
    v.sort();
    v
}

/// Plain text of a sentence (for the CLI and tests).
pub fn plain(parts: &[Part]) -> String {
    let mut s = String::new();
    for p in parts {
        match p {
            Part::Text { text } | Part::Value { text } | Part::Message { text } => s.push_str(text),
            Part::Link { link } => {
                let name = link
                    .display
                    .clone()
                    .or_else(|| link.name.clone())
                    .unwrap_or_else(|| format!("SNO {}", link.sno.unwrap_or_default()));
                if link.kind == RefKind::Marker
                    && let Some(placed) = &link.marker
                {
                    // "World_SecretCellar_Door (Actor) · marker #28 in OWC_Special"
                    let what = placed
                        .display
                        .clone()
                        .or_else(|| placed.name.clone())
                        .unwrap_or_else(|| format!("SNO {}", placed.sno.unwrap_or_default()));
                    s.push_str(&what);
                    if let Some(g) = &placed.group {
                        s.push_str(&format!(" ({g})"));
                    }
                    s.push_str(&format!(
                        " · marker #{} in {name}",
                        link.value.unwrap_or(-1)
                    ));
                } else {
                    s.push_str(&name);
                    if link.kind == RefKind::Marker
                        && let Some(n) = link.value
                    {
                        s.push_str(&format!(" #{n}"));
                    }
                }
            }
            Part::Enum {
                field,
                value,
                name,
                uncertain,
                ..
            } => match name {
                Some(n) => {
                    s.push_str(n);
                    if *uncertain {
                        s.push('?');
                    }
                }
                None => s.push_str(&format!("{field} {value}")),
            },
            Part::Step {
                kind, uid, text, ..
            } => {
                let label = if *kind == "callback" {
                    "objective"
                } else {
                    kind
                };
                s.push_str(&format!("{label} {uid}"));
                if let Some(t) = text {
                    s.push_str(&format!(" “{t}”"));
                }
            }
        }
    }
    s
}

fn target_name(t: &Target) -> String {
    t.display
        .clone()
        .or_else(|| t.name.clone())
        .unwrap_or_else(|| format!("SNO {}", t.sno.unwrap_or_default()))
}

fn link_name(l: &Link) -> String {
    plain(&[Part::Link { link: l.clone() }])
}

fn pos_text(p: Option<Vec3>) -> String {
    p.map(|p| {
        format!(
            "({}, {}, {})",
            fmt_float(p.x),
            fmt_float(p.y),
            fmt_float(p.z)
        )
    })
    .unwrap_or_else(|| "(no position)".into())
}

fn line(out: &mut String, indent: usize, s: &str) {
    out.push_str(&"  ".repeat(indent));
    out.push_str(s);
    out.push('\n');
}

/// Phase type 1 is the hidden start trigger (rules/enums.seed.toml, QuestPhase.eType).
const START_TRIGGER: i64 = 1;

/// Phase indices in flow order, as the Logic view lays them out (`flowLayout.ts`): breadth-first from the start
/// trigger along each phase's links, then linked phases the start can't reach (file order, each walked the same
/// way), then phases with no links at all.
pub fn flow_order(phases: &[QuestPhase]) -> Vec<usize> {
    let index: HashMap<i64, usize> = phases.iter().enumerate().map(|(i, p)| (p.uid, i)).collect();
    let mut out: Vec<Vec<usize>> = vec![Vec::new(); phases.len()];
    let mut incoming = vec![0usize; phases.len()];
    for (i, p) in phases.iter().enumerate() {
        for to in p.sets.iter().flat_map(|s| &s.goes_to) {
            if let Some(&j) = index.get(to)
                && !out[i].contains(&j)
            {
                out[i].push(j);
                incoming[j] += 1;
            }
        }
    }
    let linked = |i: usize| !out[i].is_empty() || incoming[i] > 0;
    let mut starts: Vec<usize> = (0..phases.len())
        .filter(|&i| phases[i].kind_value == START_TRIGGER && linked(i))
        .collect();
    if starts.is_empty() {
        starts = (0..phases.len())
            .filter(|&i| linked(i) && incoming[i] == 0)
            .collect();
    }
    if starts.is_empty() {
        starts.extend((0..phases.len()).find(|&i| linked(i)));
    }
    let mut seen = vec![false; phases.len()];
    let mut order = Vec::with_capacity(phases.len());
    let bfs = |from: &[usize], seen: &mut [bool], order: &mut Vec<usize>| {
        let mut queue = std::collections::VecDeque::new();
        for &s in from {
            if !seen[s] {
                seen[s] = true;
                order.push(s);
            }
            queue.push_back(s);
        }
        while let Some(i) = queue.pop_front() {
            for &j in &out[i] {
                if !seen[j] {
                    seen[j] = true;
                    order.push(j);
                    queue.push_back(j);
                }
            }
        }
    };
    bfs(&starts, &mut seen, &mut order);
    for i in 0..phases.len() {
        if !seen[i] && linked(i) {
            bfs(&[i], &mut seen, &mut order);
        }
    }
    order.extend((0..phases.len()).filter(|&i| !seen[i]));
    order
}

fn plain_quest(q: &QuestFlow, out: &mut String) {
    if let Some(c) = &q.start_condition {
        line(out, 0, &format!("Starts when: {}", link_name(c)));
    }
    if !q.required_quests.is_empty() {
        let names: Vec<String> = q.required_quests.iter().map(link_name).collect();
        line(out, 0, &format!("Needs completed: {}", names.join(", ")));
    }
    for ph in flow_order(&q.phases).into_iter().map(|i| &q.phases[i]) {
        let mut head = format!(
            "Phase {} [{}]",
            ph.uid,
            plain(std::slice::from_ref(&ph.kind))
        );
        if let Some(t) = &ph.text {
            head.push_str(&format!(" \u{201c}{t}\u{201d}"));
        }
        line(out, 0, &head);
        for set in &ph.sets {
            let to = if set.goes_to.is_empty() {
                "no link".to_string()
            } else {
                let v: Vec<String> = set.goes_to.iter().map(|u| u.to_string()).collect();
                format!("then phase {}", v.join(" / "))
            };
            line(out, 1, &format!("Set {} ({to}):", set.uid));
            for cb in &set.callbacks {
                let mut s = plain(std::slice::from_ref(&cb.event));
                if cb.needed > 1 {
                    s.push_str(&format!(" x{}", cb.needed));
                }
                for f in &cb.filters {
                    s.push_str(&format!(", {}", plain(f)));
                }
                if let Some(w) = &cb.world {
                    s.push_str(&format!(", in {}", link_name(w)));
                }
                if let Some(c) = &cb.condition {
                    s.push_str(&format!(", if {}", link_name(c)));
                }
                if let Some(o) = &cb.objective {
                    s.push_str(&format!(" - \u{201c}{o}\u{201d}"));
                }
                line(out, 2, &s);
            }
        }
    }
    if !q.unknown_types.is_empty() {
        line(
            out,
            0,
            &format!("(no template: {})", q.unknown_types.join(", ")),
        );
    }
}

fn plain_world(w: &Entrances, out: &mut String) {
    let name = |t: &Option<Target>| t.as_ref().map(target_name).unwrap_or_else(|| "?".into());
    line(
        out,
        0,
        &format!("Portals into this world: {}", w.portals.len()),
    );
    for p in &w.portals {
        line(
            out,
            1,
            &format!(
                "#{} {} in {} at {}",
                p.index,
                name(&p.actor),
                name(&p.from_world),
                pos_text(p.pos)
            ),
        );
        if let Some(la) = &p.level_area {
            line(out, 2, &format!("level area {}", target_name(la)));
        }
        for (role, c) in &p.conditions {
            line(out, 2, &format!("{role} condition {}", target_name(c)));
        }
        if let Some(a) = &p.archetype {
            line(out, 2, &format!("dungeon archetype {}", link_name(a)));
        }
        if let Some(q) = &p.objective_quest {
            line(out, 2, &format!("objective quest {}", target_name(q)));
        }
        if let Some(e) = p.entrance {
            line(
                out,
                2,
                &format!("arrives at entrance {e} ({} found)", p.arrivals.len()),
            );
        }
    }
    line(out, 0, &format!("Arrival points: {}", w.arrivals.len()));
    for a in &w.arrivals {
        let e = a
            .entrance
            .map(|e| format!(" entrance {e}"))
            .unwrap_or_default();
        line(
            out,
            1,
            &format!("#{} {}{e} at {}", a.index, name(&a.actor), pos_text(a.pos)),
        );
    }
    line(
        out,
        0,
        &format!("Markers naming this world: {}", w.marker_portals.len()),
    );
    for m in &w.marker_portals {
        let coords = if m.world_coords { "world" } else { "local" };
        line(
            out,
            1,
            &format!(
                "{} #{} {} [{}] at {} ({coords})",
                m.marker_set.name,
                m.nid,
                name(&m.actor),
                m.kind.as_deref().unwrap_or("?"),
                pos_text(m.pos)
            ),
        );
    }
    line(
        out,
        0,
        &format!("Quests and conditions naming it: {}", w.referenced_by.len()),
    );
    for r in &w.referenced_by {
        line(
            out,
            1,
            &format!(
                "{}/{} ({})",
                r.source.group,
                r.source.name,
                r.paths.join(", ")
            ),
        );
    }
    for n in &w.notes {
        line(out, 0, &format!("note: {n}"));
    }
}

/// A whole Logic view as plain text (CLI and checks).
pub fn plain_view(view: &LogicView) -> String {
    let mut out = String::new();
    match view {
        LogicView::Condition(c) => {
            plain_tree(&c.roots, 0, &mut out);
            if !c.unknown_types.is_empty() {
                line(
                    &mut out,
                    0,
                    &format!("(no template: {})", c.unknown_types.join(", ")),
                );
            }
        }
        LogicView::Quest(q) => plain_quest(q, &mut out),
        LogicView::World(w) => plain_world(w, &mut out),
        LogicView::Inline(i) => {
            for c in &i.inline {
                line(&mut out, 0, &format!("{}:", c.path));
                plain_tree(&c.nodes, 1, &mut out);
            }
            if !i.referenced.is_empty() {
                line(&mut out, 0, "Condition files referenced:");
                for r in &i.referenced {
                    line(
                        &mut out,
                        1,
                        &format!("{} ({})", target_name(&r.target), r.paths.join(", ")),
                    );
                }
            }
            if !i.unknown_types.is_empty() {
                line(
                    &mut out,
                    0,
                    &format!("(no template: {})", i.unknown_types.join(", ")),
                );
            }
        }
    }
    out
}

/// A condition tree as indented plain text (CLI).
pub fn plain_tree(nodes: &[CondNode], indent: usize, out: &mut String) {
    for n in nodes {
        out.push_str(&"  ".repeat(indent));
        if n.negate && !n.negation_in_text {
            out.push_str("NOT ");
        }
        out.push_str(&plain(&n.parts));
        out.push('\n');
        plain_tree(&n.children, indent + 1, out);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phases_in_flow_order() {
        let phase = |uid: i64, kind_value: i64, goes_to: &[i64]| QuestPhase {
            uid,
            kind: Part::Text {
                text: String::new(),
            },
            kind_value,
            text: None,
            sets: vec![CallbackSet {
                uid: 1,
                goes_to: goes_to.to_vec(),
                callbacks: Vec::new(),
            }],
            linked_from: Vec::new(),
        };
        // File order 0, 11, 21, 34, 50; 34 is the start trigger, 50 has no links.
        let phases = vec![
            phase(0, 2, &[11]),
            phase(11, 2, &[21]),
            phase(21, 3, &[]),
            phase(34, 1, &[0]),
            phase(50, 2, &[]),
        ];
        let uids: Vec<i64> = flow_order(&phases)
            .into_iter()
            .map(|i| phases[i].uid)
            .collect();
        assert_eq!(uids, vec![34, 0, 11, 21, 50]);
    }

    #[test]
    fn templates_parse() {
        let segs =
            parse_template("Quest {snoQuest} is {eState}[ (phase {nStepUID:phase=snoQuest})]")
                .unwrap();
        assert_eq!(segs.len(), 5);
        assert!(matches!(&segs[4], Seg::Opt(inner) if inner.len() == 3));
        assert!(parse_template("open [ bracket").is_err());
        assert!(parse_template("close ] bracket").is_err());
        assert!(parse_template("{unclosed").is_err());
        assert!(matches!(
            &parse_template("{bIsPlayer:if=yes|no}").unwrap()[0],
            Seg::Field { fmt: Fmt::If(y, n), .. } if y == "yes" && n == "no"
        ));
    }

    #[test]
    fn rule_files_load_and_name_known_enums() {
        let cond = load_rules(CONDITION_RULES).unwrap();
        let ev = load_rules(EVENT_RULES).unwrap();
        assert!(cond.len() > 80, "{} condition templates", cond.len());
        assert!(ev.len() > 40);
        let enums = EnumTable::seed();
        let exported = ["eGizmoType", "eActorType"];
        fn keys(segs: &[Seg], out: &mut Vec<String>) {
            for s in segs {
                match s {
                    Seg::Field {
                        fmt: Fmt::Enum(k) | Fmt::Flags(k),
                        ..
                    } => out.push(k.clone()),
                    Seg::Opt(inner) => keys(inner, out),
                    _ => {}
                }
            }
        }
        let mut used = Vec::new();
        for r in cond.values().chain(ev.values()) {
            keys(&r.text, &mut used);
            if let Some(n) = &r.not {
                keys(n, &mut used);
            }
        }
        for k in used {
            assert!(
                enums.has(&k) || exported.contains(&k.as_str()),
                "unknown enum key {k}"
            );
        }
    }

    #[test]
    fn words() {
        assert_eq!(
            humanize("PlayerHasFoundHiddenCache"),
            "Player has found hidden cache"
        );
        assert_eq!(humanize("PVPGame"), "PVP game");
        assert_eq!(humanize_field("gbidHiddenCache"), "hidden cache");
        assert_eq!(humanize_field("snoPTRThing"), "PTR thing");
        assert_eq!(fmt_float(0.10000000149011612), "0.1");
        assert_eq!(fmt_float(2.0), "2");
        assert_eq!(fmt_float(-1240.6700439453125), "-1240.67");
    }

    // Invented condition in the export's shape (__synthetic__); rendered without an index.
    const COND: &str = r#"{"__fileName__": "__synthetic__", "ptRootCondition": [
      {"__type__": "AnyLogicSubcondition", "bNegate": 0, "arConditions": [
        {"__type__": "AllLogicSubcondition", "bNegate": 0, "arConditions": [
          {"__type__": "PlayerWorldTierSubcondition", "bNegate": 0, "eComparisonOp": 5, "eWorldTier": 13},
          {"__type__": "PlayerClassSubcondition", "bNegate": 1, "fPlayerClass": [1, 1, 0, 0, 0, 0, 0, 0]},
          {"__type__": "MadeUpSubcondition", "bNegate": 1, "nCount": 3, "flRadius": 0.30000001192092896}
        ]},
        {"__type__": "PlayerVariableIsSetSubcondition", "bNegate": 1, "gbidDesignerVariable": null}
      ]}
    ]}"#;

    fn with_ctx<T>(f: impl FnOnce(&mut Ctx) -> T) -> T {
        let conn = Connection::open_in_memory().unwrap();
        crate::schema::create_tables(&conn).unwrap();
        let enums = EnumTable::seed();
        let mut ctx = Ctx::new(&conn, &enums, None, None);
        f(&mut ctx)
    }

    #[test]
    fn condition_tree_reads() {
        let view = with_ctx(|ctx| condition_view(ctx, COND).unwrap());
        let mut text = String::new();
        plain_tree(&view.roots, 0, &mut text);
        assert_eq!(
            text,
            "Any of\n  All of\n    Player's world tier ≥ Torment X\n    Player is not a Sorcerer or Druid\n    \
             NOT Made up: count 3, radius 0.3\n  Player variable none is not set\n"
        );
        assert_eq!(view.unknown_types, vec!["MadeUpSubcondition".to_string()]);
        let leaf = &view.roots[0].children[0].children[0];
        assert!(
            matches!(&leaf.parts[1], Part::Enum { name: Some(n), uncertain: false, .. } if n == "≥")
        );
    }

    #[test]
    fn single_child_groups_collapse() {
        let doc = r#"{"ptRootCondition": [{"__type__": "AnyLogicSubcondition", "bNegate": 0, "arConditions": [
            {"__type__": "WorldTierSubcondition", "bNegate": 0, "eComparisonOp": 1, "eWorldTier": 99}]}]}"#;
        let view = with_ctx(|ctx| condition_view(ctx, doc).unwrap());
        assert_eq!(view.roots.len(), 1);
        assert_eq!(view.roots[0].kind, "leaf");
        // eComparisonOp 1 is a low-confidence guess; tier 99 has no name.
        assert_eq!(plain(&view.roots[0].parts), "World tier ≠? eWorldTier 99");
    }

    const QUEST: &str = r#"{"__fileName__": "__synthetic__", "snoStartCondition": null, "arRequiredCompletedQuests": [],
      "arQuestPhases": [
        {"dwUID": 0, "eType": 0, "arCallbackSets": [{"dwUID": 4, "ptLink": [], "arCallbacks": [
          {"dwUID": 5, "nNeeded": 1, "snoWorld": null, "tScriptMessageMap": {"eEventType": 11, "snoCondition": null,
            "arEventFilters": [
              {"pMessageFilter": [{"__type__": "ScriptEventParamAllowAny"}]},
              {"pMessageFilter": [{"__type__": "ScriptEventParamPlayer", "bIsPlayer": 1}]},
              {"pMessageFilter": [{"__type__": "ScriptEventParamString", "szString": "SYNTH_MESSAGE"}]}
            ]}}]}]},
        {"dwUID": 3, "eType": 1, "arCallbackSets": [{"dwUID": 11, "ptLink": [{"dwDestinationPhaseUID": 0, "eLinkType": 1}],
          "arCallbacks": [{"dwUID": 12, "nNeeded": 2, "tScriptMessageMap": {"eEventType": 18, "arEventFilters": []}}]}]}
      ]}"#;

    #[test]
    fn quest_flow_reads() {
        let flow = with_ctx(|ctx| quest_flow(ctx, 1, QUEST).unwrap());
        assert_eq!(flow.phases.len(), 2);
        let start = &flow.phases[1];
        assert_eq!(plain(std::slice::from_ref(&start.kind)), "Start trigger");
        assert_eq!(start.sets[0].goes_to, vec![0]);
        assert_eq!(flow.phases[0].linked_from, vec![3]);
        let cb = &flow.phases[0].sets[0].callbacks[0];
        assert_eq!(
            plain(std::slice::from_ref(&cb.event)),
            "Conversation finished"
        );
        let filters: Vec<String> = cb.filters.iter().map(|f| plain(f)).collect();
        assert_eq!(filters, vec!["by a player", "message “SYNTH_MESSAGE”"]);
        // the message is its own part, so the UI can list the files sending or listening for it
        assert!(
            cb.filters[1]
                .iter()
                .any(|p| matches!(p, Part::Message { text } if text == "SYNTH_MESSAGE"))
        );
        assert_eq!(start.sets[0].callbacks[0].needed, 2);
    }

    #[test]
    fn inline_conditions_are_found() {
        let doc: Value = serde_json::from_str(
            r#"{"arThings": [{"tCondition": {"__type__": "ConditionWrapper", "snoCondition": null,
                "ptInlineCondition": [{"__type__": "PTRSubcondition", "bNegate": 1}]}},
                {"tCondition": {"__type__": "ConditionWrapper", "snoCondition": null, "ptInlineCondition": []}}]}"#,
        )
        .unwrap();
        let mut found = Vec::new();
        find_inline(&doc, &mut String::new(), &mut found);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].0, ".arThings[0].tCondition");
        let nodes = with_ctx(|ctx| ctx.conditions(&found[0].1));
        assert_eq!(plain(&nodes[0].parts), "Not on the PTR");
    }

    #[test]
    fn attribute_list_next_to_versioned_json() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("json_9.9.9");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(dir.path().join("attributeList.json"), "[]").unwrap();
        std::fs::write(
            dir.path().join("attributeList_9.9.9.json"),
            r#"[{"eAttrib": 7, "name": "Synth_Attr"}]"#,
        )
        .unwrap();
        assert_eq!(
            attribute_list_path(&root).unwrap(),
            dir.path().join("attributeList_9.9.9.json")
        );
        assert_eq!(
            attributes(&Source::folder(&root))
                .unwrap()
                .get(&7)
                .map(String::as_str),
            Some("Synth_Attr")
        );
    }
}
