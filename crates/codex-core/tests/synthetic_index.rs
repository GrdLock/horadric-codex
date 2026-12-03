//! End-to-end indexing of the invented build in `fixtures/synthetic/build-a`.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use codex_core::extract::status;
use codex_core::index::{self, IndexRequest, Progress};
use codex_core::search::{self, HitKind};
use codex_core::source::Source;
use codex_core::{registry, schema};
use rusqlite::Connection;

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/synthetic/build-a")
}

fn run(db: &Path, cancel: bool) -> index::Summary {
    let flag = AtomicBool::new(cancel);
    let folder = fixture();
    index::run(
        &IndexRequest {
            db_path: db,
            folder: &folder,
            label: "Synthetic A",
            threads: Some(2),
            floats: true,
        },
        &flag,
        &|_: &Progress| {},
    )
    .expect("index run")
}

fn ref_status(conn: &Connection, src_sno: i64, dst: i64) -> i64 {
    conn.query_row(
        "SELECT r.status FROM sno_ref r JOIN file f ON f.id = r.src WHERE f.sno = ?1 AND r.dst = ?2",
        [src_sno, dst],
        |r| r.get(0),
    )
    .expect("reference exists")
}

fn kinds(results: &search::Results) -> Vec<(HitKind, String)> {
    results
        .hits
        .iter()
        .map(|h| (h.kind, h.file.name.clone()))
        .collect()
}

