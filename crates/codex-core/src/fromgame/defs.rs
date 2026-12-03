//! What parse.js reads from the d4data repository: the type definitions, the attribute list, the SNO group tables and
//! the GBID names of earlier runs. All of it comes from the user's d4data folder (read only) and must match the patch.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde_json::Value;

use super::js;

pub const DT_NULL: u32 = 1_028_442_418;
pub const DT_CSTRING: u32 = 3_846_829_457;
pub const DT_VARIABLEARRAY: u32 = 3_244_749_660;
pub const DT_TAGMAP: u32 = 3_493_213_809;
pub const DT_POLYMORPHIC_VARIABLEARRAY: u32 = 1_683_664_497;
pub const DT_RANGE: u32 = 3_877_855_748;
pub const DT_CHARARRAY: u32 = 2_175_310_548;
pub const DT_STRING_FORMULA: u32 = 2_450_313_795;
pub const DT_FIXEDARRAY: u32 = 2_388_214_534;
pub const DT_OPTIONAL: u32 = 3_121_633_597;
pub const DT_SNO_NAME: u32 = 3_339_108_615;
pub const DT_BINDABLEPROPERTY: u32 = 322_094_989;
pub const POLYMORPHIC_BASE: u32 = 0x5d4b_ac71;

/// The basic types parse.js knows how to read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Basic {
    Byte,
    Word,
    Enum,
    Int,
    Float,
    Optional,
    Sno,
    SnoName,
    Gbid,
    StartlocName,
    Uint,
    AcdNetworkName,
    SharedServerDataId,
    Int64,
    LongEnum,
    Range,
    FixedArray,
    TagMap,
    VariableArray,
    PolymorphicVariableArray,
    StringFormula,
    CString,
    CharArray,
    RgbaColor,
    RgbaColorValue,
    Bcvec2i,
    Vector2d,
    Vector3d,
    Vector4d,
    BindableProperty,
}

