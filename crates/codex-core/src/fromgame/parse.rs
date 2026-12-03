//! A port of `readStructure` and the basic-type readers of d4data's parse.js (MIT, blizzhackers 2023). It follows the
//! JavaScript line by line, quirks included (lengths that tag maps add to their parent, values that collapse to their
//! only key, errors that become the field's value, reads that only a log line makes), because the point is JSON
//! identical to d4data's. Offsets and lengths are `f64` like JavaScript numbers: a tag-map field has no `arrayLength`,
//! so a char array there makes the read position NaN, and a struct without fields aligns to -Infinity.

use std::collections::{HashMap, HashSet};

use super::defs::{
    Basic, DT_BINDABLEPROPERTY, DT_CHARARRAY, DT_CSTRING, DT_FIXEDARRAY, DT_NULL, DT_OPTIONAL,
    DT_POLYMORPHIC_VARIABLEARRAY, DT_RANGE, DT_SNO_NAME, DT_STRING_FORMULA, DT_TAGMAP,
    DT_VARIABLEARRAY, Defs, Gbid, Kind, POLYMORPHIC_BASE, TypeDef,
};
use super::js::{self, Obj, V};
use super::toc::Toc;

/// A file that can't be parsed (where parse.js would throw).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError(pub String);

impl std::fmt::Display for ParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

type R<T> = Result<T, ParseError>;

fn err<T>(msg: impl Into<String>) -> R<T> {
    Err(ParseError(msg.into()))
}

/// JavaScript truthiness of a number.
fn truthy(x: f64) -> bool {
    x != 0.0 && !x.is_nan()
}

/// The properties of a definition field that the readers look at. Inside a tag map parse.js passes a field with only
/// a type, hash and name, so the rest is `undefined` there (`array_length` NaN).
#[derive(Debug, Clone, Copy)]
struct Field {
    flags: i64,
    array_length: f64,
    serialized_bit_count: Option<i64>,
    group: Option<i64>,
}

impl Default for Field {
    fn default() -> Self {
        Field {
            flags: 0,
            array_length: f64::NAN,
            serialized_bit_count: None,
            group: None,
        }
    }
}

impl Field {
    fn external(&self) -> bool {
        self.flags & 0x20_0000 != 0 || self.flags & 0x40_0000 != 0
    }
}

/// What one file's parse collects besides its value.
#[derive(Debug, Default)]
pub struct FileState {
    /// SNOs referenced, in first-seen order (the output orders them like a JavaScript object).
    pub refs: Vec<i64>,
    seen: HashSet<i64>,
    /// Each GameBalanceDefinition's type with its rows' (GBID hash, name), for GBID.json. A type with rows but no
    /// hashes still gets its (empty) entry, as in parse.js.
    pub gb: Vec<(i64, Vec<(i64, String)>)>,
}

impl FileState {
    fn add_ref(&mut self, sno: i64) {
        if self.seen.insert(sno) {
            self.refs.push(sno);
        }
    }
}

pub struct Parser<'d> {
    pub defs: &'d Defs,
    pub toc: &'d Toc,
    pub gbid: &'d Gbid,
    pub attributes: &'d HashMap<i64, String>,
}

struct Buf<'a>(&'a [u8]);

impl Buf<'_> {
    /// Node's buffer reads throw on a NaN, fractional, negative or out-of-range offset.
    fn at<const N: usize>(&self, off: f64) -> R<[u8; N]> {
        if off.is_nan() || off < 0.0 || off.fract() != 0.0 || off + N as f64 > self.0.len() as f64 {
            return err(format!(
                "RangeError [ERR_OUT_OF_RANGE]: offset {} is out of range (file size {})",
                js_num(off),
                self.0.len()
            ));
        }
        let o = off as usize;
        let mut b = [0u8; N];
        b.copy_from_slice(&self.0[o..o + N]);
        Ok(b)
    }
    fn u8(&self, off: f64) -> R<u8> {
        self.at::<1>(off).map(|b| b[0])
    }
    fn u16(&self, off: f64) -> R<u16> {
        self.at(off).map(u16::from_le_bytes)
    }
    fn i32(&self, off: f64) -> R<i32> {
        self.at(off).map(i32::from_le_bytes)
    }
    /// `readInt32LE` as a JavaScript number.
    fn n32(&self, off: f64) -> R<f64> {
        self.i32(off).map(f64::from)
    }
    fn u32(&self, off: f64) -> R<u32> {
        self.at(off).map(u32::from_le_bytes)
    }
    fn f32(&self, off: f64) -> R<f64> {
        self.at(off).map(|b| f64::from(f32::from_le_bytes(b)))
    }
    fn i64(&self, off: f64) -> R<i64> {
        self.at(off).map(i64::from_le_bytes)
    }
    fn u64(&self, off: f64) -> R<u64> {
        self.at(off).map(u64::from_le_bytes)
    }
    fn len(&self) -> f64 {
        self.0.len() as f64
    }
}

