//! Snapshots of the invented build in `fixtures/synthetic/build-a`: pack a copy of it, then read, look up and
//! re-index the build with its folder gone.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use codex_core::doc::DocCache;
use codex_core::index::{self, IndexRequest, Progress};
use codex_core::snapshot::{self, Snapshot};
use codex_core::source::Source;
use codex_core::{detective, entity, registry, schema};

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/synthetic/build-a")
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let dest = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &dest);
        } else {
            fs::copy(e.path(), &dest).unwrap();
        }
    }
}

fn index_build(db: &Path, folder: &Path) -> index::Summary {
    index::run(
        &IndexRequest {
            db_path: db,
            folder,
            label: "Synthetic A",
            threads: Some(2),
            floats: true,
        },
        &AtomicBool::new(false),
        &|_: &Progress| {},
    )
    .expect("index run")
}

fn info(builds: &Path) -> registry::BuildInfo {
    registry::info(builds, "synthetic-a").unwrap()
}

#[test]
fn a_build_stays_readable_from_its_snapshot() {
    let tmp = tempfile::tempdir().unwrap();
    let folder = tmp.path().join("export");
    copy_dir(&fixture(), &folder);
    let builds = tmp.path().join("builds");
    let build_dir = builds.join("synthetic-a");
    let db = build_dir.join(registry::DB_FILE);
    index_build(&db, &folder);
    let files = info(&builds).files;
    assert!(info(&builds).snapshot.is_none());

    // Pack it.
    let s = snapshot::write(&build_dir, &AtomicBool::new(false), &|_| {}).unwrap();
    assert_eq!(s.state, "ready");
    assert_eq!(s.errors, 0);
    assert_eq!(s.changed_since_index, 0);
    assert!(s.files > files, "helper files are kept too");
    let snap_info = info(&builds).snapshot.expect("snapshot info");
    assert!(snap_info.current);
    assert_eq!(snap_info.files, s.files);

    // A second run has nothing to read.
    let again = snapshot::write(&build_dir, &AtomicBool::new(false), &|_| {}).unwrap();
    assert_eq!((again.read, again.removed, again.files), (0, 0, s.files));

    // Reads come from the snapshot first and match the folder byte for byte.
    let conn = schema::open_read(&db).unwrap();
    let quest = entity::file_by_sno(&conn, 9001).unwrap().unwrap();
    let src = registry::source(&builds, &info(&builds));
    assert!(src.prefers_snapshot());
    let original = fs::read(folder.join(&quest.relpath)).unwrap();
    assert_eq!(src.read(&quest.relpath).unwrap(), original);
    assert!(src.stamp(&quest.relpath).unwrap().unwrap().snapshot);
    assert!(src.exists("base/CoreTOC.dat.json"));

    // A current snapshot wins over a folder that has since changed (e.g. a newer export in the same place).
    fs::write(folder.join(&quest.relpath), b"{\"__synthetic__\": true}").unwrap();
    assert_eq!(src.read(&quest.relpath).unwrap(), original);
    fs::write(folder.join(&quest.relpath), &original).unwrap();

    drop(src);

    // The folder goes away; files, documents and value lookups still work.
    fs::remove_dir_all(&folder).unwrap();
    assert!(info(&builds).folder_missing);
    let src = registry::source(&builds, &info(&builds));
    assert_eq!(src.read(&quest.relpath).unwrap(), original);
    let docs = DocCache::new(16 << 20);
    let doc = docs.open(&src, &quest.relpath).unwrap();
    assert!(!doc.is_empty());
    let v = detective::value_files(&conn, &src, "4242", None, 0, 50).unwrap();
    assert!(v.files.iter().all(|f| !f.paths.is_empty()));
    assert!(Source::folder(&folder).read(&quest.relpath).is_err());
    drop((conn, src));

    // The index can be made again from the snapshot alone.
    let stamp = info(&builds).indexed_at;
    std::thread::sleep(std::time::Duration::from_millis(1100));
    for suffix in ["", "-wal", "-shm"] {
        let _ = fs::remove_file(format!("{}{suffix}", db.display()));
    }
    let summary = index_build(&db, &folder);
    assert_eq!(summary.state, "ready");
    assert_eq!((summary.errors, summary.files_parsed), (0, files));
    assert_eq!(info(&builds).files, files);
    assert_ne!(info(&builds).indexed_at, stamp);
    // The snapshot is now older than the index: it only stands in for missing files until it is updated.
    let src = registry::source(&builds, &info(&builds));
    assert!(!src.prefers_snapshot());
    assert_eq!(src.read(&quest.relpath).unwrap(), original);
    let updated = snapshot::write(&build_dir, &AtomicBool::new(false), &|_| {}).unwrap();
    assert_eq!((updated.read, updated.state.as_str()), (0, "ready"));
    assert!(info(&builds).snapshot.unwrap().current);

    drop(src);

    // Removing it leaves the index alone.
    snapshot::remove(&build_dir).unwrap();
    assert!(Snapshot::open(&build_dir).unwrap().is_none());
    assert!(info(&builds).snapshot.is_none());
    assert_eq!(info(&builds).files, files);
}

#[test]
fn a_cancelled_snapshot_resumes() {
    let tmp = tempfile::tempdir().unwrap();
    let builds = tmp.path().join("builds");
    let build_dir = builds.join("synthetic-a");
    index_build(&build_dir.join(registry::DB_FILE), &fixture());
    let s = snapshot::write(&build_dir, &AtomicBool::new(true), &|_| {}).unwrap();
    assert_eq!(s.state, "writing");
    assert!(!info(&builds).snapshot.unwrap().current);
    let s = snapshot::write(&build_dir, &AtomicBool::new(false), &|_| {}).unwrap();
    assert_eq!(s.state, "ready");
    assert!(info(&builds).snapshot.unwrap().current);
}
