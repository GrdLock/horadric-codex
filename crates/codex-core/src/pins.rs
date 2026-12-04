//! Your own pins on the map: layers of rows (a place name, a file name or coordinates, plus any other columns) matched
//! to spots in a world. Layers live in `<home>/pins/<id>.json` (they name game places, so never in the repo) and
//! export or import as one file.
//!
//! Matching tries, in order: coordinates, a file key (SNO or Group/Name), strongholds (quests named `CMP_*` by their
//! in-game name, placed at their subzone), waypoints (global markers, by their level area's in-game name), places
//! (worlds, subzones, level areas, scenes by name or in-game name) and placed actors (by name or in-game name).

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::assets::{Assets, SharedPayloads};
use crate::entity::{self, Target};
use crate::map::TILE;
use crate::mapfind;
use crate::placement::GlobalMarker;
use crate::source::Source;

pub const PINS_DIR: &str = "pins";
/// What an exported layer file says it is.
pub const FORMAT: &str = "horadric-codex-pins/1";
const MAX_PINS: usize = 5_000;
const MAX_COLUMNS: usize = 40;
const MAX_CANDIDATES: usize = 8;

/// A file a pin links to.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PinRef {
    pub sno: i64,
    pub group: String,
    pub name: String,
    #[serde(default)]
    pub display: Option<String>,
}

impl PinRef {
    fn of(t: &Target) -> Option<PinRef> {
        Some(PinRef {
            sno: t.sno?,
            group: t.group.clone()?,
            name: t.name.clone()?,
            display: t.display.clone(),
        })
    }
}

/// Where a row landed.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Spot {
    /// coordinates / file / stronghold / waypoint / place / actor.
    pub kind: String,
    /// What it matched, in words ("Stronghold Hope's Light").
    pub label: String,
    pub world: i64,
    pub world_name: String,
    pub p: [f64; 3],
    /// The file it matched, when there is one.
    #[serde(default)]
    pub target: Option<PinRef>,
    /// Quests, areas and the like that belong to the spot.
    #[serde(default)]
    pub links: Vec<PinRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    pub values: Vec<String>,
    /// None while unmatched (kept so the row isn't lost).
    #[serde(default)]
    pub spot: Option<Spot>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PinLayer {
    #[serde(default)]
    pub format: String,
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default = "yes")]
    pub on: bool,
    pub columns: Vec<String>,
    /// The column holding the place name, file name or coordinates.
    #[serde(default)]
    pub key_column: usize,
    pub pins: Vec<Pin>,
    #[serde(default)]
    pub color_by: Option<usize>,
    #[serde(default)]
    pub label_by: Option<usize>,
    #[serde(default)]
    pub connect_by: Option<usize>,
    #[serde(default)]
    pub created: i64,
}

fn yes() -> bool {
    true
}

fn dir(home: &Path) -> PathBuf {
    home.join(PINS_DIR)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// Every saved layer, oldest first.
pub fn list(home: &Path) -> Result<Vec<PinLayer>> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir(home)) else {
        return Ok(out);
    };
    for e in entries.flatten() {
        let path = e.path();
        if path.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        match std::fs::read_to_string(&path)
            .map_err(anyhow::Error::from)
            .and_then(|t| Ok(serde_json::from_str::<PinLayer>(&t)?))
        {
            Ok(l) => out.push(l),
            Err(e) => log::warn!(target: "places", "skipped pin layer {}: {e:#}", path.display()),
        }
    }
    out.sort_by(|a, b| a.created.cmp(&b.created).then_with(|| a.name.cmp(&b.name)));
    Ok(out)
}

fn check(layer: &PinLayer) -> Result<()> {
    if layer.name.trim().is_empty() {
        bail!("a pin layer needs a name");
    }
    if layer.pins.len() > MAX_PINS {
        bail!("a layer holds at most {MAX_PINS} pins");
    }
    if layer.columns.is_empty() || layer.columns.len() > MAX_COLUMNS {
        bail!("a layer needs 1 to {MAX_COLUMNS} columns");
    }
    let n = layer.columns.len();
    for c in [
        Some(layer.key_column),
        layer.color_by,
        layer.label_by,
        layer.connect_by,
    ]
    .into_iter()
    .flatten()
    {
        if c >= n {
            bail!("column {c} isn't one of the layer's {n} columns");
        }
    }
    Ok(())
}

