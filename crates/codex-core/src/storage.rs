//! What the app data folder keeps for each build besides its index and snapshot: compare databases with other builds
//! (`compare/<a>__<b>.sqlite` and its `-wal`/`-shm`), the map cache (`map/<id>/`), saved graph layouts
//! (`layouts/<id>/`) and the install chosen for it (`map-settings.json`). Removing a build removes these too (layouts
//! only when the user says so: they are work of theirs), and data left behind by builds that no longer exist can be
//! listed and removed from Settings → Storage. Nothing here is removed on its own.

use std::path::Path;

use anyhow::{Context, Result, bail};
use serde::Serialize;

use crate::{install, registry};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// A compare database (with its -wal/-shm files).
    Compare,
    /// Map areas and zone-set bounds cached for the build.
    Map,
    /// Graph layouts the user saved.
    Layouts,
    /// The install chosen for the build in Settings → Map (no bytes of its own).
    Install,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub kind: Kind,
    /// The builds it belongs to (two for a compare).
    pub builds: Vec<String>,
    /// File or folder (for an install choice, the install folder).
    pub path: String,
    pub bytes: u64,
    /// Saved layouts in a layouts folder.
    pub files: usize,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Removed {
    pub items: usize,
    pub bytes: u64,
    /// Saved layouts kept because the user chose to keep them.
    pub kept_layouts: usize,
}

const COMPARE_SUFFIXES: [&str; 4] = [".sqlite", ".sqlite-wal", ".sqlite-shm", ".sqlite-journal"];

/// The two build ids a compare file belongs to, from `<a>__<b>.sqlite[-wal|-shm|-journal]`.
fn compare_pair(name: &str) -> Option<(String, String)> {
    let stem = COMPARE_SUFFIXES.iter().find_map(|s| name.strip_suffix(s))?;
    let (a, b) = stem.split_once("__")?;
    (registry::is_valid_id(a) && registry::is_valid_id(b)).then(|| (a.to_owned(), b.to_owned()))
}

fn size_of(path: &Path) -> (u64, usize) {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return (0, 0);
    };
    if meta.is_file() {
        return (meta.len(), 1);
    }
    if !meta.is_dir() {
        return (0, 0);
    }
    let mut total = (0, 0);
    for entry in std::fs::read_dir(path).into_iter().flatten().flatten() {
        let (b, n) = size_of(&entry.path());
        total.0 += b;
        total.1 += n;
    }
    total
}

/// Everything kept for builds matched by `wanted`.
fn items(home: &Path, wanted: &dyn Fn(&str) -> bool) -> Vec<Item> {
    let mut out = Vec::new();
    // compare databases: one item per pair, its -wal/-shm files counted in
    let mut pairs: Vec<((String, String), Item)> = Vec::new();
    for entry in std::fs::read_dir(home.join("compare"))
        .into_iter()
        .flatten()
        .flatten()
    {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(pair) = compare_pair(&name) else {
            continue;
        };
        if !wanted(&pair.0) && !wanted(&pair.1) {
            continue;
        }
        let bytes = entry.metadata().map_or(0, |m| m.len());
        match pairs.iter_mut().find(|(p, _)| *p == pair) {
            Some((_, item)) => item.bytes += bytes,
            None => {
                let path = home
                    .join("compare")
                    .join(format!("{}__{}.sqlite", pair.0, pair.1));
                pairs.push((
                    pair.clone(),
                    Item {
                        kind: Kind::Compare,
                        builds: vec![pair.0, pair.1],
                        path: path.display().to_string(),
                        bytes,
                        files: 0,
                    },
                ));
            }
        }
    }
    out.extend(pairs.into_iter().map(|(_, i)| i));
    for (kind, folder) in [(Kind::Map, "map"), (Kind::Layouts, "layouts")] {
        for entry in std::fs::read_dir(home.join(folder))
            .into_iter()
            .flatten()
            .flatten()
        {
            let id = entry.file_name().to_string_lossy().into_owned();
            if !registry::is_valid_id(&id) || !wanted(&id) || !entry.path().is_dir() {
                continue;
            }
            let (bytes, files) = size_of(&entry.path());
            out.push(Item {
                kind,
                builds: vec![id],
                path: entry.path().display().to_string(),
                bytes,
                files: if kind == Kind::Layouts { files } else { 0 },
            });
        }
    }
    if let Ok(settings) = install::read_settings(home) {
        for (id, folder) in settings.installs {
            if wanted(&id) {
                out.push(Item {
                    kind: Kind::Install,
                    builds: vec![id],
                    path: folder,
                    bytes: 0,
                    files: 0,
                });
            }
        }
    }
    out
}

/// What the app keeps for one build besides its index and snapshot.
pub fn build_data(home: &Path, id: &str) -> Vec<Item> {
    items(home, &|b| b == id)
}

/// Data kept for builds that are no longer indexed (left by older versions, or kept on purpose).
pub fn leftovers(home: &Path) -> Vec<Item> {
    let known: Vec<String> = registry::list(&home.join("builds"))
        .into_iter()
        .map(|b| b.id)
        .collect();
    // a compare counts when either of its builds is gone
    items(home, &|b| !known.iter().any(|k| k == b))
}

fn remove_item(home: &Path, item: &Item) -> Result<()> {
    match item.kind {
        Kind::Compare => {
            let (a, b) = (&item.builds[0], &item.builds[1]);
            for suffix in COMPARE_SUFFIXES {
                let path = home.join("compare").join(format!("{a}__{b}{suffix}"));
                match std::fs::remove_file(&path) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                        return Err(e).with_context(|| format!("removing {}", path.display()));
                    }
                    _ => {}
                }
            }
        }
        Kind::Map | Kind::Layouts => {
            let folder = home
                .join(if item.kind == Kind::Map {
                    "map"
                } else {
                    "layouts"
                })
                .join(&item.builds[0]);
            if folder.is_dir() {
                std::fs::remove_dir_all(&folder)
                    .with_context(|| format!("removing {}", folder.display()))?;
            }
        }
        Kind::Install => install::set_install(home, &item.builds[0], None)?,
    }
    Ok(())
}

/// Removes what the app keeps for a removed build: compares with any build, the map cache, the install choice, and
/// the saved graph layouts unless `keep_layouts`.
pub fn remove_build_data(home: &Path, id: &str, keep_layouts: bool) -> Result<Removed> {
    if !registry::is_valid_id(id) {
        bail!("invalid build id '{id}'");
    }
    let mut removed = Removed::default();
    for item in build_data(home, id) {
        if keep_layouts && item.kind == Kind::Layouts {
            removed.kept_layouts += item.files;
            continue;
        }
        remove_item(home, &item)?;
        removed.items += 1;
        removed.bytes += item.bytes;
    }
    Ok(removed)
}

/// Removes one leftover, named by its kind, builds and path as [`leftovers`] lists them (anything else is refused,
/// so only data of builds that are gone can be removed this way).
pub fn remove_leftover(home: &Path, kind: Kind, builds: &[String], path: &str) -> Result<u64> {
    let item = leftovers(home)
        .into_iter()
        .find(|i| i.kind == kind && i.builds == builds && i.path == path)
        .context("that item isn't left over from a removed build (any more)")?;
    remove_item(home, &item)?;
    log::info!(target: "index", "removed leftover {:?} for {}", item.kind, item.builds.join(" and "));
    Ok(item.bytes)
}
