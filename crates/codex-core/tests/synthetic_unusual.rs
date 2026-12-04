//! What makes a file unusual (__synthetic__): a field only 3 of 321 items set, a word used once in all the text
//! next to a related word used once elsewhere, and one socketed effect where its siblings have three.
mod common;

use codex_core::unusual;
use common::Export;
use serde_json::{Value, json};

fn gem(effects: usize, forced: bool) -> Value {
    let list: Vec<Value> = (0..effects)
        .map(|i| json!({"nSlot": i + 2, "ptAttributes": [{"nValue": 5}]}))
        .collect();
    let mut v = json!({"nLevel": 7, "ptSocketedEffects": list});
    if forced {
        v["nForcedAffix"] = json!(42);
    }
    v
}

#[test]
fn rare_fields_words_and_shapes() {
    let e = Export::new();
    for i in 0..320 {
        e.write("Item", &format!("Test_Gem_{i:03}"), 9001 + i, gem(3, i < 2));
    }
    e.write("Item", "Test_Odd_Gem", 9400, gem(1, true));
    e.strings(
        "Item_Test_Odd_Gem",
        9401,
        &[("Name", "Odd Gem"), ("Flavor", "A zorblequant hum.")],
    );
    e.strings(
        "Item_Test_Gem_005",
        9402,
        &[
            ("Name", "Plain Gem"),
            ("Flavor", "Something unzorblequant."),
        ],
    );
    let (conn, src) = e.index("b", "B");

    let r = unusual::report(&conn, &src, 9400).unwrap();
    let field = r
        .cards
        .iter()
        .find(|c| c.kind == "rareField")
        .expect("rare field");
    assert_eq!(field.key, ".nForcedAffix");
    assert_eq!(field.big, "3");
    assert_eq!(field.links.len(), 2, "the other two that set it");

    let word = r
        .cards
        .iter()
        .find(|c| c.kind == "rareWord")
        .expect("rare word");
    assert_eq!(word.key, "zorblequant");
    assert!(
        word.sentence.contains("appears only here"),
        "{}",
        word.sentence
    );
    assert!(
        word.sentence
            .contains("“unzorblequant” appears only in Plain Gem"),
        "{}",
        word.sentence
    );

    let shape: Vec<_> = r.cards.iter().filter(|c| c.kind == "shape").collect();
    assert_eq!(
        shape.len(),
        1,
        "the nested list repeats its parent: {shape:#?}"
    );
    assert_eq!(shape[0].key, ".ptSocketedEffects");
    assert!(
        shape[0].sentence.contains("has 1 entry here"),
        "{}",
        shape[0].sentence
    );
    assert_eq!(r.siblings.len(), 3);

    // an ordinary gem: nothing stands out
    let plain = unusual::report(&conn, &src, 9100).unwrap();
    assert!(plain.cards.is_empty(), "{:#?}", plain.cards);
}
