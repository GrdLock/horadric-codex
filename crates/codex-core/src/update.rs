//! New-version check: picks the newest GitHub release of this app that is newer than the running version. The
//! request itself is made by the app (one GET of the release list, at most once a day, and only while the user
//! leaves the check on); this module only reads the answer and keeps the last result in `<home>/update-check.json`.

use std::cmp::Ordering;
use std::path::Path;

use anyhow::Result;
use serde::{Deserialize, Serialize};

/// The repository releases are published from.
pub const REPO: &str = "GrdLock/horadric-codex";

/// The GitHub API address of the release list (newest first, pre-releases included).
pub fn releases_api_url() -> String {
    format!("https://api.github.com/repos/{REPO}/releases?per_page=20")
}

/// The release page of a tag. Built here, never taken from the response, so only this repo's pages are opened.
pub fn release_page(tag: &str) -> Option<String> {
    let ok = !tag.is_empty()
        && tag.len() <= 64
        && tag
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+'));
    ok.then(|| format!("https://github.com/{REPO}/releases/tag/{tag}"))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    pub tag: String,
    pub version: String,
    pub name: String,
    pub prerelease: bool,
    pub published_at: Option<String>,
}

/// What the app remembers: whether to check, when it last did, and what it found.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateState {
    pub enabled: bool,
    /// Seconds since 1970 of the last successful check.
    pub checked_at: Option<u64>,
    /// The newest release seen, newer or not.
    pub latest: Option<Release>,
}

impl Default for UpdateState {
    fn default() -> Self {
        UpdateState {
            enabled: true,
            checked_at: None,
            latest: None,
        }
    }
}

const FILE: &str = "update-check.json";

pub fn load(home: &Path) -> UpdateState {
    std::fs::read(home.join(FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save(home: &Path, state: &UpdateState) -> Result<()> {
    std::fs::create_dir_all(home)?;
    std::fs::write(home.join(FILE), serde_json::to_vec_pretty(state)?)?;
    Ok(())
}

/// A version as major.minor.patch plus optional pre-release identifiers ("v0.2.0-beta.1").
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version {
    core: [u64; 3],
    pre: Vec<String>,
}

impl Version {
    pub fn parse(s: &str) -> Option<Version> {
        let s = s.trim().trim_start_matches(['v', 'V']);
        let s = s.split('+').next()?;
        let (core, pre) = match s.split_once('-') {
            Some((c, p)) => (c, p.split('.').map(str::to_string).collect()),
            None => (s, Vec::new()),
        };
        let mut parts = core.split('.').map(|p| p.parse::<u64>().ok());
        let v = [parts.next()??, parts.next()??, parts.next()??];
        if parts.next().is_some() {
            return None;
        }
        Some(Version { core: v, pre })
    }
}

impl Ord for Version {
    /// Semantic-versioning order: a pre-release sorts before its release; identifiers compare numerically when
    /// both are numbers, numbers before words, and a shorter list first when one is a prefix of the other.
    fn cmp(&self, other: &Self) -> Ordering {
        self.core.cmp(&other.core).then_with(|| {
            match (self.pre.is_empty(), other.pre.is_empty()) {
                (true, true) => return Ordering::Equal,
                (true, false) => return Ordering::Greater,
                (false, true) => return Ordering::Less,
                _ => {}
            }
            for (a, b) in self.pre.iter().zip(&other.pre) {
                let o = match (a.parse::<u64>(), b.parse::<u64>()) {
                    (Ok(x), Ok(y)) => x.cmp(&y),
                    (Ok(_), Err(_)) => Ordering::Less,
                    (Err(_), Ok(_)) => Ordering::Greater,
                    _ => a.cmp(b),
                };
                if o != Ordering::Equal {
                    return o;
                }
            }
            self.pre.len().cmp(&other.pre.len())
        })
    }
}

impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Deserialize)]
struct GhRelease {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    published_at: Option<String>,
}

/// The newest published release in a GitHub release-list response (drafts and unparsable tags skipped).
pub fn newest_release(body: &[u8]) -> Result<Option<Release>> {
    let list: Vec<GhRelease> = serde_json::from_slice(body)?;
    let best = list
        .into_iter()
        .filter(|r| !r.draft && release_page(&r.tag_name).is_some())
        .filter_map(|r| Version::parse(&r.tag_name).map(|v| (v, r)))
        .max_by(|a, b| a.0.cmp(&b.0));
    Ok(best.map(|(_, r)| Release {
        version: r.tag_name.trim_start_matches(['v', 'V']).to_string(),
        name: r
            .name
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| r.tag_name.clone()),
        tag: r.tag_name,
        prerelease: r.prerelease,
        published_at: r.published_at,
    }))
}

/// Whether `release` is newer than the running `current` version.
pub fn is_newer(current: &str, release: &Release) -> bool {
    match (Version::parse(current), Version::parse(&release.tag)) {
        (Some(c), Some(r)) => r > c,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(s: &str) -> Version {
        Version::parse(s).unwrap()
    }

    #[test]
    fn orders_versions_like_semver() {
        assert!(v("0.1.0-beta.1") < v("0.1.0"));
        assert!(v("0.1.0-beta.1") < v("0.1.0-beta.2"));
        assert!(v("0.1.0-beta.2") < v("0.1.0-beta.10"));
        assert!(v("0.1.0-alpha") < v("0.1.0-beta"));
        assert!(v("0.1.0-beta") < v("0.1.0-beta.1"));
        assert!(v("0.1.0-1") < v("0.1.0-beta"));
        assert!(v("v0.1.0") < v("0.2.0-beta.1"));
        assert_eq!(v("v1.2.3+build.5"), v("1.2.3"));
        assert!(Version::parse("1.2").is_none());
        assert!(Version::parse("latest").is_none());
    }

    #[test]
    fn picks_the_newest_published_release() {
        let body = br#"[
            {"tag_name": "v0.3.0", "draft": true, "prerelease": false},
            {"tag_name": "v0.2.0-beta.1", "name": "Beta 1", "prerelease": true, "published_at": "2026-12-10T00:00:00Z"},
            {"tag_name": "v0.1.0", "name": "", "prerelease": false},
            {"tag_name": "nightly build", "prerelease": true}
        ]"#;
        let r = newest_release(body).unwrap().unwrap();
        assert_eq!(r.tag, "v0.2.0-beta.1");
        assert_eq!(r.version, "0.2.0-beta.1");
        assert_eq!(r.name, "Beta 1");
        assert!(r.prerelease);
        assert!(is_newer("0.1.0", &r));
        assert!(!is_newer("0.2.0-beta.1", &r));
        assert!(!is_newer("0.2.0", &r));
        assert_eq!(newest_release(b"[]").unwrap(), None);
        assert!(newest_release(b"{\"message\": \"rate limited\"}").is_err());
    }

    #[test]
    fn opens_only_this_repos_release_pages() {
        assert_eq!(
            release_page("v0.1.0-beta.1").as_deref(),
            Some("https://github.com/GrdLock/horadric-codex/releases/tag/v0.1.0-beta.1")
        );
        assert_eq!(release_page("v1 & calc"), None);
        assert_eq!(release_page("../x"), None);
        assert_eq!(release_page(""), None);
    }

    #[test]
    fn remembers_the_last_check() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path()), UpdateState::default());
        let s = UpdateState {
            enabled: false,
            checked_at: Some(5),
            latest: None,
        };
        save(dir.path(), &s).unwrap();
        assert_eq!(load(dir.path()), s);
    }
}
