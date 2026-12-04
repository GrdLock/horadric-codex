//! A small invented export written at test time and indexed into a temp folder, shared by the secret-hunting tool
//! tests (__synthetic__: every name and value here is made up).
#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use codex_core::index::{self, IndexRequest, Progress};
use codex_core::source::Source;
use codex_core::{registry, schema};
use rusqlite::Connection;
use serde_json::{Value, json};

/// (group id, group, extension). Ids are invented.
pub const GROUPS: &[(i64, &str, &str)] = &[
    (1, "Actor", "acr"),
    (4, "Conversation", "cnv"),
    (6, "Condition", "cnd"),
    (7, "Emote", "emo"),
    (9, "GameBalance", "gam"),
    (10, "Global", "glo"),
    (11, "Item", "itm"),
    (12, "LevelArea", "lvl"),
    (13, "MarkerSet", "mrk"),
    (14, "Power", "pow"),
    (15, "Quest", "qst"),
    (16, "Scene", "scn"),
    (17, "StringList", "stl"),
    (18, "Subzone", "sbz"),
    (19, "World", "wrl"),
    (20, "WorldState", "wst"),
    (21, "Season", "sea"),
    (22, "Texture", "tex"),
    (23, "wWiseSoundBank", "bnk"),
];

pub fn gid(group: &str) -> i64 {
    GROUPS
        .iter()
        .find(|g| g.1 == group)
        .unwrap_or_else(|| panic!("no group {group}"))
        .0
}

/// A DT_SNO reference.
pub fn sno(id: i64, group: &str, name: &str) -> Value {
    json!({"__raw__": id, "__group__": gid(group), "__type__": "DT_SNO", "groupName": group, "name": name,
           "__targetFileName__": format!("{group}/{name}")})
}

/// A DT_GBID reference.
pub fn gbid(hash: i64, gb_type: i64, name: &str) -> Value {
    json!({"__raw__": hash, "__type__": "DT_GBID", "group": gb_type, "name": name})
}

/// The ×33 GBID hash of a row name.
pub fn gbid_hash(name: &str) -> i64 {
    codex_core::hash::name_hash(name) as i64
}

pub struct Export {
    pub tmp: tempfile::TempDir,
    pub root: PathBuf,
}

impl Export {
    pub fn new() -> Export {
        Export::in_dir(tempfile::tempdir().unwrap(), "json")
    }

    /// An export in `<tmp>/<folder>`, so two builds can share one temp dir.
    pub fn in_dir(tmp: tempfile::TempDir, folder: &str) -> Export {
        let root = tmp.path().join(folder);
        std::fs::create_dir_all(&root).unwrap();
        let mut info: serde_json::Map<String, Value> = GROUPS
            .iter()
            .map(|(id, g, e)| (id.to_string(), json!([g, e])))
            .collect();
        info.insert("__synthetic__".into(), json!(true));
        std::fs::write(
            root.join("snoFileInfo.json"),
            Value::Object(info).to_string(),
        )
        .unwrap();
        Export { tmp, root }
    }

    /// Writes `<group>/<name>` with SNO `id` and the body's fields. StringLists go under enUS_Text.
    pub fn write(&self, group: &str, name: &str, id: i64, body: Value) -> &Self {
        let ext = GROUPS.iter().find(|g| g.1 == group).unwrap().2;
        let section = if group == "StringList" {
            "enUS_Text"
        } else {
            "base"
        };
        let dir = self.root.join(section).join("meta").join(group);
        std::fs::create_dir_all(&dir).unwrap();
        let mut doc = json!({
            "__fileName__": format!("{section}/meta/{group}/{name}.{ext}"),
            "__snoID__": id,
            "__type__": format!("{group}Definition"),
            "__typeHash__": 1,
            "__synthetic__": true,
        });
        doc.as_object_mut()
            .unwrap()
            .extend(body.as_object().unwrap().clone());
        std::fs::write(
            dir.join(format!("{name}.{ext}.json")),
            serde_json::to_vec_pretty(&doc).unwrap(),
        )
        .unwrap();
        self
    }

    /// A GameBalance table of rows: (row name, fields).
    pub fn table(&self, name: &str, id: i64, gb_type: i64, rows: &[(&str, Value)]) -> &Self {
        let entries: Vec<Value> = rows
            .iter()
            .map(|(row, fields)| {
                let mut e = json!({"tHeader": {"__type__": "GBIDHeader", "szName": row, "gbid": null,
                                               "szNameGBIDHash": gbid_hash(row)}});
                e.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
                e
            })
            .collect();
        self.write(
            "GameBalance",
            name,
            id,
            json!({"eGameBalanceType": gb_type, "ptData": [{"tEntries": entries}]}),
        )
    }

    /// A string list of (label, text) rows.
    pub fn strings(&self, name: &str, id: i64, rows: &[(&str, &str)]) -> &Self {
        let rows: Vec<Value> = rows
            .iter()
            .map(|(l, t)| {
                json!({"__type__": "StringTableEntry", "szLabel": l, "szText": t,
                                 "hLabel": codex_core::hash::name_hash(l) as i64})
            })
            .collect();
        self.write("StringList", name, id, json!({"arStrings": rows}))
    }

    /// Indexes the export as build `id` under `<tmp>/builds`, returning the read connection and its source.
    pub fn index(&self, id: &str, label: &str) -> (Connection, Source) {
        let db = self
            .tmp
            .path()
            .join("builds")
            .join(id)
            .join(registry::DB_FILE);
        index::run(
            &IndexRequest {
                db_path: &db,
                folder: &self.root,
                label,
                threads: Some(2),
                floats: false,
            },
            &AtomicBool::new(false),
            &|_: &Progress| {},
        )
        .unwrap();
        (schema::open_read(&db).unwrap(), Source::folder(&self.root))
    }

    pub fn path(&self) -> &Path {
        &self.root
    }
}
