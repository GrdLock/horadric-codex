//! The trigger census over two small invented exports written at test time (__synthetic__: every name and value
//! here is made up).

use std::path::Path;
use std::sync::atomic::AtomicBool;

use codex_core::enums::EnumTable;
use codex_core::index::{self, IndexRequest, Progress};
use codex_core::source::Source;
use codex_core::triggers::{TriggerQuery, census};
use codex_core::{registry, schema};
use serde_json::{Value, json};

fn message(text: &str) -> Value {
    json!({"__type__": "ScriptMessageMapFilter", "pMessageFilter": [
        {"__type__": "ScriptEventParamString", "dwType": 1, "eParamType": 6, "dwStringHash": 0, "szString": text}
    ]})
}

fn callback(uid: i64, event: i64, filters: Vec<Value>) -> Value {
    json!({"dwUID": uid, "nNeeded": 1, "snoWorld": null, "tScriptMessageMap": {
        "__type__": "ScriptMessageMap", "__typeHash__": 7, "eEventType": event, "snoCondition": null,
        "arEventFilters": filters}})
}

fn quest(root: &Path, name: &str, id: i64, phases: Value) {
    let dir = root.join("base").join("meta").join("Quest");
    std::fs::create_dir_all(&dir).unwrap();
    let doc = json!({
        "__fileName__": format!("base/meta/Quest/{name}.qst"),
        "__snoID__": id,
        "__type__": "QuestDefinition",
        "__typeHash__": 1,
        "__synthetic__": true,
        "arQuestPhases": phases,
    });
    std::fs::write(
        dir.join(format!("{name}.qst.json")),
        serde_json::to_vec_pretty(&doc).unwrap(),
    )
    .unwrap();
}

fn build(builds: &Path, tmp: &Path, label: &str, quests: &[(&str, i64, Value)]) -> String {
    let root = tmp.join(label.replace(' ', "_")).join("json");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(
        root.join("snoFileInfo.json"),
        json!({"31": ["Quest", "qst"], "__synthetic__": true}).to_string(),
    )
    .unwrap();
    for (name, id, phases) in quests {
        quest(&root, name, *id, phases.clone());
    }
    let id = registry::new_id(builds, label);
    index::run(
        &IndexRequest {
            db_path: &registry::db_path(builds, &id),
            folder: &root,
            label,
            threads: Some(2),
            floats: false,
        },
        &AtomicBool::new(false),
        &|_: &Progress| {},
    )
    .unwrap();
    id
}

#[test]
fn lists_callbacks_and_what_changed() {
    let tmp = tempfile::tempdir().unwrap();
    let builds = tmp.path().join("builds");
    std::fs::create_dir_all(&builds).unwrap();
    let old = build(
        &builds,
        tmp.path(),
        "1.1 test",
        &[(
            "Test_Secret_Quest",
            9200,
            json!([{"dwUID": 0, "eType": 0, "arCallbackSets": [{"dwUID": 1, "arCallbacks": [
                callback(2, 36, vec![message("TEST_SECRET_KILL")]),
                callback(3, 36, vec![message("TEST_OLD_NAME")]),
                callback(5, 32, vec![]),
            ]}]}]),
        )],
    );
    let new = build(
        &builds,
        tmp.path(),
        "1.2 test",
        &[
            (
                "Test_Secret_Quest",
                9200,
                json!([
                    {"dwUID": 0, "eType": 0, "arCallbackSets": [{"dwUID": 1, "arCallbacks": [
                        callback(2, 36, vec![message("TEST_SECRET_KILL")]),
                        callback(3, 36, vec![message("TEST_NEW_NAME")]),
                    ]}]},
                    {"dwUID": 34, "eType": 0, "arCallbackSets": [{"dwUID": 4, "arCallbacks": [
                        callback(6, 36, vec![message("TEST_SECRET_KILL")]),
                    ]}]},
                ]),
            ),
            (
                "Test_Other_Quest",
                9201,
                json!([{"dwUID": 0, "eType": 0, "arCallbackSets": [{"dwUID": 1, "arCallbacks": [
                    callback(2, 74, vec![]),
                ]}]}]),
            ),
        ],
    );
    let open = |id: &str| {
        let conn = schema::open_read(&registry::db_path(&builds, id)).unwrap();
        let root = schema::get_meta(&conn, "root").unwrap().unwrap();
        (conn, Source::folder(root))
    };
    let (conn, src) = open(&new);
    let enums = EnumTable::seed();

    let all = census(
        &conn,
        &src,
        &enums,
        &TriggerQuery {
            limit: 50,
            ..Default::default()
        },
        None,
    )
    .unwrap();
    assert_eq!((all.quests, all.callbacks, all.total), (2, 4, 4));
    assert_eq!(all.events[0].value, 36);
    assert_eq!(all.events[0].count, 3);

    // listeners of one message, in both phases
    let secret = census(
        &conn,
        &src,
        &enums,
        &TriggerQuery {
            param: Some("secret_kill".into()),
            limit: 50,
            ..Default::default()
        },
        None,
    )
    .unwrap();
    let phases: Vec<i64> = secret.rows.iter().map(|r| r.phase).collect();
    assert_eq!(phases, [0, 34]);
    assert!(secret.rows.iter().all(|r| r.quest.sno == Some(9200)));
    assert!(!secret.rows[0].filters.is_empty());

    // new or changed since the older build
    let (oc, os) = open(&old);
    let since = census(
        &conn,
        &src,
        &enums,
        &TriggerQuery {
            events: vec![36],
            limit: 50,
            ..Default::default()
        },
        Some((&oc, &os)),
    )
    .unwrap();
    let got: Vec<(i64, i64, Option<&str>)> = since
        .rows
        .iter()
        .map(|r| (r.phase, r.callback, r.change))
        .collect();
    assert_eq!(got, [(0, 3, Some("changed")), (34, 6, Some("new"))]);
    assert_eq!(since.removed, Some(0));
    let gone = census(
        &conn,
        &src,
        &enums,
        &TriggerQuery {
            events: vec![32],
            limit: 50,
            ..Default::default()
        },
        Some((&oc, &os)),
    )
    .unwrap();
    assert_eq!((gone.total, gone.removed), (0, Some(1)));
}
