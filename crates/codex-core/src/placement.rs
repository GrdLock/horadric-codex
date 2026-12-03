//! Where a file is placed: markers in MarkerSets that name it (positions read from the MarkerSet files on
//! demand) and entries of `Global/global_markers` (world positions). Nothing here is stored in the index;
//! the files are read when asked for.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use anyhow::{Context, Result};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::doc::Link;
use crate::entity::{RefKind, Target, target_of};
use crate::search::{BRIEF_COLS, FileBrief, brief};
use crate::source::{Source, Stamp};

/// Field path of a marker's placed file inside a MarkerSet.
pub const MARKER_PATH: &str = ".tMarkerSet[].snoname";
/// Subzones list the MarkerSets that are authored in world coordinates under this path.
const WORLD_SET_PATH: &str = ".arWorldMarkerSets[].snoMarkerSet";
/// ... next to the world each set belongs to.
const WORLD_SET_WORLD_PATH: &str = ".arWorldMarkerSets[].snoWorld";
/// Global markers listed per call; a world can have thousands.
pub const MAX_GLOBAL: usize = 500;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct Vec3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

/// One marker in a MarkerSet that places the file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkerPlacement {
    pub nid: i64,
    /// `dwHash`, the marker's name hash (global markers refer to markers by it).
    pub hash: u32,
    /// Type of the marker's data, e.g. `MarkerActorData`.
    pub kind: Option<String>,
    pub pos: Vec3,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetPlacements {
    pub marker_set: FileBrief,
    /// True when a Subzone lists this set as authored in world coordinates; otherwise positions are local
    /// to the set's tile or prefab.
    pub world_coords: bool,
    /// The world those coordinates are in, when the Subzones listing the set name a single world.
    pub world: Option<i64>,
    pub markers: Vec<MarkerPlacement>,
    pub error: Option<String>,
}

/// An entry of `global_markers` that involves the file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalPlacement {
    /// Position in `arGlobalMarkerActors`.
    pub index: usize,
    /// How the file takes part: actor, markerSet, world, levelArea, condition.
    pub roles: Vec<&'static str>,
    pub actor: Option<Target>,
    pub marker_set: Option<Target>,
    pub world: Option<Target>,
    pub level_area: Option<Target>,
    pub condition: Option<Target>,
    pub pos: Option<Vec3>,
    /// Data type without the `GlobalMarkerActor` prefix and `Data` suffix: Portal, PortalDest, Waypoint…
    pub data: Option<String>,
    /// Where a portal leads.
    pub dest_world: Option<Target>,
    /// Conditions on the marker besides the campaign one: role (visibility / gizmo) and the Condition file.
    pub conditions: Vec<(&'static str, Target)>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Placements {
    pub sets_total: i64,
    pub sets_offset: i64,
    pub sets: Vec<SetPlacements>,
    pub global_total: usize,
    pub global: Vec<GlobalPlacement>,
    /// Set when `global_markers` couldn't be read (not in this build, or unreadable).
    pub global_note: Option<String>,
    pub elapsed_ms: f64,
}

// --- Reading the export files (only the fields needed; serde skips the rest). ---

#[derive(Deserialize)]
struct SnoField {
    #[serde(rename = "__raw__")]
    raw: Option<i64>,
}

#[derive(Deserialize)]
struct Transform {
    wp: Option<Vec3>,
}

