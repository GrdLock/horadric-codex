//! Getting and updating a d4data clone (see `codex_core::d4data`), run when the user confirms. One git job at a
//! time; progress and the result arrive as `d4data` events. Also the daily new-commit check (`git ls-remote`, only
//! while the app has made a d4data clone; off in Settings → Updates), which reports and never updates.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use codex_core::d4data::{self, CloneStatus, CloneTarget, GitInfo, Outcome, Progress};
use codex_core::{install, paths, registry};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use super::{CmdResult, anyhow_err, blocking, builds_dir, err};

pub const D4DATA_EVENT: &str = "d4data";
const DAY: u64 = 24 * 60 * 60;

#[derive(Default)]
pub struct GitJob {
    inner: Mutex<Option<Running>>,
}

impl GitJob {
    /// The clone or update that's going now: (kind, folder).
    pub fn running(&self) -> Option<(&'static str, String)> {
        let slot = self.inner.lock().ok()?;
        slot.as_ref().map(|r| (r.kind, r.folder.clone()))
    }

    /// Asks the running job to stop.
    pub fn cancel(&self) {
        if let Ok(slot) = self.inner.lock()
            && let Some(r) = slot.as_ref()
        {
            r.cancel.store(true, Ordering::Relaxed);
        }
    }
}

