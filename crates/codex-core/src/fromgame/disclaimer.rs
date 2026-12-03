//! The disclaimer the user accepts before building JSON from their install (wording approved by the owner). The app
//! shows the same text from `app/ui/src/fromgame/disclaimer.ts`; the CLI prints `TEXT`. Acceptances are kept in
//! `<home>/disclaimers.json` with the version of the text, so a changed text is shown again.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

/// Bump together with `DISCLAIMER_VERSION` in disclaimer.ts whenever the wording changes (a test checks they match).
pub const VERSION: u32 = 1;

/// Blizzard's End User License Agreement (short alias blizzard.com/EULA).
pub const EULA_URL: &str = "https://www.blizzard.com/legal/2c72a35c-bf1b-4ae6-99ec-80624e1b429c";

const ID: &str = "fromgame";

/// The disclaimer as plain text, for the command line.
pub const TEXT: &str = "Before you build JSON from your install

Extracting and decoding data from your own game files sits in a legal gray area. To date, Blizzard has not appeared to object to this kind of data mining, but you proceed at your own risk.

  - Keep Diablo IV closed while extraction runs.
  - We recommend using the community d4data repository instead (Get d4data); it doesn’t touch your install.
  - All game data is the property of Blizzard Entertainment. Review Blizzard’s End User License Agreement before you continue:
    https://www.blizzard.com/legal/2c72a35c-bf1b-4ae6-99ec-80624e1b429c
";

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Acceptance {
    version: u32,
    /// Unix seconds.
    accepted_at: u64,
}

fn path(home: &Path) -> PathBuf {
    home.join("disclaimers.json")
}

fn read(home: &Path) -> BTreeMap<String, Acceptance> {
    std::fs::read(path(home))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// The version of the text the user accepted, if any.
pub fn accepted(home: &Path) -> Option<u32> {
    read(home).get(ID).map(|a| a.version)
}

/// Records that the user accepted this version of the text.
pub fn accept(home: &Path, version: u32) -> Result<()> {
    let mut all = read(home);
    all.insert(
        ID.to_owned(),
        Acceptance {
            version,
            accepted_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0),
        },
    );
    std::fs::create_dir_all(home).with_context(|| format!("creating {}", home.display()))?;
    std::fs::write(path(home), serde_json::to_vec_pretty(&all)?)
        .with_context(|| format!("writing {}", path(home).display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The quoted string that follows `key:` in disclaimer.ts (its strings use ASCII quotes, ’ inside).
    fn ts_string(ts: &str, key: &str) -> String {
        let rest = &ts[ts.find(&format!("{key}:")).expect(key)..];
        let start = rest.find('\'').expect("opening quote") + 1;
        let len = rest[start..].find('\'').expect("closing quote");
        rest[start..start + len].to_owned()
    }

    #[test]
    fn matches_the_app_text() {
        let ts = std::fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../app/ui/src/fromgame/disclaimer.ts"),
        )
        .unwrap();
        assert!(
            ts.contains(&format!("export const DISCLAIMER_VERSION = {VERSION};")),
            "bump VERSION together with DISCLAIMER_VERSION"
        );
        assert!(ts.contains(&format!("'{EULA_URL}'")));
        for key in ["title", "intro", "keepClosed"] {
            let s = ts_string(&ts, key);
            assert!(TEXT.contains(&s), "{key} differs from disclaimer.ts: {s}");
        }
    }

    #[test]
    fn acceptance_round_trip() {
        let dir = std::env::temp_dir().join(format!("hc-disclaimer-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(accepted(&dir), None);
        accept(&dir, VERSION).unwrap();
        assert_eq!(accepted(&dir), Some(VERSION));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
