//! Watch lists and the reference reports of a comparison.
//!
//! A watch list is a named regular expression over file names (case-insensitive), kept in `watch-lists.json` in the
//! app data folder; the report sorts the matching files of the newer build into new / real change / format only /
//! identical, plus the matching files that were removed (like the 3.3.0 sweep's `watch.py`).
//!
//! The reference reports read both builds' indexes: new files nothing references, old files nothing referenced
//! that something references now, files whose outgoing references changed, and references that newly point at
//! nothing (missing, not exported, encrypted or replaced targets).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use anyhow::{Context, Result, bail};
use regex::{Regex, RegexBuilder};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::compare::{status, verdict};
use crate::extract::status as ref_status;

pub const WATCH_FILE: &str = "watch-lists.json";
/// Files listed per report section; the counts cover all of them.
pub const LIST_CAP: usize = 2000;
/// Targets listed per file in "references changed".
const TARGET_CAP: usize = 40;
/// Referring files listed per dangling target.
const SOURCE_CAP: usize = 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchList {
    pub name: String,
    /// A regular expression matched against file names, ignoring case.
    pub pattern: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WatchSettings {
    #[serde(default)]
    lists: Vec<WatchList>,
}

pub fn compile(pattern: &str) -> Result<Regex> {
    RegexBuilder::new(pattern)
        .case_insensitive(true)
        .size_limit(1 << 24)
        .build()
        .with_context(|| format!("not a valid pattern: {pattern}"))
}

pub fn read_watch_lists(home: &Path) -> Result<Vec<WatchList>> {
    let path = home.join(WATCH_FILE);
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let text =
        std::fs::read_to_string(&path).with_context(|| format!("reading {}", path.display()))?;
    let s: WatchSettings =
        serde_json::from_str(&text).with_context(|| format!("reading {}", path.display()))?;
    Ok(s.lists)
}

fn write_watch_lists(home: &Path, lists: Vec<WatchList>) -> Result<()> {
    std::fs::create_dir_all(home)?;
    let path = home.join(WATCH_FILE);
    let tmp = path.with_extension("json.tmp");
    std::fs::write(
        &tmp,
        serde_json::to_string_pretty(&WatchSettings { lists })?,
    )?;
    std::fs::rename(&tmp, &path)?;
    Ok(())
}

/// Adds or replaces the list called `name`, or removes it when `pattern` is `None`.
pub fn set_watch_list(home: &Path, name: &str, pattern: Option<&str>) -> Result<Vec<WatchList>> {
    let name = name.trim();
    if name.is_empty() {
        bail!("a watch list needs a name");
    }
    let mut lists = read_watch_lists(home)?;
    match pattern.map(str::trim) {
        Some(p) => {
            if p.is_empty() {
                bail!("a watch list needs a pattern");
            }
            compile(p)?;
            let list = WatchList {
                name: name.to_owned(),
                pattern: p.to_owned(),
            };
            match lists.iter_mut().find(|l| l.name == name) {
                Some(l) => *l = list,
                None => lists.push(list),
            }
        }
        None => lists.retain(|l| l.name != name),
    }
    write_watch_lists(home, lists.clone())?;
    Ok(lists)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRef {
    pub group: String,
    pub name: String,
    pub sno: i64,
    /// The change's id in the compare database, when the file differs between the builds.
    pub change: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupCount {
    pub group: String,
    pub files: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchReport {
    pub pattern: String,
    /// Matching files in the newer build (art and audio left out unless asked for).
    pub matched: usize,
    pub groups: Vec<GroupCount>,
    pub added: Vec<FileRef>,
    pub real: Vec<FileRef>,
    pub renamed: Vec<FileRef>,
    /// Modified, not diffed field by field yet.
    pub pending: Vec<FileRef>,
    /// Modified, format noise only.
    pub format: usize,
    pub identical: usize,
    /// Matching files of the older build that are gone.
    pub removed: Vec<FileRef>,
}

struct ChangeInfo {
    id: i64,
    status: i64,
    verdict: Option<i64>,
}

/// Group names and whether each is an art or audio group (from the compare database).
fn groups(cmp: &Connection) -> Result<HashMap<String, bool>> {
    Ok(cmp
        .prepare("SELECT name, art FROM grp")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

/// (sno, group, name) of every file in a build.
fn files(conn: &Connection) -> Result<Vec<(i64, String, String)>> {
    Ok(conn
        .prepare("SELECT f.sno, g.name, f.name FROM file f JOIN grp g ON g.id = f.grp")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

fn changes_by(cmp: &Connection, side: &str) -> Result<HashMap<i64, ChangeInfo>> {
    let col = if side == "a" { "sno_a" } else { "sno_b" };
    Ok(cmp
        .prepare(&format!(
            "SELECT {col}, id, status, verdict FROM change WHERE {col} IS NOT NULL"
        ))?
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                ChangeInfo {
                    id: r.get(1)?,
                    status: r.get(2)?,
                    verdict: r.get(3)?,
                },
            ))
        })?
        .collect::<rusqlite::Result<_>>()?)
}

fn sort_refs(v: &mut [FileRef]) {
    v.sort_by(|x, y| {
        x.group
            .to_lowercase()
            .cmp(&y.group.to_lowercase())
            .then_with(|| x.name.to_lowercase().cmp(&y.name.to_lowercase()))
    });
}

/// The files of both builds matching `pattern`, sorted by what happened to them.
pub fn watch_report(
    cmp: &Connection,
    conn_a: &Connection,
    conn_b: &Connection,
    pattern: &str,
    art: bool,
) -> Result<WatchReport> {
    let re = compile(pattern)?;
    let art_of = groups(cmp)?;
    let skip = |g: &str| !art && art_of.get(g).copied().unwrap_or(false);
    let by_b = changes_by(cmp, "b")?;
    let by_a = changes_by(cmp, "a")?;
    let mut r = WatchReport {
        pattern: pattern.to_owned(),
        matched: 0,
        groups: Vec::new(),
        added: Vec::new(),
        real: Vec::new(),
        renamed: Vec::new(),
        pending: Vec::new(),
        format: 0,
        identical: 0,
        removed: Vec::new(),
    };
    let mut per_group: BTreeMap<String, usize> = BTreeMap::new();
    for (sno, group, name) in files(conn_b)? {
        if skip(&group) || !re.is_match(&name) {
            continue;
        }
        r.matched += 1;
        *per_group.entry(group.clone()).or_default() += 1;
        let c = by_b.get(&sno);
        let file = FileRef {
            group,
            name,
            sno,
            change: c.map(|c| c.id),
        };
        match c {
            None => r.identical += 1,
            Some(c) if c.status == status::ADDED => r.added.push(file),
            Some(c) if c.status == status::RENAMED => r.renamed.push(file),
            Some(c) => match c.verdict {
                Some(verdict::REAL) => r.real.push(file),
                Some(_) => r.format += 1,
                None => r.pending.push(file),
            },
        }
    }
    for (sno, group, name) in files(conn_a)? {
        if skip(&group) || !re.is_match(&name) {
            continue;
        }
        if let Some(c) = by_a.get(&sno).filter(|c| c.status == status::REMOVED) {
            r.removed.push(FileRef {
                group,
                name,
                sno,
                change: Some(c.id),
            });
        }
    }
    let mut groups: Vec<GroupCount> = per_group
        .into_iter()
        .map(|(group, files)| GroupCount { group, files })
        .collect();
    groups.sort_by(|x, y| y.files.cmp(&x.files).then_with(|| x.group.cmp(&y.group)));
    r.groups = groups;
    for list in [
        &mut r.added,
        &mut r.real,
        &mut r.renamed,
        &mut r.pending,
        &mut r.removed,
    ] {
        sort_refs(list);
    }
    Ok(r)
}

// ---- reference reports ----

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RefReportKind {
    /// Added files that nothing references.
    Unreferenced,
    /// Files in both builds that nothing referenced before and something references now.
    NewlyReferenced,
    /// Files in both builds whose outgoing references changed.
    RefsChanged,
    /// References that newly point at nothing (missing, not exported, encrypted or replaced).
    NewDangling,
    /// Files encrypted in the older build and exported (readable) in the newer one.
    Unlocked,
    /// Files exported in the older build and encrypted in the newer one (listed from the older build).
    NewlyEncrypted,
}

impl RefReportKind {
    pub fn parse(s: &str) -> Option<RefReportKind> {
        Some(match s {
            "unreferenced" => RefReportKind::Unreferenced,
            "newly-referenced" | "newlyReferenced" => RefReportKind::NewlyReferenced,
            "refs-changed" | "refsChanged" => RefReportKind::RefsChanged,
            "new-dangling" | "newDangling" => RefReportKind::NewDangling,
            "unlocked" => RefReportKind::Unlocked,
            "newly-encrypted" | "newlyEncrypted" => RefReportKind::NewlyEncrypted,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub sno: i64,
    pub group: Option<String>,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefFile {
    pub file: FileRef,
    /// Incoming references in the newer build (newly referenced) or 0.
    pub referrers: i64,
    /// Targets referenced only in the newer build (references changed).
    pub added: Vec<Target>,
    pub removed: Vec<Target>,
    pub added_total: usize,
    pub removed_total: usize,
    /// For a StringList: the file it names (its entity), so lists can be folded under their owner.
    pub owner: Option<Target>,
    /// Unlocked / newly encrypted: the encryption key's name, where the TOC knows it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DanglingTarget {
    pub target: Target,
    /// `missing`, `notExported`, `encrypted` or `replaced`.
    pub status: &'static str,
    /// Files of the newer build that newly reference it.
    pub sources: Vec<FileRef>,
    pub sources_total: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefReport {
    pub kind: RefReportKind,
    /// Entries found (files, or dangling targets); at most `LIST_CAP` are listed.
    pub total: usize,
    pub groups: Vec<GroupCount>,
    pub files: Vec<RefFile>,
    pub dangling: Vec<DanglingTarget>,
}

fn file_by_sno(conn: &Connection) -> Result<HashMap<i64, (i64, String, String, i64)>> {
    // sno → (file id, group, name, in-degree)
    Ok(conn
        .prepare(
            "SELECT f.sno, f.id, g.name, f.name, f.in_deg FROM file f JOIN grp g ON g.id = f.grp",
        )?
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                (r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?),
            ))
        })?
        .collect::<rusqlite::Result<_>>()?)
}

/// The group and name a build knows for an SNO: its exported file, else its TOC entry (encrypted ones have no
/// name), else nothing.
fn target(conn: &Connection, sno: i64) -> Result<Target> {
    let found: Option<(Option<String>, Option<String>)> = conn
        .prepare_cached(
            "SELECT g.name, f.name FROM file f JOIN grp g ON g.id = f.grp WHERE f.sno = ?1
             UNION ALL
             SELECT g.name, NULLIF(t.name, '') FROM toc t LEFT JOIN grp g ON g.id = t.grp WHERE t.sno = ?1
             LIMIT 1",
        )?
        .query_row([sno], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let (group, name) = found.unwrap_or((None, None));
    Ok(Target { sno, group, name })
}

fn unnamed(sno: i64) -> Target {
    Target {
        sno,
        group: None,
        name: None,
    }
}

fn group_counts<'a>(groups: impl Iterator<Item = &'a str>) -> Vec<GroupCount> {
    let mut m: BTreeMap<&str, usize> = BTreeMap::new();
    for g in groups {
        *m.entry(g).or_default() += 1;
    }
    let mut v: Vec<GroupCount> = m
        .into_iter()
        .map(|(g, n)| GroupCount {
            group: g.to_owned(),
            files: n,
        })
        .collect();
    v.sort_by(|x, y| y.files.cmp(&x.files).then_with(|| x.group.cmp(&y.group)));
    v
}

fn out_refs(conn: &Connection, file_id: i64) -> Result<HashSet<i64>> {
    Ok(conn
        .prepare_cached("SELECT DISTINCT dst FROM sno_ref WHERE src = ?1")?
        .query_map([file_id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

/// One of the reference reports. `group` limits it to one group of the newer build; art and audio groups are
/// left out unless `art`.
pub fn ref_report(
    cmp: &Connection,
    conn_a: &Connection,
    conn_b: &Connection,
    kind: RefReportKind,
    group: Option<&str>,
    art: bool,
) -> Result<RefReport> {
    let art_of = groups(cmp)?;
    let keep = |g: &str| match group {
        Some(want) => g.eq_ignore_ascii_case(want),
        None => art || !art_of.get(g).copied().unwrap_or(false),
    };
    let fb = file_by_sno(conn_b)?;
    let changes_b = changes_by(cmp, "b")?;
    let file_ref = |sno: i64, g: &str, n: &str| FileRef {
        group: g.to_owned(),
        name: n.to_owned(),
        sno,
        change: changes_b.get(&sno).map(|c| c.id),
    };
    let plain = |file: FileRef, referrers: i64| RefFile {
        file,
        referrers,
        added: Vec::new(),
        removed: Vec::new(),
        added_total: 0,
        removed_total: 0,
        owner: None,
        key: None,
    };
    let mut files: Vec<RefFile> = Vec::new();
    let mut dangling: Vec<DanglingTarget> = Vec::new();
    match kind {
        RefReportKind::Unreferenced => {
            for (sno, c) in &changes_b {
                if c.status != status::ADDED {
                    continue;
                }
                if let Some((_, g, n, in_deg)) = fb.get(sno)
                    && *in_deg == 0
                    && keep(g)
                {
                    files.push(plain(file_ref(*sno, g, n), 0));
                }
            }
        }
        RefReportKind::NewlyReferenced => {
            let fa = file_by_sno(conn_a)?;
            for (sno, (_, g, n, in_b)) in &fb {
                if *in_b > 0
                    && keep(g)
                    && let Some((_, _, _, in_a)) = fa.get(sno)
                    && *in_a == 0
                {
                    files.push(plain(file_ref(*sno, g, n), *in_b));
                }
            }
        }
        RefReportKind::RefsChanged => {
            let fa = file_by_sno(conn_a)?;
            let pairs: Vec<(i64, i64)> = cmp
                .prepare(
                    "SELECT sno_a, sno_b FROM change WHERE status IN (1, 4) AND sno_a IS NOT NULL
                     AND sno_b IS NOT NULL AND (flags & 4) = 0",
                )?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            for (sno_a, sno_b) in pairs {
                let (Some((id_a, _, _, _)), Some((id_b, g, n, _))) =
                    (fa.get(&sno_a), fb.get(&sno_b))
                else {
                    continue;
                };
                if !keep(g) {
                    continue;
                }
                let (ra, rb) = (out_refs(conn_a, *id_a)?, out_refs(conn_b, *id_b)?);
                if ra == rb {
                    continue;
                }
                let mut added: Vec<i64> = rb.difference(&ra).copied().collect();
                let mut removed: Vec<i64> = ra.difference(&rb).copied().collect();
                added.sort_unstable();
                removed.sort_unstable();
                // names are filled in once the list is cut to LIST_CAP
                files.push(RefFile {
                    file: file_ref(sno_b, g, n),
                    referrers: 0,
                    added_total: added.len(),
                    removed_total: removed.len(),
                    owner: None,
                    key: None,
                    added: added.iter().take(TARGET_CAP).map(|s| unnamed(*s)).collect(),
                    removed: removed
                        .iter()
                        .take(TARGET_CAP)
                        .map(|s| unnamed(*s))
                        .collect(),
                });
            }
        }
        RefReportKind::Unlocked | RefReportKind::NewlyEncrypted => {
            // encrypted SNOs (with their key) of the build that couldn't read them
            let encrypted_in = |conn: &Connection| -> Result<HashMap<i64, Option<String>>> {
                Ok(conn
                    .prepare("SELECT sno, key_id FROM toc WHERE encrypted <> 0")?
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<rusqlite::Result<_>>()?)
            };
            let fa = file_by_sno(conn_a)?;
            let (readable, other, locked) = if kind == RefReportKind::Unlocked {
                (&fb, &fa, encrypted_in(conn_a)?)
            } else {
                (&fa, &fb, encrypted_in(conn_b)?)
            };
            let changes_a = changes_by(cmp, "a")?;
            for (sno, (_, g, n, _)) in readable {
                let Some(key) = locked.get(sno) else {
                    continue;
                };
                if other.contains_key(sno) || !keep(g) {
                    continue;
                }
                let mut f = plain(file_ref(*sno, g, n), 0);
                if kind == RefReportKind::NewlyEncrypted {
                    f.file.change = changes_a.get(sno).map(|c| c.id);
                }
                f.key = key.clone();
                files.push(f);
            }
        }
        RefReportKind::NewDangling => {
            // dangling = the target isn't an exported file; compared by (source SNO, target SNO)
            // CROSS JOIN keeps sno_ref as the outer loop: probing it per file read every row (8 s → 0.5 s)
            let dangling_of = |conn: &Connection| -> Result<Vec<(i64, i64, i64)>> {
                Ok(conn
                    .prepare(
                        "SELECT f.sno, r.dst, MIN(r.status) FROM sno_ref r CROSS JOIN file f ON f.id = r.src
                         WHERE r.status <> 0 AND NOT EXISTS (SELECT 1 FROM file t WHERE t.sno = r.dst)
                         GROUP BY f.sno, r.dst",
                    )?
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                    .collect::<rusqlite::Result<_>>()?)
            };
            let before: HashSet<(i64, i64)> = dangling_of(conn_a)?
                .into_iter()
                .map(|(s, d, _)| (s, d))
                .collect();
            let mut by_target: BTreeMap<i64, (i64, Vec<FileRef>)> = BTreeMap::new();
            for (src, dst, st) in dangling_of(conn_b)? {
                if before.contains(&(src, dst)) {
                    continue;
                }
                let Some((_, g, n, _)) = fb.get(&src) else {
                    continue;
                };
                if !keep(g) {
                    continue;
                }
                let e = by_target.entry(dst).or_insert((st, Vec::new()));
                e.1.push(file_ref(src, g, n));
            }
            for (dst, (st, mut sources)) in by_target {
                sort_refs(&mut sources);
                let total = sources.len();
                sources.truncate(SOURCE_CAP);
                dangling.push(DanglingTarget {
                    target: target(conn_b, dst)?,
                    status: ref_status::name(st),
                    sources,
                    sources_total: total,
                });
            }
            dangling.sort_by(|x, y| {
                y.sources_total
                    .cmp(&x.sources_total)
                    .then_with(|| x.target.name.cmp(&y.target.name))
                    .then_with(|| x.target.sno.cmp(&y.target.sno))
            });
        }
    }
    let total = if kind == RefReportKind::NewDangling {
        dangling.len()
    } else {
        files.len()
    };
    let groups = if kind == RefReportKind::NewDangling {
        group_counts(
            dangling
                .iter()
                .flat_map(|d| d.sources.iter().map(|s| s.group.as_str())),
        )
    } else {
        group_counts(files.iter().map(|f| f.file.group.as_str()))
    };
    files.sort_by(|x, y| {
        x.file
            .group
            .to_lowercase()
            .cmp(&y.file.group.to_lowercase())
            .then_with(|| x.file.name.to_lowercase().cmp(&y.file.name.to_lowercase()))
    });
    files.truncate(LIST_CAP);
    dangling.truncate(LIST_CAP);
    let mut owner_of = conn_b.prepare_cached(
        "SELECT e.sno, g.name, e.name FROM file s JOIN strlist l ON l.stl = s.id JOIN file e ON e.id = l.entity
         JOIN grp g ON g.id = e.grp WHERE s.sno = ?1",
    )?;
    for f in files.iter_mut().filter(|f| f.file.group == "StringList") {
        f.owner = owner_of
            .query_row([f.file.sno], |r| {
                Ok(Target {
                    sno: r.get(0)?,
                    group: r.get(1)?,
                    name: r.get(2)?,
                })
            })
            .optional()?;
    }
    drop(owner_of);
    if kind == RefReportKind::RefsChanged {
        for f in &mut files {
            for t in &mut f.added {
                *t = target(conn_b, t.sno)?;
            }
            for t in &mut f.removed {
                *t = target(conn_a, t.sno)?;
            }
        }
    }
    Ok(RefReport {
        kind,
        total,
        groups,
        files,
        dangling,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watch_lists_are_kept_in_app_data() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(read_watch_lists(tmp.path()).unwrap().is_empty());
        set_watch_list(tmp.path(), "Secrets", Some("secret|hidden")).unwrap();
        set_watch_list(tmp.path(), "Cows", Some("^cow_")).unwrap();
        let lists = set_watch_list(tmp.path(), "Secrets", Some("secret")).unwrap();
        assert_eq!(lists.len(), 2);
        assert_eq!(lists[0].pattern, "secret");
        assert!(set_watch_list(tmp.path(), "Bad", Some("(unclosed")).is_err());
        assert!(set_watch_list(tmp.path(), " ", Some("x")).is_err());
        let lists = set_watch_list(tmp.path(), "Cows", None).unwrap();
        assert_eq!(
            lists.iter().map(|l| l.name.as_str()).collect::<Vec<_>>(),
            vec!["Secrets"]
        );
        assert_eq!(read_watch_lists(tmp.path()).unwrap(), lists);
        // case-insensitive, like the original watch.py
        assert!(compile("^smp_").unwrap().is_match("SMP_Test"));
    }

    #[test]
    fn report_kinds_parse() {
        assert_eq!(
            RefReportKind::parse("new-dangling"),
            Some(RefReportKind::NewDangling)
        );
        assert_eq!(
            RefReportKind::parse("refsChanged"),
            Some(RefReportKind::RefsChanged)
        );
        assert_eq!(RefReportKind::parse("nope"), None);
    }
}
