//! Cipher bench: test ways of reading a set of codes against texts, without writing code.
//!
//! A recipe names the codes and how each splits into parts, optional steps that reorder or change the numbers,
//! one method (book cipher, running key, letter swap, list lookup, read as numbers, map reading), the texts and
//! the judges. Every setting is a list of choices; "Try all" sends every choice, and the run reads every
//! combination (a version). Readings are scored quickly, the best few hundred are judged in full, and the same
//! search on shuffled codes gives the control a real reading has to beat.

pub mod judge;
pub mod methods;
pub mod store;
pub mod text;

use std::collections::{BinaryHeap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Result, bail};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use judge::{Model, Rng, consistency};
use methods::{
    BookSettings, Cache, KeySettings, ListSettings, ListSource, NamedList, NumReading,
    NumberSettings, Reading, SwapSettings, Unit, WalkPlot, WalkSettings, all_meanings,
    pasted_lists,
};
use text::{Corpus, TextSpec};

/// Runs larger than this are refused (narrow a setting instead).
pub const MAX_VERSIONS: u64 = 500_000_000;
const KEEP: usize = 400;
const KEEP_CONTROL: usize = 12;
const SHOW: usize = 200;
const TRACED: usize = 60;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub world: i64,
    #[serde(default)]
    pub world_name: String,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Code {
    pub text: String,
    #[serde(default)]
    pub place: Option<Place>,
}

/// One code after splitting and steps.
#[derive(Debug, Clone)]
pub struct CodeRef {
    pub parts: Vec<i64>,
    pub label: String,
    pub place: Option<Place>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Split {
    /// Numbers inside a code split at any other mark (12-3-4 → 12, 3, 4).
    AsWritten,
    Pairs,
    Digits,
    /// The whole code as one number.
    Whole,
    /// Fixed widths, repeated (2,1 → 12 3 45 6).
    Widths {
        widths: Vec<usize>,
    },
}

impl Split {
    fn name(&self) -> String {
        match self {
            Split::AsWritten => "as written".into(),
            Split::Pairs => "pairs of digits".into(),
            Split::Digits => "single digits".into(),
            Split::Whole => "one number".into(),
            Split::Widths { widths } => {
                format!(
                    "widths {}",
                    widths
                        .iter()
                        .map(|w| w.to_string())
                        .collect::<Vec<_>>()
                        .join(", ")
                )
            }
        }
    }

