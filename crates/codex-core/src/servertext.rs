//! Text with no sender in the client: the rows of string lists that aren't an entity's own strings, with how many
//! files use each label and the first indexed build that has it.
//!
//! A label can be used three ways, all counted: by name (`StringLabelHandleEx {snoStringList, szLabel}`, table
//! `label_ref`), by hash (an `h*` handle field holding the label's ×33 hash, `hash_link`; ambiguous when other lists
//! have a label of the same name) and as a server message (`ScriptEventParamString.szString` equal to the label,
//! `str_link`). "No sender" means none of these: the client files never name it, so if the line is shown, something
//! outside the client (the server) sends it.

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use rusqlite::{Connection, params};
use serde::Serialize;

use crate::search::{BRIEF_COLS, FileBrief, brief};

/// Files listed per label (all are counted).
const FILES_LISTED: usize = 5;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextRow {
    pub list: FileBrief,
    pub label: String,
    pub text: String,
    /// Files naming the label through a `StringLabelHandleEx`.
    pub by_name: usize,
    /// Files holding the label's hash in a handle field (other than the list itself).
    pub by_hash: usize,
    /// Files sending it as a server message (`szString` equal to the label).
    pub by_message: usize,
    /// Distinct files over all three.
    pub files: usize,
    pub file_list: Vec<FileBrief>,
    /// String lists with a label of the same hash: above 1, hash references may mean another list.
    pub hash_lists: usize,
    /// Nothing but placeholders (`{param1}: {param2}`) and punctuation.
    pub template: bool,
    /// The first indexed build that has this list and label (None: this build is the first).
    pub first_build: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListSummary {
    pub list: FileBrief,
    pub labels: usize,
    pub no_sender: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerTextReport {
    /// Every free-standing list, with its counts (before the filters).
    pub lists: Vec<ListSummary>,
    /// The rows that pass the filters, one page.
    pub rows: Vec<TextRow>,
    /// Rows that pass the filters.
    pub total: usize,
    /// Labels in free-standing lists.
    pub labels: usize,
    /// The builds checked for "first build", oldest first.
    pub earlier: Vec<String>,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Default)]
pub struct TextQuery {
    /// Part of the label or text (any case).
    pub text: Option<String>,
    /// Only this list (its name).
    pub list: Option<String>,
    /// Only labels nothing in the client uses.
    pub no_sender: bool,
    /// Only blank templates.
    pub templates: bool,
    /// Only labels the named earlier build doesn't have.
    pub new_since: Option<String>,
    pub offset: usize,
    pub limit: usize,
}

/// True when `text` holds placeholders and nothing else but punctuation and spaces.
pub fn is_template(text: &str) -> bool {
    let mut rest = String::new();
    let mut depth = 0usize;
    let mut placeholders = 0usize;
    for c in text.chars() {
        match c {
            '{' => depth += 1,
            '}' if depth > 0 => {
                depth -= 1;
                if depth == 0 {
                    placeholders += 1;
                }
            }
            _ if depth == 0 => rest.push(c),
            _ => {}
        }
    }
    placeholders > 0 && !rest.chars().any(char::is_alphanumeric)
}

/// (list name, label) pairs of `names` in one build's index.
fn labels_of(conn: &Connection, names: &[String]) -> Result<HashSet<(String, String)>> {
    let mut stmt = conn.prepare(
        "SELECT f.name, l.label FROM label l JOIN file f ON f.id = l.file JOIN grp g ON g.id = f.grp
         WHERE g.name = 'StringList' AND f.name IN (SELECT value FROM json_each(?1))",
    )?;
    let rows = stmt.query_map(params![serde_json::to_string(names)?], |r| {
        Ok((r.get(0)?, r.get(1)?))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

struct Raw {
    id: i64,
    list: FileBrief,
    label: String,
    hash: i64,
    text: String,
}

/// A label kept by the query: its row, its users (how, file) and the first build that has it.
type Kept<'a> = (&'a Raw, Vec<(u8, i64)>, Option<String>);

/// The report over `conn`. `earlier` holds the builds indexed before it (label, index), oldest first.
pub fn report(
    conn: &Connection,
    earlier: &[(String, Connection)],
    q: &TextQuery,
) -> Result<ServerTextReport> {
    let started = std::time::Instant::now();
    let raw: Vec<Raw> = {
        let mut stmt = conn.prepare(&format!(
            "SELECT l.id, {BRIEF_COLS}, l.label, l.hash, l.text
             FROM label l JOIN file f ON f.id = l.file JOIN grp g ON g.id = f.grp
             WHERE g.name = 'StringList' AND f.id NOT IN (SELECT stl FROM strlist)
             ORDER BY f.name COLLATE NOCASE, l.id"
        ))?;
        let rows = stmt.query_map([], |r| {
            Ok(Raw {
                id: r.get(0)?,
                list: brief(r, 1)?,
                label: r.get(6)?,
                hash: r.get(7)?,
                text: r.get(8)?,
            })
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let list_ids: Vec<i64> = {
        let mut v: Vec<i64> = raw.iter().map(|r| r.list.id).collect();
        v.dedup();
        v
    };
    let ids = serde_json::to_string(&list_ids)?;

    // label id -> (kind, source file id)
    let mut users: HashMap<i64, Vec<(u8, i64)>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT DISTINCT l.id, r.src FROM label l JOIN file f ON f.id = l.file
             JOIN label_ref r ON r.list = f.sno AND r.label = l.label
             WHERE l.file IN (SELECT value FROM json_each(?1))",
        )?;
        let mut rows = stmt.query(params![ids])?;
        while let Some(r) = rows.next()? {
            users.entry(r.get(0)?).or_default().push((0, r.get(1)?));
        }
        let mut stmt = conn.prepare(
            "SELECT DISTINCT l.id, h.src FROM label l JOIN hash_link h ON h.hash = l.hash AND h.src <> l.file
             WHERE l.file IN (SELECT value FROM json_each(?1))",
        )?;
        let mut rows = stmt.query(params![ids])?;
        while let Some(r) = rows.next()? {
            users.entry(r.get(0)?).or_default().push((1, r.get(1)?));
        }
        let mut stmt = conn.prepare(
            "SELECT DISTINCT l.id, s.src FROM label l JOIN str_link s ON s.value = l.label
             WHERE l.file IN (SELECT value FROM json_each(?1))",
        )?;
        let mut rows = stmt.query(params![ids])?;
        while let Some(r) = rows.next()? {
            users.entry(r.get(0)?).or_default().push((2, r.get(1)?));
        }
    }

    // First build with each (list, label).
    let names: Vec<String> = {
        let mut v: Vec<String> = raw.iter().map(|r| r.list.name.clone()).collect();
        v.dedup();
        v
    };
    let mut seen_in: Vec<HashSet<(String, String)>> = Vec::with_capacity(earlier.len());
    for (_, c) in earlier {
        seen_in.push(labels_of(c, &names)?);
    }
    let first = |r: &Raw| -> Option<String> {
        let key = (r.list.name.clone(), r.label.clone());
        seen_in
            .iter()
            .position(|s| s.contains(&key))
            .map(|i| earlier[i].0.clone())
    };
    let since_idx = q
        .new_since
        .as_ref()
        .and_then(|l| earlier.iter().position(|(e, _)| e == l));

    let text = q
        .text
        .as_ref()
        .map(|t| t.to_lowercase())
        .filter(|t| !t.is_empty());
    let mut lists: Vec<ListSummary> = Vec::new();
    let mut kept: Vec<Kept> = Vec::new();
    for r in &raw {
        let u = users.get(&r.id).cloned().unwrap_or_default();
        if lists.last().is_none_or(|l| l.list.id != r.list.id) {
            lists.push(ListSummary {
                list: r.list.clone(),
                labels: 0,
                no_sender: 0,
            });
        }
        let l = lists.last_mut().expect("pushed");
        l.labels += 1;
        if u.is_empty() {
            l.no_sender += 1;
        }
        if q.list
            .as_ref()
            .is_some_and(|n| !n.eq_ignore_ascii_case(&r.list.name))
            || (q.no_sender && !u.is_empty())
            || (q.templates && !is_template(&r.text))
            || text.as_ref().is_some_and(|t| {
                !r.label.to_lowercase().contains(t.as_str())
                    && !r.text.to_lowercase().contains(t.as_str())
            })
        {
            continue;
        }
        if let Some(i) = since_idx
            && seen_in[i].contains(&(r.list.name.clone(), r.label.clone()))
        {
            continue;
        }
        let f = first(r);
        kept.push((r, u, f));
    }

    let total = kept.len();
    let limit = if q.limit == 0 { 200 } else { q.limit };
    let page: Vec<_> = kept.into_iter().skip(q.offset).take(limit).collect();
    let mut brief_stmt = conn.prepare_cached(&format!(
        "SELECT {BRIEF_COLS} FROM file f JOIN grp g ON g.id = f.grp WHERE f.id = ?1"
    ))?;
    let mut hash_stmt =
        conn.prepare_cached("SELECT count(DISTINCT file) FROM label WHERE hash = ?1")?;
    let mut rows = Vec::with_capacity(page.len());
    for (r, u, first_build) in page {
        let count = |k: u8| {
            u.iter()
                .filter(|(kind, _)| *kind == k)
                .map(|(_, s)| s)
                .collect::<HashSet<_>>()
                .len()
        };
        let mut srcs: Vec<i64> = u.iter().map(|(_, s)| *s).collect();
        srcs.sort_unstable();
        srcs.dedup();
        let mut file_list = Vec::new();
        for s in srcs.iter().take(FILES_LISTED) {
            file_list.push(brief_stmt.query_row([s], |row| brief(row, 0))?);
        }
        let by_hash = count(1);
        rows.push(TextRow {
            list: r.list.clone(),
            label: r.label.clone(),
            text: r.text.clone(),
            by_name: count(0),
            by_hash,
            by_message: count(2),
            files: srcs.len(),
            file_list,
            hash_lists: if by_hash > 0 {
                hash_stmt.query_row([r.hash], |row| row.get::<_, i64>(0))? as usize
            } else {
                1
            },
            template: is_template(&r.text),
            first_build,
        });
    }
    Ok(ServerTextReport {
        lists,
        rows,
        total,
        labels: raw.len(),
        earlier: earlier.iter().map(|(l, _)| l.clone()).collect(),
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::is_template;

    #[test]
    fn templates() {
        assert!(is_template("{param1}: {param2}"));
        assert!(is_template("{a}"));
        assert!(is_template(" {x} - {y}! "));
        assert!(!is_template("Hello {name}"));
        assert!(!is_template(""));
        assert!(!is_template("plain words"));
        assert!(!is_template("{c_red}{/c}5"));
    }
}
