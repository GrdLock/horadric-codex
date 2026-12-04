//! The ways of reading codes: book cipher, running key, letter swap, list lookup, read as numbers and map reading.
//! Each setting is a list of choices ("Try all" sends every choice); a version is one choice from each list.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use super::judge::{Model, letter_index};
use super::text::Item;
use super::{CodeRef, Place, Setting, TraceLine};

// ---------- shared ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Unit {
    Page,
    Paragraph,
    Line,
    Sentence,
    Word,
    Letter,
    Ignore,
}

impl Unit {
    fn rank(self) -> u8 {
        match self {
            Unit::Page => 0,
            Unit::Paragraph => 1,
            Unit::Line => 2,
            Unit::Sentence => 3,
            Unit::Word => 4,
            Unit::Letter => 5,
            Unit::Ignore => 9,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Unit::Page => "page",
            Unit::Paragraph => "paragraph",
            Unit::Line => "line",
            Unit::Sentence => "sentence",
            Unit::Word => "word",
            Unit::Letter => "letter",
            Unit::Ignore => "ignored",
        }
    }
}

/// Every way of naming `n` parts from coarse to fine (each part a smaller unit than the one before, or ignored).
pub fn all_meanings(n: usize) -> Vec<Vec<Unit>> {
    const UNITS: [Unit; 7] = [
        Unit::Page,
        Unit::Paragraph,
        Unit::Line,
        Unit::Sentence,
        Unit::Word,
        Unit::Letter,
        Unit::Ignore,
    ];
    let mut out = Vec::new();
    let mut cur = Vec::new();
    fn go(n: usize, cur: &mut Vec<Unit>, out: &mut Vec<Vec<Unit>>) {
        if cur.len() == n {
            if cur.iter().any(|u| *u != Unit::Ignore) {
                out.push(cur.clone());
            }
            return;
        }
        let last = cur
            .iter()
            .rev()
            .find(|u| **u != Unit::Ignore)
            .map(|u| u.rank());
        for u in UNITS {
            if u != Unit::Ignore && last.is_some_and(|l| u.rank() <= l) {
                continue;
            }
            // a sentence can't hold a line, nor a line a sentence: keep one of the two
            if (u == Unit::Sentence && cur.contains(&Unit::Line))
                || (u == Unit::Line && cur.contains(&Unit::Sentence))
            {
                continue;
            }
            cur.push(u);
            go(n, cur, out);
            cur.pop();
        }
    }
    go(n.min(6), &mut cur, &mut out);
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Take {
    Word,
    FirstLetter,
    LastLetter,
    Nth { n: usize },
}

impl Take {
    fn name(self) -> String {
        match self {
            Take::Word => "the word".into(),
            Take::FirstLetter => "the first letter".into(),
            Take::LastLetter => "the last letter".into(),
            Take::Nth { n } => format!("letter {n}"),
        }
    }
}

fn pick<T: Clone>(v: &[T], i: usize, default: T) -> T {
    v.get(i).cloned().unwrap_or(default)
}

fn dim<T>(v: &[T]) -> usize {
    v.len().max(1)
}

fn yes_no(b: bool) -> String {
    if b { "yes".into() } else { "no".into() }
}

/// What one version read.
#[derive(Debug, Clone, Default)]
pub struct Reading {
    pub pieces: Vec<String>,
    /// Pieces are words (joined with spaces), not letters.
    pub words: bool,
    /// Worth judging as English.
    pub text_like: bool,
    /// 0–100 for readings judged by how well they fit (valid dates, ends that meet) instead of English.
    pub fit: Option<f64>,
    pub plot: Option<WalkPlot>,
    pub trace: Vec<TraceLine>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WalkPlot {
    pub world: Option<i64>,
    pub world_name: Option<String>,
    pub starts: Vec<[f64; 2]>,
    pub ends: Vec<[f64; 2]>,
    pub crossings: Vec<[f64; 2]>,
}

/// Per-item caches (cleared when the item changes).
#[derive(Default)]
pub struct Cache {
    pub item: Option<usize>,
    streams: HashMap<(u32, bool, bool, bool), Stream>,
    keys: HashMap<String, Vec<u8>>,
    /// The book meanings to try for the current codes.
    pub meanings: Vec<Vec<Unit>>,
}

impl Cache {
    pub fn set_item(&mut self, item: Option<usize>) {
        if self.item != item {
            self.item = item;
            self.streams.clear();
            self.keys.clear();
        }
    }
}

// ---------- book cipher ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookSettings {
    /// What each part of a code means. Empty = try every coarse-to-fine naming.
    #[serde(default)]
    pub meanings: Vec<Vec<Unit>>,
    #[serde(default)]
    pub take: Vec<Take>,
    /// Count from 0 or 1.
    #[serde(default)]
    pub base: Vec<u8>,
    /// Count from the bottom (the end) instead of the top.
    #[serde(default)]
    pub from_end: Vec<bool>,
    /// 0 = lines as stored; otherwise re-wrapped at this many characters.
    #[serde(default)]
    pub wrap: Vec<u32>,
    #[serde(default)]
    pub skip_titles: Vec<bool>,
    #[serde(default)]
    pub skip_blank: Vec<bool>,
    /// Punctuation isn't counted (words made only of it, and marks inside words when counting letters).
    #[serde(default)]
    pub skip_punct: Vec<bool>,
    /// How far off the last pointer may be.
    #[serde(default)]
    pub tolerance: Vec<u32>,
}

struct BookPick {
    meaning: Vec<Unit>,
    take: Take,
    base: u8,
    from_end: bool,
    wrap: u32,
    skip_titles: bool,
    skip_blank: bool,
    skip_punct: bool,
    tolerance: u32,
}

impl BookSettings {
    pub fn dims(&self, meanings: &[Vec<Unit>]) -> Vec<usize> {
        vec![
            meanings.len().max(1),
            dim(&self.take),
            dim(&self.base),
            dim(&self.from_end),
            dim(&self.wrap),
            dim(&self.skip_titles),
            dim(&self.skip_blank),
            dim(&self.skip_punct),
            dim(&self.tolerance),
        ]
    }

    fn pick(&self, meanings: &[Vec<Unit>], i: &[usize]) -> BookPick {
        BookPick {
            meaning: meanings.get(i[0]).cloned().unwrap_or_default(),
            take: pick(&self.take, i[1], Take::FirstLetter),
            base: pick(&self.base, i[2], 1),
            from_end: pick(&self.from_end, i[3], false),
            wrap: pick(&self.wrap, i[4], 0),
            skip_titles: pick(&self.skip_titles, i[5], false),
            skip_blank: pick(&self.skip_blank, i[6], true),
            skip_punct: pick(&self.skip_punct, i[7], true),
            tolerance: pick(&self.tolerance, i[8], 0),
        }
    }

    pub fn describe(&self, meanings: &[Vec<Unit>], i: &[usize]) -> Vec<Setting> {
        let p = self.pick(meanings, i);
        let mut take = p.take.name();
        if p.meaning.iter().rev().find(|u| **u != Unit::Ignore) == Some(&Unit::Letter) {
            take = "that letter".into();
        }
        vec![
            Setting::new(
                "Parts mean",
                p.meaning
                    .iter()
                    .map(|u| u.name())
                    .collect::<Vec<_>>()
                    .join(", "),
            ),
            Setting::new("Take", take),
            Setting::new(
                "Count from",
                format!(
                    "{} from the {}",
                    p.base,
                    if p.from_end { "bottom" } else { "top" }
                ),
            ),
            Setting::new(
                "Lines",
                if p.wrap == 0 {
                    "as stored".into()
                } else {
                    format!("re-wrapped at {}", p.wrap)
                },
            ),
            Setting::new("Skip titles", yes_no(p.skip_titles)),
            Setting::new("Skip blank lines", yes_no(p.skip_blank)),
            Setting::new("Skip punctuation", yes_no(p.skip_punct)),
            Setting::new("Pointer may be off by", p.tolerance.to_string()),
        ]
    }

    #[allow(clippy::too_many_arguments)]
    pub fn read(
        &self,
        meanings: &[Vec<Unit>],
        i: &[usize],
        codes: &[CodeRef],
        item: &Item,
        cache: &mut Cache,
        model: &Model,
        trace: bool,
    ) -> Option<Reading> {
        let p = self.pick(meanings, i);
        if p.meaning.is_empty() {
            return None;
        }
        let key = (p.wrap, p.skip_titles, p.skip_blank, p.skip_punct);
        let stream = cache.streams.entry(key).or_insert_with(|| {
            Stream::build(item, p.wrap, p.skip_titles, p.skip_blank, p.skip_punct)
        });
        let ends_letter =
            p.meaning.iter().rev().find(|u| **u != Unit::Ignore) == Some(&Unit::Letter);
        let words = !ends_letter && p.take == Take::Word;
        let mut options: Vec<Vec<(String, String)>> = Vec::with_capacity(codes.len());
        for c in codes {
            let mut cands = Vec::new();
            let t = p.tolerance as i64;
            for off in -t..=t {
                if let Some(x) = stream.point(&p, &c.parts, off, trace) {
                    cands.push(x);
                }
            }
            if cands.is_empty() {
                cands.push(("?".into(), "out of range".into()));
            }
            options.push(cands);
        }
        let chosen = choose(&options, words, model);
        let mut out = Reading {
            words,
            text_like: true,
            ..Default::default()
        };
        for (k, (piece, from)) in chosen.into_iter().enumerate() {
            if trace {
                out.trace.push(TraceLine {
                    code: codes[k].label.clone(),
                    piece: piece.clone(),
                    from,
                });
            }
            out.pieces.push(piece);
        }
        Some(out)
    }
}

/// Picks one candidate per code: the path that reads best (letter or word pairs), when a pointer may be off.
fn choose(options: &[Vec<(String, String)>], words: bool, model: &Model) -> Vec<(String, String)> {
    if options.iter().all(|o| o.len() == 1) {
        return options.iter().map(|o| o[0].clone()).collect();
    }
    let pair = |a: Option<&str>, b: &str| -> f32 {
        if words {
            model.word_pair(a, b)
        } else {
            let last = a.and_then(|s| s.chars().last()).and_then(letter_index);
            match b.chars().next().and_then(letter_index) {
                Some(x) => model.letter_pair(last, x),
                None => -12.0,
            }
        }
    };
    let mut score: Vec<f32> = options[0].iter().map(|(p, _)| pair(None, p)).collect();
    let mut back: Vec<Vec<usize>> = vec![vec![0; options[0].len()]];
    for k in 1..options.len() {
        let mut next = vec![f32::NEG_INFINITY; options[k].len()];
        let mut from = vec![0usize; options[k].len()];
        for (j, (b, _)) in options[k].iter().enumerate() {
            for (i, (a, _)) in options[k - 1].iter().enumerate() {
                let s = score[i] + pair(Some(a), b);
                if s > next[j] {
                    next[j] = s;
                    from[j] = i;
                }
            }
        }
        score = next;
        back.push(from);
    }
    let mut j = (0..score.len())
        .max_by(|&a, &b| score[a].total_cmp(&score[b]))
        .unwrap_or(0);
    let mut out = vec![(String::new(), String::new()); options.len()];
    for k in (0..options.len()).rev() {
        out[k] = options[k][j].clone();
        j = back[k][j];
    }
    out
}

struct W {
    clean: String,
    letters: Vec<char>,
    page: u32,
    para: u32,
    sent: u32,
}

/// One item laid out for counting: words with their page, paragraph and sentence, and the lines.
pub struct Stream {
    words: Vec<W>,
    /// Word ranges of lines; a blank line has start == end.
    lines: Vec<(u32, u32)>,
}

fn is_title(line: &str) -> bool {
    let t = line.trim();
    !t.is_empty()
        && t.split_whitespace().count() <= 8
        && !t.ends_with(['.', '!', '?', ',', ';', ':'])
}

fn rewrap(text: &str, width: u32) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for w in text.split_whitespace() {
        if !cur.is_empty() && cur.chars().count() + 1 + w.chars().count() > width as usize {
            out.push(std::mem::take(&mut cur));
        }
        if !cur.is_empty() {
            cur.push(' ');
        }
        cur.push_str(w);
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

impl Stream {
    pub fn build(
        item: &Item,
        wrap: u32,
        skip_titles: bool,
        skip_blank: bool,
        skip_punct: bool,
    ) -> Stream {
        let mut words = Vec::new();
        let mut lines = Vec::new();
        let mut para = 0u32;
        let mut sent = 0u32;
        for (pi, page) in item.pages.iter().enumerate() {
            let mut stored: Vec<&str> = page.split('\n').collect();
            if skip_titles
                && let Some(first) = stored.iter().position(|l| !l.trim().is_empty())
                && is_title(stored[first])
                && stored[first + 1..].iter().any(|l| !l.trim().is_empty())
            {
                stored.remove(first);
            }
            // paragraphs, with the blank lines that follow each
            let mut paras: Vec<(Vec<&str>, usize)> = Vec::new();
            for l in stored {
                if l.trim().is_empty() {
                    if let Some(last) = paras.last_mut() {
                        last.1 += 1;
                    }
                } else if paras.last().is_none_or(|p| p.1 > 0) {
                    paras.push((vec![l], 0));
                } else if let Some(last) = paras.last_mut() {
                    last.0.push(l);
                }
            }
            let n = paras.len();
            for (k, (plines, blanks)) in paras.into_iter().enumerate() {
                para += 1;
                sent += 1;
                let laid: Vec<String> = if wrap == 0 {
                    plines.iter().map(|s| s.to_string()).collect()
                } else {
                    rewrap(&plines.join(" "), wrap)
                };
                for line in laid {
                    let start = words.len() as u32;
                    for tok in line.split_whitespace() {
                        let letters: Vec<char> = if skip_punct {
                            tok.chars().filter(|c| c.is_alphanumeric()).collect()
                        } else {
                            tok.chars().collect()
                        };
                        if letters.is_empty() {
                            continue;
                        }
                        let clean: String = tok
                            .chars()
                            .filter(|c| c.is_alphanumeric() || *c == '\'')
                            .collect();
                        words.push(W {
                            clean,
                            letters,
                            page: pi as u32,
                            para,
                            sent,
                        });
                        let end = tok.trim_end_matches(['"', '\'', ')', ']', '”', '’']);
                        if end.ends_with(['.', '!', '?']) {
                            sent += 1;
                        }
                    }
                    lines.push((start, words.len() as u32));
                }
                if !skip_blank && k + 1 < n {
                    let at = words.len() as u32;
                    for _ in 0..if wrap == 0 { blanks.max(1) } else { 1 } {
                        lines.push((at, at));
                    }
                }
            }
        }
        Stream { words, lines }
    }

    fn units(&self, a: usize, b: usize, unit: Unit) -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        match unit {
            Unit::Line => {
                for &(s, e) in &self.lines {
                    let (s, e) = (s as usize, e as usize);
                    if s == e {
                        if a < s && s < b {
                            out.push((s, s));
                        }
                    } else {
                        let (x, y) = (s.max(a), e.min(b));
                        if x < y {
                            out.push((x, y));
                        }
                    }
                }
            }
            Unit::Word => out.extend((a..b).map(|i| (i, i + 1))),
            _ => {
                let id = |w: &W| match unit {
                    Unit::Page => w.page,
                    Unit::Paragraph => w.para,
                    _ => w.sent,
                };
                let mut i = a;
                while i < b {
                    let k = id(&self.words[i]);
                    let mut j = i + 1;
                    while j < b && id(&self.words[j]) == k {
                        j += 1;
                    }
                    out.push((i, j));
                    i = j;
                }
            }
        }
        out
    }

    fn letters(&self, a: usize, b: usize) -> Vec<(char, usize)> {
        let mut out = Vec::new();
        for (i, w) in self.words.iter().enumerate().take(b).skip(a) {
            for &c in &w.letters {
                out.push((c, i));
            }
        }
        out
    }

    /// One code read through the parts: (piece, where it came from).
    fn point(
        &self,
        p: &BookPick,
        parts: &[i64],
        off: i64,
        trace: bool,
    ) -> Option<(String, String)> {
        let last = p.meaning.iter().rposition(|u| *u != Unit::Ignore)?;
        let (mut a, mut b) = (0usize, self.words.len());
        let mut path: Vec<String> = Vec::new();
        for (k, unit) in p.meaning.iter().enumerate() {
            if *unit == Unit::Ignore {
                continue;
            }
            let v = *parts.get(k)? + if k == last { off } else { 0 };
            let idx = v - p.base as i64;
            if idx < 0 {
                return None;
            }
            let idx = idx as usize;
            if trace {
                path.push(format!("{} {v}", unit.name()));
            }
            if *unit == Unit::Letter {
                let ls = self.letters(a, b);
                let at = if p.from_end {
                    ls.len().checked_sub(idx + 1)?
                } else {
                    idx
                };
                let (c, w) = *ls.get(at)?;
                let from = if trace {
                    format!("{} in “{}”", path.join(" › "), self.words[w].clean)
                } else {
                    String::new()
                };
                return Some((c.to_string(), from));
            }
            let us = self.units(a, b, *unit);
            let at = if p.from_end {
                us.len().checked_sub(idx + 1)?
            } else {
                idx
            };
            (a, b) = *us.get(at)?;
        }
        if a >= b {
            return None;
        }
        let ls = || self.letters(a, b);
        let (piece, w) = match p.take {
            Take::Word => (self.words[a].clean.clone(), a),
            Take::FirstLetter => ls().first().map(|(c, w)| (c.to_string(), *w))?,
            Take::LastLetter => ls().last().map(|(c, w)| (c.to_string(), *w))?,
            Take::Nth { n } => ls()
                .get(n.checked_sub(1)?)
                .map(|(c, w)| (c.to_string(), *w))?,
        };
        let from = if trace {
            format!(
                "{} › {} of “{}”",
                path.join(" › "),
                p.take.name(),
                self.words[w].clean
            )
        } else {
            String::new()
        };
        Some((piece, from))
    }
}

// ---------- running key ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CodeValue {
    AsIs,
    DigitSum,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Combine {
    Subtract,
    Add,
    Beaufort,
}

pub const LATIN: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeySettings {
    #[serde(default)]
    pub value: Vec<CodeValue>,
    #[serde(default)]
    pub combine: Vec<Combine>,
    /// A = 0 or A = 1.
    #[serde(default)]
    pub base: Vec<u8>,
    #[serde(default)]
    pub alphabet: Vec<String>,
    /// Wrap around the alphabet (otherwise values outside it read as "?").
    #[serde(default)]
    pub wrap: Vec<bool>,
    /// Where the key starts in the text (letters from 0); None = try every position.
    #[serde(default)]
    pub start: Option<usize>,
}

fn digit_sum(v: i64) -> i64 {
    v.abs().to_string().bytes().map(|b| (b - b'0') as i64).sum()
}

impl KeySettings {
    pub fn dims(&self) -> Vec<usize> {
        vec![
            dim(&self.value),
            dim(&self.combine),
            dim(&self.base),
            dim(&self.alphabet),
            dim(&self.wrap),
        ]
    }

    fn alphabet(&self, i: usize) -> String {
        let a = pick(&self.alphabet, i, LATIN.to_string()).to_uppercase();
        if a.chars().count() < 2 {
            LATIN.to_string()
        } else {
            a
        }
    }

    fn key<'c>(&self, i: &[usize], item: &Item, cache: &'c mut Cache) -> &'c [u8] {
        let alpha = self.alphabet(i[3]);
        cache.keys.entry(alpha.clone()).or_insert_with(|| {
            let chars: Vec<char> = alpha.chars().collect();
            item.pages
                .iter()
                .flat_map(|p| p.chars())
                .filter_map(|c| {
                    let u = c.to_uppercase().next().unwrap_or(c);
                    chars.iter().position(|&x| x == u).map(|p| p as u8)
                })
                .collect()
        })
    }

    pub fn positions(&self, i: &[usize], item: &Item, cache: &mut Cache, n: usize) -> usize {
        let len = self.key(i, item, cache).len();
        match self.start {
            Some(s) => usize::from(s + n <= len),
            None => (len + 1).saturating_sub(n),
        }
    }

    pub fn describe(&self, i: &[usize], pos: usize) -> Vec<Setting> {
        let combine = match pick(&self.combine, i[1], Combine::Subtract) {
            Combine::Subtract => "code minus key",
            Combine::Add => "code plus key",
            Combine::Beaufort => "key minus code (Beaufort)",
        };
        vec![
            Setting::new(
                "Code value",
                match pick(&self.value, i[0], CodeValue::AsIs) {
                    CodeValue::AsIs => "the number",
                    CodeValue::DigitSum => "the sum of its digits",
                },
            ),
            Setting::new("Combine", combine),
            Setting::new(
                "Letters count from",
                format!("A = {}", pick(&self.base, i[2], 1)),
            ),
            Setting::new("Alphabet", self.alphabet(i[3])),
            Setting::new("Wrap around", yes_no(pick(&self.wrap, i[4], true))),
            Setting::new(
                "Key starts at letter",
                (self.start.unwrap_or(pos)).to_string(),
            ),
        ]
    }

    pub fn read(
        &self,
        i: &[usize],
        codes: &[CodeRef],
        item: &Item,
        pos: usize,
        cache: &mut Cache,
        trace: bool,
    ) -> Option<Reading> {
        let value = pick(&self.value, i[0], CodeValue::AsIs);
        let combine = pick(&self.combine, i[1], Combine::Subtract);
        let base = pick(&self.base, i[2], 1) as i64;
        let wrap = pick(&self.wrap, i[4], true);
        let alpha: Vec<char> = self.alphabet(i[3]).chars().collect();
        let m = alpha.len() as i64;
        let start = self.start.unwrap_or(pos);
        let key = self.key(i, item, cache);
        let mut out = Reading {
            text_like: true,
            ..Default::default()
        };
        let mut k = start;
        for c in codes {
            for &part in &c.parts {
                let v = match value {
                    CodeValue::AsIs => part,
                    CodeValue::DigitSum => digit_sum(part),
                };
                let kv = *key.get(k)? as i64 + base;
                let p = match combine {
                    Combine::Subtract => v - kv,
                    Combine::Add => v + kv,
                    Combine::Beaufort => kv - v,
                };
                let idx = p - base;
                let piece = if wrap {
                    alpha[idx.rem_euclid(m) as usize].to_string()
                } else if (0..m).contains(&idx) {
                    alpha[idx as usize].to_string()
                } else {
                    "?".into()
                };
                if trace {
                    out.trace.push(TraceLine {
                        code: c.label.clone(),
                        piece: piece.clone(),
                        from: format!(
                            "{v} with key letter {} ‘{}’ ({kv}) at position {k}",
                            k - start + 1,
                            alpha[(kv - base) as usize]
                        ),
                    });
                }
                out.pieces.push(piece);
                k += 1;
            }
        }
        Some(out)
    }
}

