//! A world's dungeon type (archetype row, key lists, badges) over a small invented export written at test time
//! (__synthetic__: every name and value here is made up).

use std::path::Path;
use std::sync::atomic::AtomicBool;

use codex_core::dungeontype::dungeon_type;
use codex_core::hash::name_hash;
use codex_core::index::{self, IndexRequest, Progress};
use codex_core::source::Source;
use codex_core::{registry, schema};
use rusqlite::Connection;
use serde_json::{Value, json};

const GROUPS: &[(i64, &str, &str)] = &[
    (48, "World", "wrl"),
    (63, "Condition", "cnd"),
    (73, "Item", "itm"),
    (74, "GameBalance", "gam"),
];

fn sno(id: i64, group: &str, name: &str) -> Value {
    let gid = GROUPS.iter().find(|g| g.1 == group).unwrap().0;
    json!({"__raw__": id, "__group__": gid, "__type__": "DT_SNO", "groupName": group, "name": name})
}

fn gbid(name: &str, gb_type: i64) -> Value {
    json!({"__raw__": name_hash(name), "__type__": "DT_GBID", "group": gb_type, "name": name})
}

fn row(name: &str, body: Value) -> Value {
    let mut r = json!({
        "__type__": "TestRow",
        "tHeader": {"__type__": "GBIDHeader", "szName": name, "gbid": null, "szNameGBIDHash": name_hash(name)},
    });
    r.as_object_mut()
        .unwrap()
        .extend(body.as_object().unwrap().clone());
    r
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

    let leaf = |ty: &str, extra: Value| {
        let mut v = json!({"__type__": ty});
        v.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        json!({"ptRootCondition": [v]})
    };
    write(
        &root,
        "Condition",
        "Test_MapIcon",
        9601,
        leaf("PlayerVariableSubcondition", json!({})),
    );
    write(
        &root,
        "Condition",
        "Test_Tier_High",
        9602,
        leaf(
            "PlayerWorldTierSubcondition",
            json!({"eComparisonOp": 5, "eWorldTier": 6}),
        ),
    );
    write(
        &root,
        "Condition",
        "Test_Gate",
        9603,
        leaf(
            "AllLogicSubcondition",
            json!({"snoCondition": sno(9602, "Condition", "Test_Tier_High")}),
        ),
    );
    write(
        &root,
        "Condition",
        "DungeonStatus_IsKeyActive_Test",
        9604,
        leaf(
            "KeyedDungeonSubcondition",
            json!({"gbidKeyedDungeonType": gbid("Test_KeyList", 78)}),
        ),
    );
    write(&root, "Item", "Test_Sigil", 9701, json!({}));

    write(
        &root,
        "GameBalance",
        "TestArchetypes",
        9801,
        json!({"eGameBalanceType": 90, "ptData": [{"__type__": "Archetype_Table", "tEntries": [
            row("Test_Other", json!({"bIsSeasonal": 0})),
            row("Test_Rift", json!({"bIsSeasonal": 1, "snoShowMapIconCondition": sno(9601, "Condition", "Test_MapIcon")})),
        ]}]}),
    );
    write(
        &root,
        "GameBalance",
        "TestKeys",
        9802,
        json!({"eGameBalanceType": 78, "ptData": [{"__type__": "Key_Table", "tEntries": [
            row("Test_KeyList", json!({
                "arDungeons": [sno(9901, "World", "X1_Test_Rift"), sno(9903, "World", "Test_Elsewhere")],
                "snoKeyedDungeonSigilItem": sno(9701, "Item", "Test_Sigil"),
            })),
            row("Test_OtherList", json!({"arDungeons": [sno(9903, "World", "Test_Elsewhere")]})),
        ]}]}),
    );

    write(
        &root,
        "World",
        "X1_Test_Rift",
        9901,
        json!({"gbidDungeonArchetype": gbid("Test_Rift", 90)}),
    );
    write(
        &root,
        "World",
        "Test_Lonely",
        9902,
        json!({"gbidDungeonArchetype": gbid("Test_Other", 90)}),
    );
    write(&root, "World", "Test_Elsewhere", 9903, json!({}));
    write(&root, "World", "Test_Plain", 9904, json!({}));

    let db = tmp.path().join("synthetic-dtype").join(registry::DB_FILE);
    index::run(
        &IndexRequest {
            db_path: &db,
            folder: &root,
            label: "Synthetic dungeon type",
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
fn reads_archetype_key_lists_and_badges() {
    let (_tmp, root, conn) = export();
    let src = Source::folder(&root);

    let d = dungeon_type(&conn, &src, 9901, &[("enable", 9603)])
        .unwrap()
        .unwrap();
    assert_eq!(
        d.archetype.as_ref().and_then(|a| a.name.as_deref()),
        Some("Test_Rift")
    );
    assert_eq!(
        d.row_pointer.as_deref(),
        Some(&["ptData", "0", "tEntries", "1"].map(String::from)[..])
    );
    assert_eq!(d.seasonal, Some(true));
    assert_eq!(
        d.map_icon_condition.as_ref().map(|t| t.sno),
        Some(Some(9601))
    );
    assert_eq!(d.key_lists.len(), 1);
    let list = &d.key_lists[0];
    assert_eq!(list.row, "Test_KeyList");
    assert_eq!(list.dungeons, 2);
    assert_eq!(
        list.sigil.as_ref().and_then(|t| t.name.as_deref()),
        Some("Test_Sigil")
    );
    assert_eq!(
        list.conditions
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        ["DungeonStatus_IsKeyActive_Test"]
    );
    assert_eq!(
        d.enabled_by.iter().map(|t| t.sno).collect::<Vec<_>>(),
        [Some(9603)]
    );
    let labels: Vec<&str> = d.badges.iter().map(|b| b.label.as_str()).collect();
    assert_eq!(labels, ["Season-gated", "Torment-gated", "Expansion"]);
    assert!(d.badges[1].why.contains("Test_Gate"), "{}", d.badges[1].why);

    // an archetype but no key list, no badges
    let lonely = dungeon_type(&conn, &src, 9902, &[]).unwrap().unwrap();
    assert_eq!(lonely.seasonal, Some(false));
    assert!(lonely.key_lists.is_empty());
    assert!(lonely.badges.is_empty());

    // a key list but no archetype
    let elsewhere = dungeon_type(&conn, &src, 9903, &[]).unwrap().unwrap();
    assert!(elsewhere.archetype.is_none());
    assert_eq!(elsewhere.key_lists.len(), 2);

    assert!(dungeon_type(&conn, &src, 9904, &[]).unwrap().is_none());
}
