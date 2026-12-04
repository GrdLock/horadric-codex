//! Cipher bench checks on invented text (no game data): planted messages are found and beat the shuffled control.

use super::methods::{
    BookSettings, CodeValue, Combine, KeySettings, LATIN, SwapMap, SwapSettings, Take, Unit,
};
use super::text::{PastedText, TextSpec};
use super::*;

const STORY: &str = "The old mill stands at the edge of the village where the river bends toward the hills.
Every morning the miller walks the narrow road and counts the stones along the wall.
Nobody remembers who built the tower beyond the bridge or why it has no door.
Travellers say a treasure lies beneath the old oak near the well, but the farmers laugh.
In winter the wind is cold and the nights are long and quiet.
Children meet at the mill to hear stories of lost kings, hidden doors and a key that opens every gate.
The road north leads to the forest, and the forest leads to the sea.
Those who follow it carry bread, water and a lamp, for the path is dark after the third stone.";

fn text() -> TextSpec {
    TextSpec {
        game: None,
        pasted: vec![PastedText {
            name: "Invented story".into(),
            text: STORY.into(),
        }],
    }
}

fn codes(list: &[String]) -> Vec<Code> {
    list.iter()
        .map(|t| Code {
            text: t.clone(),
            place: None,
        })
        .collect()
}

/// Line-word-letter codes (from 1) for a message, picking a different spot for each letter where possible.
fn plant_book(message: &str) -> Vec<String> {
    let lines: Vec<Vec<Vec<char>>> = STORY
        .lines()
        .map(|l| {
            l.split_whitespace()
                .map(|w| {
                    w.chars()
                        .filter(|c| c.is_alphanumeric())
                        .collect::<Vec<_>>()
                })
                .filter(|w| !w.is_empty())
                .collect()
        })
        .collect();
    let mut spots: Vec<(usize, usize, usize, char)> = Vec::new();
    for (li, l) in lines.iter().enumerate() {
        for (wi, w) in l.iter().enumerate() {
            for (ci, c) in w.iter().enumerate() {
                spots.push((li + 1, wi + 1, ci + 1, c.to_ascii_lowercase()));
            }
        }
    }
    message
        .chars()
        .filter(|c| c.is_alphabetic())
        .enumerate()
        .map(|(k, ch)| {
            let all: Vec<_> = spots.iter().filter(|s| s.3 == ch).collect();
            let s = all[(k * 7) % all.len()];
            format!("{}-{}-{}", s.0, s.1, s.2)
        })
        .collect()
}

fn book(base: Vec<u8>, from_end: Vec<bool>) -> Method {
    Method::Book(BookSettings {
        meanings: vec![vec![Unit::Line, Unit::Word, Unit::Letter]],
        take: vec![Take::FirstLetter],
        base,
        from_end,
        wrap: vec![0],
        skip_titles: vec![false],
        skip_blank: vec![true],
        skip_punct: vec![true],
        tolerance: vec![0],
    })
}

fn recipe(list: Vec<String>, method: Method) -> Recipe {
    Recipe {
        codes: codes(&list),
        split: vec![Split::AsWritten],
        steps: Vec::new(),
        method,
        text: text(),
        judge: JudgeSpec {
            english: true,
            names: false,
            consistent: false,
            controls: 5,
        },
    }
}

fn top(r: &Recipe) -> (RunOutcome, ResultRow) {
    let ctx = prepare(None, None, r).unwrap();
    let out = run(r, &ctx, &RunControl::default(), None, &mut |_| {}).unwrap();
    let first = out.rows[0].clone();
    (out, first)
}

#[test]
fn finds_a_planted_book_cipher() {
    let r = recipe(
        plant_book("meet at the old mill"),
        book(vec![0, 1], vec![false, true]),
    );
    let (out, best) = top(&r);
    assert_eq!(best.text.to_lowercase(), "meetattheoldmill");
    assert_eq!(
        best.beats_control,
        Some(true),
        "best {} vs control {:?}",
        best.score,
        out.control
    );
    assert!(best.trace[0].from.contains("line"), "{:?}", best.trace[0]);
    assert!(out.finished);
}

#[test]
fn try_all_runs_every_combination() {
    let ctx = prepare(
        None,
        None,
        &recipe(plant_book("oak"), book(vec![0], vec![false])),
    )
    .unwrap();
    let one = count(&recipe(plant_book("oak"), book(vec![0], vec![false])), &ctx);
    let both = count(
        &recipe(plant_book("oak"), book(vec![0, 1], vec![false, true])),
        &ctx,
    );
    assert_eq!(one, 1);
    assert_eq!(both, 4);
    // trying every way of naming three parts
    let mut all = recipe(plant_book("oak"), book(vec![1], vec![false]));
    if let Method::Book(b) = &mut all.method {
        b.meanings.clear();
    }
    assert_eq!(count(&all, &ctx) as usize, methods::all_meanings(3).len());
}

