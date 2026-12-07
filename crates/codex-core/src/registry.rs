//! The list of indexed builds: one folder per build under `builds/`, each holding `index.sqlite`.

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Result, bail};
use serde::Serialize;

use crate::schema;
use crate::snapshot::{self, SnapshotInfo};
use crate::source::Source;
use crate::util::slugify;

pub const DB_FILE: &str = "index.sqlite";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildInfo {
    pub id: String,
    pub label: String,
    pub folder: String,
    pub root: String,
    pub version: Option<String>,
    /// `indexing`, `ready`, `cancelled`, or `outdated` (built by an older app version; needs re-indexing).
    pub state: String,
    pub files: u64,
    pub bytes: u64,
    pub index_bytes: u64,
    pub indexed_at: Option<i64>,
    pub index_ms: Option<u64>,
    pub partial: bool,
    pub encrypted: u64,
    /// The export folder (`root`) is gone or no longer looks like an export.
    pub folder_missing: bool,
    pub snapshot: Option<SnapshotInfo>,
}

pub fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

pub fn db_path(builds_dir: &Path, id: &str) -> PathBuf {
    builds_dir.join(id).join(DB_FILE)
}

/// Longest build name, in characters.
pub const LABEL_MAX: usize = 80;
/// Longest id base, so `<base>-<n>` always stays within `is_valid_id`'s 64 characters.
const SLUG_MAX: usize = 54;

/// A new, unused id derived from the label.
pub fn new_id(builds_dir: &Path, label: &str) -> String {
    let mut base = slugify(label);
    if base.len() > SLUG_MAX {
        base.truncate(SLUG_MAX);
        while base.ends_with('-') {
            base.pop();
        }
    }
    let mut id = base.clone();
    let mut n = 2;
    while builds_dir.join(&id).exists() {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

fn file_size(p: &Path) -> u64 {
    fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

pub fn info(builds_dir: &Path, id: &str) -> Result<BuildInfo> {
    let db = db_path(builds_dir, id);
    if !db.is_file() {
        bail!("no index for build '{id}'");
    }
    let conn = schema::open_read(&db)?;
    let meta = |k: &str| schema::get_meta(&conn, k).ok().flatten();
    let num = |k: &str| meta(k).and_then(|v| v.parse::<u64>().ok());
    let schema_ok =
        meta("schema_version").and_then(|v| v.parse::<i64>().ok()) == Some(schema::SCHEMA_VERSION);
    let mut state = meta("state").unwrap_or_else(|| "indexing".into());
    if !schema_ok && state == "ready" {
        state = "outdated".into();
    }
    let wal = {
        let mut p = db.as_os_str().to_owned();
        p.push("-wal");
        file_size(Path::new(&p))
    };
    Ok(BuildInfo {
        id: id.to_owned(),
        label: meta("label").unwrap_or_else(|| id.to_owned()),
        folder: meta("folder").unwrap_or_default(),
        root: meta("root").unwrap_or_default(),
        version: meta("version").filter(|v| !v.is_empty()),
        state,
        files: num("files").unwrap_or(0),
        bytes: num("bytes").unwrap_or(0),
        index_bytes: file_size(&db) + wal,
        indexed_at: meta("indexed_at").and_then(|v| v.parse().ok()),
        index_ms: num("index_ms"),
        partial: meta("partial").as_deref() == Some("true"),
        encrypted: num("toc_encrypted").unwrap_or(0),
        folder_missing: !Path::new(&meta("root").unwrap_or_default())
            .join("base")
            .join("meta")
            .is_dir(),
        snapshot: snapshot::info(
            &builds_dir.join(id),
            meta("indexed_at").and_then(|v| v.parse().ok()),
        ),
    })
}

impl BuildInfo {
    /// A build whose index file doesn't exist yet (its first run is starting, or an outdated index was just
    /// deleted to start fresh): shown as indexing, with nothing counted.
    pub fn starting(id: &str, label: &str, folder: &str) -> BuildInfo {
        BuildInfo {
            id: id.to_owned(),
            label: label.to_owned(),
            folder: folder.to_owned(),
            root: folder.to_owned(),
            version: None,
            state: "indexing".into(),
            files: 0,
            bytes: 0,
            index_bytes: 0,
            indexed_at: None,
            index_ms: None,
            partial: false,
            encrypted: 0,
            folder_missing: false,
            snapshot: None,
        }
    }
}

/// Where a build's export files are read from: its folder, plus its snapshot if it has one.
pub fn source(builds_dir: &Path, b: &BuildInfo) -> Source {
    Source::for_build(&builds_dir.join(&b.id), Path::new(&b.root), b.indexed_at)
}

/// Every build that has an index folder, sorted by label.
pub fn list(builds_dir: &Path) -> Vec<BuildInfo> {
    let Ok(entries) = fs::read_dir(builds_dir) else {
        return Vec::new();
    };
    let mut out: Vec<BuildInfo> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let id = e.file_name().to_string_lossy().into_owned();
            is_valid_id(&id)
                .then(|| info(builds_dir, &id).ok())
                .flatten()
        })
        .collect();
    out.sort_by_key(|b| b.label.to_lowercase());
    out
}

/// Finds a build by id or (case-insensitive) label.
pub fn find(builds_dir: &Path, key: &str) -> Result<BuildInfo> {
    if is_valid_id(key)
        && let Ok(b) = info(builds_dir, key)
    {
        return Ok(b);
    }
    let builds = list(builds_dir);
    if let Some(b) = builds.iter().find(|b| b.label.eq_ignore_ascii_case(key)) {
        return Ok(b.clone());
    }
    let known: Vec<_> = builds.iter().map(|b| b.label.as_str()).collect();
    bail!("no build called '{key}' (known: {})", known.join(", "))
}

/// Where an index run of a folder goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum IndexTarget {
    /// The folder is already indexed as this build: update it (renamed when the name changed).
    #[serde(rename_all = "camelCase")]
    Update { id: String, label: String },
    /// A build with this name whose folder is gone, pointed at the new folder (only when asked for).
    #[serde(rename_all = "camelCase")]
    Repoint {
        id: String,
        label: String,
        old_folder: String,
    },
    /// A new build.
    #[serde(rename_all = "camelCase")]
    New { id: String },
}

