//! Map areas over a small invented export written at test time (__synthetic__: every name and value here is
//! made up). No install is set, so instance chunks are counted as "noInstall" instead of read.

use std::path::Path;
use std::sync::atomic::AtomicBool;

use codex_core::assets::{Assets, SharedPayloads};
use codex_core::index::{self, IndexRequest, Progress};
use codex_core::map::{self, AreaSpec, INSTANCE_BYTES};
use codex_core::source::Source;
use codex_core::{registry, schema};
use rusqlite::Connection;
use serde_json::{Value, json};

const GROUPS: &[(i64, &str, &str)] = &[
    (1, "Actor", "acr"),
    (7, "Material", "mat"),
    (9, "Appearance", "app"),
    (21, "LevelArea", "lvl"),
    (24, "MarkerSet", "mrk"),
    (33, "Scene", "scn"),
    (48, "World", "wrl"),
    (60, "Subzone", "sbz"),
];

fn sno(id: i64, group: &str, name: &str) -> Value {
    json!({"__raw__": id, "__type__": "DT_SNO", "groupName": group, "name": name})
}

fn at(x: f64, y: f64, z: f64) -> Value {
    json!({"q": {"x": 0, "y": 0, "z": 0, "w": 1}, "wp": {"x": x, "y": y, "z": z}})
}

