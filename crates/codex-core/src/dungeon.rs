//! Generated worlds. Most dungeons, cellars and quest instances (`eLayoutType` 2) have no scene chunks: the server
//! assembles them from tilesets the client doesn't have. What the client does have is linked here by name and by
//! reference, with the evidence and how sure each link is (rules in `rules/map-links.toml`):
//!
//! - tiles whose layer marker set is named after the world ("<Scene> (<World>)": exact), after the world's family
//!   ("SMR_Ritual" for "SMR_World": prefix, or inferred when several worlds share the family), after a file that
//!   references the world (a quest's layer: inferred), or whose layer has a portal to the same world as the world's
//!   own marker set (inferred);
//! - tilesets named by prefabs in the world's own marker sets ("Scos_Cellar_…" → "Cellar_Scos_*": inferred);
//! - the world's own marker sets ("<World>", "<World>_*") and its entrances (global markers and marker-set portals).
//!
//! Nothing is stored: everything is read from the index and a few JSON files on demand.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::Path;

use anyhow::Result;
use regex::Regex;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::placement::GlobalMarker;
use crate::source::Source;

const DEFAULT_RULES: &str = include_str!("../../../rules/map-links.toml");
/// The file in the app data folder that replaces the built-in rules.
pub const RULES_FILE: &str = "map-links.toml";
/// Layer sets whose portal leads to one world: more than this and the portal-sibling rule says nothing.
const SIBLING_MAX: usize = 6;

#[derive(Debug, Clone, Deserialize)]
pub struct LinkRules {
    #[serde(default)]
    pub generic_families: Vec<String>,
    #[serde(default)]
    pub standard_layers: Vec<String>,
    #[serde(default)]
    pub tileset_kinds: Vec<String>,
    #[serde(default)]
    pub content_separators: Vec<String>,
    #[serde(default = "default_family_max")]
    pub family_max_layers: usize,
    #[serde(default)]
    pub variant_layer_prefixes: Vec<String>,
}

fn default_family_max() -> usize {
    3
}

impl LinkRules {
    /// The built-in rules, or `<home>/map-links.toml` when it exists and parses.
    pub fn load(home: Option<&Path>) -> Result<LinkRules> {
        if let Some(home) = home {
            let path = home.join(RULES_FILE);
            if let Ok(text) = std::fs::read_to_string(&path) {
                match toml::from_str(&text) {
                    Ok(r) => return Ok(r),
                    Err(e) => log::warn!(target: "map", "ignoring {}: {e}", path.display()),
                }
            }
        }
        Ok(toml::from_str(DEFAULT_RULES)?)
    }

