//! Finds the parts of a d4data export folder.
//!
//! An export ("build") is a `json` folder holding `base/meta/<Group>/*.json`, optional locale sections
//! such as `enUS_Text/meta/StringList`, and helper files (`snoFileInfo.json`, `base/CoreTOC.dat.json`, …).
//! Users may pick either the `json` folder itself or its parent.

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Result, bail};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildLayout {
    /// The `json` folder (contains `base/meta`).
    pub root: PathBuf,
    /// Contents of `buildVersion.txt` next to or above `root`, if present.
    pub version: Option<String>,
    /// Sections that hold a `meta` folder: `base` first, then locales in name order.
    pub sections: Vec<String>,
    /// Number of group folders across all sections.
    pub group_folders: usize,
    /// Helper files that were found (for display only).
    pub helpers: Vec<String>,
}

const HELPERS: &[&str] = &[
    "snoFileInfo.json",
    "base/CoreTOC.dat.json",
    "base/EncryptedSNOs.dat.json",
    "outgoingSnoReferences.json",
    "GBID.json",
];

fn is_root(path: &Path) -> bool {
    path.join("base").join("meta").is_dir()
}

fn read_version(dir: &Path) -> Option<String> {
    let text = fs::read_to_string(dir.join("buildVersion.txt")).ok()?;
    let line = text.lines().next()?.trim();
    (!line.is_empty()).then(|| line.to_owned())
}

/// Detects the export layout under `path` (the `json` folder or its parent).
pub fn detect(path: &Path) -> Result<BuildLayout> {
    let root = if is_root(path) {
        path.to_path_buf()
    } else if is_root(&path.join("json")) {
        path.join("json")
    } else {
        bail!(
            "{} doesn't look like a Diablo IV data JSON export: expected a base\\meta folder in it or in its json subfolder",
            path.display()
        );
    };

    let mut sections = Vec::new();
    let mut group_folders = 0;
    for entry in fs::read_dir(&root)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let meta = entry.path().join("meta");
        if !meta.is_dir() {
            continue;
        }
        group_folders += fs::read_dir(&meta)?
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
            .count();
        sections.push(entry.file_name().to_string_lossy().into_owned());
    }
    sections.sort_by(|a, b| (a != "base", a.as_str()).cmp(&(b != "base", b.as_str())));

    let version = detect_version(&root);
    let helpers = HELPERS
        .iter()
        .filter(|h| root.join(h).is_file())
        .map(|h| (*h).to_owned())
        .collect();

    Ok(BuildLayout {
        root,
        version,
        sections,
        group_folders,
        helpers,
    })
}

/// The build version: `buildVersion.txt` in the export folder, or in its parent when the export folder is a
/// d4data checkout's `json` (the file sits next to it there). A parent's file says nothing about a sibling such
/// as `json_3.2.4`, so other folders fall back to a version in their own or their parents' names.
fn detect_version(root: &Path) -> Option<String> {
    let is_json = root
        .file_name()
        .is_some_and(|n| n.eq_ignore_ascii_case("json"));
    read_version(root)
        .or_else(|| {
            is_json
                .then(|| root.parent().and_then(read_version))
                .flatten()
        })
        .or_else(|| {
            root.ancestors()
                .take(3)
                .find_map(|p| version_in_name(&p.file_name()?.to_string_lossy()))
        })
}

/// Finds a four-part version such as `3.3.0.74415` inside a folder name like `rc_9.9.9.12345`.
pub fn version_in_name(name: &str) -> Option<String> {
    let bytes = name.as_bytes();
    let mut start = 0;
    while start < bytes.len() {
        if bytes[start].is_ascii_digit() && (start == 0 || !bytes[start - 1].is_ascii_digit()) {
            let mut end = start;
            let mut parts = 1;
            while end < bytes.len() && (bytes[end].is_ascii_digit() || bytes[end] == b'.') {
                if bytes[end] == b'.' {
                    parts += 1;
                }
                end += 1;
            }
            let candidate = name[start..end].trim_end_matches('.');
            if parts >= 4
                && candidate.split('.').all(|p| !p.is_empty())
                && candidate.split('.').count() == 4
            {
                return Some(candidate.to_owned());
            }
            start = end;
        } else {
            start += 1;
        }
    }
    None
}

/// Splits an export file name into (name, ext): `Some_Zone (Public).mrk.json` → (`Some_Zone (Public)`, `mrk`).
pub fn split_file_name(file_name: &str) -> Option<(&str, &str)> {
    let stem = file_name.strip_suffix(".json")?;
    match stem.rsplit_once('.') {
        Some((name, ext)) if !name.is_empty() => Some((name, ext)),
        _ => Some((stem, "")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_in_folder_names() {
        assert_eq!(
            version_in_name("rc_9.9.9.12345"),
            Some("9.9.9.12345".into())
        );
        assert_eq!(version_in_name("json_9.9.9"), None);
        assert_eq!(
            version_in_name("build 1.2.3.4 copy"),
            Some("1.2.3.4".into())
        );
        assert_eq!(version_in_name("json"), None);
    }

    #[test]
    fn parent_version_only_for_json_folders() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(
            tmp.path().join("buildVersion.txt"),
            "9.9.9.1
",
        )
        .unwrap();
        for name in ["json", "json_9.9.8", "rc_9.9.7.5"] {
            std::fs::create_dir_all(tmp.path().join(name)).unwrap();
        }
        assert_eq!(
            detect_version(&tmp.path().join("json")),
            Some("9.9.9.1".into())
        );
        assert_eq!(detect_version(&tmp.path().join("json_9.9.8")), None);
        assert_eq!(
            detect_version(&tmp.path().join("rc_9.9.7.5")),
            Some("9.9.7.5".into())
        );
    }

    #[test]
    fn splits_names() {
        assert_eq!(
            split_file_name("Some Name (Public).mrk.json"),
            Some(("Some Name (Public)", "mrk"))
        );
        assert_eq!(split_file_name("a.b.c.qst.json"), Some(("a.b.c", "qst")));
        assert_eq!(split_file_name("noext.json"), Some(("noext", "")));
        assert_eq!(split_file_name("x.txt"), None);
    }
}
