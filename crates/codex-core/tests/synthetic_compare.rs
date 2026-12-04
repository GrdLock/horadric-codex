//! Comparing two builds: the invented build in `fixtures/synthetic/build-a`, and a copy of it changed at test
//! time (one file only re-hashed, a StringList edited, a marker renumbered, a texture removed, a world renamed
//! and an item added that references an SNO nothing exports).

use codex_core::noise::NoiseRules;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use codex_core::compare::{self, FieldPhase, Filter};
use codex_core::index::{self, IndexRequest, Progress};
use codex_core::markerdiff;
use codex_core::patterns::{self, PatternFilter};
use codex_core::reports::{self, RefReportKind};
use codex_core::source::Source;
use codex_core::{registry, schema};
use serde_json::{Value, json};

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/synthetic/build-a")
}

fn copy_tree(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let dest = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_tree(&entry.path(), &dest);
        } else {
            fs::copy(entry.path(), dest).unwrap();
        }
    }
}

fn edit(root: &Path, rel: &str, change: impl FnOnce(&mut Value)) {
    let path = root.join(rel);
    let mut v: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    change(&mut v);
    fs::write(&path, serde_json::to_vec_pretty(&v).unwrap()).unwrap();
}

fn index_into(builds: &Path, id: &str, folder: &Path, label: &str) {
    index::run(
        &IndexRequest {
            db_path: &registry::db_path(builds, id),
            folder,
            label,
            threads: Some(2),
            floats: true,
        },
        &AtomicBool::new(false),
        &|_: &Progress| {},
    )
    .expect("index run");
}

fn make_build_b(dir: &Path) {
    copy_tree(&fixture(), dir);
    // Only an ignored key changes: different bytes, same content.
    edit(dir, "base/meta/Item/Test_Lantern.itm.json", |v| {
        v["__typeHash__"] = json!(999);
    });
    // A real text change and a new label.
    edit(
        dir,
        "enUS_Text/meta/StringList/Item_Test_Lantern.stl.json",
        |v| {
            let rows = v["arStrings"].as_array_mut().unwrap();
            rows[1]["szText"] = json!("It hums when nobody is listening.");
            rows.push(json!({"__type__": "StringTableEntry", "szLabel": "Lore", "szText": "Invented lore.", "hLabel": 1}));
        },
    );
    // Marker IDs are renumbered between builds: noise.
    edit(
        dir,
        "base/meta/MarkerSet/Test_Markers (Public).mrk.json",
        |v| {
            v["tMarkerSet"][0]["nID"] = json!(7);
        },
    );
    fs::remove_file(dir.join("base/meta/Texture/Test_Icons.tex.json")).unwrap();
    fs::rename(
        dir.join("base/meta/World/Test_World.wrl.json"),
        dir.join("base/meta/World/Test_World_Renamed.wrl.json"),
    )
    .unwrap();
    fs::write(
        dir.join("base/meta/Item/Test_Brand_New.itm.json"),
        serde_json::to_vec_pretty(&json!({
            "__fileName__": "base/meta/Item/Test_Brand_New.itm",
            "__snoID__": 9099,
            "__type__": "ItemDefinition",
            "__typeHash__": 182,
            "__synthetic__": true,
            "snoActor": {
                "__raw__": 9998,
                "__group__": 1,
                "__type__": "DT_SNO",
                "__typeHash__": 1,
                "groupName": "Actor",
                "name": null
            }
        }))
        .unwrap(),
    )
    .unwrap();
}

