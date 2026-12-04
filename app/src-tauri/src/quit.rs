//! Closing the app while work runs: the window's close is held back while an index, snapshot, compare, d4data or
//! extraction job runs, and the page asks "Stop it and quit?". Stopping cancels every job, waits a bounded time for
//! them to clean up (a cancelled clone removes its partial folder), then exits. The updater uses the same stop.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::{CmdResult, CompareJobs, Jobs, SnapJobs, fromgame, getdata};

pub const CLOSE_EVENT: &str = "close-requested";
/// Longest wait for cancelled jobs to finish before exiting anyway.
const STOP_WAIT: Duration = Duration::from_secs(15);

/// Set once the user chose to quit, so the next close goes through.
static QUITTING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningJob {
    /// index, snapshot, compare, clone, update or extract
    pub kind: String,
    /// The build id, compare pair or folder it works on.
    pub what: String,
}

pub fn running_jobs(app: &AppHandle) -> Vec<RunningJob> {
    let mut out = Vec::new();
    let job = |kind: &str, what: String| RunningJob {
        kind: kind.to_owned(),
        what,
    };
    if let Ok(map) = app.state::<Jobs>().inner.lock() {
        out.extend(map.keys().map(|id| job("index", id.clone())));
    }
    if let Ok(map) = app.state::<SnapJobs>().inner.lock() {
        out.extend(map.keys().map(|id| job("snapshot", id.clone())));
    }
    if let Ok(map) = app.state::<CompareJobs>().inner.lock() {
        out.extend(
            map.values()
                .map(|j| job("compare", format!("{} → {}", j.a, j.b))),
        );
    }
    if let Some((kind, folder)) = app.state::<getdata::GitJob>().running() {
        out.push(job(kind, folder));
    }
    if let Some(folder) = app.state::<fromgame::ExtractJob>().running() {
        out.push(job("extract", folder));
    }
    out
}

/// Cancels every job and waits up to [`STOP_WAIT`] for them to end. True when none is left.
pub fn stop_all(app: &AppHandle) -> bool {
    if let Ok(map) = app.state::<Jobs>().inner.lock() {
        map.values()
            .for_each(|j| j.cancel.store(true, Ordering::Relaxed));
    }
    if let Ok(map) = app.state::<SnapJobs>().inner.lock() {
        map.values()
            .for_each(|j| j.cancel.store(true, Ordering::Relaxed));
    }
    if let Ok(map) = app.state::<CompareJobs>().inner.lock() {
        map.values()
            .for_each(|j| j.cancel.store(true, Ordering::Relaxed));
    }
    app.state::<getdata::GitJob>().cancel();
    app.state::<fromgame::ExtractJob>().cancel();
    let deadline = Instant::now() + STOP_WAIT;
    loop {
        let left = running_jobs(app);
        if left.is_empty() {
            return true;
        }
        if Instant::now() >= deadline {
            log::warn!("quitting with {} job(s) still stopping", left.len());
            return false;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// For the window's close button: true when the close may go ahead; otherwise the page is asked to confirm.
pub fn allow_close(app: &AppHandle) -> bool {
    if QUITTING.load(Ordering::Relaxed) {
        return true;
    }
    let jobs = running_jobs(app);
    if jobs.is_empty() {
        return true;
    }
    let _ = app.emit(CLOSE_EVENT, jobs);
    false
}

/// Lets the next window close go through (quitting on purpose).
pub fn begin_quit() {
    QUITTING.store(true, Ordering::Relaxed);
}

#[tauri::command]
pub fn jobs_running(app: AppHandle) -> Vec<RunningJob> {
    running_jobs(&app)
}

/// Stops every job (bounded wait), then exits.
#[tauri::command]
pub async fn quit_app(app: AppHandle) -> CmdResult<()> {
    begin_quit();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || stop_all(&handle))
        .await
        .map_err(|e| e.to_string())?;
    app.exit(0);
    Ok(())
}
