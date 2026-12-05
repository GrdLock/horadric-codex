//! Dormant interactables: placed things (markers in marker sets, global markers) gated by a condition, each with a
//! verdict on whether the client data allows the condition to be met.
//!
//! The client can rule a condition out but can't prove it will be met, so the verdicts are:
//! - **Nothing in the client rules it out** ([`Verdict::Open`]): every test is something a player controls (world
//!   tier, a public game, a class, being in a world…) or passed a check;
//! - **Can't be met yet** ([`Verdict::Blocked`]): an inference with its evidence, e.g. a keyed dungeon that must be
//!   active in a world no key list names;
//! - **Depends on the season or date** ([`Verdict::Season`]): a season test;
//! - **The server decides** ([`Verdict::Server`]): variables, world states, quest states, flags… the client doesn't
//!   set or can't tell.
//!
//! An `all` takes the worst of its parts (blocked, then season, then server), an `any` the best.
use std::collections::{HashMap, HashSet};

use anyhow::Result;
use rayon::prelude::*;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;

use crate::entity::{self, RefKind, Target};
use crate::enums::EnumTable;
use crate::logic::{self, CondNode, Ctx, Part};
use crate::placement::{self, GateSet, PlacementCache};
use crate::source::Source;

/// Marker sets larger than this aren't read.
const MAX_SET_BYTES: i64 = 48 << 20;
/// How deep referenced conditions are followed.
const MAX_REF_DEPTH: usize = 8;

/// Tests a player controls (or a game mode they pick): nothing in the client rules them out, either way round.
const PLAYER_TYPES: &[&str] = &[
    "PrivateGameSubcondition",
    "PublicGameSubcondition",
    "HardcoreSubcondition",
    "SoloSelfFoundSubcondition",
    "SeasonalSubcondition",
    "NonPremiumGameSubcondition",
    "PVPGameSubcondition",
    "PlayerOwnsExpansionSubcondition",
    "PlayerHasContentLicenseSubcondition",
    "CurrentWorldSubcondition",
    "PlayerCurrentWorldSubcondition",
    "CurrentLevelAreaSubcondition",
    "PlayerCurrentLevelAreaSubcondition",
    "CurrentZoneSubcondition",
    "WorldTierSubcondition",
    "PlayerWorldTierSubcondition",
    "DifficultyTierSubcondition",
    "PlayerLevelSubcondition",
    "PlayerLevelRangeSubcondition",
    "PlayerIsMaxLevelSubcondition",
    "PlayerClassSubcondition",
    "PlayerClassIsInGameSubcondition",
    "PlayerIsInLocalCoopSubcondition",
    "PartySizeSubcondition",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    /// Nothing in the client rules it out.
    Open,
    /// Depends on the season or date.
    Season,
    /// The server decides (or the client files can't tell).
    Server,
    /// Can't be met yet (inferred from the client data; see the evidence).
    Blocked,
}

impl Verdict {
    pub fn parse(s: &str) -> Option<Verdict> {
        match s {
            "open" => Some(Verdict::Open),
            "season" => Some(Verdict::Season),
            "server" => Some(Verdict::Server),
            "blocked" => Some(Verdict::Blocked),
            _ => None,
        }
    }

    /// Worst first: blocked, season, server, open.
    fn all(vs: &[Verdict]) -> Verdict {
        for v in [Verdict::Blocked, Verdict::Season, Verdict::Server] {
            if vs.contains(&v) {
                return v;
            }
        }
        Verdict::Open
    }

    /// Best first: open, season, server, blocked.
    fn any(vs: &[Verdict]) -> Verdict {
        for v in [Verdict::Open, Verdict::Season, Verdict::Server] {
            if vs.contains(&v) {
                return v;
            }
        }
        if vs.is_empty() {
            Verdict::Open
        } else {
            Verdict::Blocked
        }
    }

    /// The verdict of "not X": a ruled-out test is always passed; the rest keep their verdict.
    fn not(self) -> Verdict {
        match self {
            Verdict::Blocked => Verdict::Open,
            v => v,
        }
    }
}

/// A verdict with the lines that led to it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Judged {
    pub verdict: Verdict,
    /// One line per test that decided it ("Current season = Season 99", "World X is in no key list: …").
    pub evidence: Vec<String>,
}