#[derive(Deserialize)]
struct TypeOnly {
    #[serde(rename = "__type__")]
    ty: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum OneOrMany<T> {
    Many(Vec<T>),
    One(T),
}

impl<T> OneOrMany<T> {
    fn first(&self) -> Option<&T> {
        match self {
            OneOrMany::Many(v) => v.first(),
            OneOrMany::One(t) => Some(t),
        }
    }
}

impl OneOrMany<TypeOnly> {
    fn first_type(&self) -> Option<&str> {
        self.first().and_then(|t| t.ty.as_deref())
    }
}

#[derive(Deserialize)]
struct GbidField {
    #[serde(rename = "__raw__")]
    raw: Option<i64>,
    group: Option<i64>,
    name: Option<String>,
}

/// `ptData` of a global marker: portal, arrival point (PortalDest), waypoint, hidden cache…
#[derive(Deserialize)]
struct RawGlobalData {
    #[serde(rename = "__type__")]
    ty: Option<String>,
    #[serde(rename = "snoSpecifiedWorld")]
    world: Option<SnoField>,
    #[serde(rename = "dwEntranceNameToFind")]
    entrance_to_find: Option<i64>,
    #[serde(rename = "dwEntranceName")]
    entrance_name: Option<i64>,
    #[serde(rename = "snoPortalDestSubzone")]
    dest_subzone: Option<SnoField>,
    #[serde(rename = "snoPortalDestLevelArea")]
    dest_level_area: Option<SnoField>,
    #[serde(rename = "snoPhasingVisibilityCondition")]
    phasing_condition: Option<SnoField>,
    #[serde(rename = "snoGizmoCondition")]
    gizmo_condition: Option<SnoField>,
    #[serde(rename = "snoPortalDestObjectiveQuest")]
    objective_quest: Option<SnoField>,
    #[serde(rename = "snoVisibilityCondition")]
    visibility_condition: Option<SnoField>,
    #[serde(rename = "gbidDungeonArchetype")]
    archetype: Option<GbidField>,
}

#[derive(Deserialize)]
struct RawMarker {
    #[serde(rename = "dwHash", default)]
    hash: u32,
    #[serde(rename = "nID", default)]
    nid: i64,
    transform: Option<Transform>,
    snoname: Option<SnoField>,
    #[serde(rename = "ptBase", default)]
    base: Option<OneOrMany<TypeOnly>>,
}

#[derive(Deserialize)]
struct RawSet {
    #[serde(rename = "tMarkerSet", default)]
    markers: Vec<RawMarker>,
}

#[derive(Deserialize)]
struct RawGlobalMarker {
    #[serde(rename = "snoMarkerSet")]
    marker_set: Option<SnoField>,
    #[serde(rename = "snoActor")]
    actor: Option<SnoField>,
    #[serde(rename = "snoWorld")]
    world: Option<SnoField>,
    #[serde(rename = "snoLevelArea")]
    level_area: Option<SnoField>,
    #[serde(rename = "snoCampaignEnableCondition")]
    condition: Option<SnoField>,
    #[serde(rename = "tWorldTransform")]
    transform: Option<Transform>,
    #[serde(rename = "ptData", default)]
    data: Option<OneOrMany<RawGlobalData>>,
}

#[derive(Deserialize)]
struct RawGlobalContent {
    #[serde(rename = "arGlobalMarkerActors", default)]
    actors: Vec<RawGlobalMarker>,
}

#[derive(Deserialize)]
struct RawGlobal {
    #[serde(rename = "ptContent", default)]
    content: Vec<RawGlobalContent>,
}

fn sno(f: &Option<SnoField>) -> Option<i64> {
    f.as_ref().and_then(|s| s.raw).filter(|&v| v > 0)
}

/// Where a portal leads and what gates it.
#[derive(Debug, Clone)]
pub struct PortalInfo {
    pub world: Option<i64>,
    /// `dwEntranceNameToFind`: the arrival point it looks for (None: the world's default start).
    pub entrance: Option<u32>,
    pub dest_subzone: Option<i64>,
    pub dest_level_area: Option<i64>,
    pub visibility_condition: Option<i64>,
    pub gizmo_condition: Option<i64>,
    pub objective_quest: Option<i64>,
    pub archetype: Option<Link>,
}

/// A global marker with its references as plain SNO ids.
#[derive(Debug, Clone)]
pub struct GlobalMarker {
    pub marker_set: Option<i64>,
    pub actor: Option<i64>,
    pub world: Option<i64>,
    pub level_area: Option<i64>,
    /// `snoCampaignEnableCondition`.
    pub condition: Option<i64>,
    pub pos: Option<Vec3>,
    pub data: Option<String>,
    pub portal: Option<PortalInfo>,
    /// `dwEntranceName` of an arrival point or waypoint.
    pub entrance_name: Option<u32>,
    /// `snoVisibilityCondition` of map-icon markers.
    pub visibility_condition: Option<i64>,
}

impl GlobalMarker {
    fn roles(&self, sno: i64) -> Vec<&'static str> {
        let mut roles = Vec::new();
        for (value, role) in [
            (self.actor, "actor"),
            (self.marker_set, "markerSet"),
            (self.world, "world"),
            (self.level_area, "levelArea"),
            (self.condition, "condition"),
            (self.portal.as_ref().and_then(|p| p.world), "destWorld"),
        ] {
            if value == Some(sno) && !roles.contains(&role) {
                roles.push(role);
            }
        }
        let gated = [
            self.visibility_condition,
            self.portal.as_ref().and_then(|p| p.visibility_condition),
            self.portal.as_ref().and_then(|p| p.gizmo_condition),
        ];
        if gated.contains(&Some(sno)) && !roles.contains(&"condition") {
            roles.push("condition");
        }
        roles
    }

