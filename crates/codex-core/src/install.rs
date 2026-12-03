//! Finding Diablo IV installs (read-only) and remembering which one each build uses for the map.
//!
//! The choice is kept in `map-settings.json` in the app data folder; nothing is written near the game.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use crate::casc;

pub const SETTINGS_FILE: &str = "map-settings.json";

/// What `.build.info` says about an install folder.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InstallInfo {
    pub path: String,
    pub version: Option<String>,
    pub build_key: Option<String>,
    pub product: Option<String>,
    pub branch: Option<String>,
    /// Why the folder can't be used, if it can't.
    pub error: Option<String>,
}

impl InstallInfo {
    pub fn usable(&self) -> bool {
        self.error.is_none()
    }
}

/// Reads an install folder's `.build.info` and checks that its storage folders exist.
pub fn inspect(path: &Path) -> InstallInfo {
    let mut info = InstallInfo {
        path: path.display().to_string(),
        version: None,
        build_key: None,
        product: None,
        branch: None,
        error: None,
    };
    match casc::read_build_info(path) {
        Ok(b) => {
            info.version = Some(b.version).filter(|v| !v.is_empty());
            info.build_key = Some(b.build_key);
            info.product = Some(b.product).filter(|v| !v.is_empty());
            info.branch = Some(b.branch).filter(|v| !v.is_empty());
            if !path.join("Data").join("data").is_dir() {
                info.error = Some("no Data\\data folder".into());
            }
        }
        Err(casc::CascError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => {
            info.error = Some("no .build.info here (not a Diablo IV install folder)".into());
        }
        Err(e) => info.error = Some(e.to_string()),
    }
    info
}

fn candidates() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for var in ["ProgramFiles(x86)", "ProgramFiles", "ProgramW6432"] {
        if let Some(v) = std::env::var_os(var) {
            let p = PathBuf::from(v);
            if !roots.contains(&p) {
                roots.push(p);
            }
        }
    }
    if roots.is_empty() {
        roots.push(PathBuf::from(r"C:\Program Files (x86)"));
    }
    let mut out = Vec::new();
    for root in roots {
        for name in ["Diablo IV", "Diablo IV Public Test"] {
            out.push(root.join(name));
        }
    }
    out
}

/// Installs found in the usual folders (only folders that exist; unusable ones carry an error).
pub fn detect() -> Vec<InstallInfo> {
    candidates()
        .into_iter()
        .filter(|p| p.is_dir())
        .map(|p| inspect(&p))
        .collect()
}

/// The map settings kept in the app data folder.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MapSettings {
    /// Build id → install folder chosen for it.
    #[serde(default)]
    pub installs: BTreeMap<String, String>,
}

pub fn read_settings(home: &Path) -> Result<MapSettings> {
    let path = home.join(SETTINGS_FILE);
    if !path.is_file() {
        return Ok(MapSettings::default());
    }
    let text =
        std::fs::read_to_string(&path).with_context(|| format!("reading {}", path.display()))?;
    serde_json::from_str(&text).with_context(|| format!("reading {}", path.display()))
}

fn write_settings(home: &Path, settings: &MapSettings) -> Result<()> {
    std::fs::create_dir_all(home)?;
    let path = home.join(SETTINGS_FILE);
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(settings)?)?;
    std::fs::rename(&tmp, &path)?;
    Ok(())
}

/// Remembers `install` for `build_id`, or forgets the choice with `None` (auto-detect again).
pub fn set_install(home: &Path, build_id: &str, install: Option<&Path>) -> Result<()> {
    let mut s = read_settings(home)?;
    match install {
        Some(p) => {
            let info = inspect(p);
            if let Some(err) = info.error {
                anyhow::bail!("{}: {err}", p.display());
            }
            s.installs
                .insert(build_id.to_string(), p.display().to_string());
        }
        None => {
            s.installs.remove(build_id);
        }
    }
    write_settings(home, &s)
}

