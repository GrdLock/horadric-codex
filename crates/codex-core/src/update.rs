//! New-version check: picks the newest GitHub release of this app that is newer than the running version. The
//! request itself is made by the app (one GET of the release list, at most once a day, and only while the user
//! leaves the check on); this module only reads the answer and keeps the last result in `<home>/update-check.json`.

use std::cmp::Ordering;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, anyhow};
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
    /// The installer (`…-setup.exe`) and its signature, when the release has both.
    #[serde(default)]
    pub installer: Option<Asset>,
    #[serde(default)]
    pub signature: Option<Asset>,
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
    crate::util::write_atomic(&home.join(FILE), &serde_json::to_vec_pretty(state)?)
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
    #[serde(default)]
    assets: Vec<GhAsset>,
}

#[derive(Deserialize)]
struct GhAsset {
    name: String,
    #[serde(default)]
    size: u64,
}

/// The newest published release in a GitHub release-list response (drafts and unparsable tags skipped).
pub fn newest_release(body: &[u8]) -> Result<Option<Release>> {
    let list: Vec<GhRelease> = serde_json::from_slice(body)?;
    let best = list
        .into_iter()
        .filter(|r| !r.draft && release_page(&r.tag_name).is_some())
        .filter_map(|r| Version::parse(&r.tag_name).map(|v| (v, r)))
        .max_by(|a, b| a.0.cmp(&b.0));
    Ok(best.map(|(_, r)| {
        let assets: Vec<Asset> = r
            .assets
            .into_iter()
            .map(|a| Asset {
                name: a.name,
                size: a.size,
            })
            .collect();
        let picked = pick_installer(&assets);
        Release {
            version: r.tag_name.trim_start_matches(['v', 'V']).to_string(),
            name: r
                .name
                .filter(|n| !n.trim().is_empty())
                .unwrap_or_else(|| r.tag_name.clone()),
            tag: r.tag_name,
            prerelease: r.prerelease,
            published_at: r.published_at,
            installer: picked.as_ref().map(|p| p.0.clone()),
            signature: picked.map(|p| p.1),
        }
    }))
}

/// Whether `release` is newer than the running `current` version.
pub fn is_newer(current: &str, release: &Release) -> bool {
    match (Version::parse(current), Version::parse(&release.tag)) {
        (Some(c), Some(r)) => r > c,
        _ => false,
    }
}

// ---------- in-app install ----------

/// The public half of the key release installers are signed with (`tauri signer`, minisign key 532C33D28374A4AF,
/// base64-wrapped as Tauri writes it). A release without a `.sig` next to its installer still opens the release page.
pub const UPDATE_PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDUzMkMzM0QyODM3NEE0QUYKUldTdnBIU0Qwak1zVTFXSHhxbVdjVFhyRFd0UmxzbnZxdVlCdlhGREtmRTNnUVdmTW9oZDNJem4K";

/// One file attached to a release.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub name: String,
    pub size: u64,
}

/// Asset names the app downloads: letters, digits, space, `.`, `_`, `-`, `+`, ending in `-setup.exe(.sig)`.
fn valid_asset_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '_' | '-' | '+'))
        && !name.contains("..")
}

/// The installer and its signature in a release's assets: `…-setup.exe` and `…-setup.exe.sig`.
fn pick_installer(assets: &[Asset]) -> Option<(Asset, Asset)> {
    let installer = assets.iter().find(|a| {
        valid_asset_name(&a.name) && a.name.to_ascii_lowercase().ends_with("-setup.exe")
    })?;
    let sig_name = format!("{}.sig", installer.name);
    let sig = assets.iter().find(|a| a.name == sig_name)?;
    Some((installer.clone(), sig.clone()))
}

/// The download address of a release file, built from the tag and name (never taken from the response), so only
/// this repo's release files are fetched.
pub fn asset_url(tag: &str, name: &str) -> Option<String> {
    release_page(tag)?;
    if !valid_asset_name(name) {
        return None;
    }
    Some(format!(
        "https://github.com/{REPO}/releases/download/{tag}/{}",
        name.replace(' ', "%20")
    ))
}