    fn apply(&self, text: &str) -> Vec<i64> {
        let digits: Vec<u8> = text.bytes().filter(u8::is_ascii_digit).collect();
        let num = |d: &[u8]| -> i64 {
            std::str::from_utf8(d)
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0)
        };
        match self {
            Split::AsWritten => text
                .split(|c: char| !c.is_ascii_digit())
                .filter(|s| !s.is_empty())
                .map(|s| s.parse().unwrap_or(0))
                .collect(),
            Split::Pairs => digits.chunks(2).map(num).collect(),
            Split::Digits => digits.iter().map(|d| (d - b'0') as i64).collect(),
            Split::Whole => {
                if digits.is_empty() {
                    Vec::new()
                } else {
                    vec![num(&digits[digits.len().saturating_sub(18)..])]
                }
            }
            Split::Widths { widths } => {
                let ws: Vec<usize> = widths.iter().copied().filter(|w| *w > 0).collect();
                if ws.is_empty() {
                    return vec![num(&digits)];
                }
                let mut out = Vec::new();
                let (mut at, mut k) = (0, 0);
                while at < digits.len() {
                    let w = ws[k % ws.len()].min(digits.len() - at);
                    out.push(num(&digits[at..at + w]));
                    at += w;
                    k += 1;
                }
                out
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Reorder {
    Ascending,
    Descending,
    Reverse,
    /// Written in rows this wide, read down the columns.
    Columns {
        width: usize,
    },
    /// Written down columns this tall, read along the rows.
    Rows {
        width: usize,
    },
    /// Rail fence with this many rails, read back into order.
    Zigzag {
        rails: usize,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Step {
    Reorder {
        how: Vec<Reorder>,
    },
    Add {
        k: Vec<i64>,
    },
    Multiply {
        k: Vec<i64>,
    },
    Modulo {
        m: Vec<i64>,
    },
    DigitSum,
    ReverseDigits,
    Gaps,
    Sums,
    /// Every part becomes a code of its own.
    Flatten,
    /// All parts in order, regrouped this many to a code.
    Regroup {
        n: Vec<usize>,
    },
    ReverseParts,
}

fn permute(n: usize, how: &Reorder, codes: &[CodeRef]) -> Vec<usize> {
    let mut idx: Vec<usize> = (0..n).collect();
    match how {
        Reorder::Ascending => idx.sort_by(|&a, &b| codes[a].parts.cmp(&codes[b].parts)),
        Reorder::Descending => idx.sort_by(|&a, &b| codes[b].parts.cmp(&codes[a].parts)),
        Reorder::Reverse => idx.reverse(),
        Reorder::Columns { width } => {
            let w = (*width).max(1);
            idx = (0..w).flat_map(|c| (c..n).step_by(w)).collect();
        }
        Reorder::Rows { width } => {
            let w = (*width).max(1);
            let cols: Vec<usize> = (0..w).flat_map(|c| (c..n).step_by(w)).collect();
            let mut inv = vec![0; n];
            for (i, &p) in cols.iter().enumerate() {
                inv[p] = i;
            }
            idx = inv;
        }
        Reorder::Zigzag { rails } => {
            let r = (*rails).max(2);
            let cycle = 2 * (r - 1);
            let rail_of = |i: usize| {
                let k = i % cycle;
                if k < r { k } else { cycle - k }
            };
            let mut order: Vec<usize> = (0..n).collect();
            order.sort_by_key(|&i| (rail_of(i), i));
            // order[j] = the plain position the j-th code belongs to
            let mut out = vec![0; n];
            for (j, &p) in order.iter().enumerate() {
                out[p] = j;
            }
            idx = out;
        }
    }
    idx
}

impl Step {
    fn alternatives(&self) -> usize {
        match self {
            Step::Reorder { how } => how.len().max(1),
            Step::Add { k } | Step::Multiply { k } => k.len().max(1),
            Step::Modulo { m } => m.len().max(1),
            Step::Regroup { n } => n.len().max(1),
            _ => 1,
        }
    }

    fn describe(&self, i: usize) -> String {
        match self {
            Step::Reorder { how } => match how.get(i) {
                Some(Reorder::Ascending) | None => "sort smallest first".into(),
                Some(Reorder::Descending) => "sort largest first".into(),
                Some(Reorder::Reverse) => "reverse the order".into(),
                Some(Reorder::Columns { width }) => format!("rows of {width}, read by columns"),
                Some(Reorder::Rows { width }) => format!("columns of {width}, read by rows"),
                Some(Reorder::Zigzag { rails }) => format!("zigzag over {rails} rails"),
            },
            Step::Add { k } => format!("add {}", k.get(i).copied().unwrap_or(0)),
            Step::Multiply { k } => format!("multiply by {}", k.get(i).copied().unwrap_or(1)),
            Step::Modulo { m } => format!(
                "remainder after dividing by {}",
                m.get(i).copied().unwrap_or(26)
            ),
            Step::DigitSum => "sum of digits".into(),
            Step::ReverseDigits => "reverse the digits".into(),
            Step::Gaps => "gaps between codes".into(),
            Step::Sums => "running sums".into(),
            Step::Flatten => "every part a code".into(),
            Step::Regroup { n } => {
                format!("regroup {} parts to a code", n.get(i).copied().unwrap_or(2))
            }
            Step::ReverseParts => "reverse the parts of each code".into(),
        }
    }

    fn apply(&self, i: usize, codes: Vec<CodeRef>) -> Vec<CodeRef> {
        let map = |codes: Vec<CodeRef>, f: &dyn Fn(i64) -> i64| -> Vec<CodeRef> {
            codes
                .into_iter()
                .map(|mut c| {
                    c.parts = c.parts.iter().map(|&v| f(v)).collect();
                    c
                })
                .collect()
        };
        match self {
            Step::Reorder { how } => {
                let how = how.get(i).cloned().unwrap_or(Reorder::Ascending);
                let p = permute(codes.len(), &how, &codes);
                p.iter().map(|&k| codes[k].clone()).collect()
            }
            Step::Add { k } => {
                let k = k.get(i).copied().unwrap_or(0);
                map(codes, &|v| v + k)
            }
            Step::Multiply { k } => {
                let k = k.get(i).copied().unwrap_or(1);
                map(codes, &|v| v.saturating_mul(k))
            }
            Step::Modulo { m } => {
                let m = m.get(i).copied().unwrap_or(26).max(1);
                map(codes, &|v| v.rem_euclid(m))
            }
            Step::DigitSum => map(codes, &|v| {
                v.abs().to_string().bytes().map(|b| (b - b'0') as i64).sum()
            }),
            Step::ReverseDigits => map(codes, &|v| {
                v.abs()
                    .to_string()
                    .chars()
                    .rev()
                    .collect::<String>()
                    .parse()
                    .unwrap_or(0)
            }),
            Step::Gaps | Step::Sums => {
                let mut out = Vec::new();
                let mut acc: Vec<i64> = Vec::new();
                for (k, c) in codes.iter().enumerate() {
                    if matches!(self, Step::Gaps) {
                        if k == 0 {
                            continue;
                        }
                        let prev = &codes[k - 1];
                        let parts = c
                            .parts
                            .iter()
                            .enumerate()
                            .map(|(j, v)| v - prev.parts.get(j).copied().unwrap_or(0))
                            .collect();
                        out.push(CodeRef { parts, ..c.clone() });
                    } else {
                        for (j, v) in c.parts.iter().enumerate() {
                            if acc.len() <= j {
                                acc.push(0);
                            }
                            acc[j] += v;
                        }
                        out.push(CodeRef {
                            parts: acc[..c.parts.len()].to_vec(),
                            ..c.clone()
                        });
                    }
                }
                out
            }
            Step::Flatten => codes
                .into_iter()
                .flat_map(|c| {
                    c.parts
                        .iter()
                        .map(|&v| CodeRef {
                            parts: vec![v],
                            label: v.to_string(),
                            place: c.place.clone(),
                        })
                        .collect::<Vec<_>>()
                })
                .collect(),
            Step::Regroup { n } => {
                let n = n.get(i).copied().unwrap_or(2).max(1);
                let flat: Vec<(i64, Option<Place>)> = codes
                    .iter()
                    .flat_map(|c| c.parts.iter().map(|&v| (v, c.place.clone())))
                    .collect();
                flat.chunks(n)
                    .map(|ch| CodeRef {
                        parts: ch.iter().map(|x| x.0).collect(),
                        label: ch
                            .iter()
                            .map(|x| x.0.to_string())
                            .collect::<Vec<_>>()
                            .join("-"),
                        place: ch[0].1.clone(),
                    })
                    .collect()
            }
            Step::ReverseParts => codes
                .into_iter()
                .map(|mut c| {
                    c.parts.reverse();
                    c
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Method {
    Book(BookSettings),
    RunningKey(KeySettings),
    LetterSwap(SwapSettings),
    ListLookup(ListSettings),
    Numbers(NumberSettings),
    MapWalk(WalkSettings),
}

impl Method {
    pub fn name(&self) -> &'static str {
        match self {
            Method::Book(_) => "Book cipher",
            Method::RunningKey(_) => "Running key",
            Method::LetterSwap(_) => "Letter swap",
            Method::ListLookup(_) => "List lookup",
            Method::Numbers(_) => "Read as numbers",
            Method::MapWalk(_) => "Map reading",
        }
    }

    fn uses_text(&self) -> bool {
        matches!(self, Method::Book(_) | Method::RunningKey(_))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JudgeSpec {
    #[serde(default = "yes")]
    pub english: bool,
    #[serde(default)]
    pub names: bool,
    #[serde(default)]
    pub consistent: bool,
    /// How many shuffled copies of the codes to search as the control (0 = none).
    #[serde(default = "three")]
    pub controls: usize,
}

fn yes() -> bool {
    true
}
fn three() -> usize {
    3
}

impl Default for JudgeSpec {
    fn default() -> Self {
        JudgeSpec {
            english: true,
            names: false,
            consistent: false,
            controls: 3,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recipe {
    pub codes: Vec<Code>,
    #[serde(default)]
    pub split: Vec<Split>,
    #[serde(default)]
    pub steps: Vec<Step>,
    pub method: Method,
    #[serde(default)]
    pub text: TextSpec,
    #[serde(default)]
    pub judge: JudgeSpec,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Setting {
    pub label: String,
    pub value: String,
}

impl Setting {
    pub fn new(label: &str, value: impl Into<String>) -> Setting {
        Setting {
            label: label.to_string(),
            value: value.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TraceLine {
    pub code: String,
    pub piece: String,
    pub from: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultRow {
    pub score: f64,
    pub readable: Option<f64>,
    pub fit: Option<f64>,
    pub names: Vec<String>,
    pub consistent: Option<f64>,
    pub beats_control: Option<bool>,
    pub text: String,
    pub pieces: Vec<String>,
    pub words: bool,
    pub settings: Vec<Setting>,
    pub item: Option<String>,
    pub trace: Vec<TraceLine>,
    pub plot: Option<WalkPlot>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlSummary {
    pub shuffles: usize,
    /// The best score each shuffled copy reached.
    pub best: Vec<f64>,
    pub max: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunOutcome {
    pub versions: u64,
    pub done: u64,
    pub finished: bool,
    pub elapsed_ms: u64,
    pub texts: usize,
    pub rows: Vec<ResultRow>,
    pub control: ControlSummary,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub done: u64,
    pub total: u64,
    pub best: f64,
}

#[derive(Default)]
pub struct RunControl {
    pub cancel: AtomicBool,
    pub pause: AtomicBool,
}

/// What a run reads, gathered before it starts (the only part that touches the index).
pub struct Ctx {
    pub corpus: Corpus,
    pub model: Model,
    pub sno_names: HashMap<i64, String>,
    pub lists: Vec<NamedList>,
    pub lists_by_name: Vec<usize>,
}

/// The codes after one split, before steps.
fn split_codes(codes: &[Code], split: &Split) -> Vec<CodeRef> {
    codes
        .iter()
        .filter(|c| c.text.bytes().any(|b| b.is_ascii_digit()))
        .map(|c| CodeRef {
            parts: split.apply(&c.text),
            label: c.text.trim().to_string(),
            place: c.place.clone(),
        })
        .filter(|c| !c.parts.is_empty())
        .collect()
}

fn splits(r: &Recipe) -> Vec<Split> {
    if r.split.is_empty() {
        vec![Split::AsWritten]
    } else {
        r.split.clone()
    }
}

/// Every combination of choices in `dims` (mixed radix, last fastest).
fn combos(dims: &[usize]) -> impl Iterator<Item = Vec<usize>> + '_ {
    let total: usize = dims.iter().map(|d| (*d).max(1)).product();
    (0..total).map(move |mut n| {
        let mut out = vec![0; dims.len()];
        for k in (0..dims.len()).rev() {
            let d = dims[k].max(1);
            out[k] = n % d;
            n /= d;
        }
        out
    })
}

/// Every set of codes the splits and steps make: (split index, step choices, codes).
fn code_sets(r: &Recipe) -> Vec<(usize, Vec<usize>, Vec<CodeRef>)> {
    let step_dims: Vec<usize> = r.steps.iter().map(Step::alternatives).collect();
    let mut out = Vec::new();
    for (si, split) in splits(r).iter().enumerate() {
        let base = split_codes(&r.codes, split);
        for choice in combos(&step_dims) {
            let mut codes = base.clone();
            for (step, &c) in r.steps.iter().zip(&choice) {
                codes = step.apply(c, codes);
            }
            out.push((si, choice, codes));
        }
    }
    out
}

/// Reads the texts, lists and file names a recipe needs. `conn` is the build (None for pasted text only).
pub fn prepare(conn: Option<&Connection>, older: Option<&Connection>, r: &Recipe) -> Result<Ctx> {
    let mut corpus = Corpus::default();
    let needs_text = r.method.uses_text()
        || matches!(&r.method, Method::ListLookup(l) if matches!(l.source, ListSource::Texts));
    if needs_text || r.judge.english {
        if let (Some(conn), Some(g)) = (conn, &r.text.game) {
            corpus.items.extend(text::game_items(conn, older, g)?);
        }
        corpus
            .items
            .extend(r.text.pasted.iter().map(text::pasted_item));
    }
    let names = match conn {
        Some(c) if r.judge.names => text::display_words(c)?,
        _ => HashSet::new(),
    };
    let model = Model::new(&corpus, names);
    let mut sno_names = HashMap::new();
    if let (Some(conn), Method::Numbers(n)) = (conn, &r.method)
        && n.readings.contains(&NumReading::FileIds)
    {
        let mut values: HashSet<i64> = HashSet::new();
        for (_, _, codes) in code_sets(r) {
            for c in codes {
                let d: String = c.label.chars().filter(|c| c.is_ascii_digit()).collect();
                if let Ok(v) = d.parse::<i64>() {
                    values.insert(v);
                }
            }
        }
        let list = serde_json::to_string(&values.into_iter().collect::<Vec<_>>())?;
        let mut stmt = conn.prepare(
            "SELECT t.sno, COALESCE(g.name || '/', '') || COALESCE(f.name, t.name) FROM toc t LEFT JOIN grp g ON g.id = t.grp
             LEFT JOIN file f ON f.sno = t.sno WHERE t.sno IN (SELECT value FROM json_each(?1))",
        )?;
        for row in stmt.query_map([&list], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })? {
            let (s, n) = row?;
            sno_names.insert(s, n);
        }
    }
    let mut lists = Vec::new();
    if let Method::ListLookup(l) = &r.method {
        match &l.source {
            ListSource::Pasted { text } => lists = pasted_lists(text),
            ListSource::Texts => {
                lists = corpus
                    .items
                    .iter()
                    .map(|i| NamedList {
                        name: i.name.clone(),
                        items: i.pages.clone(),
                    })
                    .collect();
            }
            ListSource::Links {
                list_group,
                item_group,
            } => {
                if let Some(conn) = conn {
                    lists = linked_lists(conn, list_group, item_group)?;
                }
            }
        }
    }
    let mut lists_by_name: Vec<usize> = (0..lists.len()).collect();
    lists_by_name.sort_by(|&a, &b| {
        lists[a]
            .name
            .to_lowercase()
            .cmp(&lists[b].name.to_lowercase())
    });
    Ok(Ctx {
        corpus,
        model,
        sno_names,
        lists,
        lists_by_name,
    })
}

/// Lists made of files: each file of `list_group` (in id order) lists the files of `item_group` it points at.
fn linked_lists(conn: &Connection, list_group: &str, item_group: &str) -> Result<Vec<NamedList>> {
    let mut stmt = conn.prepare(
        "SELECT f.id, f.name, COALESCE(NULLIF(t.display, ''), t.name)
         FROM file f JOIN grp g ON g.id = f.grp
         JOIN sno_ref r ON r.src = f.id JOIN file t ON t.sno = r.dst JOIN grp tg ON tg.id = t.grp
         WHERE g.name = ?1 COLLATE NOCASE AND tg.name = ?2 COLLATE NOCASE
         ORDER BY f.sno, r.rowid",
    )?;
    let mut out: Vec<NamedList> = Vec::new();
    let mut last = None;
    for row in stmt.query_map([list_group, item_group], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })? {
        let (id, name, item) = row?;
        if last != Some(id) {
            out.push(NamedList {
                name,
                items: Vec::new(),
            });
            last = Some(id);
        }
        let item = text::plain_text(&item);
        if let Some(l) = out.last_mut()
            && !l.items.contains(&item)
        {
            l.items.push(item);
        }
    }
    Ok(out)
}

fn parts_n(codes: &[CodeRef]) -> usize {
    codes.iter().map(|c| c.parts.len()).max().unwrap_or(0)
}

fn meanings_for(r: &Recipe, codes: &[CodeRef]) -> Vec<Vec<Unit>> {
    match &r.method {
        Method::Book(b) if b.meanings.is_empty() => all_meanings(parts_n(codes)),
        Method::Book(b) => b.meanings.clone(),
        _ => Vec::new(),
    }
}

fn method_dims(r: &Recipe, meanings: &[Vec<Unit>]) -> Vec<usize> {
    match &r.method {
        Method::Book(b) => b.dims(meanings),
        Method::RunningKey(k) => k.dims(),
        Method::LetterSwap(s) => s.dims(),
        Method::ListLookup(l) => l.dims(),
        Method::Numbers(n) => n.dims(),
        Method::MapWalk(w) => w.dims(),
    }
}

fn items(r: &Recipe, ctx: &Ctx) -> Vec<Option<usize>> {
    if r.method.uses_text() {
        (0..ctx.corpus.items.len()).map(Some).collect()
    } else {
        vec![None]
    }
}

fn positions(
    r: &Recipe,
    ctx: &Ctx,
    idx: &[usize],
    item: Option<usize>,
    cache: &mut Cache,
    n: usize,
) -> usize {
    match (&r.method, item) {
        (Method::RunningKey(k), Some(i)) => k.positions(idx, &ctx.corpus.items[i], cache, n),
        _ => 1,
    }
}

fn total_parts(codes: &[CodeRef]) -> usize {
    codes.iter().map(|c| c.parts.len()).sum()
}

/// How many versions a recipe covers.
pub fn count(r: &Recipe, ctx: &Ctx) -> u64 {
    let mut total = 0u64;
    let mut cache = Cache::default();
    for (_, _, codes) in code_sets(r) {
        let meanings = meanings_for(r, &codes);
        let dims = method_dims(r, &meanings);
        let per: u64 = dims.iter().map(|d| (*d).max(1) as u64).product();
        for item in items(r, ctx) {
            cache.set_item(item);
            match &r.method {
                Method::RunningKey(k) => {
                    // positions depend only on the alphabet
                    for a in 0..dims[3] {
                        let mut idx = vec![0; dims.len()];
                        idx[3] = a;
                        let p = k.positions(
                            &idx,
                            &ctx.corpus.items[item.unwrap_or(0)],
                            &mut cache,
                            total_parts(&codes),
                        );
                        total += per / dims[3].max(1) as u64 * p as u64;
                    }
                }
                _ => total += per,
            }
        }
    }
    total
}

#[allow(clippy::too_many_arguments)]
fn read_one(
    r: &Recipe,
    ctx: &Ctx,
    meanings: &[Vec<Unit>],
    idx: &[usize],
    codes: &[CodeRef],
    item: Option<usize>,
    pos: usize,
    cache: &mut Cache,
    trace: bool,
) -> Option<Reading> {
    match &r.method {
        Method::Book(b) => b.read(
            meanings,
            idx,
            codes,
            &ctx.corpus.items[item?],
            cache,
            &ctx.model,
            trace,
        ),
        Method::RunningKey(k) => k.read(idx, codes, &ctx.corpus.items[item?], pos, cache, trace),
        Method::LetterSwap(s) => s.read(idx, codes, trace),
        Method::ListLookup(l) => l.read(idx, codes, &ctx.lists, &ctx.lists_by_name, trace),
        Method::Numbers(n) => n.read(idx, codes, &ctx.sno_names, trace),
        Method::MapWalk(w) => w.read(idx, codes, trace),
    }
}

fn describe(r: &Recipe, meanings: &[Vec<Unit>], idx: &[usize], pos: usize) -> Vec<Setting> {
    match &r.method {
        Method::Book(b) => b.describe(meanings, idx),
        Method::RunningKey(k) => k.describe(idx, pos),
        Method::LetterSwap(s) => s.describe(idx),
        Method::ListLookup(l) => l.describe(idx),
        Method::Numbers(n) => n.describe(idx),
        Method::MapWalk(w) => w.describe(idx),
    }
}

#[derive(Clone)]
struct Key {
    set: usize,
    method: Vec<usize>,
    item: Option<usize>,
    pos: usize,
}

struct Kept {
    fast: f32,
    key: Key,
    reading: Reading,
}

impl PartialEq for Kept {
    fn eq(&self, o: &Self) -> bool {
        self.fast == o.fast
    }
}
impl Eq for Kept {}
impl PartialOrd for Kept {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Kept {
    // a min-heap on the quick score: the worst kept reading is on top
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        o.fast.total_cmp(&self.fast)
    }
}

fn keep(heap: &mut BinaryHeap<Kept>, k: Kept, max: usize) {
    if heap.len() < max {
        heap.push(k);
    } else if heap.peek().is_some_and(|w| k.fast > w.fast) {
        heap.pop();
        heap.push(k);
    }
}

fn fast_score(ctx: &Ctx, rd: &Reading) -> f32 {
    let mut s = if rd.text_like {
        ctx.model.fast(&rd.pieces, rd.words)
    } else {
        -10.0
    };
    if let Some(f) = rd.fit {
        s = s.max((f as f32 - 100.0) / 10.0);
    }
    s
}

struct Judged {
    score: f64,
    readable: Option<f64>,
    names: Vec<String>,
    consistent: Option<f64>,
}

fn judge(r: &Recipe, ctx: &Ctx, rd: &Reading, keys: &[String]) -> Judged {
    let readable =
        (r.judge.english && rd.text_like).then(|| ctx.model.readable(&rd.pieces, rd.words));
    let names = if r.judge.names {
        ctx.model.names_in(&rd.pieces, rd.words)
    } else {
        Vec::new()
    };
    let consistent = if r.judge.consistent {
        consistency(keys, &rd.pieces)
    } else {
        None
    };
    let mut score = match (readable, rd.fit) {
        (Some(a), Some(f)) => a.max(f),
        (Some(a), None) => a,
        (None, Some(f)) => f,
        (None, None) => 0.0,
    };
    score += (names.len() as f64 * 5.0).min(20.0);
    if let Some(c) = consistent {
        score *= 0.5 + 0.5 * c;
    }
    Judged {
        score,
        readable,
        names,
        consistent,
    }
}

fn code_keys(codes: &[CodeRef], pieces: usize) -> Vec<String> {
    // one key per piece: the code's parts when pieces match codes, each part otherwise
    if pieces == codes.len() {
        codes.iter().map(|c| format!("{:?}", c.parts)).collect()
    } else {
        codes
            .iter()
            .flat_map(|c| c.parts.iter().map(|p| p.to_string()))
            .collect()
    }
}

/// Runs a recipe. `budget` stops after that many versions (estimates); progress is reported about 4 times a second.
pub fn run(
    r: &Recipe,
    ctx: &Ctx,
    control: &RunControl,
    budget: Option<u64>,
    progress: &mut dyn FnMut(Progress),
) -> Result<RunOutcome> {
    let started = Instant::now();
    let total = count(r, ctx);
    if total > MAX_VERSIONS {
        bail!(
            "this run covers {total} versions; narrow a setting to bring it under {MAX_VERSIONS}"
        );
    }
    if r.method.uses_text() && ctx.corpus.items.is_empty() {
        bail!("no text to read: pick game text or paste some");
    }
    let sets = code_sets(r);
    if sets.iter().all(|s| s.2.is_empty()) {
        bail!("no codes: paste some numbers first");
    }
    let shuffles = r.judge.controls.min(20);
    let mut real: BinaryHeap<Kept> = BinaryHeap::new();
    let mut ctrl: Vec<BinaryHeap<Kept>> = (0..shuffles).map(|_| BinaryHeap::new()).collect();
    let mut done = 0u64;
    let mut last_report = Instant::now();
    let mut cache = Cache::default();
    let mut best = f32::NEG_INFINITY;
    let mut stopped = false;
    'sets: for (set_i, (_, _, codes)) in sets.iter().enumerate() {
        if codes.is_empty() {
            continue;
        }
        let meanings = meanings_for(r, codes);
        let dims = method_dims(r, &meanings);
        let mut rng = Rng::new(set_i as u64 + 7);
        let perms: Vec<Vec<CodeRef>> = (0..shuffles)
            .map(|_| {
                let mut c = codes.clone();
                rng.shuffle(&mut c);
                c
            })
            .collect();
        let n = total_parts(codes);
        for item in items(r, ctx) {
            cache.set_item(item);
            for idx in combos(&dims) {
                let npos = positions(r, ctx, &idx, item, &mut cache, n);
                for pos in 0..npos {
                    done += 1;
                    if done & 1023 == 0 {
                        while control.pause.load(Ordering::Relaxed)
                            && !control.cancel.load(Ordering::Relaxed)
                        {
                            std::thread::sleep(Duration::from_millis(50));
                        }
                        if control.cancel.load(Ordering::Relaxed)
                            || budget.is_some_and(|b| done >= b)
                        {
                            stopped = true;
                            break 'sets;
                        }
                        if last_report.elapsed() >= Duration::from_millis(250) {
                            last_report = Instant::now();
                            progress(Progress {
                                done,
                                total,
                                best: best as f64,
                            });
                        }
                    }
                    let key = Key {
                        set: set_i,
                        method: idx.clone(),
                        item,
                        pos,
                    };
                    if let Some(rd) =
                        read_one(r, ctx, &meanings, &idx, codes, item, pos, &mut cache, false)
                    {
                        let fast = fast_score(ctx, &rd);
                        best = best.max(fast);
                        keep(
                            &mut real,
                            Kept {
                                fast,
                                key: key.clone(),
                                reading: rd,
                            },
                            KEEP,
                        );
                    }
                    for (s, perm) in perms.iter().enumerate() {
                        if let Some(rd) =
                            read_one(r, ctx, &meanings, &idx, perm, item, pos, &mut cache, false)
                        {
                            let fast = fast_score(ctx, &rd);
                            keep(
                                &mut ctrl[s],
                                Kept {
                                    fast,
                                    key: key.clone(),
                                    reading: rd,
                                },
                                KEEP_CONTROL,
                            );
                        }
                    }
                }
            }
        }
    }
    // the control: the best full score each shuffled search reached
    let mut control_best = Vec::new();
    for (s, heap) in ctrl.into_iter().enumerate() {
        let mut b: f64 = 0.0;
        for k in heap {
            let codes = &sets[k.key.set].2;
            let mut rng = Rng::new(k.key.set as u64 + 7);
            let mut perm = codes.clone();
            for _ in 0..=s {
                perm = codes.clone();
                rng.shuffle(&mut perm);
            }
            let keys = code_keys(&perm, k.reading.pieces.len());
            b = b.max(judge(r, ctx, &k.reading, &keys).score);
        }
        control_best.push(b);
    }
    let control_max = control_best.iter().copied().fold(0.0, f64::max);
    // the real readings, judged in full, best first, one row per distinct reading
    let mut rows: Vec<(f64, Kept, Judged)> = real
        .into_iter()
        .map(|k| {
            let keys = code_keys(&sets[k.key.set].2, k.reading.pieces.len());
            let j = judge(r, ctx, &k.reading, &keys);
            (j.score, k, j)
        })
        .collect();
    rows.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut seen: HashSet<(String, Option<usize>)> = HashSet::new();
    let mut out_rows = Vec::new();
    for (score, k, j) in rows {
        let text = if k.reading.words {
            k.reading.pieces.join(" ")
        } else {
            k.reading.pieces.concat()
        };
        if !seen.insert((text.to_lowercase(), k.key.item)) {
            continue;
        }
        if out_rows.len() >= SHOW {
            break;
        }
        let (split_i, steps_i, codes) = &sets[k.key.set];
        let meanings = meanings_for(r, codes);
        let mut settings = vec![Setting::new("Split", splits(r)[*split_i].name())];
        for (step, &c) in r.steps.iter().zip(steps_i) {
            settings.push(Setting::new("Step", step.describe(c)));
        }
        settings.push(Setting::new("Method", r.method.name()));
        settings.extend(describe(r, &meanings, &k.key.method, k.key.pos));
        let trace = if out_rows.len() < TRACED {
            cache.set_item(k.key.item);
            read_one(
                r,
                ctx,
                &meanings,
                &k.key.method,
                codes,
                k.key.item,
                k.key.pos,
                &mut cache,
                true,
            )
            .map(|x| x.trace)
            .unwrap_or_default()
        } else {
            Vec::new()
        };
        out_rows.push(ResultRow {
            score,
            readable: j.readable,
            fit: k.reading.fit,
            names: j.names,
            consistent: j.consistent,
            beats_control: (shuffles > 0).then_some(score > control_max + 1e-9),
            text,
            pieces: k.reading.pieces,
            words: k.reading.words,
            settings,
            item: k.key.item.map(|i| ctx.corpus.items[i].name.clone()),
            trace,
            plot: k.reading.plot,
        });
    }
    progress(Progress {
        done,
        total,
        best: best as f64,
    });
    Ok(RunOutcome {
        versions: total,
        done,
        finished: !stopped,
        elapsed_ms: started.elapsed().as_millis() as u64,
        texts: ctx.corpus.items.len(),
        rows: out_rows,
        control: ControlSummary {
            shuffles,
            best: control_best,
            max: control_max,
        },
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Estimate {
    pub versions: u64,
    pub texts: usize,
    pub letters: usize,
    /// Expected run time in milliseconds (from a short sample run).
    pub ms: u64,
    pub too_big: bool,
}

/// The size of a run and how long it should take, from a sample of up to ~300 ms.
pub fn estimate(r: &Recipe, ctx: &Ctx) -> Result<Estimate> {
    let versions = count(r, ctx);
    let too_big = versions > MAX_VERSIONS;
    let mut ms = 0;
    if !too_big && versions > 0 {
        let control = RunControl::default();
        let started = Instant::now();
        let mut budget = 2_048u64;
        let mut done = 0;
        while started.elapsed() < Duration::from_millis(300) && done < versions {
            let out = run(r, ctx, &control, Some(budget.min(versions)), &mut |_| {})?;
            done = out.done;
            if out.finished {
                break;
            }
            budget *= 4;
        }
        let spent = started.elapsed().as_secs_f64() * 1000.0;
        ms = if done >= versions {
            spent as u64
        } else {
            (spent / done.max(1) as f64 * versions as f64) as u64
        };
    }
    Ok(Estimate {
        versions,
        texts: ctx.corpus.items.len(),
        letters: ctx.corpus.letters(),
        ms,
        too_big,
    })
}

#[cfg(test)]
mod tests;
