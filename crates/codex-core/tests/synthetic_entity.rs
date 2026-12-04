//! Entity page queries, lazy JSON and graph slices on the invented build in `fixtures/synthetic/build-a`.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use codex_core::doc::{ChildOptions, DocCache};
use codex_core::entity::{self, RefKind};
use codex_core::graph::{self, Direction, GraphRequest};
use codex_core::index::{self, IndexRequest, Progress};
use codex_core::source::Source;
use codex_core::{placement, registry, schema};
use rusqlite::Connection;

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/synthetic/build-a")
}

fn indexed() -> (tempfile::TempDir, Connection) {
    let tmp = tempfile::tempdir().unwrap();
    let db = tmp.path().join("synthetic-a").join(registry::DB_FILE);
    let folder = fixture();
    index::run(
        &IndexRequest {
            db_path: &db,
            folder: &folder,
            label: "Synthetic A",
            threads: Some(2),
            floats: true,
        },
        &AtomicBool::new(false),
        &|_: &Progress| {},
    )
    .expect("index run");
    let conn = schema::open_read(&db).unwrap();
    (tmp, conn)
}

fn file_id(conn: &Connection, sno: i64) -> i64 {
    entity::file_by_sno(conn, sno).unwrap().unwrap().id
}

#[test]
fn headers_and_resolving() {
    let (_tmp, conn) = indexed();
    assert_eq!(entity::resolve(&conn, "9001").unwrap(), Some(9001));
    assert_eq!(
        entity::resolve(&conn, "Quest/QST_Test_Alpha").unwrap(),
        Some(9001)
    );
    assert_eq!(
        entity::resolve(&conn, "qst_test_alpha").unwrap(),
        Some(9001)
    );
    assert_eq!(entity::resolve(&conn, "nothing_like_this").unwrap(), None);

    let quest = entity::header(&conn, 9001).unwrap().unwrap();
    let file = quest.file.as_ref().unwrap();
    assert_eq!(
        (file.group.as_str(), file.name.as_str()),
        ("Quest", "QST_Test_Alpha")
    );
    assert_eq!(file.display.as_deref(), Some("The Alpha Errand"));
    assert_eq!(file.type_name.as_deref(), Some("QuestDefinition"));
    assert_eq!(quest.status, "ok");
    let lists: Vec<_> = quest.string_lists.iter().map(|l| l.sno).collect();
    assert_eq!(lists, [9010]);

    let list = entity::header(&conn, 9010).unwrap().unwrap();
    assert_eq!(list.entity.map(|e| e.sno), Some(9001));

    let encrypted = entity::header(&conn, 9100).unwrap().unwrap();
    assert!(encrypted.file.is_none());
    assert_eq!(encrypted.status, "encrypted");
    assert_eq!(
        entity::header(&conn, 9200).unwrap().unwrap().status,
        "notExported"
    );
    assert_eq!(
        entity::header(&conn, 9999).unwrap().unwrap().status,
        "missing"
    );
    assert!(entity::header(&conn, 123_456).unwrap().is_none());
}

