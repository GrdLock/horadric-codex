//! Detective tools on the invented build in `fixtures/synthetic/build-a`: neighbouring ids, raw values, dangling
//! references and files nothing references.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use codex_core::detective;
use codex_core::index::{self, IndexRequest, Progress};
use codex_core::source::Source;
use codex_core::{registry, schema};
use rusqlite::Connection;

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/synthetic/build-a")
}

fn indexed() -> (tempfile::TempDir, Connection) {
    let tmp = tempfile::tempdir().unwrap();
    let db = tmp.path().join("synthetic-a").join(registry::DB_FILE);
    index::run(
        &IndexRequest {
            db_path: &db,
            folder: &fixture(),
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

#[test]
fn neighbouring_ids() {
    let (_tmp, conn) = indexed();
    let n = detective::neighbours(&conn, 9005, 2, None, None).unwrap();
    let ids: Vec<i64> = n.rows.iter().map(|r| r.sno).collect();
    assert_eq!(ids, vec![9003, 9004, 9005, 9006, 9010]);
    assert_eq!(n.before, 2);
    assert!(n.rows.iter().all(|r| r.new.is_none()));
    // an id the build doesn't know still has neighbours; unexported and encrypted ids are listed too
    let n = detective::neighbours(&conn, 9150, 1, None, None).unwrap();
    let rows: Vec<(i64, bool, bool)> = n
        .rows
        .iter()
        .map(|r| (r.sno, r.file.is_some(), r.encrypted))
        .collect();
    assert_eq!(rows, vec![(9100, false, true), (9200, false, false)]);
    // one group only
    let n = detective::neighbours(&conn, 9001, 3, Some("quest"), None).unwrap();
    assert_eq!(
        n.rows.iter().map(|r| r.sno).collect::<Vec<_>>(),
        vec![9001, 9300]
    );
    assert!(detective::neighbours(&conn, 9001, 3, Some("NoSuchGroup"), None).is_err());
}

#[test]
fn raw_values_with_their_fields() {
    let (_tmp, conn) = indexed();
    let v = detective::value_files(&conn, &Source::folder(fixture()), "4242", None, 0, 50).unwrap();
    assert_eq!((v.kind, v.total), ("integer", 2));
    let found: Vec<(&str, Vec<String>)> = v
        .files
        .iter()
        .map(|f| (f.file.group.as_str(), f.paths.clone()))
        .collect();
    assert_eq!(found.len(), 2);
    assert!(
        found
            .iter()
            .all(|(_, paths)| paths.iter().any(|p| p.ends_with(".nCount")))
    );
    let v = detective::value_files(
        &conn,
        &Source::folder(fixture()),
        "4242",
        Some("World"),
        0,
        50,
    )
    .unwrap();
    assert_eq!((v.total, v.files.len()), (1, 1));
    // decimals match at 6 significant digits
    let v =
        detective::value_files(&conn, &Source::folder(fixture()), "0.125", None, 0, 50).unwrap();
    assert_eq!((v.kind, v.total), ("float", 1));
    assert!(v.files[0].paths[0].ends_with(".flRadius"));
    assert!(
        detective::value_files(&conn, &Source::folder(fixture()), "lantern", None, 0, 50).is_err()
    );
}

#[test]
fn dangling_references() {
    let (_tmp, conn) = indexed();
    let d = detective::dangling(&conn, None, None, None, 0, 100).unwrap();
    let mut rows: Vec<(i64, &str)> = d.rows.iter().map(|r| (r.sno, r.status)).collect();
    rows.sort();
    assert_eq!(
        rows,
        vec![
            (9100, "encrypted"),
            (9200, "notExported"),
            (9300, "replaced"),
            (9999, "missing")
        ]
    );
    assert!(d.rows.iter().all(|r| r.sources == 1 && r.sample.len() == 1));
    let enc = d.rows.iter().find(|r| r.sno == 9100).unwrap();
    assert!(enc.key_id.is_some());
    let only = detective::dangling(&conn, Some("missing"), None, None, 0, 100).unwrap();
    assert_eq!(only.total, 1);
    assert_eq!(only.statuses.len(), 4, "the status counts cover everything");
    assert!(detective::dangling(&conn, Some("gone"), None, None, 0, 100).is_err());
    // a text filter matches the SNO id (or part of a name or group)
    let by_id = detective::dangling(&conn, None, None, Some("9300"), 0, 100).unwrap();
    assert_eq!(by_id.rows.iter().map(|r| r.sno).collect::<Vec<_>>(), [9300]);
    assert_eq!(by_id.groups.iter().map(|g| g.files).sum::<usize>(), 1);
}

#[test]
fn files_nothing_references() {
    let (_tmp, conn) = indexed();
    let o = detective::orphans(&conn, None, false, 0, 100).unwrap();
    // StringLists belong to entities and the GameBalance table is used through GBIDs; the texture is only
    // reached through an image handle and the item through nothing
    let names: Vec<&str> = o.rows.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(names, vec!["Test_Lantern", "Test_Icons"]);
    assert_eq!(o.total, 2);
    assert!(o.groups.iter().all(|g| !g.by_type));
    let o = detective::orphans(&conn, Some("texture"), false, 0, 100).unwrap();
    assert_eq!(o.total, 1);
}
