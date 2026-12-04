//! Area history (__synthetic__): one marker set and a scene's layer sets across three invented builds.

use std::path::Path;
use std::sync::atomic::AtomicBool;

use codex_core::areahistory::{Place, history};
use codex_core::index::{self, IndexRequest, Progress};
use codex_core::registry;
use serde_json::{Value, json};

const GROUPS: &[(i64, &str, &str)] = &[
    (1, "Actor", "acr"),
    (24, "MarkerSet", "mrk"),
    (33, "Scene", "scn"),
];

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

fn marker(nid: i64, actor: &str, id: i64, x: f64) -> Value {
    json!({"nID": nid, "snoname": {"__raw__": id, "__type__": "DT_SNO", "groupName": "Actor", "name": actor},
           "transform": {"q": {"x": 0, "y": 0, "z": 0, "w": 1}, "wp": {"x": x, "y": 1.0, "z": 0.0}}})
}

fn build(builds: &Path, tmp: &Path, label: &str, room: Vec<Value>, with_layer: bool) {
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
    write(&root, "Actor", "Test_Skull", 9101, json!({}));
    write(&root, "Actor", "Test_Well", 9102, json!({}));
    write(&root, "Scene", "Test_Room", 9110, json!({}));
    write(
        &root,
        "MarkerSet",
        "Test_Room (Game)",
        9111,
        json!({"tMarkerSet": room}),
    );
    if with_layer {
        write(
            &root,
            "MarkerSet",
            "Test_Room (Secret)",
            9112,
            json!({"tMarkerSet": [marker(1, "Test_Well", 9102, 3.0)]}),
        );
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
fn follows_a_place_across_builds() {
    let tmp = tempfile::tempdir().unwrap();
    let builds = tmp.path().join("builds");
    std::fs::create_dir_all(&builds).unwrap();
    let two = vec![
        marker(1, "Test_Skull", 9101, 1.0),
        marker(2, "Test_Skull", 9101, 2.0),
    ];
    let mut three = two.clone();
    three.push(marker(7, "Test_Well", 9102, 9.0));
    build(&builds, tmp.path(), "1.0 test", two.clone(), false);
    build(&builds, tmp.path(), "1.1 test", two, false);
    build(&builds, tmp.path(), "1.2 test", three, true);

    let h = history(&builds, &Place::Set("Test_Room (Game)".into())).unwrap();
    assert_eq!(
        h.builds.iter().map(|b| b.markers).collect::<Vec<_>>(),
        [2, 2, 3]
    );
    assert_eq!(h.builds[0].kinds, [("Actor:Test_Skull".to_string(), 2)]);
    assert_eq!(h.steps[0].status, "same");
    assert_eq!(h.steps[0].summary, "no change");
    assert_eq!(h.steps[1].status, "changed");
    assert_eq!(h.steps[1].summary, "1 marker added");
    assert_eq!(h.steps[1].sets[0].added[0].nids, [7]);

    // a scene follows every layer set, including one that appears later
    let h = history(&builds, &Place::Scene("Test_Room".into())).unwrap();
    assert_eq!(h.sets, ["Test_Room (Game)", "Test_Room (Secret)"]);
    assert_eq!(h.steps[1].summary, "1 set added, 1 marker added");
}
