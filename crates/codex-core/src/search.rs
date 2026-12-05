//! One search box over everything: SNO ids, names, display names, string text, GBIDs and row names, label
//! hashes, handles, raw numbers, server messages and referenced SNOs the build doesn't export.

use std::collections::HashSet;
use std::time::Instant;

use anyhow::Result;
use rusqlite::{Connection, Row, params};
use serde::{Deserialize, Serialize};

use crate::extract::{round_float, status as ref_status};
use crate::hash::name_hash;
use crate::mapfind::plain;

/// Highlight markers around matched text in `detail` (control characters the UI splits on).
pub const MARK_START: char = '\u{2}';
pub const MARK_END: char = '\u{3}';

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HitKind {
    /// The file whose SNO id is the query.
    Sno,
    /// Internal name: exact match.
    Name,
    /// Internal name contains the query.
    NameContains,
    /// Display name (from the entity's StringList) contains the query.
    Display,
    /// String text matches the query.
    Text,
    /// A GameBalance row whose GBID equals the query (or the ×33 hash of the query text).
    Gbid,
    /// A StringList label whose hash equals the query (or the hash of the query text).
    LabelHash,
    /// A handle field (`h*`) holding the query value.
    Handle,
    /// A file containing the integer.
    Number,
    /// A file containing the float (6 significant digits).
    Float,
    /// A GameBalance row whose name contains the query.
    RowName,
    /// A file sending or listening for a server message (`ScriptEventParamString`) matching the query.
    Message,
    /// A referenced SNO the build has no file for (missing, encrypted, replaced or not exported). The file brief
    /// has id 0; `entity` is one file referencing it.
    Missing,
}

/// The kinds of data a search looks through; the search page filters and toggles on these.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    /// Internal names.
    Names,
    /// In-game (display) names.
    Display,
    /// StringList text.
    Text,
    /// SNO ids.
    Ids,
    /// GBIDs and GameBalance row names.
    Rows,
    /// Server messages.
    Messages,
    /// Referenced SNOs without a file.
    Missing,
    /// Label hashes, handles and raw numbers.
    Values,
}

impl Scope {
    pub const ALL: [Scope; 8] = [
        Scope::Names,
        Scope::Display,
        Scope::Text,
        Scope::Ids,
        Scope::Rows,
        Scope::Messages,
        Scope::Missing,
        Scope::Values,
    ];

    pub fn of(kind: HitKind) -> Scope {
        match kind {
            HitKind::Sno => Scope::Ids,
            HitKind::Name | HitKind::NameContains => Scope::Names,
            HitKind::Display => Scope::Display,
            HitKind::Text => Scope::Text,
            HitKind::Gbid | HitKind::RowName => Scope::Rows,
            HitKind::Message => Scope::Messages,
            HitKind::Missing => Scope::Missing,
            HitKind::LabelHash | HitKind::Handle | HitKind::Number | HitKind::Float => {
                Scope::Values
            }
        }
    }
}

/// What to search: the per-kind limit, the scopes (empty = all) and the groups (empty = all).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchOptions {
    pub limit: usize,
    pub scopes: Vec<Scope>,
    pub groups: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBrief {
    pub id: i64,
    pub sno: i64,
    pub group: String,
    pub name: String,
    pub display: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub kind: HitKind,
    pub file: FileBrief,
    /// What matched, e.g. a label and its text, a field path or a GameBalance row name.
    pub detail: Option<String>,
    /// The entity a StringList hit belongs to, when known.
    pub entity: Option<FileBrief>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Results {
    pub query: String,
    pub hits: Vec<Hit>,
    /// Kinds that hit the per-kind limit (more results exist).
    pub truncated: Vec<HitKind>,
    pub elapsed_ms: f64,
    /// The one file the query names exactly (`Group/Name`, an SNO id that has a file, an internal name only one
    /// file has, or a GameBalance row name), so a caller can open it directly.
    pub exact: Option<FileBrief>,
}

pub(crate) const BRIEF_COLS: &str = "f.id, f.sno, g.name, f.name, f.display";

pub(crate) fn brief(row: &Row, at: usize) -> rusqlite::Result<FileBrief> {
    Ok(FileBrief {
        id: row.get(at)?,
        sno: row.get(at + 1)?,
        group: row.get(at + 2)?,
        name: row.get(at + 3)?,
        display: row.get(at + 4)?,
    })
}

pub(crate) fn parse_int(q: &str) -> Option<i64> {
    let t = q.trim();
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        return i64::from_str_radix(hex, 16).ok();
    }
    t.parse::<i64>().ok()
}

