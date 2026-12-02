//! Where a file is placed: markers in MarkerSets that name it (positions read from the MarkerSet files on
//! demand) and entries of `Global/global_markers` (world positions). Nothing here is stored in the index;
//! the files are read when asked for.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime};

use anyhow::{Context, Result};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::entity::{Target, target_of};
use crate::search::{BRIEF_COLS, FileBrief, brief};

/// Field path of a marker's placed file inside a MarkerSet.
pub const MARKER_PATH: &str = ".tMarkerSet[].snoname";
/// Subzones list the MarkerSets that are authored in world coordinates under this path.
const WORLD_SET_PATH: &str = ".arWorldMarkerSets[].snoMarkerSet";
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
enum OneOrMany {
    Many(Vec<TypeOnly>),
    One(TypeOnly),
}

impl OneOrMany {
    fn first_type(&self) -> Option<&str> {
        match self {
            OneOrMany::Many(v) => v.first().and_then(|t| t.ty.as_deref()),
            OneOrMany::One(t) => t.ty.as_deref(),
        }
    }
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
    base: Option<OneOrMany>,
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
    data: Option<OneOrMany>,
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

/// A global marker with its references as plain SNO ids.
#[derive(Debug, Clone)]
pub struct GlobalMarker {
    pub marker_set: Option<i64>,
    pub actor: Option<i64>,
    pub world: Option<i64>,
    pub level_area: Option<i64>,
    pub condition: Option<i64>,
    pub pos: Option<Vec3>,
    pub data: Option<String>,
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
        ] {
            if value == Some(sno) {
                roles.push(role);
            }
        }
        roles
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
        .map(|m| GlobalMarker {
            marker_set: sno(&m.marker_set),
            actor: sno(&m.actor),
            world: sno(&m.world),
            level_area: sno(&m.level_area),
            condition: sno(&m.condition),
            pos: m.transform.and_then(|t| t.wp),
            data: m.data.as_ref().and_then(|d| d.first_type()).map(data_name),
        })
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

/// A parsed `global_markers` with the path, size and timestamp it was read from.
type GlobalSlot = Option<(PathBuf, u64, Option<SystemTime>, Arc<Vec<GlobalMarker>>)>;

/// Keeps the parsed `global_markers` of the most recently used build (it is ~10 MB of text).
#[derive(Default)]
pub struct PlacementCache {
    global: Mutex<GlobalSlot>,
}

impl PlacementCache {
    pub fn new() -> PlacementCache {
        PlacementCache::default()
    }

    fn global_markers(&self, path: &Path) -> Result<Arc<Vec<GlobalMarker>>> {
        let meta =
            std::fs::metadata(path).with_context(|| format!("reading {}", path.display()))?;
        let (len, mtime) = (meta.len(), meta.modified().ok());
        let mut slot = self.global.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((p, l, m, list)) = slot.as_ref()
            && p == path
            && *l == len
            && *m == mtime
        {
            return Ok(list.clone());
        }
        let started = std::time::Instant::now();
        log::info!(target: "places", "reading global_markers ({})", crate::util::bytes(len));
        let list = Arc::new(parse_global_markers(&std::fs::read(path)?)?);
        log::info!(
            target: "places",
            "{} global markers ready in {}",
            crate::util::count(list.len() as u64),
            crate::util::elapsed(started.elapsed())
        );
        *slot = Some((path.to_path_buf(), len, mtime, list.clone()));
        Ok(list)
    }
}

/// A file inside the build's json folder; index paths that would leave it are refused.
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
    root: &Path,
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
        let world_path = path_id(conn, WORLD_SET_PATH)?;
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
            let world_coords = match world_path {
                Some(p) => conn
                    .prepare_cached("SELECT 1 FROM sno_ref WHERE dst = ?1 AND path = ?2 LIMIT 1")?
                    .exists(params![set.sno, p])?,
                None => false,
            };
            let read = crate::util::inside(root, &relpath)
                .and_then(|path| Ok(std::fs::read(path)?))
                .and_then(|bytes| markers_placing(&bytes, sno_id));
            let (markers, error) = match read {
                Ok(m) => (m, None),
                Err(e) => (Vec::new(), Some(format!("{e:#}"))),
            };
            out.sets.push(SetPlacements {
                marker_set: set,
                world_coords,
                markers,
                error,
            });
        }
    }

    let gm_rel: Option<String> = conn
        .query_row(
            "SELECT f.relpath FROM file f JOIN grp g ON g.id = f.grp
             WHERE g.name = 'Global' AND f.name = 'global_markers' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?;
    match gm_rel {
        None => out.global_note = Some("This build has no global_markers file.".into()),
        Some(rel) => match crate::util::inside(root, &rel).and_then(|p| cache.global_markers(&p)) {
            Err(e) => out.global_note = Some(format!("Couldn't read global_markers: {e:#}")),
            Ok(list) => {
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
                    });
                }
            }
        },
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
       "snoLevelArea": {"__raw__": 9300}, "ptData": [{"__type__": "GlobalMarkerActorPortalData"}]},
      {"snoMarkerSet": null, "snoActor": {"__raw__": 9007}, "snoWorld": {"__raw__": 9200},
       "tWorldTransform": {"wp": {"x": 1, "y": 2, "z": 3}}, "snoCampaignEnableCondition": {"__raw__": 9006},
       "ptData": []}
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
    }

    #[test]
    fn global_markers_and_roles() {
        let g = parse_global_markers(GLOBAL.as_bytes()).unwrap();
        assert_eq!(g.len(), 2);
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
