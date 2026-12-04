//! Designer variables over two invented builds (__synthetic__).
mod common;

use codex_core::enums::EnumTable;
use codex_core::variables::{VarFlag, report};
use common::{Export, gbid, gbid_hash};
use serde_json::json;

const VAR: i64 = 45;

fn build(tmp: tempfile::TempDir, folder: &str, newer: bool) -> Export {
    let e = Export::in_dir(tmp, folder);
    let mut rows = vec![
        (
            "Test_Flag",
            json!({"eScope": 1, "eType": 0, "ePlayerStorage": 1, "nResetDuration": 300, "nResetInterval": 300}),
        ),
        (
            "Test_Other",
            json!({"eScope": 1, "eType": 0, "nResetDuration": 300, "nResetInterval": 300}),
        ),
        (
            "Test_Third",
            json!({"eScope": 1, "eType": 0, "nResetDuration": 300}),
        ),
        (
            "Test_Counter",
            json!({"eScope": 2, "eType": 1, "nResetDuration": if newer { 424242 } else { 300 }}),
        ),
    ];
    let filler: Vec<String> = (0..24).map(|i| format!("Test_Filler_{i:02}")).collect();
    for f in &filler {
        rows.push((
            f.as_str(),
            json!({"eScope": 1, "nResetDuration": 300, "nResetInterval": 300}),
        ));
    }
    if newer {
        rows.push(("Test_Brand_New", json!({"eScope": 1, "eType": 0})));
    } else {
        rows.push(("Test_Gone", json!({"eScope": 1})));
    }
    e.table("Test_DesignerVariables", 9201, VAR, &rows);
    e.table(
        "Test_Unrelated",
        9202,
        7,
        &[("Not_A_Variable", json!({"nResetDuration": 1}))],
    );
    let cond = |var: &str| {
        json!({"ptRootCondition": [{"__type__": "AllLogicSubcondition", "arConditions": [
            {"__type__": "PlayerVariableValueSubcondition", "eComparisonOp": 0,
             "gbidDesignerVariable": gbid(gbid_hash(var), VAR, var), "nValue": 1}]}]})
    };
    e.write("Condition", "Test_Reads_Flag", 9203, cond("Test_Flag"));
    e.write("Condition", "Test_Reads_Flag_Too", 9204, cond("Test_Flag"));
    e.write("Condition", "Test_Reads_Other", 9205, cond("Test_Other"));
    e.write("Condition", "Test_Reads_Third", 9206, cond("Test_Third"));
    e
}

#[test]
fn variables_with_readers_and_flags() {
    let old = build(tempfile::tempdir().unwrap(), "old", false);
    let new = build(tempfile::tempdir().unwrap(), "new", true);
    let (oc, os) = old.index("old", "Old");
    let (nc, ns) = new.index("new", "New");
    let enums = EnumTable::seed();

    let r = report(&nc, &ns, &enums, Some((&oc, &os))).unwrap();
    assert_eq!(r.tables.len(), 1, "only *DesignerVariables tables");
    assert_eq!(r.rows.len(), 29);
    let row = |n: &str| r.rows.iter().find(|x| x.name == n).unwrap();

    let flag = row("Test_Flag");
    assert_eq!(flag.readers, 2);
    let names: Vec<&str> = flag.reader_files.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(names, ["Test_Reads_Flag", "Test_Reads_Flag_Too"]);
    assert_eq!(flag.gb_type, VAR);
    let storage = flag
        .fields
        .iter()
        .find(|f| f.field == "ePlayerStorage")
        .unwrap();
    assert_eq!(storage.value, 1);
    assert!(flag.flags.is_empty(), "{:?}", flag.flags);

    let counter = row("Test_Counter");
    assert_eq!(counter.readers, 0);
    assert!(matches!(counter.flags[0], VarFlag::Unread));
    assert!(counter.flags.iter().any(|f| matches!(
        f,
        VarFlag::RareReset {
            value: 424242,
            count: 1,
            ..
        }
    )));
    let changed = counter.flags.iter().find_map(|f| match f {
        VarFlag::Changed { fields } => Some(fields.clone()),
        _ => None,
    });
    assert_eq!(
        changed.unwrap(),
        vec![("nResetDuration".into(), "300".into(), "424242".into())]
    );

    assert!(
        row("Test_Brand_New")
            .flags
            .iter()
            .any(|f| matches!(f, VarFlag::New))
    );
    assert_eq!(
        r.removed,
        vec![(
            "Test_DesignerVariables".to_string(),
            "Test_Gone".to_string()
        )]
    );

    // Without an older build: no New/Changed flags.
    let alone = report(&nc, &ns, &enums, None).unwrap();
    assert!(!alone.vs);
    assert!(alone.rows.iter().all(|x| {
        !x.flags
            .iter()
            .any(|f| matches!(f, VarFlag::New | VarFlag::Changed { .. }))
    }));
}
