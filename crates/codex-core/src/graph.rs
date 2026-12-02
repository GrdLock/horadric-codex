//! Reference graph slices: a breadth-first walk from one SNO, limited by depth, node count, groups and
//! hubs, plus every edge between the nodes it reached.

use std::collections::{HashMap, HashSet, VecDeque};
use std::time::Instant;

use anyhow::Result;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::entity::RefKind;
use crate::extract::status;

/// Groups that hold art, animation and rendering data. Hidden from graphs by default because nearly
/// every gameplay file reaches them and they drown out the interesting links.
pub const ART_GROUPS: &[&str] = &[
    "Anim",
    "Anim2D",
    "AnimSet",
    "AnimTree",
    "Appearance",
    "AppearanceSet",
    "Cloth",
    "CollisionSettings",
    "Crowd",
    "CrowdPlacements",
    "CrowdTemplates",
    "Explosion",
    "Face",
    "FogVolume",
    "Font",
    "HoudiniParticlesSim",
    "Light",
    "Material",
    "MaterialValue",
    "MaterialValueSet",
    "Particle",
    "Physics",
    "Reverb",
    "Rope",
    "Shader",
    "ShaderMap",
    "Shake",
    "Surface",
    "Texture",
    "TiledStyle",
    "Trail",
    "VectorField",
    "Vibration",
    "Wall",
    "Weather",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    Out,
    In,
    Both,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GraphRequest {
    /// SNO to start from.
    pub root: i64,
    /// 1–5.
    pub depth: u32,
    pub direction: Direction,
    /// Node cap (at most 20,000).
    pub max_nodes: usize,
    /// Only reach files in these groups (empty: every group). The root is always shown.
    pub groups: Vec<String>,
    pub hide_art: bool,
    /// Nodes with more references than this in the walked direction are shown but not expanded
    /// (0: no limit). The root is always expanded.
    pub hub_limit: i64,
    /// Which links to follow: `sno` and/or `gbid`.
    pub kinds: Vec<RefKind>,
}

impl Default for GraphRequest {
    fn default() -> Self {
        GraphRequest {
            root: 0,
            depth: 2,
            direction: Direction::Out,
            max_nodes: 2000,
            groups: Vec::new(),
            hide_art: true,
            hub_limit: 300,
            kinds: vec![RefKind::Sno, RefKind::Gbid],
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphNode {
    pub sno: i64,
    pub group: Option<String>,
    pub name: Option<String>,
    pub display: Option<String>,
    /// ok / encrypted / notExported / missing.
    pub status: &'static str,
    /// Steps from the root.
    pub depth: u32,
    pub in_deg: i64,
    pub out_deg: i64,
    /// Not fully expanded: a hub above the limit, or the node cap was reached while expanding it.
    pub capped: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    pub src: i64,
    pub dst: i64,
    pub kind: RefKind,
    pub paths: Vec<String>,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphSlice {
    pub root: i64,
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    /// The node cap was reached.
    pub truncated: bool,
    pub elapsed_ms: f64,
}

/// (group, name, display name, status) of a node.
type NodeNames = (Option<String>, Option<String>, Option<String>, &'static str);

#[derive(Clone, Copy)]
struct Reach {
    file: Option<i64>,
    grp: Option<i64>,
    in_deg: i64,
    out_deg: i64,
}

struct Found {
    depth: u32,
    reach: Reach,
    capped: bool,
}

fn json_list(values: impl Iterator<Item = i64>) -> String {
    let items: Vec<String> = values.map(|v| v.to_string()).collect();
    format!("[{}]", items.join(","))
}

fn neighbors(
    conn: &Connection,
    file: i64,
    sno: i64,
    direction: Direction,
    kinds: &[RefKind],
    limit: i64,
) -> Result<Vec<(i64, Reach)>> {
    let mut sql: Vec<&str> = Vec::new();
    let out = matches!(direction, Direction::Out | Direction::Both);
    let inc = matches!(direction, Direction::In | Direction::Both);
    if kinds.contains(&RefKind::Sno) {
        if out {
            sql.push(
                "SELECT r.dst, f.id, COALESCE(f.grp, r.dst_grp), f.in_deg, f.out_deg
                 FROM sno_ref r LEFT JOIN file f ON f.sno = r.dst WHERE r.src = ?1 GROUP BY r.dst",
            );
        }
        if inc {
            sql.push(
                "SELECT f.sno, f.id, f.grp, f.in_deg, f.out_deg
                 FROM sno_ref r JOIN file f ON f.id = r.src WHERE r.dst = ?2 GROUP BY r.src LIMIT ?3",
            );
        }
    }
    if kinds.contains(&RefKind::Gbid) {
        if out {
            sql.push(
                "SELECT DISTINCT f.sno, f.id, f.grp, f.in_deg, f.out_deg
                 FROM gbid_ref r JOIN gb_row b ON b.gbid = r.gbid AND b.gb_type = r.gb_type
                 JOIN file f ON f.id = b.file WHERE r.src = ?1",
            );
        }
        if inc {
            sql.push(
                "SELECT DISTINCT f.sno, f.id, f.grp, f.in_deg, f.out_deg
                 FROM gb_row b JOIN gbid_ref r ON r.gbid = b.gbid AND r.gb_type = b.gb_type
                 JOIN file f ON f.id = r.src WHERE b.file = ?1 LIMIT ?3",
            );
        }
    }
    let mut found = Vec::new();
    for q in sql {
        let mut stmt = conn.prepare_cached(q)?;
        // Out queries use ?1 only; in queries use ?1 or ?2 plus the ?3 limit.
        let mut rows = if stmt.parameter_count() == 1 {
            stmt.query(params![file])?
        } else {
            stmt.query(params![file, sno, limit])?
        };
        while let Some(r) = rows.next()? {
            found.push((
                r.get::<_, i64>(0)?,
                Reach {
                    file: r.get(1)?,
                    grp: r.get(2)?,
                    in_deg: r.get::<_, Option<i64>>(3)?.unwrap_or(0),
                    out_deg: r.get::<_, Option<i64>>(4)?.unwrap_or(0),
                },
            ));
        }
    }
    Ok(found)
}

/// Walks the reference graph from `req.root`.
pub fn slice(conn: &Connection, req: &GraphRequest) -> Result<GraphSlice> {
    let started = Instant::now();
    let max_depth = req.depth.clamp(1, 5);
    let max_nodes = req.max_nodes.clamp(1, 20_000);
    let group_ids: HashMap<String, i64> = {
        let mut stmt = conn.prepare_cached("SELECT id, name FROM grp")?;
        stmt.query_map([], |r| {
            Ok((r.get::<_, String>(1)?.to_lowercase(), r.get(0)?))
        })?
        .collect::<rusqlite::Result<_>>()?
    };
    let ids_of = |names: &mut dyn Iterator<Item = &str>| -> HashSet<i64> {
        names
            .filter_map(|n| group_ids.get(&n.to_lowercase()).copied())
            .collect()
    };
    let allowed: Option<HashSet<i64>> =
        (!req.groups.is_empty()).then(|| ids_of(&mut req.groups.iter().map(String::as_str)));
    let art: HashSet<i64> = if req.hide_art {
        ids_of(&mut ART_GROUPS.iter().copied())
    } else {
        HashSet::new()
    };

    let root_reach = match crate::entity::file_by_sno(conn, req.root)? {
        Some(f) => Reach {
            file: Some(f.id),
            grp: group_ids.get(&f.group.to_lowercase()).copied(),
            in_deg: f.in_deg,
            out_deg: f.out_deg,
        },
        None => Reach {
            file: None,
            grp: conn
                .prepare_cached("SELECT grp FROM toc WHERE sno = ?1")?
                .query_row([req.root], |r| r.get(0))
                .ok(),
            in_deg: 0,
            out_deg: 0,
        },
    };
    let mut found: HashMap<i64, Found> = HashMap::new();
    let mut order: Vec<i64> = vec![req.root];
    found.insert(
        req.root,
        Found {
            depth: 0,
            reach: root_reach,
            capped: false,
        },
    );
    let mut queue = VecDeque::from([req.root]);
    let mut truncated = false;
    let in_limit = (max_nodes as i64 * 4).max(2000);

    while let Some(sno) = queue.pop_front() {
        let (depth, reach) = {
            let f = &found[&sno];
            (f.depth, f.reach)
        };
        if depth >= max_depth {
            continue;
        }
        let Some(file) = reach.file else {
            continue;
        };
        let degree = match req.direction {
            Direction::Out => reach.out_deg,
            Direction::In => reach.in_deg,
            Direction::Both => reach.in_deg + reach.out_deg,
        };
        let full = found.len() >= max_nodes;
        if full || (sno != req.root && req.hub_limit > 0 && degree > req.hub_limit) {
            // Once the cap is reached the rest of the queue isn't expanded (it may have more links).
            truncated |= full;
            if let Some(f) = found.get_mut(&sno) {
                f.capped = true;
            }
            continue;
        }
        for (next, next_reach) in neighbors(conn, file, sno, req.direction, &req.kinds, in_limit)? {
            if found.contains_key(&next) {
                continue;
            }
            match next_reach.grp {
                Some(g) if art.contains(&g) => continue,
                Some(g) if allowed.as_ref().is_some_and(|a| !a.contains(&g)) => continue,
                None if allowed.is_some() => continue,
                _ => {}
            }
            if found.len() >= max_nodes {
                truncated = true;
                if let Some(f) = found.get_mut(&sno) {
                    f.capped = true;
                }
                break;
            }
            found.insert(
                next,
                Found {
                    depth: depth + 1,
                    reach: next_reach,
                    capped: false,
                },
            );
            order.push(next);
            queue.push_back(next);
        }
    }

    // Names, display names and status.
    let snos = json_list(order.iter().copied());
    let mut names: HashMap<i64, NodeNames> = HashMap::new();
    {
        let mut stmt = conn.prepare_cached(
            "SELECT f.sno, g.name, f.name, f.display FROM file f JOIN grp g ON g.id = f.grp
             WHERE f.sno IN (SELECT value FROM json_each(?1))",
        )?;
        let mut rows = stmt.query([&snos])?;
        while let Some(r) = rows.next()? {
            names.insert(
                r.get(0)?,
                (r.get(1)?, r.get(2)?, r.get(3)?, status::name(status::OK)),
            );
        }
        let mut stmt = conn.prepare_cached(
            "SELECT t.sno, g.name, t.name, t.encrypted FROM toc t LEFT JOIN grp g ON g.id = t.grp
             WHERE t.sno IN (SELECT value FROM json_each(?1))",
        )?;
        let mut rows = stmt.query([&snos])?;
        while let Some(r) = rows.next()? {
            let sno: i64 = r.get(0)?;
            if names.contains_key(&sno) {
                continue;
            }
            let name: Option<String> = r.get(2)?;
            let st = if r.get::<_, i64>(3)? != 0 {
                status::ENCRYPTED
            } else if name.is_some() {
                status::NOT_EXPORTED
            } else {
                status::MISSING
            };
            names.insert(sno, (r.get(1)?, name, None, status::name(st)));
        }
    }
    let group_names: HashMap<i64, &str> =
        group_ids.iter().map(|(n, id)| (*id, n.as_str())).collect();
    let group_display: HashMap<String, String> = {
        let mut stmt = conn.prepare_cached("SELECT name FROM grp")?;
        stmt.query_map([], |r| r.get::<_, String>(0))?
            .filter_map(|n| n.ok())
            .map(|n| (n.to_lowercase(), n))
            .collect()
    };
    let nodes: Vec<GraphNode> = order
        .iter()
        .map(|sno| {
            let f = &found[sno];
            let (group, name, display, st) = names.get(sno).cloned().unwrap_or_else(|| {
                let group = f
                    .reach
                    .grp
                    .and_then(|g| group_names.get(&g))
                    .and_then(|n| group_display.get(*n).cloned());
                (group, None, None, status::name(status::MISSING))
            });
            GraphNode {
                sno: *sno,
                group,
                name,
                display,
                status: st,
                depth: f.depth,
                in_deg: f.reach.in_deg,
                out_deg: f.reach.out_deg,
                capped: f.capped,
            }
        })
        .collect();

    // Every edge between the nodes, so links between siblings show too. The `+` keeps SQLite on the
    // per-source index; probing (dst, src) pairs instead is quadratic in the node count.
    let files = json_list(order.iter().filter_map(|s| found[s].reach.file));
    let mut edges = Vec::new();
    let mut queries: Vec<(RefKind, &str)> = Vec::new();
    if req.kinds.contains(&RefKind::Sno) {
        queries.push((
            RefKind::Sno,
            "SELECT f.sno, r.dst, group_concat(DISTINCT p.path), count(*)
             FROM sno_ref r JOIN file f ON f.id = r.src JOIN path p ON p.id = r.path
             WHERE r.src IN (SELECT value FROM json_each(?1)) AND +r.dst IN (SELECT value FROM json_each(?2))
             GROUP BY r.src, r.dst",
        ));
    }
    if req.kinds.contains(&RefKind::Gbid) {
        queries.push((
            RefKind::Gbid,
            "SELECT f.sno, t.sno, group_concat(DISTINCT p.path), count(*)
             FROM gbid_ref r JOIN gb_row b ON b.gbid = r.gbid AND b.gb_type = r.gb_type
             JOIN file f ON f.id = r.src JOIN file t ON t.id = b.file JOIN path p ON p.id = r.path
             WHERE r.src IN (SELECT value FROM json_each(?1)) AND +b.file IN (SELECT value FROM json_each(?1))
             GROUP BY r.src, b.file",
        ));
    }
    for (kind, q) in queries {
        let mut stmt = conn.prepare_cached(q)?;
        let mut rows = if stmt.parameter_count() == 1 {
            stmt.query(params![files])?
        } else {
            stmt.query(params![files, snos])?
        };
        while let Some(r) = rows.next()? {
            let (src, dst): (i64, i64) = (r.get(0)?, r.get(1)?);
            if src == dst {
                continue;
            }
            let paths: Option<String> = r.get(2)?;
            edges.push(GraphEdge {
                src,
                dst,
                kind,
                paths: paths
                    .unwrap_or_default()
                    .split(',')
                    .map(str::to_owned)
                    .collect(),
                count: r.get(3)?,
            });
        }
    }

    log::info!(
        target: "graph",
        "walked {} levels: {} nodes, {} edges in {}{}",
        max_depth,
        crate::util::count(nodes.len() as u64),
        crate::util::count(edges.len() as u64),
        crate::util::elapsed(started.elapsed()),
        if truncated { " (cut at the node limit)" } else { "" }
    );
    Ok(GraphSlice {
        root: req.root,
        nodes,
        edges,
        truncated,
        elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
    })
}