/// One gate on a row: a condition by role, its plain text and its verdict.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gate {
    /// visibility / gizmo / enable / layer / campaign …
    pub role: String,
    pub condition: Target,
    pub text: String,
    pub judged: Judged,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DormantRow {
    /// marker (in a marker set) or global (a `global_markers` entry).
    pub source: &'static str,
    pub actor: Option<Target>,
    /// The actor's type (Gizmo, Monster…) when its file says so.
    pub actor_type: Option<String>,
    pub marker_set: Option<Target>,
    pub nid: Option<i64>,
    /// Position in `global_markers` (#N).
    pub index: Option<usize>,
    /// Global markers: what kind of entry (Portal, Waypoint…).
    pub data: Option<String>,
    pub world: Option<Target>,
    pub level_area: Option<Target>,
    /// World position, when known.
    pub pos: Option<[f64; 3]>,
    pub gates: Vec<Gate>,
    pub verdict: Verdict,
    pub evidence: Vec<String>,
    /// With an older build: the marker set, the actor or a condition isn't in it.
    pub new: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DormantReport {
    pub rows: Vec<DormantRow>,
    pub counts: HashMap<Verdict, usize>,
    pub sets_read: usize,
    pub sets_skipped: usize,
    pub vs: Option<String>,
    pub elapsed_ms: u64,
}

/// A key list row: its name and the worlds (SNO, name) it holds.
type KeyList = (String, Vec<(i64, String)>);

/// Condition verdicts, memoised per SNO.
struct Judge<'a> {
    conn: &'a Connection,
    src: &'a Source,
    ctx: Ctx<'a>,
    memo: HashMap<i64, (String, Judged)>,
    /// GameBalance (type, gbid) → the SNOs in the row's `arDungeons`.
    key_lists: HashMap<(i64, i64), Option<KeyList>>,
}

fn link_in<'p>(parts: &'p [Part], group: &str) -> Option<&'p crate::doc::Link> {
    parts.iter().find_map(|p| match p {
        Part::Link { link }
            if link.kind == RefKind::Sno && link.group.as_deref() == Some(group) =>
        {
            Some(link)
        }
        _ => None,
    })
}