#[test]
fn indexes_resolves_and_searches() {
    let tmp = tempfile::tempdir().unwrap();
    let db = tmp.path().join("synthetic-a").join(registry::DB_FILE);

    let summary = run(&db, false);
    assert_eq!(summary.state, "ready");
    assert_eq!(summary.files, 8);
    assert_eq!(summary.files_parsed, 8);
    assert_eq!(summary.errors, 0);

    let conn = schema::open_read(&db).unwrap();

    // Every reference status.
    assert_eq!(ref_status(&conn, 9001, 9002), status::OK);
    assert_eq!(ref_status(&conn, 9001, 9003), status::OK);
    assert_eq!(ref_status(&conn, 9001, 9100), status::ENCRYPTED);
    assert_eq!(ref_status(&conn, 9001, 9300), status::REPLACED);
    assert_eq!(ref_status(&conn, 9001, 9200), status::NOT_EXPORTED);
    assert_eq!(ref_status(&conn, 9001, 9999), status::MISSING);

    // Marker handles, GBIDs, handles, strings, labels, images.
    let marker: (i64, i64) = conn
        .query_row("SELECT marker_set, nid FROM marker_ref", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(marker, (9003, 2));
    let gb_rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM gb_row WHERE gb_type = 7", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(gb_rows, 2);
    let image: (i64, i64) = conn
        .query_row("SELECT handle, frame FROM image", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(image, (7777, 1));
    let signal: String = conn
        .query_row("SELECT value FROM str_link", [], |r| r.get(0))
        .unwrap();
    assert_eq!(signal, "Test_Signal");

    // StringLists link to their entities and give display names.
    let display: Option<String> = conn
        .query_row("SELECT display FROM file WHERE sno = 9001", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(display.as_deref(), Some("The Alpha Errand"));
    let display: Option<String> = conn
        .query_row("SELECT display FROM file WHERE sno = 9006", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(display.as_deref(), Some("Humming Lantern"));

    // Degrees: the quest references 6 distinct targets and is referenced by the world.
    let (out_deg, in_deg): (i64, i64) = conn
        .query_row(
            "SELECT out_deg, in_deg FROM file WHERE sno = 9001",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!((out_deg, in_deg), (6, 1));

    // Search: SNO id, name fragment, display name, text phrase, raw number, float, GBID by name, label hash.
    let r = search::search(&conn, "9001", 50).unwrap();
    assert_eq!(kinds(&r)[0], (HitKind::Sno, "QST_Test_Alpha".into()));
    let r = search::search(&conn, "test_alp", 50).unwrap();
    assert!(kinds(&r).contains(&(HitKind::NameContains, "QST_Test_Alpha".into())));
    let r = search::search(&conn, "alpha errand", 50).unwrap();
    assert!(kinds(&r).contains(&(HitKind::Display, "QST_Test_Alpha".into())));
    let r = search::search(&conn, "humming lantern to", 50).unwrap();
    let text = r
        .hits
        .iter()
        .find(|h| h.kind == HitKind::Text)
        .expect("text hit");
    assert_eq!(text.file.name, "Quest_QST_Test_Alpha");
    assert_eq!(text.entity.as_ref().map(|e| e.sno), Some(9001));
    assert!(
        text.detail
            .as_deref()
            .unwrap()
            .contains("\u{2}humming\u{3}")
    );
    let r = search::search(&conn, "4242", 50).unwrap();
    let mut numbers: Vec<_> = r
        .hits
        .iter()
        .filter(|h| h.kind == HitKind::Number)
        .map(|h| h.file.sno)
        .collect();
    numbers.sort();
    assert_eq!(numbers, vec![9001, 9002]);
    let r = search::search(&conn, "0.125", 50).unwrap();
    assert!(kinds(&r).contains(&(HitKind::Float, "QST_Test_Alpha".into())));
    let r = search::search(&conn, "Beta_Row", 50).unwrap();
    assert!(kinds(&r).contains(&(HitKind::Gbid, "TestBalance".into())));
    let r = search::search(&conn, "PhaseOneDescription", 50).unwrap();
    assert!(kinds(&r).contains(&(HitKind::LabelHash, "Quest_QST_Test_Alpha".into())));
    assert!(kinds(&r).contains(&(HitKind::Handle, "QST_Test_Alpha".into())));

    // Exact keys: Group/Name, an SNO id, a unique internal name and a GameBalance row name each name one file.
    let exact = |q: &str| search::search(&conn, q, 50).unwrap().exact.map(|f| f.sno);
    let r = search::search(&conn, "quest/qst_test_alpha", 50).unwrap();
    assert_eq!(kinds(&r)[0], (HitKind::Name, "QST_Test_Alpha".into()));
    assert_eq!(r.exact.map(|f| f.sno), Some(9001));
    assert_eq!(exact("9001"), Some(9001));
    assert_eq!(exact("QST_Test_Alpha"), Some(9001));
    let balance_sno: i64 = conn
        .query_row("SELECT sno FROM file WHERE name = 'TestBalance'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(exact("Beta_Row"), Some(balance_sno));
    assert_eq!(exact("test_alp"), None);
    assert_eq!(exact("Item/QST_Test_Alpha"), None);
    assert_eq!(
        codex_core::entity::resolve(&conn, "beta_row").unwrap(),
        Some(balance_sno)
    );

    // The header count includes GameBalance row references (nothing points at the table's SNO itself).
    let header = codex_core::entity::header(&conn, balance_sno)
        .unwrap()
        .unwrap();
    assert_eq!(header.file.as_ref().unwrap().in_deg, 0);
    assert!(header.referenced_by >= 1);
    let quest = codex_core::entity::header(&conn, 9001).unwrap().unwrap();
    assert_eq!(quest.referenced_by, 1);

    // Edge reconciliation against the fixture's outgoingSnoReferences.json.
    let report = index::validate_edges(&conn, &Source::folder(fixture())).unwrap();
    assert_eq!((report.theirs, report.ours, report.both), (7, 7, 7));
    drop(conn);

    // A second run re-reads nothing.
    let again = run(&db, false);
    assert_eq!((again.files_parsed, again.files_unchanged), (0, 8));
}

#[test]
fn cancel_then_resume_matches_a_clean_run() {
    let tmp = tempfile::tempdir().unwrap();
    let clean = tmp.path().join("clean").join(registry::DB_FILE);
    let resumed = tmp.path().join("resumed").join(registry::DB_FILE);

    run(&clean, false);
    let cancelled = run(&resumed, true);
    assert_eq!(cancelled.state, "cancelled");
    let finished = run(&resumed, false);
    assert_eq!(finished.state, "ready");

    let counts = |db: &Path| -> Vec<i64> {
        let conn = schema::open_read(db).unwrap();
        [
            "file",
            "sno_ref",
            "gbid_ref",
            "marker_ref",
            "hash_link",
            "str_link",
            "gb_row",
            "label",
            "image",
            "num",
            "numf",
            "strlist",
        ]
        .iter()
        .map(|t| {
            conn.query_row(&format!("SELECT COUNT(*) FROM {t}"), [], |r| r.get(0))
                .unwrap()
        })
        .collect()
    };
    assert_eq!(counts(&clean), counts(&resumed));
}