#[test]
fn references_both_ways() {
    let (_tmp, conn) = indexed();
    let quest = file_id(&conn, 9001);
    let out = entity::outgoing(&conn, quest).unwrap();
    let sno: Vec<_> = out
        .iter()
        .filter(|r| r.kind == RefKind::Sno)
        .map(|r| (r.target.sno.unwrap(), r.target.status))
        .collect();
    let mut sno_sorted = sno.clone();
    sno_sorted.sort();
    assert_eq!(
        sno_sorted,
        [
            (9002, "ok"),
            (9003, "ok"),
            (9100, "encrypted"),
            (9200, "notExported"),
            (9300, "replaced"),
            (9999, "missing"),
        ]
    );
    let marker = out.iter().find(|r| r.kind == RefKind::Marker).unwrap();
    assert_eq!((marker.target.sno, marker.value), (Some(9003), Some(2)));
    let gbid = out.iter().find(|r| r.kind == RefKind::Gbid).unwrap();
    assert_eq!(gbid.target.name.as_deref(), Some("TestBalance"));
    assert!(gbid.detail.as_deref().unwrap().starts_with("Alpha_Row"));
    let label = out.iter().find(|r| r.kind == RefKind::Label).unwrap();
    assert_eq!(label.target.sno, Some(9010));
    assert!(
        label
            .detail
            .as_deref()
            .unwrap()
            .starts_with("PhaseOneDescription: Carry")
    );
    let text = out.iter().find(|r| r.kind == RefKind::Text).unwrap();
    assert_eq!(
        (text.detail.as_deref(), text.value),
        (Some("Test_Signal"), Some(0))
    );
    assert_eq!(text.paths, [".tEvent.szString"]);

    let lantern = file_id(&conn, 9006);
    let out = entity::outgoing(&conn, lantern).unwrap();
    let image = out.iter().find(|r| r.kind == RefKind::Image).unwrap();
    assert_eq!(
        (image.target.sno, image.detail.as_deref()),
        (Some(9005), Some("frame 1"))
    );

    let groups = entity::incoming_groups(&conn, 9001).unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(
        (groups[0].kind, groups[0].group.as_str(), groups[0].files),
        (RefKind::Sno, "World", 1)
    );
    let rows = entity::incoming(&conn, 9001, RefKind::Sno, "World", 0, 10).unwrap();
    assert_eq!(rows[0].source.name, "Test_World");
    assert_eq!(rows[0].paths, [".snoQuest"]);

    let balance: Vec<_> = entity::incoming_groups(&conn, 9004)
        .unwrap()
        .into_iter()
        .map(|g| (g.kind, g.group))
        .collect();
    assert!(balance.contains(&(RefKind::Gbid, "Quest".into())));
    assert!(balance.contains(&(RefKind::Gbid, "Item".into())));
    let rows = entity::incoming(&conn, 9004, RefKind::Gbid, "Item", 0, 10).unwrap();
    assert_eq!(rows[0].detail.as_deref(), Some("Beta_Row"));

    let texture = entity::incoming_groups(&conn, 9005).unwrap();
    assert_eq!(
        (texture[0].kind, texture[0].group.as_str()),
        (RefKind::Image, "Item")
    );
    let labels = entity::incoming_groups(&conn, 9010).unwrap();
    assert!(
        labels
            .iter()
            .any(|g| g.kind == RefKind::Label && g.group == "Quest")
    );

    let shared = entity::files_with_string(&conn, "Test_Signal", 10).unwrap();
    assert_eq!(shared.len(), 1);
    assert_eq!(shared[0].source.sno, 9001);

    let strings = entity::strings(&conn, quest).unwrap();
    assert_eq!(strings.len(), 1);
    assert_eq!(strings[0].list.sno, 9010);
    assert_eq!(strings[0].rows.len(), 2);
    let own = entity::strings(&conn, file_id(&conn, 9011)).unwrap();
    assert_eq!(own[0].rows[0].text, "Humming {c_gold}L{/c}antern");
}

#[test]
fn json_nodes_with_links() {
    let (_tmp, conn) = indexed();
    let quest = entity::file_by_sno(&conn, 9001).unwrap().unwrap();
    let cache = DocCache::new(64 << 20);
    let doc = cache
        .open(&Source::folder(fixture()), &quest.relpath)
        .unwrap();
    let opts = ChildOptions {
        offset: 0,
        limit: 100,
        clean: true,
        depth: 4,
        budget: 1000,
    };
    let mut root = doc.children(&[], &opts).unwrap();
    entity::resolve_links(&conn, Some(quest.id), &mut root.nodes).unwrap();
    let node = |key: &str| root.nodes.iter().find(|n| n.key == key).unwrap();

    let world = node("snoWorld").link.as_ref().unwrap();
    assert_eq!((world.sno, world.status), (Some(9002), Some("ok")));
    let gbid = node("gbidRow").link.as_ref().unwrap();
    assert_eq!(gbid.sno, Some(9004));
    assert_eq!(gbid.detail.as_deref(), Some("GameBalance/TestBalance"));
    let label = node("hDescription").link.as_ref().unwrap();
    assert_eq!((label.kind, label.sno), (RefKind::Label, Some(9010)));
    // Plain numbers stay plain.
    assert!(node("nCount").link.is_none());

    let links = node("arLinks").children.as_ref().unwrap();
    let target = |i: usize| {
        links[i].children.as_ref().unwrap()[0]
            .link
            .as_ref()
            .map(|l| l.status.unwrap())
    };
    assert_eq!(target(0), Some("encrypted"));
    assert_eq!(target(1), Some("replaced"));
    assert_eq!(target(2), Some("notExported"));
    assert_eq!(target(3), Some("missing"));
    assert_eq!(target(4), None);

    // The cache returns the same document while the file is unchanged.
    let again = cache
        .open(&Source::folder(fixture()), &quest.relpath)
        .unwrap();
    assert!(std::sync::Arc::ptr_eq(&doc, &again));
}

