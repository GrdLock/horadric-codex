//! A file's history across builds, over two small invented exports written at test time (__synthetic__: every
//! name and value here is made up).

use std::path::Path;
use std::sync::atomic::AtomicBool;

use codex_core::history::history;
use codex_core::index::{self, IndexRequest, Progress};
use codex_core::registry;
use serde_json::{Value, json};

const GROUPS: &[(i64, &str, &str)] = &[(73, "Item", "itm")];

fn write(root: &Path, name: &str, id: i64, body: Value) {
    let dir = root.join("base").join("meta").join("Item");
    std::fs::create_dir_all(&dir).unwrap();
    let mut doc = json!({
        "__fileName__": format!("base/meta/Item/{name}.itm"),
        "__snoID__": id,
        "__type__": "ItemDefinition",
        "__typeHash__": 1,
        "__synthetic__": true,
    });
    doc.as_object_mut()
        .unwrap()
        .extend(body.as_object().unwrap().clone());
    std::fs::write(
        dir.join(format!("{name}.itm.json")),
        serde_json::to_vec_pretty(&doc).unwrap(),
    )
    .unwrap();
}

fn build(builds: &Path, tmp: &Path, label: &str, files: &[(&str, i64, Value)]) {
    let root = tmp.join(label.replace(' ', "_")).join("json");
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
    for (name, id, body) in files {
        write(&root, name, *id, body.clone());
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
}

#[test]
fn follows_a_file_across_builds() {
    let tmp = tempfile::tempdir().unwrap();
    let builds = tmp.path().join("builds");
    std::fs::create_dir_all(&builds).unwrap();
    // indexed newest first: the order comes from the labels' versions, not from when they were indexed
    build(
        &builds,
        tmp.path(),
        "1.2 test",
        &[
            (
                "Test_Potion",
                9001,
                json!({"nMaxStackSize": 1000, "dwType": 2}),
            ),
            ("Test_Renamed_New", 9002, json!({"nValue": 1})),
        ],
    );
    build(
        &builds,
        tmp.path(),
        "1.1 test",
        &[
            (
                "Test_Potion",
                9001,
                json!({"nMaxStackSize": 1, "dwType": 1}),
            ),
            ("Test_Renamed_Old", 9002, json!({"nValue": 1})),
            ("Test_Gone", 9003, json!({})),
        ],
    );

    let h = history(&builds, 9001).unwrap();
    let labels: Vec<&str> = h.builds.iter().map(|b| b.label.as_str()).collect();
    assert_eq!(labels, ["1.1 test", "1.2 test"]);
    assert_eq!(h.steps.len(), 1);
    let s = &h.steps[0];
    assert_eq!(s.status, "changed");
    let real: Vec<(&str, &str, &str)> = s
        .rows
        .iter()
        .filter(|r| r.noise.is_none())
        .map(|r| (r.path.as_str(), r.old.as_str(), r.new.as_str()))
        .collect();
    assert_eq!(real, [(".nMaxStackSize", "1", "1000")]);

    let renamed = history(&builds, 9002).unwrap();
    assert_eq!(renamed.steps[0].status, "renamed");
    assert_eq!(
        renamed.steps[0].renamed_from.as_deref(),
        Some("Test_Renamed_Old")
    );

    let gone = history(&builds, 9003).unwrap();
    assert_eq!(gone.builds[1].state, "absent");
    assert_eq!(gone.steps[0].status, "removed");
}
