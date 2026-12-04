//! What removing a build cleans up, and the leftovers of builds that are gone, in a temporary app data folder.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use codex_core::index::{self, IndexRequest, Progress};
use codex_core::registry;
use codex_core::storage::{self, Kind};

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/synthetic/build-a")
}

fn put(path: &Path, bytes: &[u8]) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, bytes).unwrap();
}

#[test]
fn removing_a_build_cleans_up_and_leftovers_can_be_removed() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path();
    let builds = home.join("builds");
    for id in ["syn-a", "syn-b"] {
        index::run(
            &IndexRequest {
                db_path: &registry::db_path(&builds, id),
                folder: &fixture(),
                label: id,
                threads: Some(2),
                floats: false,
            },
            &AtomicBool::new(false),
            &|_: &Progress| {},
        )
        .unwrap();
    }
    let compare = home.join("compare");
    put(&compare.join("syn-a__syn-b.sqlite"), b"__synthetic__ 1234");
    put(&compare.join("syn-a__syn-b.sqlite-wal"), b"__synthetic__");
    put(&compare.join("syn-b__gone.sqlite"), b"__synthetic__");
    put(&compare.join("not-a-compare.txt"), b"x");
    put(&home.join("map/syn-a/areas/1.area"), b"__synthetic__ area");
    put(&home.join("map/gone/zonesets.json"), b"{}");
    put(&home.join("layouts/syn-a/9001.json"), b"{}");
    put(&home.join("layouts/syn-a/9002.json"), b"{}");
    put(&home.join("layouts/gone/9001.json"), b"{}");
    put(
        &home.join("map-settings.json"),
        br#"{"installs": {"syn-a": "X:\\Game", "syn-b": "X:\\Game", "gone": "X:\\Old"}}"#,
    );

    // what a build keeps: the compares it is part of, its map cache, layouts and install choice
    let a = storage::build_data(home, "syn-a");
    let kinds = |items: &[storage::Item]| {
        let mut k: Vec<_> = items
            .iter()
            .map(|i| format!("{:?} {}", i.kind, i.builds.join("+")))
            .collect();
        k.sort();
        k
    };
    assert_eq!(
        kinds(&a),
        [
            "Compare syn-a+syn-b",
            "Install syn-a",
            "Layouts syn-a",
            "Map syn-a"
        ]
    );
    let cmp = a.iter().find(|i| i.kind == Kind::Compare).unwrap();
    assert_eq!(cmp.bytes, 18 + 13, "the -wal file is counted in");

    // only data of builds that are gone is a leftover
    assert_eq!(
        kinds(&storage::leftovers(home)),
        [
            "Compare syn-b+gone",
            "Install gone",
            "Layouts gone",
            "Map gone"
        ]
    );

    // removing syn-a (layouts kept, as the user may choose)
    registry::remove(&builds, "syn-a").unwrap();
    let removed = storage::remove_build_data(home, "syn-a", true).unwrap();
    assert_eq!((removed.items, removed.kept_layouts), (3, 2));
    assert!(!compare.join("syn-a__syn-b.sqlite").exists());
    assert!(!compare.join("syn-a__syn-b.sqlite-wal").exists());
    assert!(!home.join("map/syn-a").exists());
    assert!(home.join("layouts/syn-a/9001.json").exists());
    let settings = std::fs::read_to_string(home.join("map-settings.json")).unwrap();
    assert!(!settings.contains("syn-a") && settings.contains("syn-b"));
    // the kept layouts now show as left over
    assert!(
        storage::leftovers(home)
            .iter()
            .any(|i| i.kind == Kind::Layouts && i.builds == ["syn-a"])
    );

    // a leftover is removed by its listing; anything else is refused
    let gone_map = storage::leftovers(home)
        .into_iter()
        .find(|i| i.kind == Kind::Map)
        .unwrap();
    storage::remove_leftover(home, Kind::Map, &gone_map.builds, &gone_map.path).unwrap();
    assert!(!home.join("map/gone").exists());
    // syn-b is still indexed: its install choice isn't a leftover, even though syn-a used the same folder
    let b_install = vec!["syn-b".to_owned()];
    assert!(storage::remove_leftover(home, Kind::Install, &b_install, r"X:\Game").is_err());
    assert!(
        std::fs::read_to_string(home.join("map-settings.json"))
            .unwrap()
            .contains("syn-b")
    );
    let outside = home.join("compare/not-a-compare.txt").display().to_string();
    let pair = vec!["syn-b".to_owned(), "gone".to_owned()];
    assert!(storage::remove_leftover(home, Kind::Compare, &pair, &outside).is_err());
    assert!(home.join("compare/not-a-compare.txt").exists());
    assert!(home.join("builds/syn-b").exists());
}
