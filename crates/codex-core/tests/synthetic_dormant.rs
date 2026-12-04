//! Dormant interactables over two invented builds (__synthetic__): one marker per verdict, and a set new in the newer.
mod common;

use codex_core::dormant::{self, Verdict};
use codex_core::enums::EnumTable;
use common::{Export, gbid, gbid_hash, sno};
use serde_json::{Value, json};

const KEY_TYPE: i64 = 78;

fn condition(e: &Export, id: i64, name: &str, leaf: Value) {
    e.write("Condition", name, id, json!({"ptRootCondition": [leaf]}));
}

fn keyed(world: Value) -> Value {
    json!({"__type__": "KeyedDungeonIsActiveSubcondition", "bNegate": false, "bCheckWorld": 1,
           "gbidKeyedDungeonType": gbid(gbid_hash("Test_Secret"), KEY_TYPE, "Test_Secret"),
           "snoWorld": world})
}

/// A marker placing Test_Portal, visible only while `cond` holds.
fn marker(nid: i64, cond: Value) -> Value {
    json!({"nID": nid, "snoname": sno(9711, "Actor", "Test_Portal"),
           "transform": {"wp": {"x": nid as f64, "y": 2.0, "z": 0.0}},
           "ptBase": [{"__type__": "MarkerActorData",
                       "ptServerData": [{"snoPhasingVisibilityCondition": cond}]}]})
}

fn build(tmp: tempfile::TempDir, folder: &str, newer: bool) -> Export {
    let e = Export::in_dir(tmp, folder);
    e.write("World", "Test_Horse_World", 9705, json!({}));
    e.write("World", "Test_Cow_World", 9706, json!({}));
    e.write("Season", "Season 99", 9707, json!({}));
    e.write("Actor", "Test_Portal", 9711, json!({"eType": 7}));
    e.table(
        "Test_KeyTypes",
        9708,
        KEY_TYPE,
        &[(
            "Test_Secret",
            json!({"arDungeons": [sno(9706, "World", "Test_Cow_World")]}),
        )],
    );
    condition(
        &e,
        9701,
        "Test_Horse",
        keyed(sno(9705, "World", "Test_Horse_World")),
    );
    condition(
        &e,
        9702,
        "Test_Cow",
        keyed(sno(9706, "World", "Test_Cow_World")),
    );
    condition(
        &e,
        9703,
        "Test_Season",
        json!({"__type__": "SeasonSubcondition", "bNegate": false, "eComparisonOp": 0,
               "snoSeason": sno(9707, "Season", "Season 99")}),
    );
    condition(
        &e,
        9704,
        "Test_Flag",
        json!({"__type__": "PlayerVariableValueSubcondition", "bNegate": false, "eComparisonOp": 0,
               "gbidDesignerVariable": gbid(gbid_hash("Test_Flag"), 45, "Test_Flag"), "nValue": 1}),
    );
    e.write(
        "MarkerSet",
        "Test_Set",
        9710,
        json!({"tMarkerSet": [
            marker(1, sno(9701, "Condition", "Test_Horse")),
            marker(2, sno(9702, "Condition", "Test_Cow")),
            marker(3, sno(9703, "Condition", "Test_Season")),
            marker(4, sno(9704, "Condition", "Test_Flag")),
            {"nID": 5, "snoname": sno(9711, "Actor", "Test_Portal"), "ptBase": []},
        ]}),
    );
    if newer {
        e.write(
            "MarkerSet",
            "Test_Later",
            9712,
            json!({"tMarkerSet": [marker(1, sno(9703, "Condition", "Test_Season"))]}),
        );
    }
    e
}

#[test]
fn one_marker_per_verdict() {
    let old = build(tempfile::tempdir().unwrap(), "old", false);
    let new = build(tempfile::tempdir().unwrap(), "new", true);
    let (oc, _os) = old.index("old", "Old");
    let (nc, ns) = new.index("new", "New");
    let enums = EnumTable::seed();

    let r = dormant::report(&nc, &ns, &enums, Some(("Old", &oc))).unwrap();
    let in_set = |nid: i64| {
        r.rows
            .iter()
            .find(|x| {
                x.nid == Some(nid)
                    && x.marker_set.as_ref().and_then(|m| m.name.as_deref()) == Some("Test_Set")
            })
            .unwrap_or_else(|| panic!("marker {nid} missing"))
    };
    assert_eq!(in_set(1).verdict, Verdict::Blocked);
    assert!(
        in_set(1).evidence[0].contains(
            "Test_Horse_World is not in the key list Test_Secret (it holds Test_Cow_World)"
        ),
        "{:?}",
        in_set(1).evidence
    );
    assert_eq!(in_set(2).verdict, Verdict::Open);
    assert_eq!(in_set(3).verdict, Verdict::Season);
    assert_eq!(in_set(4).verdict, Verdict::Server);
    assert!(
        r.rows.iter().all(|x| x.nid != Some(5)),
        "ungated markers aren't listed"
    );
    assert_eq!(in_set(1).gates[0].role, "visibility");
    assert_eq!(in_set(1).pos.map(|p| p[0]), None, "no world for a tile set");
    assert!(
        r.rows
            .iter()
            .filter(|x| x.new)
            .all(|x| x.marker_set.as_ref().unwrap().name.as_deref() == Some("Test_Later"))
    );
    assert_eq!(r.rows.iter().filter(|x| x.new).count(), 1);

    // the counts follow the other filters; the verdict filter comes last
    let mut only_new = r.clone();
    dormant::filter(&mut only_new, Some(Verdict::Blocked), true, None, None);
    assert!(only_new.rows.is_empty());
    assert_eq!(only_new.counts.get(&Verdict::Season), Some(&1));
    let mut text = r.clone();
    // any part of a name, a condition's text or the evidence: the blocked row says its key list holds Test_Cow_World
    dormant::filter(&mut text, None, false, None, Some("cow_world"));
    let mut verdicts: Vec<_> = text.rows.iter().map(|x| x.verdict).collect();
    verdicts.sort_by_key(|v| format!("{v:?}"));
    assert_eq!(verdicts, [Verdict::Blocked, Verdict::Open]);
    assert_eq!(text.counts.get(&Verdict::Blocked), Some(&1));
    // a condition's name alone, in the middle of the name
    let mut by_name = r.clone();
    dormant::filter(&mut by_name, None, false, None, Some("_horse"));
    assert!(by_name.rows.iter().all(|x| {
        x.gates
            .iter()
            .any(|g| g.condition.name.as_deref() == Some("Test_Horse"))
    }));
    assert!(!by_name.rows.is_empty());
    let page = dormant::page(r, 1, 2);
    assert_eq!((page.total, page.rows.len()), (5, 2));
}