#[test]
fn graph_slices() {
    let (_tmp, conn) = indexed();
    let slice = graph::slice(
        &conn,
        &GraphRequest {
            root: 9002,
            depth: 2,
            ..GraphRequest::default()
        },
    )
    .unwrap();
    let depth_of = |sno: i64| slice.nodes.iter().find(|n| n.sno == sno).map(|n| n.depth);
    assert_eq!(depth_of(9002), Some(0));
    assert_eq!(depth_of(9001), Some(1));
    assert_eq!(depth_of(9003), Some(2));
    assert_eq!(depth_of(9004), Some(2), "GBID links are followed");
    assert_eq!(depth_of(9100), None, "art groups are hidden");
    assert_eq!(depth_of(9999), Some(2));
    let edge = |a: i64, b: i64| slice.edges.iter().any(|e| e.src == a && e.dst == b);
    assert!(edge(9002, 9001) && edge(9001, 9002) && edge(9001, 9004));
    assert!(!slice.truncated);

    let with_art = graph::slice(
        &conn,
        &GraphRequest {
            root: 9002,
            depth: 2,
            hide_art: false,
            ..GraphRequest::default()
        },
    )
    .unwrap();
    let ghost = with_art.nodes.iter().find(|n| n.sno == 9100).unwrap();
    assert_eq!(
        (ghost.status, ghost.group.as_deref()),
        ("encrypted", Some("Appearance"))
    );

    let only_quests = graph::slice(
        &conn,
        &GraphRequest {
            root: 9002,
            depth: 3,
            groups: vec!["Quest".into()],
            ..GraphRequest::default()
        },
    )
    .unwrap();
    assert!(
        only_quests
            .nodes
            .iter()
            .all(|n| n.sno == 9002 || n.group.as_deref() == Some("Quest"))
    );

    let incoming = graph::slice(
        &conn,
        &GraphRequest {
            root: 9004,
            depth: 1,
            direction: Direction::In,
            ..GraphRequest::default()
        },
    )
    .unwrap();
    let mut snos: Vec<_> = incoming.nodes.iter().map(|n| n.sno).collect();
    snos.sort();
    assert_eq!(snos, [9001, 9004, 9006]);

    let capped = graph::slice(
        &conn,
        &GraphRequest {
            root: 9001,
            depth: 1,
            max_nodes: 3,
            hide_art: false,
            ..GraphRequest::default()
        },
    )
    .unwrap();
    assert_eq!(capped.nodes.len(), 3);
    assert!(capped.truncated);
}

#[test]
fn reference_paths() {
    use codex_core::graph::{PathOutcome, PathRequest};

    let (_tmp, conn) = indexed();
    let find = |from: i64, to: i64, direction: Direction, avoid: Vec<i64>| {
        graph::path(
            &conn,
            &PathRequest {
                from,
                to,
                direction,
                avoid,
                ..PathRequest::default()
            },
        )
        .unwrap()
    };

    // The quest giver reaches the balance table through the quest (an SNO link, then a GBID link).
    let out = find(9002, 9004, Direction::Out, vec![]);
    assert_eq!(out.outcome, PathOutcome::Found);
    assert_eq!(out.path, [9002, 9001, 9004]);
    let depths: Vec<_> = out.slice.nodes.iter().map(|n| (n.sno, n.depth)).collect();
    assert_eq!(depths, [(9002, 0), (9001, 1), (9004, 2)]);
    let link = |a: i64, b: i64| out.slice.edges.iter().find(|e| e.src == a && e.dst == b);
    assert_eq!(link(9001, 9004).unwrap().kind, RefKind::Gbid);
    assert!(link(9002, 9001).is_some());

    // Nothing in the balance table points back, but the other way round works with `In`.
    assert_eq!(
        find(9004, 9002, Direction::Out, vec![]).outcome,
        PathOutcome::NoPath
    );
    assert_eq!(
        find(9004, 9002, Direction::In, vec![]).path,
        [9004, 9001, 9002]
    );

    // Missing targets can end a chain; avoiding the only middle leaves nothing.
    assert_eq!(
        find(9002, 9999, Direction::Out, vec![]).path,
        [9002, 9001, 9999]
    );
    assert_eq!(
        find(9002, 9004, Direction::Out, vec![9001]).outcome,
        PathOutcome::NoPath
    );

    // `Both` follows links either way round: the item and the giver share the balance table.
    let both = find(9006, 9002, Direction::Both, vec![]);
    assert_eq!(both.path.first(), Some(&9006));
    assert_eq!(both.path.last(), Some(&9002));
    assert_eq!(both.path.len(), 4, "{:?}", both.path);
    assert_eq!(find(9001, 9001, Direction::Out, vec![]).path, [9001]);
}

