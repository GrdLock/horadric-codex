//! Every version of a text: markers in one set that stand on the same spot with different gate conditions, so the
//! game shows one of them depending on what the character did (a journal that reads differently per choice, a sign
//! that changes after a quest).
//!
//! For a MarkerSet every such spot is listed; for an Actor, the spots in the sets that place it. Each version carries
//! the rule that picks it in one plain sentence and the full text of its actor's string list.
//! Conversations gated per speaker aren't covered: nothing in the files links a conversation to a placed speaker.

use std::collections::{BTreeMap, HashMap};

use anyhow::Result;
use rusqlite::Connection;
use serde::Serialize;

use crate::entity::{self, Target};
use crate::enums::EnumTable;
use crate::logic::{self, CondNode, Ctx};
use crate::placement::{GateSet, GatedMarker};
use crate::source::Source;

/// Markers this close (metres, on each axis) count as one spot.
const SPOT: f64 = 0.5;
/// Sets read for one actor at most.
const MAX_SETS: usize = 200;
/// Marker sets larger than this aren't read.
const MAX_SET_BYTES: i64 = 48 << 20;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    pub label: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionGate {
    pub role: String,
    pub condition: Target,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub nid: i64,
    pub actor: Option<Target>,
    pub gates: Vec<VersionGate>,
    /// The rule that picks this version, as one sentence.
    pub rule: String,
    /// The actor's string list, "Name" first.
    pub text: Vec<Line>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionGroup {
    pub marker_set: Target,
    /// Position in the set (local to its tile unless the set uses world coordinates).
    pub pos: [f64; 3],
    /// The display name most versions share, e.g. a journal's title.
    pub title: Option<String>,
    pub versions: Vec<Version>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionsReport {
    pub groups: Vec<VersionGroup>,
    pub sets_read: usize,
    /// Sets left out: too large, or past the limit for one actor.
    pub sets_skipped: usize,
    pub elapsed_ms: u64,
}

/// One clause per node: "A, and B", "A or B", "not A".
pub fn sentence(nodes: &[CondNode]) -> String {
    fn one(n: &CondNode) -> String {
        let body = match n.kind {
            "all" | "any" | "atLeast" if !n.children.is_empty() => {
                let parts: Vec<String> = n
                    .children
                    .iter()
                    .map(|c| {
                        let t = one(c);
                        // a group inside a group gets brackets, so "A, and either B or C" can't be misread
                        let group =
                            matches!(c.kind, "all" | "any" | "atLeast") && c.children.len() > 1;
                        match (group, c.kind) {
                            (true, "all") => format!("both of ({t})"),
                            (true, _) => format!("either {}", lower_first(&t)),
                            _ => t,
                        }
                    })
                    .collect();
                let joiner = if n.kind == "all" { "and" } else { "or" };
                join(&parts, joiner)
            }
            "not" if !n.children.is_empty() => format!("not ({})", sentence(&n.children)),
            _ => {
                let text = logic::plain(&n.parts);
                if n.children.is_empty() {
                    text
                } else {
                    format!("{text} ({})", sentence(&n.children))
                }
            }
        };
        if n.negate && !n.negation_in_text && n.kind != "not" {
            format!("not {body}")
        } else {
            body
        }
    }
    let parts: Vec<String> = nodes.iter().map(one).collect();
    join(&parts, "and")
}

/// "A", "A and B", "A, B, and C"; later clauses start lower-case.
fn join(parts: &[String], word: &str) -> String {
    let parts: Vec<String> = parts
        .iter()
        .enumerate()
        .map(|(i, p)| if i == 0 { p.clone() } else { lower_first(p) })
        .collect();
    match parts.len() {
        0 => String::new(),
        1 => parts[0].clone(),
        2 if word == "or" => format!("{} or {}", parts[0], parts[1]),
        2 => format!("{}, {word} {}", parts[0], parts[1]),
        n => format!("{}, {word} {}", parts[..n - 1].join(", "), parts[n - 1]),
    }
}

fn lower_first(s: &str) -> String {
    // lower a plain word ("Player variable…", "Keyed dungeon…"), keep names ("PrologueMoo", "QST_X", "NOT")
    let word = s.split(' ').next().unwrap_or("");
    let mut c = word.chars();
    let plain = c.next().is_some_and(char::is_uppercase)
        && c.clone().next().is_some()
        && c.all(char::is_lowercase);
    if plain {
        let mut c = s.chars();
        c.next()
            .map(|f| f.to_lowercase().chain(c).collect())
            .unwrap_or_default()
    } else {
        s.to_string()
    }
}

/// The versions in a MarkerSet, or in the sets that place an Actor.
pub fn for_file(
    conn: &Connection,
    src: &Source,
    enums: &EnumTable,
    sno: i64,
) -> Result<VersionsReport> {
    let t0 = std::time::Instant::now();
    let Some(file) = entity::file_by_sno(conn, sno)? else {
        anyhow::bail!("SNO {sno} has no file in this build");
    };
    let (sets, mut skipped): (Vec<(i64, String, i64)>, usize) = match file.group.as_str() {
        "MarkerSet" => (vec![(file.sno, file.relpath.clone(), file.size)], 0),
        "Actor" => {
            // sets that place the actor and gate some marker
            let mut all: Vec<(i64, String, i64)> = conn
                .prepare(
                    "SELECT DISTINCT f.sno, f.relpath, f.size FROM sno_ref r JOIN path p ON p.id = r.path
                     JOIN file f ON f.id = r.src JOIN grp g ON g.id = f.grp
                     WHERE r.dst = ?1 AND g.name = 'MarkerSet' AND p.path = '.tMarkerSet[].snoname'
                       AND EXISTS (SELECT 1 FROM sno_ref c JOIN path q ON q.id = c.path
                                   WHERE c.src = f.id AND q.path LIKE '.tMarkerSet[].%Condition')
                     ORDER BY f.size",
                )?
                .query_map([sno], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<rusqlite::Result<_>>()?;
            let extra = all.len().saturating_sub(MAX_SETS);
            all.truncate(MAX_SETS);
            (all, extra)
        }
        _ => (Vec::new(), 0),
    };

    let mut ctx = Ctx::new(conn, enums, logic::attributes(src), Some(src));
    let mut rules: HashMap<i64, String> = HashMap::new();
    let mut groups = Vec::new();
    let mut read = 0;
    let mut actor_cache: HashMap<i64, bool> = HashMap::new();
    for (set_sno, rel, size) in sets {
        if size > MAX_SET_BYTES {
            skipped += 1;
            continue;
        }
        let text = String::from_utf8_lossy(&src.read(&rel)?).into_owned();
        let set = GateSet::parse(&text)?;
        read += 1;
        let Some(set_target) = entity::target_of(conn, set_sno)? else {
            continue;
        };
        // markers by spot
        let mut spots: BTreeMap<(i64, i64, i64), Vec<GatedMarker>> = BTreeMap::new();
        for m in set.placed()? {
            // only markers that place an actor: prefabs and empty markers aren't versions of anything
            let is_actor = match m.placed {
                Some(a) => *actor_cache.entry(a).or_insert_with(|| {
                    entity::file_by_sno(conn, a)
                        .ok()
                        .flatten()
                        .is_some_and(|f| f.group == "Actor")
                }),
                None => false,
            };
            if !is_actor {
                continue;
            }
            if let Some(p) = m.pos {
                let k = |v: f64| (v / SPOT).round() as i64;
                spots
                    .entry((k(p[0]), k(p[1]), k(p[2])))
                    .or_default()
                    .push(m);
            }
        }
        for markers in spots.into_values() {
            let mut kinds: Vec<Vec<i64>> = markers
                .iter()
                .map(|m| {
                    let mut c: Vec<i64> = m.conditions.iter().map(|(_, s)| *s).collect();
                    c.sort_unstable();
                    c.dedup();
                    c
                })
                .collect();
            kinds.sort();
            kinds.dedup();
            // a spot with versions: two markers or more, and they differ in what gates them
            if markers.len() < 2 || kinds.len() < 2 || kinds.iter().all(Vec::is_empty) {
                continue;
            }
            if file.group == "Actor" && !markers.iter().any(|m| m.placed == Some(sno)) {
                continue;
            }
            let pos = markers[0].pos.unwrap_or_default();
            let mut versions = Vec::new();
            for m in &markers {
                versions.push(version(conn, src, &mut ctx, &mut rules, m)?);
            }
            let mut names: HashMap<&str, usize> = HashMap::new();
            for v in &versions {
                if let Some(d) = v.actor.as_ref().and_then(|a| a.display.as_deref()) {
                    *names.entry(d).or_insert(0) += 1;
                }
            }
            let title = names
                .into_iter()
                .max_by_key(|(n, c)| (*c, std::cmp::Reverse(*n)))
                .map(|(n, _)| n.to_string());
            groups.push(VersionGroup {
                marker_set: set_target.clone(),
                pos,
                title,
                versions,
            });
        }
    }
    Ok(VersionsReport {
        groups,
        sets_read: read,
        sets_skipped: skipped,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    })
}

fn version(
    conn: &Connection,
    src: &Source,
    ctx: &mut Ctx,
    rules: &mut HashMap<i64, String>,
    m: &GatedMarker,
) -> Result<Version> {
    let mut gates = Vec::new();
    let mut seen = Vec::new();
    let mut clauses = Vec::new();
    for (role, c) in &m.conditions {
        if let Some(t) = entity::target_of(conn, *c)? {
            gates.push(VersionGate {
                role: role.clone(),
                condition: t,
            });
        }
        if seen.contains(c) {
            continue;
        }
        seen.push(*c);
        if !rules.contains_key(c) {
            let text = match logic::condition_by_sno(ctx, src, *c) {
                Ok(mut view) => {
                    crate::dormant::plain_names(&mut view.roots);
                    sentence(&view.roots)
                }
                Err(e) => format!("condition {c} can't be read: {e:#}"),
            };
            rules.insert(*c, text);
        }
        clauses.push(rules[c].clone());
    }
    let rule = if clauses.is_empty() {
        "Always: it has no condition of its own".to_string()
    } else {
        join(&clauses, "and")
    };
    let actor = match m.placed {
        Some(a) => entity::target_of(conn, a)?,
        None => None,
    };
    let text = match m.placed {
        Some(a) => actor_text(conn, a)?,
        None => Vec::new(),
    };
    Ok(Version {
        nid: m.nid,
        actor,
        gates,
        rule,
        text,
    })
}

/// The lines of the string list that belongs to a file, "Name" first.
fn actor_text(conn: &Connection, sno: i64) -> Result<Vec<Line>> {
    let mut lines: Vec<Line> = conn
        .prepare_cached(
            "SELECT l.label, l.text FROM file e JOIN strlist s ON s.entity = e.id JOIN label l ON l.file = s.stl
             WHERE e.sno = ?1 ORDER BY l.id",
        )?
        .query_map([sno], |r| {
            Ok(Line {
                label: r.get(0)?,
                text: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    lines.sort_by_key(|l| l.label != "Name");
    Ok(lines)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clauses_join_in_plain_english() {
        assert_eq!(join(&["A".into()], "and"), "A");
        assert_eq!(
            join(
                &[
                    "Player variable X is set".into(),
                    "Keyed dungeon Y is not active".into()
                ],
                "and"
            ),
            "Player variable X is set, and keyed dungeon Y is not active"
        );
        assert_eq!(
            join(&["a".into(), "b".into(), "NOT c".into()], "or"),
            "a, b, or NOT c"
        );
        assert_eq!(lower_first("PrologueMoo is set"), "PrologueMoo is set");
        assert_eq!(lower_first("Player variable X"), "player variable X");
        assert_eq!(lower_first("QST_Test is active"), "QST_Test is active");
    }
}