/// Standard base64 (with or without padding; whitespace ignored).
fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in text.bytes().filter(|c| !c.is_ascii_whitespace()) {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            _ => return None,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}

/// Checks a downloaded file against its `.sig` (Tauri's base64-wrapped minisign signature) and `public_key` (same
/// wrapping). Reads the file in pieces.
pub fn verify_file(public_key: &str, file: &Path, signature: &str) -> Result<()> {
    use std::io::Read;
    let text = |s: &str, what: &str| -> Result<String> {
        let bytes = base64_decode(s.trim()).with_context(|| format!("the {what} isn't base64"))?;
        String::from_utf8(bytes).with_context(|| format!("the {what} isn't text"))
    };
    let pk = minisign_verify::PublicKey::decode(&text(public_key, "public key")?)
        .map_err(|e| anyhow!("the public key can't be read: {e}"))?;
    let sig = minisign_verify::Signature::decode(&text(signature, "signature")?)
        .map_err(|e| anyhow!("the signature can't be read: {e}"))?;
    let mut stream = pk
        .verify_stream(&sig)
        .map_err(|e| anyhow!("the signature can't be checked: {e}"))?;
    let mut f = std::fs::File::open(file)?;
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        stream.update(&buf[..n]);
    }
    stream
        .finalize()
        .map_err(|_| anyhow!("the download doesn't match its signature"))
}

/// Where downloaded installers wait: `<home>/updates/<version>/`.
pub fn updates_dir(home: &Path) -> PathBuf {
    home.join("updates")
}

/// Deletes downloads for versions up to the running one (and anything that isn't a version folder).
pub fn clean_updates(home: &Path, current: &str) {
    let Some(current) = Version::parse(current) else {
        return;
    };
    let Ok(entries) = std::fs::read_dir(updates_dir(home)) else {
        return;
    };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let keep = Version::parse(&name).is_some_and(|v| v > current) && e.path().is_dir();
        if !keep {
            let _ = if e.path().is_dir() {
                std::fs::remove_dir_all(e.path())
            } else {
                std::fs::remove_file(e.path())
            };
        }
    }
}