impl<'a> Judge<'a> {
    fn new(conn: &'a Connection, src: &'a Source, enums: &'a EnumTable) -> Judge<'a> {
        Judge {
            conn,
            src,
            ctx: Ctx::new(conn, enums, logic::attributes(src), Some(src)),
            memo: HashMap::new(),
            key_lists: HashMap::new(),
        }
    }

    /// The row a keyed-dungeon test names, with the worlds in its `arDungeons`.
    fn key_list(&mut self, gb_type: i64, gbid: i64) -> Result<Option<KeyList>> {
        if let Some(hit) = self.key_lists.get(&(gb_type, gbid)) {
            return Ok(hit.clone());
        }
        let row: Option<(String, String)> = self
            .conn
            .query_row(
                "SELECT r.name, f.relpath FROM gb_row r JOIN file f ON f.id = r.file
                 WHERE r.gb_type = ?1 AND r.gbid = ?2 LIMIT 1",
                params![gb_type, gbid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let found = match row {
            None => None,
            Some((name, rel)) => {
                let doc: Value = serde_json::from_slice(&self.src.read(&rel)?)?;
                let entry = doc
                    .get("ptData")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .flat_map(|d| {
                        d.get("tEntries")
                            .and_then(Value::as_array)
                            .into_iter()
                            .flatten()
                    })
                    .find(|e| {
                        e.pointer("/tHeader/szName").and_then(Value::as_str) == Some(name.as_str())
                    });
                entry.map(|e| {
                    let worlds = e
                        .get("arDungeons")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(|w| {
                            let sno = w.get("__raw__").and_then(Value::as_i64)?;
                            let n = w.get("name").and_then(Value::as_str).unwrap_or("?");
                            Some((sno, n.to_string()))
                        })
                        .collect();
                    (name, worlds)
                })
            }
        };
        self.key_lists.insert((gb_type, gbid), found.clone());
        Ok(found)
    }

    fn leaf(&mut self, n: &CondNode, depth: usize) -> Result<Judged> {
        let text = logic::plain(&n.parts);
        // a test that wraps other conditions (a co-op player meets …) is as good as what it wraps
        if !n.children.is_empty() {
            return self.all(&n.children, depth);
        }
        if let Some(c) = link_in(&n.parts, "Condition").and_then(|l| l.sno) {
            return self.condition(c, depth + 1).map(|(_, j)| j);
        }
        if n.ty == "SeasonSubcondition" || link_in(&n.parts, "Season").is_some() {
            return Ok(Judged {
                verdict: Verdict::Season,
                evidence: vec![text],
            });
        }
        // a world state or variable named after a weekday, date or event follows the calendar (by name only)
        if let Some(word) = n.parts.iter().find_map(|p| match p {
            Part::Link { link } => link
                .name
                .as_deref()
                .and_then(crate::calendar::clock_word)
                .filter(|(k, w)| {
                    // "daily"/"weekly" name repeatable content, not a date
                    matches!(
                        k,
                        crate::calendar::CalKind::Date | crate::calendar::CalKind::Event
                    ) && w != "daily"
                        && w != "weekly"
                })
                .map(|(_, w)| w),
            _ => None,
        }) {
            return Ok(Judged {
                verdict: Verdict::Season,
                evidence: vec![format!(
                    "{text} (named after \"{word}\", so it likely follows the calendar; by name only)"
                )],
            });
        }
        if n.ty == "AlwaysFalseSubcondition" {
            return Ok(Judged {
                verdict: Verdict::Blocked,
                evidence: vec![format!("{text} (never true)")],
            });
        }
        if n.ty == "KeyedDungeonIsActiveSubcondition" {
            let check_world = n
                .fields
                .iter()
                .any(|(k, v)| k == "bCheckWorld" && v != "0" && v != "false");
            let row = n.parts.iter().find_map(|p| match p {
                Part::Link { link } if link.kind == RefKind::Gbid => {
                    Some((link.gb_type, link.value))
                }
                _ => None,
            });
            let world = link_in(&n.parts, "World")
                .and_then(|l| Some((l.sno?, l.name.clone().unwrap_or_default())));
            if check_world
                && let (Some((Some(t), Some(g))), Some((w, wname))) = (row, world)
                && let Some((rname, worlds)) = self.key_list(t, g)?
            {
                let names: Vec<&str> = worlds.iter().map(|(_, n)| n.as_str()).collect();
                return Ok(if worlds.iter().any(|(s, _)| *s == w) {
                    Judged {
                        verdict: Verdict::Open,
                        evidence: vec![format!("World {wname} is in the key list {rname}")],
                    }
                } else {
                    Judged {
                        verdict: Verdict::Blocked,
                        evidence: vec![format!(
                            "World {wname} is not in the key list {rname} (it holds {}), so no key can open it yet (inferred)",
                            if names.is_empty() {
                                "nothing".to_string()
                            } else {
                                names.join(", ")
                            }
                        )],
                    }
                });
            }
            return Ok(Judged {
                verdict: Verdict::Server,
                evidence: vec![format!(
                    "{text}: the server decides which keyed dungeon is active"
                )],
            });
        }
        if PLAYER_TYPES.contains(&n.ty.as_str()) {
            return Ok(Judged {
                verdict: Verdict::Open,
                evidence: vec![text],
            });
        }
        Ok(Judged {
            verdict: Verdict::Server,
            evidence: vec![format!(
                "{text}: the client files don't say how this is met"
            )],
        })
    }

    fn node(&mut self, n: &CondNode, depth: usize) -> Result<Judged> {
        let j = match n.kind {
            "all" => self.all(&n.children, depth)?,
            "any" | "atLeast" => self.any(&n.children, depth)?,
            "not" => self.all(&n.children, depth)?,
            "ref" => match link_in(&n.parts, "Condition").and_then(|l| l.sno) {
                Some(c) => self.condition(c, depth + 1)?.1,
                None => Judged {
                    verdict: Verdict::Server,
                    evidence: vec![logic::plain(&n.parts)],
                },
            },
            _ => self.leaf(n, depth)?,
        };
        let negated = (n.kind == "not") != n.negate;
        Ok(if negated {
            Judged {
                verdict: j.verdict.not(),
                evidence: j.evidence.into_iter().map(|e| format!("NOT {e}")).collect(),
            }
        } else {
            j
        })
    }

    fn all(&mut self, nodes: &[CondNode], depth: usize) -> Result<Judged> {
        let parts: Vec<Judged> = nodes
            .iter()
            .map(|c| self.node(c, depth))
            .collect::<Result<_>>()?;
        let verdict = Verdict::all(&parts.iter().map(|j| j.verdict).collect::<Vec<_>>());
        Ok(Judged {
            verdict,
            evidence: parts
                .into_iter()
                .filter(|j| j.verdict == verdict)
                .flat_map(|j| j.evidence)
                .collect(),
        })
    }

    fn any(&mut self, nodes: &[CondNode], depth: usize) -> Result<Judged> {
        let parts: Vec<Judged> = nodes
            .iter()
            .map(|c| self.node(c, depth))
            .collect::<Result<_>>()?;
        let verdict = Verdict::any(&parts.iter().map(|j| j.verdict).collect::<Vec<_>>());
        Ok(Judged {
            verdict,
            evidence: parts
                .into_iter()
                .filter(|j| j.verdict == verdict)
                .flat_map(|j| j.evidence)
                .collect(),
        })
    }

    /// The plain text and verdict of the Condition file `sno`.
    fn condition(&mut self, sno: i64, depth: usize) -> Result<(String, Judged)> {
        if let Some(hit) = self.memo.get(&sno) {
            return Ok(hit.clone());
        }
        if depth > MAX_REF_DEPTH {
            return Ok((
                String::new(),
                Judged {
                    verdict: Verdict::Server,
                    evidence: vec![format!("condition {sno} nests too deep to follow")],
                },
            ));
        }
        // guard against a condition naming itself
        self.memo.insert(
            sno,
            (
                String::new(),
                Judged {
                    verdict: Verdict::Server,
                    evidence: vec![format!("condition {sno} refers back to itself")],
                },
            ),
        );
        let out = match logic::condition_by_sno(&mut self.ctx, self.src, sno) {
            Ok(mut view) => {
                plain_names(&mut view.roots);
                let mut text = String::new();
                logic::plain_tree(&view.roots, 0, &mut text);
                let judged = self.all(&view.roots, depth)?;
                (text.trim_end().to_string(), judged)
            }
            Err(e) => (
                String::new(),
                Judged {
                    verdict: Verdict::Server,
                    evidence: vec![format!("condition {sno} can't be read: {e:#}")],
                },
            ),
        };
        self.memo.insert(sno, out.clone());
        Ok(out)
    }

    fn gate(&mut self, role: &str, sno: i64) -> Result<Option<Gate>> {
        let Some(condition) = entity::target_of(self.conn, sno)? else {
            return Ok(None);
        };
        let (text, judged) = if condition.status == "ok" {
            self.condition(sno, 0)?
        } else {
            (
                String::new(),
                Judged {
                    verdict: Verdict::Server,
                    evidence: vec![format!(
                        "the condition is {} in this build",
                        condition.status
                    )],
                },
            )
        };
        Ok(Some(Gate {
            role: role.to_string(),
            condition,
            text,
            judged,
        }))
    }
}

/// A row's verdict from its gates (all must hold).
fn overall(gates: &[Gate]) -> (Verdict, Vec<String>) {
    let verdict = Verdict::all(&gates.iter().map(|g| g.judged.verdict).collect::<Vec<_>>());
    let mut evidence = Vec::new();
    for g in gates.iter().filter(|g| g.judged.verdict == verdict) {
        for e in &g.judged.evidence {
            if !evidence.contains(e) {
                evidence.push(e.clone());
            }
        }
    }
    (verdict, evidence)
}

/// Marker sets with a per-marker condition (from the index), with their relpath and size.
fn gated_sets(conn: &Connection) -> Result<Vec<(i64, String, i64)>> {
    Ok(conn
        .prepare(
            // from the marker sets into their references (by the primary key): starting from sno_ref scanned every
            // reference of the build (2.3 s → 0.5 s on 3.3.0)
            "SELECT DISTINCT f.sno, f.relpath, f.size FROM file f CROSS JOIN sno_ref r ON r.src = f.id
             WHERE f.grp = (SELECT id FROM grp WHERE name = 'MarkerSet')
               AND r.path IN (SELECT id FROM path WHERE path LIKE '.tMarkerSet[].%Condition')",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

/// Actor type names (`eType`) for the actors placed by the rows.
fn actor_types(
    conn: &Connection,
    src: &Source,
    enums: &EnumTable,
    actors: &HashSet<i64>,
) -> HashMap<i64, String> {
    let files: Vec<(i64, String)> = actors
        .iter()
        .filter_map(|a| {
            let f = entity::file_by_sno(conn, *a).ok()??;
            (f.group == "Actor").then_some((*a, f.relpath))
        })
        .collect();
    let types: Vec<(i64, i64)> = files
        .par_iter()
        .filter_map(|(sno, rel)| {
            let bytes = src.read(rel).ok()?;
            // eType is near the top; a full parse is fine for actor files
            let v: Value = serde_json::from_slice(&bytes).ok()?;
            Some((*sno, v.get("eType")?.as_i64()?))
        })
        .collect();
    types
        .into_iter()
        .map(|(sno, t)| {
            let name = enums
                .get("eActorType", t)
                .map_or_else(|| format!("type {t}"), |n| n.name.clone());
            (sno, name)
        })
        .collect()
}

fn exists_in(conn: &Connection, sno: i64) -> bool {
    conn.prepare_cached("SELECT 1 FROM file WHERE sno = ?1")
        .and_then(|mut s| s.exists([sno]))
        .unwrap_or(true)
}

/// Every gated placement of the build. `older` marks rows whose marker set, actor or a condition is new.
pub fn report(
    conn: &Connection,
    src: &Source,
    enums: &EnumTable,
    older: Option<(&str, &Connection)>,
) -> Result<DormantReport> {
    let started = std::time::Instant::now();
    let sets = gated_sets(conn)?;
    let (read, skipped): (Vec<_>, Vec<_>) = sets
        .into_iter()
        .partition(|(_, _, size)| *size <= MAX_SET_BYTES);
    // read the sets in parallel, without the database
    type SetGates = (i64, Option<i64>, Vec<placement::GatedMarker>);
    let parsed: Vec<SetGates> = read
        .par_iter()
        .filter_map(|(sno, rel, _)| {
            let text = src.read_string(rel).ok()?;
            let set = GateSet::parse(&text).ok()?;
            let gated = set.gated().ok()?;
            Some((*sno, set.set_condition(), gated))
        })
        .collect();
    log::info!(
        target: "places",
        "dormant: {} marker sets read ({} skipped as too large) in {} ms",
        parsed.len(),
        skipped.len(),
        started.elapsed().as_millis()
    );

    let mut judge = Judge::new(conn, src, enums);
    let mut rows = Vec::new();
    for (set, set_condition, markers) in &parsed {
        let world = if placement::is_world_set(conn, *set)? {
            placement::world_of_set(conn, *set)?
        } else {
            None
        };
        let set_t = entity::target_of(conn, *set)?;
        for m in markers {
            let mut gates = Vec::new();
            for (role, c) in &m.conditions {
                gates.extend(judge.gate(role, *c)?);
            }
            if let Some(c) = set_condition {
                gates.extend(judge.gate("layer", *c)?);
            }
            let (verdict, evidence) = overall(&gates);
            rows.push(DormantRow {
                source: "marker",
                actor: match m.placed {
                    Some(a) => entity::target_of(conn, a)?,
                    None => None,
                },
                actor_type: None,
                marker_set: set_t.clone(),
                nid: Some(m.nid),
                index: None,
                data: None,
                world: match world {
                    Some(w) => entity::target_of(conn, w)?,
                    None => None,
                },
                level_area: None,
                pos: world.and(m.pos),
                gates,
                verdict,
                evidence,
                new: false,
            });
        }
    }

    // global markers with a condition
    let cache = PlacementCache::new();
    if let Some(globals) = placement::global_markers_of(conn, src, &cache)? {
        for (index, g) in globals.iter().enumerate() {
            let mut conds: Vec<(&str, i64)> = g.extra_conditions();
            if let Some(c) = g.condition {
                conds.push(("enable", c));
            }
            if conds.is_empty() {
                continue;
            }
            let mut gates = Vec::new();
            for (role, c) in conds {
                if !gates
                    .iter()
                    .any(|x: &Gate| x.role == role && x.condition.sno == Some(c))
                {
                    gates.extend(judge.gate(role, c)?);
                }
            }
            let (verdict, evidence) = overall(&gates);
            let t = |s: Option<i64>| -> Result<Option<Target>> {
                Ok(match s {
                    Some(s) => entity::target_of(conn, s)?,
                    None => None,
                })
            };
            rows.push(DormantRow {
                source: "global",
                actor: t(g.actor)?,
                actor_type: None,
                marker_set: t(g.marker_set)?,
                nid: None,
                index: Some(index),
                data: g.data.clone(),
                world: t(g.world)?,
                level_area: t(g.level_area)?,
                pos: g.pos.map(|p| [p.x, p.y, p.z]),
                gates,
                verdict,
                evidence,
                new: false,
            });
        }
    }

    let actors: HashSet<i64> = rows.iter().filter_map(|r| r.actor.as_ref()?.sno).collect();
    let types = actor_types(conn, src, enums, &actors);
    for r in &mut rows {
        r.actor_type = r
            .actor
            .as_ref()
            .and_then(|a| a.sno)
            .and_then(|s| types.get(&s).cloned());
    }
    if let Some((_, old)) = older {
        for r in &mut rows {
            let snos = r
                .marker_set
                .iter()
                .chain(r.actor.iter())
                .chain(r.gates.iter().map(|g| &g.condition))
                .filter_map(|t| t.sno);
            r.new = snos.into_iter().any(|s| !exists_in(old, s));
        }
    }
    let mut counts = HashMap::new();
    for r in &rows {
        *counts.entry(r.verdict).or_insert(0) += 1;
    }
    rows.sort_by(|a, b| {
        b.verdict.cmp(&a.verdict).then(
            a.actor
                .as_ref()
                .and_then(|x| x.name.clone())
                .cmp(&b.actor.as_ref().and_then(|x| x.name.clone())),
        )
    });
    Ok(DormantReport {
        rows,
        counts,
        sets_read: parsed.len(),
        sets_skipped: skipped.len(),
        vs: older.map(|(l, _)| l.to_string()),
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// Keeps rows with the verdict, new ones only, those whose actor, marker set or a condition matches `pattern`
/// (a watch-list regular expression), and those where `text` appears anywhere: in an actor, marker set, condition,
/// world or level area (internal name, display name or SNO id), the kind of entry, a condition's text or the evidence.
pub fn filter(
    r: &mut DormantReport,
    verdict: Option<Verdict>,
    new_only: bool,
    pattern: Option<&regex::Regex>,
    text: Option<&str>,
) {
    let text = crate::util::TextQuery::new(text);
    r.rows.retain(|row| {
        let names = || {
            row.actor
                .iter()
                .chain(row.marker_set.iter())
                .chain(row.gates.iter().map(|g| &g.condition))
                .filter_map(|t| t.name.as_deref())
        };
        let found = |q: &crate::util::TextQuery| {
            row.actor
                .iter()
                .chain(row.marker_set.iter())
                .chain(row.world.iter())
                .chain(row.level_area.iter())
                .chain(row.gates.iter().map(|g| &g.condition))
                .any(|t| q.hit_target(t))
                || q.hit_opt(row.actor_type.as_deref())
                || q.hit_opt(row.data.as_deref())
                || row.gates.iter().any(|g| q.hit(&g.text))
                || row.evidence.iter().any(|e| q.hit(e))
        };
        (!new_only || row.new)
            && pattern.is_none_or(|p| names().any(|n| p.is_match(n)))
            && text.as_ref().is_none_or(found)
    });
    // the counts follow every filter but the verdict, so each verdict tab shows what it would list
    r.counts.clear();
    for row in &r.rows {
        *r.counts.entry(row.verdict).or_insert(0) += 1;
    }
    if let Some(v) = verdict {
        r.rows.retain(|row| row.verdict == v);
    }
}

/// One page of a filtered report: the rows plus how many matched.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DormantPage {
    pub rows: Vec<DormantRow>,
    pub total: usize,
    pub counts: HashMap<Verdict, usize>,
    pub sets_read: usize,
    pub sets_skipped: usize,
    pub vs: Option<String>,
    pub elapsed_ms: u64,
}

pub fn page(r: DormantReport, offset: usize, limit: usize) -> DormantPage {
    DormantPage {
        total: r.rows.len(),
        rows: r.rows.into_iter().skip(offset).take(limit).collect(),
        counts: r.counts,
        sets_read: r.sets_read,
        sets_skipped: r.sets_skipped,
        vs: r.vs,
        elapsed_ms: r.elapsed_ms,
    }
}

/// Some files carry "???" as their display name (an unnamed world); show the internal name instead.
pub(crate) fn plain_names(nodes: &mut [CondNode]) {
    for n in nodes {
        for p in &mut n.parts {
            if let Part::Link { link } = p
                && link
                    .display
                    .as_deref()
                    .is_some_and(|d| d.trim_matches('?').is_empty())
            {
                link.display = None;
            }
        }
        plain_names(&mut n.children);
    }
}
