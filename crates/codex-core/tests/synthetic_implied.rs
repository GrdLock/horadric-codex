//! Implied links (__synthetic__): a world and its family's layer set, a scene and its layer, a file and its string
//! list, a conversation and its sound bank; shown in graph slices, left out of paths unless asked.
mod common;

use codex_core::graph::{self, Direction, GraphRequest, PathOutcome, PathRequest};
use codex_core::implied::{self, ImpliedMap};
use common::Export;
use serde_json::json;

#[test]
fn names_tie_files_together() {
    let e = Export::new();
    e.write("World", "Zqx_World", 9901, json!({}));
    e.write("Scene", "Tile_Room_01", 9902, json!({}));
    e.write(
        "MarkerSet",
        "Tile_Room_01 (Zqx_Ritual)",
        9903,
        json!({"tMarkerSet": []}),
    );
    e.strings("World_Zqx_World", 9904, &[("Name", "Test World")]);
    e.write("Conversation", "Test_Talk", 9905, json!({}));
    e.write("wWiseSoundBank", "Test_Talk", 9906, json!({}));
    let (conn, _src) = e.index("b", "B");

    let map =
        ImpliedMap::build(&conn, codex_core::dungeon::LinkRules::load(None).unwrap()).unwrap();
    let from_world: Vec<(i64, &str)> = map.out_of(9901).map(|l| (l.dst, l.rule)).collect();
    assert!(from_world.contains(&(9903, "family")), "{from_world:?}");
    assert!(from_world.contains(&(9904, "strings")), "{from_world:?}");
    assert!(
        map.out_of(9902)
            .any(|l| l.dst == 9903 && l.rule == "layerOfScene")
    );
    assert!(
        map.out_of(9905)
            .any(|l| l.dst == 9906 && l.rule == "speech")
    );
    let rows = implied::rows_for(&conn, &map, 9903).unwrap();
    assert!(
        rows.iter().all(|r| r.direction == "in"),
        "the layer set is the part"
    );
    assert_eq!(rows.len(), 2);

    // the graph walks them (dashed: `why` set) unless switched off
    let slice = graph::slice(
        &conn,
        &GraphRequest {
            root: 9901,
            depth: 1,
            ..GraphRequest::default()
        },
    )
    .unwrap();
    let dashed: Vec<(i64, i64)> = slice
        .edges
        .iter()
        .filter(|e| e.why.is_some())
        .map(|e| (e.src, e.dst))
        .collect();
    assert!(
        dashed.contains(&(9901, 9903)) && dashed.contains(&(9901, 9904)),
        "{dashed:?}"
    );
    let plain = graph::slice(
        &conn,
        &GraphRequest {
            root: 9901,
            depth: 1,
            implied: false,
            ..GraphRequest::default()
        },
    )
    .unwrap();
    assert_eq!(plain.nodes.len(), 1);

    // paths ignore them unless asked
    let ask = |implied| {
        graph::path(
            &conn,
            &PathRequest {
                from: 9901,
                to: 9903,
                direction: Direction::Out,
                implied,
                ..PathRequest::default()
            },
        )
        .unwrap()
        .outcome
    };
    assert_ne!(ask(false), PathOutcome::Found);
    assert_eq!(ask(true), PathOutcome::Found);
}
