//! Header badges and the speech link over a small invented export written at test time
//! (__synthetic__: every name and value here is made up).

use std::path::Path;
use std::sync::atomic::AtomicBool;

use codex_core::badges::badges;
use codex_core::index::{self, IndexRequest, Progress};
use codex_core::source::Source;
use codex_core::{registry, schema};
use rusqlite::Connection;
use serde_json::{Value, json};

const GROUPS: &[(i64, &str, &str)] = &[
    (12, "Conversation", "cnv"),
    (71, "wWiseSoundBank", "bnk"),
    (73, "Item", "itm"),
    (137, "Season", "sea"),
];

fn sno(id: i64, group: &str, name: &str) -> Value {
    let gid = GROUPS.iter().find(|g| g.1 == group).unwrap().0;
    json!({"__raw__": id, "__group__": gid, "__type__": "DT_SNO", "groupName": group, "name": name})
}

fn write(root: &Path, group: &str, name: &str, id: i64, body: Value) {
    let ext = GROUPS.iter().find(|g| g.1 == group).unwrap().2;
    let dir = root.join("base").join("meta").join(group);
    std::fs::create_dir_all(&dir).unwrap();
    let mut doc = json!({
        "__fileName__": format!("base/meta/{group}/{name}.{ext}"),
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
}

fn export() -> (tempfile::TempDir, std::path::PathBuf, Connection) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("json");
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

    write(&root, "Season", "Season 99", 9101, json!({}));
    write(
        &root,
        "Item",
        "Test_Season_Potion",
        9102,
        json!({"bSeasonItem": 1, "tRequirementsToBeActive": {"arSeasons": [sno(9101, "Season", "Season 99")]}}),
    );
    write(
        &root,
        "Item",
        "PTR_CheatVendor_Test",
        9103,
        json!({"bSeasonItem": 0}),
    );
    write(&root, "Conversation", "Test_Talk_01", 9104, json!({}));
    write(&root, "wWiseSoundBank", "Test_Talk_01", 9105, json!({}));

    let db = tmp.path().join("synthetic-badges").join(registry::DB_FILE);
    index::run(
        &IndexRequest {
            db_path: &db,
            folder: &root,
            label: "Synthetic badges",
            threads: Some(2),
            floats: false,
        },
        &AtomicBool::new(false),
        &|_: &Progress| {},
    )
    .unwrap();
    let conn = schema::open_read(&db).unwrap();
    (tmp, root, conn)
}

#[test]
fn badges_say_what_they_read() {
    let (_tmp, root, conn) = export();
    let src = Source::folder(&root);
    let labels = |sno: i64| -> Vec<String> {
        badges(&conn, &src, sno)
            .unwrap()
            .badges
            .into_iter()
            .map(|b| b.label)
            .collect()
    };
    assert_eq!(labels(9102), ["Season 99", "Seasonal item", "Unreferenced"]);
    assert_eq!(labels(9103), ["PTR / cheat", "Unreferenced"]);

    let talk = badges(&conn, &src, 9104).unwrap();
    assert!(talk.badges.iter().any(|b| b.label == "Voiced"));
    assert_eq!(talk.speech.and_then(|t| t.sno), Some(9105));
    // the bank points back and isn't called unreferenced (banks are reached by name)
    let bank = badges(&conn, &src, 9105).unwrap();
    assert_eq!(bank.speech.and_then(|t| t.sno), Some(9104));
    assert!(bank.badges.is_empty(), "{:?}", bank.badges);
}