    /// Conditions besides the campaign one, by role.
    pub fn extra_conditions(&self) -> Vec<(&'static str, i64)> {
        let mut out = Vec::new();
        let portal = self.portal.as_ref();
        for (role, c) in [
            ("visibility", self.visibility_condition),
            ("visibility", portal.and_then(|p| p.visibility_condition)),
            ("gizmo", portal.and_then(|p| p.gizmo_condition)),
        ] {
            if let Some(c) = c {
                out.push((role, c));
            }
        }
        out
    }
}

/// `dwEntranceName*` values; all bits set means none.
fn entrance(v: Option<i64>) -> Option<u32> {
    v.and_then(|v| u32::try_from(v).ok())
        .filter(|&v| v != u32::MAX)
}

fn archetype_link(g: &GbidField) -> Option<Link> {
    let gbid = g.raw.filter(|&v| v != 0 && v != -1 && v != 0xFFFF_FFFF)?;
    Some(Link {
        kind: RefKind::Gbid,
        sno: None,
        group: None,
        name: g.name.clone(),
        display: None,
        status: None,
        value: Some(gbid),
        gb_type: g.group,
        detail: None,
        marker: None,
    })
}

fn global_marker(m: RawGlobalMarker) -> GlobalMarker {
    let data = m.data.as_ref().and_then(|d| d.first());
    let ty = data.and_then(|d| d.ty.as_deref());
    let portal = data
        .filter(|_| ty == Some("GlobalMarkerActorPortalData"))
        .map(|d| PortalInfo {
            world: sno(&d.world),
            entrance: entrance(d.entrance_to_find),
            dest_subzone: sno(&d.dest_subzone),
            dest_level_area: sno(&d.dest_level_area),
            visibility_condition: sno(&d.phasing_condition),
            gizmo_condition: sno(&d.gizmo_condition),
            objective_quest: sno(&d.objective_quest),
            archetype: d.archetype.as_ref().and_then(archetype_link),
        });
    GlobalMarker {
        marker_set: sno(&m.marker_set),
        actor: sno(&m.actor),
        world: sno(&m.world),
        level_area: sno(&m.level_area),
        condition: sno(&m.condition),
        pos: m.transform.and_then(|t| t.wp),
        data: ty.map(data_name),
        portal,
        entrance_name: data.and_then(|d| entrance(d.entrance_name)),
        visibility_condition: data.and_then(|d| sno(&d.visibility_condition)),
    }
}

fn data_name(ty: &str) -> String {
    let t = ty.strip_prefix("GlobalMarkerActor").unwrap_or(ty);
    t.strip_suffix("Data").unwrap_or(t).to_string()
}

/// Parses `global_markers` text.
pub fn parse_global_markers(bytes: &[u8]) -> Result<Vec<GlobalMarker>> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let raw: RawGlobal = serde_json::from_slice(bytes).context("reading global_markers")?;
    Ok(raw
        .content
        .into_iter()
        .flat_map(|c| c.actors)
        .map(global_marker)
        .collect())
}