fn marker(target: Value, transform: Value) -> Value {
    json!({"__type__": "Marker", "snoname": target, "transform": transform})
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

fn chunk(scene: Value, x: f64, subzone: Value) -> Value {
    json!({"snoname": scene, "transform": at(x, 0.0, 0.0), "tSceneSpec": {"arSubzones": [{"snoSubzone": subzone}]}})
}

/// Writes the invented export and indexes it.
fn export() -> (tempfile::TempDir, std::path::PathBuf, Connection) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("json");
    std::fs::create_dir_all(&root).unwrap();
    let info: serde_json::Map<String, Value> = GROUPS
        .iter()
        .map(|(id, g, e)| (id.to_string(), json!([g, e])))
        .collect();
    let mut info = Value::Object(info);
    info["__synthetic__"] = json!(true);
    std::fs::write(root.join("snoFileInfo.json"), info.to_string()).unwrap();

    let zone = sno(9020, "Subzone", "Test_Zone");
    let far = sno(9021, "Subzone", "Test_Far");
    let tile_a = sno(9002, "Scene", "Test_Tile_A");
    let tile_b = sno(9003, "Scene", "Test_Tile_B");
    let actor = sno(9050, "Actor", "Test_Actor");
    write(
        &root,
        "World",
        "Test_World",
        9001,
        json!({"ptServerData": [{"ptSceneChunks": [
            chunk(tile_a.clone(), 0.0, zone.clone()),
            chunk(tile_b.clone(), 96.0, zone.clone()),
            {"snoname": tile_b, "transform": at(960.0, 0.0, 0.0),
             "tSceneSpec": {"snoLevelArea": sno(9061, "LevelArea", "Test_Far_Area"), "arSubzones": [{"snoSubzone": far}]}},
        ]}],
        "arRegionBoundaries": [
            {"snoTerritory": sno(9070, "Territory", "Test_Territory"),
             "arPoints": [{"x": 0, "y": 0}, {"x": 96, "y": 0}, {"x": 48, "y": 90}]},
            {"snoTerritory": null, "arPoints": [{"x": 1, "y": 1}]},
        ]}),
    );
    write(&root, "LevelArea", "Test_Isle_Area", 9060, json!({}));
    write(&root, "LevelArea", "Test_Far_Area", 9061, json!({}));
    write(
        &root,
        "Scene",
        "Test_Tile_A",
        9002,
        json!({
            "snoAppearance": sno(9030, "Appearance", "Test_Tile_A"),
            "arLayers": [
                {"snoLayerMarkerset": sno(9010, "MarkerSet", "Test_Tile_A (Game)")},
                {"snoLayerMarkerset": sno(9011, "MarkerSet", "Test_Tile_A (Lighting)")},
                {"snoLayerMarkerset": sno(9012, "MarkerSet", "Test_Tile_A (Merged)")},
            ],
            "aabbBounds": {"wp": {"x": 48, "y": 48, "z": 0}, "wvExt": {"x": 48, "y": 48, "z": 10}},
            "tLevelAreaGrid": {"arSnos": [sno(9060, "LevelArea", "Test_Isle_Area")]},
        }),
    );
    // a lone object or null where the export usually has an array
    write(
        &root,
        "Scene",
        "Test_Tile_B",
        9003,
        json!({"snoAppearance": null, "arLayers": null}),
    );
    let quarter = json!({"q": {"x": 0, "y": 0, "z": std::f64::consts::FRAC_1_SQRT_2, "w": std::f64::consts::FRAC_1_SQRT_2},
                         "wp": {"x": 20, "y": 20, "z": 5}});
    write(
        &root,
        "MarkerSet",
        "Test_Tile_A (Game)",
        9010,
        json!({"tMarkerSet": [
            marker(actor.clone(), at(10.0, 10.0, 0.0)),
            {"snoname": sno(9013, "MarkerSet", "Test_Prefab"), "transform": quarter, "vecScale": {"x": 2, "y": 2, "z": 2}},
            marker(sno(9051, "Actor", "Test_Actor_Missing"), at(1.0, 1.0, 0.0)),
        ]}),
    );
    // attached by name only (not in arLayers): a world's own layer on this tile
    write(
        &root,
        "MarkerSet",
        "Test_Tile_A (Test_Ritual)",
        9018,
        json!({"tMarkerSet": [marker(actor.clone(), at(30.0, 30.0, 0.0))]}),
    );
    write(
        &root,
        "MarkerSet",
        "Test_Tile_A (Lighting)",
        9011,
        json!({"tMarkerSet": [marker(actor.clone(), at(5.0, 5.0, 0.0))]}),
    );
    write(
        &root,
        "MarkerSet",
        "Test_Tile_A (Merged)",
        9012,
        json!({
            "tMarkerSet": {"__type__": "Marker", "eType": 8, "snoname": null, "ptBase": [{"arLines": [{"arSections": [
                {"arBakedLayers": [null, sno(9040, "Material", "Test_Ground")]},
                {"arBakedLayers": []},
            ]}]}]},
            "ptChunks": [{"ptInstanceGroups": {"value": {"__type__": "DT_VARIABLEARRAY", "dataOffset": 0, "dataSize": 64}}}],
        }),
    );
    write(
        &root,
        "MarkerSet",
        "Test_Prefab",
        9013,
        json!({"tMarkerSet": [marker(actor.clone(), at(1.0, 0.0, 0.0))]}),
    );
    write(
        &root,
        "MarkerSet",
        "Test_Zone (Game)",
        9014,
        json!({"tMarkerSet": [marker(actor.clone(), at(50.0, 50.0, 1.0)), marker(actor.clone(), at(500.0, 500.0, 0.0))]}),
    );
    write(
        &root,
        "MarkerSet",
        "Test_Zone (Audio)",
        9015,
        json!({"tMarkerSet": [marker(actor.clone(), at(60.0, 60.0, 0.0))]}),
    );
    write(
        &root,
        "MarkerSet",
        "Test_Zone (Quest)",
        9016,
        json!({"tMarkerSet": [marker(actor.clone(), at(-300.0, 0.0, 0.0))]}),
    );
    write(
        &root,
        "MarkerSet",
        "Test_Listed_Set",
        9017,
        json!({"tMarkerSet": [marker(actor.clone(), at(100.0, 10.0, 0.0))]}),
    );
    // inside the area, but its subzone's only tile is far away, so it isn't looked at
    write(
        &root,
        "MarkerSet",
        "Test_Far (Game)",
        9018,
        json!({"tMarkerSet": [marker(actor, at(30.0, 30.0, 0.0))]}),
    );
    write(
        &root,
        "Subzone",
        "Test_Zone",
        9020,
        json!({"arWorldMarkerSets": [{"snoWorld": sno(9001, "World", "Test_World"),
                                      "snoMarkerSet": sno(9017, "MarkerSet", "Test_Listed_Set")}],
               "arLevelAreas": [sno(9061, "LevelArea", "Test_Far_Area")]}),
    );
    write(
        &root,
        "Subzone",
        "Test_Far",
        9021,
        json!({"arWorldMarkerSets": []}),
    );
    write(
        &root,
        "Actor",
        "Test_Actor",
        9050,
        json!({"snoAppearance": sno(9031, "Appearance", "Test_Rock")}),
    );
    write(&root, "Appearance", "Test_Tile_A", 9030, json!({}));
    write(&root, "Appearance", "Test_Rock", 9031, json!({}));
    write(&root, "Material", "Test_Ground", 9040, json!({}));

    let db = tmp.path().join("synthetic-map").join(registry::DB_FILE);
    index::run(
        &IndexRequest {
            db_path: &db,
            folder: &root,
            label: "Synthetic map",
            threads: Some(2),
            floats: false,
        },
        &AtomicBool::new(false),
        &|_: &Progress| {},
    )
    .expect("index run");
    let conn = schema::open_read(&db).unwrap();
    (tmp, root, conn)
}

