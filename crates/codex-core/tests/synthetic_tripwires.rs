//! Tripwires over two invented builds (__synthetic__): each kind captured on the older build, checked on the newer.
mod common;

use codex_core::tripwires::{Check, RefRule, Status, Tripwire, capture, check_all, describe};
use common::{Export, sno};
use serde_json::json;

fn build(tmp: tempfile::TempDir, folder: &str, newer: bool) -> Export {
    let e = Export::in_dir(tmp, folder);
    e.write("Item", "Test_Gem", 9601, json!({}));
    e.write("MarkerSet", "Test_Set", 9602, json!({"tMarkerSet": []}));
    e.write(
        "Global",
        "Test_Global",
        9603,
        json!({"snoMarkerSet": sno(9602, "MarkerSet", "Test_Set")}),
    );
    let mut quest = json!({"eRepeatType": if newer { 0 } else { 2 }});
    if newer {
        quest["snoMarkerSet"] = sno(9602, "MarkerSet", "Test_Set");
    }
    e.write("Quest", "Test_Sign", 9604, quest);
    e.write("World", "Test_Secret_World", 9605, json!({}));
    e.table(
        "Test_Types",
        9606,
        3,
        &[(
            "Test_Secret",
            json!({"arDungeons": [sno(9605, "World", "Test_Secret_World")]}),
        )],
    );
    e.write("Season", "Season 99", 9607, json!({}));
    let mut leaves =
        vec![json!({"__type__": "WorldTierSubcondition", "eComparisonOp": 5, "eWorldTier": 4})];
    if !newer {
        leaves.push(json!({"__type__": "SeasonSubcondition", "eComparisonOp": 0,
                            "snoSeason": sno(9607, "Season", "Season 99")}));
    }
    e.write(
        "Condition",
        "Test_Summon",
        9608,
        json!({"ptRootCondition": [{"__type__": "AllLogicSubcondition", "bNegate": false, "arConditions": leaves}]}),
    );
    e.strings(
        "Test_Messages",
        9609,
        &[
            ("Test_GemOn", "a"),
            ("Test_GemOff", "b"),
            ("Test_GemMoo", "c"),
            ("Test_Other", "d"),
        ],
    );
    if !newer {
        e.write("Item", "Test_Gone", 9610, json!({}));
    }
    e
}

#[test]
fn every_kind_captured_then_checked() {
    let old = build(tempfile::tempdir().unwrap(), "old", false);
    let new = build(tempfile::tempdir().unwrap(), "new", true);
    let (oc, os) = old.index("old", "Old");
    let (nc, ns) = new.index("new", "New");

    let templates = [
        Check::RefCount {
            file: "Item/Test_Gem".into(),
            rule: RefRule::Zero,
        },
        Check::RefCount {
            file: "MarkerSet/Test_Set".into(),
            rule: RefRule::Within { files: vec![] },
        },
        Check::FieldEquals {
            file: "Quest/Test_Sign".into(),
            path: "eRepeatType".into(),
            value: String::new(),
        },
        Check::RowList {
            file: "Test_Secret".into(),
            row: "Test_Secret".into(),
            field: "arDungeons".into(),
            entries: vec![],
        },
        Check::LogicText {
            file: "Condition/Test_Summon".into(),
            text: String::new(),
        },
        Check::LabelCount {
            file: "StringList/Test_Messages".into(),
            pattern: "test_gem*".into(),
            count: 0,
        },
        Check::FileExists {
            file: "Item/Test_Gone".into(),
            exists: false,
        },
    ];
    let tripwires: Vec<Tripwire> = templates
        .iter()
        .enumerate()
        .map(|(i, t)| Tripwire {
            id: format!("t{i}"),
            check: capture(&oc, &os, t).unwrap(),
            note: String::new(),
            created: 0,
            created_on: Some("Old".into()),
        })
        .collect();

    // what the older build said
    assert_eq!(
        tripwires[1].check,
        Check::RefCount {
            file: "MarkerSet/Test_Set".into(),
            rule: RefRule::Within {
                files: vec!["Global/Test_Global".into()]
            },
        }
    );
    assert!(matches!(&tripwires[2].check, Check::FieldEquals { value, .. } if value == "2"));
    assert!(
        matches!(&tripwires[3].check, Check::RowList { entries, file, .. }
                 if entries == &["Test_Secret_World".to_string()] && file == "GameBalance/Test_Types")
    );
    assert!(matches!(
        &tripwires[5].check,
        Check::LabelCount { count: 3, .. }
    ));
    assert!(matches!(
        &tripwires[6].check,
        Check::FileExists { exists: true, .. }
    ));
    assert_eq!(
        describe(&tripwires[6].check),
        "Tell me when Item/Test_Gone disappears"
    );

    let r = check_all(&tripwires, ("New", &nc, &ns), Some(("Old", &oc, &os)));
    let status = |id: &str| r.rows.iter().find(|x| x.tripwire.id == id).unwrap();
    assert_eq!(status("t0").status, Status::StillTrue);
    assert_eq!(status("t1").status, Status::Changed);
    assert!(
        status("t1")
            .found
            .as_ref()
            .unwrap()
            .text
            .contains("Quest/Test_Sign")
    );
    assert_eq!(status("t2").status, Status::Changed);
    assert_eq!(status("t2").found.as_ref().unwrap().values, ["0"]);
    assert_eq!(status("t2").before.as_ref().unwrap().values, ["2"]);
    assert_eq!(status("t3").status, Status::StillTrue);
    assert_eq!(status("t4").status, Status::Changed);
    let diff = &status("t4").found.as_ref().unwrap().values;
    assert!(
        diff.iter().all(|l| l.starts_with("- ")),
        "a line was removed: {diff:?}"
    );
    assert_eq!(status("t5").status, Status::StillTrue);
    assert_eq!(status("t6").status, Status::Changed);
    assert_eq!(r.changed, 4);
    assert_eq!(r.rows[0].status, Status::Changed, "changed rows come first");
}