/// Markers of one MarkerSet's text that place `sno`.
pub fn markers_placing(bytes: &[u8], sno_id: i64) -> Result<Vec<MarkerPlacement>> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let raw: RawSet = serde_json::from_slice(bytes).context("reading the MarkerSet")?;
    Ok(raw
        .markers
        .into_iter()
        .filter(|m| sno(&m.snoname) == Some(sno_id))
        .map(|m| MarkerPlacement {
            nid: m.nid,
            hash: m.hash,
            kind: m
                .base
                .as_ref()
                .and_then(|b| b.first_type())
                .map(str::to_string),
            pos: m.transform.and_then(|t| t.wp).unwrap_or(Vec3 {
                x: 0.0,
                y: 0.0,
                z: 0.0,
            }),
        })
        .collect())
}

/// nID → what the marker places (`snoname`), for the top-level markers of one MarkerSet.
pub type MarkerTargets = HashMap<i64, Option<i64>>;

/// Parses a MarkerSet's text into its nID → placed SNO map.
pub fn parse_marker_targets(bytes: &[u8]) -> Result<MarkerTargets> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let raw: RawSet = serde_json::from_slice(bytes).context("reading the MarkerSet")?;
    Ok(raw
        .markers
        .into_iter()
        .map(|m| (m.nid, sno(&m.snoname)))
        .collect())
}

/// MarkerSets already read for marker handles, by path (checked against size and timestamp).
type TargetSlot = HashMap<PathBuf, (Stamp, Arc<MarkerTargets>)>;
static MARKER_TARGETS: Mutex<Option<TargetSlot>> = Mutex::new(None);
/// Sets kept before the cache starts over.
const MARKER_TARGET_SETS: usize = 512;

/// The nID → placed SNO map of the MarkerSet at `rel` (cached per path and timestamp).
pub fn marker_targets(src: &Source, rel: &str) -> Result<Arc<MarkerTargets>> {
    let path = src.path(rel)?;
    let stamp = src.stamp(rel)?;
    if let Some(stamp) = stamp {
        let slot = MARKER_TARGETS.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((st, map)) = slot.as_ref().and_then(|m| m.get(&path))
            && *st == stamp
        {
            return Ok(map.clone());
        }
    }
    let map = Arc::new(parse_marker_targets(&src.read(rel)?)?);
    if let Some(stamp) = stamp {
        let mut slot = MARKER_TARGETS.lock().unwrap_or_else(|e| e.into_inner());
        let m = slot.get_or_insert_with(HashMap::new);
        if m.len() >= MARKER_TARGET_SETS {
            m.clear();
        }
        m.insert(path, (stamp, map.clone()));
    }
    Ok(map)
}

/// Fills `link.marker` of a marker handle with what that marker places (an actor, a prefab set…).
/// Sets that can't be read are left alone.
pub fn describe_marker(conn: &Connection, src: &Source, link: &mut Link) -> Result<()> {
    let (RefKind::Marker, Some(set), Some(nid)) = (link.kind, link.sno, link.value) else {
        return Ok(());
    };
    let rel: Option<String> = conn
        .prepare_cached("SELECT relpath FROM file WHERE sno = ?1 LIMIT 1")?
        .query_row([set], |r| r.get(0))
        .optional()?;
    let Some(rel) = rel else { return Ok(()) };
    let targets = match marker_targets(src, &rel) {
        Ok(t) => t,
        Err(e) => {
            log::warn!(target: "places", "can't read MarkerSet {set} for marker #{nid}: {e:#}");
            return Ok(());
        }
    };
    if let Some(Some(placed)) = targets.get(&nid) {
        link.marker = target_of(conn, *placed)?.map(Box::new);
    }
    Ok(())
}

/// [`describe_marker`] for the marker references of a file's outgoing list.
pub fn describe_out(
    conn: &Connection,
    src: &Source,
    refs: &mut [crate::entity::OutRef],
) -> Result<()> {
    for r in refs.iter_mut().filter(|r| r.kind == RefKind::Marker) {
        let mut link = Link {
            kind: RefKind::Marker,
            sno: r.target.sno,
            group: None,
            name: None,
            display: None,
            status: None,
            value: r.value,
            gb_type: None,
            detail: None,
            marker: None,
        };
        describe_marker(conn, src, &mut link)?;
        r.marker = link.marker;
    }
    Ok(())
}