/// Another build already uses the name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NameTaken {
    pub label: String,
    pub folder: String,
    /// Its folder is gone, so it could be pointed at the new one instead.
    pub folder_missing: bool,
    /// A free name close to the one asked for.
    pub suggestion: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TargetError {
    Invalid(String),
    Taken(NameTaken),
}

impl std::fmt::Display for TargetError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TargetError::Invalid(m) => f.write_str(m),
            TargetError::Taken(t) => write!(
                f,
                "A build named '{}' already exists for {}. Pick another name (e.g. '{}').",
                t.label,
                if t.folder.is_empty() {
                    "another folder"
                } else {
                    &t.folder
                },
                t.suggestion
            ),
        }
    }
}

impl std::error::Error for TargetError {}

/// Checks a build name: not empty, at most `LABEL_MAX` characters, no control characters.
pub fn check_label(label: &str) -> Result<(), TargetError> {
    let label = label.trim();
    if label.is_empty() {
        return Err(TargetError::Invalid("Give the build a name.".into()));
    }
    if label.chars().count() > LABEL_MAX {
        return Err(TargetError::Invalid(format!(
            "Build names can be at most {LABEL_MAX} characters."
        )));
    }
    if label.chars().any(char::is_control) {
        return Err(TargetError::Invalid(
            "Build names can't contain control characters.".into(),
        ));
    }
    Ok(())
}

/// Whether `label` would be confused with build `b`: the same name (any case), its id, or the same id.
fn clashes(label: &str, b: &BuildInfo) -> bool {
    label.eq_ignore_ascii_case(&b.label)
        || label.eq_ignore_ascii_case(&b.id)
        || slugify(label) == b.id
}

/// `base (2)`, `base (3)`, … : the first name no build clashes with.
fn free_label(builds: &[BuildInfo], base: &str) -> String {
    let stem = match base.trim().rsplit_once(" (") {
        Some((s, n)) if n.ends_with(')') && n[..n.len() - 1].parse::<u32>().is_ok() => s,
        _ => base.trim(),
    };
    (2..)
        .map(|n| format!("{stem} ({n})"))
        .find(|l| !builds.iter().any(|b| clashes(l, b)))
        .unwrap_or_else(|| format!("{stem} (new)"))
}

/// Decides where indexing the export at `root` (a detected `json` folder) as `label` goes. One rule for the app and
/// the CLI:
/// 1. a build already reads this folder: update it;
/// 2. another build uses the name: refuse (or, with `repoint`, take over that build when its folder is gone);
/// 3. otherwise a new build.
pub fn resolve_target(
    builds_dir: &Path,
    root: &Path,
    label: &str,
    repoint: bool,
) -> Result<IndexTarget, TargetError> {
    check_label(label)?;
    let label = label.trim();
    let builds = list(builds_dir);
    let key = crate::util::path_key(root);
    let taken = |b: &BuildInfo| {
        TargetError::Taken(NameTaken {
            label: b.label.clone(),
            folder: b.root.clone(),
            folder_missing: b.folder_missing,
            suggestion: free_label(&builds, label),
        })
    };
    if let Some(b) = builds
        .iter()
        .find(|b| !b.root.is_empty() && crate::util::path_key(Path::new(&b.root)) == key)
    {
        if let Some(other) = builds.iter().find(|o| o.id != b.id && clashes(label, o)) {
            return Err(taken(other));
        }
        return Ok(IndexTarget::Update {
            id: b.id.clone(),
            label: b.label.clone(),
        });
    }
    if let Some(other) = builds.iter().find(|o| clashes(label, o)) {
        if repoint && other.folder_missing {
            return Ok(IndexTarget::Repoint {
                id: other.id.clone(),
                label: other.label.clone(),
                old_folder: other.root.clone(),
            });
        }
        return Err(taken(other));
    }
    Ok(IndexTarget::New {
        id: new_id(builds_dir, label),
    })
}

