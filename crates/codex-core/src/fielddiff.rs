//! Structural diff of two parsed export files.
//!
//! A port of the field-by-field sweep used for the 3.2.4 → 3.3.0 analysis (`sdiff.js`) and its noise filter
//! (`filt.py`):
//! - objects are compared key by key; paths look like `.arQuestPhases[].dwUID`;
//! - arrays are compared as multisets of canonical values, so elements that only moved are not changes; the
//!   elements left over on each side are paired by position and compared further;
//! - non-integer numbers within a relative tolerance of 1e-5 are equal (integers must match exactly; the
//!   original applied the tolerance to integers too, which hid small ID changes);
//! - a few keys are ignored everywhere, and each change row is checked against the noise rules, which mark
//!   format changes between builds (not content changes).
//!
//! The constants here are the built-in rules; [`crate::noise`] applies the user's changes to them.

use std::collections::HashMap;
use std::io::{self, Write};

use serde::Serialize;
use serde_json::{Number, Value};
use xxhash_rust::xxh3::Xxh3;

use crate::noise::NoiseRules;

/// Bump when the diff or the noise rules change: cached field diffs are then recomputed.
/// 2: values in diff rows are written compactly (references as `Group/Name`, ignored keys left out).
pub const RULES_VERSION: i64 = 2;

/// Keys ignored everywhere: build-specific type hashes and hair-clipping art fields.
pub const IGNORED_KEYS: &[&str] = &[
    "__typeHash__",
    "dwType",
    "eHairCullShape",
    "tHairClippingSphere",
    "tHairClippingCylinder",
    "tHairCylinderRotation",
    "tHairClippingBox",
    "unk_e94181e",
    "tHairClippingDefault",
    "tHairClippingFemale",
];

/// Values longer than this many characters are cut (ending in `...`) in diff rows.
pub const SHORT: usize = 160;
/// Relative tolerance for non-integer numbers.
pub const FLOAT_TOLERANCE: f64 = 1e-5;

/// A noise rule that matches field paths. `pattern` is literal text, optionally anchored with a leading `^`
/// (path starts with it) and/or a trailing `$` (path ends with it).
#[derive(Debug, Clone, Copy, Serialize)]
pub struct PathRule {
    pub name: &'static str,
    pub pattern: &'static str,
}

pub const NOISE_PATHS: &[PathRule] = &[
    PathRule {
        name: "compiled formula",
        pattern: ".compiled$",
    },
    PathRule {
        name: "baked data",
        pattern: "^.unk_2bbd1d.",
    },
    PathRule {
        name: "baked lines",
        pattern: ".arLines[]",
    },
    PathRule {
        name: "baked chunks",
        pattern: "^.ptChunks[]",
    },
    PathRule {
        name: "marker ID",
        pattern: ".tMarkerSet[].nID$",
    },
    PathRule {
        name: "bounds",
        pattern: "^.aabb",
    },
    PathRule {
        name: "bounds",
        pattern: "^.wsBounds",
    },
    PathRule {
        name: "sub-object names",
        pattern: ".arUniqueSubObjectNameInfoPerAppearance",
    },
    PathRule {
        name: "legendary rank slot",
        pattern: "^.arMaxLegendaryRanks[]$",
    },
    PathRule {
        name: "hash",
        pattern: ".dwHash$",
    },
];

/// Rules that look at both values, with the reason shown for the rows they match.
pub const VALUE_RULES: &[(&str, &str)] = &[
    (
        "licence widened",
        "dwContentLicenseRequirements became a hex string equal to the old value shifted left by 5",
    ),
    (
        "attribute renumbered",
        "eAttribute grew by exactly 1 (attribute numbers shifted between builds)",
    ),
    (
        "default cleared",
        "snoStaggerPower pointing at a Generic_ default became null",
    ),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Add,
    Del,
    Chg,
    Type,
}

impl Kind {
    pub fn code(self) -> i64 {
        match self {
            Kind::Add => 0,
            Kind::Del => 1,
            Kind::Chg => 2,
            Kind::Type => 3,
        }
    }

