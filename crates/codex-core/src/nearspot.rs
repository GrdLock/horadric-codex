//! Near this spot: everything placed within a radius of a point in a world (or a standalone scene), on every tile
//! layer and zone set including the ones the map starts with off, sorted by distance; and, when the spot is a
//! placed object, which way it faces and what lies along that line.
//!
//! Built on the area walk (`map::build_area` over the 3 × 3 tiles around the point, without the install: only
//! marker sets are read), so generated worlds, which have no tiles, aren't covered.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use anyhow::{Context, Result};
use rusqlite::Connection;
use serde::Serialize;

use crate::assets::{Assets, SharedPayloads};
use crate::entity::{self, Target};
use crate::geom::qrot;
use crate::map::{self, AreaSpec, Point};
use crate::placement::{GateSet, MarkerGates};
use crate::schema;
use crate::source::Source;

pub const DEFAULT_RADIUS: f64 = 15.0;
pub const MAX_RADIUS: f64 = 60.0;
/// How far off the facing line (degrees) something can be and still lie "along" it.
const LINE_DEGREES: f64 = 6.0;
/// How far along the line to look.
const LINE_METRES: f64 = 120.0;
const MAX_ALONG: usize = 25;
const MAX_ITEMS: usize = 400;

/// Where to look: a point in a world, or in a standalone scene; `anchor` names the object standing there
/// (MarkerSet + nID), whose facing is used.
#[derive(Debug, Clone)]
pub struct SpotQuery {
    pub world: Option<i64>,
    pub scene: Option<i64>,
    pub at: [f64; 3],
    pub radius: f64,
    pub anchor: Option<(i64, i64)>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearItem {
    pub target: Target,
    /// The MarkerSet holding the marker, and the marker's nID in it.
    pub marker_set: Target,
    pub nid: i64,
    pub p: [f64; 3],
    /// Distance across (x, y), metres.
    pub distance: f64,
    /// Height above (+) or below (−) the spot, metres.
    pub dz: f64,
    /// Which way it faces, degrees counter-clockwise from +x on the map.
    pub facing: f64,
    /// The tile layer or zone set, as the map's toggles name it.
    pub layer: String,
    /// Whether the map shows that layer when an area opens.
    pub layer_on: bool,
    /// The marker sets from the layer down to the one holding the marker.
    pub chain: String,
    /// Its gate conditions (visibility, gizmo, …) and the set's own enable condition.
    pub gates: Vec<(String, Target)>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlongItem {
    pub item: NearItem,
    /// In front of the object (true) or behind it.
    pub ahead: bool,
    /// Degrees between the facing line and the direction to it.
    pub off: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearSpot {
    pub world: Option<Target>,
    pub scene: Option<Target>,
    pub at: [f64; 3],
    pub radius: f64,
    pub area_title: String,
    /// The object standing on the spot, when the query named one.
    pub origin: Option<NearItem>,
    pub items: Vec<NearItem>,
    /// Items left out past [`MAX_ITEMS`].
    pub more: usize,
    /// What lies along the origin's facing line (both ways), closest to the line first.
    pub along: Vec<AlongItem>,
    pub elapsed_ms: u64,
}

/// Facing in degrees on the map (counter-clockwise from +x): the object's local +x turned by its rotation.
pub fn facing_of(q: [f64; 4]) -> f64 {
    let f = qrot(q, [1.0, 0.0, 0.0]);
    f[1].atan2(f[0]).to_degrees()
}

/// The smallest angle between two directions, in degrees (0–180).
fn angle_between(a: f64, b: f64) -> f64 {
    let d = (a - b).rem_euclid(360.0);
    d.min(360.0 - d)
}

type CacheKey = (String, Option<String>, String);
/// The last few areas walked (repeat clicks in one area are instant).
static AREAS: Mutex<Vec<(CacheKey, Arc<map::Area>)>> = Mutex::new(Vec::new());

fn area_for(conn: &Connection, src: &Source, spec: &AreaSpec) -> Result<Arc<map::Area>> {
    let key: CacheKey = (
        conn.path().unwrap_or_default().to_string(),
        schema::get_meta(conn, "indexed_at")?,
        serde_json::to_string(spec)?,
    );
    if let Some(hit) = AREAS
        .lock()
        .ok()
        .and_then(|c| c.iter().find(|(k, _)| *k == key).map(|(_, a)| a.clone()))
    {
        return Ok(hit);
    }
    let shared = SharedPayloads::default();
    let mut assets = Assets::new(conn, src, None, &shared);
    let area = Arc::new(map::build_area(&mut assets, conn, spec)?);
    if let Ok(mut c) = AREAS.lock() {
        c.insert(0, (key, area.clone()));
        c.truncate(4);
    }
    Ok(area)
}

/// Reads the gates of the listed markers, one set file at a time.
struct Gates<'a> {
    conn: &'a Connection,
    src: &'a Source,
    by_set: HashMap<i64, HashMap<i64, Vec<(String, Target)>>>,
}

impl Gates<'_> {
    fn load(&mut self, set: i64, nids: &[i64]) -> Result<()> {
        let Some(f) = entity::file_by_sno(self.conn, set)? else {
            self.by_set.insert(set, HashMap::new());
            return Ok(());
        };
        let text = String::from_utf8_lossy(&self.src.read(&f.relpath)?).into_owned();
        let gs = GateSet::parse(&text)?;
        let mut out = HashMap::new();
        for &nid in nids {
            if let Some(g) = gs.gates(self.conn, nid)? {
                out.insert(nid, flatten(g));
            }
        }
        self.by_set.insert(set, out);
        Ok(())
    }
}

fn flatten(g: MarkerGates) -> Vec<(String, Target)> {
    let mut out = g.conditions;
    if let Some(c) = g.set_condition {
        out.push(("layer".to_string(), c));
    }
    out
}

pub fn near(conn: &Connection, src: &Source, q: &SpotQuery) -> Result<NearSpot> {
    let t0 = Instant::now();
    let radius = q.radius.clamp(1.0, MAX_RADIUS);
    let spec = match (q.scene, q.world) {
        (Some(scene), _) => AreaSpec::Scene { scene },
        (None, Some(world)) => AreaSpec::around(world, q.at[0], q.at[1], 3),
        _ => anyhow::bail!("give a world or a scene"),
    };
    let area = area_for(conn, src, &spec)?;
    let on: HashMap<&str, bool> = area.tags.iter().map(|t| (t.key.as_str(), t.on)).collect();
    let labels: HashMap<&str, &str> = area
        .tags
        .iter()
        .map(|t| (t.key.as_str(), t.label.as_str()))
        .collect();

    // the object on the spot: the anchor's marker nearest to the point
    let dist = |p: &Point, at: &[f64; 3]| (p.p[0] - at[0]).hypot(p.p[1] - at[1]);
    let origin: Option<&Point> = q.anchor.and_then(|(set, nid)| {
        area.points
            .iter()
            .filter(|p| p.set == set && p.nid == nid)
            .min_by(|a, b| dist(a, &q.at).total_cmp(&dist(b, &q.at)))
    });
    let at = origin.map_or(q.at, |o| o.p);
    let is_origin =
        |p: &Point| origin.is_some_and(|o| o.set == p.set && o.nid == p.nid && o.p == p.p);

    let mut near: Vec<(f64, &Point)> = area
        .points
        .iter()
        .filter(|p| !is_origin(p))
        .map(|p| (dist(p, &at), p))
        .filter(|(d, _)| *d <= radius)
        .collect();
    near.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.name.cmp(&b.1.name)));
    let more = near.len().saturating_sub(MAX_ITEMS);
    near.truncate(MAX_ITEMS);

    let facing = origin.map(|o| facing_of(o.q));
    let mut along: Vec<(f64, bool, f64, &Point)> = Vec::new();
    if let Some(f) = facing {
        for p in &area.points {
            let d = dist(p, &at);
            if is_origin(p) || d < 1.0 || d > LINE_METRES {
                continue;
            }
            let dir = (p.p[1] - at[1]).atan2(p.p[0] - at[0]).to_degrees();
            let off = angle_between(dir, f);
            let (ahead, off) = if off <= 90.0 {
                (true, off)
            } else {
                (false, 180.0 - off)
            };
            if off <= LINE_DEGREES {
                along.push((off, ahead, d, p));
            }
        }
        along.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.2.total_cmp(&b.2)));
        along.truncate(MAX_ALONG);
    }

    // gates, one set file at a time
    let mut wanted: BTreeMap<i64, Vec<i64>> = BTreeMap::new();
    for p in near
        .iter()
        .map(|(_, p)| *p)
        .chain(along.iter().map(|a| a.3))
        .chain(origin)
    {
        wanted.entry(p.set).or_default().push(p.nid);
    }
    let mut gates = Gates {
        conn,
        src,
        by_set: HashMap::new(),
    };
    for (set, nids) in &wanted {
        if let Err(e) = gates.load(*set, nids) {
            log::warn!(target: "places", "couldn't read the gates of MarkerSet {set}: {e:#}");
        }
    }

    let mut targets: HashMap<i64, Target> = HashMap::new();
    let mut target = |sno: i64, name: &str, group: &str| -> Result<Target> {
        if let Some(t) = targets.get(&sno) {
            return Ok(t.clone());
        }
        let t = entity::target_of(conn, sno)?.unwrap_or(Target {
            sno: Some(sno),
            group: Some(group.to_string()),
            name: Some(name.to_string()),
            display: None,
            status: "missing",
        });
        targets.insert(sno, t.clone());
        Ok(t)
    };
    let mut item = |p: &Point| -> Result<NearItem> {
        Ok(NearItem {
            target: target(p.sno, &p.name, p.group)?,
            marker_set: target(p.set, "", "MarkerSet")?,
            nid: p.nid,
            p: p.p,
            distance: dist(p, &at),
            dz: p.p[2] - at[2],
            facing: facing_of(p.q),
            layer: labels
                .get(p.tag.as_str())
                .map_or_else(|| p.tag.clone(), |l| l.to_string()),
            layer_on: on.get(p.tag.as_str()).copied().unwrap_or(false),
            chain: p.chain.clone(),
            gates: gates
                .by_set
                .get(&p.set)
                .and_then(|m| m.get(&p.nid))
                .cloned()
                .unwrap_or_default(),
        })
    };
    let origin_item = origin.map(&mut item).transpose()?;
    let items = near
        .iter()
        .map(|(_, p)| item(p))
        .collect::<Result<Vec<_>>>()?;
    let along = along
        .iter()
        .map(|(off, ahead, _, p)| {
            Ok(AlongItem {
                item: item(p)?,
                ahead: *ahead,
                off: *off,
            })
        })
        .collect::<Result<Vec<_>>>()?;

    Ok(NearSpot {
        world: q
            .world
            .map(|w| entity::target_of(conn, w))
            .transpose()?
            .flatten(),
        scene: q
            .scene
            .map(|s| entity::target_of(conn, s))
            .transpose()?
            .flatten(),
        at,
        radius,
        area_title: area.title.clone(),
        origin: origin_item,
        items,
        more,
        along,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    })
}

