//! The field diff's noise rules: the built-in ones in [`fielddiff`] plus the user's changes, kept in
//! `noise-rules.json` in the app data folder (edited in Settings → Compare noise rules).
//!
//! The user can turn built-in rules off and add ignored keys and path rules of their own. Value rules (which
//! compare the old and new values) are code, so they can only be turned off. Every rule set has a [`key`]:
//! the plain rules version for the built-in set, the version plus a hash otherwise. Compare stores the key
//! with its field diffs and redoes them when it changes.
//!
//! [`key`]: NoiseRules::key

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

use crate::fielddiff::{IGNORED_KEYS, NOISE_PATHS, RULES_VERSION, VALUE_RULES, path_matches};
use crate::paths;

/// The user's changes, in the app data folder.
pub const FILE: &str = "noise-rules.json";
const MAX_LEN: usize = 200;

/// The user's changes to the built-in rules, as stored in [`FILE`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NoiseSettings {
    /// Built-in ignored keys turned off.
    pub keys_off: Vec<String>,
    /// Built-in path rules turned off, by pattern (two rules share the name "bounds").
    pub paths_off: Vec<String>,
    /// Built-in value rules turned off, by name.
    pub values_off: Vec<String>,
    /// Keys of the user's own to ignore everywhere.
    pub keys: Vec<String>,
    /// Path rules of the user's own.
    pub paths: Vec<UserPathRule>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserPathRule {
    pub name: String,
    pub pattern: String,
}

impl NoiseSettings {
    /// Trimmed, sorted and deduplicated, with switches for rules that don't exist dropped, so equal rule sets
    /// compare (and hash) equal.
    pub fn normalized(&self) -> NoiseSettings {
        fn clean(list: &[String], keep: impl Fn(&str) -> bool) -> Vec<String> {
            let mut out: Vec<String> = list
                .iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty() && keep(s))
                .collect();
            out.sort();
            out.dedup();
            out
        }
        let mut paths: Vec<UserPathRule> = self
            .paths
            .iter()
            .map(|r| UserPathRule {
                name: match r.name.trim() {
                    "" => "custom rule".to_string(),
                    name => name.to_string(),
                },
                pattern: r.pattern.trim().to_string(),
            })
            .filter(|r| !r.pattern.is_empty())
            .collect();
        paths.sort();
        paths.dedup();
        NoiseSettings {
            keys_off: clean(&self.keys_off, |k| IGNORED_KEYS.contains(&k)),
            paths_off: clean(&self.paths_off, |p| {
                NOISE_PATHS.iter().any(|r| r.pattern == p)
            }),
            values_off: clean(&self.values_off, |v| VALUE_RULES.iter().any(|r| r.0 == v)),
            keys: clean(&self.keys, |k| !IGNORED_KEYS.contains(&k)),
            paths,
        }
    }

    fn check(&self) -> Result<()> {
        let texts = self
            .keys
            .iter()
            .chain(self.paths.iter().flat_map(|r| [&r.name, &r.pattern]));
        for text in texts {
            if text.chars().count() > MAX_LEN {
                bail!(
                    "'{}…' is longer than {MAX_LEN} characters",
                    text.chars().take(40).collect::<String>()
                );
            }
            if text.chars().any(char::is_control) {
                bail!("rules can't contain line breaks or tabs");
            }
        }
        Ok(())
    }
}

/// The rules a field diff runs with.
#[derive(Debug, Clone)]
pub struct NoiseRules {
    ignored: HashSet<String>,
    /// (name, pattern)
    paths: Vec<(String, String)>,
    /// One switch per entry of [`VALUE_RULES`].
    values: Vec<bool>,
    key: String,
    settings: NoiseSettings,
}

impl Default for NoiseRules {
    fn default() -> Self {
        NoiseRules::from_settings(&NoiseSettings::default())
    }
}