impl Basic {
    fn from_name(name: &str) -> Option<Self> {
        Some(match name {
            "DT_BYTE" => Basic::Byte,
            "DT_WORD" => Basic::Word,
            "DT_ENUM" => Basic::Enum,
            "DT_INT" => Basic::Int,
            "DT_FLOAT" => Basic::Float,
            "DT_OPTIONAL" => Basic::Optional,
            "DT_SNO" => Basic::Sno,
            "DT_SNO_NAME" => Basic::SnoName,
            "DT_GBID" => Basic::Gbid,
            "DT_STARTLOC_NAME" => Basic::StartlocName,
            "DT_UINT" => Basic::Uint,
            "DT_ACD_NETWORK_NAME" => Basic::AcdNetworkName,
            "DT_SHARED_SERVER_DATA_ID" => Basic::SharedServerDataId,
            "DT_INT64" => Basic::Int64,
            "DT_LONGENUM" => Basic::LongEnum,
            "DT_RANGE" => Basic::Range,
            "DT_FIXEDARRAY" => Basic::FixedArray,
            "DT_TAGMAP" => Basic::TagMap,
            "DT_VARIABLEARRAY" => Basic::VariableArray,
            "DT_POLYMORPHIC_VARIABLEARRAY" => Basic::PolymorphicVariableArray,
            "DT_STRING_FORMULA" => Basic::StringFormula,
            "DT_CSTRING" => Basic::CString,
            "DT_CHARARRAY" => Basic::CharArray,
            "DT_RGBACOLOR" => Basic::RgbaColor,
            "DT_RGBACOLORVALUE" => Basic::RgbaColorValue,
            "DT_BCVEC2I" => Basic::Bcvec2i,
            "DT_VECTOR2D" => Basic::Vector2d,
            "DT_VECTOR3D" => Basic::Vector3d,
            "DT_VECTOR4D" => Basic::Vector4d,
            "DT_BINDABLEPROPERTY" => Basic::BindableProperty,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Complex,
    Basic(Basic),
    /// A basic type parse.js has no reader for ("Unhandled type").
    Unhandled,
}

#[derive(Debug)]
pub struct FieldDef {
    pub name: String,
    pub hash: u32,
    pub ty: Vec<u32>,
    pub offset: i64,
    pub flags: i64,
    pub array_length: i64,
    pub serialized_bit_count: i64,
    pub group: i64,
}

#[derive(Debug)]
pub struct TypeDef {
    pub name: String,
    pub hash: u32,
    pub kind: Kind,
    pub size: i64,
    pub flags: i64,
    /// `None` when the definition has no field list (basic types).
    pub fields: Option<Vec<FieldDef>>,
    pub format_hash: u32,
    pub sno_group: Option<i64>,
}

/// The d4data folder the definitions come from: the repository's top folder (with `definitions.json`,
/// `attributeList.json` and `json/snoGroups.json`, `json/snoFileInfo.json`).
#[derive(Debug, Clone)]
pub struct Sources {
    pub root: PathBuf,
    /// `buildVersion.txt` of that folder: the patch the definitions were made for.
    pub version: Option<String>,
}

impl Sources {
    pub fn definitions(&self) -> PathBuf {
        self.root.join("definitions.json")
    }
    pub fn attribute_list(&self) -> PathBuf {
        self.root.join("attributeList.json")
    }
    pub fn json(&self, name: &str) -> PathBuf {
        self.root.join("json").join(name)
    }
}

/// Finds the definition files in a d4data folder (or its `json` folder).
pub fn find_sources(dir: &Path) -> Result<Sources> {
    let root = [dir, dir.parent().unwrap_or(dir)]
        .into_iter()
        .find(|d| d.join("definitions.json").is_file())
        .with_context(|| {
            format!(
                "{} has no definitions.json. Pick your d4data folder (the one with definitions.json and the json folder).",
                dir.display()
            )
        })?
        .to_path_buf();
    let sources = Sources {
        version: std::fs::read_to_string(root.join("buildVersion.txt"))
            .ok()
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty()),
        root,
    };
    for need in [
        sources.attribute_list(),
        sources.json("snoGroups.json"),
        sources.json("snoFileInfo.json"),
    ] {
        if !need.is_file() {
            bail!(
                "{} is missing; the d4data folder looks incomplete",
                need.display()
            );
        }
    }
    Ok(sources)
}

pub struct Defs {
    pub types: HashMap<u32, TypeDef>,
    /// Field hash → name, for tag maps (the last definition wins, in ascending type-hash order).
    pub field_names: HashMap<u32, String>,
    /// eAttrib → name (attributeList.json, then the build's own DataAttributes table).
    pub attributes: HashMap<i64, String>,
    pub sno_groups: HashMap<i64, String>,
    /// Group → (folder name, file extension).
    pub sno_file_info: HashMap<i64, (String, String)>,
    /// Format hash → type hash, from the definitions.
    pub type_for_format: HashMap<u32, u32>,
    /// SNO group → its definition's type hash.
    pub type_for_group: HashMap<i64, u32>,
}

fn int(v: &Value, key: &str) -> i64 {
    v.get(key).and_then(Value::as_i64).unwrap_or(0)
}

fn read_json(path: &Path) -> Result<Value> {
    let text = std::fs::read(path).with_context(|| format!("reading {}", path.display()))?;
    serde_json::from_slice(&text).with_context(|| format!("{} isn't valid JSON", path.display()))
}

impl Defs {
    pub fn load(sources: &Sources) -> Result<Defs> {
        let raw = read_json(&sources.definitions())?;
        let raw = raw
            .as_object()
            .context("definitions.json isn't an object of types")?;
        let mut types = HashMap::with_capacity(raw.len());
        for v in raw.values() {
            let name = v
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let hash = int(v, "hash") as u32;
            let kind = match v.get("type").and_then(Value::as_str) {
                Some("complex") => Kind::Complex,
                Some("basic") => Basic::from_name(&name).map_or(Kind::Unhandled, Kind::Basic),
                _ => Kind::Unhandled,
            };
            let fields = v.get("fields").and_then(Value::as_array).map(|list| {
                list.iter()
                    .map(|f| FieldDef {
                        name: f
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned(),
                        hash: int(f, "hash") as u32,
                        ty: f
                            .get("type")
                            .and_then(Value::as_array)
                            .map(|t| {
                                t.iter()
                                    .filter_map(Value::as_u64)
                                    .map(|h| h as u32)
                                    .collect()
                            })
                            .unwrap_or_default(),
                        offset: int(f, "offset"),
                        flags: int(f, "flags"),
                        array_length: int(f, "arrayLength"),
                        serialized_bit_count: int(f, "serializedBitCount"),
                        group: int(f, "group"),
                    })
                    .collect()
            });
            types.insert(
                hash,
                TypeDef {
                    name,
                    hash,
                    kind,
                    size: int(v, "size"),
                    flags: int(v, "flags"),
                    fields,
                    format_hash: int(v, "dwFormatHash") as u32,
                    sno_group: v.get("snoGroup").and_then(Value::as_i64),
                },
            );
        }

        // JavaScript walks the definitions object in ascending key order (the keys are type hashes)
        let mut order: Vec<u32> = types.keys().copied().collect();
        order.sort_unstable();
        let mut field_names = HashMap::new();
        let mut type_for_format = HashMap::new();
        let mut type_for_group = HashMap::new();
        for h in &order {
            let t = &types[h];
            for f in t.fields.iter().flatten() {
                field_names.insert(f.hash, f.name.clone());
            }
            if t.format_hash != 0 {
                type_for_format.insert(t.format_hash, *h);
                if let Some(g) = t.sno_group {
                    type_for_group.insert(g, *h);
                }
            }
        }

        let mut attributes = HashMap::new();
        let list = read_json(&sources.attribute_list())?;
        let items: Vec<&Value> = match &list {
            Value::Array(a) => a.iter().collect(),
            Value::Object(o) => o.values().collect(),
            _ => Vec::new(),
        };
        for a in items {
            if let (Some(id), Some(name)) = (
                a.get("eAttrib").and_then(Value::as_i64),
                a.get("name").and_then(Value::as_str),
            ) {
                attributes.insert(id, name.to_owned());
            }
        }

        let sno_groups = read_json(&sources.json("snoGroups.json"))?
            .as_object()
            .map(|o| {
                o.iter()
                    .filter_map(|(k, v)| Some((k.parse().ok()?, v.as_str()?.to_owned())))
                    .collect()
            })
            .unwrap_or_default();
        let sno_file_info = read_json(&sources.json("snoFileInfo.json"))?
            .as_object()
            .map(|o| {
                o.iter()
                    .filter_map(|(k, v)| {
                        let pair = v.as_array()?;
                        Some((
                            k.parse().ok()?,
                            (
                                pair.first()?.as_str()?.to_owned(),
                                pair.get(1).and_then(Value::as_str).unwrap_or("").to_owned(),
                            ),
                        ))
                    })
                    .collect()
            })
            .unwrap_or_default();

        Ok(Defs {
            types,
            field_names,
            attributes,
            sno_groups,
            sno_file_info,
            type_for_format,
            type_for_group,
        })
    }

    /// parse.js's fallback when no definition carries a format hash: `<Group>Definition` by name.
    pub fn auto_map(&mut self, format_hashes: &HashMap<i64, u32>) {
        if !self.type_for_format.is_empty() {
            return;
        }
        let mut groups: Vec<_> = self.sno_file_info.iter().collect();
        groups.sort_by_key(|(g, _)| **g);
        let mut found = Vec::new();
        for (g, (name, _)) in groups {
            let Some(&fh) = format_hashes.get(g).filter(|h| **h != 0) else {
                continue;
            };
            let type_name = match g {
                6 => "AnimationDefinition".to_owned(),
                7 => "Animation2DDefinition".to_owned(),
                46 => "UIDialogDefinition".to_owned(),
                150 => "UIModalDefinition".to_owned(),
                _ => format!("{name}Definition"),
            };
            let th = type_hash(&type_name);
            if self.types.contains_key(&th) {
                found.push((fh, th));
            }
        }
        self.type_for_format.extend(found);
    }

    /// When the definitions don't know a group's format hash (they were made for another build of the same
    /// patch), use the group's own definition, as the user's own extraction did for 3.3.0. Returns the groups.
    pub fn map_unknown_formats(&mut self, format_hashes: &HashMap<i64, u32>) -> Vec<i64> {
        let mut groups: Vec<i64> = format_hashes.keys().copied().collect();
        groups.sort_unstable();
        let mut mapped = Vec::new();
        for g in groups {
            let fh = format_hashes[&g];
            if fh != 0
                && !self.type_for_format.contains_key(&fh)
                && let Some(&th) = self.type_for_group.get(&g)
            {
                self.type_for_format.insert(fh, th);
                mapped.push(g);
            }
        }
        mapped
    }
}

/// d4data's type hash: `h = h * 33 + c` over the name's UTF-16 code units (not lowercased).
pub fn type_hash(name: &str) -> u32 {
    name.encode_utf16()
        .fold(0u32, |h, c| h.wrapping_mul(33).wrapping_add(u32::from(c)))
}

/// GBID names from earlier runs (`json/GBID.json`) plus what this build's tables add: game balance type → GBID →
/// names, each level in insertion order.
/// One game balance type: its GBIDs in insertion order, each with its names.
pub type GbidGroup = (i64, Vec<(i64, Vec<String>)>);

#[derive(Debug, Default)]
pub struct Gbid {
    pub groups: Vec<GbidGroup>,
    index: HashMap<(i64, i64), (usize, usize)>,
    group_index: HashMap<i64, usize>,
}

impl Gbid {
    pub fn load(path: &Path) -> Result<Gbid> {
        let mut g = Gbid::default();
        if !path.is_file() {
            return Ok(g);
        }
        let v = read_json(path)?;
        for (gk, inner) in v.as_object().into_iter().flatten() {
            let Ok(group) = gk.parse::<i64>() else {
                continue;
            };
            for (k, names) in inner.as_object().into_iter().flatten() {
                let Ok(id) = k.parse::<i64>() else { continue };
                for n in names.as_array().into_iter().flatten() {
                    if let Some(n) = n.as_str() {
                        g.add(group, id, n);
                    }
                }
            }
        }
        Ok(g)
    }

    /// `gbid[type] = gbid[type] || {}`: a table with rows gets its entry even when no row has a hash.
    pub fn ensure_group(&mut self, group: i64) -> usize {
        *self.group_index.entry(group).or_insert_with(|| {
            self.groups.push((group, Vec::new()));
            self.groups.len() - 1
        })
    }

    pub fn add(&mut self, group: i64, id: i64, name: &str) {
        let gi = self.ensure_group(group);
        let list = &mut self.groups[gi].1;
        let (_, ii) = *self.index.entry((group, id)).or_insert_with(|| {
            list.push((id, Vec::new()));
            (gi, list.len() - 1)
        });
        let names = &mut self.groups[gi].1[ii].1;
        if !names.iter().any(|n| n == name) {
            names.push(name.to_owned());
        }
    }

    /// The first name recorded for a GBID.
    pub fn name(&self, group: i64, id: i64) -> Option<&str> {
        let &(gi, ii) = self.index.get(&(group, id))?;
        self.groups[gi].1[ii].1.first().map(String::as_str)
    }

    /// `JSON.stringify(gbid, null, ' ')`.
    pub fn to_json(&self) -> Vec<u8> {
        let mut out = serde_json::Map::new();
        let order = js::key_order(self.groups.iter().map(|(g, _)| *g));
        for g in order {
            let gi = self.group_index[&g];
            let list = &self.groups[gi].1;
            let pos: HashMap<i64, usize> =
                list.iter().enumerate().map(|(i, (k, _))| (*k, i)).collect();
            let mut inner = serde_json::Map::new();
            for id in js::key_order(list.iter().map(|(k, _)| *k)) {
                let names = &list[pos[&id]].1;
                inner.insert(id.to_string(), Value::from(names.clone()));
            }
            out.insert(g.to_string(), Value::Object(inner));
        }
        super::pretty(&Value::Object(out))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gbid_order_and_first_names() {
        let mut g = Gbid::default();
        g.add(5, 30, "b");
        g.add(5, 10, "a");
        g.add(5, 30, "c");
        g.add(5, 30, "b");
        g.add(-1, 7, "x");
        g.add(2, 4_294_967_295, "big");
        g.add(2, 1, "one");
        assert_eq!(g.name(5, 30), Some("b"));
        assert_eq!(g.name(5, 99), None);
        let text = String::from_utf8(g.to_json()).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["2", "5", "-1"]);
        let inner: Vec<&String> = v["2"].as_object().unwrap().keys().collect();
        assert_eq!(inner, ["1", "4294967295"]);
        assert_eq!(v["5"]["30"], serde_json::json!(["b", "c"]));
        assert_eq!(type_hash("A"), 65);
    }
}
