//! The new-version check: one GET of this repo's GitHub release list, at most once a day and only while the check is
//! on (Settings → Updates). Made with Windows' own `curl.exe`, so the app needs no HTTP library; nothing about the
//! user is sent. Clicking "Update available" opens the release page in the user's browser; the app never downloads
//! or installs anything itself.

use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use codex_core::paths;
use codex_core::update::{self, Release, UpdateState};
use serde::Serialize;

use super::{CmdResult, anyhow_err, blocking, err};

const DAY: u64 = 24 * 60 * 60;

fn home() -> CmdResult<PathBuf> {
    paths::app_data_dir().ok_or_else(|| "Can't find the app data folder.".to_owned())
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_secs()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    enabled: bool,
    current: &'static str,
    /// The newest release seen (from this check or the last one).
    latest: Option<Release>,
    /// `latest` is newer than the running version.
    newer: bool,
    checked_at: Option<u64>,
    /// Why this check failed (offline, rate limited…); the last result is still given.
    error: Option<String>,
}

fn status(state: &UpdateState, error: Option<String>) -> UpdateStatus {
    let current = env!("CARGO_PKG_VERSION");
    UpdateStatus {
        enabled: state.enabled,
        current,
        newer: state
            .latest
            .as_ref()
            .is_some_and(|r| update::is_newer(current, r)),
        latest: state.latest.clone(),
        checked_at: state.checked_at,
        error,
    }
}

/// Fetches the release list with System32's curl.exe (HTTPS only, 15 s at most, no window).
fn fetch() -> Result<Vec<u8>, String> {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let curl = PathBuf::from(root).join("System32").join("curl.exe");
    let mut cmd = std::process::Command::new(curl);
    cmd.args([
        "--silent",
        "--show-error",
        "--fail",
        "--location",
        "--proto",
        "=https",
        "--max-time",
        "15",
        "--header",
        "Accept: application/vnd.github+json",
        "--header",
        "User-Agent: HoradricCodex",
    ])
    .arg(update::releases_api_url());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd
        .output()
        .map_err(|e| format!("couldn't run curl.exe: {e}"))?;
    if !out.status.success() {
        let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if msg.is_empty() {
            "the release list couldn't be read".into()
        } else {
            msg
        });
    }
    Ok(out.stdout)
}

/// The update status. Checks GitHub when the check is on and the last check is a day old (or `force`, from
/// "Check now"); otherwise answers from the last result without any request.
#[tauri::command]
pub async fn update_check(force: bool) -> CmdResult<UpdateStatus> {
    blocking(move || {
        let home = home()?;
        let mut state = update::load(&home);
        let due = state.checked_at.is_none_or(|t| now().saturating_sub(t) >= DAY);
        if !(force || (state.enabled && due)) {
            return Ok(status(&state, None));
        }
        let error = match fetch().and_then(|b| update::newest_release(&b).map_err(|e| e.to_string())) {
            Ok(latest) => {
                log::info!(target: "update", "checked GitHub for new versions: {}", latest.as_ref().map_or("no releases", |r| r.tag.as_str()));
                state.latest = latest;
                state.checked_at = Some(now());
                update::save(&home, &state).map_err(anyhow_err)?;
                None
            }
            Err(e) => {
                log::info!(target: "update", "update check failed: {e}");
                Some(e)
            }
        };
        Ok(status(&state, error))
    })
    .await
}

/// Turns the daily check on or off.
#[tauri::command]
pub fn update_set_enabled(enabled: bool) -> CmdResult<UpdateStatus> {
    let home = home()?;
    let mut state = update::load(&home);
    state.enabled = enabled;
    update::save(&home, &state).map_err(anyhow_err)?;
    Ok(status(&state, None))
}

/// Opens a release's page on GitHub in the user's browser (the page address is built from the tag, not taken from
/// the response).
#[tauri::command]
pub fn update_open_release(tag: String) -> CmdResult<()> {
    let url = update::release_page(&tag).ok_or_else(|| format!("{tag:?} isn't a release tag"))?;
    open_in_browser(&url)
}

/// The community invite shown under Settings → About.
const COMMUNITY_URL: &str = "https://discord.gg/HQQ3QUyJHz";

/// Opens the community invite in the user's browser (a fixed address; the app itself makes no request).
#[tauri::command]
pub fn open_community() -> CmdResult<()> {
    open_in_browser(COMMUNITY_URL)
}

fn open_in_browser(url: &str) -> CmdResult<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("explorer.exe")
            .arg(url)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(err)?;
    }
    #[cfg(not(windows))]
    let _ = (url, err);
    Ok(())
}
