//! Updates: one GET of this repo's GitHub release list, at most once a day and only while the check is on
//! (Settings → Updates). Made with Windows' own `curl.exe`, so the app needs no HTTP library; nothing about the user
//! is sent. When the user clicks to install, the release's installer and its signature are downloaded the same way
//! into the app data folder, the signature is checked against the key built into the app, and the installer runs.
//! Nothing is downloaded or installed in the background. A portable copy (or a release without a signed installer)
//! opens the release page instead.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use codex_core::paths;
use codex_core::update::{self, Release, UpdateState};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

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
    /// The newer version can be downloaded and installed from the app.
    installable: bool,
    /// This copy is the portable zip (it can't update itself).
    portable: bool,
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
        installable: installable(state.latest.as_ref()),
        portable: portable(),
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
        update::clean_updates(&home, env!("CARGO_PKG_VERSION"));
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

// ---------- download and install (only when the user clicks) ----------

pub const DOWNLOAD_EVENT: &str = "update-download";

/// The download that runs or is ready to install.
#[derive(Default)]
pub struct UpdateDownload {
    cancel: Mutex<Option<Arc<AtomicBool>>>,
    /// A verified installer: (version, path).
    ready: Mutex<Option<(String, PathBuf)>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    received: u64,
    total: u64,
}

/// The release key, or (debug builds only) `HORADRIC_CODEX_UPDATE_PUBKEY` for testing with a throwaway key.
fn public_key() -> String {
    #[cfg(debug_assertions)]
    if let Ok(k) = std::env::var("HORADRIC_CODEX_UPDATE_PUBKEY") {
        return k;
    }
    update::UPDATE_PUBLIC_KEY.to_owned()
}

/// Release file address; debug builds can point it at a local folder (`HORADRIC_CODEX_UPDATE_BASE`, a `file:///`
/// URL) to try the whole flow without GitHub.
fn download_url(tag: &str, name: &str) -> Option<String> {
    #[cfg(debug_assertions)]
    if let Ok(base) = std::env::var("HORADRIC_CODEX_UPDATE_BASE") {
        update::asset_url(tag, name)?;
        return Some(format!(
            "{}/{}",
            base.trim_end_matches('/'),
            name.replace(' ', "%20")
        ));
    }
    update::asset_url(tag, name)
}

fn exe_dir() -> Option<PathBuf> {
    std::env::current_exe().ok()?.parent().map(PathBuf::from)
}

fn portable() -> bool {
    exe_dir().is_none_or(|d| update::is_portable(&d))
}

/// Whether "Update available" can install in the app: a signed installer in the release, a release key, an
/// installed (not portable) copy.
fn installable(release: Option<&Release>) -> bool {
    release.is_some_and(|r| r.installer.is_some() && r.signature.is_some())
        && !public_key().is_empty()
        && !portable()
}

