//! What makes a file unusual: fields few files of its group fill in, words few strings in the game use, and lists
//! whose size differs from its closest siblings. Each finding is one card: a big number, a sentence and links.
//!
//! Rare fields come from `field_stat` / `field_rare` (counted at index time); rare words from `fts_vocab` (document
//! counts over every string line); siblings are files of the same group and type ranked by the fields they share.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::Instant;

use anyhow::{Context, Result};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;

use crate::entity::{self, Target};
use crate::fieldstats;
use crate::source::Source;

/// A word is rare when at most this many string lines use it.
const RARE_WORD_DOCS: i64 = 2;
const MAX_WORDS: usize = 8;
const MAX_LINKS: usize = 20;
const SIBLINGS: usize = 3;
/// Sibling files larger than this aren't read for the shape check.
const MAX_SHAPE_BYTES: i64 = 4 << 20;

const PREFIXES: &[&str] = &["un", "in", "im", "il", "ir", "dis", "non", "mis", "re"];
const SUFFIXES: &[&str] = &[
    "s", "es", "ed", "ing", "ly", "ness", "less", "ful", "er", "est",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    /// rareField / rareWord / shape.
    pub kind: &'static str,
    /// The big number.
    pub big: String,
    pub sentence: String,
    pub links: Vec<Target>,
    /// Links left out of `links`.
    pub more: usize,
    /// rareField: the field path; rareWord: the word; shape: the list's path.
    pub key: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnusualReport {
    pub cards: Vec<Card>,
    pub group: String,
    pub group_files: i64,
    /// The closest siblings the shape cards compare with.
    pub siblings: Vec<Target>,
    pub elapsed_ms: u64,
}

fn targets(conn: &Connection, files: &[i64]) -> Result<Vec<Target>> {
    let mut out = Vec::new();
    for id in files.iter().take(MAX_LINKS) {
        let sno: Option<i64> = conn
            .prepare_cached("SELECT sno FROM file WHERE id = ?1")?
            .query_row([id], |r| r.get(0))
            .optional()?;
        if let Some(t) = sno
            .map(|s| entity::target_of(conn, s))
            .transpose()?
            .flatten()
        {
            out.push(t);
        }
    }
    Ok(out)
}

/// The field path as people read it: ".ptSocketedEffects[].tStringLabel" → "ptSocketedEffects[].tStringLabel".
fn show_path(p: &str) -> &str {
    p.strip_prefix('.').unwrap_or(p)
}

pub fn report(conn: &Connection, src: &Source, sno: i64) -> Result<UnusualReport> {
    let t0 = Instant::now();
    let file = entity::file_by_sno(conn, sno)?
        .with_context(|| format!("SNO {sno} has no file in this build"))?;
    let (grp, group_files): (i64, i64) = conn.query_row(
        "SELECT f.grp, (SELECT COUNT(*) FROM file x WHERE x.grp = f.grp) FROM file f WHERE f.id = ?1",
        [file.id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut cards = Vec::new();

    // rare fields, rarest first
    let rare: Vec<(i64, String, i64)> = conn
        .prepare(
            "SELECT r.path, p.path, s.n FROM field_rare r JOIN path p ON p.id = r.path
             JOIN field_stat s ON s.grp = r.grp AND s.path = r.path WHERE r.file = ?1 ORDER BY s.n, p.path",
        )?
        .query_map([file.id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (path_id, path, n) in rare {
        let others: Vec<i64> = conn
            .prepare_cached("SELECT file FROM field_rare WHERE grp = ?1 AND path = ?2 AND file <> ?3 ORDER BY file")?
            .query_map(params![grp, path_id, file.id], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let links = targets(conn, &others)?;
        let sentence = if n == 1 {
            format!(
                "Only this file of the {} {} files fills in {}.",
                crate::util::count(group_files as u64),
                file.group,
                show_path(&path)
            )
        } else {
            format!(
                "{} is filled in by {n} of {} {} files.",
                show_path(&path),
                crate::util::count(group_files as u64),
                file.group
            )
        };
        cards.push(Card {
            kind: "rareField",
            big: crate::util::count(n as u64),
            sentence,
            more: others.len().saturating_sub(links.len()),
            links,
            key: path,
        });
    }

    // rare words in the file's own text
    cards.extend(rare_words(conn, file.id)?);

    // shape differences from the closest siblings
    let (siblings, shape) = shape_cards(conn, src, &file, grp)?;
    cards.extend(shape);

    Ok(UnusualReport {
        cards,
        group: file.group,
        group_files,
        siblings,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    })
}

/// The words of a text line, lower-case, markup left out.
fn words(text: &str) -> Vec<String> {
    let mut clean = String::with_capacity(text.len());
    let mut depth = 0;
    for c in text.chars() {
        match c {
            '{' | '[' => depth += 1,
            '}' | ']' => depth = (depth - 1).max(0),
            _ if depth == 0 => clean.push(c),
            _ => {}
        }
    }
    clean
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .map(|w| w.trim_matches('\'').to_lowercase())
        .filter(|w| w.chars().count() >= 5 && w.chars().all(char::is_alphabetic))
        .collect()
}

fn docs(conn: &Connection, word: &str) -> Result<i64> {
    Ok(conn
        .prepare_cached("SELECT doc FROM fts_vocab WHERE term = ?1")?
        .query_row([word], |r| r.get(0))
        .optional()?
        .unwrap_or(0))
}

/// The files whose strings use `word`: the string list's owner when it has one, else the list.
fn where_used(conn: &Connection, word: &str) -> Result<Vec<i64>> {
    let mut out: Vec<i64> = conn
        .prepare_cached(
            "SELECT DISTINCT COALESCE(s.entity, l.file) FROM fts_text t JOIN label l ON l.id = t.rowid
             LEFT JOIN strlist s ON s.stl = l.file WHERE fts_text MATCH ?1 LIMIT 50",
        )?
        .query_map([format!("\"{word}\"")], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    out.sort_unstable();
    Ok(out)
}

/// Words sharing a stem: one prefix or suffix taken off or put on.
fn related(word: &str) -> Vec<String> {
    let mut out = Vec::new();
    for p in PREFIXES {
        if let Some(rest) = word.strip_prefix(p).filter(|r| r.len() >= 4) {
            out.push(rest.to_string());
        }
        out.push(format!("{p}{word}"));
    }
    for s in SUFFIXES {
        if let Some(rest) = word.strip_suffix(s).filter(|r| r.len() >= 4) {
            out.push(rest.to_string());
        }
        out.push(format!("{word}{s}"));
    }
    out
}

fn rare_words(conn: &Connection, file_id: i64) -> Result<Vec<Card>> {
    // the file's own lines, or its string list's
    let lines: Vec<String> = conn
        .prepare(
            "SELECT l.text FROM label l WHERE l.file = ?1
             UNION ALL SELECT l.text FROM strlist s JOIN label l ON l.file = s.stl WHERE s.entity = ?1",
        )?
        .query_map([file_id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut seen = HashSet::new();
    let mut found: Vec<(i64, String)> = Vec::new();
    for w in lines.iter().flat_map(|l| words(l)) {
        if !seen.insert(w.clone()) {
            continue;
        }
        let d = docs(conn, &w)?;
        if d > 0 && d <= RARE_WORD_DOCS {
            found.push((d, w));
        }
    }
    found.sort();
    let mut cards = Vec::new();
    for (d, w) in found.into_iter().take(MAX_WORDS) {
        let used = where_used(conn, &w)?;
        let others: Vec<i64> = used.iter().copied().filter(|f| *f != file_id).collect();
        let mut sentence = if others.is_empty() {
            format!("“{w}” appears only here among all the game's text.")
        } else {
            format!("“{w}” appears in {d} lines of text in the whole game.")
        };
        let mut links = targets(conn, &others)?;
        // the nearest related word and where it appears
        for r in related(&w) {
            let rd = docs(conn, &r)?;
            if rd == 0 {
                continue;
            }
            let r_used = where_used(conn, &r)?;
            let r_links = targets(conn, &r_used)?;
            let at = match r_links.first() {
                Some(t) => t
                    .display
                    .clone()
                    .or_else(|| t.name.clone())
                    .unwrap_or_default(),
                None => String::new(),
            };
            sentence.push_str(&if rd == 1 && !at.is_empty() {
                format!(" The related “{r}” appears only in {at}.")
            } else {
                format!(" The related “{r}” appears in {rd} lines.")
            });
            links.extend(r_links.into_iter().take(3));
            break;
        }
        cards.push(Card {
            kind: "rareWord",
            big: d.to_string(),
            sentence,
            links,
            more: 0,
            key: w,
        });
    }
    Ok(cards)
}

/// Element counts of every list in a document, by path with the indexes left out (summed over repeats).
fn list_sizes(v: &Value, path: &mut String, out: &mut BTreeMap<String, usize>) {
    match v {
        Value::Object(m) => {
            for (k, c) in m {
                if k.starts_with("__") {
                    continue;
                }
                let len = path.len();
                path.push('.');
                path.push_str(k);
                list_sizes(c, path, out);
                path.truncate(len);
            }
        }
        Value::Array(a) => {
            *out.entry(path.clone()).or_default() += a.len();
            let len = path.len();
            path.push_str("[]");
            for c in a {
                list_sizes(c, path, out);
            }
            path.truncate(len);
        }
        _ => {}
    }
}

fn read_sizes(src: &Source, rel: &str) -> Result<BTreeMap<String, usize>> {
    let v: Value = serde_json::from_slice(&src.read(rel)?)?;
    let mut out = BTreeMap::new();
    list_sizes(&v, &mut String::new(), &mut out);
    Ok(out)
}

fn shape_cards(
    conn: &Connection,
    src: &Source,
    file: &entity::FileInfo,
    grp: i64,
) -> Result<(Vec<Target>, Vec<Card>)> {
    let mine: HashSet<i64> = match conn
        .query_row(
            "SELECT paths FROM file_field WHERE file = ?1",
            [file.id],
            |r| r.get::<_, Vec<u8>>(0),
        )
        .optional()?
    {
        Some(b) => fieldstats::decode(&b).into_iter().collect(),
        None => return Ok((Vec::new(), Vec::new())),
    };
    if mine.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    // same group and type, ranked by shared fields (Jaccard)
    let mut ranked: Vec<(f64, i64, i64, String, i64)> = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT f.id, f.sno, f.relpath, f.size, ff.paths FROM file f JOIN file_field ff ON ff.file = f.id
         WHERE f.grp = ?1 AND f.id <> ?2 AND f.type IS ?3",
    )?;
    let mut rows = stmt.query(params![grp, file.id, file.type_name])?;
    while let Some(r) = rows.next()? {
        let theirs = fieldstats::decode(r.get_ref(4)?.as_blob()?);
        let shared = theirs.iter().filter(|p| mine.contains(p)).count();
        let union = mine.len() + theirs.len() - shared;
        if union > 0 && shared > 0 {
            ranked.push((
                shared as f64 / union as f64,
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
            ));
        }
    }
    ranked.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    let close: Vec<&(f64, i64, i64, String, i64)> = ranked
        .iter()
        .filter(|s| s.4 <= MAX_SHAPE_BYTES)
        .take(SIBLINGS)
        .collect();
    if close.is_empty() || file.size > MAX_SHAPE_BYTES {
        return Ok((Vec::new(), Vec::new()));
    }
    let own = read_sizes(src, &file.relpath)?;
    let mut theirs: Vec<(Target, BTreeMap<String, usize>)> = Vec::new();
    for s in &close {
        if let Some(t) = entity::target_of(conn, s.2)? {
            theirs.push((t, read_sizes(src, &s.3)?));
        }
    }
    let siblings: Vec<Target> = theirs.iter().map(|(t, _)| t.clone()).collect();
    let mut cards = Vec::new();
    // lists every close sibling has, where they agree with each other and this file differs
    let mut paths: Vec<&String> = own.keys().collect();
    for (_, m) in &theirs {
        paths.extend(m.keys());
    }
    paths.sort();
    paths.dedup();
    let mut carded: Vec<String> = Vec::new();
    for p in paths {
        // top-level lists and one level down; a list inside one already reported repeats what its parent says
        if p.matches("[]").count() > 1 || carded.iter().any(|c| p.starts_with(&format!("{c}[]"))) {
            continue;
        }
        let here = own.get(p).copied().unwrap_or(0);
        let counts: Vec<usize> = theirs
            .iter()
            .map(|(_, m)| m.get(p).copied().unwrap_or(0))
            .collect();
        let mut tally: HashMap<usize, usize> = HashMap::new();
        for c in &counts {
            *tally.entry(*c).or_default() += 1;
        }
        let Some((&usual, &agree)) = tally
            .iter()
            .max_by_key(|(c, n)| (**n, std::cmp::Reverse(**c)))
        else {
            continue;
        };
        if usual == here || agree * 2 <= theirs.len() {
            continue;
        }
        let first = theirs
            .iter()
            .find(|(_, m)| m.get(p).copied().unwrap_or(0) == usual)
            .map(|(t, _)| t.clone());
        let who = first
            .as_ref()
            .and_then(|t| t.display.clone().or_else(|| t.name.clone()))
            .unwrap_or_default();
        let entry = |n: usize| {
            if n == 1 {
                "1 entry".to_string()
            } else {
                format!("{n} entries")
            }
        };
        carded.push(p.clone());
        cards.push(Card {
            kind: "shape",
            big: here.to_string(),
            sentence: format!(
                "{} has {} here, where {who} has {}{}.",
                show_path(p),
                entry(here),
                usual,
                match (agree, theirs.len()) {
                    (1, _) => String::new(),
                    (a, n) if a == n => format!(" (all {n} closest files agree)"),
                    (a, n) => format!(" ({a} of the {n} closest files agree)"),
                }
            ),
            links: first.into_iter().collect(),
            more: 0,
            key: p.clone(),
        });
    }
    Ok((siblings, cards))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_skip_markup_and_short_ones() {
        assert_eq!(
            words("An {c_red}imperceptible{/c} [SF_1] hum, 42x"),
            ["imperceptible"]
        );
        assert!(related("imperceptible").contains(&"perceptible".to_string()));
        assert!(related("perceptible").contains(&"imperceptible".to_string()));
    }

    #[test]
    fn list_sizes_sum_repeats() {
        let v: Value =
            serde_json::json!({"a": [1, 2, 3], "b": [{"c": [1]}, {"c": [1, 2]}], "__x": [1]});
        let mut out = BTreeMap::new();
        list_sizes(&v, &mut String::new(), &mut out);
        assert_eq!(out[".a"], 3);
        assert_eq!(out[".b"], 2);
        assert_eq!(out[".b[].c"], 3);
        assert!(!out.contains_key(".__x"));
    }
}