// ---------- letter swap ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SwapMap {
    /// A = 1 … Z = 26.
    A1,
    /// A = 0 … Z = 25.
    A0,
    /// Phone keypad, a digit pressed several times (222 = C).
    PhoneTaps,
    /// Phone keypad, a digit then the letter's place on its key (23 = C).
    PhonePos,
    /// 5 × 5 square (I and J share a cell), row then column.
    Square5,
    /// 6 × 6 square with A–Z and 0–9, row then column.
    Square6,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwapSettings {
    #[serde(default)]
    pub map: Vec<SwapMap>,
    /// Keywords that fill a square first (squares only); "" = plain square.
    #[serde(default)]
    pub keyword: Vec<String>,
    #[serde(default)]
    pub shift: Vec<u8>,
    #[serde(default)]
    pub atbash: Vec<bool>,
    #[serde(default)]
    pub wrap: Vec<bool>,
}

const KEYPAD: [&str; 10] = [
    "", "", "ABC", "DEF", "GHI", "JKL", "MNO", "PQRS", "TUV", "WXYZ",
];

fn square(keyword: &str, six: bool) -> Vec<char> {
    let mut out: Vec<char> = Vec::new();
    let all = if six {
        "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    } else {
        "ABCDEFGHIKLMNOPQRSTUVWXYZ"
    };
    for c in keyword.to_uppercase().chars().chain(all.chars()) {
        let c = if !six && c == 'J' { 'I' } else { c };
        if all.contains(c) && !out.contains(&c) {
            out.push(c);
        }
    }
    out
}

