//! A world's dungeon type for "How do I get in?": its DungeonArchetypes row (seasonal flag, map icon
//! condition), the key / sigil lists (KeyedDungeonTypes `arDungeons`) that include it with the conditions
//! reading those lists, and badges (season-gated, Torment-gated, expansion). Read on demand.

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use crate::doc::Link;
use crate::entity::{self, RefKind, Target, target_of};
use crate::search::{BRIEF_COLS, FileBrief, brief};
use crate::source::Source;

/// A key / sigil list that includes the world.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyList {
    /// The KeyedDungeonTypes row, e.g. `S15_MinorTemporalRift`.
    pub row: String,
    pub table: FileBrief,
    /// How many dungeons the list holds.
    pub dungeons: usize,
    /// `snoKeyedDungeonSigilItem`: the key or sigil item.
    pub sigil: Option<Target>,
    /// Conditions that read the row (e.g. `DungeonStatus_IsKeyActive_*`).
    pub conditions: Vec<FileBrief>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Badge {
    pub label: String,
    /// What it was read from.
    pub why: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DungeonType {
    /// The world's `gbidDungeonArchetype` (a DungeonArchetypes row), resolved.
    pub archetype: Option<Link>,
    /// Where the row sits in its file, for showing its fields.
    pub row_pointer: Option<Vec<String>>,
    pub seasonal: Option<bool>,
    pub map_icon_condition: Option<Target>,
    pub key_lists: Vec<KeyList>,
    /// Campaign enable conditions of the `global_markers` portals leading in.
    pub enabled_by: Vec<Target>,
    pub badges: Vec<Badge>,
}

fn sno_of(v: &Value) -> Option<i64> {
    match v.get("__type__").and_then(Value::as_str) {
        Some("DT_SNO" | "DT_SNO_NAME") => {
            v.get("__raw__").and_then(Value::as_i64).filter(|&s| s > 0)
        }
        _ => None,
    }
}

/// Rows of a GameBalance file: (pointer, row object).
fn rows(doc: &Value) -> Vec<(Vec<String>, &Value)> {
    let mut out = Vec::new();
    for (i, data) in doc
        .get("ptData")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
    {
        for (j, row) in data
            .get("tEntries")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .enumerate()
        {
            out.push((
                vec![
                    "ptData".into(),
                    i.to_string(),
                    "tEntries".into(),
                    j.to_string(),
                ],
                row,
            ));
        }
    }
    out
}

fn row_name(row: &Value) -> Option<&str> {
    row.get("tHeader")?.get("szName")?.as_str()
}

fn relpath(conn: &Connection, file_id: i64) -> Result<String> {
    Ok(
        conn.query_row("SELECT relpath FROM file WHERE id = ?1", [file_id], |r| {
            r.get(0)
        })?,
    )
}

/// True when a condition (or one it names, one level down) tests a world tier of Torment I (4) or higher.
fn torment_gated(conn: &Connection, src: &Source, condition: i64, depth: u32) -> bool {
    fn walk(v: &Value, nested: &mut Vec<i64>) -> bool {
        match v {
            Value::Object(m) => {
                let ty = m.get("__type__").and_then(Value::as_str).unwrap_or("");
                if ty.ends_with("WorldTierSubcondition")
                    && m.get("eWorldTier")
                        .and_then(Value::as_i64)
                        .is_some_and(|t| t >= 4)
                {
                    return true;
                }
                if let Some(s) = m.get("snoCondition").and_then(sno_of) {
                    nested.push(s);
                }
                m.values().any(|c| walk(c, nested))
            }
            Value::Array(a) => a.iter().any(|c| walk(c, nested)),
            _ => false,
        }
    }
    let Ok(Some(file)) = entity::file_by_sno(conn, condition) else {
        return false;
    };
    let Ok(text) = src.read_string(&file.relpath) else {
        return false;
    };
    let Ok(doc) = serde_json::from_str::<Value>(&text) else {
        return false;
    };
    let mut nested = Vec::new();
    if walk(
        doc.get("ptRootCondition").unwrap_or(&Value::Null),
        &mut nested,
    ) {
        return true;
    }
    depth > 0
        && nested
            .into_iter()
            .any(|c| torment_gated(conn, src, c, depth - 1))
}

/// The world's dungeon type. `portal_conditions` are the conditions on the portals leading in, by role
/// (`enable` for campaign enable conditions). None when the world has no dungeon archetype.
pub fn dungeon_type(
    conn: &Connection,
    src: &Source,
    world: i64,
    portal_conditions: &[(&str, i64)],
) -> Result<Option<DungeonType>> {
    let Some(file) = entity::file_by_sno(conn, world)? else {
        return Ok(None);
    };
    let archetype: Option<(i64, i64, String, i64)> = conn
        .prepare_cached(
            "SELECT r.gbid, r.gb_type, b.name, b.file FROM gbid_ref r JOIN path p ON p.id = r.path
             LEFT JOIN gb_row b ON b.gbid = r.gbid AND b.gb_type = r.gb_type
             WHERE r.src = ?1 AND p.path = '.gbidDungeonArchetype' LIMIT 1",
        )?
        .query_row([file.id], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                r.get::<_, Option<i64>>(3)?.unwrap_or(-1),
            ))
        })
        .optional()?;
    let mut out = DungeonType {
        archetype: None,
        row_pointer: None,
        seasonal: None,
        map_icon_condition: None,
        key_lists: Vec::new(),
        enabled_by: Vec::new(),
        badges: Vec::new(),
    };
    let mut gates: Vec<i64> = Vec::new();
    if let Some((gbid, gb_type, name, table)) = &archetype {
        let mut link = Link {
            kind: RefKind::Gbid,
            sno: None,
            group: None,
            name: (!name.is_empty()).then(|| name.clone()),
            display: None,
            status: None,
            value: Some(*gbid),
            gb_type: Some(*gb_type),
            detail: None,
            marker: None,
        };
        entity::resolve_link_cached(conn, &mut link, &mut entity::LinkCache::new())?;
        out.archetype = Some(link);
        if *table >= 0 {
            let text = src.read_string(&relpath(conn, *table)?)?;
            let doc: Value = serde_json::from_str(&text)?;
            if let Some((pointer, row)) = rows(&doc)
                .into_iter()
                .find(|(_, r)| row_name(r) == Some(name))
            {
                out.row_pointer = Some(pointer);
                out.seasonal = row
                    .get("bIsSeasonal")
                    .and_then(Value::as_i64)
                    .map(|v| v != 0);
                if let Some(c) = row.get("snoShowMapIconCondition").and_then(sno_of) {
                    out.map_icon_condition = target_of(conn, c)?;
                    gates.push(c);
                }
            }
        }
    }

    // Key / sigil lists: GameBalance rows whose arDungeons name the world.
    let tables: Vec<(i64, FileBrief)> = conn
        .prepare_cached(&format!(
            "SELECT DISTINCT f.id, {BRIEF_COLS} FROM sno_ref r JOIN path p ON p.id = r.path
             JOIN file f ON f.id = r.src JOIN grp g ON g.id = f.grp
             WHERE r.dst = ?1 AND p.path LIKE '%.arDungeons[]' AND g.name = 'GameBalance'"
        ))?
        .query_map([world], |r| Ok((r.get(0)?, brief(r, 1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (table_id, table) in tables {
        let text = src.read_string(&relpath(conn, table_id)?)?;
        let doc: Value = serde_json::from_str(&text)?;
        for (_, row) in rows(&doc) {
            let dungeons: Vec<i64> = row
                .get("arDungeons")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(sno_of)
                .collect();
            if !dungeons.contains(&world) {
                continue;
            }
            let name = row_name(row).unwrap_or_default().to_string();
            let mut conditions = Vec::new();
            if let Some((gbid, gb_type)) = entity::row_key(conn, table_id, &name)? {
                conditions = entity::row_readers(conn, gbid, gb_type, 200)?
                    .into_iter()
                    .map(|r| r.source)
                    .filter(|s| s.group == "Condition")
                    .collect();
            }
            out.key_lists.push(KeyList {
                row: name,
                table: table.clone(),
                dungeons: dungeons.len(),
                sigil: match row.get("snoKeyedDungeonSigilItem").and_then(sno_of) {
                    Some(s) => target_of(conn, s)?,
                    None => None,
                },
                conditions,
            });
        }
    }

    for (role, c) in portal_conditions {
        if *role == "enable"
            && !out.enabled_by.iter().any(|t| t.sno == Some(*c))
            && let Some(t) = target_of(conn, *c)?
        {
            out.enabled_by.push(t);
        }
        gates.push(*c);
    }
    if archetype.is_none() && out.key_lists.is_empty() {
        return Ok(None);
    }

    // Badges, each saying what it was read from.
    let named = |t: &Target| t.name.clone().unwrap_or_default();
    let season_conditions: Vec<String> = out
        .enabled_by
        .iter()
        .chain(out.map_icon_condition.iter())
        .map(named)
        .filter(|n| n.starts_with("Season_Active_Season") || n.starts_with("IsSeason"))
        .collect();
    if out.seasonal == Some(true) || !season_conditions.is_empty() {
        let mut why = Vec::new();
        if out.seasonal == Some(true) {
            why.push("bIsSeasonal is 1".to_string());
        }
        why.extend(season_conditions.iter().map(|n| format!("condition {n}")));
        out.badges.push(Badge {
            label: "Season-gated".into(),
            why: why.join("; "),
        });
    }
    gates.sort_unstable();
    gates.dedup();
    if let Some(c) = gates.iter().find(|&&c| torment_gated(conn, src, c, 1)) {
        let name = target_of(conn, *c)?
            .and_then(|t| t.name)
            .unwrap_or_else(|| c.to_string());
        out.badges.push(Badge {
            label: "Torment-gated".into(),
            why: format!("{name} tests a world tier of Torment I or higher"),
        });
    }
    let expansion = [
        file.name.as_str(),
        out.archetype
            .as_ref()
            .and_then(|a| a.name.as_deref())
            .unwrap_or(""),
    ]
    .into_iter()
    .find(|n| n.starts_with("X1_") || n.starts_with("X2_"));
    if let Some(n) = expansion {
        out.badges.push(Badge {
            label: "Expansion".into(),
            why: format!("inferred from the name {n} (the export has no licence field for worlds)"),
        });
    }
    Ok(Some(out))
}