    pub fn from_code(code: i64) -> Kind {
        match code {
            0 => Kind::Add,
            1 => Kind::Del,
            3 => Kind::Type,
            _ => Kind::Chg,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub path: String,
    pub kind: Kind,
    /// The old value (`""` for an added field); strings without quotes, anything else as compact JSON.
    pub old: String,
    pub new: String,
    /// The noise rule that matched, or `None` for a real change.
    pub noise: Option<String>,
}

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diff {
    /// The first rows, in document order (at most the `max_rows` passed to [`diff`]).
    pub rows: Vec<Row>,
    /// Every change found, including those past `max_rows`.
    pub total: u64,
    /// How many of them are noise.
    pub noise: u64,
}

impl Diff {
    pub fn real(&self) -> u64 {
        self.total - self.noise
    }

    pub fn truncated(&self) -> bool {
        self.total > self.rows.len() as u64
    }
}

/// Compares two parsed files with the given noise rules.
pub fn diff(a: &Value, b: &Value, max_rows: usize, rules: &NoiseRules) -> Diff {
    let mut d = Differ {
        out: Diff::default(),
        max: max_rows,
        path: String::new(),
        rules,
    };
    d.walk(a, b);
    d.out
}

pub fn path_matches(pattern: &str, path: &str) -> bool {
    let (start, rest) = match pattern.strip_prefix('^') {
        Some(r) => (true, r),
        None => (false, pattern),
    };
    let (end, lit) = match rest.strip_suffix('$') {
        Some(r) => (true, r),
        None => (false, rest),
    };
    match (start, end) {
        (true, true) => path == lit,
        (true, false) => path.starts_with(lit),
        (false, true) => path.ends_with(lit),
        (false, false) => path.contains(lit),
    }
}

fn int_of(n: &Number) -> Option<i128> {
    n.as_i64()
        .map(i128::from)
        .or_else(|| n.as_u64().map(i128::from))
}

fn numbers_equal(a: &Number, b: &Number) -> bool {
    if let (Some(x), Some(y)) = (int_of(a), int_of(b)) {
        return x == y;
    }
    let (x, y) = (
        a.as_f64().unwrap_or(f64::NAN),
        b.as_f64().unwrap_or(f64::NAN),
    );
    x == y || (x - y).abs() <= FLOAT_TOLERANCE * 1f64.max(x.abs()).max(y.abs())
}

/// Hashes a value the way the comparison sees it: ignored keys left out, numbers by value (`1` and `1.0`
/// are the same), object keys in document order.
pub fn canonical(v: &Value, rules: &NoiseRules) -> u128 {
    let mut h = Xxh3::new();
    feed(&mut h, v, rules);
    h.digest128()
}

fn feed(h: &mut Xxh3, v: &Value, rules: &NoiseRules) {
    match v {
        Value::Null => h.update(b"n"),
        Value::Bool(b) => h.update(if *b { b"t" } else { b"f" }),
        Value::Number(n) => {
            let f = n.as_f64().unwrap_or(0.0);
            let int =
                int_of(n).or_else(|| (f.fract() == 0.0 && f.abs() < 1e18).then_some(f as i128));
            match int {
                Some(i) => {
                    h.update(b"i");
                    h.update(&i.to_le_bytes());
                }
                None => {
                    h.update(b"d");
                    h.update(&f.to_bits().to_le_bytes());
                }
            }
        }
        Value::String(s) => {
            h.update(b"s");
            h.update(&(s.len() as u64).to_le_bytes());
            h.update(s.as_bytes());
        }
        Value::Array(xs) => {
            h.update(b"[");
            h.update(&(xs.len() as u64).to_le_bytes());
            for x in xs {
                feed(h, x, rules);
            }
            h.update(b"]");
        }
        Value::Object(m) => {
            h.update(b"{");
            for (k, x) in m {
                if rules.is_ignored(k) {
                    continue;
                }
                h.update(b"k");
                h.update(&(k.len() as u64).to_le_bytes());
                h.update(k.as_bytes());
                feed(h, x, rules);
            }
            h.update(b"}");
        }
    }
}

#[derive(PartialEq, Eq)]
enum Type {
    Null,
    Bool,
    Number,
    String,
    Array,
    Object,
}

fn type_of(v: &Value) -> Type {
    match v {
        Value::Null => Type::Null,
        Value::Bool(_) => Type::Bool,
        Value::Number(_) => Type::Number,
        Value::String(_) => Type::String,
        Value::Array(_) => Type::Array,
        Value::Object(_) => Type::Object,
    }
}

/// Writer that keeps at most `cap` bytes and then refuses more, so a huge value is never serialised whole.
struct Capped {
    buf: Vec<u8>,
    cap: usize,
}

impl Write for Capped {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        let room = self.cap.saturating_sub(self.buf.len());
        if room == 0 {
            return Err(io::Error::other("full"));
        }
        let n = room.min(data.len());
        self.buf.extend_from_slice(&data[..n]);
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// How a reference reads in a diff row: `Group/Name` for an SNO, the row name for a GBID.
fn reference_label(map: &serde_json::Map<String, Value>) -> Option<String> {
    let kind = map.get("__type__")?.as_str()?;
    let name = map
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let raw = map.get("__raw__").map(Value::to_string).unwrap_or_default();
    match kind {
        "DT_SNO" | "DT_SNO_NAME" => {
            Some(match (map.get("groupName").and_then(Value::as_str), name) {
                (Some(group), Some(name)) => format!("{group}/{name}"),
                (None, Some(name)) => name.to_string(),
                _ if map.contains_key("__encrypted__") => format!("SNO {raw} (encrypted)"),
                _ => format!("SNO {raw}"),
            })
        }
        "DT_GBID" => Some(name.map_or_else(|| format!("GBID {raw}"), str::to_string)),
        _ => None,
    }
}

/// Writes `v` as compact JSON for a diff row: ignored keys are left out and references shrink to their label.
/// Stops at the first write the capped buffer refuses.
fn write_compact(w: &mut Capped, v: &Value, rules: &NoiseRules) -> io::Result<()> {
    match v {
        Value::Object(map) => {
            if let Some(label) = reference_label(map) {
                return serde_json::to_writer(&mut *w, &label).map_err(io::Error::other);
            }
            w.write_all(b"{")?;
            let mut first = true;
            for (key, value) in map.iter().filter(|(k, _)| !rules.is_ignored(k)) {
                if !first {
                    w.write_all(b",")?;
                }
                first = false;
                serde_json::to_writer(&mut *w, key).map_err(io::Error::other)?;
                w.write_all(b":")?;
                write_compact(w, value, rules)?;
            }
            w.write_all(b"}")
        }
        Value::Array(items) => {
            w.write_all(b"[")?;
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    w.write_all(b",")?;
                }
                write_compact(w, item, rules)?;
            }
            w.write_all(b"]")
        }
        _ => serde_json::to_writer(&mut *w, v).map_err(io::Error::other),
    }
}

/// A value as shown in a diff row, cut to [`SHORT`] characters. Objects and arrays are written compactly
/// (see [`write_compact`]); a reference on its own is just its label.
pub fn short(v: &Value, rules: &NoiseRules) -> String {
    let text = match v {
        Value::String(s) => s.clone(),
        Value::Object(map) if reference_label(map).is_some() => {
            reference_label(map).unwrap_or_default()
        }
        _ => {
            let mut w = Capped {
                buf: Vec::new(),
                cap: SHORT * 4 + 4,
            };
            let _ = write_compact(&mut w, v, rules);
            String::from_utf8_lossy(&w.buf).into_owned()
        }
    };
    if text.chars().nth(SHORT).is_none() {
        return text;
    }
    let mut cut: String = text.chars().take(SHORT - 3).collect();
    cut.push_str("...");
    cut
}

fn parse_hex(s: &str) -> Option<u128> {
    let s = s.trim().trim_matches('"');
    let digits = s
        .strip_prefix("0x")
        .or_else(|| s.strip_prefix("0X"))
        .unwrap_or(s);
    u128::from_str_radix(digits, 16).ok()
}

/// The noise rule a change row matches, if any.
fn noise_of<'r>(
    rules: &'r NoiseRules,
    path: &str,
    kind: Kind,
    a: Option<&Value>,
    b: Option<&Value>,
) -> Option<&'r str> {
    match (kind, a, b) {
        (Kind::Type, Some(Value::Number(old)), Some(Value::String(new)))
            if rules.value_rule_on(0) && path.ends_with("dwContentLicenseRequirements") =>
        {
            if let (Some(old), Some(new)) = (int_of(old), parse_hex(new))
                && old >= 0
                && (old as u128) << 5 == new
            {
                return Some(VALUE_RULES[0].0);
            }
        }
        (Kind::Chg, Some(Value::Number(old)), Some(Value::Number(new)))
            if rules.value_rule_on(1) && path.ends_with(".eAttribute") =>
        {
            if let (Some(old), Some(new)) = (int_of(old), int_of(new))
                && new - old == 1
            {
                return Some(VALUE_RULES[1].0);
            }
        }
        (Kind::Type, Some(Value::Object(old)), Some(Value::Null))
            if rules.value_rule_on(2)
                && path.ends_with(".snoStaggerPower")
                && old
                    .get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|n| n.starts_with("Generic")) =>
        {
            return Some(VALUE_RULES[2].0);
        }
        _ => {}
    }
    rules.path_rule(path)
}