/// Downloads `url` to `out` with System32's curl.exe (HTTPS only, redirects allowed, no window), reporting the
/// size on disk; ends the download when `cancel` is set.
fn curl_download(
    url: &str,
    out: &Path,
    cancel: &AtomicBool,
    on_size: &mut dyn FnMut(u64),
) -> Result<(), String> {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let curl = PathBuf::from(root).join("System32").join("curl.exe");
    let protocols = if cfg!(debug_assertions) && url.starts_with("file:") {
        "=file"
    } else {
        "=https"
    };
    let mut cmd = std::process::Command::new(curl);
    cmd.args([
        "--silent",
        "--show-error",
        "--fail",
        "--location",
        "--max-redirs",
        "5",
        "--proto",
        protocols,
        "--proto-redir",
        "=https",
        "--connect-timeout",
        "20",
        "--max-time",
        "1800",
        "--header",
        "User-Agent: HoradricCodex",
        "--output",
    ])
    .arg(out)
    .arg(url)
    .stdin(std::process::Stdio::null())
    .stdout(std::process::Stdio::null())
    .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("couldn't run curl.exe: {e}"))?;
    let size = |p: &Path| std::fs::metadata(p).map_or(0, |m| m.len());
    loop {
        if cancel.load(Ordering::Relaxed) {
            codex_core::d4data::kill_tree(&mut child);
            return Err("cancelled".into());
        }
        if let Some(status) = child.try_wait().map_err(err)? {
            on_size(size(out));
            if status.success() {
                return Ok(());
            }
            let mut msg = String::new();
            if let Some(mut e) = child.stderr.take() {
                use std::io::Read;
                let _ = e.read_to_string(&mut msg);
            }
            let msg = msg.trim();
            return Err(if msg.is_empty() {
                "the download failed".into()
            } else {
                msg.to_owned()
            });
        }
        on_size(size(out));
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// Downloads the newer release's installer and its signature into `<home>/updates/<version>/` and checks the
/// signature. Returns the installer's path. Reuses a download that is already there and checks out.
#[tauri::command]
pub async fn update_download(app: AppHandle) -> CmdResult<String> {
    blocking(move || {
        let home = home()?;
        let state = update::load(&home);
        let release = state
            .latest
            .filter(|r| update::is_newer(env!("CARGO_PKG_VERSION"), r))
            .ok_or("There is no newer version to download.")?;
        let (Some(installer), Some(signature)) =
            (release.installer.clone(), release.signature.clone())
        else {
            return Err(
                "This release has no signed installer; open its release page instead.".into(),
            );
        };
        if !installable(Some(&release)) {
            return Err(
                "This copy can't install updates itself; open the release page instead.".into(),
            );
        }
        let bad_name = || "unexpected file name in the release".to_owned();
        let installer_url = download_url(&release.tag, &installer.name).ok_or_else(bad_name)?;
        let signature_url = download_url(&release.tag, &signature.name).ok_or_else(bad_name)?;
        let dir = update::updates_dir(&home).join(&release.version);
        std::fs::create_dir_all(&dir).map_err(err)?;
        let target = dir.join(&installer.name);
        let sig_path = dir.join(&signature.name);
        let key = public_key();

        let downloads = app.state::<UpdateDownload>();
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut slot = downloads.cancel.lock().map_err(err)?;
            if slot.is_some() {
                return Err("The update is already downloading.".into());
            }
            *slot = Some(cancel.clone());
        }
        let guard = crate::jobslot::Guard::new(|_| {
            crate::jobslot::clear(&downloads.cancel, |slot| *slot = None);
        });
        let result = (|| -> CmdResult<()> {
            let checks_out = |path: &Path| -> bool {
                std::fs::metadata(path).is_ok_and(|m| m.len() == installer.size)
                    && std::fs::read_to_string(&sig_path)
                        .is_ok_and(|s| update::verify_file(&key, path, &s).is_ok())
            };
            if checks_out(&target) {
                return Ok(());
            }
            log::info!(
                target: "update",
                "downloading {} ({} MB)",
                installer.name,
                installer.size / 1_000_000
            );
            curl_download(&signature_url, &sig_path, &cancel, &mut |_| {})?;
            let part = dir.join(format!("{}.part", installer.name));
            let total = installer.size;
            let mut last = std::time::Instant::now() - Duration::from_secs(1);
            let downloaded = curl_download(&installer_url, &part, &cancel, &mut |received| {
                if last.elapsed() >= Duration::from_millis(150) {
                    last = std::time::Instant::now();
                    let _ = app.emit(DOWNLOAD_EVENT, DownloadProgress { received, total });
                }
            });
            if let Err(e) = downloaded {
                let _ = std::fs::remove_file(&part);
                return Err(e);
            }
            let size = std::fs::metadata(&part).map_or(0, |m| m.len());
            if size != installer.size {
                let _ = std::fs::remove_file(&part);
                return Err(format!(
                    "the download is {size} bytes, the release says {}",
                    installer.size
                ));
            }
            let sig = std::fs::read_to_string(&sig_path).map_err(err)?;
            if let Err(e) = update::verify_file(&key, &part, &sig) {
                let _ = std::fs::remove_file(&part);
                log::warn!(target: "update", "rejected the download: {e}");
                return Err(format!("The download was rejected: {e}."));
            }
            std::fs::rename(&part, &target).map_err(err)?;
            let _ = app.emit(
                DOWNLOAD_EVENT,
                DownloadProgress {
                    received: total,
                    total,
                },
            );
            log::info!(target: "update", "downloaded and checked {}", installer.name);
            Ok(())
        })();
        drop(guard);
        result?;
        *downloads.ready.lock().map_err(err)? = Some((release.version.clone(), target.clone()));
        Ok(target.display().to_string())
    })
    .await
}

/// Stops a running download.
#[tauri::command]
pub fn update_cancel_download(downloads: State<UpdateDownload>) -> CmdResult<()> {
    if let Some(c) = downloads.cancel.lock().map_err(err)?.as_ref() {
        c.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Installs the downloaded update: checks its signature again, stops running jobs, starts the installer (passive;
/// it starts the app again when done) and exits.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> CmdResult<()> {
    let handle = app.clone();
    blocking(move || {
        let (version, path) = handle
            .state::<UpdateDownload>()
            .ready
            .lock()
            .map_err(err)?
            .clone()
            .ok_or("Download the update first.")?;
        let sig_path = PathBuf::from(format!("{}.sig", path.display()));
        let sig = std::fs::read_to_string(&sig_path).map_err(err)?;
        update::verify_file(&public_key(), &path, &sig)
            .map_err(|e| format!("The download no longer checks out: {e}."))?;
        crate::quit::begin_quit();
        crate::quit::stop_all(&handle);
        log::info!(target: "update", "installing {version}");
        std::process::Command::new(&path)
            .args(["/P", "/R", "/UPDATE"])
            .spawn()
            .map_err(|e| format!("couldn't start the installer: {e}"))?;
        Ok(())
    })
    .await?;
    app.exit(0);
    Ok(())
}