#[test]
fn finds_a_running_key() {
    let plain = "the treasure lies beneath the old oak";
    let key: Vec<u8> = STORY
        .chars()
        .filter_map(|c| LATIN.find(c.to_ascii_uppercase()).map(|i| i as u8))
        .collect();
    let start = 37;
    let list: Vec<String> = plain
        .chars()
        .filter(|c| c.is_alphabetic())
        .enumerate()
        .map(|(i, c)| ((c as u8 - b'a' + 1) as i64 + key[start + i] as i64 + 1).to_string())
        .collect();
    let method = Method::RunningKey(KeySettings {
        value: vec![CodeValue::AsIs],
        combine: vec![Combine::Subtract, Combine::Add, Combine::Beaufort],
        base: vec![1],
        alphabet: vec![LATIN.into()],
        wrap: vec![true],
        start: None,
    });
    let (out, best) = top(&recipe(list, method));
    assert_eq!(best.text.to_lowercase(), plain.replace(' ', ""));
    assert_eq!(best.beats_control, Some(true), "{:?}", out.control);
    assert!(
        best.settings.iter().any(|s| s.value == "37"),
        "{:?}",
        best.settings
    );
}

#[test]
fn finds_a_to_one_with_a_shift() {
    let plain = "meet at the old mill";
    let list: Vec<String> = plain
        .chars()
        .filter(|c| c.is_alphabetic())
        .map(|c| ((c as u8 - b'a' + 3) % 26 + 1).to_string())
        .collect();
    let method = Method::LetterSwap(SwapSettings {
        map: vec![SwapMap::A1],
        keyword: Vec::new(),
        shift: (0..26).collect(),
        atbash: vec![false],
        wrap: vec![true],
    });
    let r = recipe(list, method);
    let ctx = prepare(None, None, &r).unwrap();
    assert_eq!(count(&r, &ctx), 26);
    let (out, best) = top(&r);
    assert_eq!(best.text.to_lowercase(), "meetattheoldmill");
    assert_eq!(best.beats_control, Some(true), "{:?}", out.control);
}

#[test]
fn splits_steps_and_numbers() {
    assert_eq!(Split::AsWritten.apply("12-3:45"), vec![12, 3, 45]);
    assert_eq!(Split::Pairs.apply("12345"), vec![12, 34, 5]);
    assert_eq!(
        Split::Widths { widths: vec![2, 1] }.apply("123456"),
        vec![12, 3, 45, 6]
    );
    let c = |v: i64| CodeRef {
        parts: vec![v],
        label: v.to_string(),
        place: None,
    };
    let seq: Vec<CodeRef> = (1..=6).map(c).collect();
    let cols = Step::Reorder {
        how: vec![Reorder::Columns { width: 3 }],
    }
    .apply(0, seq.clone());
    assert_eq!(
        cols.iter().map(|c| c.parts[0]).collect::<Vec<_>>(),
        vec![1, 4, 2, 5, 3, 6]
    );
    let back = Step::Reorder {
        how: vec![Reorder::Rows { width: 3 }],
    }
    .apply(0, cols);
    assert_eq!(
        back.iter().map(|c| c.parts[0]).collect::<Vec<_>>(),
        vec![1, 2, 3, 4, 5, 6]
    );
    let gaps = Step::Gaps.apply(0, vec![c(3), c(8), c(10)]);
    assert_eq!(
        gaps.iter().map(|c| c.parts[0]).collect::<Vec<_>>(),
        vec![5, 2]
    );
}

#[test]
fn keeps_runs_and_recipes() {
    let home = tempfile::tempdir().unwrap();
    let r = recipe(plant_book("oak"), book(vec![1], vec![false]));
    let saved = store::save_recipe(
        home.path(),
        store::SavedRecipe {
            id: String::new(),
            name: "Try".into(),
            custom: false,
            recipe: r.clone(),
            created: 0,
        },
    )
    .unwrap();
    let (out, _) = top(&r);
    let run = store::save_run(
        home.path(),
        store::RunRecord::from_outcome("a sentence".into(), r, &out),
    )
    .unwrap();
    store::set_verdict(home.path(), &run.id, store::Verdict::RuledOut).unwrap();
    let file = store::export(home.path()).unwrap();
    let other = tempfile::tempdir().unwrap();
    let got = store::import(other.path(), &file).unwrap();
    assert_eq!((got.recipes, got.runs), (1, 1));
    assert_eq!(
        store::runs(other.path()).unwrap()[0].verdict,
        store::Verdict::RuledOut
    );
    store::remove_recipe(home.path(), &saved.id).unwrap();
    assert!(store::recipes(home.path()).unwrap().is_empty());
}