impl SwapSettings {
    fn variants(&self) -> Vec<(SwapMap, String)> {
        let maps = if self.map.is_empty() {
            vec![SwapMap::A1]
        } else {
            self.map.clone()
        };
        let kws = if self.keyword.is_empty() {
            vec![String::new()]
        } else {
            self.keyword.clone()
        };
        let mut out = Vec::new();
        for m in maps {
            if matches!(m, SwapMap::Square5 | SwapMap::Square6) {
                for k in &kws {
                    out.push((m, k.clone()));
                }
            } else {
                out.push((m, String::new()));
            }
        }
        out
    }

    pub fn dims(&self) -> Vec<usize> {
        vec![
            self.variants().len(),
            dim(&self.shift),
            dim(&self.atbash),
            dim(&self.wrap),
        ]
    }

    pub fn describe(&self, i: &[usize]) -> Vec<Setting> {
        let (m, k) = self.variants().swap_remove(i[0]);
        let map = match m {
            SwapMap::A1 => "A = 1".to_string(),
            SwapMap::A0 => "A = 0".to_string(),
            SwapMap::PhoneTaps => "phone keypad, taps".to_string(),
            SwapMap::PhonePos => "phone keypad, key then place".to_string(),
            SwapMap::Square5 | SwapMap::Square6 => {
                let n = if m == SwapMap::Square5 { 5 } else { 6 };
                if k.is_empty() {
                    format!("{n} × {n} square")
                } else {
                    format!("{n} × {n} square with “{k}”")
                }
            }
        };
        vec![
            Setting::new("Numbers to letters", map),
            Setting::new("Then shift by", pick(&self.shift, i[1], 0).to_string()),
            Setting::new("Atbash (A↔Z)", yes_no(pick(&self.atbash, i[2], false))),
            Setting::new("Wrap around", yes_no(pick(&self.wrap, i[3], true))),
        ]
    }

