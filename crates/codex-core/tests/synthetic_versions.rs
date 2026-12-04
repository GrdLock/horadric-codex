//! Versions of a text (__synthetic__): two journals on one spot, picked by opposite conditions.
mod common;

use codex_core::enums::EnumTable;
use codex_core::versions;
use common::{Export, gbid, gbid_hash, sno};
use serde_json::{Value, json};

fn flag(set: bool) -> Value {
    json!({"__type__": "PlayerVariableValueSubcondition", "bNegate": false, "eComparisonOp": 0,
           "gbidDesignerVariable": gbid(gbid_hash("Test_Flag"), 45, "Test_Flag"), "nValue": if set { 1 } else { 0 }})
}

fn marker(nid: i64, actor: Value, pos: f64, cond: Option<Value>) -> Value {
    let server = match cond {
        Some(c) => json!([{"snoPhasingVisibilityCondition": c.clone()}]),
        None => json!([]),
    };
    json!({"nID": nid, "snoname": actor, "transform": {"wp": {"x": pos, "y": 1.0, "z": 0.0}},
           "ptBase": [{"__type__": "MarkerActorData", "ptServerData": server}]})
}

#[test]
fn two_journals_on_one_spot() {
    let e = Export::new();
    e.write("Actor", "Test_Book_A", 9801, json!({}));
    e.write("Actor", "Test_Book_B", 9802, json!({}));
    e.write("Actor", "Test_Lamp", 9803, json!({}));
    e.strings(
        "Actor_Test_Book_A",
        9811,
        &[("Name", "Test Journal"), ("Body", "page one")],
    );
    e.strings(
        "Actor_Test_Book_B",
        9812,
        &[("Name", "Test Journal"), ("Body", "page two")],
    );
    e.write(
        "Condition",
        "Test_Unset",
        9821,
        json!({"ptRootCondition": [{"__type__": "AllLogicSubcondition", "bNegate": false,
                                     "arConditions": [flag(false), {"__type__": "AnyLogicSubcondition", "bNegate": false,
                                                                    "arConditions": [flag(true), flag(false)]}]}]}),
    );
    e.write(
        "Condition",
        "Test_Set",
        9822,
        json!({"ptRootCondition": [flag(true)]}),
    );
    e.write(
        "MarkerSet",
        "Test_Room",
        9830,
        json!({"tMarkerSet": [
            marker(1, sno(9801, "Actor", "Test_Book_A"), 2.0, Some(sno(9821, "Condition", "Test_Unset"))),
            marker(2, sno(9802, "Actor", "Test_Book_B"), 2.1, Some(sno(9822, "Condition", "Test_Set"))),
            // same spot as the books, but the same (no) conditions twice: not versions
            marker(3, sno(9803, "Actor", "Test_Lamp"), 9.0, None),
            marker(4, sno(9803, "Actor", "Test_Lamp"), 9.0, None),
        ]}),
    );
    let (conn, src) = e.index("b", "B");
    let enums = EnumTable::seed();

    let r = versions::for_file(&conn, &src, &enums, 9830).unwrap();
    assert_eq!(r.groups.len(), 1, "{r:#?}");
    let g = &r.groups[0];
    assert_eq!(g.title.as_deref(), Some("Test Journal"));
    assert_eq!(g.versions.len(), 2);
    let b = &g.versions[1];
    assert_eq!(
        b.text.iter().map(|l| l.label.as_str()).collect::<Vec<_>>(),
        ["Name", "Body"]
    );
    assert_eq!(b.text[1].text, "page two");
    assert!(
        g.versions[0].rule.contains(", and either "),
        "a nested group reads with 'either': {}",
        g.versions[0].rule
    );

    // from an actor: the same spot, found through the sets that place it
    let from_actor = versions::for_file(&conn, &src, &enums, 9802).unwrap();
    assert_eq!(from_actor.groups.len(), 1);
    assert!(
        versions::for_file(&conn, &src, &enums, 9803)
            .unwrap()
            .groups
            .is_empty()
    );
}
