//! Names for enum values the export leaves as plain numbers.
//!
//! Three sources, later ones winning:
//! 1. the seeds in `rules/enums.seed.toml`, inferred from how the data uses each value (with a confidence);
//! 2. the enum files d4data exports next to the JSON (`eActorType.json`, `eGizmoType.json`);
//! 3. the user's own names, kept in `enums.json` in the app data folder (edited in Settings).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use crate::source::Source as ExportSource;

const SEED: &str = include_str!("../../../rules/enums.seed.toml");
/// The user's names, in the app data folder.
pub const OVERRIDES_FILE: &str = "enums.json";
/// Enum files d4data writes next to `base/`, by the key they fill.
const EXPORT_FILES: &[(&str, &str)] = &[
    ("eActorType", "eActorType.json"),
    ("eGizmoType", "eGizmoType.json"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    /// Inferred (rules/enums.seed.toml).
    Seed,
    /// Named by an enum file in the export.
    Export,
    /// Named by the user.
    User,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnumName {
    pub name: String,
    /// high / medium / low for inferred names.
    pub confidence: Option<String>,
    pub note: Option<String>,
    pub source: Source,
}

impl EnumName {
    /// True when the name is a guess worth flagging with a "?" (inferred with less than high confidence).
    pub fn uncertain(&self) -> bool {
        self.source == Source::Seed && self.confidence.as_deref() != Some("high")
    }
}

#[derive(Deserialize)]
struct SeedEntry {
    name: String,
    confidence: Option<String>,
    note: Option<String>,
}

/// The user's names: key -> value (as text) -> entry.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Overrides(pub BTreeMap<String, BTreeMap<String, OverrideEntry>>);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OverrideEntry {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// One value as the editor shows it: the name in use and, when the user renamed it, what it replaced.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnumValue {
    pub value: i64,
    pub current: EnumName,
    /// The seed or export name underneath a user override.
    pub base: Option<EnumName>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnumGroup {
    pub key: String,
    pub values: Vec<EnumValue>,
}

#[derive(Debug, Default, Clone)]
pub struct EnumTable {
    map: BTreeMap<String, BTreeMap<i64, EnumName>>,
    /// Names before user overrides, for the editor.
    base: BTreeMap<String, BTreeMap<i64, EnumName>>,
}

impl EnumTable {
    /// The seeds alone.
    pub fn seed() -> EnumTable {
        let mut t = EnumTable::default();
        match toml::from_str::<BTreeMap<String, BTreeMap<String, SeedEntry>>>(SEED) {
            Ok(seed) => {
                for (key, values) in seed {
                    let entry = t.map.entry(key).or_default();
                    for (value, e) in values {
                        if let Ok(v) = value.parse::<i64>() {
                            entry.insert(
                                v,
                                EnumName {
                                    name: e.name,
                                    confidence: e.confidence,
                                    note: e.note,
                                    source: Source::Seed,
                                },
                            );
                        }
                    }
                }
            }
            Err(e) => log::error!("rules/enums.seed.toml can't be read: {e}"),
        }
        t
    }

    /// Seeds, then the export's enum files, then the user's names in `home`.
    pub fn load(home: Option<&Path>, export: Option<&ExportSource>) -> EnumTable {
        let mut t = EnumTable::seed();
        if let Some(src) = export {
            for (key, file) in EXPORT_FILES {
                match src.read_opt(file) {
                    Ok(Some(bytes)) => {
                        if let Err(e) = t.add_export_file(key, &bytes) {
                            log::warn!("{file} can't be read: {e:#}");
                        }
                    }
                    Ok(None) => {}
                    Err(e) => log::warn!("{file} can't be read: {e:#}"),
                }
            }
        }
        t.base = t.map.clone();
        if let Some(home) = home {
            match read_overrides(home) {
                Ok(ov) => t.apply_overrides(&ov),
                Err(e) => log::warn!("{OVERRIDES_FILE} can't be read: {e:#}"),
            }
        }
        t
    }

    /// An export enum file: `{"Name": value, …}`.
    fn add_export_file(&mut self, key: &str, bytes: &[u8]) -> Result<()> {
        let text = String::from_utf8_lossy(bytes);
        let names: BTreeMap<String, i64> =
            serde_json::from_str(text.trim_start_matches('\u{feff}'))?;
        let entry = self.map.entry(key.to_string()).or_default();
        for (name, value) in names {
            entry.insert(
                value,
                EnumName {
                    name,
                    confidence: None,
                    note: None,
                    source: Source::Export,
                },
            );
        }
        Ok(())
    }

    pub fn apply_overrides(&mut self, ov: &Overrides) {
        for (key, values) in &ov.0 {
            let entry = self.map.entry(key.clone()).or_default();
            for (value, e) in values {
                if let Ok(v) = value.parse::<i64>() {
                    entry.insert(
                        v,
                        EnumName {
                            name: e.name.clone(),
                            confidence: None,
                            note: e.note.clone(),
                            source: Source::User,
                        },
                    );
                }
            }
        }
    }

    /// True when `key` names an enum this table knows (even if `value` has no name).
    pub fn has(&self, key: &str) -> bool {
        self.map.contains_key(key)
    }

    /// The first key in `keys` that this table knows, with the name of `value` under it (if any).
    pub fn find<'a>(
        &'a self,
        keys: &[&'a str],
        value: i64,
    ) -> Option<(&'a str, Option<&'a EnumName>)> {
        keys.iter()
            .find_map(|k| self.map.get_key_value(*k))
            .map(|(k, m)| (k.as_str(), m.get(&value)))
    }

    pub fn get(&self, key: &str, value: i64) -> Option<&EnumName> {
        self.map.get(key).and_then(|m| m.get(&value))
    }

    /// Every enum with its values, for the editor.
    pub fn groups(&self) -> Vec<EnumGroup> {
        self.map
            .iter()
            .map(|(key, values)| EnumGroup {
                key: key.clone(),
                values: values
                    .iter()
                    .map(|(v, name)| EnumValue {
                        value: *v,
                        current: name.clone(),
                        base: (name.source == Source::User)
                            .then(|| self.base.get(key).and_then(|m| m.get(v)).cloned())
                            .flatten(),
                    })
                    .collect(),
            })
            .collect()
    }
}

fn overrides_path(home: &Path) -> PathBuf {
    home.join(OVERRIDES_FILE)
}

/// The user's names (empty when none were saved yet).
pub fn read_overrides(home: &Path) -> Result<Overrides> {
    let path = overrides_path(home);
    if !path.is_file() {
        return Ok(Overrides::default());
    }
    let text =
        std::fs::read_to_string(&path).with_context(|| format!("reading {}", path.display()))?;
    serde_json::from_str(&text).with_context(|| format!("reading {}", path.display()))
}

/// Names `value` of enum `key` (or, with `name` empty or None, drops the user's name so the seed shows
/// again). Writes `enums.json` in the app data folder.
pub fn set_override(
    home: &Path,
    key: &str,
    value: i64,
    name: Option<&str>,
    note: Option<&str>,
) -> Result<()> {
    let key = key.trim();
    anyhow::ensure!(!key.is_empty() && key.len() <= 120, "enum names need a key");
    let mut ov = read_overrides(home)?;
    let name = name.map(str::trim).filter(|n| !n.is_empty());
    match name {
        Some(name) => {
            anyhow::ensure!(name.chars().count() <= 200, "that name is too long");
            ov.0.entry(key.to_string()).or_default().insert(
                value.to_string(),
                OverrideEntry {
                    name: name.to_string(),
                    note: note
                        .map(str::trim)
                        .filter(|n| !n.is_empty())
                        .map(str::to_string),
                },
            );
        }
        None => {
            if let Some(values) = ov.0.get_mut(key) {
                values.remove(&value.to_string());
                if values.is_empty() {
                    ov.0.remove(key);
                }
            }
        }
    }
    std::fs::create_dir_all(home)?;
    let path = overrides_path(home);
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(&ov)?)?;
    std::fs::rename(&tmp, &path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_parses_and_marks_guesses() {
        let t = EnumTable::seed();
        let tier = t.get("eWorldTier", 13).unwrap();
        assert_eq!(tier.name, "Torment X");
        assert!(!tier.uncertain());
        let op = t.get("eComparisonOp", 1).unwrap();
        assert!(op.uncertain());
        assert_eq!(t.get("PlayerClass", 2).unwrap().name, "Barbarian");
        let (key, name) = t.find(&["QuestSubcondition.eState", "eState"], 3).unwrap();
        assert_eq!(key, "QuestSubcondition.eState");
        assert_eq!(name.unwrap().name, "completed");
        assert!(t.find(&["nope"], 1).is_none());
    }

    #[test]
    fn user_names_win_and_can_be_reset() {
        let dir = tempfile::tempdir().unwrap();
        set_override(
            dir.path(),
            "eWorldTier",
            14,
            Some("Torment XI (mine)"),
            None,
        )
        .unwrap();
        set_override(
            dir.path(),
            "eBrandNew",
            3,
            Some("Three"),
            Some("seen in __synthetic__ data"),
        )
        .unwrap();
        let t = EnumTable::load(Some(dir.path()), None);
        let got = t.get("eWorldTier", 14).unwrap();
        assert_eq!(
            (got.name.as_str(), got.source),
            ("Torment XI (mine)", Source::User)
        );
        assert_eq!(t.get("eBrandNew", 3).unwrap().name, "Three");
        let group = t
            .groups()
            .into_iter()
            .find(|g| g.key == "eWorldTier")
            .unwrap();
        let v = group.values.iter().find(|v| v.value == 14).unwrap();
        assert_eq!(v.base.as_ref().unwrap().name, "Torment XI");

        set_override(dir.path(), "eWorldTier", 14, None, None).unwrap();
        let t = EnumTable::load(Some(dir.path()), None);
        assert_eq!(t.get("eWorldTier", 14).unwrap().source, Source::Seed);
    }

    #[test]
    fn export_files_name_values() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("eGizmoType.json"),
            r#"{"Door": 0, "Portal": 2}"#,
        )
        .unwrap();
        let t = EnumTable::load(None, Some(&ExportSource::folder(dir.path())));
        let p = t.get("eGizmoType", 2).unwrap();
        assert_eq!((p.name.as_str(), p.source), ("Portal", Source::Export));
    }
}