/// Saves a layer (a new id when its id is empty) and returns it as saved.
pub fn save(home: &Path, mut layer: PinLayer) -> Result<PinLayer> {
    check(&layer)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    if layer.id.is_empty() {
        let slug: String = crate::util::slugify(&layer.name).chars().take(40).collect();
        layer.id = format!(
            "{}-{:x}",
            if slug.is_empty() {
                "pins"
            } else {
                slug.as_str()
            },
            now.as_nanos() & 0xffff_ffff
        );
        layer.id = layer.id.trim_start_matches('-').to_string();
    }
    if !valid_id(&layer.id) {
        bail!("not a pin layer id: {}", layer.id);
    }
    if layer.created == 0 {
        layer.created = now.as_secs() as i64;
    }
    layer.format = FORMAT.to_string();
    std::fs::create_dir_all(dir(home))?;
    crate::util::write_atomic(
        &dir(home).join(format!("{}.json", layer.id)),
        serde_json::to_string_pretty(&layer)?.as_bytes(),
    )?;
    Ok(layer)
}

pub fn remove(home: &Path, id: &str) -> Result<()> {
    if !valid_id(id) {
        bail!("not a pin layer id: {id}");
    }
    match std::fs::remove_file(dir(home).join(format!("{id}.json"))) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// Reads an exported layer and saves it as a new one (a fresh id, so it never overwrites).
pub fn import(home: &Path, text: &str) -> Result<PinLayer> {
    let mut layer: PinLayer = serde_json::from_str(text).context("this isn't a pin layer file")?;
    if !layer.format.is_empty() && !layer.format.starts_with("horadric-codex-pins/") {
        bail!("this isn't a pin layer file ({})", layer.format);
    }
    layer.id = String::new();
    layer.created = 0;
    save(home, layer)
}

/// A layer as one file to share.
pub fn export(layer: &PinLayer) -> Result<String> {
    let mut l = layer.clone();
    l.format = FORMAT.to_string();
    Ok(serde_json::to_string_pretty(&l)?)
}

// ---- matching ------------------------------------------------------------------------------------------------

/// How one row matched.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RowMatch {
    pub row: usize,
    pub query: String,
    /// matched / ambiguous / unmatched.
    pub status: &'static str,
    /// Best first; the first is used unless the review picks another.
    pub candidates: Vec<Spot>,
}

/// Lower-case letters and digits only, markup left out: "Hope's Light" and "hopes light" match.
fn norm(s: &str) -> String {
    mapfind::plain(s)
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn parse_coords(q: &str) -> Option<[f64; 3]> {
    let v: Vec<f64> = q
        .split(|c: char| c == ',' || c == ';' || c.is_whitespace())
        .filter(|s| !s.is_empty())
        .map(|s| s.parse::<f64>())
        .collect::<std::result::Result<_, _>>()
        .ok()?;
    match v[..] {
        [x, y] => Some([x, y, 0.0]),
        [x, y, z] => Some([x, y, z]),
        _ => None,
    }
}

struct Matcher<'a> {
    conn: &'a Connection,
    src: &'a Source,
    assets: Assets<'a>,
    globals: Option<&'a [GlobalMarker]>,
    world_hint: Option<i64>,
    /// norm(in-game name) → stronghold quests.
    strongholds: HashMap<String, Vec<i64>>,
    /// norm(level area in-game name) → waypoint global markers.
    waypoints: HashMap<String, Vec<usize>>,
    places: HashMap<i64, Vec<(i64, String, [f64; 3])>>,
    names: HashMap<i64, String>,
}