    pub fn read(&self, i: &[usize], codes: &[CodeRef], trace: bool) -> Option<Reading> {
        let (m, kw) = self.variants().get(i[0])?.clone();
        let shift = pick(&self.shift, i[1], 0) as i64;
        let atbash = pick(&self.atbash, i[2], false);
        let wrap = pick(&self.wrap, i[3], true);
        let sq = match m {
            SwapMap::Square5 => square(&kw, false),
            SwapMap::Square6 => square(&kw, true),
            _ => Vec::new(),
        };
        let mut out = Reading {
            text_like: true,
            ..Default::default()
        };
        for c in codes {
            for &v in &c.parts {
                let base: Option<char> = match m {
                    SwapMap::A1 | SwapMap::A0 => {
                        let idx = if m == SwapMap::A1 { v - 1 } else { v };
                        if wrap {
                            Some((b'A' + idx.rem_euclid(26) as u8) as char)
                        } else {
                            (0..26).contains(&idx).then(|| (b'A' + idx as u8) as char)
                        }
                    }
                    SwapMap::PhoneTaps => {
                        let s = v.to_string();
                        let d = s.as_bytes()[0];
                        let keys = KEYPAD[(d - b'0') as usize].as_bytes();
                        (s.bytes().all(|b| b == d) && s.len() <= keys.len())
                            .then(|| keys[s.len() - 1] as char)
                    }
                    SwapMap::PhonePos => {
                        let (d, k) = (v / 10, v % 10);
                        let keys = KEYPAD.get(d as usize).map(|s| s.as_bytes()).unwrap_or(&[]);
                        (k >= 1 && (k as usize) <= keys.len()).then(|| keys[k as usize - 1] as char)
                    }
                    SwapMap::Square5 | SwapMap::Square6 => {
                        let n = if m == SwapMap::Square5 { 5 } else { 6 };
                        let (r, col) = (v / 10, v % 10);
                        ((1..=n).contains(&r) && (1..=n).contains(&col))
                            .then(|| sq[((r - 1) * n + col - 1) as usize])
                    }
                };
                let piece = match base {
                    Some(ch) if ch.is_ascii_uppercase() => {
                        let mut idx = (ch as u8 - b'A') as i64;
                        if atbash {
                            idx = 25 - idx;
                        }
                        ((b'A' + (idx + shift).rem_euclid(26) as u8) as char).to_string()
                    }
                    Some(ch) => ch.to_string(),
                    None => "?".into(),
                };
                if trace {
                    let first = base.map(|b| b.to_string()).unwrap_or_else(|| "?".into());
                    out.trace.push(TraceLine {
                        code: c.label.clone(),
                        piece: piece.clone(),
                        from: format!(
                            "{v} → {first}{}{}",
                            if atbash { " → Atbash" } else { "" },
                            if shift != 0 {
                                format!(" → shift {shift}")
                            } else {
                                String::new()
                            }
                        ),
                    });
                }
                out.pieces.push(piece);
            }
        }
        Some(out)
    }
}