struct Differ<'r> {
    out: Diff,
    max: usize,
    path: String,
    rules: &'r NoiseRules,
}

impl Differ<'_> {
    fn push(&mut self, kind: Kind, a: Option<&Value>, b: Option<&Value>) {
        let rules = self.rules;
        let noise = noise_of(rules, &self.path, kind, a, b);
        self.out.total += 1;
        if noise.is_some() {
            self.out.noise += 1;
        }
        if self.out.rows.len() < self.max {
            self.out.rows.push(Row {
                path: self.path.clone(),
                kind,
                old: a.map(|v| short(v, rules)).unwrap_or_default(),
                new: b.map(|v| short(v, rules)).unwrap_or_default(),
                noise: noise.map(str::to_string),
            });
        }
    }

    fn walk(&mut self, a: &Value, b: &Value) {
        match (a, b) {
            (Value::Object(ma), Value::Object(mb)) => {
                let len = self.path.len();
                for (k, va) in ma {
                    if self.rules.is_ignored(k) {
                        continue;
                    }
                    self.path.push('.');
                    self.path.push_str(k);
                    match mb.get(k) {
                        None => self.push(Kind::Del, Some(va), None),
                        Some(vb) => self.walk(va, vb),
                    }
                    self.path.truncate(len);
                }
                for (k, vb) in mb {
                    if self.rules.is_ignored(k) || ma.contains_key(k) {
                        continue;
                    }
                    self.path.push('.');
                    self.path.push_str(k);
                    self.push(Kind::Add, None, Some(vb));
                    self.path.truncate(len);
                }
            }
            (Value::Array(xa), Value::Array(xb)) => self.array(xa, xb),
            _ if type_of(a) != type_of(b) => self.push(Kind::Type, Some(a), Some(b)),
            (Value::Number(x), Value::Number(y)) => {
                if !numbers_equal(x, y) {
                    self.push(Kind::Chg, Some(a), Some(b));
                }
            }
            _ => {
                if a != b {
                    self.push(Kind::Chg, Some(a), Some(b));
                }
            }
        }
    }

    fn array(&mut self, a: &[Value], b: &[Value]) {
        let ca: Vec<u128> = a.iter().map(|v| canonical(v, self.rules)).collect();
        let cb: Vec<u128> = b.iter().map(|v| canonical(v, self.rules)).collect();
        let unmatched = |mine: &[u128], theirs: &[u128]| -> Vec<usize> {
            let mut left: HashMap<u128, u32> = HashMap::with_capacity(theirs.len());
            for c in theirs {
                *left.entry(*c).or_default() += 1;
            }
            let mut out = Vec::new();
            for (i, c) in mine.iter().enumerate() {
                match left.get_mut(c) {
                    Some(n) if *n > 0 => *n -= 1,
                    _ => out.push(i),
                }
            }
            out
        };
        let ua = unmatched(&ca, &cb);
        let ub = unmatched(&cb, &ca);
        if ua.is_empty() && ub.is_empty() {
            return;
        }
        let len = self.path.len();
        self.path.push_str("[]");
        let m = ua.len().min(ub.len());
        for k in 0..m {
            self.walk(&a[ua[k]], &b[ub[k]]);
        }
        for &i in &ua[m..] {
            self.push(Kind::Del, Some(&a[i]), None);
        }
        for &j in &ub[m..] {
            self.push(Kind::Add, None, Some(&b[j]));
        }
        self.path.truncate(len);
    }
}