#[test]
fn icons_and_texture_info() {
    use codex_core::assets::{Assets, SharedPayloads};
    use codex_core::texview;

    let (_tmp, conn) = indexed();
    // the lantern names frame 1 of the icon atlas through hDefaultImage
    let lantern = entity::header(&conn, 9006).unwrap().unwrap();
    let icon = lantern.icon.expect("an icon");
    assert_eq!((icon.handle, icon.texture, icon.frame), (7777, 9005, 1));
    assert_eq!(icon.uv, [0.5, 0.0, 1.0, 1.0]);
    assert!(icon.path.ends_with("hDefaultImage"));
    assert!(entity::header(&conn, 9001).unwrap().unwrap().icon.is_none());

    let src = Source::folder(fixture());
    let shared = SharedPayloads::load(&src);
    let assets = Assets::new(&conn, &src, None, &shared);
    let info = texview::info(&assets, &conn, 9005).unwrap().unwrap();
    assert_eq!((info.width, info.height, info.format), (64, 32, 46));
    assert_eq!(info.frames.len(), 2);
    assert_eq!(info.frames[1].handle, 7777);
    assert_eq!(info.frames[1].used_by, 1);
    assert!(info.stored.is_none(), "no install");
    assert!(
        texview::info(&assets, &conn, 9001).unwrap().is_none(),
        "a quest isn't a texture"
    );

    let list = texview::list(&conn, "icons", true, 0, 50).unwrap();
    assert_eq!(list.total, 1);
    assert_eq!(list.rows[0].sno, 9005);
    assert!(list.rows[0].frames >= 1);
    assert_eq!(
        texview::list(&conn, "9005", false, 0, 50).unwrap().rows[0].sno,
        9005
    );
    assert_eq!(
        texview::list(&conn, "no_such_texture", false, 0, 50)
            .unwrap()
            .total,
        0
    );
    let frame = texview::frame_of_handle(&conn, 7777).unwrap().unwrap();
    assert_eq!(frame.texture, 9005);
}

#[test]
fn rows_and_markers_are_found() {
    let (_tmp, conn) = indexed();
    let cache = DocCache::new(16 << 20);
    let balance = entity::file_by_sno(&conn, 9004).unwrap().unwrap();
    let doc = cache
        .open(&Source::folder(fixture()), &balance.relpath)
        .unwrap();
    let ptr = |p: &[&str]| p.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert_eq!(
        doc.find_row("Beta_Row").unwrap(),
        Some(ptr(&["ptData", "0", "tEntries", "1"]))
    );
    assert_eq!(
        doc.find_row("alpha_row").unwrap(),
        Some(ptr(&["ptData", "0", "tEntries", "0"]))
    );
    assert_eq!(doc.find_row("Gamma_Row").unwrap(), None);

    let rows = entity::incoming_rows(&conn, balance.id).unwrap();
    let names: Vec<_> = rows.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(names, ["Alpha_Row", "Beta_Row"]);
    assert!(rows.iter().all(|r| r.files >= 1));
    let (gbid, gb_type) = entity::row_key(&conn, balance.id, "beta_row")
        .unwrap()
        .unwrap();
    let readers = entity::row_readers(&conn, gbid, gb_type, 10).unwrap();
    assert!(readers.iter().any(|r| r.source.group == "Item"));
    assert!(
        entity::row_key(&conn, balance.id, "Gamma_Row")
            .unwrap()
            .is_none()
    );

    let set = entity::file_by_sno(&conn, 9003).unwrap().unwrap();
    let doc = cache
        .open(&Source::folder(fixture()), &set.relpath)
        .unwrap();
    assert_eq!(doc.find_marker(2).unwrap(), Some(ptr(&["tMarkerSet", "0"])));
    assert_eq!(doc.find_marker(20).unwrap(), None);
}

