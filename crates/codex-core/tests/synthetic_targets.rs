//! Which build an index run goes into: the same folder updates its build, a name another build uses is refused, and a
//! build is pointed at a new folder only when asked for and only when its own folder is gone. Uses the invented build
//! in `fixtures/synthetic/build-a`.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use codex_core::index::{self, IndexRequest, Progress};
use codex_core::registry::{self, IndexTarget, TargetError};
use codex_core::{layout, schema, snapshot};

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

/// What the app and the CLI do: detect, resolve, index into the resolved id.
fn index_as(
    builds: &Path,
    folder: &Path,
    label: &str,
    repoint: bool,
) -> Result<String, TargetError> {
    let root = layout::detect(folder).unwrap().root;
    let target = registry::resolve_target(builds, &root, label, repoint)?;
    let id = target.id().to_owned();
    index::run(
        &IndexRequest {
            db_path: &registry::db_path(builds, &id),
            folder,
            label: label.trim(),
            threads: Some(2),
            floats: false,
        },
        &AtomicBool::new(false),
        &|_: &Progress| {},
    )
    .expect("index run");
    Ok(id)
}

fn root_of(builds: &Path, id: &str) -> String {
    let conn = schema::open_read(&registry::db_path(builds, id)).unwrap();
    schema::get_meta(&conn, "root").unwrap().unwrap()
}

#[test]
fn a_name_in_use_is_refused_and_leaves_the_other_build_alone() {
    let tmp = tempfile::tempdir().unwrap();
    let (a, b) = (tmp.path().join("a"), tmp.path().join("b"));
    copy_dir(&fixture(), &a);
    copy_dir(&fixture(), &b);
    let builds = tmp.path().join("builds");

    let x = index_as(&builds, &a, "3.3.0 synthetic", false).unwrap();
    let snap = snapshot::write(&builds.join(&x), &AtomicBool::new(false), &|_| {}).unwrap();
    assert_eq!(snap.state, "ready");
    let root_a = root_of(&builds, &x);
    let pack = builds.join(&x).join("snapshot.pack");
    let pack_bytes = fs::read(&pack).unwrap();

    // Folder B under the same name (any case, or the other build's id): refused, A untouched.
    for name in [
        "3.3.0 synthetic",
        "3.3.0 SYNTHETIC",
        x.as_str(),
        "3-3-0 synthetic",
    ] {
        match index_as(&builds, &b, name, false) {
            Err(TargetError::Taken(t)) => {
                assert_eq!(t.label, "3.3.0 synthetic");
                assert!(!t.folder_missing);
                assert_eq!(t.suggestion, format!("{} (2)", name.trim()));
            }
            other => panic!("{name}: expected Taken, got {other:?}"),
        }
    }
    assert_eq!(root_of(&builds, &x), root_a);
    assert_eq!(
        fs::read(&pack).unwrap(),
        pack_bytes,
        "the snapshot is untouched"
    );
    assert_eq!(registry::list(&builds).len(), 1);

    // Under another name: a second build.
    let y = index_as(&builds, &b, "3.3.0 synthetic (2)", false).unwrap();
    assert_ne!(x, y);
    assert_eq!(registry::list(&builds).len(), 2);

    // A again under its name updates A; under a new name it updates A and renames it.
    let root_a_detected = layout::detect(&a).unwrap().root;
    assert_eq!(
        registry::resolve_target(&builds, &root_a_detected, "3.3.0 synthetic", false),
        Ok(IndexTarget::Update {
            id: x.clone(),
            label: "3.3.0 synthetic".into()
        })
    );
    assert!(matches!(
        registry::resolve_target(&builds, &root_a_detected, "renamed", false),
        Ok(IndexTarget::Update { ref id, .. }) if *id == x
    ));
    // …but not to a name B uses.
    assert!(matches!(
        registry::resolve_target(&builds, &root_a_detected, "3.3.0 SYNTHETIC (2)", false),
        Err(TargetError::Taken(_))
    ));
    assert_eq!(index_as(&builds, &a, "3.3.0 synthetic", false).unwrap(), x);
    assert_eq!(registry::list(&builds).len(), 2);
}

#[test]
fn a_build_whose_folder_is_gone_is_repointed_only_when_asked() {
    let tmp = tempfile::tempdir().unwrap();
    let (a, moved) = (tmp.path().join("a"), tmp.path().join("moved"));
    copy_dir(&fixture(), &a);
    let builds = tmp.path().join("builds");
    let x = index_as(&builds, &a, "Synthetic", false).unwrap();
    snapshot::write(&builds.join(&x), &AtomicBool::new(false), &|_| {}).unwrap();

    // The folder moves.
    copy_dir(&a, &moved);
    fs::remove_dir_all(&a).unwrap();

    match index_as(&builds, &moved, "Synthetic", false) {
        Err(TargetError::Taken(t)) => assert!(t.folder_missing),
        other => panic!("expected Taken, got {other:?}"),
    }
    let root = layout::detect(&moved).unwrap().root;
    assert!(matches!(
        registry::resolve_target(&builds, &root, "Synthetic", true),
        Ok(IndexTarget::Repoint { ref id, .. }) if *id == x
    ));
    assert_eq!(index_as(&builds, &moved, "Synthetic", true).unwrap(), x);
    assert_eq!(root_of(&builds, &x), root.display().to_string());
    assert_eq!(registry::list(&builds).len(), 1);
}

#[test]
fn a_snapshot_only_build_can_still_be_indexed_again() {
    let tmp = tempfile::tempdir().unwrap();
    let a = tmp.path().join("a");
    copy_dir(&fixture(), &a);
    let builds = tmp.path().join("builds");
    let x = index_as(&builds, &a, "Synthetic", false).unwrap();
    snapshot::write(&builds.join(&x), &AtomicBool::new(false), &|_| {}).unwrap();
    let files = registry::info(&builds, &x).unwrap().files;
    fs::remove_dir_all(&a).unwrap();

    // What re-index does: the build's own id, its recorded folder.
    let info = registry::info(&builds, &x).unwrap();
    let summary = index::run(
        &IndexRequest {
            db_path: &registry::db_path(&builds, &x),
            folder: Path::new(&info.folder),
            label: &info.label,
            threads: Some(2),
            floats: false,
        },
        &AtomicBool::new(false),
        &|_: &Progress| {},
    )
    .expect("re-index from the snapshot");
    assert_eq!(summary.state, "ready");
    assert_eq!(registry::info(&builds, &x).unwrap().files, files);
}

#[test]
fn long_names_give_a_listed_build_and_bad_names_are_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let a = tmp.path().join("a");
    copy_dir(&fixture(), &a);
    let builds = tmp.path().join("builds");
    let long = "A very long build name that keeps going and going well past sixty-four ch";
    assert!(long.chars().count() > 64 && long.chars().count() <= registry::LABEL_MAX);
    let id = index_as(&builds, &a, long, false).unwrap();
    assert!(registry::is_valid_id(&id), "{id}");
    assert_eq!(registry::list(&builds).len(), 1);
    // The suffixed form fits too.
    fs::create_dir_all(builds.join(&id)).unwrap();
    assert!(registry::is_valid_id(&registry::new_id(&builds, long)));

    let root = layout::detect(&a).unwrap().root;
    for bad in ["", "   ", &"x".repeat(registry::LABEL_MAX + 1), "tab\there"] {
        assert!(matches!(
            registry::resolve_target(&builds, &root, bad, false),
            Err(TargetError::Invalid(_))
        ));
    }
}
