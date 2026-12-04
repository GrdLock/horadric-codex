//! Designer variables: every row of every `*DesignerVariables` GameBalance table, with its scope, type, storage and
//! reset fields, the files that read it (by GBID), and flags: nothing reads it, a reset value few other variables
//! use, new or changed since an older build.
//!
//! The index keeps row names and GBIDs only (`gb_row`); the fields are read from the few table files on demand.

use std::collections::{BTreeMap, HashMap};

use anyhow::Result;
use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::Value;

use crate::enums::EnumTable;
use crate::search::{BRIEF_COLS, FileBrief, brief};
use crate::source::Source;

/// The fields shown as columns, in order. Every other plain-number field is kept in `other`.
pub const COLUMNS: &[&str] = &[
    "eScope",
    "eType",
    "ePlayerStorage",
    "eGameReset",
    "ePlayerReset",
    "nResetDuration",
    "nResetInterval",
    "nDefaultValue",
];

/// The reset fields checked for rare values.
pub const RESET_FIELDS: &[&str] = &["nResetDuration", "nResetInterval"];

/// A reset value is rare when at most this many variables use it, and they are under 5 % of the variables that set
/// the field at all.
pub const RARE_MAX: usize = 2;

/// Readers listed per row (all are counted).
const READERS_LISTED: usize = 5;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldValue {
    pub field: String,
    pub value: i64,
    /// The app's name for the number, when it has one.
    pub name: Option<String>,
    /// The name is a guess (shown with "?").
    pub uncertain: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum VarFlag {
    /// No file reads it by GBID.
    Unread,
    /// `field` holds a value at most `RARE_MAX` variables use (`count` of them, this one included).
    RareReset {
        field: String,
        value: i64,
        count: usize,
    },
    /// Not in the older build.
    New,
    /// Fields whose value differs from the older build: (field, old, new).
    Changed {
        fields: Vec<(String, String, String)>,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VariableRow {
    pub name: String,
    pub gbid: i64,
    pub gb_type: i64,
    pub table: FileBrief,
    /// The column fields the row has, in `COLUMNS` order.
    pub fields: Vec<FieldValue>,
    /// Files named by the row's reset fields (`snoResetSubzone`, `snoResetQuest`): (field, name).
    pub reset_refs: Vec<(String, String)>,
    pub readers: usize,
    /// The first readers, by group and name.
    pub reader_files: Vec<FileBrief>,
    pub flags: Vec<VarFlag>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VariablesReport {
    pub tables: Vec<FileBrief>,
    pub rows: Vec<VariableRow>,
    /// Rows the older build had that this one doesn't: (table, row).
    pub removed: Vec<(String, String)>,
    /// The older build compared with, when one was given.
    pub vs: bool,
    pub elapsed_ms: u64,
}

/// One row as read from its table: name, gbid, plain-number fields and reference names.
#[derive(Debug, Clone, Default)]
struct RawRow {
    name: String,
    gbid: i64,
    numbers: BTreeMap<String, i64>,
    refs: BTreeMap<String, String>,
}

fn tables(conn: &Connection) -> Result<Vec<(FileBrief, String)>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {BRIEF_COLS}, f.relpath FROM file f JOIN grp g ON g.id = f.grp
         WHERE g.name = 'GameBalance' AND f.name LIKE '%DesignerVariables' ORDER BY f.name COLLATE NOCASE"
    ))?;
    let rows = stmt.query_map([], |r| Ok((brief(r, 0)?, r.get::<_, String>(5)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn read_rows(src: &Source, relpath: &str) -> Result<Vec<RawRow>> {
    let v: Value = serde_json::from_slice(&src.read(relpath)?)?;
    let mut out = Vec::new();
    let Some(data) = v.get("ptData").and_then(Value::as_array) else {
        return Ok(out);
    };
    for block in data {
        let Some(entries) = block.get("tEntries").and_then(Value::as_array) else {
            continue;
        };
        for e in entries {
            let Some(m) = e.as_object() else { continue };
            let Some(h) = m.get("tHeader") else { continue };
            let mut row = RawRow {
                name: h
                    .get("szName")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                gbid: h.get("szNameGBIDHash").and_then(Value::as_i64).unwrap_or(0),
                ..Default::default()
            };
            for (k, val) in m {
                if k.starts_with("__") || k == "tHeader" {
                    continue;
                }
                if let Some(n) = val.as_i64() {
                    row.numbers.insert(k.clone(), n);
                } else if let Some(name) = val.get("name").and_then(Value::as_str) {
                    row.refs.insert(k.clone(), name.to_owned());
                }
            }
            out.push(row);
        }
    }
    Ok(out)
}

/// Every table's rows, keyed by (table name, row name).
fn all_rows(conn: &Connection, src: &Source) -> Result<Vec<(FileBrief, Vec<RawRow>)>> {
    let mut out = Vec::new();
    for (t, rel) in tables(conn)? {
        let rows = read_rows(src, &rel).unwrap_or_else(|e| {
            log::warn!(target: "index", "could not read {rel}: {e}");
            Vec::new()
        });
        out.push((t, rows));
    }
    Ok(out)
}

/// gbid -> (gb type, reader count, the first readers).
type Readers = HashMap<i64, (i64, usize, Vec<FileBrief>)>;

/// (gbid, gb type) -> reader count and the first readers.
fn readers(
    conn: &Connection,
    table_ids: &[i64],
) -> Result<Readers> {
    let ids = serde_json::to_string(table_ids)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT b.gbid, b.gb_type, {BRIEF_COLS}
         FROM gb_row b JOIN gbid_ref r ON r.gbid = b.gbid AND r.gb_type = b.gb_type
         JOIN file f ON f.id = r.src JOIN grp g ON g.id = f.grp
         WHERE b.file IN (SELECT value FROM json_each(?1))
         GROUP BY b.gbid, r.src ORDER BY g.name, f.name COLLATE NOCASE"
    ))?;
    let mut out: HashMap<i64, (i64, usize, Vec<FileBrief>)> = HashMap::new();
    let mut rows = stmt.query(params![ids])?;
    while let Some(r) = rows.next()? {
        let gbid: i64 = r.get(0)?;
        let e = out.entry(gbid).or_insert((r.get(1)?, 0, Vec::new()));
        e.1 += 1;
        if e.2.len() < READERS_LISTED {
            e.2.push(brief(r, 2)?);
        }
    }
    Ok(out)
}

fn gb_types(conn: &Connection, table_ids: &[i64]) -> Result<HashMap<i64, i64>> {
    let ids = serde_json::to_string(table_ids)?;
    let mut stmt = conn.prepare(
        "SELECT gbid, gb_type FROM gb_row WHERE file IN (SELECT value FROM json_each(?1))",
    )?;
    let rows = stmt.query_map(params![ids], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn shown(v: &RawRow, field: &str) -> String {
    if let Some(n) = v.numbers.get(field) {
        n.to_string()
    } else if let Some(s) = v.refs.get(field) {
        s.clone()
    } else {
        "—".into()
    }
}

/// The report over one build, compared with `older` (its index and files) when given.
pub fn report(
    conn: &Connection,
    src: &Source,
    enums: &EnumTable,
    older: Option<(&Connection, &Source)>,
) -> Result<VariablesReport> {
    let started = std::time::Instant::now();
    let tables_rows = all_rows(conn, src)?;
    let table_ids: Vec<i64> = tables_rows.iter().map(|(t, _)| t.id).collect();
    let readers = readers(conn, &table_ids)?;
    let types = gb_types(conn, &table_ids)?;

    // How many variables use each reset value.
    let mut uses: HashMap<(&str, i64), usize> = HashMap::new();
    let mut set: HashMap<&str, usize> = HashMap::new();
    for (_, rows) in &tables_rows {
        for r in rows {
            for f in RESET_FIELDS {
                if let Some(&v) = r.numbers.get(*f)
                    && v != 0
                {
                    *uses.entry((f, v)).or_default() += 1;
                    *set.entry(f).or_default() += 1;
                }
            }
        }
    }

    let old: Option<HashMap<(String, String), RawRow>> = match older {
        Some((oc, os)) => Some(
            all_rows(oc, os)?
                .into_iter()
                .flat_map(|(t, rows)| {
                    rows.into_iter()
                        .map(move |r| ((t.name.clone(), r.name.clone()), r))
                })
                .collect(),
        ),
        None => None,
    };

    let mut out = Vec::new();
    let mut seen: std::collections::HashSet<(String, String)> = Default::default();
    for (table, rows) in &tables_rows {
        for r in rows {
            seen.insert((table.name.clone(), r.name.clone()));
            let fields = COLUMNS
                .iter()
                .filter_map(|f| {
                    let v = *r.numbers.get(*f)?;
                    let name = enums.get(f, v);
                    Some(FieldValue {
                        field: (*f).to_owned(),
                        value: v,
                        uncertain: name.is_none_or(|n| n.uncertain()),
                        name: name.map(|n| n.name.clone()),
                    })
                })
                .collect();
            let (count, files) = readers
                .get(&r.gbid)
                .map(|(_, n, f)| (*n, f.clone()))
                .unwrap_or_default();
            let mut flags = Vec::new();
            if count == 0 {
                flags.push(VarFlag::Unread);
            }
            for f in RESET_FIELDS {
                if let Some(&v) = r.numbers.get(*f)
                    && v != 0
                {
                    let n = uses.get(&(*f, v)).copied().unwrap_or(0);
                    if n <= RARE_MAX && n * 20 < set.get(*f).copied().unwrap_or(0) {
                        flags.push(VarFlag::RareReset {
                            field: (*f).to_owned(),
                            value: v,
                            count: n,
                        });
                    }
                }
            }
            if let Some(old) = &old {
                match old.get(&(table.name.clone(), r.name.clone())) {
                    None => flags.push(VarFlag::New),
                    Some(o) => {
                        let mut keys: Vec<&String> =
                            r.numbers.keys().chain(r.refs.keys()).collect();
                        keys.extend(o.numbers.keys().chain(o.refs.keys()));
                        keys.sort();
                        keys.dedup();
                        let changed: Vec<(String, String, String)> = keys
                            .into_iter()
                            .filter_map(|k| {
                                let (a, b) = (shown(o, k), shown(r, k));
                                (a != b).then(|| (k.clone(), a, b))
                            })
                            .collect();
                        if !changed.is_empty() {
                            flags.push(VarFlag::Changed { fields: changed });
                        }
                    }
                }
            }
            out.push(VariableRow {
                name: r.name.clone(),
                gbid: r.gbid,
                gb_type: types.get(&r.gbid).copied().unwrap_or(-1),
                table: table.clone(),
                fields,
                reset_refs: r
                    .refs
                    .iter()
                    .filter(|(k, _)| k.contains("Reset"))
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect(),
                readers: count,
                reader_files: files,
                flags,
            });
        }
    }
    let mut removed: Vec<(String, String)> = old
        .as_ref()
        .map(|o| o.keys().filter(|k| !seen.contains(*k)).cloned().collect())
        .unwrap_or_default();
    removed.sort();
    Ok(VariablesReport {
        tables: tables_rows.into_iter().map(|(t, _)| t).collect(),
        rows: out,
        removed,
        vs: older.is_some(),
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

impl VarFlag {
    /// unread / rare / new / changed.
    pub fn key(&self) -> &'static str {
        match self {
            VarFlag::Unread => "unread",
            VarFlag::RareReset { .. } => "rare",
            VarFlag::New => "new",
            VarFlag::Changed { .. } => "changed",
        }
    }
}

/// Keeps the rows whose name or table contains `text` (any case) and that carry `flag` (unread, rare, new, changed).
pub fn filter(r: &mut VariablesReport, text: Option<&str>, flag: Option<&str>) {
    let text = text.map(str::to_lowercase).filter(|t| !t.is_empty());
    r.rows.retain(|row| {
        text.as_ref().is_none_or(|t| {
            row.name.to_lowercase().contains(t.as_str())
                || row.table.name.to_lowercase().contains(t.as_str())
        }) && flag.is_none_or(|f| row.flags.iter().any(|x| x.key() == f))
    });
}
