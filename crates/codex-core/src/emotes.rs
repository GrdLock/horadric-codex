//! Emote responders: what the game files do when a player uses an emote.
//!
//! Each Emote file names the power it plays (`snoPower`). Quest callbacks that wait for that power
//! ("power used") are the responders; the "marker reached" callback in the same phase says where to
//! stand, and the phases the callback set leads to say what happens next. Callbacks gated by a
//! condition whose name mentions emotes are listed too (rituals that count emotes through variables).
use std::collections::{BTreeMap, HashMap, HashSet};

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;

use crate::doc::Link;
use crate::entity::{self, RefKind, Target};
use crate::enums::EnumTable;
use crate::logic::{self, Ctx, Part, QuestFlow};
use crate::placement;
use crate::source::Source;
use crate::triggers::{self, TriggerRow};

/// Events that place the player at a marker.
const STAND_EVENTS: [i64; 2] = [52, 53];
/// Callbacks gated by a condition whose name holds this word (any case).
const GATE_WORD: &str = "emote";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupCount {
    pub group: String,
    pub count: usize,
}

/// One emote and who listens for it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Emote {
    pub file: Target,
    pub power: Option<Target>,
    /// Quest callbacks that wait for the power.
    pub responders: usize,
    /// Other files that name the power (animation sets, effects), by group.
    pub other_files: Vec<GroupCount>,
    /// Hash fields holding the ×33 hash of the emote's or the power's name (a tag an actor could react to).
    pub hash_refs: usize,
}

/// Where the player has to stand for a responder.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stand {
    /// The marker handle (marker set, nID, what it places).
    pub marker: Link,
    /// The zone that lists the marker set, when one does.
    pub place: Option<Target>,
    /// The world and position, when the marker set is authored in world coordinates.
    pub world: Option<i64>,
    pub pos: Option<[f64; 3]>,
}

/// A phase the quest moves to once the emote is seen.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NextStep {
    pub phase: i64,
    pub text: Option<String>,
    pub objectives: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Responder {
    /// The Emote file's name ("Hello").
    pub emote: String,
    pub power: Target,
    pub row: TriggerRow,
    pub stand: Vec<Stand>,
    pub next: Vec<NextStep>,
}

/// A callback gated by an emote condition.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gated {
    pub row: TriggerRow,
    /// The condition as plain text, with the conditions it names spelled out one level down.
    pub condition_text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmotesReport {
    pub emotes: Vec<Emote>,
    pub responders: Vec<Responder>,
    pub gated: Vec<Gated>,
    pub elapsed_ms: u64,
}

