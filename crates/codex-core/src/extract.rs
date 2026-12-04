//! Walks one parsed export file and pulls out everything the index stores.
//!
//! References are found by their `__type__` marker (`DT_SNO`, `DT_SNO_NAME`, `DT_GBID`, `MarkerHandle`),
//! never by guessing from field names. Field paths are recorded with array indexes folded to `[]`.

use std::collections::HashSet;

use serde_json::{Map, Number, Value};

/// Reference target status. `UNRESOLVED` is only used until the post-pass decides.
pub mod status {
    pub const OK: i64 = 0;
    pub const ENCRYPTED: i64 = 1;
    pub const REPLACED: i64 = 2;
    pub const NOT_EXPORTED: i64 = 3;
    pub const MISSING: i64 = 4;
    pub const UNRESOLVED: i64 = 9;

    pub fn name(code: i64) -> &'static str {
        match code {
            OK => "ok",
            ENCRYPTED => "encrypted",
            REPLACED => "replaced",
            NOT_EXPORTED => "notExported",
            MISSING => "missing",
            _ => "unresolved",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SnoRef {
    pub dst: i64,
    pub dst_group: i64,
    pub path: String,
    pub status: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GbidRef {
    pub gb_type: i64,
    pub gbid: i64,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MarkerRef {
    pub marker_set: i64,
    pub nid: i64,
    pub path: String,
}

/// A non-zero `h*` handle field (label hash, image handle, …). Resolved against labels and images later.
#[derive(Debug, Clone, PartialEq)]
pub struct HashLink {
    pub hash: i64,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StrLink {
    pub value: String,
    pub path: String,
}

/// A label named by text: a `StringLabelHandleEx {snoStringList, szLabel}`.
#[derive(Debug, Clone, PartialEq)]
pub struct LabelRef {
    pub list: i64,
    pub label: String,
    pub path: String,
}

/// A GameBalance row: an object with a `tHeader` of type `GBIDHeader`.
#[derive(Debug, Clone, PartialEq)]
pub struct GbRow {
    pub gb_type: i64,
    pub gbid: i64,
    pub name: String,
    pub ordinal: i64,
}

/// A StringList row.
#[derive(Debug, Clone, PartialEq)]
pub struct Label {
    pub label: String,
    pub hash: i64,
    pub text: String,
}

/// A texture atlas frame with a non-zero image handle.
#[derive(Debug, Clone, PartialEq)]
pub struct ImageFrame {
    pub handle: i64,
    pub frame: i64,
    pub uv: [f64; 4],
}

#[derive(Debug, Default)]
pub struct Extracted {
    pub sno: Option<i64>,
    pub type_name: Option<String>,
    pub type_hash: Option<i64>,
    pub sno_refs: Vec<SnoRef>,
    pub gbid_refs: Vec<GbidRef>,
    pub marker_refs: Vec<MarkerRef>,
    pub hash_links: Vec<HashLink>,
    pub str_links: Vec<StrLink>,
    pub label_refs: Vec<LabelRef>,
    pub gb_rows: Vec<GbRow>,
    pub labels: Vec<Label>,
    pub images: Vec<ImageFrame>,
    /// Distinct integers (|v| ≥ 2) outside reference objects, type hashes and handles.
    pub ints: Vec<i64>,
    /// Distinct non-integral floats rounded to 6 significant digits (only when enabled).
    pub floats: Vec<f64>,
    /// Distinct field paths (array indexes folded) whose value isn't the default: a number other than 0, a
    /// non-empty string, `true`, or a reference that names something. StringList rows and atlas frames are left out.
    pub fields: Vec<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct Options {
    pub floats: bool,
}

/// Rounds to 6 significant digits so that searches for a value typed by hand match stored values.
pub fn round_float(v: f64) -> f64 {
    if v == 0.0 || !v.is_finite() {
        return v;
    }
    format!("{v:.5e}").parse().unwrap_or(v)
}

pub(crate) fn is_handle_key(key: &str) -> bool {
    let mut chars = key.chars();
    chars.next() == Some('h') && chars.next().is_some_and(|c| c.is_ascii_uppercase())
}

fn int_of(v: Option<&Value>) -> Option<i64> {
    let n = v?.as_number()?;
    n.as_i64().or_else(|| n.as_u64().map(|u| u as i64))
}

/// Extracts index records from a parsed export file.
pub fn extract(root: &Value, opts: Options) -> Extracted {
    let mut out = Extracted::default();
    let Value::Object(map) = root else {
        return out;
    };
    out.sno = int_of(map.get("__snoID__"));
    out.type_name = map
        .get("__type__")
        .and_then(Value::as_str)
        .map(str::to_owned);
    out.type_hash = int_of(map.get("__typeHash__"));

    let mut walker = Walker {
        out,
        path: Vec::new(),
        gb_type: int_of(map.get("eGameBalanceType")).unwrap_or(-1),
        gb_ordinal: 0,
        frame: 0,
        opts,
        ints: HashSet::new(),
        floats: HashSet::new(),
        field_seen: HashSet::new(),
    };
    walker.object(map);

    let mut out = walker.out;
    out.ints = walker.ints.into_iter().collect();
    out.ints.sort_unstable();
    out.floats = walker.floats.into_iter().map(f64::from_bits).collect();
    out.floats.sort_by(f64::total_cmp);
    out
}

struct Walker<'v> {
    out: Extracted,
    path: Vec<&'v str>,
    gb_type: i64,
    gb_ordinal: i64,
    frame: i64,
    opts: Options,
    ints: HashSet<i64>,
    floats: HashSet<u64>,
    field_seen: HashSet<u64>,
}

const ARRAY: &str = "[]";

impl<'v> Walker<'v> {
    fn path_string(&self) -> String {
        let mut s = String::with_capacity(self.path.len() * 12);
        for seg in &self.path {
            if *seg == ARRAY {
                s.push_str(ARRAY);
            } else {
                s.push('.');
                s.push_str(seg);
            }
        }
        s
    }

    /// Notes that the current path holds a non-default value (hashing the path first, so a path is only turned
    /// into a string once per file).
    fn field(&mut self) {
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        for seg in &self.path {
            for b in seg.bytes().chain(std::iter::once(0)) {
                h ^= u64::from(b);
                h = h.wrapping_mul(0x0100_0000_01b3);
            }
        }
        if self.field_seen.insert(h) {
            let p = self.path_string();
            self.out.fields.push(p);
        }
    }

    /// The nearest field name (skipping array levels).
    fn key(&self) -> &'v str {
        self.path
            .iter()
            .rev()
            .find(|s| **s != ARRAY)
            .copied()
            .unwrap_or("")
    }

    fn value(&mut self, v: &'v Value) {
        match v {
            Value::Object(m) => self.object(m),
            Value::Array(items) => {
                self.path.push(ARRAY);
                for item in items {
                    self.value(item);
                }
                self.path.pop();
            }
            Value::Number(n) => self.number(n),
            Value::String(s) => {
                if s.is_empty() {
                    return;
                }
                self.field();
                if self.key() == "szString" {
                    self.out.str_links.push(StrLink {
                        value: s.clone(),
                        path: self.path_string(),
                    });
                }
            }
            Value::Bool(true) => self.field(),
            Value::Bool(false) | Value::Null => {}
        }
    }

    fn object(&mut self, m: &'v Map<String, Value>) {
        match m.get("__type__").and_then(Value::as_str) {
            Some("DT_SNO" | "DT_SNO_NAME") => return self.sno_ref(m),
            Some("DT_GBID") => return self.gbid_ref(m),
            Some("MarkerHandle") => self.marker_handle(m),
            Some("StringLabelHandleEx") => self.label_ref(m),
            Some("StringTableEntry") => return self.label(m),
            Some("TexFrame") => return self.tex_frame(m),
            _ => {}
        }
        if let Some(Value::Object(header)) = m.get("tHeader")
            && header.get("__type__").and_then(Value::as_str) == Some("GBIDHeader")
        {
            self.gb_row(header);
        }
        for (key, child) in m {
            if key.starts_with("__") {
                continue;
            }
            self.path.push(key.as_str());
            self.value(child);
            self.path.pop();
        }
    }

    fn number(&mut self, n: &Number) {
        let key = self.key();
        if key == "dwType" {
            return;
        }
        if n.as_f64().is_some_and(|f| f != 0.0) {
            self.field();
        }
        if let Some(i) = n.as_i64().or_else(|| n.as_u64().map(|u| u as i64)) {
            if is_handle_key(key) {
                if i != 0 {
                    self.out.hash_links.push(HashLink {
                        hash: i,
                        path: self.path_string(),
                    });
                }
            } else if i.unsigned_abs() >= 2 {
                self.ints.insert(i);
            }
        } else if let Some(f) = n.as_f64() {
            if f.fract() == 0.0 && f.abs() < 9.0e15 {
                let i = f as i64;
                if i.unsigned_abs() >= 2 {
                    self.ints.insert(i);
                }
            } else if self.opts.floats && f.is_finite() && f.abs() >= 1e-6 {
                self.floats.insert(round_float(f).to_bits());
            }
        }
    }

    fn sno_ref(&mut self, m: &Map<String, Value>) {
        let Some(dst) = int_of(m.get("__raw__")).filter(|v| *v > 0) else {
            return;
        };
        self.field();
        let status = if m.contains_key("__encrypted__") {
            status::ENCRYPTED
        } else if m.contains_key("__replaced__") {
            status::REPLACED
        } else if m.contains_key("name") || m.contains_key("__targetFileName__") {
            status::OK
        } else {
            status::UNRESOLVED
        };
        self.out.sno_refs.push(SnoRef {
            dst,
            dst_group: int_of(m.get("__group__")).unwrap_or(-1),
            path: self.path_string(),
            status,
        });
    }

    fn gbid_ref(&mut self, m: &Map<String, Value>) {
        let Some(gbid) = int_of(m.get("__raw__")) else {
            return;
        };
        if gbid == 0 || gbid == -1 || gbid == 0xFFFF_FFFF {
            return;
        }
        self.field();
        self.out.gbid_refs.push(GbidRef {
            gb_type: int_of(m.get("group")).unwrap_or(-1),
            gbid,
            path: self.path_string(),
        });
    }

    fn marker_handle(&mut self, m: &Map<String, Value>) {
        let set = match m.get("snoMarkerSet") {
            Some(Value::Object(r)) => int_of(r.get("__raw__")),
            _ => None,
        };
        let nid = int_of(m.get("nID"));
        if let (Some(marker_set), Some(nid)) = (set, nid)
            && marker_set > 0
            && nid >= 0
        {
            self.out.marker_refs.push(MarkerRef {
                marker_set,
                nid,
                path: self.path_string(),
            });
        }
    }

    fn label_ref(&mut self, m: &Map<String, Value>) {
        let list = match m.get("snoStringList") {
            Some(Value::Object(r)) => int_of(r.get("__raw__")),
            _ => None,
        };
        let label = m.get("szLabel").and_then(Value::as_str).unwrap_or_default();
        if let Some(list) = list
            && list > 0
            && !label.is_empty()
        {
            self.out.label_refs.push(LabelRef {
                list,
                label: label.to_owned(),
                path: self.path_string(),
            });
        }
    }

    fn gb_row(&mut self, header: &Map<String, Value>) {
        let Some(gbid) = int_of(header.get("szNameGBIDHash")) else {
            return;
        };
        let name = header
            .get("szName")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        self.out.gb_rows.push(GbRow {
            gb_type: self.gb_type,
            gbid,
            name,
            ordinal: self.gb_ordinal,
        });
        self.gb_ordinal += 1;
    }

    fn label(&mut self, m: &Map<String, Value>) {
        let text = |k: &str| {
            m.get(k)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        self.out.labels.push(Label {
            label: text("szLabel"),
            hash: int_of(m.get("hLabel")).unwrap_or(0),
            text: text("szText"),
        });
    }

    fn tex_frame(&mut self, m: &Map<String, Value>) {
        let frame = self.frame;
        self.frame += 1;
        let handle = int_of(m.get("hImageHandle")).unwrap_or(0);
        if handle == 0 {
            return;
        }
        let f = |k: &str| m.get(k).and_then(Value::as_f64).unwrap_or(0.0);
        self.out.images.push(ImageFrame {
            handle,
            frame,
            uv: [f("flU0"), f("flV0"), f("flU1"), f("flV1")],
        });
    }
}

// __synthetic__: every JSON value in these tests is invented; none comes from game files.
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn run(v: Value) -> Extracted {
        extract(&v, Options { floats: true })
    }

    #[test]
    fn header_and_sno_refs() {
        let ex = run(json!({
            "__snoID__": 1001, "__type__": "QuestDefinition", "__typeHash__": 77,
            "snoWorld": { "__raw__": 2002, "__group__": 48, "__type__": "DT_SNO", "name": "W" },
            "arLinks": [
                { "snoA": { "__raw__": 3003, "__group__": 9, "__type__": "DT_SNO", "__encrypted__": "00ff" } },
                { "snoA": { "__raw__": 3004, "__group__": 31, "__type__": "DT_SNO_NAME", "__replaced__": "aa" } },
                { "snoA": { "__raw__": 3005, "__group__": 31, "__type__": "DT_SNO" } },
                { "snoA": null }
            ]
        }));
        assert_eq!(ex.sno, Some(1001));
        assert_eq!(ex.type_name.as_deref(), Some("QuestDefinition"));
        let got: Vec<_> = ex
            .sno_refs
            .iter()
            .map(|r| (r.dst, r.dst_group, r.path.as_str(), r.status))
            .collect();
        assert_eq!(
            got,
            vec![
                (2002, 48, ".snoWorld", status::OK),
                (3003, 9, ".arLinks[].snoA", status::ENCRYPTED),
                (3004, 31, ".arLinks[].snoA", status::REPLACED),
                (3005, 31, ".arLinks[].snoA", status::UNRESOLVED),
            ]
        );
        // Reference ids are not indexed as plain numbers.
        assert!(!ex.ints.contains(&2002));
    }

    #[test]
    fn gbids_markers_and_headers() {
        let ex = run(json!({
            "__snoID__": 5, "eGameBalanceType": 90,
            "gbidThing": { "__raw__": 123456, "__type__": "DT_GBID", "group": 45, "name": "X" },
            "gbidNone": { "__raw__": 4294967295u32, "__type__": "DT_GBID", "group": 45 },
            "tHandle": { "__type__": "MarkerHandle",
                "snoMarkerSet": { "__raw__": 77, "__group__": 24, "__type__": "DT_SNO", "name": "M" }, "nID": 2 },
            "tNoSet": { "__type__": "MarkerHandle", "snoMarkerSet": null, "nID": -1 },
            "ptData": [{ "tEntries": [
                { "tHeader": { "__type__": "GBIDHeader", "szName": "RowA", "gbid": null, "szNameGBIDHash": 111 } },
                { "tHeader": { "__type__": "GBIDHeader", "szName": "RowB", "gbid": null, "szNameGBIDHash": 222 } }
            ]}]
        }));
        assert_eq!(
            ex.gbid_refs,
            vec![GbidRef {
                gb_type: 45,
                gbid: 123456,
                path: ".gbidThing".into()
            }]
        );
        assert_eq!(ex.marker_refs.len(), 1);
        assert_eq!(ex.marker_refs[0].marker_set, 77);
        assert_eq!(ex.marker_refs[0].nid, 2);
        assert_eq!(ex.sno_refs.len(), 1);
        assert_eq!(ex.sno_refs[0].path, ".tHandle.snoMarkerSet");
        let rows: Vec<_> = ex
            .gb_rows
            .iter()
            .map(|r| (r.gb_type, r.gbid, r.name.as_str(), r.ordinal))
            .collect();
        assert_eq!(rows, vec![(90, 111, "RowA", 0), (90, 222, "RowB", 1)]);
    }

    #[test]
    fn labels_images_handles_strings_numbers() {
        let ex = run(json!({
            "__snoID__": 9,
            "arStrings": [
                { "__type__": "StringTableEntry", "szLabel": "Name", "szText": "Thing", "hLabel": 4062401 }
            ],
            "ptFrame": [
                { "__type__": "TexFrame", "hImageHandle": 0, "flU0": 0, "flV0": 0, "flU1": 1, "flV1": 1 },
                { "__type__": "TexFrame", "hImageHandle": 555, "flU0": 0.5, "flV0": 0, "flU1": 1, "flV1": 0.25 }
            ],
            "hDefaultImage": 555,
            "hFemaleImage": 0,
            "tEvent": { "__type__": "ScriptEventParamString", "dwType": 999, "szString": "Moved" },
            "nCount": 42, "nOne": 1, "flScale": 1.2345678, "flWhole": 3.0, "flTiny": 0.0
        }));
        assert_eq!(
            ex.labels,
            vec![Label {
                label: "Name".into(),
                hash: 4062401,
                text: "Thing".into()
            }]
        );
        assert_eq!(ex.images.len(), 1);
        assert_eq!(ex.images[0].frame, 1);
        assert_eq!(ex.images[0].uv, [0.5, 0.0, 1.0, 0.25]);
        assert_eq!(
            ex.hash_links,
            vec![HashLink {
                hash: 555,
                path: ".hDefaultImage".into()
            }]
        );
        assert_eq!(ex.str_links[0].value, "Moved");
        assert_eq!(ex.str_links[0].path, ".tEvent.szString");
        assert_eq!(ex.ints, vec![3, 42]);
        assert_eq!(ex.floats, vec![1.23457]);
    }

    #[test]
    fn fields_and_label_refs() {
        let ex = run(json!({
            "__snoID__": 9,
            "nZero": 0, "nSet": 4, "flSet": 0.5, "szEmpty": "", "bOff": false, "bOn": true, "ptNull": null,
            "arItems": [ { "nCount": 0 }, { "nCount": 2 }, { "nCount": 3 } ],
            "snoNone": { "__raw__": -1, "__type__": "DT_SNO" },
            "snoThing": { "__raw__": 9001, "__type__": "DT_SNO", "__group__": 1, "name": "Thing" },
            "hText": {
                "__type__": "StringLabelHandleEx",
                "snoStringList": { "__raw__": 9002, "__type__": "DT_SNO", "__group__": 42, "name": "Some_List" },
                "szLabel": "Greeting"
            }
        }));
        let mut fields = ex.fields.clone();
        fields.sort();
        assert_eq!(
            fields,
            vec![
                ".arItems[].nCount",
                ".bOn",
                ".flSet",
                ".hText.snoStringList",
                ".hText.szLabel",
                ".nSet",
                ".snoThing",
            ]
        );
        assert_eq!(
            ex.label_refs,
            vec![LabelRef {
                list: 9002,
                label: "Greeting".into(),
                path: ".hText".into()
            }]
        );
    }

    #[test]
    fn rounding() {
        assert_eq!(round_float(-765.3800048828125), -765.38);
        assert_eq!(round_float(0.1 + 0.2), 0.3);
        assert_eq!(round_float(0.0), 0.0);
    }
}