fn instance(buf: &[u8], i: usize) -> ([f32; 10], u32) {
    let o = i * INSTANCE_BYTES;
    let mut v = [0f32; 10];
    for (k, x) in v.iter_mut().enumerate() {
        *x = f32::from_le_bytes(buf[o + k * 4..o + k * 4 + 4].try_into().unwrap());
    }
    let s = u32::from_le_bytes(buf[o + 40..o + 44].try_into().unwrap());
    (v, s)
}

fn close(a: [f32; 3], b: [f32; 3]) -> bool {
    a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-4)
}

#[test]
fn builds_world_areas() {
    let (_tmp, root, conn) = export();
    let worlds = map::worlds(&conn).unwrap();
    assert_eq!(worlds.len(), 1);
    assert_eq!((worlds[0].sno, worlds[0].scenes), (9001, 2));

    let src = Source::folder(&root);
    let shared = SharedPayloads::load(&src);
    let mut assets = Assets::new(&conn, &src, None, &shared);
    let overview = map::world_overview(&assets, &conn, 9001, None).unwrap();
    assert_eq!(overview.tiles.len(), 3);
    // territory outlines; one with too few points is dropped
    assert_eq!(overview.regions.len(), 1);
    assert_eq!(overview.regions[0].name, "Test_Territory");
    assert_eq!(overview.regions[0].points[2], [48.0, 90.0]);
    assert_eq!(overview.bounds, [0.0, 0.0, 1056.0, 96.0]);

    // global markers: only this world's, with their number, names and every gating condition
    {
        use codex_core::placement::{GlobalMarker, PortalInfo, Vec3};
        let gm = |world: i64, portal: Option<PortalInfo>| GlobalMarker {
            marker_set: Some(9018),
            actor: Some(9050),
            world: Some(world),
            level_area: None,
            condition: Some(9999),
            pos: Some(Vec3 {
                x: 40.0,
                y: 50.0,
                z: 2.0,
            }),
            data: Some("Portal".to_owned()),
            portal,
            entrance_name: None,
            visibility_condition: None,
        };
        let portal = PortalInfo {
            world: Some(9001),
            entrance: None,
            dest_subzone: None,
            dest_level_area: None,
            visibility_condition: Some(9018),
            gizmo_condition: Some(9018),
            objective_quest: None,
            archetype: None,
        };
        let globals = [gm(1234, None), gm(9001, Some(portal))];
        let o = map::world_overview(&assets, &conn, 9001, Some(&globals)).unwrap();
        assert_eq!(o.markers.len(), 1);
        let m = &o.markers[0];
        assert_eq!(m.index, 1);
        assert_eq!(m.name.as_deref(), Some("Test_Actor"));
        assert_eq!(m.set_name.as_deref(), Some("Test_Tile_A (Test_Ritual)"));
        assert_eq!(m.dest_name.as_deref(), Some("Test_World"));
        let roles: Vec<_> = m
            .conditions
            .iter()
            .map(|c| (c.role, c.sno, c.name.is_some()))
            .collect();
        assert_eq!(
            roles,
            vec![
                ("enabled", 9999, false),
                ("visible", 9018, true),
                ("usable", 9018, true)
            ]
        );
    }

    let spec = AreaSpec::World {
        world: 9001,
        x0: 0.0,
        y0: 0.0,
        nx: 2,
        ny: 1,
    };
    let area = map::build_area(&mut assets, &conn, &spec).unwrap();
    assert!(!area.interior);
    assert_eq!(area.bounds, [0.0, 0.0, 192.0, 96.0]);
    let tiles: Vec<_> = area.tiles.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(tiles, ["Test_Tile_A", "Test_Tile_B"]);
    let a = &area.tiles[0];
    assert_eq!((a.terrain, a.lines, a.sections.len()), (Some(9030), 1, 2));
    assert_eq!(a.sections[0].material, Some(9040));
    assert_eq!(a.sections[1].material, None);
    assert_eq!(a.subzones, ["Test_Zone"]);
    assert!(area.terrain_materials.contains_key(&9040));

    // tags: ground, the Game layer (Lighting skipped, Merged empty without an install), two zone sets
    let tags: Vec<_> = area
        .tags
        .iter()
        .map(|t| (t.key.as_str(), t.on, t.instances, t.labels))
        .collect();
    assert_eq!(
        tags,
        [
            ("terrain", true, 1, 0),
            ("layer:Game", true, 2, 2),
            ("zone:Test_Listed_Set", false, 1, 1),
            ("zone:Test_Zone (Game)", true, 1, 1),
        ]
    );
    assert_eq!(area.zone_sets, ["Test_Listed_Set", "Test_Zone (Game)"]);

    // positions are composed through the prefab: (20, 20, 5) + rotate90(2 × (1, 0, 0)) = (20, 22, 5)
    let mut points: Vec<[f32; 3]> = area.labels.iter().map(|l| l.p).collect();
    points.sort_by(|x, y| x.partial_cmp(y).unwrap());
    assert_eq!(points.len(), 4);
    assert!(close(points[0], [10.0, 10.0, 0.0]));
    assert!(close(points[1], [20.0, 22.0, 5.0]));
    assert!(close(points[2], [50.0, 50.0, 1.0]));
    assert!(close(points[3], [100.0, 10.0, 0.0]));

    // the instance buffer: 5 instances in 4 batches (model × tag), each pointing at a source
    assert_eq!(area.instance_count, 5);
    assert_eq!(area.instances.len(), 5 * INSTANCE_BYTES);
    assert_eq!(area.batches.len(), 4);
    let models: Vec<_> = area
        .models
        .iter()
        .map(|m| (m.sno, m.name.as_str()))
        .collect();
    assert_eq!(models, [(9030, "Test_Tile_A"), (9031, "Test_Rock")]);
    let prefab = (0..5)
        .map(|i| instance(&area.instances, i))
        .find(|(v, _)| close([v[0], v[1], v[2]], [20.0, 22.0, 5.0]))
        .expect("the prefab's actor");
    assert_eq!(&prefab.0[7..], &[2.0, 2.0, 2.0]);
    let src = &area.sources[prefab.1 as usize];
    assert_eq!(src.actor, 9050);
    assert_eq!(src.set, 9013);
    assert_eq!(
        area.chains[src.chain as usize],
        "Test_Tile_A (Game) › Test_Prefab"
    );
    assert_eq!(area.tags[src.tag as usize].key, "layer:Game");

    assert_eq!(area.problems.missing_files.get("Actor"), Some(&1));
    assert_eq!(area.problems.chunk_payloads.get("noInstall"), Some(&1));
}

