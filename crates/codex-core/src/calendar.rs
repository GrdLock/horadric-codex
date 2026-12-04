//! Everything that depends on the real-world clock: season tests, weekday and date names, anniversary and event world
//! states, and timers (designer variable resets).
//!
//! Season tests are found by reference (a Condition naming a Season file). The client keeps no calendar dates, so
//! weekday, date and event entries are found by name: a whole part of a file or GameBalance row name (split at `_`
//! and at lower-to-upper case changes) equal to a clock word. Those rows say "found by name".

use std::collections::HashMap;

use anyhow::Result;
use rusqlite::{Connection, params};
use serde::Serialize;

use crate::enums::EnumTable;
use crate::search::{BRIEF_COLS, FileBrief, brief};
use crate::source::Source;
use crate::variables::{self, VarFlag};

/// Files listed per row as "what it switches on" (all are counted).
const USERS_LISTED: usize = 5;

/// Name parts that mean a weekday or a date.
pub const DATE_WORDS: &[&str] = &[
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
    "weekday",
    "weekend",
    "daily",
    "weekly",
    "calendar",
    "date",
];
/// Name parts that mean an anniversary or a holiday event.
pub const EVENT_WORDS: &[&str] = &[
    "anniversary",
    "holiday",
    "festival",
    "christmas",
    "halloween",
    "midwinter",
    "lunar",
    "valentine",
    "easter",
];
/// Groups searched by name (art groups would bury the logic under models and effects).
pub const NAME_GROUPS: &[&str] = &[
    "Condition",
    "Quest",
    "WorldState",
    "StringList",
    "Season",
    "Global",
    "GameBalance",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CalKind {
    /// A condition that tests the current season.
    Season,
    /// A weekday or date, by name.
    Date,
    /// An anniversary or holiday event, by name.
    Event,
    /// A variable that resets after a time.
    Timer,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalRow {
    pub kind: CalKind,
    /// The file the entry lives in (the table, for rows).
    pub file: FileBrief,
    /// A GameBalance row in that table, when the entry is a row.
    pub row: Option<String>,
    /// What depends on the clock, in plain words.
    pub what: String,
    /// How the app found it: "season test", "name" or "reset time".
    pub found_by: &'static str,
    /// The word that matched, for entries found by name.
    pub word: Option<String>,
    /// A timer value few other variables use.
    pub rare: bool,
    /// The timer's reset time as stored.
    pub value: Option<i64>,
    /// Files that use the entry (reference the file, or read the row).
    pub used_by: usize,
    pub used_by_files: Vec<FileBrief>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarReport {
    pub rows: Vec<CalRow>,
    pub elapsed_ms: u64,
}

/// A name split into lowercase parts at `_`, spaces, digits/letters and lower-to-upper case changes.
pub fn name_parts(name: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut prev: Option<char> = None;
    for c in name.chars() {
        let split = !c.is_alphanumeric()
            || prev.is_some_and(|p| {
                (p.is_lowercase() && c.is_uppercase()) || (p.is_ascii_digit() != c.is_ascii_digit())
            });
        if split && !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
        if c.is_alphanumeric() {
            cur.extend(c.to_lowercase());
        }
        prev = Some(c);
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// The kind and word when a name has a clock word as one of its parts.
pub fn clock_word(name: &str) -> Option<(CalKind, String)> {
    let parts = name_parts(name);
    let has = |w: &&&str| parts.iter().any(|p| p == **w);
    if let Some(w) = EVENT_WORDS.iter().find(has) {
        return Some((CalKind::Event, (*w).to_owned()));
    }
    // Earlier words win: a weekday says more than "daily".
    DATE_WORDS
        .iter()
        .find(has)
        .map(|w| (CalKind::Date, (*w).to_owned()))
}

fn users_of_file(conn: &Connection, file_id: i64) -> Result<(usize, Vec<FileBrief>)> {
    let n: i64 = conn
        .prepare_cached("SELECT count(DISTINCT r.src) FROM sno_ref r JOIN file d ON d.sno = r.dst WHERE d.id = ?1")?
        .query_row([file_id], |r| r.get(0))?;
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT DISTINCT {BRIEF_COLS} FROM sno_ref r JOIN file d ON d.sno = r.dst JOIN file f ON f.id = r.src
         JOIN grp g ON g.id = f.grp WHERE d.id = ?1 ORDER BY g.name, f.name COLLATE NOCASE LIMIT ?2"
    ))?;
    let files = stmt
        .query_map(params![file_id, USERS_LISTED as i64], |r| brief(r, 0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok((n as usize, files))
}

fn row_users(conn: &Connection, gbid: i64, gb_type: i64) -> Result<(usize, Vec<FileBrief>)> {
    let readers = crate::entity::row_readers(conn, gbid, gb_type, 1000)?;
    let n = readers.len();
    Ok((
        n,
        readers
            .into_iter()
            .take(USERS_LISTED)
            .map(|r| r.source)
            .collect(),
    ))
}

/// Season tests: Conditions that name a Season file, with the seasons they name.
fn season_tests(conn: &Connection) -> Result<Vec<(FileBrief, Vec<String>)>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {BRIEF_COLS}, group_concat(DISTINCT d.name) FROM sno_ref r
         JOIN file d ON d.sno = r.dst JOIN grp dg ON dg.id = d.grp
         JOIN file f ON f.id = r.src JOIN grp g ON g.id = f.grp
         WHERE dg.name = 'Season' AND g.name = 'Condition'
         GROUP BY f.id ORDER BY f.name COLLATE NOCASE"
    ))?;
    let rows = stmt.query_map([], |r| {
        let names: String = r.get(5)?;
        Ok((brief(r, 0)?, names.split(',').map(str::to_owned).collect()))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn report(conn: &Connection, src: &Source, enums: &EnumTable) -> Result<CalendarReport> {
    let started = std::time::Instant::now();
    let mut rows = Vec::new();

    for (file, seasons) in season_tests(conn)? {
        let (used_by, used_by_files) = users_of_file(conn, file.id)?;
        rows.push(CalRow {
            kind: CalKind::Season,
            what: format!("Tests the current season ({})", seasons.join(", ")),
            file,
            row: None,
            found_by: "season test",
            word: None,
            rare: false,
            value: None,
            used_by,
            used_by_files,
        });
    }

    // Files by name.
    {
        let groups = serde_json::to_string(NAME_GROUPS)?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {BRIEF_COLS} FROM file f JOIN grp g ON g.id = f.grp
             WHERE g.name IN (SELECT value FROM json_each(?1)) ORDER BY g.name, f.name COLLATE NOCASE"
        ))?;
        let files: Vec<FileBrief> = stmt
            .query_map([groups], |r| brief(r, 0))?
            .collect::<rusqlite::Result<_>>()?;
        let season_ids: std::collections::HashSet<i64> =
            rows.iter().map(|r: &CalRow| r.file.id).collect();
        for f in files {
            if season_ids.contains(&f.id) {
                continue;
            }
            let Some((kind, word)) = clock_word(&f.name) else {
                continue;
            };
            let (used_by, used_by_files) = users_of_file(conn, f.id)?;
            let what = match (kind, f.group.as_str()) {
                (CalKind::Event, "WorldState") => {
                    "A world state for an event or anniversary".to_owned()
                }
                (CalKind::Event, "StringList") => "Text for an event or anniversary".to_owned(),
                (CalKind::Event, _) => format!("{} for an event or anniversary", f.group),
                (_, "StringList") => format!("Text that names a day or date ({word})"),
                _ => format!("{} that names a day or date ({word})", f.group),
            };
            rows.push(CalRow {
                kind,
                file: f,
                row: None,
                what,
                found_by: "name",
                word: Some(word),
                rare: false,
                value: None,
                used_by,
                used_by_files,
            });
        }
    }

    // GameBalance rows by name.
    {
        let mut stmt = conn.prepare(&format!(
            "SELECT b.name, b.gbid, b.gb_type, {BRIEF_COLS} FROM gb_row b JOIN file f ON f.id = b.file
             JOIN grp g ON g.id = f.grp ORDER BY f.name COLLATE NOCASE, b.ordinal"
        ))?;
        let all: Vec<(String, i64, i64, FileBrief)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, brief(r, 3)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (name, gbid, gb_type, table) in all {
            let Some((kind, word)) = clock_word(&name) else {
                continue;
            };
            let (used_by, used_by_files) = row_users(conn, gbid, gb_type)?;
            let what = match kind {
                CalKind::Event => format!("A row of {} for an event or anniversary", table.name),
                _ => format!("A row of {} that names a day or date ({word})", table.name),
            };
            rows.push(CalRow {
                kind,
                file: table,
                row: Some(name),
                what,
                found_by: "name",
                word: Some(word),
                rare: false,
                value: None,
                used_by,
                used_by_files,
            });
        }
    }

    // Timers.
    let vars = variables::report(conn, src, enums, None)?;
    let mut by_gbid: HashMap<i64, ()> = HashMap::new();
    // The usual reset time (most variables carry the same default); only a different one makes a timer.
    let mut counts: HashMap<i64, usize> = HashMap::new();
    for v in &vars.rows {
        if let Some(f) = v.fields.iter().find(|x| x.field == "nResetDuration") {
            *counts.entry(f.value).or_default() += 1;
        }
    }
    let usual = counts
        .into_iter()
        .max_by_key(|(v, n)| (*n, -*v))
        .map(|(v, _)| v);
    for v in vars.rows {
        let get = |f: &str| {
            v.fields
                .iter()
                .find(|x| x.field == f)
                .map(|x| x.value)
                .unwrap_or(0)
        };
        let (dur, every) = (get("nResetDuration"), get("nResetInterval"));
        if dur == 0 || Some(dur) == usual || by_gbid.insert(v.gbid, ()).is_some() {
            continue;
        }
        let rare = v
            .flags
            .iter()
            .any(|f| matches!(f, VarFlag::RareReset { .. }));
        let what = match every {
            0 => format!("Variable {} resets after {dur}", v.name),
            e => format!("Variable {} resets after {dur}, checked every {e}", v.name),
        };
        rows.push(CalRow {
            kind: CalKind::Timer,
            file: v.table,
            row: Some(v.name),
            what,
            found_by: "reset time",
            word: None,
            rare,
            value: Some(dur),
            used_by: v.readers,
            used_by_files: v.reader_files,
        });
    }

    Ok(CalendarReport {
        rows,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// Keeps rows of one kind (season, date, event, timer), rare timers only, or whose name/what contains `text`.
pub fn filter(r: &mut CalendarReport, kind: Option<&str>, rare: bool, text: Option<&str>) {
    let text = crate::util::TextQuery::new(text);
    r.rows.retain(|row| {
        let k = match row.kind {
            CalKind::Season => "season",
            CalKind::Date => "date",
            CalKind::Event => "event",
            CalKind::Timer => "timer",
        };
        kind.is_none_or(|w| w == k)
            && (!rare || row.rare)
            && text.as_ref().is_none_or(|q| {
                q.hit_file(
                    Some(&row.file.name),
                    row.file.display.as_deref(),
                    Some(row.file.sno),
                ) || q.hit(&row.file.group)
                    || q.hit_opt(row.row.as_deref())
                    || q.hit(&row.what)
                    || row
                        .used_by_files
                        .iter()
                        .any(|f| q.hit_file(Some(&f.name), f.display.as_deref(), Some(f.sno)))
            })
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_and_words() {
        assert_eq!(
            name_parts("Test_DailyThing_Monday2"),
            ["test", "daily", "thing", "monday", "2"]
        );
        assert_eq!(
            name_parts("MyAnniversaryEvent"),
            ["my", "anniversary", "event"]
        );
        assert_eq!(
            clock_word("Test_Sunday").unwrap(),
            (CalKind::Date, "sunday".into())
        );
        assert_eq!(clock_word("Test_HolidayDaily").unwrap().0, CalKind::Event);
        assert!(clock_word("Mayor_Update_Dated").is_none());
    }
}