impl NoiseRules {
    pub fn from_settings(settings: &NoiseSettings) -> NoiseRules {
        let s = settings.normalized();
        let ignored = IGNORED_KEYS
            .iter()
            .filter(|k| !s.keys_off.iter().any(|o| o == *k))
            .map(|k| k.to_string())
            .chain(s.keys.iter().cloned())
            .collect();
        let paths = NOISE_PATHS
            .iter()
            .filter(|r| !s.paths_off.iter().any(|o| o == r.pattern))
            .map(|r| (r.name.to_string(), r.pattern.to_string()))
            .chain(s.paths.iter().map(|r| (r.name.clone(), r.pattern.clone())))
            .collect();
        let values = VALUE_RULES
            .iter()
            .map(|(name, _)| !s.values_off.iter().any(|o| o == name))
            .collect();
        let key = if s == NoiseSettings::default() {
            RULES_VERSION.to_string()
        } else {
            let bytes = serde_json::to_vec(&s).unwrap_or_default();
            format!(
                "{RULES_VERSION}-{:016x}",
                xxhash_rust::xxh3::xxh3_64(&bytes)
            )
        };
        NoiseRules {
            ignored,
            paths,
            values,
            key,
            settings: s,
        }
    }

    /// Identifies this rule set: field diffs made with another key are redone.
    pub fn key(&self) -> &str {
        &self.key
    }

    /// The (normalized) user changes these rules were made from.
    pub fn settings(&self) -> &NoiseSettings {
        &self.settings
    }

    /// True when nothing differs from the built-in rules.
    pub fn is_default(&self) -> bool {
        self.settings == NoiseSettings::default()
    }

    pub fn is_ignored(&self, key: &str) -> bool {
        self.ignored.contains(key)
    }

    /// Whether the value rule at this index of [`VALUE_RULES`] is on.
    pub fn value_rule_on(&self, index: usize) -> bool {
        self.values.get(index).copied().unwrap_or(false)
    }

    /// The first path rule matching `path`, as its name.
    pub fn path_rule(&self, path: &str) -> Option<&str> {
        self.paths
            .iter()
            .find(|(_, pattern)| path_matches(pattern, path))
            .map(|(name, _)| name.as_str())
    }

    /// Why a row marked with `rule` at `path` is noise, for the noise report.
    pub fn reason(&self, rule: &str, path: &str) -> Option<String> {
        if let Some((_, why)) = VALUE_RULES.iter().find(|(n, _)| *n == rule) {
            return Some(why.to_string());
        }
        self.paths
            .iter()
            .find(|(name, pattern)| name == rule && path_matches(pattern, path))
            .map(|(_, pattern)| format!("the field path matches {pattern}"))
    }
}

/// A built-in rule as the editor lists it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltIn {
    pub name: String,
    /// The key, path pattern or rule name the switch is stored by.
    pub id: String,
    pub description: String,
}

/// Everything the Settings editor shows.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoiseView {
    pub keys: Vec<BuiltIn>,
    pub paths: Vec<BuiltIn>,
    pub values: Vec<BuiltIn>,
    pub settings: NoiseSettings,
    /// The rules key (`2` for the built-in set).
    pub key: String,
}

pub fn view(rules: &NoiseRules) -> NoiseView {
    NoiseView {
        keys: IGNORED_KEYS
            .iter()
            .map(|k| BuiltIn {
                name: k.to_string(),
                id: k.to_string(),
                description: String::new(),
            })
            .collect(),
        paths: NOISE_PATHS
            .iter()
            .map(|r| BuiltIn {
                name: r.name.to_string(),
                id: r.pattern.to_string(),
                description: format!("the field path matches {}", r.pattern),
            })
            .collect(),
        values: VALUE_RULES
            .iter()
            .map(|(name, why)| BuiltIn {
                name: name.to_string(),
                id: name.to_string(),
                description: why.to_string(),
            })
            .collect(),
        settings: rules.settings().clone(),
        key: rules.key().to_string(),
    }
}

fn file(home: &Path) -> PathBuf {
    home.join(FILE)
}

/// The user's changes (none when the file doesn't exist).
pub fn load(home: &Path) -> Result<NoiseSettings> {
    match std::fs::read(file(home)) {
        Ok(bytes) => {
            let s: NoiseSettings =
                serde_json::from_slice(&bytes).with_context(|| format!("reading {FILE}"))?;
            Ok(s.normalized())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(NoiseSettings::default()),
        Err(e) => Err(e).with_context(|| format!("reading {FILE}")),
    }
}

/// Saves the user's changes (deleting the file when there are none) and makes them the active rules.
pub fn save(home: &Path, settings: &NoiseSettings) -> Result<NoiseRules> {
    let s = settings.normalized();
    s.check()?;
    let path = file(home);
    if s == NoiseSettings::default() {
        match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => {}
        }
    } else {
        std::fs::create_dir_all(home)?;
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_string_pretty(&s)?)?;
        std::fs::rename(&tmp, &path)?;
    }
    let rules = NoiseRules::from_settings(&s);
    if Some(home) == paths::app_data_dir().as_deref() {
        let mut cache = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
        *cache = Some((stamp(&path), Arc::new(rules.clone())));
    }
    log::info!(target: "compare", "noise rules saved ({})", if rules.is_default() { "built-in" } else { "with your changes" });
    Ok(rules)
}

