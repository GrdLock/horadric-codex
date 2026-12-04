//! Emote responders over an invented build (__synthetic__).
mod common;

use codex_core::emotes::{filter, report};
use codex_core::enums::EnumTable;
use common::{Export, sno};
use serde_json::{Value, json};

fn callback(uid: i64, event: i64, condition: Value, filters: Vec<Value>) -> Value {
    json!({"dwUID": uid, "nNeeded": 1, "snoWorld": null, "tScriptMessageMap": {
        "__type__": "ScriptMessageMap", "eEventType": event, "snoCondition": condition,
        "arEventFilters": [{"__type__": "ScriptMessageMapFilter", "pMessageFilter": filters}]}})
}

fn marker(set: i64, set_name: &str, nid: i64) -> Value {
    json!({"__type__": "ScriptEventParamMarkerHandle", "tMarkerHandle": {"__type__": "MarkerHandle",
        "snoMarkerSet": sno(set, "MarkerSet", set_name), "nID": nid}})
}

#[test]
fn quests_that_wait_for_an_emote() {
    let e = Export::new();
    e.write("Power", "Test_Emote_Wave_Power", 9501, json!({}));
    e.write("Power", "Test_Emote_Shrug_Power", 9502, json!({}));
    e.write(
        "Emote",
        "TestWave",
        9503,
        json!({"snoPower": sno(9501, "Power", "Test_Emote_Wave_Power")}),
    );
    e.write(
        "Emote",
        "TestShrug",
        9504,
        json!({"snoPower": sno(9502, "Power", "Test_Emote_Shrug_Power")}),
    );
    e.write("World", "Test_World", 9505, json!({}));
    e.write("Actor", "Test_Trigger", 9506, json!({}));
    e.write(
        "MarkerSet",
        "TestZone (TestLayer)",
        9507,
        json!({"tMarkerSet": [{"nID": 1, "snoname": sno(9506, "Actor", "Test_Trigger"),
                               "transform": {"wp": {"x": 10.0, "y": 20.0, "z": 3.0}}}]}),
    );
    e.write(
        "MarkerSet",
        "TestZone (Other)",
        9508,
        json!({"tMarkerSet": []}),
    );
    e.write(
        "Subzone",
        "TestZone",
        9509,
        json!({"arWorldMarkerSets": [{"snoWorld": sno(9505, "World", "Test_World"),
                                      "snoMarkerSet": sno(9508, "MarkerSet", "TestZone (Other)")}]}),
    );
    let power = json!({"__type__": "ScriptEventParamPower",
                       "snoPower": sno(9501, "Power", "Test_Emote_Wave_Power")});
    e.write(
        "Quest",
        "Test_Wave_Quest",
        9510,
        json!({"arQuestPhases": [
            {"dwUID": 0, "eType": 1, "arCallbackSets": [
                {"dwUID": 1, "ptLink": [{"dwDestinationPhaseUID": 8, "eLinkType": 0}],
                 "arCallbacks": [callback(2, 57, Value::Null, vec![power])]},
                {"dwUID": 3, "ptLink": [], "arCallbacks": [
                    callback(4, 52, Value::Null, vec![marker(9507, "TestZone (TestLayer)", 1)])]},
            ]},
            {"dwUID": 8, "eType": 3, "arCallbackSets": []},
        ]}),
    );
    e.strings(
        "Quest_Test_Wave_Quest",
        9511,
        &[("Phase8Description", "A chest appears")],
    );
    e.write(
        "Condition",
        "Test_Emotes_AllDone",
        9512,
        json!({"ptRootCondition": []}),
    );
    e.write("Actor", "Test_Altar", 9513, json!({}));
    e.write(
        "Quest",
        "Test_Ritual_Quest",
        9514,
        json!({"arQuestPhases": [{"dwUID": 0, "eType": 1, "arCallbackSets": [
            {"dwUID": 1, "ptLink": [], "arCallbacks": [
                callback(2, 32, sno(9512, "Condition", "Test_Emotes_AllDone"),
                         vec![json!({"__type__": "ScriptEventParamActor",
                                     "snoActor": sno(9513, "Actor", "Test_Altar")})])]}]}]}),
    );
    let (conn, src) = e.index("b", "B");

    let r = report(&conn, &src, &EnumTable::seed()).unwrap();
    assert_eq!(r.emotes.len(), 2);
    let wave = r
        .emotes
        .iter()
        .find(|x| x.file.name.as_deref() == Some("TestWave"))
        .unwrap();
    assert_eq!(wave.responders, 1);
    assert_eq!(wave.hash_refs, 0);
    let shrug = r
        .emotes
        .iter()
        .find(|x| x.file.name.as_deref() == Some("TestShrug"))
        .unwrap();
    assert_eq!(shrug.responders, 0);

    assert_eq!(r.responders.len(), 1);
    let x = &r.responders[0];
    assert_eq!(x.emote, "TestWave");
    assert_eq!(x.row.quest.name.as_deref(), Some("Test_Wave_Quest"));
    assert_eq!(x.stand.len(), 1);
    let stand = &x.stand[0];
    assert_eq!(stand.marker.value, Some(1));
    assert_eq!(
        stand.place.as_ref().and_then(|p| p.name.as_deref()),
        Some("TestZone"),
        "found by the zone-name convention"
    );
    assert_eq!(stand.world, Some(9505));
    assert_eq!(stand.pos, Some([10.0, 20.0, 3.0]));
    assert_eq!(x.next.len(), 1);
    assert_eq!(x.next[0].phase, 8);
    assert_eq!(x.next[0].text.as_deref(), Some("A chest appears"));

    assert_eq!(r.gated.len(), 1);
    assert_eq!(
        r.gated[0].row.quest.name.as_deref(),
        Some("Test_Ritual_Quest")
    );

    let mut only = r.clone();
    filter(&mut only, Some("shrug"));
    assert_eq!(only.emotes.len(), 1);
    assert!(only.responders.is_empty());
}