pub(crate) fn parse_float(q: &str) -> Option<f64> {
    let t = q.trim();
    if !t.contains('.') && !t.contains('e') && !t.contains('E') {
        return None;
    }
    t.parse::<f64>().ok().filter(|f| f.is_finite())
}

fn fts_phrase(q: &str) -> String {
    format!("\"{}\"", q.replace('"', "\"\""))
}

/// Builds an FTS5 query for prose: every word must appear; the last word may be a prefix.
fn fts_words(q: &str) -> Option<String> {
    let t = q.trim();
    if t.starts_with('"') && t.ends_with('"') && t.len() > 2 {
        return Some(fts_phrase(&t[1..t.len() - 1]));
    }
    let words: Vec<&str> = t
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|w| !w.is_empty())
        .collect();
    if words.is_empty() {
        return None;
    }
    let mut parts: Vec<String> = words.iter().map(|w| fts_phrase(w)).collect();
    if let Some(last) = parts.last_mut() {
        last.push('*');
    }
    Some(parts.join(" "))
}

struct Collector {
    hits: Vec<Hit>,
    seen: HashSet<(HitKind, i64, Option<String>)>,
    truncated: Vec<HitKind>,
    limit: usize,
    scopes: HashSet<Scope>,
    /// ` AND g.id IN (…)` when the search keeps some groups only (replaces `/*G*/` in queries).
    group_sql: String,
    group_ids: Option<HashSet<i64>>,
}

impl Collector {
    fn wants(&self, kind: HitKind) -> bool {
        self.scopes.contains(&Scope::of(kind))
    }

    fn push(&mut self, hit: Hit) {
        // An exact name hit already covers the same file found by name substring.
        let kind = match hit.kind {
            HitKind::NameContains => HitKind::Name,
            k => k,
        };
        let key = (kind, hit.file.id, hit.detail.clone());
        if self.seen.insert(key) {
            self.hits.push(hit);
        }
    }

    /// Runs a query whose first five columns are the file brief and optional 6th/7th columns are the
    /// detail and an entity brief (5 columns).
    fn run(
        &mut self,
        conn: &Connection,
        kind: HitKind,
        sql: &str,
        params: impl rusqlite::Params,
        detail_col: bool,
        entity_cols: bool,
    ) -> Result<()> {
        if !self.wants(kind) {
            return Ok(());
        }
        let sql = sql.replace("/*G*/", &self.group_sql);
        let mut stmt = conn.prepare_cached(&sql)?;
        let mut rows = stmt.query(params)?;
        let mut n = 0;
        while let Some(row) = rows.next()? {
            if n == self.limit {
                self.truncated.push(kind);
                break;
            }
            let file = brief(row, 0)?;
            let detail = if detail_col { row.get(5)? } else { None };
            let entity = if entity_cols && row.get::<_, Option<i64>>(6)?.is_some() {
                Some(brief(row, 6)?)
            } else {
                None
            };
            self.push(Hit {
                kind,
                file,
                detail,
                entity,
            });
            n += 1;
        }
        Ok(())
    }
}

/// The art and audio group names as an SQL list (`'Anim','Texture',…`), ranked last among name fragments.
fn art_list() -> &'static str {
    static LIST: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    LIST.get_or_init(|| {
        crate::graph::ART_GROUPS
            .iter()
            .chain(crate::compare::AUDIO_GROUPS)
            .map(|g| format!("'{g}'"))
            .collect::<Vec<_>>()
            .join(",")
    })
}

/// Searches one build. `limit` caps each kind of hit separately.
pub fn search(conn: &Connection, query: &str, limit: usize) -> Result<Results> {
    search_with(
        conn,
        query,
        &SearchOptions {
            limit: limit.max(1),
            ..SearchOptions::default()
        },
    )
}