/// The installed app has NSIS's `uninstall.exe` next to it; a portable copy doesn't, and can't update itself.
pub fn is_portable(exe_dir: &Path) -> bool {
    !exe_dir.join("uninstall.exe").is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_release_key_can_be_read() {
        let text = String::from_utf8(base64_decode(UPDATE_PUBLIC_KEY).unwrap()).unwrap();
        assert!(
            text.starts_with(
                "untrusted comment: minisign public key: 532C33D28374A4AF
"
            ),
            "{text}"
        );
        minisign_verify::PublicKey::decode(&text).expect("a minisign public key");
    }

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

    // A throwaway key made with `tauri signer generate` for these tests only (not the release key), and its
    // signature over TEST_PAYLOAD.
    const TEST_PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IERCRkY3ODJDRThENkUxREYKUldUZjRkYm9MSGovMjNZUktMN3g0cVlGY2lwMUV2V29CYjdGcmJ5WGVuU3ZTTURIakczV3hDV3EK";
    const TEST_SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUZjRkYm9MSGovMjYyK2sybU55R3lueE5sUWJteFd2cXRHMk1USHBxUGRrWVJ4UEZjT004dUEwQTJMSDJhSit5cFNHNlBOczNVZTFTRFpBd1ZDT0ZtNEY2QTZRRDk4alFrPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2Mzc3NTM4CWZpbGU6cGF5bG9hZC5iaW4KeHZMWEZmRWZJZUZTYlFUeStRZUJtWFVrcFBiKytERlVtTVZCcTg2RExRZ1drNFVhNUNobUpUdXFwbnJwMGNCRTFOZFVtZlk3R1Q1b2s0REVBRkZRQVE9PQo=";
    const TEST_PAYLOAD: &[u8] = b"__synthetic__ installer bytes for the signature test\n";

    #[test]
    fn checks_downloads_against_their_signature() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("setup.exe");
        std::fs::write(&file, TEST_PAYLOAD).unwrap();
        verify_file(TEST_PUBLIC_KEY, &file, TEST_SIGNATURE).unwrap();

        // one byte changed
        let mut bad = TEST_PAYLOAD.to_vec();
        bad[0] ^= 1;
        std::fs::write(&file, &bad).unwrap();
        assert!(verify_file(TEST_PUBLIC_KEY, &file, TEST_SIGNATURE).is_err());
        // garbage signature or key
        std::fs::write(&file, TEST_PAYLOAD).unwrap();
        assert!(verify_file(TEST_PUBLIC_KEY, &file, "not base64!").is_err());
        assert!(verify_file("", &file, TEST_SIGNATURE).is_err());
        assert_eq!(base64_decode("aGk=").unwrap(), b"hi");
        assert_eq!(base64_decode("aGk").unwrap(), b"hi");
    }

    #[test]
    fn finds_the_installer_and_builds_its_address() {
        let body = br#"[{"tag_name": "v0.2.0", "prerelease": false, "assets": [
            {"name": "Horadric Codex_0.2.0_x64-portable.zip", "size": 10},
            {"name": "Horadric Codex_0.2.0_x64-setup.exe", "size": 2000},
            {"name": "Horadric Codex_0.2.0_x64-setup.exe.sig", "size": 400}
        ]}, {"tag_name": "v0.1.0", "assets": [{"name": "x-setup.exe", "size": 1}]}]"#;
        let r = newest_release(body).unwrap().unwrap();
        let installer = r.installer.clone().unwrap();
        assert_eq!(installer.name, "Horadric Codex_0.2.0_x64-setup.exe");
        assert_eq!(installer.size, 2000);
        assert_eq!(
            r.signature.unwrap().name,
            "Horadric Codex_0.2.0_x64-setup.exe.sig"
        );
        assert_eq!(
            asset_url(&r.tag, &installer.name).as_deref(),
            Some(
                "https://github.com/GrdLock/horadric-codex/releases/download/v0.2.0/Horadric%20Codex_0.2.0_x64-setup.exe"
            )
        );
        // no signature, no installer
        let unsigned =
            br#"[{"tag_name": "v0.2.0", "assets": [{"name": "a-setup.exe", "size": 1}]}]"#;
        assert_eq!(newest_release(unsigned).unwrap().unwrap().installer, None);
        // odd names and tags are refused
        assert_eq!(asset_url("v0.2.0", "../evil-setup.exe"), None);
        assert_eq!(asset_url("v0.2.0", "a/b-setup.exe"), None);
        assert_eq!(asset_url("../x", "a-setup.exe"), None);
        // an older saved state (without assets) still reads
        let old: Release = serde_json::from_str(
            r#"{"tag":"v1","version":"1","name":"v1","prerelease":false,"publishedAt":null}"#,
        )
        .unwrap();
        assert_eq!(old.installer, None);
    }

    #[test]
    fn keeps_only_downloads_for_newer_versions() {
        let dir = tempfile::tempdir().unwrap();
        let up = updates_dir(dir.path());
        for v in ["0.1.0-beta.2", "0.1.0-beta.3", "0.2.0", "junk"] {
            std::fs::create_dir_all(up.join(v)).unwrap();
        }
        std::fs::write(up.join("stray.tmp"), b"x").unwrap();
        clean_updates(dir.path(), "0.1.0-beta.3");
        let mut left: Vec<_> = std::fs::read_dir(&up)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        assert_eq!(left, ["0.2.0"]);
        assert!(is_portable(dir.path()));
        std::fs::write(dir.path().join("uninstall.exe"), b"").unwrap();
        assert!(!is_portable(dir.path()));
    }
}