/// A number as JavaScript prints it in a template string.
fn js_num(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    let mut out = Vec::new();
    js::number(x, &mut out);
    String::from_utf8(out).unwrap_or_default()
}

/// `BigInt.prototype.toString(16)`.
fn hex_i64(v: i64) -> String {
    if v < 0 {
        format!("-{:x}", v.unsigned_abs())
    } else {
        format!("{v:x}")
    }
}

const AUX_TYPES: [u32; 6] = [
    DT_CSTRING,
    DT_VARIABLEARRAY,
    DT_TAGMAP,
    DT_POLYMORPHIC_VARIABLEARRAY,
    DT_RANGE,
    DT_CHARARRAY,
];

impl<'d> Parser<'d> {
    fn ty(&self, hash: Option<&u32>) -> R<&'d TypeDef> {
        match hash.and_then(|h| self.defs.types.get(h)) {
            Some(t) => Ok(t),
            None => err(format!(
                "TypeError: unknown type {}",
                hash.map_or("undefined".to_owned(), |h| h.to_string())
            )),
        }
    }

    /// Parses one file's data (the part after the 16-byte header) as `type_hash`.
    pub fn parse_file(&self, data: &[u8], type_hash: u32, st: &mut FileState) -> R<V<'d>> {
        let mut results = 0.0;
        self.read(&Buf(data), st, &[type_hash], 0.0, None, &mut results)
    }

    fn read(
        &self,
        f: &Buf<'_>,
        st: &mut FileState,
        types: &[u32],
        offset: f64,
        field: Option<Field>,
        results: &mut f64,
    ) -> R<V<'d>> {
        if types.first() == Some(&DT_NULL) {
            return Ok(V::Undef);
        }
        let ty = self.ty(types.first())?;
        let field_or_default = field.unwrap_or_default();
        let mut ret = Obj::default();
        match ty.kind {
            Kind::Complex => {
                ret.set("__type__", V::Str(ty.name.clone()));
                ret.set("__typeHash__", V::Int(i64::from(ty.hash)));
                let mut sub = 0.0;
                for fd in ty.fields.iter().flatten() {
                    let child = Field {
                        flags: fd.flags,
                        array_length: fd.array_length as f64,
                        serialized_bit_count: Some(fd.serialized_bit_count),
                        group: Some(fd.group),
                    };
                    let v = self.read(
                        f,
                        st,
                        &fd.ty,
                        offset + fd.offset as f64,
                        Some(child),
                        &mut sub,
                    )?;
                    ret.set(&fd.name, v);
                    match ret.get("eAttribute") {
                        None | Some(V::Undef) | Some(V::Null) | Some(V::Int(-1)) => {}
                        Some(V::Int(a)) => match self.attributes.get(a) {
                            Some(name) => ret.set("__eAttribute_name__", V::Str(name.clone())),
                            None => {
                                return err(format!(
                                    "TypeError: attribute {a} isn't in attributeList.json"
                                ));
                            }
                        },
                        Some(_) => return err("TypeError: eAttribute isn't a number"),
                    }
                }
                *results += ty.size as f64;
                if ty.name == "GBIDHeader" {
                    let hash = match ret.get("szName") {
                        Some(V::Str(s)) => js::gbid_hash(s),
                        Some(V::Obj(o)) => match o.get("value") {
                            Some(V::Str(s)) if !s.is_empty() => js::gbid_hash(s),
                            _ => return err("TypeError: szName has no text"),
                        },
                        _ => return err("TypeError: szName has no text"),
                    };
                    ret.set("szNameGBIDHash", V::Int(i64::from(hash)));
                }
                if ty.name == "GameBalanceDefinition" {
                    collect_gb_entries(&ret, st);
                }
                return Ok(V::Obj(ret));
            }
            Kind::Basic(b) => {
                if matches!(b, Basic::VariableArray | Basic::PolymorphicVariableArray)
                    && field_or_default.external()
                {
                    ret.set("__type__", V::Str(ty.name.clone()));
                    ret.set("__typeHash__", V::Int(i64::from(ty.hash)));
                    ret.set("__flags__", V::Int(field_or_default.flags));
                    ret.set("__external__", V::Bool(true));
                }
                self.basic(b, &mut ret, f, st, types, offset, field_or_default, results)?;
            }
            Kind::Unhandled => return err(format!("Unhandled type: {}", ty.name)),
        }
        if ret.len() == 1 {
            return Ok(ret.0.pop().map(|(_, v)| v).unwrap_or(V::Undef));
        }
        Ok(V::Obj(ret))
    }

    #[allow(clippy::too_many_arguments)]
    fn basic(
        &self,
        b: Basic,
        ret: &mut Obj<'d>,
        f: &Buf<'_>,
        st: &mut FileState,
        types: &[u32],
        offset: f64,
        field: Field,
        results: &mut f64,
    ) -> R<()> {
        let rest = types.get(1..).unwrap_or(&[]);
        let bool_bit = field.serialized_bit_count == Some(1);
        match b {
            Basic::Byte => {
                let v = f.u8(offset)?;
                *results += 1.0;
                ret.set("value", int_or_bool(i64::from(v), bool_bit));
            }
            Basic::Word => {
                let v = f.u16(offset)?;
                *results += 2.0;
                ret.set("value", int_or_bool(i64::from(v), bool_bit));
            }
            Basic::Enum => {
                ret.set("value", V::Int(i64::from(f.i32(offset)?)));
                *results += 4.0;
            }
            Basic::Int => {
                let v = f.i32(offset)?;
                *results += 4.0;
                ret.set("value", int_or_bool(i64::from(v), bool_bit));
            }
            Basic::Uint => {
                let v = f.u32(offset)?;
                *results += 4.0;
                ret.set("value", int_or_bool(i64::from(v), bool_bit));
            }
            Basic::StartlocName => {
                ret.set("value", V::Int(i64::from(f.u32(offset)?)));
                *results += 4.0;
            }
            Basic::Float => {
                ret.set("value", V::Num(f.f32(offset)?));
                *results += 4.0;
            }
            Basic::Optional => {
                // parse.js builds the field path from a variable that doesn't exist here, so it always throws
                return err("ReferenceError: c is not defined (DT_OPTIONAL)");
            }
            Basic::Sno | Basic::SnoName => {
                let name_kind = b == Basic::SnoName;
                *results += if name_kind { 8.0 } else { 4.0 };
                let raw = i64::from(f.i32(if name_kind { offset + 4.0 } else { offset })?);
                ret.set("__raw__", V::Int(raw));
                if raw == -1 || raw == 0 {
                    ret.set("__raw__", V::Null);
                    return Ok(());
                }
                if let Some((_, hex)) = self.toc.replaced.get(&raw) {
                    ret.set("__replaced__", V::Str(hex.clone()));
                }
                if let Some((_, key)) = self.toc.encrypted.get(&raw) {
                    ret.set("__encrypted__", V::Str(key.clone()));
                }
                let entry = self.toc.flat.get(&raw);
                let found = entry.map_or(0, |(_, g)| *g);
                let group = if found != 0 {
                    found
                } else if name_kind {
                    match i64::from(f.i32(offset)?) {
                        0 => -1,
                        g => g,
                    }
                } else {
                    match field.group {
                        Some(g) if g != 0 => g,
                        _ => -1,
                    }
                };
                ret.set("__group__", V::Int(group));
                ret.set(
                    "__type__",
                    V::Str(if name_kind { "DT_SNO_NAME" } else { "DT_SNO" }.into()),
                );
                ret.set("__typeHash__", V::Int(i64::from(types[0])));
                st.add_ref(raw);
                // DT_SNO needs a non-empty name for a target; DT_SNO_NAME only needs the TOC entry
                let name = entry.map(|(n, _)| n.as_str());
                let has_target = if name_kind {
                    entry.is_some()
                } else {
                    name.is_some_and(|n| !n.is_empty())
                };
                if has_target
                    && let Some((dir, ext)) = self.defs.sno_file_info.get(&group)
                    && !ext.is_empty()
                {
                    let base = if group == 42 { "enUS_Text" } else { "base" };
                    ret.set(
                        "__targetFileName__",
                        V::Str(format!("{base}/meta/{dir}/{}.{ext}", name.unwrap_or(""))),
                    );
                }
                ret.set(
                    "groupName",
                    self.defs
                        .sno_groups
                        .get(&group)
                        .map_or(V::Undef, |g| V::Str(g.clone())),
                );
                if has_target {
                    ret.set("name", V::Str(name.unwrap_or("").to_owned()));
                }
            }
            Basic::Gbid => {
                *results += 4.0;
                let raw = f.u32(offset)?;
                ret.set("__raw__", V::Int(i64::from(raw)));
                if raw == 0xFFFF_FFFF {
                    ret.set("__raw__", V::Null);
                    return Ok(());
                }
                ret.set("__type__", V::Str("DT_GBID".into()));
                ret.set("__typeHash__", V::Int(i64::from(types[0])));
                ret.set("group", field.group.map_or(V::Undef, V::Int));
                if let Some(g) = field.group
                    && let Some(name) = self.gbid.name(g, i64::from(raw))
                {
                    ret.set("name", V::Str(name.to_owned()));
                }
            }
            Basic::AcdNetworkName | Basic::SharedServerDataId => {
                ret.set("value", V::Str(format!("{:x}", f.u64(offset)?)));
                *results += 8.0;
            }
            Basic::Int64 => {
                let v = f.i64(offset)?;
                *results += 8.0;
                // Boolean() of a non-empty string is always true
                ret.set(
                    "value",
                    if bool_bit {
                        V::Bool(true)
                    } else {
                        V::Str(hex_i64(v))
                    },
                );
            }
            Basic::LongEnum => {
                ret.set("value", V::Str(hex_i64(f.i64(offset)?)));
                *results += 8.0;
            }
            Basic::Range => {
                let mut sub = 0.0;
                let v1 = self.read(f, st, rest, offset, Some(field), &mut sub)?;
                ret.set("rangeValue1", v1);
                let v2 = self.read(f, st, rest, offset + sub, Some(field), &mut sub)?;
                ret.set("rangeValue2", v2);
                *results += sub;
            }
            Basic::FixedArray => {
                let mut items = Vec::new();
                let mut sub = 0.0;
                let mut c = 0.0;
                while c < field.array_length {
                    items.push(self.read(f, st, rest, offset + sub, Some(field), &mut sub)?);
                    c += 1.0;
                }
                ret.set("value", V::Arr(items));
                *results += sub;
            }
            Basic::TagMap => self.tag_map(ret, f, st, offset, results)?,
            Basic::VariableArray => {
                self.variable_array(ret, f, st, rest, offset, field, results)?
            }
            Basic::PolymorphicVariableArray => {
                self.polymorphic_array(ret, f, st, rest, offset, field, results)?
            }
            Basic::StringFormula => {
                let formula_offset = f.n32(offset + 8.0)?;
                let mut formula_size = f.n32(offset + 12.0)?;
                let compiled_offset = f.n32(offset + 24.0)?;
                let compiled_size = f.n32(offset + 28.0)?;
                *results += 32.0;
                while formula_size > 0.0 && f.u8(formula_offset + formula_size - 1.0)? == 0 {
                    formula_size -= 1.0;
                }
                let text = js::utf8(js::subarray(
                    f.0,
                    formula_offset,
                    formula_offset + formula_size,
                ));
                ret.set("value", V::Str(js::trim(&text).to_owned()));
                ret.set(
                    "compiled",
                    V::Str(js::base64(js::subarray(
                        f.0,
                        compiled_offset,
                        compiled_offset + compiled_size,
                    ))),
                );
            }
            Basic::CString => {
                let padding = f.i64(offset)?;
                let string_offset = f.n32(offset + 8.0)?;
                let mut string_size = f.n32(offset + 12.0)?;
                *results += 16.0;
                if padding != 0 {
                    ret.set(
                        "__error__",
                        V::Str("Error: DT_CSTRING: Unexpected value in padding!".into()),
                    );
                    return Ok(());
                }
                if string_size < 1.0 {
                    ret.set("value", V::Str(String::new()));
                    return Ok(());
                }
                if string_offset < 1.0 {
                    ret.set(
                        "__error__",
                        V::Str(format!(
                            "Error: DT_CSTRING: Invalid offset: {}, size: {}",
                            js_num(string_offset),
                            js_num(string_size)
                        )),
                    );
                    f.i32(offset + 16.0)?; // the log line's "next int"
                    return Ok(());
                }
                while string_size > 0.0 && f.u8(string_offset + string_size - 1.0)? == 0 {
                    string_size -= 1.0;
                }
                ret.set(
                    "value",
                    V::Str(js::utf8(js::subarray(
                        f.0,
                        string_offset,
                        string_offset + string_size,
                    ))),
                );
            }
            Basic::CharArray => {
                let length = field.array_length;
                // Math.max(0, undefined) is NaN
                *results += if length.is_nan() {
                    f64::NAN
                } else {
                    length.max(0.0)
                };
                let mut strlen = length;
                while strlen > 0.0 && f.u8(offset + strlen - 1.0)? == 0 {
                    strlen -= 1.0;
                }
                ret.set(
                    "value",
                    V::Str(js::utf8(js::subarray(f.0, offset, offset + strlen))),
                );
            }
            Basic::RgbaColor => {
                let mut o = Obj::default();
                o.set("r", V::Int(i64::from(f.u8(offset)?)));
                o.set("g", V::Int(i64::from(f.u8(offset + 1.0)?)));
                o.set("b", V::Int(i64::from(f.u8(offset + 2.0)?)));
                o.set("a", V::Int(i64::from(f.u8(offset + 3.0)?)));
                ret.set("value", V::Obj(o));
                *results += 4.0;
            }
            Basic::RgbaColorValue => {
                ret.set("value", floats(f, offset, &["r", "g", "b", "a"])?);
                *results += 16.0;
            }
            Basic::Bcvec2i => {
                let mut o = Obj::default();
                o.set("x", V::Int(i64::from(f.i32(offset)?)));
                o.set("y", V::Int(i64::from(f.i32(offset + 4.0)?)));
                ret.set("value", V::Obj(o));
                *results += 8.0;
            }
            Basic::Vector2d => {
                ret.set("value", floats(f, offset, &["x", "y"])?);
                *results += 8.0;
            }
            Basic::Vector3d => {
                ret.set("value", floats(f, offset, &["x", "y", "z"])?);
                *results += 12.0;
            }
            Basic::Vector4d => {
                ret.set("value", floats(f, offset, &["x", "y", "z", "w"])?);
                *results += 16.0;
            }
            Basic::BindableProperty => {
                self.bindable_property(ret, f, st, rest, offset, field, results)?
            }
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn variable_array(
        &self,
        ret: &mut Obj<'d>,
        f: &Buf<'_>,
        st: &mut FileState,
        rest: &[u32],
        offset: f64,
        field: Field,
        results: &mut f64,
    ) -> R<()> {
        let p1 = f.i32(offset)?;
        let p2 = f.i32(offset + 4.0)?;
        let mut data_offset = f.n32(offset + 8.0)?;
        let mut data_size = f.n32(offset + 12.0)?;
        *results += 16.0;
        if p1 != 0 || p2 != 0 {
            ret.set(
                "__error__",
                V::Str("Error: DT_VARIABLEARRAY: Unexpected value in padding!".into()),
            );
            self.ty(rest.first())?; // the log line names the inner type
            return Ok(());
        }
        if field.external() {
            ret.set(
                "value",
                V::Obj(self.external(rest, data_offset, data_size, None)?),
            );
            return Ok(());
        }
        if data_size < 1.0 {
            ret.set("value", V::Arr(Vec::new()));
            return Ok(());
        }
        if data_offset < 1.0 {
            ret.set(
                "__error__",
                V::Str(format!(
                    "Error: DT_VARIABLEARRAY: Invalid offset: {}, size: {}",
                    js_num(data_offset),
                    js_num(data_size)
                )),
            );
            self.ty(rest.first())?;
            f.i32(offset + 16.0)?;
            return Ok(());
        }
        ret.set("value", V::Arr(Vec::new()));
        if data_offset + data_size > f.len() {
            ret.set(
                "__error__",
                V::Str(format!(
                    "Error: DT_VARIABLEARRAY: Reading beyond EOF: dataOffset: {} dataSize: {} fileSize: {}",
                    js_num(data_offset),
                    js_num(data_size),
                    f.0.len()
                )),
            );
            self.ty(rest.first())?;
            f.i32(offset + 16.0)?;
            ret.set("value", V::Null);
            return Ok(());
        }
        let mut items = Vec::new();
        while data_size > 0.0 {
            let mut sub = 0.0;
            let v = self.read(f, st, rest, data_offset, Some(field), &mut sub)?;
            if sub < 1.0 {
                break;
            }
            items.push(v);
            data_offset += sub;
            data_size -= sub;
        }
        ret.set("value", V::Arr(items));
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn polymorphic_array(
        &self,
        ret: &mut Obj<'d>,
        f: &Buf<'_>,
        st: &mut FileState,
        rest: &[u32],
        offset: f64,
        field: Field,
        results: &mut f64,
    ) -> R<()> {
        let p1 = f.i32(offset)?;
        let p2 = f.i32(offset + 4.0)?;
        let mut data_offset = f.n32(offset + 8.0)?;
        let mut data_size = f.n32(offset + 12.0)?;
        let count = f.n32(offset + 16.0)?;
        let p3 = f.i32(offset + 20.0)?;
        *results += 24.0;
        if p1 != 0 || p2 != 0 || p3 != 0 {
            ret.set(
                "__error__",
                V::Str("Error: DT_POLYMORPHIC_VARIABLEARRAY: Unexpected value in padding!".into()),
            );
            self.ty(rest.first())?;
            return Ok(());
        }
        if count >= 1000.0 {
            ret.set(
                "__error__",
                V::Str(format!(
                    "Error: DT_POLYMORPHIC_VARIABLEARRAY: dataCount ({}) >= 1000: ",
                    js_num(count)
                )),
            );
            self.ty(rest.first())?;
            f.i32(offset + 16.0)?;
            return Ok(());
        }
        if field.external() {
            ret.set(
                "value",
                V::Obj(self.external(rest, data_offset, data_size, Some(count))?),
            );
            return Ok(());
        }
        if data_size < 1.0 || count < 1.0 {
            ret.set("value", V::Arr(Vec::new()));
            return Ok(());
        }
        if data_offset < 1.0 {
            ret.set(
                "__error__",
                V::Str(format!(
                    "Error: DT_POLYMORPHIC_VARIABLEARRAY: Invalid offset: {}, size: {}",
                    js_num(data_offset),
                    js_num(data_size)
                )),
            );
            self.ty(rest.first())?;
            f.i32(offset + 16.0)?;
            return Ok(());
        }
        ret.set("value", V::Arr(Vec::new()));
        if data_offset + data_size > f.len() {
            ret.set(
                "__error__",
                V::Str(format!(
                    "Error: DT_POLYMORPHIC_VARIABLEARRAY: Reading beyond EOF: dataOffset: {} dataSize: {} fileSize: {}",
                    js_num(data_offset),
                    js_num(data_size),
                    f.0.len()
                )),
            );
            self.ty(rest.first())?;
            f.i32(offset + 16.0)?;
            ret.set("value", V::Null);
            return Ok(());
        }
        // eight bytes per entry first (pointer storage), then the entries; unread entries stay holes (null)
        data_offset += count * 8.0;
        data_size -= count * 8.0;
        let mut items = vec![V::Undef; count as usize];
        let mut poly_types = Vec::with_capacity(rest.len() + 1);
        for item in items.iter_mut() {
            if data_size.is_nan() || data_size <= 0.0 {
                break;
            }
            let mut ignored = 0.0;
            let base = self.read(
                f,
                st,
                &[POLYMORPHIC_BASE],
                data_offset,
                Some(field),
                &mut ignored,
            )?;
            let dw_type = match base.get("dwType") {
                Some(V::Int(t)) => *t as u32,
                Some(V::Obj(o)) => match o.get("value") {
                    Some(V::Int(t)) => *t as u32,
                    _ => return err("TypeError: polymorphic entry has no type"),
                },
                _ => return err("TypeError: polymorphic entry has no type"),
            };
            poly_types.clear();
            poly_types.push(dw_type);
            poly_types.extend_from_slice(rest);
            let mut sub = 0.0;
            *item = self.read(f, st, &poly_types, data_offset, Some(field), &mut sub)?;
            data_offset += sub;
            data_size -= sub;
        }
        ret.set("value", V::Arr(items));
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn bindable_property(
        &self,
        ret: &mut Obj<'d>,
        f: &Buf<'_>,
        st: &mut FileState,
        rest: &[u32],
        offset: f64,
        field: Field,
        results: &mut f64,
    ) -> R<()> {
        let mut offset = offset;
        let mut ignored = 0.0;
        let data_store = self.read(f, st, &[DT_CSTRING], offset, Some(field), &mut ignored)?;
        if data_store.truthy() {
            ret.set("DataStore", data_store);
        }
        offset += 16.0;
        *results += 16.0;
        let data_path = self.read(f, st, &[DT_CSTRING], offset, Some(field), &mut ignored)?;
        if data_path.truthy() {
            ret.set("DataPath", data_path);
        }
        offset += 16.0;
        *results += 16.0;
        let formatter = f.i32(offset)?;
        if formatter != 0 {
            ret.set("FormatterId", V::Int(i64::from(formatter)));
        }
        offset += 4.0;
        *results += 4.0;
        let padding1 = f.i32(offset)?;
        offset += 4.0;
        *results += 4.0;
        if padding1 != 0 {
            self.ty(rest.first())?; // only logged, but the log line names the inner type
        }
        // PropertyFlags (not read)
        offset += 4.0;
        *results += 4.0;
        let padding2 = f.i32(offset)?;
        if padding2 != 0 {
            ret.set(
                "__error__",
                V::Str("Error: DT_BINDABLEPROPERTY: Unexpected value in padding2!".into()),
            );
            self.ty(rest.first())?;
        }
        offset += 4.0;
        *results += 4.0;
        let mut sub = 0.0;
        let value = self.read(f, st, rest, offset, Some(field), &mut sub)?;
        ret.set("value", value);
        *results += sub;
        offset += sub;
        if truthy(offset % 8.0) {
            let padding3 = f.i32(offset)?;
            if padding3 != 0 {
                ret.set(
                    "__error__",
                    V::Str("Error: DT_BINDABLEPROPERTY: Unexpected value in padding3!".into()),
                );
                self.ty(rest.first())?;
            }
            *results += 4.0;
        }
        Ok(())
    }

    /// The description parse.js writes for an array stored outside the file.
    fn external(
        &self,
        rest: &[u32],
        data_offset: f64,
        data_size: f64,
        count: Option<f64>,
    ) -> R<Obj<'d>> {
        let mut o = Obj::default();
        o.set(
            "__typeHash__",
            rest.first().map_or(V::Undef, |h| V::Int(i64::from(*h))),
        );
        o.set("__type__", V::Str(self.ty(rest.first())?.name.clone()));
        if rest.first().is_some_and(|h| AUX_TYPES.contains(h)) {
            o.set(
                "__auxTypeHash__",
                rest.get(1).map_or(V::Undef, |h| V::Int(i64::from(*h))),
            );
            o.set("__auxType__", V::Str(self.ty(rest.get(1))?.name.clone()));
        }
        o.set("dataOffset", V::Int(data_offset as i64));
        o.set("dataSize", V::Int(data_size as i64));
        if let Some(c) = count {
            o.set("dataCount", V::Int(c as i64));
        }
        Ok(o)
    }

    fn tag_map(
        &self,
        ret: &mut Obj<'d>,
        f: &Buf<'_>,
        st: &mut FileState,
        offset: f64,
        results: &mut f64,
    ) -> R<()> {
        f.i32(offset)?;
        f.i32(offset + 4.0)?;
        let mut data_offset = f.n32(offset + 8.0)?;
        let data_size = f.n32(offset + 12.0)?;
        *results += 16.0;
        if data_size < 1.0 {
            return Ok(());
        }
        if data_offset < 1.0 {
            ret.set(
                "__error__",
                V::Str(format!(
                    "Error: DT_TAGMAP: Invalid offset: {}, size: {}",
                    js_num(data_offset),
                    js_num(data_size)
                )),
            );
            f.i32(offset + 16.0)?;
            return Ok(());
        }
        if data_offset + data_size > f.len() {
            ret.set(
                "__error__",
                V::Str(format!(
                    "Error: DT_TAGMAP: Reading beyond EOF: dataOffset: {} dataSize: {} fileSize: {}",
                    js_num(data_offset),
                    js_num(data_size),
                    f.0.len()
                )),
            );
            f.i32(offset + 16.0)?;
            ret.set("value", V::Null);
            return Ok(());
        }
        let count = f.n32(data_offset)?;
        data_offset += 4.0;
        // step 1: field names and types (their lengths count towards the tag map's own, as in parse.js)
        let mut infos: Vec<(u32, Vec<u32>)> = Vec::new();
        let mut c = 0.0;
        while c < count {
            let name_hash = f.u32(data_offset)?;
            let mut hashes = vec![f.u32(data_offset + 4.0)?];
            data_offset += 8.0;
            *results += 8.0;
            for type_index in 0..2 {
                let t = self.ty(hashes.get(type_index))?;
                if t.flags & 0x8000 == 0 {
                    break;
                }
                if type_index >= 1 && hashes[0] == DT_BINDABLEPROPERTY && hashes[1] == DT_CSTRING {
                    break;
                }
                hashes.push(f.u32(data_offset)?);
                data_offset += 4.0;
                *results += 4.0;
            }
            infos.push((name_hash, hashes));
            c += 1.0;
        }
        // step 2: the values, each aligned; their lengths don't reach the parent
        let mut value = Obj::default();
        for (name_hash, hashes) in &infos {
            let alignment = self.alignment(hashes, true)?;
            let current = data_offset % alignment;
            if truthy(current) {
                data_offset += alignment - current;
            }
            let mut sub = 0.0;
            let v = self.read(f, st, hashes, data_offset, Some(Field::default()), &mut sub)?;
            if sub < 1.0 {
                break;
            }
            let name = self
                .defs
                .field_names
                .get(name_hash)
                .map_or("undefined", String::as_str);
            value.set(name, v);
            data_offset += sub;
        }
        ret.set("value", V::Obj(value));
        Ok(())
    }

    /// `getTypeAlignment`: the largest alignment of a struct's fields (-Infinity for none).
    fn alignment(&self, hashes: &[u32], in_tag_map: bool) -> R<f64> {
        let t = self.ty(hashes.first())?;
        let Some(fields) = &t.fields else {
            return self.basic_alignment(t, hashes, in_tag_map);
        };
        let mut best = f64::NEG_INFINITY;
        for fd in fields {
            best = best.max(self.alignment(&fd.ty, false)?);
        }
        Ok(best)
    }

    fn basic_alignment(&self, t: &TypeDef, hashes: &[u32], in_tag_map: bool) -> R<f64> {
        Ok(match t.hash {
            DT_POLYMORPHIC_VARIABLEARRAY
            | DT_STRING_FORMULA
            | DT_VARIABLEARRAY
            | DT_TAGMAP
            | DT_CSTRING => {
                if in_tag_map {
                    4.0
                } else {
                    8.0
                }
            }
            DT_CHARARRAY => 1.0,
            // getTypeAlignment(typeHashes[1]) wraps the one hash, so the inner type's own subtype is lost
            DT_FIXEDARRAY | DT_OPTIONAL | DT_RANGE => match hashes.get(1) {
                Some(&h) => return self.alignment(&[h], false),
                None => return err("TypeError: unknown type undefined"),
            },
            DT_SNO_NAME => 4.0,
            DT_BINDABLEPROPERTY => 8.0,
            _ => t.size as f64,
        })
    }
}

fn int_or_bool<'d>(v: i64, as_bool: bool) -> V<'d> {
    if as_bool { V::Bool(v != 0) } else { V::Int(v) }
}

fn floats<'d>(f: &Buf<'_>, offset: f64, keys: &[&'d str]) -> R<V<'d>> {
    let mut o = Obj::default();
    for (i, k) in keys.iter().enumerate() {
        o.set(k, V::Num(f.f32(offset + 4.0 * i as f64)?));
    }
    Ok(V::Obj(o))
}

/// The rows of a GameBalanceDefinition, for GBID.json: `ptData[0].tEntries[].tHeader`.
fn collect_gb_entries(ret: &Obj<'_>, st: &mut FileState) {
    let Some(V::Arr(pt)) = ret.get("ptData") else {
        return;
    };
    let Some(V::Arr(entries)) = pt.first().and_then(|p| p.get("tEntries")) else {
        return;
    };
    if entries.is_empty() {
        return;
    }
    let group = match ret.get("eGameBalanceType") {
        Some(V::Int(g)) => *g,
        _ => return,
    };
    let mut rows = Vec::new();
    for e in entries {
        let Some(header) = e.get("tHeader") else {
            continue;
        };
        if let (Some(V::Int(hash)), Some(V::Str(name))) =
            (header.get("szNameGBIDHash"), header.get("szName"))
        {
            rows.push((*hash, name.clone()));
        }
    }
    st.gb.push((group, rows));
}