#[test]
fn compares_two_builds() {
    let tmp = tempfile::tempdir().unwrap();
    let builds = tmp.path().join("builds");
    let src_b = tmp.path().join("src-b");
    make_build_b(&src_b);
    index_into(&builds, "syn-a", &fixture(), "Synthetic A");
    index_into(&builds, "syn-b", &src_b, "Synthetic B");
    let compare_dir = tmp.path().join("compare");

    let db = compare::ensure(&builds, &compare_dir, "syn-a", "syn-b").unwrap();
    let conn = compare::open_read(&db).unwrap();
    let s = compare::summary(&conn, &NoiseRules::default()).unwrap();
    assert_eq!(s.a.label, "Synthetic A");
    assert_eq!(
        (
            s.totals.modified,
            s.totals.added,
            s.totals.removed,
            s.totals.renamed
        ),
        (3, 1, 1, 1)
    );
    assert_eq!(s.totals.pending, 3);
    let art_texture = s.groups.iter().find(|g| g.group == "Texture").unwrap();
    assert!(art_texture.art);
    assert_eq!(art_texture.counts.removed, 1);

    let renamed = compare::changes(
        &conn,
        &Filter {
            status: Some(compare::status::RENAMED),
            ..Filter::default()
        },
        0,
        10,
    )
    .unwrap();
    assert_eq!(renamed.total, 1);
    let r = &renamed.rows[0];
    assert_eq!(r.name, "Test_World_Renamed");
    assert!(r.content_same && !r.case_only);
    assert_eq!(r.diff_state, "none");
    drop(conn);

    // Field pass.
    let progress = compare::run_fields(
        &compare::FieldRequest {
            rules: &NoiseRules::default(),
            db_path: &db,
            a_root: &Source::folder(fixture()),
            b_root: &Source::folder(&src_b),
            threads: Some(2),
        },
        &AtomicBool::new(false),
        &|_| {},
    )
    .unwrap();
    assert_eq!(progress.phase, FieldPhase::Done);
    assert_eq!((progress.files_total, progress.errors), (3, 0));

    let conn = compare::open_read(&db).unwrap();
    let s = compare::summary(&conn, &NoiseRules::default()).unwrap();
    assert_eq!((s.totals.real, s.totals.noise, s.totals.same), (1, 1, 1));
    let verdict_of = |name: &str| {
        let page = compare::changes(
            &conn,
            &Filter {
                text: Some(name.into()),
                art: true,
                ..Filter::default()
            },
            0,
            10,
        )
        .unwrap();
        page.rows[0].clone()
    };
    let lantern = compare::changes(
        &conn,
        &Filter {
            group: Some("Item".into()),
            ..Filter::default()
        },
        0,
        10,
    )
    .unwrap();
    let names: Vec<_> = lantern
        .rows
        .iter()
        .map(|c| (c.name.as_str(), c.status, c.verdict))
        .collect();
    assert_eq!(
        names,
        vec![
            ("Test_Brand_New", "added", None),
            ("Test_Lantern", "modified", Some("same"))
        ]
    );

    let markers = verdict_of("Test_Markers");
    assert_eq!(markers.verdict, Some("noise"));
    let fd = compare::file_diff(&conn, markers.id).unwrap().unwrap();
    assert_eq!(fd.rows.len(), 1);
    assert_eq!(fd.rows[0].path, ".tMarkerSet[].nID");
    assert_eq!(fd.rows[0].noise.as_deref(), Some("marker ID"));

    // Markers: the set is compared marker by marker; a renumbered ID isn't a marker change.
    assert_eq!(markerdiff::pending(&conn).unwrap(), 1);
    assert!(
        markerdiff::marker_file(&conn, markers.id)
            .unwrap()
            .unwrap()
            .pending
    );
    let mp = markerdiff::run_markers(
        &compare::FieldRequest {
            rules: &NoiseRules::default(),
            db_path: &db,
            a_root: &Source::folder(fixture()),
            b_root: &Source::folder(&src_b),
            threads: Some(2),
        },
        &AtomicBool::new(false),
        &|_| {},
    )
    .unwrap();
    assert_eq!(
        (mp.phase, mp.files_total, mp.errors),
        (FieldPhase::Done, 1, 0)
    );
    assert_eq!(markerdiff::pending(&conn).unwrap(), 0);
    let mf = markerdiff::marker_file(&conn, markers.id).unwrap().unwrap();
    assert!(!mf.pending && mf.diff.is_empty());
    assert!(mf.diff.markers_a > 0 && mf.diff.markers_a == mf.diff.markers_b);
    let report = markerdiff::marker_report(&conn, false, None).unwrap();
    assert_eq!((report.compared, report.sets.len()), (1, 0));
    // other files aren't marker sets
    assert!(
        markerdiff::marker_file(&conn, verdict_of("Item_Test_Lantern").id)
            .unwrap()
            .is_none()
    );

    // Only real changes are listed by default; the StringList is the one.
    let real = compare::changes(
        &conn,
        &Filter {
            verdict: Some("real".into()),
            ..Filter::default()
        },
        0,
        10,
    )
    .unwrap();
    assert_eq!(real.total, 1);
    let stl = &real.rows[0];
    assert_eq!(stl.name, "Item_Test_Lantern");

    // Patterns group the files with real changes: here one StringList with its text edit and new label.
    let report = patterns::patterns(&conn, &PatternFilter::default()).unwrap();
    assert_eq!((report.files, report.patterns), (1, 1));
    let g = &report.groups[0];
    assert_eq!(g.group, "StringList");
    let p = &g.patterns[0];
    assert_eq!(p.files[0].name, "Item_Test_Lantern");
    assert!(!p.parts.is_empty() && p.parts.len() <= patterns::SIGNATURE_ROWS);
    // the noise-only MarkerSet and the same-content item aren't grouped
    let all = patterns::patterns(
        &conn,
        &PatternFilter {
            art: true,
            fields_only: true,
            ..PatternFilter::default()
        },
    )
    .unwrap();
    assert_eq!(all.files, 1);
    assert!(
        all.groups[0].patterns[0]
            .parts
            .iter()
            .all(|p| p.old.is_empty())
    );

    // Noise rules as their own entries: the renumbered marker ID, in a file that changed only in noise.
    let noise = patterns::noise_patterns(
        &conn,
        &PatternFilter {
            art: true,
            ..PatternFilter::default()
        },
    )
    .unwrap();
    assert_eq!((noise.files, noise.rows), (1, 1));
    let n = &noise.patterns[0];
    assert_eq!(
        (n.rule.as_str(), n.field.as_str()),
        ("marker ID", "tMarkerSet[].nID")
    );
    assert_eq!((n.files, n.noise_only), (1, 1));
    assert_eq!(n.samples[0].group, "MarkerSet");
    assert!(n.why.contains(".tMarkerSet[].nID$"));
    assert_eq!(n.values[0].new, "7");

    let dir = builds.clone();
    let conn_a = schema::open_read(&registry::db_path(&dir, "syn-a")).unwrap();
    let conn_b = schema::open_read(&registry::db_path(&dir, "syn-b")).unwrap();
    let sd = compare::string_diff(&conn_a, &conn_b, stl.sno_a, stl.sno_b).unwrap();
    assert_eq!(sd.unchanged, 2); // Name and Tooltip
    let labels: Vec<_> = sd
        .changes
        .iter()
        .map(|c| (c.label.as_str(), c.old.is_some(), c.new.is_some()))
        .collect();
    assert_eq!(labels, vec![("Flavor", true, true), ("Lore", false, true)]);

    // Watch lists sort the matching files by what happened to them.
    let w =
        reports::watch_report(&conn, &conn_a, &conn_b, "lantern|brand_new|icons", false).unwrap();
    let names = |v: &[reports::FileRef]| v.iter().map(|f| f.name.clone()).collect::<Vec<_>>();
    assert_eq!(names(&w.added), vec!["Test_Brand_New"]);
    assert_eq!(names(&w.real), vec!["Item_Test_Lantern"]);
    // the re-hashed item is the same content; the removed texture is an art group, left out
    assert_eq!((w.format, w.identical, w.removed.len()), (1, 0, 0));
    let w = reports::watch_report(&conn, &conn_a, &conn_b, "icons", true).unwrap();
    assert_eq!(names(&w.removed), vec!["Test_Icons"]);
    assert!(reports::watch_report(&conn, &conn_a, &conn_b, "(", false).is_err());

    // Reference reports: the new item is referenced by nothing and points at an SNO no build exports.
    let r = reports::ref_report(
        &conn,
        &conn_a,
        &conn_b,
        RefReportKind::Unreferenced,
        None,
        false,
    )
    .unwrap();
    assert_eq!(
        r.files
            .iter()
            .map(|f| f.file.name.as_str())
            .collect::<Vec<_>>(),
        vec!["Test_Brand_New"]
    );
    let r = reports::ref_report(
        &conn,
        &conn_a,
        &conn_b,
        RefReportKind::NewDangling,
        None,
        false,
    )
    .unwrap();
    assert_eq!(r.total, 1);
    let d = &r.dangling[0];
    assert_eq!(
        (d.target.sno, d.status, d.sources_total),
        (9998, "missing", 1)
    );
    assert_eq!(d.sources[0].name, "Test_Brand_New");
    // no modified file changed its references (the renamed world kept its content)
    let r = reports::ref_report(
        &conn,
        &conn_a,
        &conn_b,
        RefReportKind::RefsChanged,
        None,
        true,
    )
    .unwrap();
    assert_eq!(r.total, 0);

    // Running again finds nothing left to do, and re-pairing keeps the field diffs.
    drop(conn);
    let again = compare::run_fields(
        &compare::FieldRequest {
            rules: &NoiseRules::default(),
            db_path: &db,
            a_root: &Source::folder(fixture()),
            b_root: &Source::folder(&src_b),
            threads: Some(2),
        },
        &AtomicBool::new(false),
        &|_| {},
    )
    .unwrap();
    assert_eq!(again.files_total, 0);
}

#[test]
fn refuses_the_same_build_twice() {
    let tmp = tempfile::tempdir().unwrap();
    assert!(compare::ensure(tmp.path(), tmp.path(), "x", "x").is_err());
}
