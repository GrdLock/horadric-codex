//! Finding places for the map by name: worlds, subzones, level areas and scenes (by internal name, in-game name
//! or SNO id), and where each one lies: the world tiles it covers and the global markers that name it.
//!
//! - A level area is found in the tiles whose `tSceneSpec.snoLevelArea` names it, and in the tiles of scenes whose
//!   level-area grid (`tLevelAreaGrid.arSnos`) lists it; global markers carry their own `snoLevelArea`.
//! - A subzone is found in the tiles whose `tSceneSpec.arSubzones` list it, and through its `arLevelAreas`.
//! - A scene is found in the tiles that use it; a scene no world uses opens on its own.

use std::cmp::Reverse;
use std::collections::{BTreeMap, HashSet};

use anyhow::{Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::assets::Assets;
use crate::geom::PrTransform;
use crate::map::{TILE, list};
use crate::placement::GlobalMarker;

/// The groups the finder searches, in the order hits of equal quality are listed.
pub const PLACE_GROUPS: [&str; 4] = ["World", "Subzone", "LevelArea", "Scene"];

/// A file that names a place.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaceHit {
    pub sno: i64,
    pub group: String,
    pub name: String,
    /// In-game name, with StringList markup kept.
    pub display: Option<String>,
}

/// Where a place lies in one world.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaceSpot {
    pub world: i64,
    pub world_name: String,
    /// Origins (x, y) of the tiles the place covers; empty for a whole world.
    pub tiles: Vec<[f64; 2]>,
    /// Global markers in the place (x, y, z).
    pub points: Vec<[f64; 3]>,
    /// x0, y0, x1, y1 around the tiles and points.
    pub bounds: [f64; 4],
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaceLocation {
    pub place: PlaceHit,
    /// The worlds that hold the place, most tiles first. A World place has one spot with no tiles.
    pub spots: Vec<PlaceSpot>,
    /// A scene that no world uses as a tile: it opens on its own.
    pub standalone_scene: bool,
    /// Worlds linked to the place that have no tile or marker of it (generated worlds, a zone's primary world).
    pub other_worlds: Vec<WorldName>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorldName {
    pub sno: i64,
    pub name: String,
}

fn escape_like(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// A display name without its StringList markup (`{c_gold}`, `{/c}`, `{icon:…}`) and control characters.
pub(crate) fn plain(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut depth = 0u32;
    for c in s.chars() {
        match c {
            '{' => depth += 1,
            '}' if depth > 0 => depth -= 1,
            _ if depth > 0 || c.is_control() => {}
            _ => out.push(c),
        }
    }
    out.trim().to_owned()
}

/// How well `text` matches `q` (lowercase): 0 equal, 1 starts with it, 2 at a word start, 3 anywhere, 4 not at all.
fn quality(text: &str, q: &str) -> u8 {
    let t = text.to_lowercase();
    if t == q {
        0
    } else if t.starts_with(q) {
        1
    } else if let Some(i) = t.find(q) {
        let before = t[..i].chars().last();
        if matches!(before, Some('_' | ' ' | '-' | '(')) {
            2
        } else {
            3
        }
    } else {
        4
    }
}

fn group_rank(group: &str) -> usize {
    PLACE_GROUPS
        .iter()
        .position(|g| g.eq_ignore_ascii_case(group))
        .unwrap_or(PLACE_GROUPS.len())
}

/// Worlds, subzones, level areas and scenes whose name or in-game name contains `query`, or whose SNO id it is;
/// best matches first.
pub fn find_places(conn: &Connection, query: &str, limit: usize) -> Result<Vec<PlaceHit>> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let like = format!("%{}%", escape_like(q));
    let id: i64 = q.parse().unwrap_or(i64::MIN);
    let mut stmt = conn.prepare_cached(
        // grp first, so only the four groups' rows are read (through file(grp, name)), not every file
        "SELECT f.sno, g.name, f.name, f.display FROM grp g CROSS JOIN file f
         WHERE f.grp = g.id AND g.name IN ('World', 'Subzone', 'LevelArea', 'Scene') AND f.name <> 'Axe Bad Data'
           AND (f.sno = ?2 OR f.name LIKE ?1 ESCAPE '\\' OR f.display LIKE ?1 ESCAPE '\\')
         ORDER BY CASE g.name WHEN 'World' THEN 0 WHEN 'Subzone' THEN 1 WHEN 'LevelArea' THEN 2 ELSE 3 END,
                  length(f.name)
         LIMIT 3000",
    )?;
    let rows = stmt.query_map(params![like, id], |r| {
        Ok(PlaceHit {
            sno: r.get(0)?,
            group: r.get(1)?,
            name: r.get(2)?,
            display: r.get(3)?,
        })
    })?;
    let lower = q.to_lowercase();
    let mut hits: Vec<(u8, PlaceHit)> = Vec::new();
    let mut seen = HashSet::new();
    for hit in rows {
        let hit = hit?;
        if !seen.insert(hit.sno) {
            continue;
        }
        let shown = hit.display.as_deref().map(plain);
        let q_name = quality(&hit.name, &lower);
        let q_display = shown.as_deref().map_or(4, |d| quality(d, &lower));
        let best = if hit.sno == id {
            0
        } else {
            q_name.min(q_display)
        };
        hits.push((best, hit));
    }
    hits.sort_by(|(qa, a), (qb, b)| {
        (qa, group_rank(&a.group), a.name.len(), &a.name).cmp(&(
            qb,
            group_rank(&b.group),
            b.name.len(),
            &b.name,
        ))
    });
    Ok(hits.into_iter().take(limit).map(|(_, h)| h).collect())
}

#[derive(Debug, Default, Deserialize)]
struct Ref {
    #[serde(rename = "__raw__", default)]
    sno: i64,
}

#[derive(Debug, Default, Deserialize)]
struct WorldDoc {
    #[serde(rename = "ptServerData", default, deserialize_with = "list")]
    server: Vec<ServerData>,
}

#[derive(Debug, Default, Deserialize)]
struct ServerData {
    #[serde(rename = "ptSceneChunks", default, deserialize_with = "list")]
    chunks: Vec<Chunk>,
}

#[derive(Debug, Default, Deserialize)]
struct Chunk {
    #[serde(default)]
    snoname: Option<Ref>,
    #[serde(default)]
    transform: Option<PrTransform>,
    #[serde(rename = "tSceneSpec", default)]
    spec: Option<Spec>,
}

#[derive(Debug, Default, Deserialize)]
struct Spec {
    #[serde(rename = "snoLevelArea", default)]
    level_area: Option<Ref>,
    #[serde(rename = "arSubzones", default, deserialize_with = "list")]
    subzones: Vec<SubzoneRel>,
}

#[derive(Debug, Default, Deserialize)]
struct SubzoneRel {
    #[serde(rename = "snoSubzone", default)]
    subzone: Option<Ref>,
}

fn place_of(conn: &Connection, sno: i64) -> Result<PlaceHit> {
    let hit = conn
        .prepare_cached(
            "SELECT f.sno, g.name, f.name, f.display FROM file f JOIN grp g ON g.id = f.grp WHERE f.sno = ?1 LIMIT 1",
        )?
        .query_row([sno], |r| {
            Ok(PlaceHit {
                sno: r.get(0)?,
                group: r.get(1)?,
                name: r.get(2)?,
                display: r.get(3)?,
            })
        })
        .optional()?;
    match hit {
        None => bail!("{sno} isn't in this export"),
        Some(h) if group_rank(&h.group) == PLACE_GROUPS.len() => {
            bail!(
                "{}/{} isn't a world, zone, level area or scene",
                h.group,
                h.name
            )
        }
        Some(h) => Ok(h),
    }
}

/// SNO ids of the `group` files that reference any of `targets`.
fn referrers(conn: &Connection, targets: &HashSet<i64>, group: &str) -> Result<Vec<(i64, String)>> {
    if targets.is_empty() {
        return Ok(Vec::new());
    }
    let list = serde_json::to_string(&targets.iter().collect::<Vec<_>>())?;
    let mut stmt = conn.prepare_cached(
        "SELECT DISTINCT f.sno, f.name FROM sno_ref r JOIN file f ON f.id = r.src JOIN grp g ON g.id = f.grp
         WHERE r.dst IN (SELECT value FROM json_each(?1)) AND g.name = ?2",
    )?;
    let rows = stmt.query_map(params![list, group], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// SNO ids of the `group` files that `src` references.
fn targets_of(conn: &Connection, src: i64, group: &str) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare_cached(
        "SELECT DISTINCT r.dst FROM file f JOIN sno_ref r ON r.src = f.id
         JOIN file t ON t.sno = r.dst JOIN grp g ON g.id = t.grp
         WHERE f.sno = ?1 AND g.name = ?2",
    )?;
    let rows = stmt.query_map(params![src, group], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn world_name(conn: &Connection, world: i64) -> Result<String> {
    Ok(conn
        .prepare_cached("SELECT name FROM file WHERE sno = ?1 LIMIT 1")?
        .query_row([world], |r| r.get(0))
        .optional()?
        .unwrap_or_else(|| world.to_string()))
}

fn bounds_of(tiles: &[[f64; 2]], points: &[[f64; 3]]) -> [f64; 4] {
    let mut b = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for t in tiles {
        b = [
            b[0].min(t[0]),
            b[1].min(t[1]),
            b[2].max(t[0] + TILE),
            b[3].max(t[1] + TILE),
        ];
    }
    for p in points {
        b = [
            b[0].min(p[0]),
            b[1].min(p[1]),
            b[2].max(p[0]),
            b[3].max(p[1]),
        ];
    }
    if b[0].is_finite() { b } else { [0.0; 4] }
}

/// Where the place `sno` lies: the world tiles it covers and its global markers, per world.
pub fn locate_place(
    assets: &Assets,
    conn: &Connection,
    globals: Option<&[GlobalMarker]>,
    sno: i64,
) -> Result<PlaceLocation> {
    let place = place_of(conn, sno)?;
    if place.group.eq_ignore_ascii_case("World") {
        return Ok(PlaceLocation {
            spots: vec![PlaceSpot {
                world: sno,
                world_name: place.name.clone(),
                tiles: Vec::new(),
                points: Vec::new(),
                bounds: [0.0; 4],
            }],
            place,
            standalone_scene: false,
            other_worlds: Vec::new(),
        });
    }

    let mut scenes = HashSet::new();
    let mut areas = HashSet::new();
    let mut zones = HashSet::new();
    match place.group.as_str() {
        "Scene" => {
            scenes.insert(sno);
        }
        "LevelArea" => {
            areas.insert(sno);
        }
        _ => {
            zones.insert(sno);
            areas.extend(targets_of(conn, sno, "LevelArea")?);
        }
    }
    // scenes whose level-area grid lists one of the areas
    scenes.extend(
        referrers(conn, &areas, "Scene")?
            .into_iter()
            .map(|(s, _)| s),
    );

    // the worlds that can hold them: those referencing a scene, area or zone, and those of matching global markers
    let mut wanted: HashSet<i64> = scenes.clone();
    wanted.extend(&areas);
    wanted.extend(&zones);
    let mut worlds: BTreeMap<i64, String> =
        referrers(conn, &wanted, "World")?.into_iter().collect();
    let in_place = |g: &&GlobalMarker| g.level_area.is_some_and(|a| areas.contains(&a));
    // a zone names its primary world
    for &z in &zones {
        for w in targets_of(conn, z, "World")? {
            if let std::collections::btree_map::Entry::Vacant(e) = worlds.entry(w) {
                e.insert(world_name(conn, w)?);
            }
        }
    }
    for g in globals.unwrap_or(&[]).iter().filter(in_place) {
        if let Some(w) = g.world
            && let std::collections::btree_map::Entry::Vacant(e) = worlds.entry(w)
        {
            e.insert(world_name(conn, w)?);
        }
    }

    let mut spots = Vec::new();
    let mut other_worlds = Vec::new();
    for (world, name) in worlds {
        let mut tiles = Vec::new();
        if let Some((_, doc)) = assets.json::<WorldDoc>(world)? {
            for c in doc
                .server
                .into_iter()
                .next()
                .map(|s| s.chunks)
                .unwrap_or_default()
            {
                let (Some(scene), Some(t)) = (c.snoname, c.transform) else {
                    continue;
                };
                let spec = c.spec.unwrap_or_default();
                let hit = scenes.contains(&scene.sno)
                    || spec.level_area.is_some_and(|a| areas.contains(&a.sno))
                    || spec
                        .subzones
                        .iter()
                        .any(|z| z.subzone.as_ref().is_some_and(|z| zones.contains(&z.sno)));
                if hit {
                    tiles.push([t.wp.x, t.wp.y]);
                }
            }
        }
        let points: Vec<[f64; 3]> = globals
            .unwrap_or(&[])
            .iter()
            .filter(in_place)
            .filter(|g| g.world == Some(world))
            .filter_map(|g| g.pos.map(|p| [p.x, p.y, p.z]))
            .collect();
        if tiles.is_empty() && points.is_empty() {
            other_worlds.push(WorldName { sno: world, name });
            continue;
        }
        tiles.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        tiles.dedup();
        spots.push(PlaceSpot {
            world,
            world_name: name,
            bounds: bounds_of(&tiles, &points),
            tiles,
            points,
        });
    }
    spots.sort_by_key(|s| Reverse(s.tiles.len() + s.points.len()));
    let standalone_scene = place.group.eq_ignore_ascii_case("Scene") && spots.is_empty();
    Ok(PlaceLocation {
        place,
        spots,
        standalone_scene,
        other_worlds,
    })
}