impl Matcher<'_> {
    fn target(&self, sno: i64) -> Result<Option<PinRef>> {
        Ok(entity::target_of(self.conn, sno)?
            .as_ref()
            .and_then(PinRef::of))
    }

    fn world_name(&mut self, w: i64) -> Result<String> {
        if let Some(n) = self.names.get(&w) {
            return Ok(n.clone());
        }
        let n = entity::target_of(self.conn, w)?
            .and_then(|t| t.name)
            .unwrap_or_else(|| w.to_string());
        self.names.insert(w, n.clone());
        Ok(n)
    }

    /// The middle of a place in each world it lies in (the tiles it covers, else its global markers).
    fn place_spots(&mut self, sno: i64) -> Result<Vec<(i64, String, [f64; 3])>> {
        if let Some(s) = self.places.get(&sno) {
            return Ok(s.clone());
        }
        let loc = mapfind::locate_place(&self.assets, self.conn, self.globals, sno)?;
        let mut out = Vec::new();
        for s in loc.spots {
            let p = if !s.tiles.is_empty() {
                let n = s.tiles.len() as f64;
                let (x, y) = s
                    .tiles
                    .iter()
                    .fold((0.0, 0.0), |(x, y), t| (x + t[0], y + t[1]));
                [x / n + TILE / 2.0, y / n + TILE / 2.0, 0.0]
            } else if !s.points.is_empty() {
                let n = s.points.len() as f64;
                let (x, y, z) = s.points.iter().fold((0.0, 0.0, 0.0), |(x, y, z), p| {
                    (x + p[0], y + p[1], z + p[2])
                });
                [x / n, y / n, z / n]
            } else {
                continue;
            };
            out.push((s.world, s.world_name, p));
        }
        self.places.insert(sno, out.clone());
        Ok(out)
    }

    /// Quests that reference a place, strongholds first.
    fn quests_of(&self, sno: i64) -> Result<Vec<PinRef>> {
        let snos: Vec<i64> = self
            .conn
            .prepare_cached(
                "SELECT DISTINCT s.sno FROM sno_ref r JOIN file s ON s.id = r.src JOIN grp g ON g.id = s.grp
                 WHERE r.dst = ?1 AND g.name = 'Quest' ORDER BY (s.name LIKE 'CMP\\_%' ESCAPE '\\') DESC, s.name LIMIT 4",
            )?
            .query_map([sno], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(snos
            .into_iter()
            .filter_map(|s| self.target(s).ok().flatten())
            .collect())
    }

    fn place_candidates(
        &mut self,
        sno: i64,
        kind: &str,
        label: String,
        mut links: Vec<PinRef>,
    ) -> Result<Vec<Spot>> {
        let target = self.target(sno)?;
        if links.is_empty() {
            links = self.quests_of(sno)?;
        }
        Ok(self
            .place_spots(sno)?
            .into_iter()
            .map(|(world, world_name, p)| Spot {
                kind: kind.to_string(),
                label: label.clone(),
                world,
                world_name,
                p,
                target: target.clone(),
                links: links.clone(),
            })
            .collect())
    }

    fn actor_candidates(&mut self, sno: i64) -> Result<Vec<Spot>> {
        let target = self.target(sno)?;
        let label = format!(
            "Actor {}",
            target
                .as_ref()
                .map(|t| t
                    .display
                    .as_deref()
                    .map(mapfind::plain)
                    .unwrap_or_else(|| t.name.clone()))
                .unwrap_or_default()
        );
        let mut out = Vec::new();
        for g in self.globals.unwrap_or(&[]) {
            if g.actor == Some(sno)
                && let (Some(w), Some(p)) = (g.world, g.pos)
            {
                let world_name = self.world_name(w)?;
                out.push(Spot {
                    kind: "actor".into(),
                    label: label.clone(),
                    world: w,
                    world_name,
                    p: [p.x, p.y, p.z],
                    target: target.clone(),
                    links: Vec::new(),
                });
            }
        }
        Ok(out)
    }

    fn candidates(&mut self, q: &str) -> Result<Vec<Spot>> {
        let q = q.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        if let Some(p) = parse_coords(q) {
            let Some(w) = self.world_hint else {
                return Ok(Vec::new());
            };
            let world_name = self.world_name(w)?;
            return Ok(vec![Spot {
                kind: "coordinates".into(),
                label: format!("x {:.1}, y {:.1}", p[0], p[1]),
                world: w,
                world_name,
                p,
                target: None,
                links: Vec::new(),
            }]);
        }
        // a file key
        if (q.contains('/') || q.parse::<i64>().is_ok())
            && let Some(sno) = entity::resolve(self.conn, q)?
            && let Some(t) = self.target(sno)?
        {
            return match t.group.as_str() {
                "Actor" => self.actor_candidates(sno),
                "Quest" => self.stronghold(sno),
                _ => self.place_candidates(
                    sno,
                    "file",
                    format!("{}/{}", t.group, t.name),
                    Vec::new(),
                ),
            };
        }
        let key = norm(q);
        let mut out = Vec::new();
        if let Some(quests) = self.strongholds.get(&key).cloned() {
            for s in quests {
                out.extend(self.stronghold(s)?);
            }
        }
        if out.is_empty()
            && let Some(idx) = self.waypoints.get(&key).cloned()
        {
            for i in idx {
                let g = &self.globals.unwrap_or(&[])[i];
                let (Some(w), Some(p)) = (g.world, g.pos) else {
                    continue;
                };
                let world_name = self.world_name(w)?;
                let area = g.level_area.map(|a| self.target(a)).transpose()?.flatten();
                out.push(Spot {
                    kind: "waypoint".into(),
                    label: format!("Waypoint {q}"),
                    world: w,
                    world_name,
                    p: [p.x, p.y, p.z],
                    target: g.actor.map(|a| self.target(a)).transpose()?.flatten(),
                    links: area.into_iter().collect(),
                });
            }
        }
        if out.is_empty() {
            let hits = mapfind::find_places(self.conn, q, 40)?;
            for h in hits
                .into_iter()
                .filter(|h| norm(h.display.as_deref().unwrap_or("")) == key || norm(&h.name) == key)
                .take(MAX_CANDIDATES)
            {
                let label = format!(
                    "{} {}",
                    h.group,
                    h.display
                        .as_deref()
                        .map(mapfind::plain)
                        .unwrap_or(h.name.clone())
                );
                out.extend(self.place_candidates(h.sno, "place", label, Vec::new())?);
            }
        }
        if out.is_empty() {
            let actors: Vec<i64> = self
                .conn
                .prepare_cached(
                    "SELECT f.sno FROM file f JOIN grp g ON g.id = f.grp
                     WHERE g.name = 'Actor' AND (f.name = ?1 COLLATE NOCASE OR f.display = ?1 COLLATE NOCASE) LIMIT 5",
                )?
                .query_map([q], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            for a in actors {
                out.extend(self.actor_candidates(a)?);
            }
        }
        // the hinted world first, then as found
        if let Some(w) = self.world_hint {
            out.sort_by_key(|s| s.world != w);
        }
        out.truncate(MAX_CANDIDATES);
        Ok(out)
    }

    /// A stronghold: its quest's start marker (`tMarkerHandleStartLocation`), else the middle of the subzone its
    /// quest chain (same name) names.
    fn stronghold(&mut self, quest: i64) -> Result<Vec<Spot>> {
        let qt = self.target(quest)?;
        let label = format!(
            "Stronghold {}",
            qt.as_ref()
                .and_then(|t| t.display.as_deref())
                .map(mapfind::plain)
                .unwrap_or_default()
        );
        let zones: Vec<i64> = self
            .conn
            .prepare_cached(
                "SELECT DISTINCT r.dst FROM file q JOIN file c ON c.name = q.name COLLATE NOCASE
                 JOIN grp g ON g.id = c.grp AND g.name IN ('Quest', 'QuestChain')
                 JOIN sno_ref r ON r.src = c.id JOIN path p ON p.id = r.path
                 WHERE q.sno = ?1 AND p.path = '.snoSubzone'",
            )?
            .query_map([quest], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let mut links: Vec<PinRef> = qt.iter().cloned().collect();
        for z in &zones {
            links.extend(self.target(*z)?);
        }
        let start: Option<(i64, i64)> = self
            .conn
            .prepare_cached(
                "SELECT m.marker_set, m.nid FROM marker_ref m JOIN file q ON q.id = m.src JOIN path p ON p.id = m.path
                 WHERE q.sno = ?1 AND p.path = '.tMarkerHandleStartLocation' LIMIT 1",
            )?
            .query_row([quest], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        if let Some((set, nid)) = start
            && let Ok((world, p)) = crate::nearspot::marker_spot(self.conn, self.src, set, nid)
        {
            let world_name = self.world_name(world)?;
            return Ok(vec![Spot {
                kind: "stronghold".into(),
                label,
                world,
                world_name,
                p,
                target: qt,
                links,
            }]);
        }
        let mut out = Vec::new();
        for z in zones {
            out.extend(self.place_candidates(z, "stronghold", label.clone(), links.clone())?);
        }
        Ok(out)
    }
}

/// Matches each row's key text to spots. `world_hint` places bare coordinates and orders candidates.
pub fn match_rows(
    conn: &Connection,
    src: &Source,
    globals: Option<&[GlobalMarker]>,
    world_hint: Option<i64>,
    keys: &[String],
) -> Result<Vec<RowMatch>> {
    let shared = SharedPayloads::default();
    let mut strongholds: HashMap<String, Vec<i64>> = HashMap::new();
    for (sno, display) in conn
        .prepare(
            "SELECT f.sno, f.display FROM file f JOIN grp g ON g.id = f.grp
             WHERE g.name = 'Quest' AND f.name LIKE 'CMP\\_%' ESCAPE '\\' AND f.display IS NOT NULL",
        )?
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?
    {
        strongholds.entry(norm(&display)).or_default().push(sno);
    }
    let mut waypoints: HashMap<String, Vec<usize>> = HashMap::new();
    let mut area_names: BTreeMap<i64, Option<String>> = BTreeMap::new();
    for (i, g) in globals.unwrap_or(&[]).iter().enumerate() {
        if g.data.as_deref() != Some("Waypoint") {
            continue;
        }
        let Some(a) = g.level_area else { continue };
        let name = match area_names.get(&a) {
            Some(n) => n.clone(),
            None => {
                let n: Option<String> = conn
                    .query_row("SELECT display FROM file WHERE sno = ?1", [a], |r| r.get(0))
                    .optional()?
                    .flatten();
                area_names.insert(a, n.clone());
                n
            }
        };
        if let Some(n) = name {
            waypoints.entry(norm(&n)).or_default().push(i);
        }
    }
    let mut m = Matcher {
        conn,
        src,
        assets: Assets::new(conn, src, None, &shared),
        globals,
        world_hint,
        strongholds,
        waypoints,
        places: HashMap::new(),
        names: HashMap::new(),
    };
    let mut out = Vec::with_capacity(keys.len());
    for (row, q) in keys.iter().enumerate() {
        let candidates = m.candidates(q)?;
        // one spot, or several of one place in different worlds with the hinted world first
        let distinct: std::collections::HashSet<String> = candidates
            .iter()
            .map(|c| format!("{}:{:.0},{:.0}", c.world, c.p[0], c.p[1]))
            .collect();
        let status = match (candidates.len(), distinct.len()) {
            (0, _) => "unmatched",
            (_, 1) => "matched",
            _ if world_hint
                .is_some_and(|w| candidates.iter().filter(|c| c.world == w).count() == 1) =>
            {
                "matched"
            }
            _ => "ambiguous",
        };
        out.push(RowMatch {
            row,
            query: q.clone(),
            status,
            candidates,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_coordinates() {
        assert_eq!(norm("Hope's  Light"), norm("hopes light"));
        assert_eq!(norm("{c_gold}Test Keep{/c}"), "testkeep");
        assert_eq!(parse_coords("12.5, -3"), Some([12.5, -3.0, 0.0]));
        assert_eq!(parse_coords("1 2 3"), Some([1.0, 2.0, 3.0]));
        assert_eq!(parse_coords("Test Keep"), None);
    }

    #[test]
    fn layers_round_trip() {
        let home = tempfile::tempdir().unwrap();
        let layer = PinLayer {
            format: String::new(),
            id: String::new(),
            name: "Test pins".into(),
            on: true,
            columns: vec!["Place".into(), "Code".into()],
            key_column: 0,
            pins: vec![Pin {
                values: vec!["Test Keep".into(), "42".into()],
                spot: None,
            }],
            color_by: Some(1),
            label_by: None,
            connect_by: None,
            created: 0,
        };
        let saved = save(home.path(), layer.clone()).unwrap();
        assert!(saved.id.starts_with("test-pins-"), "{}", saved.id);
        assert_eq!(list(home.path()).unwrap(), std::slice::from_ref(&saved));
        let copy = import(home.path(), &export(&saved).unwrap()).unwrap();
        assert_ne!(copy.id, saved.id);
        assert_eq!(list(home.path()).unwrap().len(), 2);
        remove(home.path(), &saved.id).unwrap();
        assert_eq!(list(home.path()).unwrap().len(), 1);
        assert!(
            save(
                home.path(),
                PinLayer {
                    color_by: Some(9),
                    ..layer
                }
            )
            .is_err()
        );
        assert!(import(home.path(), "{}").is_err());
    }
}
