//! Badges for a file's header (Season N, seasonal item, hidden recipe, placeholder, no strings, encrypted,
//! PTR / cheat, unreferenced, voiced), each saying what it was read from, and the speech link between a
//! Conversation and the wWiseSoundBank of the same name. Read on demand, apart from the header.

use std::sync::LazyLock;

use anyhow::Result;
use regex::Regex;
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use crate::entity::{self, Target, target_of};
use crate::source::Source;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Badge {
    pub label: String,
    /// What it was read from.
    pub why: String,
}

impl Badge {
    fn new(label: impl Into<String>, why: impl Into<String>) -> Badge {
        Badge {
            label: label.into(),
            why: why.into(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBadges {
    pub badges: Vec<Badge>,
    /// A Conversation's voice lines (the wWiseSoundBank of the same name), or a sound bank's Conversation.
    pub speech: Option<Target>,
}

/// Files read for flags (Item, Recipe) are skipped above this size.
const READ_MAX: i64 = 4 << 20;

/// "PH" as its own word in a display name: "PH Vases", "[PH] Lycander", "S15 Rep Tracker (PH)", "PH: …".
static PLACEHOLDER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(^|[\s\[(])PH([\s\]):_-]|$)").expect("placeholder pattern"));

/// A display name that marks a placeholder, and why.
pub fn placeholder(name: &str, display: Option<&str>) -> Option<String> {
    let display = display?.trim();
    if PLACEHOLDER.is_match(display) {
        return Some(format!("the display name \"{display}\" says PH"));
    }
    let id_like = name.contains('_') || name.chars().any(|c| c.is_ascii_digit());
    (display == name && id_like).then(|| "the display name is the internal name".to_string())
}

/// A PTR or cheat file, by name.
pub fn ptr_or_cheat(name: &str) -> bool {
    name.starts_with("PTR_") || name.contains("Cheat")
}

fn same_name(conn: &Connection, group: &str, name: &str) -> Result<Option<i64>> {
    Ok(conn
        .prepare_cached(
            "SELECT f.sno FROM file f JOIN grp g ON g.id = f.grp WHERE g.name = ?1 AND f.name = ?2 COLLATE NOCASE
             LIMIT 1",
        )?
        .query_row([group, name], |r| r.get(0))
        .optional()?)
}

pub fn badges(conn: &Connection, src: &Source, sno: i64) -> Result<FileBadges> {
    let mut out = FileBadges::default();
    let Some(file) = entity::file_by_sno(conn, sno)? else {
        let encrypted: Option<(i64, Option<String>)> = conn
            .prepare_cached("SELECT encrypted, key_id FROM toc WHERE sno = ?1")?
            .query_row([sno], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        if let Some((1.., key)) = encrypted {
            let why = match key {
                Some(k) => format!("EncryptedSNOs lists it (key {k})"),
                None => "EncryptedSNOs lists it".to_string(),
            };
            out.badges.push(Badge::new("Encrypted", why));
        }
        return Ok(out);
    };

    // Season N from arSeasons
    let seasons: Vec<String> = conn
        .prepare_cached(
            "SELECT DISTINCT COALESCE(sf.name, t.name) AS n FROM sno_ref r JOIN path p ON p.id = r.path
             LEFT JOIN file sf ON sf.sno = r.dst LEFT JOIN toc t ON t.sno = r.dst
             WHERE r.src = ?1 AND p.path LIKE '%arSeasons[]' ORDER BY n",
        )?
        .query_map([file.id], |r| r.get::<_, Option<String>>(0))?
        .filter_map(|r| r.ok().flatten())
        .collect();
    for s in &seasons {
        out.badges
            .push(Badge::new(s.clone(), format!("arSeasons names Season/{s}")));
    }

    // flags read from the file
    if matches!(file.group.as_str(), "Item" | "Recipe")
        && file.size <= READ_MAX
        && let Ok(text) = src.read_string(&file.relpath)
        && let Ok(doc) = serde_json::from_str::<Value>(&text)
    {
        let flag = |k: &str| doc.get(k).and_then(Value::as_i64).is_some_and(|v| v != 0);
        if flag("bSeasonItem") {
            out.badges
                .push(Badge::new("Seasonal item", "bSeasonItem is 1"));
        }
        if flag("bRecipeIsHidden") {
            out.badges
                .push(Badge::new("Hidden recipe", "bRecipeIsHidden is 1"));
        }
    }

    if let Some(why) = placeholder(&file.name, file.display.as_deref()) {
        out.badges.push(Badge::new("Placeholder", why));
    }
    if ptr_or_cheat(&file.name) {
        out.badges.push(Badge::new(
            "PTR / cheat",
            "the name starts with PTR_ or contains Cheat",
        ));
    }

    // no strings, in a group where most files have them
    let has_strings = conn
        .prepare_cached("SELECT 1 FROM strlist WHERE entity = ?1 LIMIT 1")?
        .query_row([file.id], |_| Ok(()))
        .optional()?
        .is_some();
    if !has_strings && file.group != "StringList" {
        let (with, all): (i64, i64) = conn
            .prepare_cached(
                "SELECT (SELECT COUNT(DISTINCT s.entity) FROM strlist s JOIN file e ON e.id = s.entity
                         WHERE e.grp = f.grp),
                        (SELECT COUNT(*) FROM file x WHERE x.grp = f.grp)
                 FROM file f WHERE f.id = ?1",
            )?
            .query_row([file.id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        if all > 0 && with * 2 >= all {
            out.badges.push(Badge::new(
                "No strings",
                format!(
                    "no StringList names it, though {with} of {all} {} files have one",
                    file.group
                ),
            ));
        }
    }

    // speech: a Conversation and the sound bank of the same name
    let other = match file.group.as_str() {
        "Conversation" => Some("wWiseSoundBank"),
        "wWiseSoundBank" => Some("Conversation"),
        _ => None,
    };
    if let Some(other) = other
        && let Some(s) = same_name(conn, other, &file.name)?
    {
        out.speech = target_of(conn, s)?;
        if file.group == "Conversation" {
            out.badges.push(Badge::new(
                "Voiced",
                format!("wWiseSoundBank/{} has the same name", file.name),
            ));
        }
    }
    // unreferenced (a StringList is reached through its entity and a sound bank through its Conversation,
    // not by reference)
    let is_entity_list = file.group == "StringList"
        && conn
            .prepare_cached("SELECT 1 FROM strlist WHERE stl = ?1 LIMIT 1")?
            .query_row([file.id], |_| Ok(()))
            .optional()?
            .is_some();
    let bank = file.group == "wWiseSoundBank" && out.speech.is_some();
    if !is_entity_list && !bank && entity::incoming_count(conn, sno, Some(file.id))? == 0 {
        out.badges.push(Badge::new(
            "Unreferenced",
            "no file references it (SNO, GameBalance row, atlas frame or label)",
        ));
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placeholders_and_cheats() {
        assert!(placeholder("A", Some("PH Vases")).is_some());
        assert!(placeholder("A", Some("[PH] Lycander")).is_some());
        assert!(placeholder("A", Some("S15 Rep Tracker (PH)")).is_some());
        assert!(placeholder("A", Some("PH: test")).is_some());
        assert!(placeholder("A", Some("Phalanx")).is_none());
        assert!(placeholder("A", Some("Philios' Journal")).is_none());
        assert!(placeholder("Test_Item_01", Some("Test_Item_01")).is_some());
        assert!(placeholder("Red", Some("Red")).is_none());
        assert!(ptr_or_cheat("PTR_CheatVendor_Test"));
        assert!(ptr_or_cheat("Test_CheatSheet"));
        assert!(!ptr_or_cheat("Test_PTRS"));
    }
}