#[test]
fn builds_scenes() {
    let (_tmp, root, conn) = export();
    let src = Source::folder(&root);
    let shared = SharedPayloads::load(&src);
    let mut assets = Assets::new(&conn, &src, None, &shared);
    let area = map::build_area(&mut assets, &conn, &AreaSpec::Scene { scene: 9002 }).unwrap();
    assert!(area.interior);
    assert_eq!(area.bounds, [0.0, 0.0, 96.0, 96.0]);
    assert_eq!(area.tiles.len(), 1);
    assert_eq!(area.tiles[0].size, 96.0);
    assert!(area.zone_sets.is_empty());
    // the Game layer's two markers and the name-attached layer's one, which starts off
    assert_eq!(area.labels.len(), 3);
    let ritual = area
        .tags
        .iter()
        .find(|t| t.key == "layer:Test_Ritual")
        .unwrap();
    assert!(!ritual.on);
    assert!(area.tags.iter().find(|t| t.key == "layer:Game").unwrap().on);

    let err = map::build_area(&mut assets, &conn, &AreaSpec::Scene { scene: 9001 }).unwrap_err();
    assert!(err.to_string().contains("isn't a Scene"), "{err}");
}

#[test]
fn caches_built_areas_on_disk() {
    use codex_core::areacache::AreaCache;
    let (tmp, root, conn) = export();
    let src = Source::folder(&root);
    let shared = SharedPayloads::load(&src);
    let mut assets = Assets::new(&conn, &src, None, &shared);
    let spec = AreaSpec::World {
        world: 9001,
        x0: 0.0,
        y0: 0.0,
        nx: 2,
        ny: 1,
    };
    let mut steps = Vec::new();
    let area = map::build_area_with(&mut assets, &conn, &spec, &mut |what, done, total| {
        steps.push((what.to_owned(), done, total))
    })
    .unwrap();
    // progress: each tile, then the ground colours
    assert_eq!(steps[0], ("tiles".to_owned(), 0, 2));
    assert!(steps.iter().any(|s| s.0 == "ground colours"));

    let cache = AreaCache::new(tmp.path().join("areas"), 1 << 20);
    let key = AreaCache::key(&spec, "stamp-1");
    assert!(cache.load(&key).is_none());
    cache.store(&key, &area).unwrap();
    let back = cache.load(&key).unwrap();
    assert_eq!(
        serde_json::to_value(&back).unwrap(),
        serde_json::to_value(&area).unwrap()
    );
    assert_eq!(back.instances, area.instances);
    // another stamp (a re-index, another install) misses
    assert_ne!(AreaCache::key(&spec, "stamp-2"), key);
    // a damaged file is dropped, not trusted
    let path = tmp.path().join("areas").join(format!("{key}.area"));
    std::fs::write(&path, b"HCAREA01 not zstd").unwrap();
    assert!(cache.load(&key).is_none());
    assert!(!path.exists());
    // the cap trims the oldest entries
    let tiny = AreaCache::new(tmp.path().join("tiny"), 1);
    tiny.store("a", &area).unwrap();
    assert_eq!(tiny.usage().1, 0);
}