// ---------- list lookup ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ListOrder {
    AsListed,
    ByName,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ListSource {
    /// Blocks separated by blank lines; a block's first line is its name, the rest its items.
    Pasted { text: String },
    /// Each chosen text is a list, its pages (rows) the items.
    Texts,
    /// Files of one group are the lists; the files of another group each one points at are its items.
    Links {
        list_group: String,
        item_group: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedList {
    pub name: String,
    pub items: Vec<String>,
}

pub fn pasted_lists(text: &str) -> Vec<NamedList> {
    let mut out = Vec::new();
    for block in text.replace('\r', "").split("\n\n") {
        let mut lines = block.lines().map(str::trim).filter(|l| !l.is_empty());
        if let Some(name) = lines.next() {
            out.push(NamedList {
                name: name.to_string(),
                items: lines.map(str::to_string).collect(),
            });
        }
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListSettings {
    pub source: ListSource,
    /// Which part (from 0) picks the list, and which the item.
    #[serde(default)]
    pub list_part: Vec<usize>,
    #[serde(default)]
    pub item_part: Vec<usize>,
    #[serde(default)]
    pub base: Vec<u8>,
    #[serde(default)]
    pub take: Vec<Take>,
    #[serde(default)]
    pub order: Vec<ListOrder>,
}

impl ListSettings {
    pub fn dims(&self) -> Vec<usize> {
        vec![
            dim(&self.list_part),
            dim(&self.item_part),
            dim(&self.base),
            dim(&self.take),
            dim(&self.order),
        ]
    }

    pub fn describe(&self, i: &[usize]) -> Vec<Setting> {
        vec![
            Setting::new(
                "List from part",
                (pick(&self.list_part, i[0], 0) + 1).to_string(),
            ),
            Setting::new(
                "Item from part",
                (pick(&self.item_part, i[1], 1) + 1).to_string(),
            ),
            Setting::new("Count from", pick(&self.base, i[2], 1).to_string()),
            Setting::new("Take", pick(&self.take, i[3], Take::Word).name()),
            Setting::new(
                "Lists in order",
                match pick(&self.order, i[4], ListOrder::AsListed) {
                    ListOrder::AsListed => "as listed",
                    ListOrder::ByName => "by name",
                },
            ),
        ]
    }

    pub fn read(
        &self,
        i: &[usize],
        codes: &[CodeRef],
        lists: &[NamedList],
        by_name: &[usize],
        trace: bool,
    ) -> Option<Reading> {
        let lp = pick(&self.list_part, i[0], 0);
        let ip = pick(&self.item_part, i[1], 1);
        if lp == ip {
            return None;
        }
        let base = pick(&self.base, i[2], 1) as i64;
        let take = pick(&self.take, i[3], Take::Word);
        let order = pick(&self.order, i[4], ListOrder::AsListed);
        let mut out = Reading {
            words: take == Take::Word,
            text_like: true,
            ..Default::default()
        };
        for c in codes {
            let got = (|| {
                let li = usize::try_from(*c.parts.get(lp)? - base).ok()?;
                let li = if order == ListOrder::ByName {
                    *by_name.get(li)?
                } else {
                    li
                };
                let list = lists.get(li)?;
                let ii = usize::try_from(*c.parts.get(ip)? - base).ok()?;
                let item = list.items.get(ii)?;
                let letters: Vec<char> = item.chars().filter(|c| c.is_alphanumeric()).collect();
                let piece = match take {
                    Take::Word => item.clone(),
                    Take::FirstLetter => letters.first()?.to_string(),
                    Take::LastLetter => letters.last()?.to_string(),
                    Take::Nth { n } => letters.get(n.checked_sub(1)?)?.to_string(),
                };
                Some((
                    piece,
                    format!("“{}” item {} “{}”", list.name, ii + base as usize, item),
                ))
            })();
            let (piece, from) = got.unwrap_or_else(|| ("?".into(), "no such list or item".into()));
            if trace {
                out.trace.push(TraceLine {
                    code: c.label.clone(),
                    piece: piece.clone(),
                    from,
                });
            }
            out.pieces.push(piece);
        }
        Some(out)
    }
}

// ---------- read as numbers ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NumReading {
    Ascii,
    Hex,
    Dates,
    Times,
    Coordinates,
    FileIds,
    Colours,
    Gaps,
    Sums,
    Remainder { m: i64 },
}

impl NumReading {
    fn name(self) -> String {
        match self {
            NumReading::Ascii => "character codes (ASCII)".into(),
            NumReading::Hex => "hex pairs".into(),
            NumReading::Dates => "dates".into(),
            NumReading::Times => "times".into(),
            NumReading::Coordinates => "map coordinates (pairs)".into(),
            NumReading::FileIds => "file ids (SNO)".into(),
            NumReading::Colours => "colours".into(),
            NumReading::Gaps => "gaps between codes as A = 1".into(),
            NumReading::Sums => "running sums as A = 1".into(),
            NumReading::Remainder { m } => format!("remainder after dividing by {m}, as A = 1"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NumberSettings {
    #[serde(default)]
    pub readings: Vec<NumReading>,
}

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

fn date(digits: &str) -> Option<String> {
    let n = |s: &str| s.parse::<u32>().ok();
    let ok = |d: u32, m: u32| (1..=12).contains(&m) && (1..=31).contains(&d);
    let fmt = |d: u32, m: u32, y: Option<&str>| match y {
        Some(y) => format!("{d} {} {y}", MONTHS[m as usize - 1]),
        None => format!("{d} {}", MONTHS[m as usize - 1]),
    };
    match digits.len() {
        4 => {
            let (a, b) = (n(&digits[..2])?, n(&digits[2..])?);
            if ok(a, b) {
                Some(fmt(a, b, None))
            } else if ok(b, a) {
                Some(fmt(b, a, None))
            } else {
                None
            }
        }
        6 => {
            let (a, b) = (n(&digits[..2])?, n(&digits[2..4])?);
            if ok(a, b) {
                return Some(fmt(a, b, Some(&digits[4..])));
            }
            let (m, d) = (n(&digits[2..4])?, n(&digits[4..])?);
            ok(d, m).then(|| fmt(d, m, Some(&digits[..2])))
        }
        8 => {
            let (a, b) = (n(&digits[..2])?, n(&digits[2..4])?);
            if ok(a, b) {
                return Some(fmt(a, b, Some(&digits[4..])));
            }
            let (m, d) = (n(&digits[4..6])?, n(&digits[6..])?);
            ok(d, m).then(|| fmt(d, m, Some(&digits[..4])))
        }
        _ => None,
    }
}

fn time(digits: &str) -> Option<String> {
    let n = |s: &str| s.parse::<u32>().ok();
    match digits.len() {
        4 => {
            let (h, m) = (n(&digits[..2])?, n(&digits[2..])?);
            (h < 24 && m < 60).then(|| format!("{h:02}:{m:02}"))
        }
        6 => {
            let (h, m, s) = (n(&digits[..2])?, n(&digits[2..4])?, n(&digits[4..])?);
            (h < 24 && m < 60 && s < 60).then(|| format!("{h:02}:{m:02}:{s:02}"))
        }
        _ => None,
    }
}

fn a1(v: i64) -> String {
    if (1..=26).contains(&v) {
        ((b'A' + (v - 1) as u8) as char).to_string()
    } else {
        "?".into()
    }
}

impl NumberSettings {
    fn readings(&self) -> Vec<NumReading> {
        if self.readings.is_empty() {
            vec![NumReading::Ascii]
        } else {
            self.readings.clone()
        }
    }

    pub fn dims(&self) -> Vec<usize> {
        vec![self.readings().len()]
    }

    pub fn describe(&self, i: &[usize]) -> Vec<Setting> {
        vec![Setting::new("Read as", self.readings()[i[0]].name())]
    }

    pub fn read(
        &self,
        i: &[usize],
        codes: &[CodeRef],
        sno_names: &HashMap<i64, String>,
        trace: bool,
    ) -> Option<Reading> {
        let r = *self.readings().get(i[0])?;
        let values: Vec<(i64, &str)> = codes
            .iter()
            .flat_map(|c| c.parts.iter().map(move |&p| (p, c.label.as_str())))
            .collect();
        let mut out = Reading::default();
        let push = |out: &mut Reading, code: &str, piece: String, from: String| {
            if trace {
                out.trace.push(TraceLine {
                    code: code.to_string(),
                    piece: piece.clone(),
                    from,
                });
            }
            out.pieces.push(piece);
        };
        let digits = |c: &CodeRef| {
            c.label
                .chars()
                .filter(|c| c.is_ascii_digit())
                .collect::<String>()
        };
        let mut valid = 0usize;
        let mut total = 0usize;
        match r {
            NumReading::Ascii => {
                out.text_like = true;
                for (v, code) in values {
                    total += 1;
                    let ch = u8::try_from(v)
                        .ok()
                        .filter(|b| (32..127).contains(b))
                        .map(|b| b as char);
                    valid += usize::from(ch.is_some());
                    push(
                        &mut out,
                        code,
                        ch.map_or("?".into(), |c| c.to_string()),
                        format!("character {v}"),
                    );
                }
            }
            NumReading::Hex => {
                out.text_like = true;
                let all: String = codes.iter().map(digits).collect();
                for pair in all.as_bytes().chunks(2).filter(|p| p.len() == 2) {
                    total += 1;
                    let s = std::str::from_utf8(pair).unwrap_or("00");
                    let b = u8::from_str_radix(s, 16).unwrap_or(0);
                    let ok = (32..127).contains(&b);
                    valid += usize::from(ok);
                    push(
                        &mut out,
                        s,
                        if ok {
                            (b as char).to_string()
                        } else {
                            "?".into()
                        },
                        format!("hex {s} = {b}"),
                    );
                }
            }
            NumReading::Dates | NumReading::Times => {
                out.words = true;
                for c in codes {
                    total += 1;
                    let d = digits(c);
                    let got = if r == NumReading::Dates {
                        date(&d)
                    } else {
                        time(&d)
                    };
                    valid += usize::from(got.is_some());
                    push(&mut out, &c.label, got.unwrap_or_else(|| "?".into()), d);
                }
            }
            NumReading::Coordinates => {
                out.words = true;
                let mut plot = WalkPlot::default();
                for pair in values.chunks(2).filter(|p| p.len() == 2) {
                    let (x, y) = (pair[0].0 as f64, pair[1].0 as f64);
                    plot.ends.push([x, y]);
                    push(
                        &mut out,
                        pair[0].1,
                        format!("({x}, {y})"),
                        format!("x {x}, y {y}"),
                    );
                }
                out.plot = Some(plot);
            }
            NumReading::FileIds => {
                out.words = true;
                for c in codes {
                    total += 1;
                    let v: i64 = digits(c).parse().unwrap_or(-1);
                    let got = sno_names.get(&v).cloned();
                    valid += usize::from(got.is_some());
                    push(
                        &mut out,
                        &c.label,
                        got.unwrap_or_else(|| "?".into()),
                        format!("SNO {v}"),
                    );
                }
            }
            NumReading::Colours => {
                out.words = true;
                for c in codes {
                    total += 1;
                    let rgb = if c.parts.len() == 3 && c.parts.iter().all(|v| (0..=255).contains(v))
                    {
                        Some(format!(
                            "#{:02x}{:02x}{:02x}",
                            c.parts[0], c.parts[1], c.parts[2]
                        ))
                    } else {
                        let d = digits(c);
                        (d.len() == 6).then(|| format!("#{d}"))
                    };
                    valid += usize::from(rgb.is_some());
                    push(
                        &mut out,
                        &c.label,
                        rgb.unwrap_or_else(|| "?".into()),
                        "red, green, blue".into(),
                    );
                }
            }
            NumReading::Gaps => {
                out.text_like = true;
                for w in values.windows(2) {
                    let g = w[1].0 - w[0].0;
                    push(
                        &mut out,
                        w[1].1,
                        a1(g),
                        format!("{} − {} = {g}", w[1].0, w[0].0),
                    );
                }
            }
            NumReading::Sums => {
                out.text_like = true;
                let mut s = 0i64;
                for (v, code) in values {
                    s += v;
                    let r = s.rem_euclid(26);
                    let r = if r == 0 { 26 } else { r };
                    push(&mut out, code, a1(r), format!("running sum {s} → {r}"));
                }
            }
            NumReading::Remainder { m } => {
                out.text_like = true;
                let m = m.max(2);
                for (v, code) in values {
                    let r = v.rem_euclid(m);
                    let piece = if m == 27 && r == 0 { " ".into() } else { a1(r) };
                    push(&mut out, code, piece, format!("{v} mod {m} = {r}"));
                }
            }
        }
        if total > 0 && !out.text_like {
            out.fit = Some(valid as f64 * 100.0 / total as f64);
        } else if total > 0 {
            out.fit = Some(valid as f64 * 100.0 / total as f64 * 0.5);
        }
        Some(out)
    }
}

// ---------- map reading ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DirUnit {
    /// 12 = north, 3 = east.
    Clock,
    /// 1 north, 2 east, 3 south, 4 west.
    Compass4,
    /// 1 north, 2 north-east, … 8 north-west.
    Compass8,
    Compass16,
    Degrees,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum North {
    /// Up on the open-world map, as the Map page and the game draw it.
    MapUp,
    PlusX,
    MinusX,
    PlusY,
    MinusY,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WalkSettings {
    #[serde(default)]
    pub direction_part: Vec<usize>,
    #[serde(default)]
    pub distance_part: Vec<usize>,
    #[serde(default)]
    pub unit: Vec<DirUnit>,
    #[serde(default)]
    pub north: Vec<North>,
    /// Directions turn clockwise (as on a compass).
    #[serde(default)]
    pub clockwise: Vec<bool>,
    /// Metres per distance step.
    #[serde(default)]
    pub scale: Vec<f64>,
    /// Each walk starts where the last ended (otherwise each starts at its own code's place).
    #[serde(default)]
    pub chain: Vec<bool>,
    #[serde(default)]
    pub start: Option<Place>,
}

fn segments_cross(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> Option<[f64; 2]> {
    let r = [b[0] - a[0], b[1] - a[1]];
    let s = [d[0] - c[0], d[1] - c[1]];
    let den = r[0] * s[1] - r[1] * s[0];
    if den.abs() < 1e-9 {
        return None;
    }
    let t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
    let u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
    ((0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&u))
        .then(|| [a[0] + t * r[0], a[1] + t * r[1]])
}

impl WalkSettings {
    pub fn dims(&self) -> Vec<usize> {
        vec![
            dim(&self.direction_part),
            dim(&self.distance_part),
            dim(&self.unit),
            dim(&self.north),
            dim(&self.clockwise),
            dim(&self.scale),
            dim(&self.chain),
        ]
    }

    pub fn describe(&self, i: &[usize]) -> Vec<Setting> {
        let dp = pick(&self.direction_part, i[0], 0);
        let sp = pick(&self.distance_part, i[1], 1);
        vec![
            Setting::new(
                "Direction and distance",
                if dp == sp {
                    format!("part {}: first digit, then the rest", dp + 1)
                } else {
                    format!("parts {} and {}", dp + 1, sp + 1)
                },
            ),
            Setting::new(
                "Directions as",
                match pick(&self.unit, i[2], DirUnit::Clock) {
                    DirUnit::Clock => "clock hours",
                    DirUnit::Compass4 => "4 compass points",
                    DirUnit::Compass8 => "8 compass points",
                    DirUnit::Compass16 => "16 compass points",
                    DirUnit::Degrees => "degrees",
                },
            ),
            Setting::new(
                "North is",
                match pick(&self.north, i[3], North::MapUp) {
                    North::MapUp => "up on the map",
                    North::PlusX => "+x",
                    North::MinusX => "−x",
                    North::PlusY => "+y",
                    North::MinusY => "−y",
                },
            ),
            Setting::new(
                "Turning",
                if pick(&self.clockwise, i[4], true) {
                    "clockwise"
                } else {
                    "anticlockwise"
                },
            ),
            Setting::new("Metres per step", pick(&self.scale, i[5], 1.0).to_string()),
            Setting::new(
                "Walks",
                if pick(&self.chain, i[6], false) {
                    "one after another"
                } else {
                    "each from its own place"
                },
            ),
        ]
    }

    pub fn read(&self, i: &[usize], codes: &[CodeRef], trace: bool) -> Option<Reading> {
        let dp = pick(&self.direction_part, i[0], 0);
        let sp = pick(&self.distance_part, i[1], 1);
        let unit = pick(&self.unit, i[2], DirUnit::Clock);
        let north = pick(&self.north, i[3], North::MapUp);
        let cw = pick(&self.clockwise, i[4], true);
        let scale = pick(&self.scale, i[5], 1.0);
        let chain = pick(&self.chain, i[6], false);
        let h = std::f64::consts::FRAC_1_SQRT_2;
        let n: [f64; 2] = match north {
            North::MapUp => [-h, -h],
            North::PlusX => [1.0, 0.0],
            North::MinusX => [-1.0, 0.0],
            North::PlusY => [0.0, 1.0],
            North::MinusY => [0.0, -1.0],
        };
        let e: [f64; 2] = if cw { [n[1], -n[0]] } else { [-n[1], n[0]] };
        let first = self
            .start
            .clone()
            .or_else(|| codes.iter().find_map(|c| c.place.clone()));
        let mut plot = WalkPlot {
            world: first.as_ref().map(|p| p.world),
            world_name: first.as_ref().map(|p| p.world_name.clone()),
            ..Default::default()
        };
        let mut out = Reading {
            words: true,
            ..Default::default()
        };
        let mut at: Option<[f64; 2]> = first.as_ref().map(|p| [p.x, p.y]);
        let mut total_len = 0.0;
        let mut segs: Vec<([f64; 2], [f64; 2])> = Vec::new();
        for c in codes {
            let (dv, sv) = if dp == sp {
                let v = *c.parts.get(dp)?;
                let s = v.abs().to_string();
                if s.len() < 2 {
                    (v, 0)
                } else {
                    (s[..1].parse().unwrap_or(0), s[1..].parse().unwrap_or(0))
                }
            } else {
                match (c.parts.get(dp), c.parts.get(sp)) {
                    (Some(&d), Some(&s)) => (d, s),
                    _ => {
                        out.pieces.push("?".into());
                        continue;
                    }
                }
            };
            let deg = match unit {
                DirUnit::Clock => (dv.rem_euclid(12)) as f64 * 30.0,
                DirUnit::Compass4 => (dv - 1) as f64 * 90.0,
                DirUnit::Compass8 => (dv - 1) as f64 * 45.0,
                DirUnit::Compass16 => (dv - 1) as f64 * 22.5,
                DirUnit::Degrees => dv as f64,
            };
            let from = if chain {
                at
            } else {
                c.place.as_ref().map(|p| [p.x, p.y])
            };
            let Some(from) = from else {
                out.pieces.push("?".into());
                continue;
            };
            let (sin, cos) = deg.to_radians().sin_cos();
            let dist = sv as f64 * scale;
            let to = [
                from[0] + (n[0] * cos + e[0] * sin) * dist,
                from[1] + (n[1] * cos + e[1] * sin) * dist,
            ];
            total_len += dist;
            plot.starts.push(from);
            plot.ends.push(to);
            segs.push((from, to));
            let piece = format!("({:.0}, {:.0})", to[0], to[1]);
            if trace {
                out.trace.push(TraceLine {
                    code: c.label.clone(),
                    piece: piece.clone(),
                    from: format!("{deg}° for {dist} m from ({:.0}, {:.0})", from[0], from[1]),
                });
            }
            out.pieces.push(piece);
            at = Some(to);
        }
        for a in 0..segs.len() {
            for b in a + 1..segs.len() {
                if chain && b == a + 1 {
                    continue;
                }
                if let Some(x) = segments_cross(segs[a].0, segs[a].1, segs[b].0, segs[b].1) {
                    plot.crossings.push(x);
                }
            }
        }
        if plot.ends.len() >= 2 {
            let k = plot.ends.len() as f64;
            let cx = plot.ends.iter().map(|p| p[0]).sum::<f64>() / k;
            let cy = plot.ends.iter().map(|p| p[1]).sum::<f64>() / k;
            let spread = (plot
                .ends
                .iter()
                .map(|p| (p[0] - cx).powi(2) + (p[1] - cy).powi(2))
                .sum::<f64>()
                / k)
                .sqrt();
            let mean = (total_len / k).max(1e-6);
            let tight = 100.0 / (1.0 + 4.0 * spread / mean);
            out.fit = Some((tight + (plot.crossings.len() as f64 * 2.0).min(20.0)).min(100.0));
        }
        out.plot = Some(plot);
        Some(out)
    }
}
