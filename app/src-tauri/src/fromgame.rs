//! Building d4data-format JSON from the user's own install (`codex_core::fromgame`). Nothing starts until the user has
//! accepted the disclaimer (its version is kept in `<home>/disclaimers.json`) and Diablo IV is closed; the output goes
//! only into a new or empty folder they pick. One job at a time; progress and the result arrive as `fromgame` events.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use codex_core::d4data::{self, CloneTarget};
use codex_core::fromgame::{self, Outcome, Progress, Summary, disclaimer};
use codex_core::{casc, install, paths, registry};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use super::{CmdResult, anyhow_err, blocking, builds_dir, err};

pub const FROMGAME_EVENT: &str = "fromgame";

#[derive(Default)]
pub struct ExtractJob {
    inner: Mutex<Option<Running>>,
}

impl ExtractJob {
    /// The output folder of the run that's going now.
    pub fn running(&self) -> Option<String> {
        let slot = self.inner.lock().ok()?;
        slot.as_ref().map(|r| r.folder.clone())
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
    folder: String,
    cancel: Arc<AtomicBool>,
    progress: Option<Progress>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
enum Event {
    Progress {
        folder: String,
        progress: Progress,
    },
    Done {
        folder: String,
        summary: Summary,
    },
    Failed {
        folder: String,
        message: String,
        cancelled: bool,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobState {
    folder: String,
    progress: Option<Progress>,
}

fn home() -> CmdResult<PathBuf> {
    paths::app_data_dir().ok_or_else(|| "Can't find the app data folder.".to_owned())
}

/// The disclaimer version the user accepted, if any.
#[tauri::command]
pub fn fromgame_disclaimer() -> Option<u32> {
    home().ok().and_then(|h| disclaimer::accepted(&h))
}

/// Records that the user ticked "I understand and accept the risk" for this version of the text.
#[tauri::command]
pub fn fromgame_accept(version: u32) -> CmdResult<()> {
    disclaimer::accept(&home()?, version).map_err(anyhow_err)
}

/// Opens Blizzard's EULA in the user's default browser (the app itself makes no request).
#[tauri::command]
pub fn fromgame_open_eula() -> CmdResult<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("explorer.exe")
            .arg(disclaimer::EULA_URL)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(err)?;
    }
    Ok(())
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    install_version: Option<String>,
    install_error: Option<String>,
    /// The d4data folder that holds definitions.json (the picked folder or its parent).
    defs_folder: Option<String>,
    defs_version: Option<String>,
    defs_error: Option<String>,
    game_running: bool,
}

/// What the run would use: the install's build, the d4data folder's definitions, and whether the game is running.
#[tauri::command]
pub async fn fromgame_check(install: String, defs: String) -> CmdResult<Check> {
    blocking(move || {
        let mut c = Check {
            game_running: fromgame::game_running(),
            ..Check::default()
        };
        if !install.is_empty() {
            match casc::read_build_info(Path::new(&install)) {
                Ok(b) => c.install_version = Some(b.version),
                Err(e) => c.install_error = Some(format!("Not a Diablo IV install: {e}")),
            }
        }
        if !defs.is_empty() {
            match fromgame::defs::find_sources(Path::new(&defs)) {
                Ok(s) => {
                    c.defs_folder = Some(s.root.display().to_string());
                    c.defs_version = s.version;
                }
                Err(e) => c.defs_error = Some(format!("{e:#}")),
            }
        }
        Ok(c)
    })
    .await
}

/// Installs found in the usual folders.
#[tauri::command]
pub async fn fromgame_installs() -> CmdResult<Vec<install::InstallInfo>> {
    blocking(|| Ok(install::detect())).await
}

/// d4data folders the app knows about (clones it made, and the folders around indexed builds) that hold definitions.
#[tauri::command]
pub async fn fromgame_defs_candidates() -> CmdResult<Vec<String>> {
    blocking(|| {
        let mut out: Vec<String> = Vec::new();
        let mut push = |p: &Path| {
            if let Ok(s) = fromgame::defs::find_sources(p) {
                let root = s.root.display().to_string();
                if !out.contains(&root) {
                    out.push(root);
                }
            }
        };
        for c in d4data::clones(&home()?) {
            push(Path::new(&c));
        }
        for b in registry::list(&builds_dir()?) {
            push(Path::new(&b.folder));
        }
        Ok(out)
    })
    .await
}

/// Where the output for the picked folder would go (`<picked>` when new or empty, else `<picked>\export-<version>`).
#[tauri::command]
pub async fn fromgame_target(folder: String, install: String) -> CmdResult<CloneTarget> {
    blocking(move || target(&folder, &install)).await
}

fn target(folder: &str, install: &str) -> CmdResult<CloneTarget> {
    let version = casc::read_build_info(Path::new(install))
        .map(|b| b.version)
        .map_err(|e| format!("Not a Diablo IV install: {e}"))?;
    let mut protected = super::getdata::protected()?;
    protected.push(PathBuf::from(install));
    d4data::output_target(
        Path::new(folder),
        &protected,
        &format!("export-{version}"),
        fromgame::NEEDED_BYTES,
    )
    .map_err(anyhow_err)
}

#[tauri::command]
pub fn fromgame_job(job: State<ExtractJob>) -> CmdResult<Option<JobState>> {
    Ok(job.inner.lock().map_err(err)?.as_ref().map(|r| JobState {
        folder: r.folder.clone(),
        progress: r.progress.clone(),
    }))
}

#[tauri::command]
pub fn fromgame_cancel(job: State<ExtractJob>) -> CmdResult<()> {
    if let Some(r) = job.inner.lock().map_err(err)?.as_ref() {
        r.cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Starts building JSON (after the user accepted `disclaimer` and confirmed the folder). Returns the output folder.
#[tauri::command]
pub async fn fromgame_start(
    app: AppHandle,
    install: String,
    defs: String,
    folder: String,
    disclaimer: u32,
) -> CmdResult<String> {
    if disclaimer != disclaimer::VERSION || fromgame_disclaimer() != Some(disclaimer::VERSION) {
        return Err("Accept the disclaimer first.".into());
    }
    let (inst, fold) = (install.clone(), folder.clone());
    let t = blocking(move || target(&fold, &inst)).await?;
    if let Some(free) = t.free_bytes
        && free < t.needed_bytes
    {
        return Err(format!(
            "That drive has {:.1} GB free; the JSON needs about {:.0} GB.",
            free as f64 / 1e9,
            t.needed_bytes as f64 / 1e9
        ));
    }
    if blocking(|| Ok(fromgame::game_running())).await? {
        return Err("Diablo IV is running. Close the game, then try again.".into());
    }
    let out = t.folder.clone();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let job = app.state::<ExtractJob>();
        let mut slot = job.inner.lock().map_err(err)?;
        if let Some(r) = slot.as_ref() {
            return Err(format!("Wait for the run into {} to finish.", r.folder));
        }
        *slot = Some(Running {
            folder: out.clone(),
            cancel: cancel.clone(),
            progress: None,
        });
    }
    let opts = fromgame::Options {
        install: PathBuf::from(install),
        defs: PathBuf::from(defs),
        out: PathBuf::from(&out),
        only: None,
    };
    let guard = {
        let (app, folder) = (app.clone(), out.clone());
        crate::jobslot::Guard::new(move |panicked| {
            crate::jobslot::clear(&app.state::<ExtractJob>().inner, |slot| *slot = None);
            if panicked {
                let _ = app.emit(
                    FROMGAME_EVENT,
                    Event::Failed {
                        folder,
                        message: crate::jobslot::PANIC_MESSAGE.into(),
                        cancelled: false,
                    },
                );
            }
        })
    };
    let app2 = app.clone();
    let folder = out.clone();
    std::thread::Builder::new()
        .name("hc-fromgame".into())
        .spawn(move || {
            let job = app2.state::<ExtractJob>();
            let last = Mutex::new((Instant::now() - Duration::from_secs(1), String::new()));
            let report = |p: Progress| {
                if let Ok(mut slot) = job.inner.lock()
                    && let Some(r) = slot.as_mut()
                {
                    r.progress = Some(p.clone());
                }
                let Ok(mut last) = last.lock() else { return };
                if last.0.elapsed() >= Duration::from_millis(150) || p.phase != last.1 {
                    *last = (Instant::now(), p.phase.clone());
                    let _ = app2.emit(
                        FROMGAME_EVENT,
                        Event::Progress {
                            folder: folder.clone(),
                            progress: p,
                        },
                    );
                }
            };
            let result = fromgame::extract(&opts, &cancel, &report);
            drop(guard);
            let event = match result {
                Ok(Outcome::Done(summary)) => Event::Done { folder, summary },
                Ok(Outcome::Cancelled) => Event::Failed {
                    folder,
                    message: "Stopped; the files this run wrote were removed.".into(),
                    cancelled: true,
                },
                Err(e) => Event::Failed {
                    folder,
                    message: format!("{e:#}"),
                    cancelled: false,
                },
            };
            let _ = app2.emit(FROMGAME_EVENT, event);
        })
        .map_err(err)?;
    Ok(out)
}