/// Searches one build with scopes and groups. `opts.limit` caps each kind of hit separately (0 = 200).
pub fn search_with(conn: &Connection, query: &str, opts: &SearchOptions) -> Result<Results> {
    let started = Instant::now();
    let q = query.trim();
    let group_ids = if opts.groups.is_empty() {
        None
    } else {
        let mut stmt = conn.prepare_cached("SELECT id FROM grp WHERE name = ?1 COLLATE NOCASE")?;
        let mut ids = HashSet::new();
        for g in &opts.groups {
            if let Ok(id) = stmt.query_row([g], |r| r.get::<_, i64>(0)) {
                ids.insert(id);
            }
        }
        Some(ids)
    };
    let group_sql = match &group_ids {
        None => String::new(),
        Some(ids) if ids.is_empty() => " AND 0".to_string(),
        Some(ids) => {
            let list: Vec<String> = ids.iter().map(|i| i.to_string()).collect();
            format!(" AND g.id IN ({})", list.join(","))
        }
    };
    let mut c = Collector {
        hits: Vec::new(),
        seen: HashSet::new(),
        truncated: Vec::new(),
        limit: if opts.limit == 0 { 200 } else { opts.limit },
        scopes: if opts.scopes.is_empty() {
            Scope::ALL.into_iter().collect()
        } else {
            opts.scopes.iter().copied().collect()
        },
        group_sql,
        group_ids,
    };
    if q.is_empty() {
        return Ok(Results {
            query: q.to_owned(),
            hits: Vec::new(),
            truncated: Vec::new(),
            elapsed_ms: 0.0,
            exact: None,
        });
    }
    let fetch = (c.limit + 1) as i64;

    // `Group/Name`: the file itself, then names containing the name part within that group.
    let mut group_exact = None;
    if let Some((group, name)) = group_key(q) {
        let before = c.hits.len();
        c.run(
            conn,
            HitKind::Name,
            &format!(
                "SELECT {BRIEF_COLS} FROM grp g CROSS JOIN file f
                 WHERE f.grp = g.id AND g.name = ?1 COLLATE NOCASE AND f.name = ?2 COLLATE NOCASE /*G*/ LIMIT ?3"
            ),
            params![group, name, fetch],
            false,
            false,
        )?;
        group_exact = c.hits.get(before).map(|h| h.file.clone());
        if name.chars().count() >= 3 {
            c.run(
                conn,
                HitKind::NameContains,
                &format!(
                    "SELECT {BRIEF_COLS} FROM fts_name m JOIN file f ON f.id = m.rowid JOIN grp g ON g.id = f.grp
                     WHERE fts_name MATCH ?1 AND g.name = ?3 COLLATE NOCASE /*G*/
                     ORDER BY (f.name LIKE ?4 ESCAPE '\\') DESC, length(f.name), f.name LIMIT ?2"
                ),
                params![format!("name : {}", fts_phrase(name)), fetch, group, like_prefix(name)],
                false,
                false,
            )?;
        }
    }

    if let Some(n) = parse_int(q) {
        numeric(conn, &mut c, n, fetch, None)?;
    } else if let Some(f) = parse_float(q) {
        c.run(
            conn,
            HitKind::Float,
            &format!(
                "SELECT {BRIEF_COLS} FROM numf n JOIN file f ON f.id = n.file JOIN grp g ON g.id = f.grp
                 WHERE n.v = ?1 /*G*/ LIMIT ?2"
            ),
            params![round_float(f), fetch],
            false,
            false,
        )?;
    }

    // Internal names.
    c.run(
        conn,
        HitKind::Name,
        &format!(
            "SELECT {BRIEF_COLS} FROM file f JOIN grp g ON g.id = f.grp
             WHERE f.name = ?1 COLLATE NOCASE /*G*/ ORDER BY f.grp LIMIT ?2"
        ),
        params![q, fetch],
        false,
        false,
    )?;
    if q.chars().count() >= 3 {
        let phrase = fts_phrase(q);
        // In-game names before internal-name fragments: a word such as "cow" is part of thousands of art file names
        // (textures, materials, meshes) but names only a handful of things in the game. Exact names first.
        c.run(
            conn,
            HitKind::Display,
            &format!(
                "SELECT {BRIEF_COLS} FROM fts_name m JOIN file f ON f.id = m.rowid JOIN grp g ON g.id = f.grp
                 WHERE fts_name MATCH ?1 /*G*/
                 ORDER BY (f.display = ?3 COLLATE NOCASE) DESC, (f.display LIKE ?4 ESCAPE '\\') DESC,
                          length(f.display), f.display LIMIT ?2"
            ),
            params![format!("display : {phrase}"), fetch, q, like_prefix(q)],
            false,
            false,
        )?;
        // Art and audio files (textures, materials, meshes, sounds) after everything else.
        c.run(
            conn,
            HitKind::NameContains,
            &format!(
                "SELECT {BRIEF_COLS} FROM fts_name m JOIN file f ON f.id = m.rowid JOIN grp g ON g.id = f.grp
                 WHERE fts_name MATCH ?1 /*G*/
                 ORDER BY (g.name IN ({ART})) ASC, (f.name LIKE ?3 ESCAPE '\\') DESC, length(f.name), f.name
                 LIMIT ?2",
                ART = art_list()
            ),
            params![format!("name : {phrase}"), fetch, like_prefix(q)],
            false,
            false,
        )?;
    }

    // String text.
    if let Some(m) = fts_words(q) {
        c.run(
            conn,
            HitKind::Text,
            &format!(
                "SELECT {BRIEF_COLS},
                        l.label || ': ' || snippet(fts_text, 0, char(2), char(3), '…', 16),
                        e.id, e.sno, eg.name, e.name, e.display
                 FROM fts_text t
                 JOIN label l ON l.id = t.rowid
                 JOIN file f ON f.id = l.file JOIN grp g ON g.id = f.grp
                 LEFT JOIN strlist s ON s.stl = f.id
                 LEFT JOIN file e ON e.id = s.entity LEFT JOIN grp eg ON eg.id = e.grp
                 WHERE fts_text MATCH ?1 /*G*/ ORDER BY rank LIMIT ?2"
            ),
            params![m, fetch],
            true,
            true,
        )?;
    }

    // Names and text whose StringList markup splits the words ("Liquid {c_red}R{/c}{c_legendary}a{/c}…").
    if q.chars().count() >= 3 && (c.wants(HitKind::Display) || c.wants(HitKind::Text)) {
        marked_up(conn, &mut c, q)?;
    }

    // The ×33 hash of the text: GBID names and label names.
    if parse_int(q).is_none() && !q.contains(char::is_whitespace) {
        let h = i64::from(name_hash(q));
        numeric(conn, &mut c, h, fetch, Some(q))?;
    }

    // GameBalance row names containing the query ("CedarPlank" finds OWCSMP_CedarPlank).
    if q.chars().count() >= 3 {
        c.run(
            conn,
            HitKind::RowName,
            &format!(
                "SELECT {BRIEF_COLS}, r.name || ' (type ' || r.gb_type || ')'
                 FROM gb_row r JOIN file f ON f.id = r.file JOIN grp g ON g.id = f.grp
                 WHERE r.name LIKE ?1 ESCAPE '\\' AND r.name <> ?3 COLLATE NOCASE /*G*/
                 ORDER BY (r.name LIKE ?4 ESCAPE '\\') DESC, length(r.name), r.name LIMIT ?2"
            ),
            params![like_contains(q), fetch, q, like_prefix(q)],
            true,
            false,
        )?;
    }

    // Server messages: exact first, then containing the query.
    if q.chars().count() >= 3 {
        c.run(
            conn,
            HitKind::Message,
            &format!(
                "SELECT {BRIEF_COLS}, s.value || ' · ' || p.path
                 FROM str_link s JOIN file f ON f.id = s.src JOIN grp g ON g.id = f.grp JOIN path p ON p.id = s.path
                 WHERE s.value LIKE ?1 ESCAPE '\\' /*G*/
                 ORDER BY (s.value = ?3 COLLATE NOCASE) DESC, s.value, f.name LIMIT ?2"
            ),
            params![like_contains(q), fetch, q],
            true,
            false,
        )?;
    }

    let exact = group_exact.or_else(|| exact_hit(&c.hits, q));
    Ok(Results {
        query: q.to_owned(),
        hits: c.hits,
        truncated: c.truncated,
        elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
        exact,
    })
}

