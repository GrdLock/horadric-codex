//! Map areas: everything placed in a stretch of an open world (a block of 96 m scene-chunk tiles) or in one
//! standalone scene, with every transform composed down to world space.
//!
//! - Tiles come from the World's `ptServerData[0].ptSceneChunks`; each tile's Scene lists layer MarkerSets
//!   ("<Scene> (Game)", "(Merged)", "(Props)", …) that are walked through their nested prefabs.
//! - Zone MarkerSets ("<Subzone> (<Layer>)", already in world coordinates) of the subzones the tiles belong to
//!   are walked too, keeping what falls inside the area. Each one is its own toggle.
//! - Static scenery is instanced: a MarkerSet's `ptChunks` point into its payload (instance groups of 64 bytes,
//!   instances of 88 bytes). Prefabs nested in a "(Merged)" set are already flattened into its chunks. A tile
//!   layer's own chunks follow its toggle; a Merged instance names the set it was flattened from
//!   (`snoDebugMarkerSet`) and follows that set's layer, or stays base scenery. Only base layers start on.
//! - A tile's ground is its scene appearance (with a collision heightfield), coloured by the 16 m section layers
//!   of the "(Merged)" set's heightfield marker.
//!
//! The result is JSON-friendly ([`Area`]) plus a binary instance buffer: per instance, position (3 × f32),
//! rotation (4 × f32, x y z w), scale (3 × f32) and a u32 index into [`Area::sources`], little-endian.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::marker::PhantomData;
use std::sync::Arc;
use std::time::Instant;

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::de::{self, DeserializeOwned, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};

use crate::assets::{Assets, MaterialColor};
use crate::casc::PayloadKind;
use crate::geom::{PrTransform, Transform, V3};
use crate::mesh::{Aabb, External, SnoRef};
use crate::placement::GlobalMarker;

/// Side of an open-world tile, in metres.
pub const TILE: f64 = 96.0;
/// Most tiles per side of an area.
pub const MAX_TILES: u32 = 7;
/// Bytes per instance in the instance buffer.
pub const INSTANCE_BYTES: usize = 44;
/// Layers that hold nothing drawable.
const SKIP_LAYERS: &[&str] = &["(Lighting)", "(Audio)", "(Cameras)", "(VFX)"];

/// Tile layers every copy of a tile has; the others (quests, themes, events, blockers, variants) start off.
const BASE_LAYERS: &[&str] = &[
    "Merged",
    "Merged_Props",
    "Game",
    "Props",
    "Server_Props",
    "Terrain",
    "Shared",
    "Population",
    "Road",
    "Water",
    "Checkpoint",
    "PushNetwork",
];
pub(crate) const SCENE_CHUNK_PATH: &str = ".ptServerData[].ptSceneChunks[].snoname";
const WORLD_SET_PATH: &str = ".arWorldMarkerSets[].snoMarkerSet";
/// Zone-set instances this far outside the area are still kept (big props straddle the edge).
const ZONE_PAD: f64 = 8.0;

// ---- the parts of the export the walk reads -------------------------------------------------------------

/// A list that the export may write as an array, a single object or null.
pub(crate) fn list<'de, D, T>(d: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    struct ListVisitor<T>(PhantomData<T>);
    impl<'de, T: Deserialize<'de>> Visitor<'de> for ListVisitor<T> {
        type Value = Vec<T>;
        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("an array, an object or null")
        }
        fn visit_unit<E: de::Error>(self) -> Result<Vec<T>, E> {
            Ok(Vec::new())
        }
        fn visit_none<E: de::Error>(self) -> Result<Vec<T>, E> {
            Ok(Vec::new())
        }
        fn visit_some<D2: Deserializer<'de>>(self, d: D2) -> Result<Vec<T>, D2::Error> {
            d.deserialize_any(self)
        }
        fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Vec<T>, A::Error> {
            let mut out = Vec::with_capacity(seq.size_hint().unwrap_or(0).min(4096));
            while let Some(x) = seq.next_element()? {
                out.push(x);
            }
            Ok(out)
        }
        fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Vec<T>, A::Error> {
            Ok(vec![T::deserialize(
                de::value::MapAccessDeserializer::new(map),
            )?])
        }
    }
    d.deserialize_any(ListVisitor(PhantomData))
}

#[derive(Debug, Clone, Default, Deserialize)]
struct Ref {
    #[serde(rename = "__raw__", default)]
    sno: i64,
    #[serde(rename = "groupName", default)]
    group: String,
    #[serde(default)]
    name: String,
}

#[derive(Debug, Default, Deserialize)]
struct WorldDoc {
    #[serde(rename = "ptServerData", default, deserialize_with = "list")]
    server: Vec<ServerData>,
    #[serde(rename = "arRegionBoundaries", default, deserialize_with = "list")]
    regions: Vec<RegionDoc>,
}

#[derive(Debug, Default, Deserialize)]
struct RegionDoc {
    #[serde(rename = "snoTerritory", default)]
    territory: Option<Ref>,
    #[serde(rename = "arPoints", default, deserialize_with = "list")]
    points: Vec<Point2>,
}

#[derive(Debug, Default, Deserialize)]
struct Point2 {
    #[serde(default)]
    x: f64,
    #[serde(default)]
    y: f64,
}

#[derive(Debug, Default, Deserialize)]
struct ServerData {
    #[serde(rename = "ptSceneChunks", default, deserialize_with = "list")]
    chunks: Vec<SceneChunk>,
}

#[derive(Debug, Default, Deserialize)]
struct SceneChunk {
    #[serde(default)]
    snoname: Option<Ref>,
    #[serde(default)]
    transform: Option<PrTransform>,
    #[serde(rename = "tSceneSpec", default)]
    spec: Option<SceneSpec>,
}

#[derive(Debug, Default, Deserialize)]
struct SceneSpec {
    #[serde(rename = "arSubzones", default, deserialize_with = "list")]
    subzones: Vec<SubzoneRelation>,
}

#[derive(Debug, Default, Deserialize)]
struct SubzoneRelation {
    #[serde(rename = "snoSubzone", default)]
    subzone: Option<Ref>,
}

#[derive(Debug, Default, Deserialize)]
struct SceneDoc {
    #[serde(rename = "snoAppearance", default)]
    appearance: Option<Ref>,
    #[serde(rename = "arLayers", default, deserialize_with = "list")]
    layers: Vec<LayerData>,
    #[serde(rename = "aabbBounds", default)]
    aabb: Option<Aabb>,
}

#[derive(Debug, Default, Deserialize)]
struct LayerData {
    #[serde(rename = "snoLayerMarkerset", default)]
    set: Option<Ref>,
}

#[derive(Debug, Default, Deserialize)]
struct MarkerSetDoc {
    #[serde(rename = "tMarkerSet", default, deserialize_with = "list")]
    markers: Vec<Marker>,
    #[serde(rename = "ptChunks", default, deserialize_with = "list")]
    chunks: Vec<InstanceChunk>,
}