    fn generic(&self) -> Result<Regex> {
        let alts: Vec<String> = self
            .generic_families
            .iter()
            .map(|p| format!("(?:{p})"))
            .collect();
        Ok(Regex::new(&format!("(?i)^(?:{})$", alts.join("|")))?)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Confidence {
    Exact,
    Prefix,
    Inferred,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Named {
    pub sno: i64,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InteriorTile {
    pub scene: Named,
    /// The layer marker set to turn on ("<Scene> (<Layer>)"); None for a tileset's bare tile.
    pub layer_set: Option<Named>,
    pub layer: Option<String>,
    pub confidence: Confidence,
    /// layerName / family / relatedLayer / portalSibling / tileset.
    pub rule: &'static str,
    pub evidence: String,
    /// Exits from `eDRLGTileType` (N 1, S 2, E 4, W 8), e.g. "N" or "NSEW"; None when unread.
    pub exits: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSet {
    pub set: Named,
    pub confidence: Confidence,
    pub evidence: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entrance {
    /// globalMarker / markerSet.
    pub kind: &'static str,
    /// The global marker's number (#N).
    pub index: Option<usize>,
    pub from_world: Option<Named>,
    pub set: Option<Named>,
    pub actor: Option<Named>,
    pub pos: Option<[f64; 3]>,
    pub enable: Option<Named>,
    pub visibility: Option<Named>,
    pub gizmo: Option<Named>,
    pub evidence: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DungeonView {
    pub world: Named,
    pub layout_type: Option<i64>,
    /// Distinct scenes among its scene chunks (0 for a generated world).
    pub chunk_scenes: usize,
    pub subzone: Option<Named>,
    pub interior: Vec<InteriorTile>,
    pub content: Vec<ContentSet>,
    pub entrances: Vec<Entrance>,
}

/// One world in the coverage report.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldCoverage {
    pub world: Named,
    pub layout_type: Option<i64>,
    pub chunk_scenes: usize,
    /// drawable (scene chunks) / linked (interior tiles found) / contentOnly / none.
    pub status: &'static str,
    pub interior: usize,
    /// The surest link among its interior tiles.
    pub best: Option<Confidence>,
    /// Rules that found its tiles.
    pub rules: Vec<&'static str>,
    pub content: usize,
    pub entrances: usize,
}

/// A layer marker set (or a scene) that no world reaches.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unreached {
    pub set: Option<Named>,
    pub scene: Named,
    pub layer: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    pub worlds: Vec<WorldCoverage>,
    /// Layer marker sets on tiles that neither a world's scene chunks nor any link reaches.
    pub unreached_layers: Vec<Unreached>,
    /// Scenes no world uses and no link names (DRLG tiles of unexported tilesets, cut content).
    pub unreached_scenes: usize,
    pub counts: BTreeMap<&'static str, usize>,
}

#[derive(Debug, Clone)]
struct LayerSet {
    set: Named,
    scene: Named,
    layer: String,
}

/// Everything the rules need, read once per call.
pub struct LinkIndex {
    rules: LinkRules,
    generic: Regex,
    worlds: Vec<(i64, i64, String, String)>, // sno, file id, name, relpath
    world_by_name: HashMap<String, i64>,
    scenes: HashMap<String, (i64, String, String)>, // lower name → sno, name, relpath
    layer_sets: Vec<LayerSet>,
    by_layer: HashMap<String, Vec<usize>>,
    by_set: HashMap<i64, usize>,
    /// MarkerSet names (lower) → (sno, file id, name), sorted, for "<World>_*".
    sets: BTreeMap<String, (i64, i64, String)>,
    /// MarkerSet sno → worlds its portals lead to.
    portals: HashMap<i64, Vec<i64>>,
    /// World sno → MarkerSets with a portal to it.
    portals_in: HashMap<i64, Vec<i64>>,
    /// (first token, second token), lower → scenes of that tileset family.
    families: HashMap<(String, String), Vec<String>>,
    names: HashMap<i64, String>,
    /// Scenes that sit in some world's scene chunks (already on a map).
    chunk_scenes: HashSet<i64>,
}

fn tokens(name: &str) -> Vec<&str> {
    name.split('_').filter(|t| !t.is_empty()).collect()
}

/// "Name (Layer)" → ("Name", "Layer").
fn split_layer(name: &str) -> Option<(&str, &str)> {
    let (tile, rest) = name.rsplit_once(" (")?;
    let layer = rest.strip_suffix(')')?;
    (!layer.contains('(') && !tile.is_empty() && !layer.is_empty()).then_some((tile, layer))
}

fn exits_of(tile_type: i64) -> String {
    [(1, 'N'), (2, 'S'), (4, 'E'), (8, 'W')]
        .iter()
        .filter(|(bit, _)| tile_type & bit != 0)
        .map(|(_, c)| *c)
        .collect()
}

impl LinkIndex {
    pub fn build(conn: &Connection, rules: LinkRules) -> Result<LinkIndex> {
        let generic = rules.generic()?;
        let group = |name: &str| -> Result<Option<i64>> {
            Ok(conn
                .query_row("SELECT id FROM grp WHERE name = ?1", [name], |r| r.get(0))
                .optional()?)
        };
        let (Some(g_world), Some(g_scene), Some(g_set)) =
            (group("World")?, group("Scene")?, group("MarkerSet")?)
        else {
            anyhow::bail!("this index has no World, Scene or MarkerSet group");
        };
        let rows = |g: i64| -> Result<Vec<(i64, i64, String, String)>> {
            Ok(conn
                .prepare("SELECT sno, id, name, relpath FROM file WHERE grp = ?1")?
                .query_map([g], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
                .collect::<rusqlite::Result<_>>()?)
        };
        let worlds = rows(g_world)?;
        let world_by_name = worlds.iter().map(|w| (w.2.to_lowercase(), w.0)).collect();
        let scenes: HashMap<String, (i64, String, String)> = rows(g_scene)?
            .into_iter()
            .map(|(sno, _, name, rel)| (name.to_lowercase(), (sno, name, rel)))
            .collect();
        let standard: HashSet<String> = rules
            .standard_layers
            .iter()
            .map(|s| s.to_lowercase())
            .collect();
        let mut names: HashMap<i64, String> = HashMap::new();
        let mut sets = BTreeMap::new();
        let mut layer_sets = Vec::new();
        for (sno, id, name, _) in rows(g_set)? {
            if let Some((tile, layer)) = split_layer(&name)
                && let Some((scene_sno, scene_name, _)) = scenes.get(&tile.to_lowercase())
                && !standard.contains(&layer.to_lowercase())
            {
                layer_sets.push(LayerSet {
                    set: Named {
                        sno,
                        name: name.clone(),
                    },
                    scene: Named {
                        sno: *scene_sno,
                        name: scene_name.clone(),
                    },
                    layer: layer.to_owned(),
                });
            }
            names.insert(sno, name.clone());
            sets.insert(name.to_lowercase(), (sno, id, name));
        }
        let mut by_layer: HashMap<String, Vec<usize>> = HashMap::new();
        let mut by_set = HashMap::new();
        for (i, l) in layer_sets.iter().enumerate() {
            by_layer.entry(l.layer.to_lowercase()).or_default().push(i);
            by_set.insert(l.set.sno, i);
        }
        let mut portals: HashMap<i64, Vec<i64>> = HashMap::new();
        let mut portals_in: HashMap<i64, Vec<i64>> = HashMap::new();
        let mut stmt = conn.prepare(
            // from the worlds in: SQLite otherwise walks every marker set's references (0.36 s → 0.08 s)
            "SELECT DISTINCT f.sno, r.dst FROM file w CROSS JOIN sno_ref r ON r.dst = w.sno
             JOIN file f ON f.id = r.src JOIN path p ON p.id = r.path
             WHERE w.grp = ?2 AND f.grp = ?1 AND p.path LIKE '%ptPortalGizmoData[].snoSpecifiedWorld'",
        )?;
        for row in stmt.query_map([g_set, g_world], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
        })? {
            let (set, world) = row?;
            portals.entry(set).or_default().push(world);
            portals_in.entry(world).or_default().push(set);
        }
        let mut families: HashMap<(String, String), Vec<String>> = HashMap::new();
        for (_, name, _) in scenes.values() {
            let t = tokens(name);
            if t.len() >= 3 {
                families
                    .entry((t[0].to_lowercase(), t[1].to_lowercase()))
                    .or_default()
                    .push(name.clone());
            }
        }
        for f in families.values_mut() {
            f.sort();
        }
        for w in &worlds {
            names.insert(w.0, w.2.clone());
        }
        for (sno, name, _) in scenes.values() {
            names.insert(*sno, name.clone());
        }
        let chunk_scenes: HashSet<i64> = conn
            .prepare(
                // from the world files out: without CROSS JOIN this scanned all of sno_ref (cold: 21 s → 5 ms)
                "SELECT DISTINCT r.dst FROM file w CROSS JOIN sno_ref r ON r.src = w.id JOIN path p ON p.id = r.path
                 WHERE w.grp = ?1 AND p.path = '.ptServerData[].ptSceneChunks[].snoname'",
            )?
            .query_map([g_world], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(LinkIndex {
            rules,
            generic,
            worlds,
            world_by_name,
            scenes,
            layer_sets,
            by_layer,
            by_set,
            sets,
            portals,
            portals_in,
            families,
            names,
            chunk_scenes,
        })
    }

    fn named(&self, conn: &Connection, sno: i64) -> Result<Named> {
        let name = match self.names.get(&sno) {
            Some(n) => n.clone(),
            None => conn
                .prepare_cached("SELECT name FROM file WHERE sno = ?1")?
                .query_row([sno], |r| r.get(0))
                .optional()?
                .unwrap_or_else(|| format!("SNO {sno}")),
        };
        Ok(Named { sno, name })
    }

    /// The world's family token ("SMR" for "SMR_World"), unless it is generic.
    fn family(&self, name: &str) -> Option<String> {
        let t = tokens(name);
        (t.len() >= 2 && !self.generic.is_match(t[0])).then(|| t[0].to_lowercase())
    }

    /// The world's own marker sets: its name, or its name followed by a separator.
    fn own_sets(&self, name: &str) -> Vec<(i64, i64, String, Confidence)> {
        let lower = name.to_lowercase();
        let mut out = Vec::new();
        if let Some((sno, id, n)) = self.sets.get(&lower) {
            out.push((*sno, *id, n.clone(), Confidence::Exact));
        }
        for sep in &self.rules.content_separators {
            let prefix = format!("{lower}{}", sep.to_lowercase());
            for (k, (sno, id, n)) in self.sets.range(prefix.clone()..) {
                if !k.starts_with(&prefix) {
                    break;
                }
                // "<World>_X (Layer)" is a tile layer, not the world's own set
                if split_layer(n).is_none() {
                    out.push((*sno, *id, n.clone(), Confidence::Prefix));
                }
            }
        }
        out
    }

    /// The interior tiles, own marker sets and entrances of one world.
    pub fn dungeon(
        &self,
        conn: &Connection,
        src: &Source,
        globals: Option<&[GlobalMarker]>,
        world: i64,
        read_exits: bool,
    ) -> Result<DungeonView> {
        let Some((sno, file_id, name, rel)) = self.worlds.iter().find(|w| w.0 == world).cloned()
        else {
            anyhow::bail!("SNO {world} isn't a World file in this build");
        };
        let (layout_type, chunk_scenes) = world_shape(conn, src, file_id, &rel)?;
        let (mut tiles, content) = self.interior(conn, sno, file_id, &name, false)?;
        let into_here: HashSet<i64> = self
            .portals_in
            .get(&sno)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .collect();
        if read_exits {
            let mut cache: HashMap<i64, Option<String>> = HashMap::new();
            for t in tiles.iter_mut() {
                let exits = match cache.get(&t.scene.sno) {
                    Some(e) => e.clone(),
                    None => {
                        let e = self.scene_exits(src, &t.scene.name)?;
                        cache.insert(t.scene.sno, e.clone());
                        e
                    }
                };
                t.exits = exits;
            }
        }

        let mut entrances = Vec::new();
        for (index, g) in globals.unwrap_or(&[]).iter().enumerate() {
            let Some(p) = g.portal.as_ref().filter(|p| p.world == Some(sno)) else {
                continue;
            };
            let opt = |s: Option<i64>| s.map(|s| self.named(conn, s)).transpose();
            entrances.push(Entrance {
                kind: "globalMarker",
                index: Some(index),
                from_world: opt(g.world)?,
                set: opt(g.marker_set)?,
                actor: opt(g.actor)?,
                pos: g.pos.as_ref().map(|v| [v.x, v.y, v.z]),
                enable: opt(g.condition)?,
                visibility: opt(p.visibility_condition)?,
                gizmo: opt(p.gizmo_condition)?,
                evidence: format!("Global marker #{index} is a portal to this world."),
            });
        }
        let listed: HashSet<i64> = entrances
            .iter()
            .filter_map(|e| e.set.as_ref().map(|s| s.sno))
            .collect();
        let mut via_sets: Vec<i64> = into_here
            .iter()
            .copied()
            .filter(|s| !listed.contains(s))
            .collect();
        via_sets.sort();
        for set in via_sets {
            let named = self.named(conn, set)?;
            let evidence = match self.by_set.get(&set) {
                Some(&i) => format!(
                    "The layer “{}” of the tile {} has a portal to this world.",
                    self.layer_sets[i].layer, self.layer_sets[i].scene.name
                ),
                None => format!(
                    "The marker set “{}” has a portal to this world.",
                    named.name
                ),
            };
            entrances.push(Entrance {
                kind: "markerSet",
                index: None,
                from_world: None,
                set: Some(named),
                actor: None,
                pos: None,
                enable: None,
                visibility: None,
                gizmo: None,
                evidence,
            });
        }

        let subzone: Option<Named> = conn
            .prepare_cached(
                "SELECT f.sno, f.name FROM sno_ref r JOIN file f ON f.id = r.src JOIN grp g ON g.id = f.grp
                 JOIN path p ON p.id = r.path WHERE r.dst = ?1 AND g.name = 'Subzone' AND p.path = '.snoPrimaryWorld'
                 LIMIT 1",
            )?
            .query_row([sno], |r| Ok(Named { sno: r.get(0)?, name: r.get(1)? }))
            .optional()?;

        Ok(DungeonView {
            world: Named { sno, name },
            layout_type,
            chunk_scenes,
            subzone,
            interior: tiles,
            content,
            entrances,
        })
    }

    /// A world's interior tiles and own marker sets, by the name and reference rules only (no file is read).
    /// `entrances` keeps layers that hold a portal into the world (the Dungeon view lists those as entrances).
    pub fn interior(
        &self,
        conn: &Connection,
        sno: i64,
        file_id: i64,
        name: &str,
        entrances: bool,
    ) -> Result<(Vec<InteriorTile>, Vec<ContentSet>)> {
        let name = name.to_string();
        let lower = name.to_lowercase();
        let own = self.own_sets(&name);
        let own_snos: HashSet<i64> = own.iter().map(|o| o.0).collect();
        let into_here: HashSet<i64> = self
            .portals_in
            .get(&sno)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .collect();

        let mut tiles: Vec<InteriorTile> = Vec::new();
        let mut seen: HashSet<(i64, Option<i64>)> = HashSet::new();
        let mut push = |tiles: &mut Vec<InteriorTile>,
                        l: Option<&LayerSet>,
                        scene: Named,
                        confidence: Confidence,
                        rule: &'static str,
                        mut evidence: String| {
            if l.is_some_and(|l| into_here.contains(&l.set.sno)) {
                evidence.push_str(" It holds a portal into this world.");
            }
            if seen.insert((scene.sno, l.map(|l| l.set.sno))) {
                tiles.push(InteriorTile {
                    scene,
                    layer_set: l.map(|l| l.set.clone()),
                    layer: l.map(|l| l.layer.clone()),
                    confidence,
                    rule,
                    evidence,
                    exits: None,
                });
            }
        };

        // 1. "<Scene> (<World>)"
        for &i in self.by_layer.get(&lower).into_iter().flatten() {
            let l = &self.layer_sets[i];
            push(
                &mut tiles,
                Some(l),
                l.scene.clone(),
                Confidence::Exact,
                "layerName",
                format!("The marker set “{}” is named after this world.", l.set.name),
            );
        }
        // 1b. "<Scene> (<World>_…)"
        let own_prefix = format!("{lower}_");
        let mut layers: Vec<&String> = self.by_layer.keys().collect();
        layers.sort();
        for layer in &layers {
            if !layer.starts_with(&own_prefix) || self.world_by_name.contains_key(*layer) {
                continue;
            }
            for &i in &self.by_layer[*layer] {
                let l = &self.layer_sets[i];
                if into_here.contains(&l.set.sno) && !entrances {
                    continue;
                }
                push(
                    &mut tiles,
                    Some(l),
                    l.scene.clone(),
                    Confidence::Prefix,
                    "layerName",
                    format!("The layer “{}” starts with this world's name.", l.layer),
                );
            }
        }
        // 2. a layer of the world's (small) family that is no world's name, on a tile no world's chunks hold; a
        // layer with a portal into this world is its way in, not its inside
        let family_layers: Vec<&String> = match self.family(&name) {
            Some(fam) => layers
                .iter()
                .copied()
                .filter(|l| {
                    **l != lower
                        && !self.world_by_name.contains_key(*l)
                        && tokens(l).first().map(|t| t.to_lowercase()) == Some(fam.clone())
                })
                .collect(),
            None => Vec::new(),
        };
        if let Some(fam) = self.family(&name)
            && !family_layers.is_empty()
            && family_layers.len() <= self.rules.family_max_layers
        {
            // only a family of one world says which world a layer belongs to
            let family_worlds = self
                .worlds
                .iter()
                .filter(|w| self.family(&w.2).as_deref() == Some(fam.as_str()))
                .count();
            let layers_here: Vec<&String> = if family_worlds == 1 {
                family_layers
            } else {
                Vec::new()
            };
            for layer in &layers_here {
                for &i in &self.by_layer[*layer] {
                    let l = &self.layer_sets[i];
                    if (into_here.contains(&l.set.sno) && !entrances)
                        || self.chunk_scenes.contains(&l.scene.sno)
                    {
                        continue;
                    }
                    push(
                        &mut tiles,
                        Some(l),
                        l.scene.clone(),
                        Confidence::Prefix,
                        "family",
                        format!(
                            "The layer “{}” shares the “{}_” family, which no other world has.",
                            l.layer,
                            tokens(&name)[0]
                        ),
                    );
                }
            }
        }
        // 3. layers named after a file that references the world or that it references (a quest's layer)
        let mut related: BTreeMap<String, (String, &'static str)> = BTreeMap::new();
        for (n, g) in conn
            .prepare_cached(
                "SELECT DISTINCT f.name, g.name FROM sno_ref r JOIN file f ON f.id = r.src JOIN grp g ON g.id = f.grp
                 WHERE r.dst = ?1",
            )?
            .query_map([sno], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?
        {
            related.entry(n.to_lowercase()).or_insert((format!("{g}/{n}"), "references this world"));
        }
        for (n, g) in conn
            .prepare_cached(
                "SELECT DISTINCT f.name, g.name FROM sno_ref r JOIN file f ON f.sno = r.dst JOIN grp g ON g.id = f.grp
                 WHERE r.src = ?1",
            )?
            .query_map([file_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?
        {
            related.entry(n.to_lowercase()).or_insert((format!("{g}/{n}"), "is referenced by this world"));
        }
        for (key, (file, how)) in &related {
            if *key == lower {
                continue;
            }
            for &i in self.by_layer.get(key).into_iter().flatten() {
                let l = &self.layer_sets[i];
                if (into_here.contains(&l.set.sno) && !entrances)
                    || self.chunk_scenes.contains(&l.scene.sno)
                {
                    continue;
                }
                push(
                    &mut tiles,
                    Some(l),
                    l.scene.clone(),
                    Confidence::Inferred,
                    "relatedLayer",
                    format!(
                        "The layer “{}” is named after {file}, which {how}.",
                        l.layer
                    ),
                );
            }
        }
        // 4. a layer with a portal to the same world as one of this world's own marker sets
        for (own_sno, _, own_name, _) in &own {
            for &dest in self.portals.get(own_sno).into_iter().flatten() {
                if dest == sno {
                    continue;
                }
                let dest_name = self.named(conn, dest)?.name;
                let dest_own: HashSet<i64> =
                    self.own_sets(&dest_name).into_iter().map(|o| o.0).collect();
                let siblings: Vec<&LayerSet> = self
                    .portals_in
                    .get(&dest)
                    .into_iter()
                    .flatten()
                    .filter(|s| !own_snos.contains(s) && !dest_own.contains(s))
                    .filter_map(|s| self.by_set.get(s).map(|&i| &self.layer_sets[i]))
                    .collect();
                if siblings.is_empty() || siblings.len() > SIBLING_MAX {
                    continue;
                }
                for l in siblings {
                    push(
                        &mut tiles,
                        Some(l),
                        l.scene.clone(),
                        Confidence::Inferred,
                        "portalSibling",
                        format!(
                            "“{own_name}” has a portal to {dest_name}, and so does the layer “{}”.",
                            l.set.name
                        ),
                    );
                }
            }
        }
        // 5. tilesets named by prefabs in the world's own marker sets
        let kinds: HashSet<String> = self
            .rules
            .tileset_kinds
            .iter()
            .map(|k| k.to_lowercase())
            .collect();
        for (_, own_id, own_name, _) in &own {
            let prefabs: Vec<String> = conn
                .prepare_cached(
                    "SELECT DISTINCT f.name FROM sno_ref r JOIN file f ON f.sno = r.dst JOIN grp g ON g.id = f.grp
                     WHERE r.src = ?1 AND g.name = 'MarkerSet'",
                )?
                .query_map([own_id], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            for prefab in prefabs {
                let t: Vec<String> = tokens(&prefab).iter().map(|s| s.to_lowercase()).collect();
                if t.len() < 2 || !(kinds.contains(&t[0]) || kinds.contains(&t[1])) {
                    continue;
                }
                for key in [(t[1].clone(), t[0].clone()), (t[0].clone(), t[1].clone())] {
                    for scene in self.families.get(&key).into_iter().flatten() {
                        let Some((scene_sno, scene_name, _)) =
                            self.scenes.get(&scene.to_lowercase())
                        else {
                            continue;
                        };
                        let family = tokens(scene_name)[..2].join("_");
                        push(
                            &mut tiles,
                            None,
                            Named {
                                sno: *scene_sno,
                                name: scene_name.clone(),
                            },
                            Confidence::Inferred,
                            "tileset",
                            format!(
                                "The prefab “{prefab}” in “{own_name}” belongs to the “{family}” tileset."
                            ),
                        );
                    }
                }
            }
        }
        // 6. a world named "<Prefix>_<Region>_<Kind>…" after a tileset family ("PIT_Cave_Bug" → "Cave_Bug_*")
        let t = tokens(&name);
        if t.len() >= 3 && self.generic.is_match(t[0]) {
            let key = (t[1].to_lowercase(), t[2].to_lowercase());
            for scene in self.families.get(&key).into_iter().flatten() {
                let Some((scene_sno, scene_name, _)) = self.scenes.get(&scene.to_lowercase())
                else {
                    continue;
                };
                push(
                    &mut tiles,
                    None,
                    Named {
                        sno: *scene_sno,
                        name: scene_name.clone(),
                    },
                    Confidence::Inferred,
                    "tileset",
                    format!("The world is named after the “{}_{}” tileset.", t[1], t[2]),
                );
            }
        }
        tiles.sort_by(|a, b| {
            (a.confidence, a.scene.name.to_lowercase(), a.layer.clone()).cmp(&(
                b.confidence,
                b.scene.name.to_lowercase(),
                b.layer.clone(),
            ))
        });
        let content = own
            .iter()
            .map(|(s, _, n, c)| ContentSet {
                set: Named {
                    sno: *s,
                    name: n.clone(),
                },
                confidence: *c,
                evidence: if *c == Confidence::Exact {
                    "Named exactly like the world.".into()
                } else {
                    format!("Named “{name}_…”.")
                },
            })
            .collect();

        Ok((tiles, content))
    }

    /// Every World file: (sno, file id, name).
    pub fn worlds(&self) -> impl Iterator<Item = (i64, i64, &str)> {
        self.worlds.iter().map(|w| (w.0, w.1, w.2.as_str()))
    }

    /// Every layer marker set "<Scene> (<Layer>)" on a known scene (standard layers left out): (set, scene, layer).
    pub fn layer_sets(&self) -> impl Iterator<Item = (&Named, &Named, &str)> {
        self.layer_sets
            .iter()
            .map(|l| (&l.set, &l.scene, l.layer.as_str()))
    }

    /// The world with this SNO: (file id, name), when it is a World file.
    pub fn world(&self, sno: i64) -> Option<(i64, &str)> {
        self.worlds
            .iter()
            .find(|w| w.0 == sno)
            .map(|w| (w.1, w.2.as_str()))
    }

    fn scene_exits(&self, src: &Source, name: &str) -> Result<Option<String>> {
        let Some((_, _, rel)) = self.scenes.get(&name.to_lowercase()) else {
            return Ok(None);
        };
        #[derive(Deserialize)]
        struct SceneHead {
            #[serde(rename = "eDRLGTileType")]
            tile_type: Option<i64>,
        }
        let Some(bytes) = src.read_opt(rel)? else {
            return Ok(None);
        };
        let head: SceneHead = serde_json::from_slice(&bytes)?;
        Ok(head.tile_type.filter(|t| *t > 0).map(exits_of))
    }

    /// Every world: how it is drawn or linked; and the layer marker sets nothing reaches.
    pub fn coverage(
        &self,
        conn: &Connection,
        src: &Source,
        globals: Option<&[GlobalMarker]>,
    ) -> Result<Coverage> {
        let mut worlds = Vec::new();
        let mut reached_sets: HashSet<i64> = HashSet::new();
        let mut reached_scenes: HashSet<i64> = HashSet::new();
        let mut counts: BTreeMap<&'static str, usize> = BTreeMap::new();
        let mut all: Vec<_> = self.worlds.clone();
        all.sort_by_key(|w| w.2.to_lowercase());
        for (sno, _, _, _) in &all {
            let d = self.dungeon(conn, src, globals, *sno, false)?;
            let status = if d.chunk_scenes > 0 {
                "drawable"
            } else if !d.interior.is_empty() {
                "linked"
            } else if !d.content.is_empty() {
                "contentOnly"
            } else {
                "none"
            };
            *counts.entry(status).or_default() += 1;
            for t in &d.interior {
                reached_scenes.insert(t.scene.sno);
                if let Some(s) = &t.layer_set {
                    reached_sets.insert(s.sno);
                }
            }
            let rules: BTreeSet<&'static str> = d.interior.iter().map(|t| t.rule).collect();
            worlds.push(WorldCoverage {
                world: d.world,
                layout_type: d.layout_type,
                chunk_scenes: d.chunk_scenes,
                status,
                interior: d.interior.len(),
                best: d.interior.iter().map(|t| t.confidence).min(),
                rules: rules.into_iter().collect(),
                content: d.content.len(),
                entrances: d.entrances.len(),
            });
        }
        // scenes that sit in a world's scene chunks are on a map already
        let chunk_scenes = &self.chunk_scenes;
        let variant = |layer: &str| {
            let lower = layer.to_lowercase();
            self.rules
                .variant_layer_prefixes
                .iter()
                .any(|p| lower.starts_with(&p.to_lowercase()))
        };
        let mut unreached_layers = Vec::new();
        let mut variants = 0;
        for l in &self.layer_sets {
            if reached_sets.contains(&l.set.sno) || chunk_scenes.contains(&l.scene.sno) {
                continue;
            }
            let reason = if variant(&l.layer) {
                variants += 1;
                "A tileset variant (lighting, theme, spawns): the server turns it on while building a dungeon."
                    .to_owned()
            } else if self.world_by_name.contains_key(&l.layer.to_lowercase()) {
                "Named after a world that has scene chunks of its own, but its tile isn't one of them.".to_owned()
            } else if self.portals.contains_key(&l.set.sno) {
                "Has a portal, but no world's name, family, quest or portal links its layer."
                    .to_owned()
            } else {
                "The tile isn't in any world's scene chunks, and no world's name, family, quest or portal links its layer."
                    .to_owned()
            };
            unreached_layers.push(Unreached {
                set: Some(l.set.clone()),
                scene: l.scene.clone(),
                layer: Some(l.layer.clone()),
                reason,
            });
        }
        // the ones worth a look first: not tileset variants
        unreached_layers.sort_by(|a, b| {
            let key = |u: &Unreached| {
                (
                    variant(u.layer.as_deref().unwrap_or("")),
                    u.scene.name.to_lowercase(),
                )
            };
            key(a).cmp(&key(b))
        });
        let unreached_scenes = self
            .scenes
            .values()
            .filter(|(sno, _, _)| !chunk_scenes.contains(sno) && !reached_scenes.contains(sno))
            .count();
        counts.insert("unreachedLayers", unreached_layers.len());
        counts.insert("unreachedVariantLayers", variants);
        counts.insert("unreachedScenes", unreached_scenes);
        counts.insert(
            "generatedWithoutInterior",
            worlds
                .iter()
                .filter(|w| w.chunk_scenes == 0 && w.interior == 0)
                .count(),
        );
        Ok(Coverage {
            worlds,
            unreached_layers,
            unreached_scenes,
            counts,
        })
    }
}

/// `eLayoutType` and the number of distinct scenes among the world's scene chunks.
fn world_shape(
    conn: &Connection,
    src: &Source,
    file_id: i64,
    rel: &str,
) -> Result<(Option<i64>, usize)> {
    let chunk_scenes: i64 = conn
        .prepare_cached(
            "SELECT count(DISTINCT r.dst) FROM sno_ref r JOIN path p ON p.id = r.path
             WHERE r.src = ?1 AND p.path = '.ptServerData[].ptSceneChunks[].snoname'",
        )?
        .query_row([file_id], |r| r.get(0))?;
    #[derive(Deserialize)]
    struct Head {
        #[serde(rename = "eLayoutType")]
        layout: Option<i64>,
    }
    let layout = match src.read_opt(rel)? {
        Some(bytes) => serde_json::from_slice::<Head>(&bytes)
            .ok()
            .and_then(|h| h.layout),
        None => None,
    };
    Ok((layout, chunk_scenes as usize))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_exits() {
        assert_eq!(
            split_layer("Tile_A_N_01 (Some_Layer)"),
            Some(("Tile_A_N_01", "Some_Layer"))
        );
        assert_eq!(split_layer("Zone (A) (B)"), Some(("Zone (A)", "B")));
        assert_eq!(split_layer("Plain_Set"), None);
        assert_eq!(exits_of(1), "N");
        assert_eq!(exits_of(15), "NSEW");
        assert_eq!(exits_of(10), "SW");
        let rules = LinkRules::load(None).unwrap();
        let g = rules.generic().unwrap();
        assert!(g.is_match("S15") && g.is_match("dgn") && !g.is_match("SMR"));
    }
}