// Every value in these tests is invented (__synthetic__), so scripts/guard.ps1 lets them through.
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rows(a: Value, b: Value) -> Vec<(String, Kind, String, String, Option<String>)> {
        diff(&a, &b, 100, &NoiseRules::default())
            .rows
            .into_iter()
            .map(|r| (r.path, r.kind, r.old, r.new, r.noise))
            .collect()
    }

    #[test]
    fn objects_and_types() {
        let got = rows(
            json!({"__synthetic__": 1, "a": 1, "b": "x", "c": [1], "gone": true}),
            json!({"__synthetic__": 1, "a": 2, "b": "x", "c": {"k": 1}, "new": null}),
        );
        assert_eq!(
            got,
            vec![
                (".a".into(), Kind::Chg, "1".into(), "2".into(), None),
                (
                    ".c".into(),
                    Kind::Type,
                    "[1]".into(),
                    "{\"k\":1}".into(),
                    None
                ),
                (".gone".into(), Kind::Del, "true".into(), "".into(), None),
                (".new".into(), Kind::Add, "".into(), "null".into(), None),
            ]
        );
    }

    #[test]
    fn arrays_are_multisets() {
        // Reordering is not a change; the leftovers are paired by position.
        assert!(rows(json!([1, 2, 3, 2]), json!([2, 3, 2, 1])).is_empty());
        let got = rows(
            json!([{"id": 1, "v": "a"}, {"id": 2, "v": "b"}, 7]),
            json!([{"id": 2, "v": "b"}, {"id": 1, "v": "z"}]),
        );
        assert_eq!(
            got,
            vec![
                ("[].v".into(), Kind::Chg, "a".into(), "z".into(), None),
                ("[]".into(), Kind::Del, "7".into(), "".into(), None),
            ]
        );
    }

    #[test]
    fn numbers() {
        assert!(rows(json!({"f": 1.0}), json!({"f": 1})).is_empty());
        assert!(rows(json!({"f": 0.3}), json!({"f": 0.300_000_1})).is_empty());
        assert_eq!(rows(json!({"f": 0.3}), json!({"f": 0.31})).len(), 1);
        // Integers must match exactly, however large.
        assert_eq!(
            rows(json!({"id": 2_000_000}), json!({"id": 2_000_001})).len(),
            1
        );
        assert!(rows(json!([1.0, 2]), json!([2, 1])).is_empty());
    }

    #[test]
    fn ignored_keys_are_skipped_everywhere() {
        assert!(
            rows(
                json!({"__typeHash__": 1, "x": [{"__typeHash__": 5, "v": 1}]}),
                json!({"__typeHash__": 2, "x": [{"__typeHash__": 6, "v": 1}]})
            )
            .is_empty()
        );
    }

    #[test]
    fn noise_rules() {
        let got = rows(
            json!({
                "tFormula": {"compiled": "AAAA", "text": "x"},
                "tMarkerSet": [{"nID": 1, "snoname": null}],
                "aabbMin": 0,
                "dwContentLicenseRequirements": 3,
                "eAttribute": 500,
                "ptMonsterData": [{"snoStaggerPower": {"__raw__": 1, "name": "Generic_Synthetic"}}]
            }),
            json!({
                "tFormula": {"compiled": "BBBB", "text": "x"},
                "tMarkerSet": [{"nID": 2, "snoname": null}],
                "aabbMin": 1,
                "dwContentLicenseRequirements": "0x60",
                "eAttribute": 501,
                "ptMonsterData": [{"snoStaggerPower": null}]
            }),
        );
        let noise: Vec<_> = got.iter().map(|r| (r.0.as_str(), r.4.as_deref())).collect();
        assert_eq!(
            noise,
            vec![
                (".tFormula.compiled", Some("compiled formula")),
                (".tMarkerSet[].nID", Some("marker ID")),
                (".aabbMin", Some("bounds")),
                (".dwContentLicenseRequirements", Some("licence widened")),
                (".eAttribute", Some("attribute renumbered")),
                (".ptMonsterData[].snoStaggerPower", Some("default cleared")),
            ]
        );
        // Not noise: a licence value that isn't the old one shifted, or an attribute that moved by 2.
        let got = rows(
            json!({"dwContentLicenseRequirements": 3, "eAttribute": 500}),
            json!({"dwContentLicenseRequirements": "0x61", "eAttribute": 502}),
        );
        assert!(got.iter().all(|r| r.4.is_none()));
    }

    #[test]
    fn user_rules_change_what_counts_as_noise() {
        use crate::noise::{NoiseSettings, UserPathRule};
        let a = json!({"__synthetic__": 1, "dwType": 1, "unk_synthetic": 1, "tFormula": {"compiled": "A"}, "eAttribute": 5, "tX": 1});
        let b = json!({"__synthetic__": 1, "dwType": 2, "unk_synthetic": 2, "tFormula": {"compiled": "B"}, "eAttribute": 6, "tX": 2});
        let rules = NoiseRules::from_settings(&NoiseSettings {
            keys_off: vec!["dwType".into()],
            keys: vec!["unk_synthetic".into()],
            paths_off: vec![".compiled$".into()],
            values_off: vec!["attribute renumbered".into()],
            paths: vec![UserPathRule {
                name: "synthetic".into(),
                pattern: "^.tX$".into(),
            }],
        });
        let d = diff(&a, &b, 100, &rules);
        let got: Vec<_> = d
            .rows
            .iter()
            .map(|r| (r.path.as_str(), r.noise.as_deref()))
            .collect();
        assert_eq!(
            got,
            vec![
                (".dwType", None),
                (".tFormula.compiled", None),
                (".eAttribute", None),
                (".tX", Some("synthetic")),
            ]
        );
        assert_eq!((d.total, d.noise), (4, 1));
    }

    #[test]
    fn caps_rows_but_counts_all() {
        let a = json!((0..50).map(|i| json!({"v": i})).collect::<Vec<_>>());
        let b = json!((0..50).map(|i| json!({"v": i + 1000})).collect::<Vec<_>>());
        let d = diff(&a, &b, 10, &NoiseRules::default());
        assert_eq!(d.total, 50);
        assert_eq!(d.rows.len(), 10);
        assert!(d.truncated());
    }

    #[test]
    fn short_values() {
        let long = "x".repeat(400);
        assert_eq!(
            short(&json!(long), &NoiseRules::default()).chars().count(),
            SHORT
        );
        assert!(short(&json!(long), &NoiseRules::default()).ends_with("..."));
        let big = json!((0..10_000).collect::<Vec<_>>());
        let s = short(&big, &NoiseRules::default());
        assert_eq!(s.chars().count(), SHORT);
        assert_eq!(short(&json!("plain"), &NoiseRules::default()), "plain");
    }

    #[test]
    fn short_values_are_readable() {
        let quest = json!({
            "__raw__": 77, "__group__": 31, "__type__": "DT_SNO", "__targetFileName__": "x",
            "groupName": "Quest", "name": "QST_Test_Alpha"
        });
        assert_eq!(
            short(&quest, &NoiseRules::default()),
            "Quest/QST_Test_Alpha"
        );
        let leaf = json!({
            "__type__": "QuestSubcondition", "__typeHash__": 9, "dwType": 9, "bNegate": 0, "snoQuest": quest,
            "gbidThing": {"__raw__": 5, "__type__": "DT_GBID", "group": 45, "name": "Test_Var"},
            "snoLocked": {"__raw__": 6, "__group__": 31, "__type__": "DT_SNO", "__encrypted__": true}
        });
        assert_eq!(
            short(&leaf, &NoiseRules::default()),
            r#"{"__type__":"QuestSubcondition","bNegate":0,"snoQuest":"Quest/QST_Test_Alpha","gbidThing":"Test_Var","snoLocked":"SNO 6 (encrypted)"}"#
        );
    }

    #[test]
    fn patterns() {
        assert!(path_matches("^.aabb", ".aabbMax.x"));
        assert!(!path_matches("^.aabb", ".x.aabb"));
        assert!(path_matches(".dwHash$", ".tMarkerSet[].dwHash"));
        assert!(path_matches(
            "^.arMaxLegendaryRanks[]$",
            ".arMaxLegendaryRanks[]"
        ));
        assert!(!path_matches(
            "^.arMaxLegendaryRanks[]$",
            ".arMaxLegendaryRanks[].x"
        ));
        assert!(path_matches(".arLines[]", ".tNav.arLines[].v"));
    }
}