#[test]
fn finds_and_locates_places() {
    use codex_core::mapfind::{find_places, locate_place};
    use codex_core::placement::{GlobalMarker, Vec3};
    let (_tmp, root, conn) = export();

    let names = |q: &str| -> Vec<(i64, String)> {
        find_places(&conn, q, 20)
            .unwrap()
            .into_iter()
            .map(|h| (h.sno, h.group))
            .collect()
    };
    // a name fragment finds level areas, ranked by how well they match; scenes and worlds too
    assert_eq!(names("isle"), vec![(9060, "LevelArea".to_owned())]);
    assert_eq!(
        names("test_tile"),
        vec![(9002, "Scene".to_owned()), (9003, "Scene".to_owned())]
    );
    assert_eq!(names("Test_World")[0], (9001, "World".to_owned()));
    // an SNO id finds that file; actors and marker sets aren't places
    assert_eq!(names("9061")[0], (9061, "LevelArea".to_owned()));
    assert!(names("Test_Actor").is_empty());
    assert!(names("  ").is_empty());

    let src = Source::folder(&root);
    let shared = SharedPayloads::load(&src);
    let assets = Assets::new(&conn, &src, None, &shared);
    let tiles = |sno: i64, globals: Option<&[GlobalMarker]>| {
        let loc = locate_place(&assets, &conn, globals, sno).unwrap();
        loc.spots
            .iter()
            .map(|s| (s.world, s.tiles.clone(), s.points.clone(), s.bounds))
            .collect::<Vec<_>>()
    };
    // a level area listed in a scene's level-area grid: that scene's tile
    assert_eq!(
        tiles(9060, None),
        vec![(9001, vec![[0.0, 0.0]], vec![], [0.0, 0.0, 96.0, 96.0])]
    );
    // a level area named by a world tile's scene spec
    assert_eq!(
        tiles(9061, None),
        vec![(9001, vec![[960.0, 0.0]], vec![], [960.0, 0.0, 1056.0, 96.0])]
    );
    // a subzone: its tiles, and the tiles of its level areas
    assert_eq!(
        tiles(9020, None)[0].1,
        vec![[0.0, 0.0], [96.0, 0.0], [960.0, 0.0]]
    );
    // a scene: every tile that uses it
    assert_eq!(tiles(9003, None)[0].1, vec![[96.0, 0.0], [960.0, 0.0]]);
    // a global marker in the level area adds its point
    let marker = GlobalMarker {
        marker_set: None,
        actor: Some(9050),
        world: Some(9001),
        level_area: Some(9060),
        condition: None,
        pos: Some(Vec3 {
            x: 40.0,
            y: 50.0,
            z: 2.0,
        }),
        data: Some("Portal".to_owned()),
        portal: None,
        entrance_name: None,
        visibility_condition: None,
    };
    let with_marker = tiles(9060, Some(std::slice::from_ref(&marker)));
    assert_eq!(with_marker[0].2, vec![[40.0, 50.0, 2.0]]);

    // a world is its own spot, with no tiles
    let world = locate_place(&assets, &conn, None, 9001).unwrap();
    assert_eq!(world.spots.len(), 1);
    assert!(world.spots[0].tiles.is_empty() && !world.standalone_scene);
    // an actor isn't a place
    let err = locate_place(&assets, &conn, None, 9050).unwrap_err();
    assert!(
        err.to_string()
            .contains("isn't a world, zone, level area or scene"),
        "{err}"
    );
}