/// [`describe_marker`] for every marker handle in a page of JSON nodes (recursively).
pub fn describe_markers(
    conn: &Connection,
    src: &Source,
    nodes: &mut [crate::doc::Node],
) -> Result<()> {
    for node in nodes {
        if let Some(link) = node.link.as_mut() {
            describe_marker(conn, src, link)?;
        }
        if let Some(children) = node.children.as_mut() {
            describe_markers(conn, src, children)?;
        }
    }
    Ok(())
}

/// A parsed `global_markers` with the path, size and timestamp it was read from.
type GlobalSlot = Option<(PathBuf, Stamp, Arc<Vec<GlobalMarker>>)>;

/// Keeps the parsed `global_markers` of the most recently used build (it is ~10 MB of text).
#[derive(Default)]
pub struct PlacementCache {
    global: Mutex<GlobalSlot>,
}

impl PlacementCache {
    pub fn new() -> PlacementCache {
        PlacementCache::default()
    }

    fn global_markers(&self, src: &Source, rel: &str) -> Result<Arc<Vec<GlobalMarker>>> {
        let path = src.path(rel)?;
        let stamp = src
            .stamp(rel)?
            .with_context(|| format!("reading {}: the file isn't there", path.display()))?;
        let mut slot = self.global.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((p, st, list)) = slot.as_ref()
            && *p == path
            && *st == stamp
        {
            return Ok(list.clone());
        }
        let started = std::time::Instant::now();
        log::info!(target: "places", "reading global_markers ({})", crate::util::bytes(stamp.size));
        let list = Arc::new(parse_global_markers(&src.read(rel)?)?);
        log::info!(
            target: "places",
            "{} global markers ready in {}",
            crate::util::count(list.len() as u64),
            crate::util::elapsed(started.elapsed())
        );
        *slot = Some((path, stamp, list.clone()));
        Ok(list)
    }
}