#[test]
fn marker_gates_follow_links_back() {
    let (_tmp, conn) = indexed();
    let set: serde_json::Value = serde_json::from_str(
        r#"{"__synthetic__": true, "nLabel": {"__type__": "DT_GBID", "name": "Test_Layer"},
            "snoCampaignEnableCondition": {"__type__": "DT_SNO", "__raw__": 9001, "groupName": "Quest", "name": "QST_Test_Alpha"},
            "tMarkerSet": [
              {"nID": 6, "ptMarkerLinks": [{"nMarkerID": 7}], "ptBase": []},
              {"nID": 7, "snoname": {"__type__": "DT_SNO_NAME", "__raw__": 9011, "groupName": "Item", "name": "Test_Lantern"},
               "ptMarkerLinks": [{"nMarkerID": 8}],
               "ptBase": [{"__type__": "MarkerActorData",
                 "ptServerData": [{"snoPhasingVisibilityCondition": {"__type__": "DT_SNO", "__raw__": 9100, "groupName": "Condition", "name": "Test_Secret"}}],
                 "ptActorGizmoData": [{"ptLockData": [{"__type__": "LockingGizmoData", "nGizmoLockItemCountRequiredToOperate": 1,
                    "snoGizmoLockItemRequiredToOperate": null, "fGizmoLockItemConsumedOnOperation": 1}],
                   "ptGizmoConditionData": [{"snoGizmoCondition": {"__type__": "DT_SNO", "__raw__": 9100, "groupName": "Condition", "name": "Test_Secret"}}]}]}]},
              {"nID": 8, "ptMarkerLinks": [], "ptBase": [{"__type__": "MarkerActorData",
                 "ptServerData": [{"snoPhasingVisibilityCondition": null}],
                 "tPrefabData": {"snoGizmoCondition": {"__type__": "DT_SNO", "__raw__": 9100, "groupName": "Condition"}}}]}
            ]}"#,
    )
    .unwrap();
    let gates = placement::marker_gates(&conn, &set, 8).unwrap().unwrap();
    assert!(
        gates.conditions.is_empty(),
        "prefab internals and nulls don't count"
    );
    assert_eq!(gates.layer.as_deref(), Some("Test_Layer"));
    assert_eq!(gates.set_condition.as_ref().and_then(|t| t.sno), Some(9001));
    let from: Vec<_> = gates.linked_from.iter().map(|m| (m.nid, m.depth)).collect();
    assert_eq!(from, [(7, 1), (6, 2)]);
    let sheep = &gates.linked_from[0];
    let roles: Vec<_> = sheep
        .conditions
        .iter()
        .map(|(r, t)| (r.as_str(), t.sno))
        .collect();
    assert_eq!(roles, [("visibility", Some(9100)), ("gizmo", Some(9100))]);
    let lock = sheep.lock.as_ref().unwrap();
    assert_eq!(
        (lock.count, lock.item.is_none(), lock.consumed),
        (1, true, true)
    );
    assert_eq!(sheep.actor.as_ref().and_then(|a| a.sno), Some(9011));

    let seven = placement::marker_gates(&conn, &set, 7).unwrap().unwrap();
    assert_eq!(seven.links_to, [8]);
    assert!(placement::marker_gates(&conn, &set, 99).unwrap().is_none());

    // read from the text (ptBase parsed only for the markers involved): the same answers
    let text = format!("\u{feff}{}", serde_json::to_string_pretty(&set).unwrap());
    let lean = placement::GateSet::parse(&text).unwrap();
    for nid in [6, 7, 8, 99] {
        let a = serde_json::to_value(placement::marker_gates(&conn, &set, nid).unwrap()).unwrap();
        let b = serde_json::to_value(lean.gates(&conn, nid).unwrap()).unwrap();
        assert_eq!(a, b, "marker {nid}");
    }
    // odd shapes are skipped the way the parsed path skips them, not refused
    let odd = r#"{"tMarkerSet": [null, {"nID": 1.5, "ptBase": null}, {"nID": 3, "ptMarkerLinks": null}], "nLabel": null}"#;
    let odd = placement::GateSet::parse(odd).unwrap();
    assert!(odd.gates(&conn, 1).unwrap().is_none());
    let three = odd.gates(&conn, 3).unwrap().unwrap();
    assert!(three.conditions.is_empty() && three.links_to.is_empty() && three.layer.is_none());
    assert!(
        placement::GateSet::parse(r#"{"tMarkerSet": null}"#)
            .unwrap()
            .gates(&conn, 1)
            .unwrap()
            .is_none()
    );
}