/// The world position of marker `nid` of a MarkerSet authored in world coordinates (a zone set), for
/// "What's near this?" from a placement row.
pub fn marker_spot(conn: &Connection, src: &Source, set: i64, nid: i64) -> Result<(i64, [f64; 3])> {
    let world = crate::placement::world_of_set(conn, set)?.context(
        "this marker set isn't placed in world coordinates, so it has no single spot on a map",
    )?;
    let f = entity::file_by_sno(conn, set)?.context("the marker set isn't in this export")?;
    let doc: serde_json::Value = serde_json::from_slice(&src.read(&f.relpath)?)?;
    let m = doc
        .get("tMarkerSet")
        .and_then(|l| l.as_array())
        .and_then(|l| {
            l.iter()
                .find(|m| m.get("nID").and_then(|v| v.as_i64()).unwrap_or(0) == nid)
        })
        .with_context(|| format!("marker #{nid} isn't in this set"))?;
    let wp = m
        .pointer("/transform/wp")
        .context("the marker has no position")?;
    let c = |k: &str| wp.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
    Ok((world, [c("x"), c("y"), c("z")]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn facing_and_angles() {
        assert!((facing_of([0.0, 0.0, 0.0, 1.0])).abs() < 1e-9);
        let half = std::f64::consts::FRAC_PI_4;
        // 90° about z turns +x to +y
        assert!((facing_of([0.0, 0.0, half.sin(), half.cos()]) - 90.0).abs() < 1e-9);
        assert!((angle_between(170.0, -170.0) - 20.0).abs() < 1e-9);
        assert!((angle_between(10.0, 350.0) - 20.0).abs() < 1e-9);
    }
}