/// The build's parsed `global_markers` (cached); None when the build has no such file.
pub fn global_markers_of(
    conn: &Connection,
    src: &Source,
    cache: &PlacementCache,
) -> Result<Option<Arc<Vec<GlobalMarker>>>> {
    let rel: Option<String> = conn
        .query_row(
            "SELECT f.relpath FROM file f JOIN grp g ON g.id = f.grp
             WHERE g.name = 'Global' AND f.name = 'global_markers' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?;
    match rel {
        None => Ok(None),
        Some(rel) => Ok(Some(cache.global_markers(src, &rel)?)),
    }
}

/// True when a Subzone lists the MarkerSet as authored in world coordinates.
pub fn is_world_set(conn: &Connection, marker_set: i64) -> Result<bool> {
    let Some(p) = path_id(conn, WORLD_SET_PATH)? else {
        return Ok(false);
    };
    Ok(conn
        .prepare_cached("SELECT 1 FROM sno_ref WHERE dst = ?1 AND path = ?2 LIMIT 1")?
        .exists(params![marker_set, p])?)
}

/// The world of a world-coordinate MarkerSet: the worlds named next to it by the Subzones that list it,
/// when that is exactly one (a Subzone lists sets of one world, but its entries aren't paired in the index).
pub fn world_of_set(conn: &Connection, marker_set: i64) -> Result<Option<i64>> {
    let (Some(set_path), Some(world_path)) = (
        path_id(conn, WORLD_SET_PATH)?,
        path_id(conn, WORLD_SET_WORLD_PATH)?,
    ) else {
        return Ok(None);
    };
    let worlds: Vec<i64> = conn
        .prepare_cached(
            "SELECT DISTINCT w.dst FROM sno_ref s JOIN sno_ref w ON w.src = s.src AND w.path = ?3
             WHERE s.dst = ?1 AND s.path = ?2 LIMIT 2",
        )?
        .query_map(params![marker_set, set_path, world_path], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(match worlds[..] {
        [w] => Some(w),
        _ => None,
    })
}

fn path_id(conn: &Connection, path: &str) -> Result<Option<i64>> {
    Ok(conn
        .prepare_cached("SELECT id FROM path WHERE path = ?1")?
        .query_row([path], |r| r.get(0))
        .optional()?)
}

/// Placements of `sno`: a page of the MarkerSets that place it (with their markers) and every
/// `global_markers` entry that involves it (up to [`MAX_GLOBAL`]).
pub fn placements(
    conn: &Connection,
    src: &Source,
    cache: &PlacementCache,
    sno_id: i64,
    offset: i64,
    limit: i64,
) -> Result<Placements> {
    let t0 = Instant::now();
    let mut out = Placements {
        sets_total: 0,
        sets_offset: offset,
        sets: Vec::new(),
        global_total: 0,
        global: Vec::new(),
        global_note: None,
        elapsed_ms: 0.0,
    };

    if let Some(marker_path) = path_id(conn, MARKER_PATH)? {
        out.sets_total = conn.query_row(
            "SELECT count(DISTINCT src) FROM sno_ref WHERE dst = ?1 AND path = ?2",
            params![sno_id, marker_path],
            |r| r.get(0),
        )?;
        let mut stmt = conn.prepare_cached(&format!(
            "SELECT {BRIEF_COLS}, f.relpath FROM (SELECT DISTINCT src FROM sno_ref WHERE dst = ?1 AND path = ?2) s
             JOIN file f ON f.id = s.src JOIN grp g ON g.id = f.grp
             ORDER BY f.name COLLATE NOCASE, f.id LIMIT ?3 OFFSET ?4"
        ))?;
        let rows = stmt
            .query_map(params![sno_id, marker_path, limit, offset], |r| {
                Ok((brief(r, 0)?, r.get::<_, String>(5)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (set, relpath) in rows {
            let world_coords = is_world_set(conn, set.sno)?;
            let read = src
                .read(&relpath)
                .and_then(|bytes| markers_placing(&bytes, sno_id));
            let (markers, error) = match read {
                Ok(m) => (m, None),
                Err(e) => (Vec::new(), Some(format!("{e:#}"))),
            };
            let world = if world_coords {
                world_of_set(conn, set.sno)?
            } else {
                None
            };
            out.sets.push(SetPlacements {
                marker_set: set,
                world_coords,
                world,
                markers,
                error,
            });
        }
    }

    match global_markers_of(conn, src, cache) {
        Ok(None) => out.global_note = Some("This build has no global_markers file.".into()),
        Err(e) => out.global_note = Some(format!("Couldn't read global_markers: {e:#}")),
        Ok(Some(list)) => {
            let mut targets: HashMap<i64, Option<Target>> = HashMap::new();
            let mut target = |id: Option<i64>| -> Result<Option<Target>> {
                let Some(id) = id else { return Ok(None) };
                if let Some(t) = targets.get(&id) {
                    return Ok(t.clone());
                }
                let t = target_of(conn, id)?;
                targets.insert(id, t.clone());
                Ok(t)
            };
            for (index, m) in list.iter().enumerate() {
                let roles = m.roles(sno_id);
                if roles.is_empty() {
                    continue;
                }
                out.global_total += 1;
                if out.global.len() >= MAX_GLOBAL {
                    continue;
                }
                out.global.push(GlobalPlacement {
                    index,
                    roles,
                    actor: target(m.actor)?,
                    marker_set: target(m.marker_set)?,
                    world: target(m.world)?,
                    level_area: target(m.level_area)?,
                    condition: target(m.condition)?,
                    pos: m.pos,
                    data: m.data.clone(),
                    dest_world: target(m.portal.as_ref().and_then(|p| p.world))?,
                    conditions: m
                        .extra_conditions()
                        .into_iter()
                        .map(|(role, c)| Ok(target(Some(c))?.map(|t| (role, t))))
                        .collect::<Result<Vec<_>>>()?
                        .into_iter()
                        .flatten()
                        .collect(),
                });
            }
        }
    }
    out.elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Invented text in the export's shape (__synthetic__).
    const SET: &str = r#"{"__fileName__": "__synthetic__", "tMarkerSet": [
      {"dwHash": 11, "nID": 1, "transform": {"q": {"x": 0, "y": 0, "z": 0, "w": 1}, "wp": {"x": 1.5, "y": -2, "z": 0}},
       "snoname": {"__raw__": 9006, "__type__": "DT_SNO_NAME"}, "ptBase": [{"__type__": "MarkerActorData", "x": [1, 2]}]},
      {"dwHash": 12, "nID": 2, "transform": {"wp": {"x": 3, "y": 4, "z": 5}}, "snoname": {"__raw__": 9007}, "ptBase": []},
      {"dwHash": 13, "nID": 3, "transform": {"wp": {"x": 6, "y": 7, "z": 8}}, "snoname": null}
    ]}"#;

    const GLOBAL: &str = r#"{"__fileName__": "__synthetic__", "ptContent": [{"arGlobalMarkerActors": [
      {"snoMarkerSet": {"__raw__": 9100}, "snoActor": {"__raw__": 9006}, "snoWorld": {"__raw__": 9200},
       "tWorldTransform": {"wp": {"x": 10, "y": 20, "z": 30}}, "snoCampaignEnableCondition": null,
       "snoLevelArea": {"__raw__": 9300}, "ptData": [{"__type__": "GlobalMarkerActorPortalData",
         "snoSpecifiedWorld": {"__raw__": 9400}, "dwEntranceNameToFind": 4294967295,
         "snoPhasingVisibilityCondition": {"__raw__": 9500}, "snoGizmoCondition": null,
         "gbidDungeonArchetype": {"__raw__": 77, "__type__": "DT_GBID", "group": 90, "name": "SynthArchetype"}}]},
      {"snoMarkerSet": null, "snoActor": {"__raw__": 9007}, "snoWorld": {"__raw__": 9200},
       "tWorldTransform": {"wp": {"x": 1, "y": 2, "z": 3}}, "snoCampaignEnableCondition": {"__raw__": 9006},
       "ptData": []},
      {"snoActor": {"__raw__": 9008}, "snoWorld": {"__raw__": 9400}, "tWorldTransform": {"wp": {"x": 0, "y": 0, "z": 0}},
       "ptData": [{"__type__": "GlobalMarkerActorPortalDestData", "dwEntranceName": 5150}]}
    ]}]}"#;

    #[test]
    fn markers_in_a_set() {
        let m = markers_placing(SET.as_bytes(), 9006).unwrap();
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].nid, 1);
        assert_eq!(m[0].hash, 11);
        assert_eq!(m[0].kind.as_deref(), Some("MarkerActorData"));
        assert_eq!(
            m[0].pos,
            Vec3 {
                x: 1.5,
                y: -2.0,
                z: 0.0
            }
        );
        assert!(markers_placing(SET.as_bytes(), 1).unwrap().is_empty());
        let targets = parse_marker_targets(SET.as_bytes()).unwrap();
        assert_eq!(targets.get(&2), Some(&Some(9007)));
        assert_eq!(targets.get(&3), Some(&None));
        assert_eq!(targets.get(&9), None);
    }

    #[test]
    fn global_markers_and_roles() {
        let g = parse_global_markers(GLOBAL.as_bytes()).unwrap();
        assert_eq!(g.len(), 3);
        let portal = g[0].portal.as_ref().unwrap();
        assert_eq!(portal.world, Some(9400));
        assert_eq!(portal.entrance, None);
        assert_eq!(portal.archetype.as_ref().unwrap().value, Some(77));
        assert_eq!(g[0].extra_conditions(), vec![("visibility", 9500)]);
        assert_eq!(g[0].roles(9400), vec!["destWorld"]);
        assert_eq!(g[0].roles(9500), vec!["condition"]);
        assert_eq!(g[2].data.as_deref(), Some("PortalDest"));
        assert_eq!(g[2].entrance_name, Some(5150));
        assert!(g[2].portal.is_none());
        assert_eq!(g[0].data.as_deref(), Some("Portal"));
        assert_eq!(
            g[0].pos,
            Some(Vec3 {
                x: 10.0,
                y: 20.0,
                z: 30.0
            })
        );
        assert_eq!(g[1].data, None);
        assert_eq!(g[0].roles(9006), vec!["actor"]);
        assert_eq!(g[1].roles(9006), vec!["condition"]);
        assert_eq!(g[0].roles(9200), vec!["world"]);
        assert!(g[1].roles(9100).is_empty());
    }
}