#[derive(Debug, Default, Deserialize)]
struct Marker {
    #[serde(rename = "nID", default)]
    nid: i64,
    #[serde(default)]
    snoname: Option<Ref>,
    #[serde(default)]
    transform: Option<PrTransform>,
    #[serde(rename = "vecScale", default)]
    scale: Option<V3>,
    #[serde(rename = "eType", default)]
    kind: i64,
    #[serde(rename = "ptBase", default, deserialize_with = "list")]
    base: Vec<MarkerBase>,
}

/// Only the heightfield marker's section layers are read from a marker's data.
#[derive(Debug, Default, Deserialize)]
struct MarkerBase {
    #[serde(rename = "arLines", default, deserialize_with = "list")]
    lines: Vec<HeightfieldLine>,
}

#[derive(Debug, Default, Deserialize)]
struct HeightfieldLine {
    #[serde(rename = "arSections", default, deserialize_with = "list")]
    sections: Vec<HeightfieldSection>,
}

#[derive(Debug, Default, Deserialize)]
struct HeightfieldSection {
    #[serde(rename = "arBakedLayers", default, deserialize_with = "list")]
    layers: Vec<Option<Ref>>,
}

#[derive(Debug, Default, Deserialize)]
struct InstanceChunk {
    #[serde(rename = "ptInstanceGroups", default)]
    groups: Option<External>,
}

#[derive(Debug, Default, Deserialize)]
struct ActorDoc {
    #[serde(rename = "snoAppearance", default)]
    appearance: Option<Ref>,
}

// ---- results ----------------------------------------------------------------------------------------------

/// What to build: a block of tiles of a world, or one scene on its own.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AreaSpec {
    #[serde(rename_all = "camelCase")]
    World {
        world: i64,
        x0: f64,
        y0: f64,
        nx: u32,
        ny: u32,
    },
    #[serde(rename_all = "camelCase")]
    Scene { scene: i64 },
}

impl AreaSpec {
    /// `n` × `n` tiles around a point, on the tile grid.
    pub fn around(world: i64, x: f64, y: f64, n: u32) -> AreaSpec {
        let n = n.clamp(1, MAX_TILES);
        let half = f64::from(n) / 2.0;
        AreaSpec::World {
            world,
            x0: ((x / TILE) - half).round() * TILE,
            y0: ((y / TILE) - half).round() * TILE,
            nx: n,
            ny: n,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorldInfo {
    pub sno: i64,
    pub name: String,
    /// Distinct scenes among its tiles.
    pub scenes: i64,
}

/// One 16 m section of a tile's ground and its first baked terrain layer.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub line: u32,
    pub sec: u32,
    pub material: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Tile {
    /// The scene's name.
    pub name: String,
    pub scene: i64,
    pub p: [f64; 3],
    pub q: [f64; 4],
    pub size: f64,
    /// The scene appearance (tile mesh and collision heightfield).
    pub terrain: Option<i64>,
    /// `mmap_<scene>`, the walkable-area mask.
    pub minimap: Option<i64>,
    pub lines: u32,
    pub sections: Vec<Section>,
    pub subzones: Vec<String>,
}

/// A toggle: a group of instances and labels.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub key: String,
    pub label: String,
    /// Shown by default.
    pub on: bool,
    pub instances: usize,
    pub labels: usize,
}

/// Where an instance or label came from (click to identify).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    /// Index into [`Area::tags`].
    pub tag: u32,
    /// Index into [`Area::chains`]: the MarkerSets from the layer or zone set down to the marker's own set.
    pub chain: u32,
    /// The placed Actor (0 for static scenery and tile meshes).
    pub actor: i64,
    /// The MarkerSet holding the marker or instance chunk (0 for tile meshes).
    pub set: i64,
}

/// `count` instances of one model under one tag, from `offset` in the instance buffer.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
    pub model: i64,
    pub tag: u32,
    pub offset: u32,
    pub count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelRef {
    pub sno: i64,
    pub name: String,
}

/// A placed actor, drawn as a label or pin.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Label {
    pub p: [f32; 3],
    pub name: String,
    /// Index into [`Area::sources`].
    pub source: u32,
    /// The actor has a model (it's also in the instance buffer).
    pub model: bool,
    /// The marker's nID in its set ([`Source::set`]).
    #[serde(default)]
    pub nid: i64,
}

/// A placed actor or prefab (a MarkerSet inside a MarkerSet) in world space, for "near this spot".
#[derive(Debug, Clone, PartialEq)]
pub struct Point {
    pub p: [f64; 3],
    pub q: [f64; 4],
    pub sno: i64,
    pub name: String,
    /// Actor or MarkerSet.
    pub group: &'static str,
    /// The MarkerSet holding the marker, and the marker's nID in it.
    pub set: i64,
    pub nid: i64,
    /// The area tag key (`layer:<name>`, `zone:<set>`).
    pub tag: String,
    /// The MarkerSets from the layer or zone set down to `set`, joined with " › ".
    pub chain: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Problems {
    /// Files the walk needed but this export doesn't have, by group.
    pub missing_files: BTreeMap<String, usize>,
    /// Files that couldn't be parsed.
    pub unreadable: usize,
    /// Instance-chunk payloads that couldn't be read, by reason (noInstall, encrypted, missing, …).
    pub chunk_payloads: BTreeMap<String, usize>,
    pub examples: Vec<String>,
}

impl Problems {
    fn note(&mut self, what: String) {
        if self.examples.len() < 12 {
            self.examples.push(what);
        }
    }

