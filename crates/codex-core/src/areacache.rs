//! Built map areas kept on disk, per build: `<home>/map/<build id>/areas/<key>.area`.
//!
//! Building a 3 × 3 world area reads hundreds of MarkerSet files and the install's instance chunks (seconds);
//! reading it back is a few milliseconds. The key covers the spec, a stamp of what the area was built from (the
//! index time, the install and its version) and [`VERSION`], so a re-index, another install or a change to the
//! build rules makes old entries miss. Files are written whole (temp file + rename) and the folder is trimmed to
//! a size cap, oldest first. Only the app data folder is written.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use anyhow::{Context, Result, bail};

use crate::map::{Area, AreaSpec};

/// Bump when [`crate::map::build_area`]'s output changes (cached areas are rebuilt).
pub const VERSION: u32 = 1;
const MAGIC: &[u8; 8] = b"HCAREA01";
/// Default size cap per build.
pub const DEFAULT_CAP: u64 = 512 << 20;

pub struct AreaCache {
    dir: PathBuf,
    cap: u64,
}

impl AreaCache {
    /// The cache of one build under `home` (`<home>/map/<build id>/areas`).
    pub fn for_build(home: &Path, build_id: &str, cap: u64) -> AreaCache {
        AreaCache {
            dir: home.join("map").join(build_id).join("areas"),
            cap,
        }
    }

    pub fn new(dir: PathBuf, cap: u64) -> AreaCache {
        AreaCache { dir, cap }
    }

    /// The file name for an area: a hash of the spec, the stamp and [`VERSION`].
    pub fn key(spec: &AreaSpec, stamp: &str) -> String {
        let spec = serde_json::to_string(spec).unwrap_or_default();
        let text = format!("{VERSION}\n{stamp}\n{spec}");
        format!("{:032x}", xxhash_rust::xxh3::xxh3_128(text.as_bytes()))
    }

    fn path(&self, key: &str) -> PathBuf {
        self.dir.join(format!("{key}.area"))
    }

    /// A cached area, or None when there is none (or it can't be read: it is then removed).
    pub fn load(&self, key: &str) -> Option<Area> {
        let path = self.path(key);
        let bytes = fs::read(&path).ok()?;
        match decode(&bytes) {
            Ok(area) => {
                // keep recently used entries when trimming
                if let Ok(f) = fs::File::options().append(true).open(&path) {
                    let _ = f.set_modified(SystemTime::now());
                }
                Some(area)
            }
            Err(e) => {
                log::warn!(target: "map", "dropped an unreadable cached area: {e:#}");
                let _ = fs::remove_file(&path);
                None
            }
        }
    }

    /// Saves an area, then trims the folder to its cap.
    pub fn store(&self, key: &str, area: &Area) -> Result<()> {
        fs::create_dir_all(&self.dir)
            .with_context(|| format!("creating {}", self.dir.display()))?;
        let bytes = encode(area)?;
        let path = self.path(key);
        let tmp = self.dir.join(format!("{key}.tmp"));
        fs::write(&tmp, &bytes).with_context(|| format!("writing {}", tmp.display()))?;
        fs::rename(&tmp, &path).with_context(|| format!("saving {}", path.display()))?;
        self.trim();
        Ok(())
    }

    /// Bytes on disk and entries.
    pub fn usage(&self) -> (u64, usize) {
        let files = self.entries();
        (files.iter().map(|f| f.1).sum(), files.len())
    }

    /// Removes every cached area of the build.
    pub fn clear(&self) -> Result<()> {
        for (path, _, _) in self.entries() {
            fs::remove_file(&path).with_context(|| format!("removing {}", path.display()))?;
        }
        Ok(())
    }

    fn entries(&self) -> Vec<(PathBuf, u64, SystemTime)> {
        let Ok(rd) = fs::read_dir(&self.dir) else {
            return Vec::new();
        };
        rd.flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "area"))
            .filter_map(|e| {
                let m = e.metadata().ok()?;
                Some((
                    e.path(),
                    m.len(),
                    m.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                ))
            })
            .collect()
    }

    fn trim(&self) {
        let mut files = self.entries();
        let mut total: u64 = files.iter().map(|f| f.1).sum();
        if total <= self.cap {
            return;
        }
        files.sort_by_key(|f| f.2);
        for (path, len, _) in files {
            if total <= self.cap {
                break;
            }
            if fs::remove_file(&path).is_ok() {
                total -= len;
            }
        }
    }
}

/// `HCAREA01`, then one zstd frame of [u64 LE JSON length][JSON][instance bytes].
fn encode(area: &Area) -> Result<Vec<u8>> {
    let json = serde_json::to_vec(area)?;
    let mut raw = Vec::with_capacity(8 + json.len() + area.instances.len());
    raw.extend_from_slice(&(json.len() as u64).to_le_bytes());
    raw.extend_from_slice(&json);
    raw.extend_from_slice(&area.instances);
    let mut out = MAGIC.to_vec();
    out.extend(zstd::encode_all(raw.as_slice(), 3)?);
    Ok(out)
}

fn decode(bytes: &[u8]) -> Result<Area> {
    let Some(body) = bytes.strip_prefix(MAGIC.as_slice()) else {
        bail!("not a cached area");
    };
    let mut raw = Vec::new();
    zstd::Decoder::new(body)?.read_to_end(&mut raw)?;
    if raw.len() < 8 {
        bail!("cached area cut short");
    }
    let n = u64::from_le_bytes(raw[..8].try_into()?) as usize;
    let json = raw.get(8..8 + n).context("cached area cut short")?;
    let mut area: Area = serde_json::from_slice(json)?;
    area.instances = raw[8 + n..].to_vec();
    if area.instances.len() != area.instance_count * crate::map::INSTANCE_BYTES {
        bail!("cached area has the wrong number of instance bytes");
    }
    Ok(area)
}