impl IndexTarget {
    pub fn id(&self) -> &str {
        match self {
            IndexTarget::Update { id, .. }
            | IndexTarget::Repoint { id, .. }
            | IndexTarget::New { id } => id,
        }
    }
}

/// Renames a build. Only the name changes: its id (and so its folder, compares, map cache and layouts) stays.
/// The same name rules as adding a build apply; another build's name, in any case, is refused.
pub fn rename(builds_dir: &Path, id: &str, label: &str) -> Result<BuildInfo, TargetError> {
    check_label(label)?;
    let label = label.trim();
    if !is_valid_id(id) {
        return Err(TargetError::Invalid(format!("invalid build id '{id}'")));
    }
    let invalid = |e: anyhow::Error| TargetError::Invalid(format!("{e:#}"));
    let current = info(builds_dir, id).map_err(invalid)?;
    let builds = list(builds_dir);
    if let Some(other) = builds.iter().find(|o| o.id != id && clashes(label, o)) {
        return Err(TargetError::Taken(NameTaken {
            label: other.label.clone(),
            folder: other.root.clone(),
            folder_missing: other.folder_missing,
            suggestion: free_label(&builds, label),
        }));
    }
    if current.label != label {
        let write = || -> Result<()> {
            let conn = rusqlite::Connection::open(db_path(builds_dir, id))?;
            conn.busy_timeout(std::time::Duration::from_secs(5))?;
            schema::set_meta(&conn, "label", label)?;
            Ok(())
        };
        write().map_err(invalid)?;
    }
    info(builds_dir, id).map_err(invalid)
}

/// Deletes a build's index folder. Only ever touches `builds_dir/<id>`.
pub fn remove(builds_dir: &Path, id: &str) -> Result<()> {
    if !is_valid_id(id) {
        bail!("invalid build id '{id}'");
    }
    let dir = builds_dir.join(id);
    if dir.is_dir() {
        snapshot::remove(&dir)?;
        fs::remove_dir_all(&dir)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids() {
        assert!(is_valid_id("3-3-0-own"));
        assert!(!is_valid_id("../x"));
        assert!(!is_valid_id(""));
        assert!(!is_valid_id("A"));
    }

    fn make_build(dir: &Path, id: &str, label: &str) {
        let (conn, _) = schema::open_for_write(&db_path(dir, id)).unwrap();
        schema::set_meta(&conn, "label", label).unwrap();
    }

    #[test]
    fn rename_keeps_the_id_and_refuses_taken_names() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        make_build(dir, "first", "First __synthetic__");
        make_build(dir, "second", "Second __synthetic__");

        let b = rename(dir, "first", "  Renamed __synthetic__ ").unwrap();
        assert_eq!(
            (b.id.as_str(), b.label.as_str()),
            ("first", "Renamed __synthetic__")
        );
        assert_eq!(info(dir, "first").unwrap().label, "Renamed __synthetic__");
        // a change of case alone is fine
        assert_eq!(
            rename(dir, "first", "RENAMED __synthetic__").unwrap().label,
            "RENAMED __synthetic__"
        );

        match rename(dir, "first", "second __SYNTHETIC__") {
            Err(TargetError::Taken(t)) => {
                assert_eq!(t.label, "Second __synthetic__");
                assert_eq!(t.suggestion, "second __SYNTHETIC__ (2)");
            }
            other => panic!("expected Taken, got {other:?}"),
        }
        // the other build's id counts as its name too
        assert!(matches!(
            rename(dir, "first", "second"),
            Err(TargetError::Taken(_))
        ));
        assert!(matches!(
            rename(dir, "first", "  "),
            Err(TargetError::Invalid(_))
        ));
        assert!(matches!(
            rename(dir, "nope", "Fine"),
            Err(TargetError::Invalid(_))
        ));
        assert!(matches!(
            rename(dir, "../x", "Fine"),
            Err(TargetError::Invalid(_))
        ));
    }
}
