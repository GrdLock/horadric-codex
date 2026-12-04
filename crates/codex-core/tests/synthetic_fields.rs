//! Field queries over the invented build in `fixtures/synthetic/build-a`.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use codex_core::fieldquery::{self, FieldQuery};
use codex_core::index::{self, IndexRequest, Progress};
use codex_core::source::Source;
use codex_core::{registry, schema};

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/synthetic/build-a")
}

#[test]
fn field_queries_read_the_group_files() {
    let tmp = tempfile::tempdir().unwrap();
    let db = tmp.path().join("syn").join(registry::DB_FILE);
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
    .unwrap();
    let conn = schema::open_read(&db).unwrap();
    let src = Source::folder(fixture());
    let cancel = AtomicBool::new(false);
    let run = |text: &str| {
        let q = FieldQuery::parse(text).unwrap();
        fieldquery::run(&conn, &src, &q, 100, &cancel, &|_, _| {}).unwrap()
    };

    // a plain value read from every Quest file
    let r = run("Quest.eQuestType = 0");
    assert_eq!((r.total, r.group_files, r.scanned), (1, 1, 1));
    assert_eq!(r.files[0].file.sno, 9001);
    assert_eq!(r.files[0].matches[0].path, ".eQuestType");
    assert!(r.narrowed_by.is_none());

    // a reference by Group/Name: the index picks the files
    let r = run("Quest.snoWorld = World/Test_World");
    assert_eq!(r.total, 1);
    assert_eq!(r.files[0].matches[0].value, "World/Test_World");
    assert!(
        r.narrowed_by
            .as_deref()
            .unwrap()
            .starts_with("files referencing")
    );

    // a partial path into an array, matched by SNO id
    let r = run("Quest.arLinks[].snoTarget = 9300");
    assert_eq!(r.total, 1);
    assert_eq!(r.files[0].matches[0].path, ".arLinks[1].snoTarget");

    // comparisons; a partial path matches at any depth
    assert_eq!(run("Quest.tStart.nID >= 2").total, 1);
    let r = run("Quest.nID < 0");
    assert_eq!(r.files[0].matches[0].path, ".tNoStart.nID");
    assert_eq!(run("Quest.nID > 5").total, 0);

    assert!(!r.cancelled);

    // stopped before reading: nothing read, and the result says so
    let stopped = AtomicBool::new(true);
    let q = FieldQuery::parse("Quest.eQuestType = 0").unwrap();
    let r = fieldquery::run(&conn, &src, &q, 100, &stopped, &|_, _| {}).unwrap();
    assert!(r.cancelled && r.scanned == 0 && r.files.is_empty());

    // unknown group
    let q = FieldQuery::parse("Nope.x = 1").unwrap();
    assert!(fieldquery::run(&conn, &src, &q, 10, &cancel, &|_, _| {}).is_err());

    // the builder's field list
    let fields = fieldquery::group_fields(&conn, &src, "Quest", 50).unwrap();
    assert_eq!(fields.sampled, 1);
    let kind = |p: &str| {
        fields
            .fields
            .iter()
            .find(|f| f.path == p)
            .map(|f| f.kind)
            .unwrap_or("absent")
    };
    assert_eq!(kind("eQuestType"), "number");
    assert_eq!(kind("arLinks[].snoTarget"), "reference");
    assert_eq!(kind("snoWorld"), "reference");
}
