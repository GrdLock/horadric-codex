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

/// A new, unused id derived from the label.
pub fn new_id(builds_dir: &Path, label: &str) -> String {
    let base = slugify(label);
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
}
