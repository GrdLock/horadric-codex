//! Generated-world links over a small invented export written at test time (__synthetic__: every name and value
//! here is made up).

use std::path::Path;
use std::sync::atomic::AtomicBool;

use codex_core::dungeon::{Confidence, LinkIndex, LinkRules};
use codex_core::index::{self, IndexRequest, Progress};
use codex_core::source::Source;
use codex_core::{registry, schema};
use rusqlite::Connection;
use serde_json::{Value, json};

const GROUPS: &[(i64, &str, &str)] = &[
    (24, "MarkerSet", "mrk"),
    (33, "Scene", "scn"),
    (48, "World", "wrl"),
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

fn generated() -> Value {
    json!({"eLayoutType": 2, "ptServerData": [{"ptSceneChunks": []}]})
}

/// A marker set holding one portal to `world`, and optionally a prefab.
fn portal_set(world: Value, prefab: Option<Value>) -> Value {
    let mut markers = vec![json!({
        "__type__": "Marker",
        "ptBase": [{"ptActorGizmoData": [{"ptPortalGizmoData": [{"snoSpecifiedWorld": world}]}]}]
    })];
    if let Some(p) = prefab {
        markers.push(json!({"__type__": "Marker", "snoname": p}));
    }
    json!({ "tMarkerSet": markers })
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

    let static_tile = sno(9101, "Scene", "Test_Static_Tile");
    write(
        &root,
        "Scene",
        "Test_Static_Tile",
        9101,
        json!({"eDRLGTileType": 0}),
    );
    write(
        &root,
        "World",
        "Test_Static",
        9100,
        json!({"eLayoutType": 0, "ptServerData": [{"ptSceneChunks": [{"snoname": static_tile}]}]}),
    );
    write(
        &root,
        "Scene",
        "Cellar_Testa_N_Entrance_01",
        9201,
        json!({"eDRLGTileType": 1}),
    );
    write(
        &root,
        "Scene",
        "Cellar_Testa_S_Arena_01",
        9202,
        json!({"eDRLGTileType": 2}),
    );

    // named after the world
    write(&root, "World", "QST_Test_Cellar", 9200, generated());
    write(
        &root,
        "MarkerSet",
        "Cellar_Testa_N_Entrance_01 (QST_Test_Cellar)",
        9210,
        json!({"tMarkerSet": []}),
    );

    // a one-world family: its layer on the arena is inside; the same layer on the entrance has a portal in
    let zzq = sno(9300, "World", "ZZQ_World");
    write(&root, "World", "ZZQ_World", 9300, generated());
    write(
        &root,
        "MarkerSet",
        "Cellar_Testa_S_Arena_01 (ZZQ_Ritual)",
        9310,
        json!({"tMarkerSet": []}),
    );
    write(
        &root,
        "MarkerSet",
        "Cellar_Testa_N_Entrance_01 (ZZQ_Ritual)",
        9312,
        portal_set(zzq.clone(), None),
    );

    // a world whose own set holds a cellar prefab and a portal to ZZQ_World
    write(&root, "World", "OWC_Test_Spot", 9400, generated());
    write(
        &root,
        "MarkerSet",
        "Testa_Cellar_Entrance_A",
        9411,
        json!({"tMarkerSet": []}),
    );
    write(
        &root,
        "MarkerSet",
        "OWC_Test_Spot",
        9410,
        portal_set(zzq, Some(sno(9411, "MarkerSet", "Testa_Cellar_Entrance_A"))),
    );

    // named after a tileset
    write(&root, "World", "PIT_Cellar_Testa", 9500, generated());

    let db = tmp.path().join("synthetic-dungeon").join(registry::DB_FILE);
    index::run(
        &IndexRequest {
            db_path: &db,
            folder: &root,
            label: "Synthetic dungeon",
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
fn links_generated_worlds() {
    let (_tmp, root, conn) = export();
    let src = Source::folder(&root);
    let index = LinkIndex::build(&conn, LinkRules::load(None).unwrap()).unwrap();
    let tiles = |world: i64| {
        index
            .dungeon(&conn, &src, None, world, true)
            .unwrap()
            .interior
            .into_iter()
            .map(|t| (t.scene.name, t.layer, t.confidence, t.rule, t.exits))
            .collect::<Vec<_>>()
    };

    assert_eq!(
        tiles(9200),
        vec![(
            "Cellar_Testa_N_Entrance_01".to_string(),
            Some("QST_Test_Cellar".to_string()),
            Confidence::Exact,
            "layerName",
            Some("N".to_string())
        )]
    );

    let zzq = index.dungeon(&conn, &src, None, 9300, false).unwrap();
    let inside: Vec<_> = zzq
        .interior
        .iter()
        .map(|t| (t.scene.name.as_str(), t.rule, t.confidence))
        .collect();
    assert_eq!(
        inside,
        vec![("Cellar_Testa_S_Arena_01", "family", Confidence::Prefix)]
    );
    let ways_in: Vec<_> = zzq
        .entrances
        .iter()
        .filter_map(|e| e.set.as_ref().map(|s| s.sno))
        .collect();
    assert!(ways_in.contains(&9312) && ways_in.contains(&9410));

    let spot = tiles(9400);
    assert!(
        spot.iter()
            .any(|t| t.0 == "Cellar_Testa_N_Entrance_01" && t.3 == "portalSibling")
    );
    assert_eq!(spot.iter().filter(|t| t.3 == "tileset").count(), 2);
    let spot_view = index.dungeon(&conn, &src, None, 9400, false).unwrap();
    assert_eq!(spot_view.content.len(), 1);

    let pit = tiles(9500);
    assert_eq!(pit.len(), 2);
    assert!(pit.iter().all(|t| t.3 == "tileset" && t.1.is_none()));

    let cov = index.coverage(&conn, &src, None).unwrap();
    let status = |name: &str| {
        cov.worlds
            .iter()
            .find(|w| w.world.name == name)
            .unwrap()
            .status
    };
    assert_eq!(status("Test_Static"), "drawable");
    assert_eq!(status("QST_Test_Cellar"), "linked");
    assert_eq!(cov.unreached_layers.len(), 0);
}