type Stamp = Option<(SystemTime, u64)>;

static ACTIVE: Mutex<Option<(Stamp, Arc<NoiseRules>)>> = Mutex::new(None);

fn stamp(path: &Path) -> Stamp {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

/// The rules in effect for the app data folder: re-read when the file changes, built-in when it can't be read.
pub fn active() -> Arc<NoiseRules> {
    let Some(home) = paths::app_data_dir() else {
        return Arc::new(NoiseRules::default());
    };
    let path = file(&home);
    let now = stamp(&path);
    let mut cache = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((seen, rules)) = cache.as_ref()
        && *seen == now
    {
        return rules.clone();
    }
    let rules = Arc::new(match load(&home) {
        Ok(s) => NoiseRules::from_settings(&s),
        Err(e) => {
            log::warn!(target: "compare", "{e:#}; using the built-in noise rules");
            NoiseRules::default()
        }
    });
    *cache = Some((now, rules.clone()));
    rules
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn built_in_set_keeps_the_plain_version() {
        let r = NoiseRules::default();
        assert_eq!(r.key(), RULES_VERSION.to_string());
        assert!(r.is_default());
        assert!(r.is_ignored("__typeHash__"));
        assert_eq!(r.path_rule(".a.compiled"), Some("compiled formula"));
        assert!(r.value_rule_on(0));
        // switches for rules that don't exist, and blanks, change nothing
        let noop = NoiseSettings {
            keys_off: vec!["noSuchKey".into()],
            keys: vec!["  ".into(), "dwType".into()],
            ..Default::default()
        };
        assert_eq!(NoiseRules::from_settings(&noop).key(), r.key());
    }

    #[test]
    fn user_changes_apply_and_change_the_key() {
        let s = NoiseSettings {
            keys_off: vec!["dwType".into()],
            paths_off: vec![".compiled$".into()],
            values_off: vec![VALUE_RULES[1].0.into()],
            keys: vec!["unk_synthetic".into()],
            paths: vec![UserPathRule {
                name: " ".into(),
                pattern: ".tSynthetic$".into(),
            }],
        };
        let r = NoiseRules::from_settings(&s);
        assert_ne!(r.key(), RULES_VERSION.to_string());
        assert!(!r.is_ignored("dwType"));
        assert!(r.is_ignored("unk_synthetic"));
        assert_eq!(r.path_rule(".a.compiled"), None);
        assert_eq!(r.path_rule(".x.tSynthetic"), Some("custom rule"));
        assert!(!r.value_rule_on(1));
        assert_eq!(
            r.reason("custom rule", ".x.tSynthetic").as_deref(),
            Some("the field path matches .tSynthetic$")
        );
        // the same set written another way has the same key
        let mut again = s.clone();
        again.keys.push("unk_synthetic ".into());
        assert_eq!(NoiseRules::from_settings(&again).key(), r.key());
    }

    #[test]
    fn save_and_load_round_trip() {
        let home = std::env::temp_dir().join(format!("hc-noise-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let s = NoiseSettings {
            keys: vec!["unk_synthetic".into()],
            ..Default::default()
        };
        let rules = save(&home, &s).unwrap();
        assert!(!rules.is_default());
        assert_eq!(load(&home).unwrap(), s.normalized());
        // saving no changes removes the file
        save(&home, &NoiseSettings::default()).unwrap();
        assert!(!file(&home).exists());
        assert_eq!(load(&home).unwrap(), NoiseSettings::default());
        let long = NoiseSettings {
            keys: vec!["x".repeat(MAX_LEN + 1)],
            ..Default::default()
        };
        assert!(save(&home, &long).is_err());
        let _ = std::fs::remove_dir_all(&home);
    }
}