    /// A short list for logs and the CLI.
    pub fn summary(&self) -> Vec<String> {
        let mut out = Vec::new();
        for (g, n) in &self.missing_files {
            out.push(format!("{n} {g} files missing"));
        }
        if self.unreadable > 0 {
            out.push(format!("{} files unreadable", self.unreadable));
        }
        for (k, n) in &self.chunk_payloads {
            out.push(format!("{n} instance chunks: {k}"));
        }
        out
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Area {
    pub spec: AreaSpec,
    pub title: String,
    /// A standalone scene (an interior: the camera starts inside).
    pub interior: bool,
    /// x0, y0, x1, y1.
    pub bounds: [f64; 4],
    pub tiles: Vec<Tile>,
    pub tags: Vec<Tag>,
    pub chains: Vec<String>,
    pub sources: Vec<Source>,
    pub batches: Vec<Batch>,
    pub models: Vec<ModelRef>,
    pub labels: Vec<Label>,
    /// Zone sets with something inside the area (also tags `zone:<name>`).
    pub zone_sets: Vec<String>,
    pub terrain_materials: BTreeMap<i64, MaterialColor>,
    pub instance_count: usize,
    pub problems: Problems,
    pub build_ms: u128,
    /// `instance_count` × [`INSTANCE_BYTES`].
    #[serde(skip)]
    pub instances: Vec<u8>,
    /// Every placed actor and prefab the walk met, off tags included (not cached or sent to the page).
    #[serde(skip)]
    pub points: Vec<Point>,
}

// ---- worlds ---------------------------------------------------------------------------------------------

fn path_id(conn: &Connection, path: &str) -> Result<Option<i64>> {
    Ok(conn
        .prepare_cached("SELECT id FROM path WHERE path = ?1")?
        .query_row([path], |r| r.get(0))
        .optional()?)
}

/// Every world, largest first; generated worlds (no scene-chunk tiles, built by the server) have 0 scenes.
pub fn worlds(conn: &Connection) -> Result<Vec<WorldInfo>> {
    let path = path_id(conn, SCENE_CHUNK_PATH)?.unwrap_or(-1);
    let mut stmt = conn.prepare(
        "SELECT f.sno, f.name, count(r.src) FROM file f JOIN grp g ON g.id = f.grp
         LEFT JOIN sno_ref r ON r.src = f.id AND r.path = ?1
         WHERE g.name = 'World' AND f.name <> 'Axe Bad Data'
         GROUP BY f.id ORDER BY count(r.src) DESC, f.name",
    )?;
    let rows = stmt.query_map([path], |r| {
        Ok(WorldInfo {
            sno: r.get(0)?,
            name: r.get(1)?,
            scenes: r.get(2)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// One tile of a world overview.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OverviewTile {
    pub name: String,
    pub scene: i64,
    pub x: f64,
    pub y: f64,
    pub minimap: Option<i64>,
    /// The tile's first subzone; None for tiles outside every zone (sea, edges, cut land).
    pub zone: Option<String>,
}

/// A global marker in a world overview.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OverviewMarker {
    /// Its number in global_markers (#N).
    pub index: usize,
    pub p: [f64; 3],
    pub actor: Option<i64>,
    pub name: Option<String>,
    /// The marker data type: Portal, PortalDest, Waypoint, HiddenCache, …
    pub data: Option<String>,
    pub marker_set: Option<i64>,
    /// The marker set's name (a zone set like "Kehj_Caldeum (UberTristram)").
    pub set_name: Option<String>,
    pub dest_world: Option<i64>,
    pub dest_name: Option<String>,
    pub condition: Option<i64>,
    /// Every condition that gates it: enabled (campaign), visible, usable.
    pub conditions: Vec<MarkerCondition>,
}

/// A condition on a global marker, with the role it plays.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MarkerCondition {
    /// enabled (`snoCampaignEnableCondition`), visible (visibility conditions) or usable (the gizmo condition).
    pub role: &'static str,
    pub sno: i64,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldOverview {
    pub world: i64,
    pub name: String,
    pub tile_size: f64,
    /// x0, y0, x1, y1 of all tiles.
    pub bounds: [f64; 4],
    pub tiles: Vec<OverviewTile>,
    pub markers: Vec<OverviewMarker>,
    /// Territory outlines (`arRegionBoundaries`), in world coordinates.
    pub regions: Vec<Region>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Region {
    pub territory: Option<i64>,
    pub name: String,
    pub points: Vec<[f64; 2]>,
}

/// Minimap textures (`mmap_<scene>`) by lowercase scene name.
fn minimaps(conn: &Connection) -> Result<HashMap<String, i64>> {
    let mut stmt = conn.prepare(
        "SELECT f.name, f.sno FROM file f JOIN grp g ON g.id = f.grp
         WHERE g.name = 'Texture' AND f.name >= 'mmap_' COLLATE NOCASE AND f.name < 'mmap`' COLLATE NOCASE",
    )?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
    let mut out = HashMap::new();
    for row in rows {
        let (name, sno) = row?;
        if let Some(scene) = name.get("mmap_".len()..) {
            out.insert(scene.to_ascii_lowercase(), sno);
        }
    }
    Ok(out)
}

fn names_of(
    conn: &Connection,
    snos: impl IntoIterator<Item = i64>,
) -> Result<HashMap<i64, String>> {
    let mut stmt = conn.prepare_cached("SELECT name FROM file WHERE sno = ?1 LIMIT 1")?;
    let mut out = HashMap::new();
    for sno in snos {
        if out.contains_key(&sno) {
            continue;
        }
        if let Some(name) = stmt
            .query_row([sno], |r| r.get::<_, String>(0))
            .optional()?
        {
            out.insert(sno, name);
        }
    }
    Ok(out)
}

/// The name of a file that must be in `group` (a World for world mode, a Scene for scene mode).
fn group_file(conn: &Connection, sno: i64, group: &str) -> Result<String> {
    let row: Option<(String, String)> = conn
        .prepare_cached(
            "SELECT g.name, f.name FROM file f JOIN grp g ON g.id = f.grp WHERE f.sno = ?1 LIMIT 1",
        )?
        .query_row([sno], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    match row {
        None => anyhow::bail!("{sno} isn't in this export"),
        Some((g, name)) if !g.eq_ignore_ascii_case(group) => {
            anyhow::bail!("{g}/{name} isn't a {group}")
        }
        Some((_, name)) => Ok(name),
    }
}

/// A scene chunk of a World: the scene, its transform and its subzones.
type WorldTile = (Ref, PrTransform, Vec<Ref>);

/// The world's name and its tiles.
fn world_tiles(assets: &Assets, conn: &Connection, world: i64) -> Result<(String, Vec<WorldTile>)> {
    let (name, tiles, _) = world_doc(assets, conn, world)?;
    Ok((name, tiles))
}

/// A world's tiles and its territory outlines.
fn world_doc(
    assets: &Assets,
    conn: &Connection,
    world: i64,
) -> Result<(String, Vec<WorldTile>, Vec<Region>)> {
    group_file(conn, world, "World")?;
    let (name, doc) = assets
        .json::<WorldDoc>(world)?
        .ok_or_else(|| anyhow::anyhow!("world {world} isn't in this export"))?;
    let regions = doc
        .regions
        .into_iter()
        .filter(|r| r.points.len() >= 3)
        .map(|r| Region {
            territory: r.territory.as_ref().map(|t| t.sno).filter(|&s| s > 0),
            name: r.territory.map(|t| t.name).unwrap_or_default(),
            points: r.points.into_iter().map(|p| [p.x, p.y]).collect(),
        })
        .collect();
    let tiles = doc
        .server
        .into_iter()
        .next()
        .map(|s| s.chunks)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|c| {
            let subzones = c
                .spec
                .map(|s| s.subzones.into_iter().filter_map(|z| z.subzone).collect())
                .unwrap_or_default();
            Some((c.snoname?, c.transform?, subzones))
        })
        .collect();
    Ok((name, tiles, regions))
}

/// A world's tiles (with their minimap textures) and its global markers.
pub fn world_overview(
    assets: &Assets,
    conn: &Connection,
    world: i64,
    globals: Option<&[GlobalMarker]>,
) -> Result<WorldOverview> {
    let (name, chunks, regions) = world_doc(assets, conn, world)?;
    let mm = minimaps(conn)?;
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    let mut tiles = Vec::with_capacity(chunks.len());
    for (scene, t, zones) in chunks {
        let (x, y) = (t.wp.x, t.wp.y);
        bounds = [
            bounds[0].min(x),
            bounds[1].min(y),
            bounds[2].max(x + TILE),
            bounds[3].max(y + TILE),
        ];
        tiles.push(OverviewTile {
            minimap: mm.get(&scene.name.to_ascii_lowercase()).copied(),
            name: scene.name,
            scene: scene.sno,
            x,
            y,
            zone: zones.into_iter().map(|z| z.name).find(|n| !n.is_empty()),
        });
    }
    if tiles.is_empty() {
        bounds = [0.0; 4];
    }
    let mut markers: Vec<OverviewMarker> = globals
        .unwrap_or(&[])
        .iter()
        .enumerate()
        .filter(|(_, g)| g.world == Some(world))
        .filter_map(|(index, g)| {
            let p = g.pos?;
            let portal = g.portal.as_ref();
            let mut conditions = Vec::new();
            for (role, sno) in [
                ("enabled", g.condition),
                ("visible", g.visibility_condition),
                ("visible", portal.and_then(|p| p.visibility_condition)),
                ("usable", portal.and_then(|p| p.gizmo_condition)),
            ] {
                if let Some(sno) = sno
                    && !conditions
                        .iter()
                        .any(|c: &MarkerCondition| c.sno == sno && c.role == role)
                {
                    conditions.push(MarkerCondition {
                        role,
                        sno,
                        name: None,
                    });
                }
            }
            Some(OverviewMarker {
                index,
                p: [p.x, p.y, p.z],
                actor: g.actor,
                name: None,
                data: g.data.clone(),
                marker_set: g.marker_set,
                set_name: None,
                dest_world: portal.and_then(|p| p.world),
                dest_name: None,
                condition: g.condition,
                conditions,
            })
        })
        .collect();
    let names = names_of(
        conn,
        markers.iter().flat_map(|m| {
            [m.actor, m.marker_set, m.dest_world]
                .into_iter()
                .flatten()
                .chain(m.conditions.iter().map(|c| c.sno))
                .collect::<Vec<_>>()
        }),
    )?;
    let lookup = |sno: Option<i64>| sno.and_then(|s| names.get(&s).cloned());
    for m in &mut markers {
        m.name = lookup(m.actor);
        m.set_name = lookup(m.marker_set);
        m.dest_name = lookup(m.dest_world);
        for c in &mut m.conditions {
            c.name = names.get(&c.sno).cloned();
        }
    }
    Ok(WorldOverview {
        world,
        name,
        tile_size: TILE,
        bounds,
        tiles,
        markers,
        regions,
    })
}

// ---- instance chunks ------------------------------------------------------------------------------------

/// One static instance read from a payload.
#[derive(Debug, Clone, PartialEq)]
pub struct ChunkInstance {
    /// The appearance (model).
    pub model: i64,
    /// Transform in the set's space.
    pub xf: Transform,
    /// `snoDebugMarkerSet`: the set the instance was placed in before a "(Merged)" set flattened it (a tile
    /// layer set or a prefab inside one; the Merged set itself for its own props). 0 when unset.
    pub from_set: i64,
}

/// Instances in a MarkerSet payload: for each `(offset, size)` of `ptInstanceGroups`, 64-byte
/// `MarkerInstanceGroup`s (appearance i32 at 0; the instance array's offset and size at 32 and 36), each
/// `InstanceGroupInstance` 88 bytes (rotation x y z w at 0, position at 16, scale at 28, all f32;
/// `snoDebugMarkerSet` i32 at 80).
pub fn instance_groups(pay: &[u8], groups: &[(u64, u64)]) -> Vec<ChunkInstance> {
    let f = |at: usize| {
        f64::from(f32::from_le_bytes([
            pay[at],
            pay[at + 1],
            pay[at + 2],
            pay[at + 3],
        ]))
    };
    let int = |at: usize| i32::from_le_bytes([pay[at], pay[at + 1], pay[at + 2], pay[at + 3]]);
    let fits = |off: usize, size: usize| off.checked_add(size).is_some_and(|e| e <= pay.len());
    let mut out = Vec::new();
    for &(off, size) in groups {
        let (Ok(off), Ok(size)) = (usize::try_from(off), usize::try_from(size)) else {
            continue;
        };
        if !fits(off, size) {
            continue;
        }
        for gi in 0..size / 64 {
            let g = off + gi * 64;
            let model = i64::from(int(g));
            let (Ok(io), Ok(isz)) = (usize::try_from(int(g + 32)), usize::try_from(int(g + 36)))
            else {
                continue;
            };
            if model <= 0 || !fits(io, isz) {
                continue;
            }
            for ii in 0..isz / 88 {
                let o = io + ii * 88;
                out.push(ChunkInstance {
                    model,
                    xf: Transform {
                        q: [f(o), f(o + 4), f(o + 8), f(o + 12)],
                        p: [f(o + 16), f(o + 20), f(o + 24)],
                        s: [f(o + 28), f(o + 32), f(o + 36)],
                    },
                    from_set: i64::from(int(o + 80)).max(0),
                });
            }
        }
    }
    out
}

// ---- building an area ------------------------------------------------------------------------------------

/// (tile, set) → (tag, chain) of the tile layer that reached the set.
type SetLayers = HashMap<(u32, i64), (u32, u32)>;

/// Where a chunk instance belongs: (tag, chain, set). A "(Merged)" set's instance goes to the tile layer it was
/// flattened from (`snoDebugMarkerSet`, looked up per tile in `merged_from`), with the chain down to that set;
/// its own props, and sets no other layer reaches, keep `tag` (base scenery).
fn origin(
    cs: &ChunkSet,
    inst: &ChunkInstance,
    tag: u32,
    merged_from: Option<&SetLayers>,
) -> (u32, u32, i64) {
    match merged_from {
        Some(layers) if inst.from_set > 0 && inst.from_set != cs.sno => {
            match layers.get(&(cs.scene, inst.from_set)) {
                Some(&(t, c)) => (t, c, inst.from_set),
                None => (tag, cs.chain, inst.from_set),
            }
        }
        _ => (tag, cs.chain, cs.sno),
    }
}

struct RawInstance {
    model: i64,
    tag: u32,
    xf: Transform,
    source: u32,
}

/// A set with instance chunks found by the walk, read after it.
struct ChunkSet {
    sno: i64,
    xf: Transform,
    tag: u32,
    chain: u32,
    /// A "(Merged)" set: its instances carry the set they were flattened from.
    merged: bool,
    /// The tile it belongs to (u32::MAX for zone sets).
    scene: u32,
}

struct Builder<'a, 'b> {
    assets: &'b mut Assets<'a>,
    sets: HashMap<i64, Option<Arc<MarkerSetDoc>>>,
    actors: HashMap<i64, Option<(String, Option<i64>)>>,
    tag_keys: Vec<String>,
    tag_index: HashMap<String, u32>,
    chains: Vec<String>,
    chain_index: HashMap<String, u32>,
    sources: Vec<Source>,
    source_index: HashMap<Source, u32>,
    instances: Vec<RawInstance>,
    labels: Vec<Label>,
    label_tags: Vec<u32>,
    /// (point, tag, chain) before the tag and chain are named.
    points: Vec<(Point, u32, u32)>,
    chunk_sets: Vec<ChunkSet>,
    /// Sets reached from a tile layer other than "(Merged)" (the layer set and the prefabs inside it), per tile →
    /// that layer's tag and the chain down to the set: where a Merged set's instances came from.
    set_layer: SetLayers,
    /// The tile being walked (u32::MAX while walking zone sets).
    scene: u32,
    problems: Problems,
}

impl Builder<'_, '_> {
    fn tag(&mut self, key: &str) -> u32 {
        if let Some(&i) = self.tag_index.get(key) {
            return i;
        }
        let i = self.tag_keys.len() as u32;
        self.tag_keys.push(key.to_string());
        self.tag_index.insert(key.to_string(), i);
        i
    }

    fn chain(&mut self, names: &[String]) -> u32 {
        let key = names.join(" › ");
        if let Some(&i) = self.chain_index.get(&key) {
            return i;
        }
        let i = self.chains.len() as u32;
        self.chains.push(key.clone());
        self.chain_index.insert(key, i);
        i
    }

    fn source(&mut self, s: Source) -> u32 {
        if let Some(&i) = self.source_index.get(&s) {
            return i;
        }
        let i = self.sources.len() as u32;
        self.sources.push(s.clone());
        self.source_index.insert(s, i);
        i
    }

    /// Reads a file the walk needs; missing and unreadable files are counted, not fatal.
    fn load<T: DeserializeOwned>(&mut self, group: &str, r: &Ref) -> Option<(String, T)> {
        match self.assets.json::<T>(r.sno) {
            Ok(Some(d)) => Some(d),
            Ok(None) => {
                *self
                    .problems
                    .missing_files
                    .entry(group.to_string())
                    .or_insert(0) += 1;
                self.problems
                    .note(format!("{group}/{} isn't in this export", r.name));
                None
            }
            Err(e) => {
                self.problems.unreadable += 1;
                self.problems
                    .note(format!("{group}/{} couldn't be read: {e}", r.name));
                None
            }
        }
    }

    fn set(&mut self, r: &Ref) -> Option<Arc<MarkerSetDoc>> {
        if let Some(d) = self.sets.get(&r.sno) {
            return d.clone();
        }
        let doc = self
            .load::<MarkerSetDoc>("MarkerSet", r)
            .map(|(_, d)| Arc::new(d));
        self.sets.insert(r.sno, doc.clone());
        doc
    }

    /// An actor's name and appearance.
    fn actor(&mut self, r: &Ref) -> Option<(String, Option<i64>)> {
        if let Some(a) = self.actors.get(&r.sno) {
            return a.clone();
        }
        let a = self
            .load::<ActorDoc>("Actor", r)
            .map(|(name, d)| (name, d.appearance.map(|a| a.sno).filter(|&s| s > 0)));
        self.actors.insert(r.sno, a.clone());
        a
    }

    /// Walks a MarkerSet and the prefabs inside it: actors become labels (and instances when they have a model);
    /// sets with instance chunks are noted for later.
    fn walk(&mut self, r: &Ref, parent: Transform, tag: u32, chain: &mut Vec<String>) {
        if chain.len() > 10 || chain.contains(&r.name) {
            return;
        }
        let Some(doc) = self.set(r) else { return };
        chain.push(r.name.clone());
        let chain_id = self.chain(chain);
        // prefabs inside a Merged set are already flattened into its chunks
        let inside_merged = chain[..chain.len() - 1]
            .iter()
            .any(|c| c.contains("(Merged"));
        let merged = r.name.contains("(Merged");
        if !doc.chunks.is_empty() && !inside_merged {
            self.chunk_sets.push(ChunkSet {
                sno: r.sno,
                xf: parent,
                tag,
                chain: chain_id,
                merged,
                scene: self.scene,
            });
        }
        if !inside_merged && !merged && self.tag_keys[tag as usize].starts_with("layer:") {
            self.set_layer
                .entry((self.scene, r.sno))
                .or_insert((tag, chain_id));
        }
        for m in &doc.markers {
            let Some(target) = &m.snoname else { continue };
            let w = parent.compose(&m.transform.unwrap_or_default().to_transform(m.scale));
            let point = |group| Point {
                p: w.p,
                q: w.q,
                sno: target.sno,
                name: target.name.clone(),
                group,
                set: r.sno,
                nid: m.nid,
                tag: String::new(),
                chain: String::new(),
            };
            match target.group.as_str() {
                "MarkerSet" => {
                    self.points.push((point("MarkerSet"), tag, chain_id));
                    self.walk(target, w, tag, chain)
                }
                "Actor" => {
                    let Some((name, app)) = self.actor(target) else {
                        continue;
                    };
                    self.points.push((point("Actor"), tag, chain_id));
                    let source = self.source(Source {
                        tag,
                        chain: chain_id,
                        actor: target.sno,
                        set: r.sno,
                    });
                    self.labels.push(Label {
                        p: [w.p[0] as f32, w.p[1] as f32, w.p[2] as f32],
                        name,
                        source,
                        model: app.is_some(),
                        nid: m.nid,
                    });
                    self.label_tags.push(tag);
                    if let Some(model) = app {
                        self.instances.push(RawInstance {
                            model,
                            tag,
                            xf: w,
                            source,
                        });
                    }
                }
                _ => {}
            }
        }
        chain.pop();
    }

    /// Reads a set's instance chunks from its payload, keeping instances that pass `keep`. For a "(Merged)" set,
    /// `merged_from` maps the sets its instances came from (`snoDebugMarkerSet`) to their tile layer's tag.
    fn chunk_instances(
        &mut self,
        cs: &ChunkSet,
        tag: u32,
        merged_from: Option<&SetLayers>,
        keep: &dyn Fn(&[f64; 3]) -> bool,
    ) -> Result<()> {
        let Some(doc) = self.sets.get(&cs.sno).cloned().flatten() else {
            return Ok(());
        };
        let src = self.assets.payload_sno(cs.sno, None)?;
        let pay = match self.assets.payload(src, PayloadKind::Payload) {
            Ok(p) => p,
            Err(p) => {
                *self
                    .problems
                    .chunk_payloads
                    .entry(p.kind.clone())
                    .or_insert(0) += 1;
                if p.kind != "noInstall" {
                    self.problems
                        .note(format!("instances of MarkerSet {}: {}", cs.sno, p.detail));
                }
                return Ok(());
            }
        };
        let groups: Vec<(u64, u64)> = doc
            .chunks
            .iter()
            .filter_map(|c| c.groups.as_ref())
            .map(|g| (g.value.offset, g.value.size))
            .collect();
        for inst in instance_groups(&pay, &groups) {
            let w = cs.xf.compose(&inst.xf);
            if !keep(&w.p) {
                continue;
            }
            // a Merged set's instance goes to the tile layer it was flattened from; its own props stay `tag`
            let (tag, chain, set) = origin(cs, &inst, tag, merged_from);
            let source = self.source(Source {
                tag,
                chain,
                actor: 0,
                set,
            });
            self.instances.push(RawInstance {
                model: inst.model,
                tag,
                xf: w,
                source,
            });
        }
        Ok(())
    }
}

/// A tag's label and whether it starts on: gameplay zone sets ("(Game)", "(Public)") are on, other zone layers
/// off; tile layers, the ground and scenery are on.
fn tag_label(key: &str) -> (String, bool) {
    match key {
        "terrain" => return ("Tile meshes".into(), true),
        "static" => return ("Base scenery (Merged layer)".into(), true),
        _ => {}
    }
    if let Some(layer) = key.strip_prefix("layer:") {
        return (format!("Tile layer: {layer}"), BASE_LAYERS.contains(&layer));
    }
    if let Some(set) = key.strip_prefix("zone:") {
        let on = matches!(layer_of(set), "Game" | "Public");
        return (format!("Zone set: {set}"), on);
    }
    (key.to_string(), true)
}

/// "Name (Layer)" → "Layer".
fn layer_of(set: &str) -> &str {
    set.rsplit_once(" (")
        .map_or("", |(_, l)| l.strip_suffix(')').unwrap_or(l))
}

fn tag_order(key: &str) -> u8 {
    match key {
        "terrain" => 0,
        "static" => 1,
        k if k.starts_with("layer:") => 2,
        _ => 3,
    }
}

/// Layer MarkerSets named after a scene: every "<scene> (<layer>)".
fn named_layer_sets(conn: &Connection, scene: &str) -> Result<Vec<Ref>> {
    let mut stmt = conn.prepare_cached(
        "SELECT f.sno, f.name FROM file f JOIN grp g ON g.id = f.grp
         WHERE g.name = 'MarkerSet' AND f.name >= ?1 COLLATE NOCASE AND f.name < ?2 COLLATE NOCASE
         ORDER BY f.name",
    )?;
    let rows = stmt.query_map(params![format!("{scene} ("), format!("{scene} )")], |r| {
        Ok(Ref {
            sno: r.get(0)?,
            group: "MarkerSet".into(),
            name: r.get(1)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Zone MarkerSets of some subzones: sets named "<subzone> (<layer>)" plus those the Subzone lists in
/// `arWorldMarkerSets` (which is incomplete, so the names matter).
fn zone_sets_of(conn: &Connection, subzones: &BTreeMap<String, i64>) -> Result<Vec<Ref>> {
    let mut out: BTreeMap<i64, Ref> = BTreeMap::new();
    let mut by_name = conn.prepare_cached(
        "SELECT f.sno, f.name FROM file f JOIN grp g ON g.id = f.grp
         WHERE g.name = 'MarkerSet' AND f.name >= ?1 COLLATE NOCASE AND f.name < ?2 COLLATE NOCASE",
    )?;
    let listed_path = path_id(conn, WORLD_SET_PATH)?;
    let mut listed = conn.prepare_cached(
        "SELECT t.sno, t.name FROM file s JOIN sno_ref r ON r.src = s.id JOIN file t ON t.sno = r.dst
         WHERE s.sno = ?1 AND r.path = ?2",
    )?;
    let mut add = |sno: i64, name: String| {
        out.entry(sno).or_insert(Ref {
            sno,
            group: "MarkerSet".into(),
            name,
        });
    };
    for (name, &sno) in subzones {
        // "<name> (" ≤ set < "<name> )": every "<name> (<layer>)"
        let rows = by_name.query_map(params![format!("{name} ("), format!("{name} )")], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (s, n) = row?;
            add(s, n);
        }
        if let Some(p) = listed_path {
            let rows = listed.query_map(params![sno, p], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            })?;
            for row in rows {
                let (s, n) = row?;
                add(s, n);
            }
        }
    }
    Ok(out.into_values().collect())
}

/// Builds an area: walks its tiles' layers and its zone sets, then reads the static instance chunks.
pub fn build_area(assets: &mut Assets, conn: &Connection, spec: &AreaSpec) -> Result<Area> {
    build_area_with(assets, conn, spec, &mut |_, _, _| {})
}

/// [`build_area`], reporting each step: (what, done, total) for tiles, zone sets and scenery chunks.
pub fn build_area_with(
    assets: &mut Assets,
    conn: &Connection,
    spec: &AreaSpec,
    progress: &mut dyn FnMut(&str, usize, usize),
) -> Result<Area> {
    let t0 = Instant::now();
    let mm = minimaps(conn)?;

    // the scenes to walk: (scene, chunk transform, size, subzones), and the area's bounds
    let mut scenes: Vec<(Ref, Transform, f64, Vec<String>)> = Vec::new();
    let mut subzones: BTreeMap<String, i64> = BTreeMap::new();
    let (title, mut bounds, interior) = match spec {
        AreaSpec::World {
            world,
            x0,
            y0,
            nx,
            ny,
        } => {
            let (nx, ny) = ((*nx).clamp(1, MAX_TILES), (*ny).clamp(1, MAX_TILES));
            let (x1, y1) = (x0 + TILE * f64::from(nx), y0 + TILE * f64::from(ny));
            let (wname, chunks) = world_tiles(assets, conn, *world)?;
            for (scene, t, zones) in chunks {
                let (x, y) = (t.wp.x, t.wp.y);
                // zone sets come from the subzones of the area's tiles and their neighbours
                if x >= x0 - TILE && x < x1 + TILE && y >= y0 - TILE && y < y1 + TILE {
                    subzones.extend(zones.iter().map(|z| (z.name.clone(), z.sno)));
                }
                if x >= *x0 && x < x1 && y >= *y0 && y < y1 {
                    let names = zones.into_iter().map(|z| z.name).collect();
                    scenes.push((scene, t.to_transform(None), TILE, names));
                }
            }
            let title = format!(
                "{wname}, {nx}×{ny} tiles around {:.0}, {:.0}",
                (x0 + x1) / 2.0,
                (y0 + y1) / 2.0
            );
            (title, [*x0, *y0, x1, y1], false)
        }
        AreaSpec::Scene { scene } => {
            let name = group_file(conn, *scene, "Scene")?;
            let r = Ref {
                sno: *scene,
                group: "Scene".into(),
                name: name.clone(),
            };
            scenes.push((r, Transform::IDENTITY, 0.0, Vec::new()));
            (name, [0.0; 4], true)
        }
    };

    let mut b = Builder {
        assets,
        sets: HashMap::new(),
        actors: HashMap::new(),
        tag_keys: Vec::new(),
        tag_index: HashMap::new(),
        chains: Vec::new(),
        chain_index: HashMap::new(),
        sources: Vec::new(),
        source_index: HashMap::new(),
        instances: Vec::new(),
        labels: Vec::new(),
        label_tags: Vec::new(),
        points: Vec::new(),
        chunk_sets: Vec::new(),
        set_layer: HashMap::new(),
        scene: u32::MAX,
        problems: Problems::default(),
    };

    let mut tiles = Vec::with_capacity(scenes.len());
    let mut named_off: HashSet<String> = HashSet::new();
    let n_scenes = scenes.len();
    for (i, (r, xf, size, zones)) in scenes.into_iter().enumerate() {
        progress("tiles", i, n_scenes);
        b.scene = i as u32;
        let Some((_, scene)) = b.load::<SceneDoc>("Scene", &r) else {
            continue;
        };
        let mut size = size;
        if interior && let Some(a) = scene.aabb {
            bounds = [
                a.wp.x - a.ext.x,
                a.wp.y - a.ext.y,
                a.wp.x + a.ext.x,
                a.wp.y + a.ext.y,
            ];
            size = 2.0 * a.ext.x.max(a.ext.y);
        }
        let terrain = scene.appearance.as_ref().map(|a| a.sno).filter(|&s| s > 0);
        let mut tile = Tile {
            name: r.name.clone(),
            scene: r.sno,
            p: xf.p,
            q: xf.q,
            size,
            terrain,
            minimap: mm.get(&r.name.to_ascii_lowercase()).copied(),
            lines: 0,
            sections: Vec::new(),
            subzones: zones,
        };
        if let Some(app) = terrain {
            let tag = b.tag("terrain");
            let chain = b.chain(std::slice::from_ref(&r.name));
            let source = b.source(Source {
                tag,
                chain,
                actor: 0,
                set: 0,
            });
            b.instances.push(RawInstance {
                model: app,
                tag,
                xf,
                source,
            });
        }
        // a scene opened on its own also gets the layer sets the server attaches by name ("<Scene> (<Layer>)"),
        // which belong to the worlds that use the tile: listed, but off until picked
        let mut layer_sets: Vec<Ref> = scene.layers.iter().filter_map(|l| l.set.clone()).collect();
        if interior {
            let listed: HashSet<i64> = layer_sets.iter().map(|s| s.sno).collect();
            for named in named_layer_sets(conn, &r.name)? {
                if !listed.contains(&named.sno) {
                    named_off.insert(format!("layer:{}", layer_of(&named.name)));
                    layer_sets.push(named);
                }
            }
        }
        for set in &layer_sets {
            if set.sno <= 0 || SKIP_LAYERS.iter().any(|s| set.name.ends_with(s)) {
                continue;
            }
            let tag = b.tag(&format!("layer:{}", layer_of(&set.name)));
            b.walk(set, xf, tag, &mut Vec::new());
            // the ground's section layers are in the Merged set's heightfield marker
            if set.name.ends_with("(Merged)")
                && tile.sections.is_empty()
                && let Some(doc) = b.sets.get(&set.sno).cloned().flatten()
                && let Some(hf) = doc
                    .markers
                    .iter()
                    .find(|m| m.kind == 8 && !m.base.is_empty())
            {
                let lines = &hf.base[0].lines;
                tile.lines = lines.len() as u32;
                for (li, line) in lines.iter().enumerate() {
                    for (si, sec) in line.sections.iter().enumerate() {
                        tile.sections.push(Section {
                            line: li as u32,
                            sec: si as u32,
                            material: sec.layers.iter().flatten().next().map(|m| m.sno),
                        });
                    }
                }
            }
        }
        tiles.push(tile);
    }

    // zone sets are in world coordinates: keep what lies inside the area
    let inside = |p: &[f64; 3], pad: f64| {
        p[0] >= bounds[0] - pad
            && p[0] <= bounds[2] + pad
            && p[1] >= bounds[1] - pad
            && p[1] <= bounds[3] + pad
    };
    b.scene = u32::MAX;
    let zone_refs = if interior {
        Vec::new()
    } else {
        zone_sets_of(conn, &subzones)?
    };
    for (i, z) in zone_refs.iter().enumerate() {
        progress("zone sets", i, zone_refs.len());
        if SKIP_LAYERS.iter().any(|s| z.name.ends_with(s)) {
            continue;
        }
        let tag = b.tag(&format!("zone:{}", z.name));
        let (n_inst, n_lab) = (b.instances.len(), b.labels.len());
        b.walk(z, Transform::IDENTITY, tag, &mut Vec::new());
        let mut k = n_inst;
        for i in n_inst..b.instances.len() {
            if inside(&b.instances[i].xf.p, 0.0) {
                b.instances.swap(k, i);
                k += 1;
            }
        }
        b.instances.truncate(k);
        let mut k = n_lab;
        for i in n_lab..b.labels.len() {
            let p = b.labels[i].p;
            if inside(&[f64::from(p[0]), f64::from(p[1]), 0.0], 0.0) {
                b.labels.swap(k, i);
                b.label_tags.swap(k, i);
                k += 1;
            }
        }
        b.labels.truncate(k);
        b.label_tags.truncate(k);
    }

    // static instance chunks: tile layers' chunks are the "static" toggle; zone sets keep their own
    let static_tag = b.tag("static");
    let zone_tags: Vec<bool> = b.tag_keys.iter().map(|k| k.starts_with("zone:")).collect();
    let chunk_sets = std::mem::take(&mut b.chunk_sets);
    let set_layer = std::mem::take(&mut b.set_layer);
    let n_chunks = chunk_sets.len();
    for (i, cs) in chunk_sets.into_iter().enumerate() {
        progress("scenery chunks", i, n_chunks);
        // zone sets keep their own tag; a tile layer's own chunks follow its layer toggle, and a Merged set's
        // instances follow the layer each came from (its own props are base scenery)
        let zone = zone_tags[cs.tag as usize];
        let tag = if zone || !cs.merged {
            cs.tag
        } else {
            static_tag
        };
        let keep = |p: &[f64; 3]| !zone || inside(p, ZONE_PAD);
        let layers = (cs.merged && !zone).then_some(&set_layer);
        b.chunk_instances(&cs, tag, layers, &keep)?;
    }

    // terrain section colours
    progress("ground colours", 0, 1);
    let mut materials: Vec<i64> = tiles
        .iter()
        .flat_map(|t| t.sections.iter().filter_map(|s| s.material))
        .collect();
    materials.sort_unstable();
    materials.dedup();
    let mut terrain_materials = BTreeMap::new();
    for m in materials {
        let name = b.assets.file(m)?.map(|f| f.0).unwrap_or_default();
        let color = b.assets.material_color(&SnoRef {
            sno: m,
            name,
            target: None,
        })?;
        terrain_materials.insert(m, color);
    }

    // tags: drop empty ones (zone sets with nothing inside); order ground, scenery, tile layers, zone sets
    let mut raw = std::mem::take(&mut b.instances);
    let mut labels = std::mem::take(&mut b.labels);
    let mut counts = vec![(0usize, 0usize); b.tag_keys.len()];
    for r in &raw {
        counts[r.tag as usize].0 += 1;
    }
    for &t in &b.label_tags {
        counts[t as usize].1 += 1;
    }
    let mut kept: Vec<usize> = (0..b.tag_keys.len())
        .filter(|&i| counts[i] != (0, 0))
        .collect();
    kept.sort_by(|&x, &y| {
        let (kx, ky) = (&b.tag_keys[x], &b.tag_keys[y]);
        tag_order(kx).cmp(&tag_order(ky)).then_with(|| kx.cmp(ky))
    });
    let mut tag_map = vec![u32::MAX; b.tag_keys.len()];
    for (new, &old) in kept.iter().enumerate() {
        tag_map[old] = new as u32;
    }
    let tags: Vec<Tag> = kept
        .iter()
        .map(|&i| {
            let key = &b.tag_keys[i];
            let (label, on) = tag_label(key);
            let on = on && !named_off.contains(key);
            Tag {
                key: key.clone(),
                label,
                on,
                instances: counts[i].0,
                labels: counts[i].1,
            }
        })
        .collect();

    // sources still in use, renumbered, with their new tags
    let mut source_map = vec![u32::MAX; b.sources.len()];
    let mut sources: Vec<Source> = Vec::new();
    let mut renumber = |old: u32| -> u32 {
        let slot = &mut source_map[old as usize];
        if *slot == u32::MAX {
            let s = &b.sources[old as usize];
            *slot = sources.len() as u32;
            sources.push(Source {
                tag: tag_map[s.tag as usize],
                ..s.clone()
            });
        }
        *slot
    };
    for r in &mut raw {
        r.tag = tag_map[r.tag as usize];
        r.source = renumber(r.source);
    }
    for l in &mut labels {
        l.source = renumber(l.source);
    }

    // batches: instances grouped by model and tag
    raw.sort_by_key(|r| (r.model, r.tag));
    let mut batches: Vec<Batch> = Vec::new();
    let mut buf = Vec::with_capacity(raw.len() * INSTANCE_BYTES);
    for (k, r) in raw.iter().enumerate() {
        match batches.last_mut() {
            Some(last) if last.model == r.model && last.tag == r.tag => last.count += 1,
            _ => batches.push(Batch {
                model: r.model,
                tag: r.tag,
                offset: k as u32,
                count: 1,
            }),
        }
        for v in r.xf.p.iter().chain(&r.xf.q).chain(&r.xf.s) {
            buf.extend_from_slice(&(*v as f32).to_le_bytes());
        }
        buf.extend_from_slice(&r.source.to_le_bytes());
    }
    let mut model_ids: Vec<i64> = batches.iter().map(|b| b.model).collect();
    model_ids.dedup();
    let names = names_of(conn, model_ids.iter().copied())?;
    let models = model_ids
        .into_iter()
        .map(|sno| ModelRef {
            sno,
            name: names.get(&sno).cloned().unwrap_or_default(),
        })
        .collect();
    let zone_sets = tags
        .iter()
        .filter_map(|t| t.key.strip_prefix("zone:").map(str::to_string))
        .collect();

    let points = std::mem::take(&mut b.points)
        .into_iter()
        .map(|(mut pt, tag, chain)| {
            pt.tag = b.tag_keys[tag as usize].clone();
            pt.chain = b.chains[chain as usize].clone();
            pt
        })
        .collect();
    let area = Area {
        points,
        spec: spec.clone(),
        title,
        interior,
        bounds,
        tiles,
        tags,
        chains: std::mem::take(&mut b.chains),
        sources,
        instance_count: raw.len(),
        batches,
        models,
        labels,
        zone_sets,
        terrain_materials,
        problems: std::mem::take(&mut b.problems),
        build_ms: t0.elapsed().as_millis(),
        instances: buf,
    };
    log::info!(
        target: "map",
        "area ready: {} tiles, {} instances of {} models, {} labels ({} ms)",
        area.tiles.len(),
        area.instance_count,
        area.models.len(),
        area.labels.len(),
        area.build_ms
    );
    Ok(area)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put_f32(buf: &mut Vec<u8>, v: &[f32]) {
        for x in v {
            buf.extend_from_slice(&x.to_le_bytes());
        }
    }

    #[test]
    fn reads_instance_groups() {
        // one group of two instances at offset 0, its instance array at 64
        let mut pay = Vec::new();
        pay.extend_from_slice(&9031i32.to_le_bytes());
        pay.resize(32, 0);
        pay.extend_from_slice(&64i32.to_le_bytes());
        pay.extend_from_slice(&(2 * 88i32).to_le_bytes());
        pay.resize(64, 0);
        for (x, s) in [(1.0f32, 1.0f32), (5.0, 2.0)] {
            let start = pay.len();
            put_f32(&mut pay, &[0.0, 0.0, 0.0, 1.0, x, 2.0, 3.0, s, s, s]);
            pay.resize(start + 80, 0);
            // snoDebugMarkerSet: the first instance came from set 9040
            let from: i32 = if x == 1.0 { 9040 } else { -1 };
            pay.extend_from_slice(&from.to_le_bytes());
            pay.resize(start + 88, 0);
        }
        let got = instance_groups(&pay, &[(0, 64)]);
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].model, 9031);
        assert_eq!(got[0].xf.p, [1.0, 2.0, 3.0]);
        assert_eq!(got[1].xf.p, [5.0, 2.0, 3.0]);
        assert_eq!(got[1].xf.s, [2.0; 3]);
        assert_eq!(got[1].xf.q, [0.0, 0.0, 0.0, 1.0]);
        assert_eq!((got[0].from_set, got[1].from_set), (9040, 0));
        // ranges past the end are skipped, not read
        assert!(instance_groups(&pay, &[(0, 1000)]).is_empty());
        assert!(instance_groups(&pay[..100], &[(0, 64)]).is_empty());
    }

    #[test]
    fn merged_instances_follow_their_source_layer() {
        let cs = ChunkSet {
            sno: 9050,
            xf: Transform::IDENTITY,
            tag: 1,
            chain: 0,
            merged: true,
            scene: 2,
        };
        let inst = |from_set| ChunkInstance {
            model: 9031,
            xf: Transform::IDENTITY,
            from_set,
        };
        // tile 2: prefab 9061 came from quest layer tag 7 (chain 4); tile 3 has it under tag 8
        let layers = HashMap::from([((2, 9061), (7, 4)), ((3, 9061), (8, 5))]);
        let static_tag = 0;
        assert_eq!(
            origin(&cs, &inst(9061), static_tag, Some(&layers)),
            (7, 4, 9061)
        );
        // the Merged set's own props and sets no other layer reaches stay base scenery
        assert_eq!(
            origin(&cs, &inst(9050), static_tag, Some(&layers)),
            (0, 0, 9050)
        );
        assert_eq!(
            origin(&cs, &inst(9062), static_tag, Some(&layers)),
            (0, 0, 9062)
        );
        assert_eq!(
            origin(&cs, &inst(0), static_tag, Some(&layers)),
            (0, 0, 9050)
        );
        // a layer's own chunks keep its tag
        assert_eq!(origin(&cs, &inst(9061), 1, None), (1, 0, 9050));
    }

    #[test]
    fn snaps_areas_to_the_tile_grid() {
        assert_eq!(
            AreaSpec::around(1, -390.0, -225.0, 5),
            AreaSpec::World {
                world: 1,
                x0: -672.0,
                y0: -480.0,
                nx: 5,
                ny: 5
            }
        );
        let AreaSpec::World { nx, .. } = AreaSpec::around(1, 0.0, 0.0, 40) else {
            panic!()
        };
        assert_eq!(nx, MAX_TILES);
    }

    #[test]
    fn labels_tags() {
        assert_eq!(layer_of("Somewhere (Game)"), "Game");
        assert_eq!(layer_of("No layer"), "");
        assert!(tag_label("zone:Somewhere (Public)").1);
        assert!(!tag_label("zone:Somewhere (Props)").1);
        assert!(tag_label("layer:Props").1);
        assert!(!tag_label("layer:QST_Somewhere_01").1);
        assert!(!tag_label("layer:Theme_Gore").1);
    }

    #[test]
    fn reads_lists_in_any_shape() {
        #[derive(Deserialize)]
        struct T {
            #[serde(default, deserialize_with = "list")]
            v: Vec<V3>,
        }
        let parse = |s: &str| serde_json::from_str::<T>(s).unwrap().v.len();
        assert_eq!(parse(r#"{"v": [{"x": 1}, {"y": 2}]}"#), 2);
        assert_eq!(parse(r#"{"v": {"x": 1}}"#), 1);
        assert_eq!(parse(r#"{"v": null}"#), 0);
        assert_eq!(parse(r#"{}"#), 0);
    }
}
