//! The texts a cipher run reads: game text from the index (string lists by kind, narrowed to new text, a name or
//! one file) and text the user pasted or opened. One item is one list or one pasted text; its pages are the list's
//! rows (or the pasted text cut at `---` lines).

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TextKind {
    /// Lore entries (the conversations Lore files point at).
    Lore,
    Conversations,
    Quests,
    /// Items, affixes and powers.
    Items,
    /// Actors (signs included), worlds and areas.
    Places,
    /// Lists that belong to no file, and every other kind.
    Other,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameText {
    /// Empty = every kind.
    #[serde(default)]
    pub kinds: Vec<TextKind>,
    /// Only rows whose text isn't in this older build (its id).
    #[serde(default)]
    pub new_since: Option<String>,
    /// Only lists whose name (or their file's name) contains this.
    #[serde(default)]
    pub name: Option<String>,
    /// Only one list: its name or its file's name.
    #[serde(default)]
    pub file: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PastedText {
    pub name: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextSpec {
    #[serde(default)]
    pub game: Option<GameText>,
    #[serde(default)]
    pub pasted: Vec<PastedText>,
}

#[derive(Debug, Clone)]
pub struct Item {
    pub name: String,
    /// What it is: "StringList/<name>" or "pasted".
    pub source: String,
    pub pages: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct Corpus {
    pub items: Vec<Item>,
}

impl Corpus {
    pub fn letters(&self) -> usize {
        self.items
            .iter()
            .flat_map(|i| &i.pages)
            .map(|p| p.chars().filter(|c| c.is_alphanumeric()).count())
            .sum()
    }
}

/// A pasted text as one item; a line of `---` (or a form feed) starts a new page.
pub fn pasted_item(p: &PastedText) -> Item {
    let mut pages = Vec::new();
    let mut cur = String::new();
    for line in p.text.replace('\r', "").split('\n') {
        if line.trim() == "---" || line.contains('\u{c}') {
            if !cur.trim().is_empty() {
                pages.push(std::mem::take(&mut cur).trim_end().to_string());
            }
            cur.clear();
            continue;
        }
        cur.push_str(line);
        cur.push('\n');
    }
    if !cur.trim().is_empty() {
        pages.push(cur.trim_end().to_string());
    }
    Item {
        name: p.name.clone(),
        source: "pasted".into(),
        pages,
    }
}

fn kind_of(group: Option<&str>, lore: bool) -> TextKind {
    match group {
        Some("Conversation") if lore => TextKind::Lore,
        Some("Conversation") => TextKind::Conversations,
        Some("Quest" | "QuestChain") => TextKind::Quests,
        Some(
            "Item" | "ItemType" | "Affix" | "Power" | "CollectiblePower" | "ParagonGlyphAffix"
            | "Recipe",
        ) => TextKind::Items,
        Some("Actor" | "World" | "LevelArea" | "Territory" | "Subzone" | "MarkerSet") => {
            TextKind::Places
        }
        _ => TextKind::Other,
    }
}

/// Text without StringList markup (`{c_*}`, `{icon:…}`), with `\n` kept.
pub fn plain_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut depth = 0u32;
    for c in s.chars() {
        match c {
            '{' => depth += 1,
            '}' if depth > 0 => depth -= 1,
            '\r' => {}
            _ if depth > 0 => {}
            '\n' => out.push('\n'),
            _ if c.is_control() => {}
            _ => out.push(c),
        }
    }
    out.trim().to_string()
}

/// Game text from one build's index.
pub fn game_items(
    conn: &Connection,
    older: Option<&Connection>,
    spec: &GameText,
) -> Result<Vec<Item>> {
    let lore: HashSet<i64> = {
        let mut stmt = conn.prepare(
            "SELECT DISTINCT e.id FROM sno_ref r JOIN file lf ON lf.id = r.src JOIN grp lg ON lg.id = lf.grp
             JOIN file e ON e.sno = r.dst WHERE lg.name = 'Lore'",
        )?;
        stmt.query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?
    };
    let old: Option<HashSet<(String, String, String)>> = match older {
        Some(o) => {
            let mut stmt = o.prepare(
                "SELECT f.name, l.label, l.text FROM label l JOIN file f ON f.id = l.file",
            )?;
            Some(
                stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                    .collect::<rusqlite::Result<_>>()?,
            )
        }
        None => None,
    };
    let kinds: HashSet<TextKind> = spec.kinds.iter().copied().collect();
    let name = spec
        .name
        .as_deref()
        .map(str::to_lowercase)
        .filter(|s| !s.is_empty());
    let file = spec
        .file
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let file = file.map(|f| f.rsplit('/').next().unwrap_or(&f).to_string());
    let mut stmt = conn.prepare(
        "SELECT l.file, f.name, l.label, l.text, e.id, e.name, g.name
         FROM label l JOIN file f ON f.id = l.file
         LEFT JOIN strlist s ON s.stl = l.file LEFT JOIN file e ON e.id = s.entity LEFT JOIN grp g ON g.id = e.grp
         ORDER BY f.name COLLATE NOCASE, l.file, l.id",
    )?;
    let mut rows = stmt.query([])?;
    let mut items: Vec<Item> = Vec::new();
    let mut by_file: HashMap<i64, usize> = HashMap::new();
    while let Some(r) = rows.next()? {
        let fid: i64 = r.get(0)?;
        let list: String = r.get(1)?;
        let label: String = r.get(2)?;
        let text: String = r.get(3)?;
        let ent: Option<i64> = r.get(4)?;
        let ent_name: Option<String> = r.get(5)?;
        let group: Option<String> = r.get(6)?;
        if text.trim().is_empty() {
            continue;
        }
        let kind = kind_of(group.as_deref(), ent.is_some_and(|e| lore.contains(&e)));
        if !kinds.is_empty() && !kinds.contains(&kind) {
            continue;
        }
        let lname = list.to_lowercase();
        let ename = ent_name.as_deref().unwrap_or("").to_lowercase();
        if let Some(n) = &name
            && !lname.contains(n.as_str())
            && !ename.contains(n.as_str())
        {
            continue;
        }
        if let Some(f) = &file
            && lname != *f
            && ename != *f
        {
            continue;
        }
        if let Some(old) = &old
            && old.contains(&(list.clone(), label, text.clone()))
        {
            continue;
        }
        let page = plain_text(&text);
        if page.is_empty() {
            continue;
        }
        let at = *by_file.entry(fid).or_insert_with(|| {
            items.push(Item {
                name: list.clone(),
                source: format!("StringList/{list}"),
                pages: Vec::new(),
            });
            items.len() - 1
        });
        items[at].pages.push(page);
    }
    Ok(items)
}

/// Every word (4+ letters, lowercase) of the build's display names: what the "names" judge looks for.
pub fn display_words(conn: &Connection) -> Result<HashSet<String>> {
    let mut stmt =
        conn.prepare("SELECT display FROM file WHERE display IS NOT NULL AND display <> ''")?;
    let mut out = HashSet::new();
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let d: String = r.get(0)?;
        for w in plain_text(&d).split(|c: char| !c.is_alphabetic()) {
            if w.chars().count() >= 4 {
                out.insert(w.to_lowercase());
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pasted_pages_and_markup() {
        let it = pasted_item(&PastedText {
            name: "t".into(),
            text: "One\r\ntwo\n---\nthree\n".into(),
        });
        assert_eq!(it.pages, vec!["One\ntwo", "three"]);
        assert_eq!(
            plain_text("{c_gold}Old{/c} mill\n{icon:x}road"),
            "Old mill\nroad"
        );
    }
}
