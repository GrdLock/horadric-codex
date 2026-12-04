//! Change patterns: the modified files of a comparison grouped by what changed in them, like the
//! "[N files] example names <<what changed>>" blocks of the 3.3.0 sweep (`grp.py`).
//!
//! A file's signature is its first five real (non-noise) diff rows, each written `kind path-tail: old>new` with
//! the old value cut to 45 characters and the new one to 70, then `; +N` for the rows after those five. Files
//! with the same signature form a pattern. Rows for image handles and raw reference ids don't count, as in the
//! original.

use std::collections::HashMap;

use anyhow::Result;
use rusqlite::{Connection, params_from_iter};
use serde::Serialize;

use crate::compare::verdict;
use crate::fielddiff::{self, Kind};

/// Rows that make up a signature.
pub const SIGNATURE_ROWS: usize = 5;
const OLD_CHARS: usize = 45;
const NEW_CHARS: usize = 70;

/// One row of a signature, kept apart so a page can lay it out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatternPart {
    pub kind: Kind,
    /// The last two segments of the field path (`ptLink[].dwDestinationPhaseUID`).
    pub path: String,
    pub old: String,
    pub new: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatternFile {
    /// The change's id in the compare database.
    pub id: i64,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pattern {
    /// The signature as one line, as `grp.py` printed it.
    pub signature: String,
    pub parts: Vec<PatternPart>,
    /// Real rows after the first five.
    pub more: usize,
    pub files: Vec<PatternFile>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupPatterns {
    pub group: String,
    pub files: usize,
    /// Most files first.
    pub patterns: Vec<Pattern>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatternReport {
    pub files: usize,
    pub patterns: usize,
    /// Groups with the most files first.
    pub groups: Vec<GroupPatterns>,
}

pub fn kind_word(kind: Kind) -> &'static str {
    match kind {
        Kind::Add => "add",
        Kind::Del => "del",
        Kind::Chg => "chg",
        Kind::Type => "type",
    }
}

/// `.a.b.c` → `b.c` (and `.a` stays `.a`), as `'.'.join(p.split('.')[-2:])`.
pub fn path_tail(path: &str) -> String {
    let parts: Vec<&str> = path.split('.').collect();
    parts[parts.len().saturating_sub(2)..].join(".")
}

fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// Rows that don't count towards a signature.
pub fn skipped(path: &str) -> bool {
    path.ends_with("__raw__")
        || path.ends_with("__targetFileName__")
        || path.ends_with("hImageHandle")
}

/// A file's signature from its real rows (path, kind, old, new), in diff order. With `fields_only` the values
/// are left out, so files that changed the same fields in different ways group together.
pub fn signature(
    rows: &[(String, Kind, String, String)],
    fields_only: bool,
) -> (String, Vec<PatternPart>, usize) {
    let kept: Vec<&(String, Kind, String, String)> =
        rows.iter().filter(|r| !skipped(&r.0)).collect();
    let parts: Vec<PatternPart> = kept
        .iter()
        .take(SIGNATURE_ROWS)
        .map(|(path, kind, old, new)| PatternPart {
            kind: *kind,
            path: path_tail(path),
            old: if fields_only {
                String::new()
            } else {
                cut(old, OLD_CHARS)
            },
            new: if fields_only {
                String::new()
            } else {
                cut(new, NEW_CHARS)
            },
        })
        .collect();
    let more = kept.len().saturating_sub(SIGNATURE_ROWS);
    let mut line = parts
        .iter()
        .map(|p| match fields_only {
            true => format!("{} {}", kind_word(p.kind), p.path),
            false => format!("{} {}: {}>{}", kind_word(p.kind), p.path, p.old, p.new),
        })
        .collect::<Vec<_>>()
        .join(" ; ");
    if more > 0 {
        line.push_str(&format!(" ; +{more}"));
    }
    (line, parts, more)
}

/// Which files to group.
#[derive(Debug, Clone, Default)]
pub struct PatternFilter {
    pub group: Option<String>,
    /// Part of the file name (case-insensitive).
    pub text: Option<String>,
    /// Include art and audio groups (always included when a group is given).
    pub art: bool,
    /// Group by the changed fields only, leaving the values out.
    pub fields_only: bool,
}

/// Groups the files with real changes into patterns.
pub fn patterns(conn: &Connection, f: &PatternFilter) -> Result<PatternReport> {
    let mut wh = vec![format!("c.verdict = {}", verdict::REAL)];
    let mut args: Vec<String> = Vec::new();
    if let Some(g) = &f.group {
        args.push(g.clone());
        wh.push(format!("g.name = ?{} COLLATE NOCASE", args.len()));
    } else if !f.art {
        wh.push("g.art = 0".into());
    }
    if let Some(t) = f.text.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        let escaped = t
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        args.push(format!("%{escaped}%"));
        wh.push(format!("c.name LIKE ?{} ESCAPE '\\'", args.len()));
    }
    let files: Vec<(i64, String, String)> = conn
        .prepare(&format!(
            "SELECT c.id, c.name, g.name FROM change c JOIN grp g ON g.id = c.grp WHERE {}
             ORDER BY g.name COLLATE NOCASE, c.name COLLATE NOCASE",
            wh.join(" AND ")
        ))?
        .query_map(params_from_iter(args.iter()), |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?
        .collect::<rusqlite::Result<_>>()?;

    let mut rows_of = conn.prepare_cached(
        "SELECT p.path, d.kind, d.old, d.new FROM fdiff d JOIN fpath p ON p.id = d.path
         WHERE d.change = ?1 AND d.noise IS NULL ORDER BY d.ord",
    )?;
    // group → signature → pattern, keeping first-seen order for ties
    let mut groups: Vec<GroupPatterns> = Vec::new();
    let mut group_index: HashMap<String, (usize, HashMap<String, usize>)> = HashMap::new();
    for (id, name, group) in files {
        let rows: Vec<(String, Kind, String, String)> = rows_of
            .query_map([id], |r| {
                Ok((r.get(0)?, Kind::from_code(r.get(1)?), r.get(2)?, r.get(3)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let (line, parts, more) = signature(&rows, f.fields_only);
        if parts.is_empty() {
            continue; // only image handles or raw ids changed
        }
        let (gi, by_sig) = group_index.entry(group.clone()).or_insert_with(|| {
            groups.push(GroupPatterns {
                group: group.clone(),
                files: 0,
                patterns: Vec::new(),
            });
            (groups.len() - 1, HashMap::new())
        });
        let g = &mut groups[*gi];
        g.files += 1;
        let pi = *by_sig.entry(line.clone()).or_insert_with(|| {
            g.patterns.push(Pattern {
                signature: line,
                parts,
                more,
                files: Vec::new(),
            });
            g.patterns.len() - 1
        });
        g.patterns[pi].files.push(PatternFile { id, name });
    }
    for g in &mut groups {
        // stable: equal counts keep the order their first file came in
        g.patterns.sort_by_key(|p| std::cmp::Reverse(p.files.len()));
    }
    groups.sort_by(|x, y| y.files.cmp(&x.files).then_with(|| x.group.cmp(&y.group)));
    Ok(PatternReport {
        files: groups.iter().map(|g| g.files).sum(),
        patterns: groups.iter().map(|g| g.patterns.len()).sum(),
        groups,
    })
}

// ---- Noise patterns ------------------------------------------------------------------------------------

/// A file that one noise rule matched in.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoiseFile {
    pub id: i64,
    pub name: String,
    pub group: String,
}

/// One value change a noise rule matched, and in how many rows.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoiseValue {
    pub old: String,
    pub new: String,
    pub rows: usize,
}

/// One noise rule on one field, across every compared file: what a classifier folded away, laid out so a
/// game-wide change can be confirmed by eye.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoisePattern {
    pub rule: String,
    /// What the rule checks.
    pub why: String,
    /// The last two segments of the field path.
    pub field: String,
    /// The most common full path, and how many distinct ones the field covers.
    pub path: String,
    pub paths: usize,
    pub files: usize,
    /// Files whose only changes are noise (shown as format-only).
    pub noise_only: usize,
    pub rows: usize,
    /// The most common value changes (at most 3) and how many distinct ones there are.
    pub values: Vec<NoiseValue>,
    pub distinct_values: usize,
    /// Files per group, most first.
    pub groups: Vec<(String, usize)>,
    /// Up to 12 files.
    pub samples: Vec<NoiseFile>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoiseReport {
    /// Files with at least one noise row.
    pub files: usize,
    pub rows: usize,
    /// Most files first.
    pub patterns: Vec<NoisePattern>,
    /// Field diffs keep 1,000 rows per file, so counts are lower bounds for files cut there.
    pub truncated_files: usize,
}

fn rule_why(rule: &str, path: &str) -> String {
    if let Some((_, why)) = fielddiff::VALUE_RULES.iter().find(|(n, _)| *n == rule) {
        return why.to_string();
    }
    match fielddiff::NOISE_PATHS
        .iter()
        .find(|r| r.name == rule && fielddiff::path_matches(r.pattern, path))
    {
        Some(r) => format!("the field path matches {}", r.pattern),
        None => String::new(),
    }
}

/// Noise rows grouped by rule and field, over the same files as [`patterns`] (any verdict).
pub fn noise_patterns(conn: &Connection, f: &PatternFilter) -> Result<NoiseReport> {
    let mut wh = vec!["d.noise IS NOT NULL".to_string()];
    let mut args: Vec<String> = Vec::new();
    if let Some(g) = &f.group {
        args.push(g.clone());
        wh.push(format!("g.name = ?{} COLLATE NOCASE", args.len()));
    } else if !f.art {
        wh.push("g.art = 0".into());
    }
    if let Some(t) = f.text.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        let escaped = t
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        args.push(format!("%{escaped}%"));
        wh.push(format!("c.name LIKE ?{} ESCAPE '\\'", args.len()));
    }
    struct Acc {
        rule: String,
        field: String,
        paths: HashMap<String, usize>,
        files: Vec<i64>,
        noise_only: usize,
        rows: usize,
        values: HashMap<(String, String), usize>,
        groups: HashMap<String, usize>,
    }
    let mut accs: Vec<Acc> = Vec::new();
    let mut index: HashMap<(String, String), usize> = HashMap::new();
    // change id → (name, group, noise only, rows cut)
    let mut names: HashMap<i64, (String, String, bool, bool)> = HashMap::new();
    let mut stmt = conn.prepare(&format!(
        "SELECT d.noise, p.path, d.old, d.new, d.change, c.name, g.name, c.verdict, c.truncated
         FROM fdiff d JOIN fpath p ON p.id = d.path JOIN change c ON c.id = d.change JOIN grp g ON g.id = c.grp
         WHERE {} ORDER BY d.change, d.ord",
        wh.join(" AND ")
    ))?;
    let mut q = stmt.query(params_from_iter(args.iter()))?;
    let mut rows = 0usize;
    while let Some(r) = q.next()? {
        let rule: String = r.get(0)?;
        let path: String = r.get(1)?;
        let id: i64 = r.get(4)?;
        let field = path_tail(&path);
        let ai = *index
            .entry((rule.clone(), field.clone()))
            .or_insert_with(|| {
                accs.push(Acc {
                    rule: rule.clone(),
                    field: field.clone(),
                    paths: HashMap::new(),
                    files: Vec::new(),
                    noise_only: 0,
                    rows: 0,
                    values: HashMap::new(),
                    groups: HashMap::new(),
                });
                accs.len() - 1
            });
        if !names.contains_key(&id) {
            let verdict: Option<i64> = r.get(7)?;
            let truncated: Option<i64> = r.get(8)?;
            names.insert(
                id,
                (
                    r.get(5)?,
                    r.get(6)?,
                    verdict == Some(verdict::NOISE),
                    truncated.unwrap_or(0) != 0,
                ),
            );
        }
        let a = &mut accs[ai];
        a.rows += 1;
        rows += 1;
        *a.paths.entry(path).or_default() += 1;
        *a.values
            .entry((
                cut(&r.get::<_, String>(2)?, OLD_CHARS),
                cut(&r.get::<_, String>(3)?, NEW_CHARS),
            ))
            .or_default() += 1;
        if a.files.last() != Some(&id) {
            a.files.push(id);
            let (_, group, noise_only, _) = &names[&id];
            *a.groups.entry(group.clone()).or_default() += 1;
            if *noise_only {
                a.noise_only += 1;
            }
        }
    }
    let truncated_files = names.values().filter(|n| n.3).count();
    let mut patterns: Vec<NoisePattern> = accs
        .into_iter()
        .map(|a| {
            let mut paths: Vec<(String, usize)> = a.paths.into_iter().collect();
            paths.sort_by(|x, y| y.1.cmp(&x.1).then_with(|| x.0.cmp(&y.0)));
            let mut values: Vec<((String, String), usize)> = a.values.into_iter().collect();
            values.sort_by(|x, y| y.1.cmp(&x.1).then_with(|| x.0.cmp(&y.0)));
            let mut groups: Vec<(String, usize)> = a.groups.into_iter().collect();
            groups.sort_by(|x, y| y.1.cmp(&x.1).then_with(|| x.0.cmp(&y.0)));
            let path = paths.first().map(|p| p.0.clone()).unwrap_or_default();
            NoisePattern {
                why: rule_why(&a.rule, &path),
                rule: a.rule,
                field: a.field,
                paths: paths.len(),
                path,
                files: a.files.len(),
                noise_only: a.noise_only,
                rows: a.rows,
                distinct_values: values.len(),
                values: values
                    .into_iter()
                    .take(3)
                    .map(|((old, new), rows)| NoiseValue { old, new, rows })
                    .collect(),
                groups,
                samples: a
                    .files
                    .iter()
                    .take(12)
                    .map(|id| {
                        let (name, group, _, _) = &names[id];
                        NoiseFile {
                            id: *id,
                            name: name.clone(),
                            group: group.clone(),
                        }
                    })
                    .collect(),
            }
        })
        .collect();
    patterns.sort_by(|x, y| y.files.cmp(&x.files).then_with(|| x.rule.cmp(&y.rule)));
    Ok(NoiseReport {
        files: names.len(),
        rows,
        patterns,
        truncated_files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(path: &str, kind: Kind, old: &str, new: &str) -> (String, Kind, String, String) {
        (path.into(), kind, old.into(), new.into())
    }

    #[test]
    fn tails_and_cuts() {
        assert_eq!(
            path_tail(".arQuestPhases[].arCallbackSets[].ptLink[].dwDestinationPhaseUID"),
            "ptLink[].dwDestinationPhaseUID"
        );
        assert_eq!(path_tail(".arQuestPhases[]"), ".arQuestPhases[]");
        assert_eq!(path_tail(".x"), ".x");
        let long = "a".repeat(100);
        let (line, parts, more) = signature(&[row(".a.b", Kind::Chg, &long, &long)], false);
        assert_eq!(parts[0].old.len(), 45);
        assert_eq!(parts[0].new.len(), 70);
        assert_eq!(more, 0);
        assert!(line.starts_with("chg a.b: aaa"));
    }

    #[test]
    fn five_rows_then_a_count_and_skipped_rows_left_out() {
        let mut rows = vec![row(".t.hImageHandle", Kind::Chg, "1", "2")];
        for i in 0..7 {
            rows.push(row(
                &format!(".s.f{i}"),
                Kind::Chg,
                &i.to_string(),
                &(i + 1).to_string(),
            ));
        }
        rows.push(row(".s.x.__raw__", Kind::Chg, "1", "2"));
        let (line, parts, more) = signature(&rows, false);
        assert_eq!(parts.len(), 5);
        assert_eq!(more, 2);
        assert_eq!(parts[0].path, "s.f0");
        assert!(line.ends_with(" ; +2"));
        assert_eq!(line.matches(" ; ").count(), 5);
        // only skipped rows: no signature
        assert!(
            signature(&[row(".a.hImageHandle", Kind::Chg, "1", "2")], false)
                .1
                .is_empty()
        );
        assert_eq!(
            signature(&[row(".a", Kind::Add, "", "{\"x\":1}")], false).0,
            "add .a: >{\"x\":1}"
        );
        // fields only: values left out
        let (line, parts, _) = signature(&[row(".t.gbid", Kind::Type, "Warplans_A", "null")], true);
        assert_eq!(line, "type t.gbid");
        assert!(parts[0].old.is_empty() && parts[0].new.is_empty());
    }
}
