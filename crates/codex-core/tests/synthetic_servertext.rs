//! Text with no sender over two invented builds (__synthetic__).
mod common;

use codex_core::servertext::{TextQuery, report};
use common::{Export, sno};
use serde_json::json;

fn build(tmp: tempfile::TempDir, folder: &str, newer: bool) -> Export {
    let e = Export::in_dir(tmp, folder);
    let mut rows = vec![
        ("Test_Unsent", "Nobody sends this"),
        ("Test_ByName", "Named by a handle"),
        ("Test_ByHash", "Named by its hash"),
        ("Test_ByMessage", "Sent as a message"),
        ("Test_Blank", "{param1}: {param2}"),
    ];
    if newer {
        rows.push(("Test_Fresh", "Only in the newer build"));
    }
    e.strings("Test_Loose_Lines", 9301, &rows);
    // An item's own strings are left out.
    e.write("Item", "Test_Thing", 9302, json!({}));
    e.strings("Item_Test_Thing", 9303, &[("Name", "Thing")]);
    e.write(
        "Quest",
        "Test_Quest",
        9304,
        json!({
            "hTitle": codex_core::hash::name_hash("Test_ByHash") as i64,
            "tLine": {"__type__": "StringLabelHandleEx",
                      "snoStringList": sno(9301, "StringList", "Test_Loose_Lines"), "szLabel": "Test_ByName"},
            "arParams": [{"__type__": "ScriptEventParamString", "szString": "Test_ByMessage"}],
        }),
    );
    e
}

#[test]
fn lines_with_and_without_a_sender() {
    let old = build(tempfile::tempdir().unwrap(), "old", false);
    let new = build(tempfile::tempdir().unwrap(), "new", true);
    let (oc, _) = old.index("old", "Old");
    let (nc, _) = new.index("new", "New");
    let earlier = vec![("Old".to_string(), oc)];

    let r = report(&nc, &earlier, &TextQuery::default()).unwrap();
    assert_eq!(r.lists.len(), 1, "the item's own list is not free-standing");
    assert_eq!(r.labels, 6);
    let row = |n: &str| r.rows.iter().find(|x| x.label == n).unwrap();
    assert_eq!(row("Test_ByName").by_name, 1);
    assert_eq!(row("Test_ByHash").by_hash, 1);
    assert_eq!(row("Test_ByHash").hash_lists, 1);
    assert_eq!(row("Test_ByMessage").by_message, 1);
    assert_eq!(row("Test_ByName").file_list[0].name, "Test_Quest");
    assert_eq!(row("Test_Unsent").files, 0);
    assert!(row("Test_Blank").template);
    assert!(!row("Test_Unsent").template);
    assert_eq!(row("Test_Unsent").first_build.as_deref(), Some("Old"));
    assert_eq!(row("Test_Fresh").first_build, None);
    assert_eq!(r.lists[0].no_sender, 3);

    let q = |f: fn(&mut TextQuery)| {
        let mut q = TextQuery::default();
        f(&mut q);
        report(&nc, &earlier, &q).unwrap()
    };
    let labels = |r: &codex_core::servertext::ServerTextReport| {
        r.rows.iter().map(|x| x.label.clone()).collect::<Vec<_>>()
    };
    assert_eq!(
        labels(&q(|q| q.no_sender = true)),
        ["Test_Unsent", "Test_Blank", "Test_Fresh"]
    );
    assert_eq!(labels(&q(|q| q.templates = true)), ["Test_Blank"]);
    assert_eq!(
        labels(&q(|q| q.new_since = Some("Old".into()))),
        ["Test_Fresh"]
    );
    assert_eq!(
        labels(&q(|q| q.text = Some("HASH".into()))),
        ["Test_ByHash"]
    );
}
