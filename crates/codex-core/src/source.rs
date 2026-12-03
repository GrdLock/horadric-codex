//! Where export files are read from: the build's folder, or its snapshot (a compressed copy in the app data folder).
//! Every read of an export file goes through a `Source`.
//!
//! A snapshot that holds exactly what the index was made from is read first (it stays right even when the folder
//! has since been replaced by a newer export); an older one only stands in for files the folder no longer has.

use std::fmt;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Result, anyhow};

use crate::snapshot::Snapshot;
use crate::util::{self, mtime_nanos};

/// Size and timestamp of the copy a read would return, for caches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stamp {
    pub size: u64,
    pub mtime: i64,
    pub snapshot: bool,
}

#[derive(Clone)]
pub struct Source {
    root: PathBuf,
    snap: Option<Arc<Snapshot>>,
    snap_first: bool,
}

impl fmt::Debug for Source {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Source")
            .field("root", &self.root)
            .field("snapshot", &self.snap.is_some())
            .field("snap_first", &self.snap_first)
            .finish()
    }
}

impl Source {
    /// Reads only the folder.
    pub fn folder(root: impl Into<PathBuf>) -> Source {
        Source {
            root: root.into(),
            snap: None,
            snap_first: false,
        }
    }

    /// A build's source: its export folder `root`, plus the snapshot in `build_dir` if it has one.
    pub fn for_build(build_dir: &Path, root: &Path, indexed_at: Option<i64>) -> Source {
        let snap = match Snapshot::open(build_dir) {
            Ok(s) => s,
            Err(e) => {
                log::warn!(target: "snapshot", "the snapshot can't be read: {e:#}");
                None
            }
        };
        let snap_first = snap.as_ref().is_some_and(|s| s.is_current(indexed_at));
        Source {
            root: root.to_path_buf(),
            snap,
            snap_first,
        }
    }

    /// The snapshot alone, under the root it was made from (indexing a build whose folder is gone).
    pub fn snapshot_only(snap: Arc<Snapshot>) -> Source {
        Source {
            root: snap.root.clone(),
            snap: Some(snap),
            snap_first: true,
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn snapshot(&self) -> Option<&Arc<Snapshot>> {
        self.snap.as_ref()
    }

    /// Reads go to the snapshot first.
    pub fn prefers_snapshot(&self) -> bool {
        self.snap_first
    }

    /// The folder path of an export file (for messages; the file may only be in the snapshot).
    pub fn path(&self, relpath: &str) -> Result<PathBuf> {
        util::inside(&self.root, relpath)
    }

    /// A file's bytes, or None when neither the folder nor the snapshot has it.
    pub fn read_opt(&self, relpath: &str) -> Result<Option<Vec<u8>>> {
        let path = self.path(relpath)?;
        if self.snap_first
            && let Some(s) = &self.snap
            && let Some(bytes) = s.read(relpath)?
        {
            return Ok(Some(bytes));
        }
        match fs::read(&path) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.kind() == ErrorKind::NotFound => match &self.snap {
                Some(s) if !self.snap_first => s.read(relpath),
                _ => Ok(None),
            },
            Err(e) => Err(anyhow::Error::new(e).context(format!("reading {}", path.display()))),
        }
    }

    pub fn read(&self, relpath: &str) -> Result<Vec<u8>> {
        self.read_opt(relpath)?.ok_or_else(|| self.missing(relpath))
    }

    pub fn read_string(&self, relpath: &str) -> Result<String> {
        let bytes = self.read(relpath)?;
        String::from_utf8(bytes).map_err(|_| {
            anyhow!(
                "reading {}: not UTF-8 text",
                self.root.join(relpath).display()
            )
        })
    }

    /// Size and timestamp of the copy a read would return (None when there is none).
    pub fn stamp(&self, relpath: &str) -> Result<Option<Stamp>> {
        let path = self.path(relpath)?;
        let from_snap = |s: &Snapshot| -> Result<Option<Stamp>> {
            Ok(s.entry(relpath)?.map(|e| Stamp {
                size: e.size,
                mtime: e.mtime,
                snapshot: true,
            }))
        };
        if self.snap_first
            && let Some(s) = &self.snap
            && let Some(st) = from_snap(s)?
        {
            return Ok(Some(st));
        }
        match fs::metadata(&path) {
            Ok(m) if m.is_file() => Ok(Some(Stamp {
                size: m.len(),
                mtime: mtime_nanos(&m),
                snapshot: false,
            })),
            Ok(_) => Ok(None),
            Err(e) if e.kind() == ErrorKind::NotFound => match &self.snap {
                Some(s) if !self.snap_first => from_snap(s),
                _ => Ok(None),
            },
            Err(e) => Err(anyhow::Error::new(e).context(format!("reading {}", path.display()))),
        }
    }

    pub fn exists(&self, relpath: &str) -> bool {
        matches!(self.stamp(relpath), Ok(Some(_)))
    }

    fn missing(&self, relpath: &str) -> anyhow::Error {
        let path = self.root.join(relpath);
        if self.snap.is_some() {
            anyhow!(
                "reading {}: the file isn't in the folder or in the build's snapshot",
                path.display()
            )
        } else {
            anyhow!("reading {}: the file isn't there", path.display())
        }
    }
}
