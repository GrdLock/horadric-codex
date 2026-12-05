//! Implied links: files tied only by matching names, never by a reference field.
//!
//! - a scene and its layer marker sets "<Scene> (<Layer>)" that its own layer list doesn't name;
//! - a world and the layer sets, tilesets and own marker sets the Dungeon rules give it (`dungeon::LinkIndex`);
//! - a file and the string list that holds its text;
//! - a Conversation and the wWiseSoundBank of the same name.
//!
//! Links point from the owner to the part (world → layer set, file → string list), so walking out of a world reaches
//! its layers. Pairs that a reference field already ties are left out. Built once per index and kept in memory.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;

use crate::dungeon::{Confidence, LinkIndex, LinkRules};
use crate::schema;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImpliedLink {
    pub src: i64,
    pub dst: i64,
    /// layerOfScene / layerName / family / relatedLayer / portalSibling / tileset / ownSet / strings / speech.
    pub rule: &'static str,
    /// Why the link was made, in a sentence.
    pub why: String,
    pub confidence: Confidence,
}

pub struct ImpliedMap {
    links: Vec<ImpliedLink>,
    out: HashMap<i64, Vec<usize>>,
    inc: HashMap<i64, Vec<usize>>,
    pub elapsed_ms: u64,
}

impl ImpliedMap {
    pub fn len(&self) -> usize {
        self.links.len()
    }

    pub fn is_empty(&self) -> bool {
        self.links.is_empty()
    }

    /// Links from `sno` (it is the owner).
    pub fn out_of(&self, sno: i64) -> impl Iterator<Item = &ImpliedLink> {
        self.out
            .get(&sno)
            .into_iter()
            .flatten()
            .map(|&i| &self.links[i])
    }

    /// Links into `sno` (it is the part).
    pub fn into(&self, sno: i64) -> impl Iterator<Item = &ImpliedLink> {
        self.inc
            .get(&sno)
            .into_iter()
            .flatten()
            .map(|&i| &self.links[i])
    }

    /// Every link between nodes of `set`.
    pub fn among<'a>(&'a self, set: &'a HashSet<i64>) -> impl Iterator<Item = &'a ImpliedLink> {
        set.iter()
            .flat_map(move |s| self.out_of(*s))
            .filter(|l| set.contains(&l.dst))
    }

    pub fn build(conn: &Connection, rules: LinkRules) -> Result<ImpliedMap> {
        let t0 = Instant::now();
        // an index without worlds, scenes or marker sets still has string lists and conversations
        let idx = LinkIndex::build(conn, rules).ok();
        let mut links: Vec<ImpliedLink> = Vec::new();
        let mut seen: HashSet<(i64, i64)> = HashSet::new();
        // a pair a reference field already ties the same way round needs no implied link
        let mut real = conn.prepare(
            "SELECT 1 FROM sno_ref r JOIN file a ON a.id = r.src WHERE a.sno = ?1 AND r.dst = ?2 LIMIT 1",
        )?;
        let mut push = |src: i64,
                        dst: i64,
                        rule: &'static str,
                        why: String,
                        confidence: Confidence|
         -> Result<()> {
            if src == dst || !seen.insert((src, dst)) {
                return Ok(());
            }
            if real.query_row([src, dst], |_| Ok(())).optional()?.is_some() {
                return Ok(());
            }
            links.push(ImpliedLink {
                src,
                dst,
                rule,
                why,
                confidence,
            });
            Ok(())
        };

        for (set, scene, layer) in idx.iter().flat_map(|i| i.layer_sets()) {
            push(
                scene.sno,
                set.sno,
                "layerOfScene",
                format!(
                    "“{}” is named “<scene> ({layer})”: a layer of this scene that the scene doesn't list.",
                    set.name
                ),
                Confidence::Exact,
            )?;
        }
        let worlds: Vec<(i64, i64, String)> = idx
            .iter()
            .flat_map(|i| i.worlds())
            .map(|(s, f, n)| (s, f, n.to_string()))
            .collect();
        for (sno, file_id, name) in &worlds {
            let Some(idx) = &idx else { break };
            let (tiles, content) = idx.interior(conn, *sno, *file_id, name, true)?;
            for t in tiles {
                let dst = t.layer_set.as_ref().map_or(t.scene.sno, |l| l.sno);
                push(*sno, dst, t.rule, t.evidence, t.confidence)?;
            }
            for c in content {
                push(*sno, c.set.sno, "ownSet", c.evidence, c.confidence)?;
            }
        }
        for (owner, stl, owner_name) in conn
            .prepare(
                "SELECT e.sno, t.sno, e.name FROM strlist s JOIN file e ON e.id = s.entity JOIN file t ON t.id = s.stl",
            )?
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?
        {
            push(
                owner,
                stl,
                "strings",
                format!("This string list holds the text of {owner_name} (named after it)."),
                Confidence::Exact,
            )?;
        }
        for (conv, bank) in conn
            .prepare(
                // the (grp, name NOCASE) index needs the NOCASE compare
                "SELECT c.sno, b.sno FROM file c
                 JOIN file b ON b.grp = (SELECT id FROM grp WHERE name = 'wWiseSoundBank')
                            AND b.name = c.name COLLATE NOCASE
                 WHERE c.grp = (SELECT id FROM grp WHERE name = 'Conversation')",
            )?
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?
        {
            push(
                conv,
                bank,
                "speech",
                "The sound bank has the same name: it holds this conversation's voice lines."
                    .into(),
                Confidence::Exact,
            )?;
        }

        let mut out: HashMap<i64, Vec<usize>> = HashMap::new();
        let mut inc: HashMap<i64, Vec<usize>> = HashMap::new();
        for (i, l) in links.iter().enumerate() {
            out.entry(l.src).or_default().push(i);
            inc.entry(l.dst).or_default().push(i);
        }
        let elapsed_ms = t0.elapsed().as_millis() as u64;
        log::info!(target: "graph", "linked files by name: {} links in {}", crate::util::count(links.len() as u64),
                   crate::util::elapsed(t0.elapsed()));
        Ok(ImpliedMap {
            links,
            out,
            inc,
            elapsed_ms,
        })
    }
}