/// How a build's install was chosen.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Choice {
    /// Picked by the user in Settings.
    Chosen,
    /// Found automatically with the same version as the build.
    Matched,
    /// Found automatically, but its version differs from the build's (or the build has none).
    Other,
}

/// The install a build should use for the map.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildInstall {
    pub install: InstallInfo,
    pub choice: Choice,
    /// The install's version equals the build's.
    pub version_match: bool,
}

/// The user's choice for `build_id`, else a detected install with the build's version, else the first usable
/// detected install (flagged as a version mismatch).
pub fn install_for_build(
    home: Option<&Path>,
    build_id: &str,
    build_version: Option<&str>,
) -> Option<BuildInstall> {
    let same = |info: &InstallInfo| {
        build_version.is_some_and(|v| info.version.as_deref() == Some(v.trim()))
    };
    if let Some(home) = home
        && let Ok(s) = read_settings(home)
        && let Some(p) = s.installs.get(build_id)
    {
        let info = inspect(Path::new(p));
        return Some(BuildInstall {
            version_match: same(&info),
            install: info,
            choice: Choice::Chosen,
        });
    }
    pick(detect(), build_version)
}

fn pick(found: Vec<InstallInfo>, build_version: Option<&str>) -> Option<BuildInstall> {
    let usable: Vec<InstallInfo> = found.into_iter().filter(InstallInfo::usable).collect();
    let want = build_version.map(str::trim).filter(|v| !v.is_empty());
    if let Some(v) = want
        && let Some(info) = usable.iter().find(|i| i.version.as_deref() == Some(v))
    {
        return Some(BuildInstall {
            install: info.clone(),
            choice: Choice::Matched,
            version_match: true,
        });
    }
    usable.into_iter().next().map(|install| BuildInstall {
        install,
        choice: Choice::Other,
        version_match: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_install(dir: &Path, version: &str) {
        std::fs::create_dir_all(dir.join("Data").join("data")).unwrap();
        std::fs::write(
            dir.join(".build.info"),
            format!(
                "Branch!STRING:0|Active!DEC:1|Build Key!HEX:16|Version!STRING:0|Product!STRING:0\n\
                 us|1|0123456789abcdef0123456789abcdef|{version}|fenris\n"
            ),
        )
        .unwrap();
    }

    #[test]
    fn inspects_folders() {
        let dir = tempfile::tempdir().unwrap();
        let good = dir.path().join("live");
        fake_install(&good, "3.3.0.1");
        let info = inspect(&good);
        assert!(info.usable());
        assert_eq!(info.version.as_deref(), Some("3.3.0.1"));
        assert_eq!(info.product.as_deref(), Some("fenris"));
        let empty = dir.path().join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        assert!(inspect(&empty).error.unwrap().contains(".build.info"));
    }

    #[test]
    fn picks_by_version() {
        let mk = |p: &str, v: &str| InstallInfo {
            path: p.into(),
            version: Some(v.into()),
            build_key: None,
            product: None,
            branch: None,
            error: None,
        };
        let found = vec![mk("live", "3.3.0.2"), mk("ptr", "3.3.0.1")];
        let b = pick(found.clone(), Some("3.3.0.1")).unwrap();
        assert_eq!(b.install.path, "ptr");
        assert_eq!(b.choice, Choice::Matched);
        let b = pick(found, Some("9.9")).unwrap();
        assert_eq!(b.install.path, "live");
        assert!(!b.version_match);
        assert!(pick(Vec::new(), None).is_none());
    }

    #[test]
    fn remembers_choices() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let live = dir.path().join("live");
        fake_install(&live, "3.3.0.1");
        set_install(&home, "b1", Some(&live)).unwrap();
        let b = install_for_build(Some(&home), "b1", Some("3.3.0.1")).unwrap();
        assert_eq!(b.choice, Choice::Chosen);
        assert!(b.version_match);
        assert!(set_install(&home, "b1", Some(&dir.path().join("nope"))).is_err());
        set_install(&home, "b1", None).unwrap();
        assert!(read_settings(&home).unwrap().installs.is_empty());
    }
}