/// Splits `Group/Name` (a group name without spaces, then a non-empty name).
fn group_key(q: &str) -> Option<(&str, &str)> {
    let (group, name) = q.split_once('/')?;
    let (group, name) = (group.trim(), name.trim());
    (!group.is_empty()
        && !name.is_empty()
        && group.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
    .then_some((group, name))
}

/// The file a query names exactly: the file with that SNO id, else the only file with that internal name, else
/// the table holding the only GameBalance row with that name.
fn exact_hit(hits: &[Hit], q: &str) -> Option<FileBrief> {
    let only = |kind: HitKind, keep: &dyn Fn(&Hit) -> bool| {
        let mut found = hits.iter().filter(|h| h.kind == kind && keep(h));
        match (found.next(), found.next()) {
            (Some(h), None) => Some(h.file.clone()),
            _ => None,
        }
    };
    only(HitKind::Sno, &|_| true)
        .or_else(|| only(HitKind::Name, &|h| h.file.name.eq_ignore_ascii_case(q)))
        .or_else(|| {
            // the detail reads `GBID of "q": RowName (type N)`
            let wanted = format!(": {} (", q.to_lowercase());
            only(HitKind::Gbid, &|h| {
                h.detail
                    .as_deref()
                    .is_some_and(|d| d.to_lowercase().contains(&wanted))
            })
        })
}

/// Display names and string text that match the query only once their markup is removed. Reads the labels that
/// carry markup and matches case-insensitively; the "Name" label gives a Display hit for its entity, other labels
/// give Text hits.
fn marked_up(conn: &Connection, c: &mut Collector, q: &str) -> Result<()> {
    let needle = q.to_lowercase();
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT {BRIEF_COLS}, l.label, l.text, e.id, e.sno, eg.name, e.name, e.display
         FROM label l JOIN file f ON f.id = l.file JOIN grp g ON g.id = f.grp
         LEFT JOIN strlist s ON s.stl = f.id
         LEFT JOIN file e ON e.id = s.entity LEFT JOIN grp eg ON eg.id = e.grp
         WHERE l.text LIKE '%{{%'"
    ))?;
    let mut rows = stmt.query([])?;
    let (mut display, mut text) = (0usize, 0usize);
    let mut cut = Vec::new();
    while let Some(row) = rows.next()? {
        let raw: String = row.get(6)?;
        if raw.to_lowercase().contains(&needle) {
            continue; // the regular search finds these
        }
        let clean = plain(&raw);
        let lower = clean.to_lowercase();
        let Some(at) = lower.find(&needle) else {
            continue;
        };
        let label: String = row.get(5)?;
        let stl = brief(row, 0)?;
        let entity = match row.get::<_, Option<i64>>(7)? {
            Some(_) => Some(brief(row, 7)?),
            None => None,
        };
        // byte offsets in `lower` match `clean` for ASCII; fall back to no highlight otherwise
        let excerpt = if clean.len() == lower.len() {
            marked(&clean, at, needle.len())
        } else {
            clean.chars().take(120).collect()
        };
        if label == "Name" && c.wants(HitKind::Display) {
            let Some(e) = entity else { continue };
            if !c.in_groups(&e.group, conn) {
                continue;
            }
            if display == c.limit {
                cut.push(HitKind::Display);
                continue;
            }
            display += 1;
            c.push(Hit {
                kind: HitKind::Display,
                file: e,
                detail: Some(format!("{label}: {excerpt}")),
                entity: None,
            });
        } else if label != "Name" && c.wants(HitKind::Text) {
            if !c.in_groups(&stl.group, conn) {
                continue;
            }
            if text == c.limit {
                cut.push(HitKind::Text);
                continue;
            }
            text += 1;
            c.push(Hit {
                kind: HitKind::Text,
                file: stl,
                detail: Some(format!("{label}: {excerpt}")),
                entity,
            });
        }
    }
    for k in cut {
        if !c.truncated.contains(&k) {
            c.truncated.push(k);
        }
    }
    Ok(())
}