type CacheKey = (String, Option<String>);
static CACHE: Mutex<Vec<(CacheKey, Arc<ImpliedMap>)>> = Mutex::new(Vec::new());
/// Held while a map is built, so a second caller (a graph opened during the warm-up) waits for it instead of building
/// the same map again.
static BUILDING: Mutex<()> = Mutex::new(());

fn cached_hit(key: &CacheKey) -> Option<Arc<ImpliedMap>> {
    CACHE
        .lock()
        .ok()
        .and_then(|c| c.iter().find(|(k, _)| k == key).map(|(_, m)| m.clone()))
}

/// The map of this index, built on first use and kept for the two most recent indexes.
pub fn cached(conn: &Connection, rules: LinkRules) -> Result<Arc<ImpliedMap>> {
    let key: CacheKey = (
        conn.path().unwrap_or_default().to_string(),
        schema::get_meta(conn, "indexed_at")?,
    );
    if let Some(hit) = cached_hit(&key) {
        return Ok(hit);
    }
    let _building = BUILDING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(hit) = cached_hit(&key) {
        return Ok(hit);
    }
    let map = Arc::new(ImpliedMap::build(conn, rules)?);
    if let Ok(mut c) = CACHE.lock() {
        c.retain(|(k, _)| k.0 != key.0);
        c.insert(0, (key, map.clone()));
        c.truncate(2);
    }
    Ok(map)
}

/// One implied link of a file, for "Also linked by name".
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImpliedRow {
    /// The file at the other end.
    pub other: crate::entity::Target,
    /// out: this file is the owner (a world and its layer); in: the other file is.
    pub direction: &'static str,
    pub rule: &'static str,
    pub why: String,
    pub confidence: Confidence,
}

/// The implied links of one file, both ways, surest first.
pub fn rows_for(conn: &Connection, map: &ImpliedMap, sno: i64) -> Result<Vec<ImpliedRow>> {
    let mut rows = Vec::new();
    for (l, direction, other) in map
        .out_of(sno)
        .map(|l| (l, "out", l.dst))
        .chain(map.into(sno).map(|l| (l, "in", l.src)))
    {
        if let Some(t) = crate::entity::target_of(conn, other)? {
            rows.push(ImpliedRow {
                other: t,
                direction,
                rule: l.rule,
                why: l.why.clone(),
                confidence: l.confidence,
            });
        }
    }
    rows.sort_by(|a, b| {
        (a.confidence, a.direction, a.other.name.as_deref()).cmp(&(
            b.confidence,
            b.direction,
            b.other.name.as_deref(),
        ))
    });
    Ok(rows)
}