#[test]
fn finds_the_world_of_a_world_coordinate_set() {
    let (_tmp, _root, conn) = export();
    // the Subzone lists Test_Listed_Set next to Test_World
    assert!(codex_core::placement::is_world_set(&conn, 9017).unwrap());
    assert_eq!(
        codex_core::placement::world_of_set(&conn, 9017).unwrap(),
        Some(9001)
    );
    // a set no Subzone lists has no world
    assert_eq!(
        codex_core::placement::world_of_set(&conn, 9010).unwrap(),
        None
    );
}

#[test]
fn lists_what_is_near_a_spot() {
    use codex_core::nearspot::{self, SpotQuery};
    let (_tmp, root, conn) = export();
    let src = Source::folder(&root);
    // the rotated prefab in the Game layer stands at (20, 20, 5), facing +y
    let r = nearspot::near(
        &conn,
        &src,
        &SpotQuery {
            world: Some(9001),
            scene: None,
            at: [20.0, 20.0, 5.0],
            radius: 15.0,
            anchor: Some((9010, 0)),
        },
    )
    .unwrap();
    let origin = r.origin.as_ref().expect("the prefab");
    assert_eq!(origin.target.name.as_deref(), Some("Test_Prefab"));
    assert!((origin.facing - 90.0).abs() < 1e-6, "{}", origin.facing);
    let got: Vec<(String, String, String)> = r
        .items
        .iter()
        .map(|i| {
            (
                i.target.name.clone().unwrap_or_default(),
                format!("{:.1}", i.distance),
                format!("{:.1}", i.dz),
            )
        })
        .collect();
    assert_eq!(
        got,
        [
            ("Test_Actor".into(), "2.0".into(), "0.0".into()),
            ("Test_Actor".into(), "14.1".into(), "-5.0".into()),
        ],
        "the actor inside the prefab, then the one beside it; the missing actor isn't listed"
    );
    assert_eq!(r.items[0].chain, "Test_Tile_A (Game) › Test_Prefab");
    // the actor 2 m along +y lies on the facing line
    assert_eq!(r.along.len(), 1);
    assert!(r.along[0].ahead && r.along[0].off < 1e-6);

    // a marker of a world-coordinate set gives its world and position
    assert_eq!(
        nearspot::marker_spot(&conn, &src, 9017, 0).unwrap(),
        (9001, [100.0, 10.0, 0.0])
    );
    assert!(nearspot::marker_spot(&conn, &src, 9010, 0).is_err());
}

#[test]
fn matches_pin_rows_to_spots() {
    use codex_core::pins;
    let (_tmp, root, conn) = export();
    let src = Source::folder(&root);
    let keys: Vec<String> = [
        "12, 34",
        "Subzone/Test_Zone",
        "test_isle_area",
        "Test_Nowhere",
        "",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let got = pins::match_rows(&conn, &src, None, Some(9001), &keys).unwrap();
    type Row = (String, String, i64);
    let summary: Vec<(&str, Vec<Row>)> = got
        .iter()
        .map(|m| {
            (
                m.status,
                m.candidates
                    .iter()
                    .map(|c| {
                        (
                            c.kind.clone(),
                            format!("{:.0},{:.0}", c.p[0], c.p[1]),
                            c.world,
                        )
                    })
                    .collect(),
            )
        })
        .collect();
    assert_eq!(
        summary[0],
        (
            "matched",
            vec![("coordinates".into(), "12,34".into(), 9001)]
        )
    );
    assert_eq!(summary[1].0, "matched", "{summary:?}");
    assert_eq!(summary[1].1[0].0, "file");
    assert_eq!(summary[1].1[0].2, 9001);
    assert_eq!(
        summary[2].0, "matched",
        "a place by its name, case ignored: {summary:?}"
    );
    assert_eq!(summary[2].1[0].0, "place");
    assert_eq!(summary[3], ("unmatched", vec![]));
    assert_eq!(summary[4], ("unmatched", vec![]));
    // bare coordinates need a world
    let none = pins::match_rows(&conn, &src, None, None, &keys[..1]).unwrap();
    assert_eq!(none[0].status, "unmatched");
}