impl Collector {
    /// Whether a group passes the search's group filter.
    fn in_groups(&self, group: &str, conn: &Connection) -> bool {
        let Some(ids) = &self.group_ids else {
            return true;
        };
        conn.query_row("SELECT id FROM grp WHERE name = ?1", [group], |r| {
            r.get::<_, i64>(0)
        })
        .is_ok_and(|id| ids.contains(&id))
    }
}

/// An excerpt of `text` around the match at byte `at` (`len` bytes), with the match between highlight marks.
fn marked(text: &str, at: usize, len: usize) -> String {
    let end = (at + len).min(text.len());
    if !text.is_char_boundary(at) || !text.is_char_boundary(end) {
        return text.chars().take(120).collect();
    }
    let b: Vec<char> = text[..at].chars().collect();
    let from = b.len().saturating_sub(40);
    let mut before: String = b[from..].iter().collect();
    if from > 0 {
        before.insert(0, '…');
    }
    let a: Vec<char> = text[end..].chars().collect();
    let mut after: String = a.iter().take(60).collect();
    if a.len() > 60 {
        after.push('…');
    }
    format!("{before}{MARK_START}{}{MARK_END}{after}", &text[at..end])
}

fn like_contains(q: &str) -> String {
    let escaped = q
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

fn like_prefix(q: &str) -> String {
    let escaped = q
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("{escaped}%")
}

/// Hits for an integer: as an SNO id, a GBID, a label hash, a handle and a raw number. When `text` is
/// given, `n` is the hash of that text and only the hash-based kinds are searched.
fn numeric(
    conn: &Connection,
    c: &mut Collector,
    n: i64,
    fetch: i64,
    text: Option<&str>,
) -> Result<()> {
    let hashed = |what: &str| match text {
        Some(t) => format!("{what} of \"{t}\""),
        None => what.to_owned(),
    };
    if text.is_none() {
        c.run(
            conn,
            HitKind::Sno,
            &format!("SELECT {BRIEF_COLS} FROM file f JOIN grp g ON g.id = f.grp WHERE f.sno = ?1 /*G*/ LIMIT ?2"),
            params![n, fetch],
            false,
            false,
        )?;
    }
    // GBIDs are unsigned 32-bit; accept the signed form too.
    let alt = if n < 0 { n + (1i64 << 32) } else { n };
    c.run(
        conn,
        HitKind::Gbid,
        &format!(
            "SELECT {BRIEF_COLS}, ?3 || ': ' || r.name || ' (type ' || r.gb_type || ')'
             FROM gb_row r JOIN file f ON f.id = r.file JOIN grp g ON g.id = f.grp
             WHERE r.gbid = ?1 /*G*/ LIMIT ?2"
        ),
        params![alt, fetch, hashed("GBID")],
        true,
        false,
    )?;
    c.run(
        conn,
        HitKind::LabelHash,
        &format!(
            "SELECT {BRIEF_COLS}, ?3 || ': ' || l.label || ' = ' || substr(l.text, 1, 120),
                    e.id, e.sno, eg.name, e.name, e.display
             FROM label l JOIN file f ON f.id = l.file JOIN grp g ON g.id = f.grp
             LEFT JOIN strlist s ON s.stl = f.id
             LEFT JOIN file e ON e.id = s.entity LEFT JOIN grp eg ON eg.id = e.grp
             WHERE l.hash = ?1 /*G*/ LIMIT ?2"
        ),
        params![alt, fetch, hashed("label hash")],
        true,
        true,
    )?;
    c.run(
        conn,
        HitKind::Handle,
        &format!(
            "SELECT {BRIEF_COLS}, p.path
             FROM hash_link h JOIN file f ON f.id = h.src JOIN grp g ON g.id = f.grp JOIN path p ON p.id = h.path
             WHERE h.hash = ?1 /*G*/ LIMIT ?2"
        ),
        params![alt, fetch],
        true,
        false,
    )?;
    if text.is_none() {
        c.run(
            conn,
            HitKind::Number,
            &format!(
                "SELECT {BRIEF_COLS} FROM num x JOIN file f ON f.id = x.file JOIN grp g ON g.id = f.grp
                 WHERE x.v = ?1 /*G*/ LIMIT ?2"
            ),
            params![n, fetch],
            false,
            false,
        )?;
        if c.wants(HitKind::Missing) {
            missing(conn, c, n)?;
        }
    }
    Ok(())
}

/// An SNO id the build has no file for: referenced (with its status and one referencing file) or only listed in
/// the TOC (encrypted or not exported).
fn missing(conn: &Connection, c: &mut Collector, sno: i64) -> Result<()> {
    if conn
        .prepare_cached("SELECT 1 FROM file WHERE sno = ?1")?
        .exists([sno])?
    {
        return Ok(());
    }
    type Found = (i64, Option<String>, Option<String>, i64, i64, i64);
    let referenced: Option<Found> = conn
        .prepare_cached(
            "SELECT MIN(r.status), COALESCE(tg.name, rg.name, 'group ' || r.dst_grp), NULLIF(t.name, ''),
                    COUNT(DISTINCT r.src), MIN(r.src), r.dst_grp
             FROM sno_ref r LEFT JOIN toc t ON t.sno = r.dst LEFT JOIN grp tg ON tg.id = t.grp
             LEFT JOIN grp rg ON rg.id = r.dst_grp
             WHERE r.dst = ?1 AND r.status <> 0 GROUP BY r.dst",
        )?
        .query_row([sno], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
        })
        .ok();
    let (status, group, name, sources, referrer, grp) = match referenced {
        Some(r) => r,
        None => {
            let Some((enc, group, name, grp)) = conn
                .prepare_cached(
                    "SELECT t.encrypted, COALESCE(g.name, 'group ' || t.grp), NULLIF(t.name, ''), t.grp
                     FROM toc t LEFT JOIN grp g ON g.id = t.grp WHERE t.sno = ?1",
                )?
                .query_row([sno], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<i64>>(3)?,
                    ))
                })
                .ok()
            else {
                return Ok(());
            };
            let status = if enc != 0 {
                ref_status::ENCRYPTED
            } else {
                ref_status::NOT_EXPORTED
            };
            (status, group, name, 0, 0, grp.unwrap_or(-1))
        }
    };
    if c.group_ids.as_ref().is_some_and(|ids| !ids.contains(&grp)) {
        return Ok(());
    }
    let entity = if sources > 0 {
        conn.prepare_cached(&format!(
            "SELECT {BRIEF_COLS} FROM file f JOIN grp g ON g.id = f.grp WHERE f.id = ?1"
        ))?
        .query_row([referrer], |r| brief(r, 0))
        .ok()
    } else {
        None
    };
    let mut detail = status_text(status).to_string();
    match &entity {
        Some(e) => {
            detail.push_str(&format!(" · referenced by {}/{}", e.group, e.name));
            if sources > 1 {
                detail.push_str(&format!(" and {} more", sources - 1));
            }
        }
        None => detail.push_str(" · listed in the TOC, nothing references it"),
    }
    c.push(Hit {
        kind: HitKind::Missing,
        file: FileBrief {
            id: 0,
            sno,
            group: group.unwrap_or_else(|| "?".into()),
            name: name.unwrap_or_default(),
            display: None,
        },
        detail: Some(detail),
        entity,
    });
    Ok(())
}

/// A reference status in words: Missing, Encrypted, Replaced, Not exported.
pub fn status_text(code: i64) -> &'static str {
    match code {
        ref_status::ENCRYPTED => "Encrypted",
        ref_status::REPLACED => "Replaced",
        ref_status::NOT_EXPORTED => "Not exported",
        ref_status::MISSING => "Missing",
        _ => "Unresolved",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_numbers() {
        assert_eq!(parse_int("9001234"), Some(9001234));
        assert_eq!(parse_int("0x003dfcc1"), Some(4062401));
        assert_eq!(parse_int("-5"), Some(-5));
        assert_eq!(parse_int("abc"), None);
        assert_eq!(parse_float("1.25"), Some(1.25));
        assert_eq!(parse_float("12"), None);
    }

    #[test]
    fn fts_queries() {
        assert_eq!(fts_words("one little"), Some("\"one\" \"little\"*".into()));
        assert_eq!(fts_words("\"old well\""), Some("\"old well\"".into()));
        assert_eq!(fts_words("  ...  "), None);
        assert_eq!(fts_phrase("a\"b"), "\"a\"\"b\"");
    }
}
