//! Area history: what changed at one place, build by build. The place is a marker set, a scene with all its layer
//! sets, or a box of a world. Sets are compared with the marker diff (`markerdiff::diff_marker_sets`); a box compares
//! the placed actors and prefabs the area walk finds inside it. Every indexed build takes part, in history order,
//! read through its snapshot when its folder is gone. "No change" is a result like any other.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::time::Instant;

use anyhow::{Context, Result};
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use crate::assets::{Assets, SharedPayloads};
use crate::history;
use crate::map::{self, AreaSpec};
use crate::markerdiff::{self, MarkerDiff};
use crate::registry::{self, BuildInfo};
use crate::schema;
use crate::source::Source;

/// What to follow.
#[derive(Debug, Clone)]
pub enum Place {
    /// A MarkerSet, by name.
    Set(String),
    /// A Scene, by name: its layer sets (listed in `arLayers` or named "<Scene> (<Layer>)").
    Scene(String),
    /// A box of a world, by the world's name: x0, y0, x1, y1.
    Box { world: String, bounds: [f64; 4] },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildState {
    pub build: String,
    pub label: String,
    pub version: Option<String>,
    /// The place exists in this build.
    pub present: bool,
    /// Markers (sets) or placed objects (box).
    pub markers: usize,
    /// The most common kinds, with counts.
    pub kinds: Vec<(String, usize)>,
    pub error: Option<String>,
}

/// One marker added or removed, with its nID when the set has one.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Marked {
    pub name: String,
    pub at: [f64; 3],
    pub nids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetStep {
    /// The marker set (or, for a box, the prefab chain).
    pub set: String,
    /// same / changed / added / removed.
    pub status: &'static str,
    pub markers_before: usize,
    pub markers_after: usize,
    pub added: Vec<Marked>,
    pub removed: Vec<Marked>,
    pub moved: usize,
    /// Markers whose fields changed (count) and the set's own fields that changed.
    pub changed: usize,
    pub top: Vec<markerdiff::FieldChange>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AreaStep {
    pub from: String,
    pub to: String,
    /// same / changed / appeared / gone / absent.
    pub status: &'static str,
    /// One plain line: "no change", "1 marker added, 2 moved".
    pub summary: String,
    /// The sets that changed (all of them for a box).
    pub sets: Vec<SetStep>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AreaHistory {
    pub title: String,
    /// The sets followed (set and scene modes).
    pub sets: Vec<String>,
    /// Oldest build first.
    pub builds: Vec<BuildState>,
    pub steps: Vec<AreaStep>,
    pub elapsed_ms: u64,
}

const MAX_KINDS: usize = 8;
const MAX_MARKED: usize = 60;

fn set_names_of_scene(conn: &Connection, scene: &str) -> Result<Vec<String>> {
    let sno: Option<i64> = conn
        .query_row(
            "SELECT f.sno FROM file f JOIN grp g ON g.id = f.grp WHERE g.name = 'Scene' AND f.name = ?1",
            [scene],
            |r| r.get(0),
        )
        .optional()?;
    let mut names: Vec<String> = Vec::new();
    if let Some(sno) = sno {
        names.extend(
            conn.prepare(
                "SELECT DISTINCT t.name FROM file s JOIN sno_ref r ON r.src = s.id JOIN path p ON p.id = r.path
                 JOIN file t ON t.sno = r.dst WHERE s.sno = ?1 AND p.path = '.arLayers[].snoLayerMarkerset'",
            )?
            .query_map([sno], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?,
        );
    }
    let like = format!(
        "{} (%)",
        scene
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    names.extend(
        conn.prepare(
            "SELECT f.name FROM file f JOIN grp g ON g.id = f.grp
             WHERE g.name = 'MarkerSet' AND f.name LIKE ?1 ESCAPE '\\'",
        )?
        .query_map([like], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?,
    );
    Ok(names)
}

fn read_set(conn: &Connection, src: &Source, name: &str) -> Result<Option<Value>> {
    let rel: Option<String> = conn
        .query_row(
            "SELECT f.relpath FROM file f JOIN grp g ON g.id = f.grp WHERE g.name = 'MarkerSet' AND f.name = ?1",
            [name],
            |r| r.get(0),
        )
        .optional()?;
    rel.map(|r| -> Result<Value> { Ok(serde_json::from_slice(&src.read(&r)?)?) })
        .transpose()
}

/// A placed object in a box: (Group:Name, rounded position, set, nID).
type Obj = (String, [f64; 3], i64, i64);

/// A build's view of the place: per set (or prefab chain), its markers.
enum Snap {
    Sets(BTreeMap<String, Value>),
    /// chain → (Group:Name, rounded position, set, nID).
    Box(BTreeMap<String, Vec<Obj>>),
}

fn round1(p: [f64; 3]) -> [f64; 3] {
    p.map(|v| (v * 10.0 + 0.5).floor() / 10.0)
}

fn snap(conn: &Connection, src: &Source, place: &Place, names: &[String]) -> Result<Snap> {
    Ok(match place {
        Place::Set(_) | Place::Scene(_) => {
            let mut out = BTreeMap::new();
            for n in names {
                if let Some(v) = read_set(conn, src, n)? {
                    out.insert(n.clone(), v);
                }
            }
            Snap::Sets(out)
        }
        Place::Box { world, bounds } => {
            let w: i64 = conn
                .query_row(
                    "SELECT f.sno FROM file f JOIN grp g ON g.id = f.grp WHERE g.name = 'World' AND f.name = ?1",
                    [world],
                    |r| r.get(0),
                )
                .optional()?
                .with_context(|| format!("no world {world} in this build"))?;
            let [x0, y0, x1, y1] = *bounds;
            let n =
                (((x1 - x0).max(y1 - y0) / map::TILE).ceil() as u32 + 1).clamp(1, map::MAX_TILES);
            let spec = AreaSpec::around(w, (x0 + x1) / 2.0, (y0 + y1) / 2.0, n);
            let shared = SharedPayloads::default();
            let mut assets = Assets::new(conn, src, None, &shared);
            let area = map::build_area(&mut assets, conn, &spec)?;
            let mut out: BTreeMap<String, Vec<_>> = BTreeMap::new();
            for p in area.points {
                if p.p[0] >= x0 && p.p[0] < x1 && p.p[1] >= y0 && p.p[1] < y1 {
                    out.entry(p.chain.clone()).or_default().push((
                        format!("{}:{}", p.group, p.name),
                        round1(p.p),
                        p.set,
                        p.nid,
                    ));
                }
            }
            Snap::Box(out)
        }
    })
}

fn count(s: &Snap) -> usize {
    match s {
        Snap::Sets(m) => m
            .values()
            .map(|v| v["tMarkerSet"].as_array().map_or(0, Vec::len))
            .sum(),
        Snap::Box(m) => m.values().map(Vec::len).sum(),
    }
}

fn kinds(s: &Snap) -> Vec<(String, usize)> {
    let mut c: HashMap<String, usize> = HashMap::new();
    match s {
        Snap::Sets(m) => {
            for v in m.values() {
                for (k, n) in markerdiff::marker_kinds(v) {
                    *c.entry(k).or_default() += n;
                }
            }
        }
        Snap::Box(m) => {
            for (name, ..) in m.values().flatten() {
                *c.entry(name.clone()).or_default() += 1;
            }
        }
    }
    let mut out: Vec<(String, usize)> = c.into_iter().collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    out.truncate(MAX_KINDS);
    out
}

fn marked(list: &[markerdiff::Placed], set: &Value) -> Vec<Marked> {
    list.iter()
        .flat_map(|p| {
            p.at.iter().map(|&at| Marked {
                name: p.name.clone(),
                at,
                nids: markerdiff::nids_at(set, &p.name, at),
            })
        })
        .take(MAX_MARKED)
        .collect()
}

fn set_step(name: &str, a: Option<&Value>, b: Option<&Value>) -> Option<SetStep> {
    let len = |v: Option<&Value>| v.map_or(0, |v| v["tMarkerSet"].as_array().map_or(0, Vec::len));
    let mut s = SetStep {
        set: name.to_string(),
        status: "same",
        markers_before: len(a),
        markers_after: len(b),
        added: Vec::new(),
        removed: Vec::new(),
        moved: 0,
        changed: 0,
        top: Vec::new(),
    };
    match (a, b) {
        (Some(a), Some(b)) => {
            let d: MarkerDiff = markerdiff::diff_marker_sets(a, b);
            if d.is_empty() && d.moved == 0 {
                return Some(s);
            }
            s.status = "changed";
            s.added = marked(&d.added, b);
            s.removed = marked(&d.removed, a);
            s.moved = d.moved;
            s.changed = d.changed.len();
            s.top = d.top;
        }
        (None, Some(_)) => s.status = "added",
        (Some(_), None) => s.status = "removed",
        (None, None) => return None,
    }
    Some(s)
}

/// A box: objects matched by name and position (0.5 m grid) within each prefab chain; one found again by
/// set and nID elsewhere has moved.
fn box_step(chain: &str, a: &[Obj], b: &[Obj]) -> SetStep {
    let key = |n: &str, p: [f64; 3]| {
        format!(
            "{n}@{},{},{}",
            (p[0] * 2.0).round(),
            (p[1] * 2.0).round(),
            (p[2] * 2.0).round()
        )
    };
    let mut left: HashMap<String, usize> = HashMap::new();
    for (n, p, ..) in b {
        *left.entry(key(n, *p)).or_default() += 1;
    }
    let mut removed = Vec::new();
    for x in a {
        match left.get_mut(&key(&x.0, x.1)) {
            Some(c) if *c > 0 => *c -= 1,
            _ => removed.push(x),
        }
    }
    let mut back: HashMap<String, usize> = HashMap::new();
    for (n, p, ..) in a {
        *back.entry(key(n, *p)).or_default() += 1;
    }
    let mut added = Vec::new();
    for x in b {
        match back.get_mut(&key(&x.0, x.1)) {
            Some(c) if *c > 0 => *c -= 1,
            _ => added.push(x),
        }
    }
    // moved: the same set + nID on both sides
    let mut moved = 0;
    let ids: HashMap<(i64, i64), usize> = added
        .iter()
        .enumerate()
        .map(|(i, x)| ((x.2, x.3), i))
        .collect();
    let mut gone_added = vec![false; added.len()];
    removed.retain(|x| match ids.get(&(x.2, x.3)) {
        Some(&i) if !gone_added[i] && added[i].0 == x.0 => {
            gone_added[i] = true;
            moved += 1;
            false
        }
        _ => true,
    });
    let added: Vec<_> = added
        .into_iter()
        .enumerate()
        .filter(|(i, _)| !gone_added[*i])
        .map(|(_, x)| x)
        .collect();
    let m = |x: &&Obj| Marked {
        name: x.0.clone(),
        at: x.1,
        nids: vec![x.3],
    };
    SetStep {
        set: chain.to_string(),
        status: if added.is_empty() && removed.is_empty() && moved == 0 {
            "same"
        } else {
            "changed"
        },
        markers_before: a.len(),
        markers_after: b.len(),
        added: added.iter().take(MAX_MARKED).map(m).collect(),
        removed: removed.iter().take(MAX_MARKED).map(m).collect(),
        moved,
        changed: 0,
        top: Vec::new(),
    }
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

fn summary(sets: &[SetStep]) -> String {
    let (mut added, mut removed, mut moved, mut changed, mut top) = (0, 0, 0, 0, 0);
    let (mut sets_added, mut sets_removed) = (0, 0);
    for s in sets {
        added += s.added.len();
        removed += s.removed.len();
        moved += s.moved;
        changed += s.changed;
        top += s.top.len();
        match s.status {
            "added" => sets_added += 1,
            "removed" => sets_removed += 1,
            _ => {}
        }
    }
    let mut parts = Vec::new();
    if sets_added > 0 {
        parts.push(plural(sets_added, "set added", "sets added"));
    }
    if sets_removed > 0 {
        parts.push(plural(sets_removed, "set removed", "sets removed"));
    }
    if added > 0 {
        parts.push(plural(added, "marker added", "markers added"));
    }
    if removed > 0 {
        parts.push(plural(removed, "marker removed", "markers removed"));
    }
    if moved > 0 {
        parts.push(format!("{moved} moved"));
    }
    if changed > 0 {
        parts.push(format!("{changed} changed"));
    }
    if top > 0 {
        parts.push(plural(top, "set field changed", "set fields changed"));
    }
    if parts.is_empty() {
        "no change".into()
    } else {
        parts.join(", ")
    }
}

pub fn history(builds_dir: &Path, place: &Place) -> Result<AreaHistory> {
    let t0 = Instant::now();
    let builds: Vec<BuildInfo> = history::ordered(registry::list(builds_dir));
    let mut names: Vec<String> = Vec::new();
    let mut opened: Vec<(BuildInfo, Option<(Connection, Source)>)> = Vec::new();
    for b in builds {
        let conn = schema::open_read(&registry::db_path(builds_dir, &b.id)).ok();
        let src = registry::source(builds_dir, &b);
        if let (Some(c), Place::Scene(scene)) = (&conn, place) {
            names.extend(set_names_of_scene(c, scene)?);
        }
        opened.push((b, conn.map(|c| (c, src))));
    }
    match place {
        Place::Set(n) => names.push(n.clone()),
        Place::Scene(_) => {
            names.sort();
            names.dedup();
        }
        Place::Box { .. } => {}
    }
    let title = match place {
        Place::Set(n) => format!("MarkerSet {n}"),
        Place::Scene(n) => format!("Scene {n} and its {} layer sets", names.len()),
        Place::Box { world, bounds } => format!(
            "{world}, x {:.0} to {:.0}, y {:.0} to {:.0}",
            bounds[0], bounds[2], bounds[1], bounds[3]
        ),
    };

    let mut states = Vec::new();
    let mut snaps: Vec<Option<Snap>> = Vec::new();
    for (b, open) in &opened {
        let (snap, error) = match open {
            Some((c, s)) => match snap(c, s, place, &names) {
                Ok(x) => (Some(x), None),
                Err(e) => (None, Some(format!("{e:#}"))),
            },
            None => (None, Some("the index can't be opened".into())),
        };
        let present = match &snap {
            Some(Snap::Sets(m)) => !m.is_empty(),
            Some(Snap::Box(m)) => !m.is_empty(),
            None => false,
        };
        states.push(BuildState {
            build: b.id.clone(),
            label: b.label.clone(),
            version: b.version.clone(),
            present,
            markers: snap.as_ref().map_or(0, count),
            kinds: snap.as_ref().map(kinds).unwrap_or_default(),
            error,
        });
        snaps.push(snap);
    }

    let mut steps = Vec::new();
    for i in 1..snaps.len() {
        let (a, b) = (&snaps[i - 1], &snaps[i]);
        let (pa, pb) = (states[i - 1].present, states[i].present);
        let mut sets = Vec::new();
        match (a, b) {
            (Some(Snap::Sets(x)), Some(Snap::Sets(y))) => {
                for n in &names {
                    if let Some(s) = set_step(n, x.get(n), y.get(n)) {
                        sets.push(s);
                    }
                }
            }
            (Some(Snap::Box(x)), Some(Snap::Box(y))) => {
                let empty = Vec::new();
                let mut chains: Vec<&String> = x.keys().chain(y.keys()).collect();
                chains.sort();
                chains.dedup();
                for c in chains {
                    sets.push(box_step(
                        c,
                        x.get(c).unwrap_or(&empty),
                        y.get(c).unwrap_or(&empty),
                    ));
                }
            }
            _ => {}
        }
        let status = match (pa, pb) {
            (false, false) => "absent",
            (false, true) => "appeared",
            (true, false) => "gone",
            _ if sets.iter().all(|s| s.status == "same") => "same",
            _ => "changed",
        };
        let summary = match status {
            "absent" => "not in either build".into(),
            "appeared" => format!(
                "first seen, with {}",
                plural(states[i].markers, "marker", "markers")
            ),
            "gone" => "no longer in this build".into(),
            _ => summary(&sets),
        };
        sets.retain(|s| s.status != "same");
        steps.push(AreaStep {
            from: states[i - 1].label.clone(),
            to: states[i].label.clone(),
            status,
            summary,
            sets,
        });
    }

    Ok(AreaHistory {
        title,
        sets: names,
        builds: states,
        steps,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    })
}