/// Emote files with the power each names, in name order (placeholders left out).
fn emote_powers(conn: &Connection) -> Result<Vec<(i64, Option<i64>)>> {
    Ok(conn
        .prepare(
            "SELECT f.sno, (SELECT r.dst FROM sno_ref r JOIN path p ON p.id = r.path
                            WHERE r.src = f.id AND p.path = '.snoPower' LIMIT 1)
             FROM file f JOIN grp g ON g.id = f.grp
             WHERE g.name = 'Emote' AND f.name <> 'Axe Bad Data' ORDER BY f.name COLLATE NOCASE",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

/// Files outside Emote and Quest that name `power`, counted by group.
fn other_files(conn: &Connection, power: i64) -> Result<Vec<GroupCount>> {
    Ok(conn
        .prepare_cached(
            "SELECT g.name, COUNT(DISTINCT r.src) FROM sno_ref r JOIN file f ON f.id = r.src
             JOIN grp g ON g.id = f.grp
             WHERE r.dst = ?1 AND g.name NOT IN ('Emote', 'Quest') GROUP BY g.name ORDER BY 2 DESC",
        )?
        .query_map([power], |r| {
            Ok(GroupCount {
                group: r.get(0)?,
                count: r.get::<_, i64>(1)? as usize,
            })
        })?
        .collect::<rusqlite::Result<_>>()?)
}

/// Hash fields holding the ×33 hash of one of `names`, stored either signed or unsigned.
fn hash_refs(conn: &Connection, names: &[&str]) -> Result<usize> {
    let mut n = 0;
    let mut stmt = conn.prepare_cached("SELECT COUNT(*) FROM hash_link WHERE hash IN (?1, ?2)")?;
    for name in names {
        let h = crate::hash::name_hash(name);
        n += stmt.query_row(params![i64::from(h), i64::from(h as i32)], |r| {
            r.get::<_, i64>(0)
        })? as usize;
    }
    Ok(n)
}

fn links_in(filters: &[Vec<Part>]) -> impl Iterator<Item = &Link> {
    filters.iter().flatten().filter_map(|p| match p {
        Part::Link { link } => Some(link),
        _ => None,
    })
}

/// The zone listing a world marker set and the marker's world position.
fn stand_of(conn: &Connection, src: &Source, marker: &Link) -> Result<Stand> {
    let mut stand = Stand {
        marker: marker.clone(),
        place: None,
        world: None,
        pos: None,
    };
    let (Some(set), Some(nid)) = (marker.sno, marker.value) else {
        return Ok(stand);
    };
    let zone: Option<i64> = conn
        .prepare_cached(
            "SELECT z.sno FROM sno_ref r JOIN path p ON p.id = r.path JOIN file z ON z.id = r.src
             WHERE r.dst = ?1 AND p.path = '.arWorldMarkerSets[].snoMarkerSet' LIMIT 1",
        )?
        .query_row(params![set], |r| r.get(0))
        .optional()?;
    // otherwise the "<zone> (<layer>)" naming convention
    let zone = match zone {
        Some(z) => Some(z),
        None => match marker.name.as_deref().and_then(|n| n.split_once(" (")) {
            Some((prefix, _)) => conn
                .prepare_cached(
                    "SELECT f.sno FROM file f JOIN grp g ON g.id = f.grp
                     WHERE g.name = 'Subzone' AND f.name = ?1 LIMIT 1",
                )?
                .query_row([prefix], |r| r.get(0))
                .optional()?,
            None => None,
        },
    };
    if let Some(z) = zone {
        stand.place = entity::target_of(conn, z)?;
        stand.world = match placement::world_of_set(conn, set)? {
            Some(w) => Some(w),
            None => conn
                .prepare_cached(
                    "SELECT r.dst FROM sno_ref r JOIN path p ON p.id = r.path JOIN file z ON z.id = r.src
                     WHERE z.sno = ?1 AND p.path = '.arWorldMarkerSets[].snoWorld' LIMIT 1",
                )?
                .query_row([z], |r| r.get(0))
                .optional()?,
        };
    }
    if stand.world.is_some()
        && let Some(file) = entity::file_by_sno(conn, set)?
        && let Ok(bytes) = src.read(&file.relpath)
        && let Ok(doc) = serde_json::from_slice::<Value>(&bytes)
    {
        stand.pos = doc
            .get("tMarkerSet")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .find(|m| m.get("nID").and_then(Value::as_i64) == Some(nid))
            .and_then(|m| m.pointer("/transform/wp"))
            .and_then(|wp| {
                let c = |k: &str| wp.get(k).and_then(Value::as_f64);
                Some([c("x")?, c("y")?, c("z")?])
            });
    }
    Ok(stand)
}

fn flow_of(conn: &Connection, ctx: &mut Ctx, src: &Source, quest: i64) -> Option<QuestFlow> {
    let file = entity::file_by_sno(conn, quest).ok()??;
    let text = src.read_string(&file.relpath).ok()?;
    logic::quest_flow(ctx, quest, &text).ok()
}

/// The condition `sno` as plain text, with the conditions it names spelled out one level down.
fn condition_text(ctx: &mut Ctx, src: &Source, sno: i64) -> String {
    let Ok(view) = logic::condition_by_sno(ctx, src, sno) else {
        return String::new();
    };
    let mut out = String::new();
    logic::plain_tree(&view.roots, 0, &mut out);
    let mut named = Vec::new();
    fn collect(nodes: &[logic::CondNode], into: &mut Vec<(i64, String)>) {
        for n in nodes {
            for p in &n.parts {
                if let Part::Link { link } = p
                    && link.kind == RefKind::Sno
                    && link.group.as_deref() == Some("Condition")
                    && let Some(s) = link.sno
                {
                    into.push((s, link.name.clone().unwrap_or_default()));
                }
            }
            collect(&n.children, into);
        }
    }
    collect(&view.roots, &mut named);
    let mut seen = HashSet::new();
    for (s, name) in named {
        if s == sno || !seen.insert(s) {
            continue;
        }
        if let Ok(inner) = logic::condition_by_sno(ctx, src, s) {
            out.push_str(&format!("where {name} is:\n"));
            logic::plain_tree(&inner.roots, 1, &mut out);
        }
    }
    out.trim_end().to_string()
}

pub fn report(conn: &Connection, src: &Source, enums: &EnumTable) -> Result<EmotesReport> {
    let started = std::time::Instant::now();
    let files = emote_powers(conn)?;
    // power name → (power SNO, emote file names)
    let mut powers: HashMap<String, (i64, Vec<String>)> = HashMap::new();
    let mut emotes = Vec::with_capacity(files.len());
    for (sno, power) in files {
        let Some(file) = entity::target_of(conn, sno)? else {
            continue;
        };
        let power_t = match power {
            Some(p) => entity::target_of(conn, p)?,
            None => None,
        };
        if let (Some(p), Some(t)) = (power, power_t.as_ref())
            && let Some(name) = &t.name
        {
            powers
                .entry(name.clone())
                .or_insert_with(|| (p, Vec::new()))
                .1
                .push(file.name.clone().unwrap_or_default());
        }
        let names: Vec<&str> = [
            file.name.as_deref(),
            power_t.as_ref().and_then(|p| p.name.as_deref()),
        ]
        .into_iter()
        .flatten()
        .collect();
        let hash_refs = hash_refs(conn, &names)?;
        emotes.push(Emote {
            hash_refs,
            other_files: match power {
                Some(p) => other_files(conn, p)?,
                None => Vec::new(),
            },
            file,
            power: power_t,
            responders: 0,
        });
    }

    let gate = |c: Option<&str>| c.is_some_and(|c| c.to_lowercase().contains(GATE_WORD));
    let rows = triggers::callbacks_where(conn, src, enums, |c| {
        (c.event == 57 && c.param.split(" · ").any(|p| powers.contains_key(p))) || gate(c.condition)
    })?;

    let mut ctx = Ctx::new(conn, enums, logic::attributes(src), Some(src));
    let mut flows: HashMap<i64, Option<QuestFlow>> = HashMap::new();
    let mut responders = Vec::new();
    let mut gated = Vec::new();
    let mut per_power: BTreeMap<i64, usize> = BTreeMap::new();
    for row in rows {
        let heard: Vec<&Link> = links_in(&row.filters)
            .filter(|l| {
                l.kind == RefKind::Sno && l.name.as_deref().is_some_and(|n| powers.contains_key(n))
            })
            .collect();
        if row.event_value == 57 && !heard.is_empty() {
            let quest = row.quest.sno.unwrap_or_default();
            let flow = flows
                .entry(quest)
                .or_insert_with(|| flow_of(conn, &mut ctx, src, quest))
                .clone();
            let phase = flow
                .as_ref()
                .and_then(|f| f.phases.iter().find(|p| p.uid == row.phase));
            let mut stand = Vec::new();
            for cb in phase
                .iter()
                .flat_map(|p| &p.sets)
                .flat_map(|s| &s.callbacks)
            {
                let event = match &cb.event {
                    Part::Enum { value, .. } => *value,
                    _ => -1,
                };
                if STAND_EVENTS.contains(&event) {
                    for l in links_in(&cb.filters).filter(|l| l.kind == RefKind::Marker) {
                        if !stand
                            .iter()
                            .any(|s: &Stand| s.marker.sno == l.sno && s.marker.value == l.value)
                        {
                            stand.push(stand_of(conn, src, l)?);
                        }
                    }
                }
            }
            let goes_to: Vec<i64> = phase
                .and_then(|p| p.sets.iter().find(|s| s.uid == row.set))
                .map(|s| s.goes_to.clone())
                .unwrap_or_default();
            let next = goes_to
                .iter()
                .map(|uid| {
                    let p = flow
                        .as_ref()
                        .and_then(|f| f.phases.iter().find(|p| p.uid == *uid));
                    NextStep {
                        phase: *uid,
                        text: p.and_then(|p| p.text.clone()),
                        objectives: p
                            .iter()
                            .flat_map(|p| &p.sets)
                            .flat_map(|s| &s.callbacks)
                            .filter_map(|c| c.objective.clone())
                            .collect(),
                    }
                })
                .collect();
            for l in heard {
                let name = l.name.clone().unwrap_or_default();
                let (psno, names) = &powers[&name];
                *per_power.entry(*psno).or_default() += 1;
                responders.push(Responder {
                    emote: names.join(", "),
                    power: Target {
                        sno: Some(*psno),
                        group: Some("Power".into()),
                        name: Some(name),
                        display: l.display.clone(),
                        status: "ok",
                    },
                    row: row.clone(),
                    stand: stand.clone(),
                    next: Vec::clone(&next),
                });
            }
        } else if let Some(c) = row.condition.as_ref().and_then(|c| c.sno) {
            let condition_text = condition_text(&mut ctx, src, c);
            gated.push(Gated {
                row,
                condition_text,
            });
        }
    }
    for e in &mut emotes {
        if let Some(p) = e.power.as_ref().and_then(|p| p.sno) {
            e.responders = per_power.get(&p).copied().unwrap_or(0);
        }
    }
    responders.sort_by(|a, b| {
        a.emote
            .to_lowercase()
            .cmp(&b.emote.to_lowercase())
            .then(a.row.quest.name.cmp(&b.row.quest.name))
    });
    log::info!(
        target: "graph",
        "emotes: {} responders, {} gated callbacks ({} ms)",
        responders.len(),
        gated.len(),
        started.elapsed().as_millis()
    );
    Ok(EmotesReport {
        emotes,
        responders,
        gated,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// Keeps what names `text` (an emote, power or quest name; any case).
pub fn filter(r: &mut EmotesReport, text: Option<&str>) {
    let Some(q) = crate::util::TextQuery::new(text) else {
        return;
    };
    let quest = |row: &TriggerRow| {
        q.hit_target(&row.quest)
            || q.hit_opt(row.phase_text.as_deref())
            || q.hit_opt(row.objective.as_deref())
            || row
                .condition
                .as_ref()
                .is_some_and(|c| q.hit_file(c.name.as_deref(), c.display.as_deref(), c.sno))
    };
    r.emotes
        .retain(|e| q.hit_target(&e.file) || e.power.as_ref().is_some_and(|p| q.hit_target(p)));
    r.responders
        .retain(|x| q.hit(&x.emote) || q.hit_target(&x.power) || quest(&x.row));
    r.gated
        .retain(|g| quest(&g.row) || q.hit(&g.condition_text));
}