struct Running {
    kind: &'static str,
    folder: String,
    cancel: Arc<AtomicBool>,
    progress: Option<Progress>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
enum Event {
    Progress {
        kind: &'static str,
        folder: String,
        progress: Progress,
    },
    Done {
        kind: &'static str,
        folder: String,
        outcome: Outcome,
    },
    Failed {
        kind: &'static str,
        folder: String,
        message: String,
        cancelled: bool,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobState {
    kind: &'static str,
    folder: String,
    progress: Option<Progress>,
}

fn home() -> CmdResult<PathBuf> {
    paths::app_data_dir().ok_or_else(|| "Can't find the app data folder.".to_owned())
}

fn git() -> CmdResult<PathBuf> {
    d4data::find_git()
        .map(|g| PathBuf::from(g.path))
        .ok_or_else(|| "Git for Windows isn't installed (or isn't on PATH).".to_owned())
}

/// Folders a clone must never go into: every build's export folder and the folder holding it, and game installs.
pub(crate) fn protected() -> CmdResult<Vec<PathBuf>> {
    let mut out = Vec::new();
    for b in registry::list(&builds_dir()?) {
        for p in [&b.folder, &b.root] {
            let p = PathBuf::from(p);
            if let Some(parent) = p.parent() {
                out.push(parent.to_path_buf());
            }
            out.push(p);
        }
    }
    if let Ok(settings) = install::read_settings(&home()?) {
        out.extend(settings.installs.values().map(PathBuf::from));
    }
    out.extend(install::detect().into_iter().map(|i| PathBuf::from(i.path)));
    for var in ["ProgramFiles(x86)", "ProgramFiles"] {
        if let Some(base) = std::env::var_os(var) {
            let base = PathBuf::from(base);
            out.push(base.join("Diablo IV"));
            out.push(base.join("Diablo IV Public Test"));
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn d4data_git() -> Option<GitInfo> {
    blocking(|| Ok(d4data::find_git())).await.ok().flatten()
}

#[tauri::command]
pub async fn d4data_status(folder: String) -> CmdResult<CloneStatus> {
    blocking(move || {
        let git = d4data::find_git().map(|g| PathBuf::from(g.path));
        Ok(d4data::status(git.as_deref(), &home()?, Path::new(&folder)))
    })
    .await
}

/// Clones the app made, with what they hold now, read from the disk alone (Home asks on every visit, so no git:
/// `git status` would walk every file of a 21 GB clone).
#[tauri::command]
pub async fn d4data_clones() -> CmdResult<Vec<CloneStatus>> {
    blocking(move || {
        let home = home()?;
        Ok(d4data::clones(&home)
            .iter()
            .map(|c| d4data::quick_status(&home, Path::new(c)))
            .collect())
    })
    .await
}

/// Where a clone into the picked folder would go, or why it can't.
#[tauri::command]
pub async fn d4data_target(folder: String) -> CmdResult<CloneTarget> {
    blocking(move || d4data::clone_target(Path::new(&folder), &protected()?).map_err(anyhow_err))
        .await
}

#[tauri::command]
pub fn d4data_job(job: State<GitJob>) -> CmdResult<Option<JobState>> {
    Ok(job.inner.lock().map_err(err)?.as_ref().map(|r| JobState {
        kind: r.kind,
        folder: r.folder.clone(),
        progress: r.progress.clone(),
    }))
}

#[tauri::command]
pub fn d4data_cancel(job: State<GitJob>) -> CmdResult<()> {
    if let Some(r) = job.inner.lock().map_err(err)?.as_ref() {
        r.cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Starts cloning d4data into the picked folder (after the user confirmed it). Returns the clone's folder.
#[tauri::command]
pub async fn d4data_clone(app: AppHandle, folder: String) -> CmdResult<String> {
    let target = blocking(move || {
        d4data::clone_target(Path::new(&folder), &protected()?).map_err(anyhow_err)
    })
    .await?;
    if let Some(free) = target.free_bytes
        && free < target.needed_bytes
    {
        return Err(format!(
            "That drive has {:.1} GB free; a d4data clone needs about {:.0} GB.",
            free as f64 / 1e9,
            target.needed_bytes as f64 / 1e9
        ));
    }
    let dest = target.folder.clone();
    spawn(
        &app,
        "clone",
        dest.clone(),
        move |git, home, cancel, report| {
            d4data::clone(git, home, d4data::REMOTE, Path::new(&dest), cancel, report)
        },
    )?;
    Ok(target.folder)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_secs()
}

/// The new-commit check's answer.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct D4dataCheck {
    enabled: bool,
    /// Seconds since 1970 of the last successful check (an update counts).
    checked_at: Option<u64>,
    /// The remote's latest commit then, short hash.
    latest: Option<String>,
    /// Clones of DiabloTools/d4data the app made (the check asks the remote only when there is one).
    clones: usize,
    /// Those whose commit isn't the latest.
    behind: Vec<CloneStatus>,
    /// The remote was asked in this call.
    fresh: bool,
    /// Why this check didn't get through; the last answer is still given.
    error: Option<String>,
}

/// Is there a newer d4data commit than the clones the app made? Asks the remote (`git ls-remote`, nothing
/// downloaded) when the check is on and a day has passed, or with `force` ("Check now"), and only while the app has
/// made a d4data clone; otherwise answers from the last result. Never changes a clone.
#[tauri::command]
pub async fn d4data_check(force: bool) -> CmdResult<D4dataCheck> {
    blocking(move || {
        let home = home()?;
        let mut state = d4data::load_check(&home);
        let git = d4data::find_git().map(|g| PathBuf::from(g.path));
        let tracked = match git.as_deref() {
            Some(g) if !d4data::clones(&home).is_empty() => d4data::tracked(g, &home, d4data::REMOTE),
            _ => Vec::new(),
        };
        let due = state.checked_at.is_none_or(|t| now().saturating_sub(t) >= DAY);
        let mut error = None;
        let mut fresh = false;
        if force || (state.enabled && due) {
            match git.as_deref() {
                None if force => error = Some("Git for Windows isn't installed (or isn't on PATH).".to_owned()),
                Some(_) if force && tracked.is_empty() => {
                    error = Some("There's no d4data copy made by this app to check; Get d4data makes one.".to_owned())
                }
                Some(g) if !tracked.is_empty() => match d4data::remote_head(g, &home, d4data::REMOTE) {
                    Ok(head) => {
                        d4data::note_remote_head(&home, &head).map_err(anyhow_err)?;
                        state = d4data::load_check(&home);
                        fresh = true;
                        let behind = d4data::behind(&tracked, &head).len();
                        log::info!(
                            target: "d4data",
                            "checked d4data for a new commit: {}",
                            if behind == 0 { "up to date".to_owned() } else { format!("{behind} of {} behind", tracked.len()) }
                        );
                    }
                    Err(e) => {
                        log::info!(target: "d4data", "d4data check failed: {e}");
                        error = Some(e.to_string());
                    }
                },
                _ => {}
            }
        }
        let behind = state
            .remote_head
            .as_deref()
            .map(|h| d4data::behind(&tracked, h))
            .unwrap_or_default()
            .into_iter()
            .map(|t| t.status)
            .collect();
        Ok(D4dataCheck {
            enabled: state.enabled,
            checked_at: state.checked_at,
            latest: state.remote_head.as_deref().map(|h| h.chars().take(7).collect()),
            clones: tracked.len(),
            behind,
            fresh,
            error,
        })
    })
    .await
}

/// Turns the daily new-commit check on or off.
#[tauri::command]
pub fn d4data_check_set_enabled(enabled: bool) -> CmdResult<()> {
    let home = home()?;
    let mut state = d4data::load_check(&home);
    state.enabled = enabled;
    d4data::save_check(&home, &state).map_err(anyhow_err)
}

/// Starts updating a clone the app made (after the user confirmed it).
#[tauri::command]
pub fn d4data_update(app: AppHandle, folder: String) -> CmdResult<()> {
    let dest = folder.clone();
    spawn(&app, "update", folder, move |git, home, cancel, report| {
        d4data::update(git, home, Path::new(&dest), cancel, report)
    })
}

type Work = dyn FnOnce(&Path, &Path, &AtomicBool, &mut dyn FnMut(&Progress)) -> anyhow::Result<Outcome>
    + Send;

fn spawn(
    app: &AppHandle,
    kind: &'static str,
    folder: String,
    work: impl FnOnce(&Path, &Path, &AtomicBool, &mut dyn FnMut(&Progress)) -> anyhow::Result<Outcome>
    + Send
    + 'static,
) -> CmdResult<()> {
    let git = git()?;
    let home = home()?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let job = app.state::<GitJob>();
        let mut slot = job.inner.lock().map_err(err)?;
        if let Some(r) = slot.as_ref() {
            return Err(format!(
                "Wait for the d4data {} in {} to finish.",
                r.kind, r.folder
            ));
        }
        *slot = Some(Running {
            kind,
            folder: folder.clone(),
            cancel: cancel.clone(),
            progress: None,
        });
    }
    let guard = {
        let (app, folder) = (app.clone(), folder.clone());
        crate::jobslot::Guard::new(move |panicked| {
            crate::jobslot::clear(&app.state::<GitJob>().inner, |slot| *slot = None);
            if panicked {
                let _ = app.emit(
                    D4DATA_EVENT,
                    Event::Failed {
                        kind,
                        folder,
                        message: crate::jobslot::PANIC_MESSAGE.into(),
                        cancelled: false,
                    },
                );
            }
        })
    };
    let app = app.clone();
    let work: Box<Work> = Box::new(work);
    std::thread::Builder::new()
        .name(format!("hc-d4data-{kind}"))
        .spawn(move || {
            let job = app.state::<GitJob>();
            let mut last = Instant::now() - Duration::from_secs(1);
            let mut last_phase = String::new();
            let mut report = |p: &Progress| {
                if let Ok(mut slot) = job.inner.lock()
                    && let Some(r) = slot.as_mut()
                {
                    r.progress = Some(p.clone());
                }
                // a few updates a second, and every change of phase
                if last.elapsed() >= Duration::from_millis(150) || p.phase != last_phase {
                    last = Instant::now();
                    last_phase = p.phase.clone();
                    let _ = app.emit(
                        D4DATA_EVENT,
                        Event::Progress {
                            kind,
                            folder: folder.clone(),
                            progress: p.clone(),
                        },
                    );
                }
            };
            let result = work(&git, &home, &cancel, &mut report);
            drop(guard);
            let event = match result {
                Ok(outcome) => Event::Done {
                    kind,
                    folder,
                    outcome,
                },
                Err(e) => Event::Failed {
                    kind,
                    folder,
                    cancelled: cancel.load(Ordering::Relaxed),
                    message: e.to_string(),
                },
            };
            let _ = app.emit(D4DATA_EVENT, event);
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}
