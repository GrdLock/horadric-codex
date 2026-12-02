//! Tauri shell for Horadric Codex.
//!
//! This crate stays thin: it exposes `codex-core` to the UI as commands and runs long jobs (indexing,
//! compare, texture decoding) off the UI thread. It never writes outside the app data folder.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use codex_core::{index, layout, paths, registry, schema, search};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn anyhow_err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

fn builds_dir() -> CmdResult<PathBuf> {
    paths::builds_dir()
        .ok_or_else(|| "Can't find the app data folder (LOCALAPPDATA is not set).".to_owned())
}

fn checked_id(id: &str) -> CmdResult<&str> {
    if registry::is_valid_id(id) {
        Ok(id)
    } else {
        Err(format!("Invalid build id '{id}'."))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    app_version: &'static str,
    core_version: &'static str,
    app_data_dir: Option<String>,
}

/// Versions and the app data folder, shown in Settings → About.
#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        app_version: env!("CARGO_PKG_VERSION"),
        core_version: codex_core::VERSION,
        app_data_dir: paths::app_data_dir().map(|p| p.display().to_string()),
    }
}

/// Index jobs in progress, keyed by build id.
#[derive(Default)]
struct Jobs {
    inner: Mutex<HashMap<String, Job>>,
}

struct Job {
    cancel: Arc<AtomicBool>,
    progress: Option<index::Progress>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase", tag = "kind")]
enum IndexEvent {
    #[serde(rename_all = "camelCase")]
    Progress {
        build_id: String,
        progress: index::Progress,
    },
    #[serde(rename_all = "camelCase")]
    Finished {
        build_id: String,
        summary: index::Summary,
    },
    #[serde(rename_all = "camelCase")]
    Failed { build_id: String, error: String },
}

const INDEX_EVENT: &str = "index-event";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BuildRow {
    #[serde(flatten)]
    info: registry::BuildInfo,
    running: bool,
    progress: Option<index::Progress>,
}

#[tauri::command]
fn list_builds(jobs: State<Jobs>) -> CmdResult<Vec<BuildRow>> {
    let dir = builds_dir()?;
    let jobs = jobs.inner.lock().map_err(err)?;
    Ok(registry::list(&dir)
        .into_iter()
        .map(|info| {
            let job = jobs.get(&info.id);
            BuildRow {
                running: job.is_some(),
                progress: job.and_then(|j| j.progress.clone()),
                info,
            }
        })
        .collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FolderInfo {
    layout: layout::BuildLayout,
    suggested_label: String,
    existing: Option<registry::BuildInfo>,
}

/// Checks that a picked folder is an export and suggests a label.
#[tauri::command]
fn inspect_folder(path: String) -> CmdResult<FolderInfo> {
    let layout = layout::detect(Path::new(&path)).map_err(anyhow_err)?;
    let dir = builds_dir()?;
    let root = layout.root.display().to_string();
    let existing = registry::list(&dir)
        .into_iter()
        .find(|b| b.root.eq_ignore_ascii_case(&root));
    let suggested_label = existing
        .as_ref()
        .map(|b| b.label.clone())
        .or_else(|| layout.version.clone())
        .unwrap_or_else(|| {
            layout
                .root
                .parent()
                .and_then(|p| p.file_name())
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "New build".to_owned())
        });
    Ok(FolderInfo {
        layout,
        suggested_label,
        existing,
    })
}

/// Starts (or resumes/updates) indexing in the background. Progress arrives as `index-event` events.
#[tauri::command]
fn start_index(
    app: AppHandle,
    jobs: State<Jobs>,
    folder: String,
    label: String,
    floats: Option<bool>,
) -> CmdResult<String> {
    let label = label.trim().to_owned();
    if label.is_empty() {
        return Err("Give the build a name.".into());
    }
    let folder = PathBuf::from(folder);
    layout::detect(&folder).map_err(anyhow_err)?;
    let dir = builds_dir()?;
    let id = match registry::find(&dir, &label) {
        Ok(b) => b.id,
        Err(_) => registry::new_id(&dir, &label),
    };
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut jobs = jobs.inner.lock().map_err(err)?;
        if jobs.contains_key(&id) {
            return Err(format!("'{label}' is already being indexed."));
        }
        jobs.insert(
            id.clone(),
            Job {
                cancel: cancel.clone(),
                progress: None,
            },
        );
    }

    let build_id = id.clone();
    let spawned = std::thread::Builder::new()
        .name(format!("hc-index-{id}"))
        .spawn(move || {
            let db = registry::db_path(&dir, &build_id);
            let jobs = app.state::<Jobs>();
            let report = |p: &index::Progress| {
                if let Ok(mut map) = jobs.inner.lock()
                    && let Some(job) = map.get_mut(&build_id)
                {
                    job.progress = Some(p.clone());
                }
                let _ = app.emit(
                    INDEX_EVENT,
                    IndexEvent::Progress {
                        build_id: build_id.clone(),
                        progress: p.clone(),
                    },
                );
            };
            let result = index::run(
                &index::IndexRequest {
                    db_path: &db,
                    folder: &folder,
                    label: &label,
                    threads: None,
                    floats: floats.unwrap_or(true),
                },
                &cancel,
                &report,
            );
            if let Ok(mut map) = jobs.inner.lock() {
                map.remove(&build_id);
            }
            let event = match result {
                Ok(summary) => IndexEvent::Finished {
                    build_id: build_id.clone(),
                    summary,
                },
                Err(e) => IndexEvent::Failed {
                    build_id: build_id.clone(),
                    error: anyhow_err(e),
                },
            };
            let _ = app.emit(INDEX_EVENT, event);
        });
    if let Err(e) = spawned {
        if let Ok(mut map) = jobs.inner.lock() {
            map.remove(&id);
        }
        return Err(err(e));
    }
    Ok(id)
}

/// Re-runs indexing for an existing build with its stored folder and label (update or resume).
#[tauri::command]
fn reindex_build(app: AppHandle, jobs: State<Jobs>, build_id: String) -> CmdResult<String> {
    let dir = builds_dir()?;
    let info = registry::info(&dir, checked_id(&build_id)?).map_err(anyhow_err)?;
    start_index(app, jobs, info.folder, info.label, None)
}

#[tauri::command]
fn cancel_index(jobs: State<Jobs>, build_id: String) -> CmdResult<()> {
    if let Some(job) = jobs.inner.lock().map_err(err)?.get(&build_id) {
        job.cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Deletes a build's index (never the export folder).
#[tauri::command]
fn remove_build(jobs: State<Jobs>, build_id: String) -> CmdResult<()> {
    if jobs.inner.lock().map_err(err)?.contains_key(&build_id) {
        return Err("Cancel indexing before removing this build.".into());
    }
    let dir = builds_dir()?;
    registry::remove(&dir, checked_id(&build_id)?).map_err(anyhow_err)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LogEntry {
    at: i64,
    level: String,
    message: String,
}

/// The most recent log lines of a build's index (errors, cancellations, validation notes).
#[tauri::command]
async fn build_log(build_id: String, limit: Option<u32>) -> CmdResult<Vec<LogEntry>> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = builds_dir()?;
        let conn = schema::open_read(&registry::db_path(&dir, checked_id(&build_id)?))
            .map_err(anyhow_err)?;
        let mut stmt = conn
            .prepare("SELECT at, level, message FROM log ORDER BY id DESC LIMIT ?1")
            .map_err(err)?;
        let rows = stmt
            .query_map([limit.unwrap_or(200)], |r| {
                Ok(LogEntry {
                    at: r.get(0)?,
                    level: r.get(1)?,
                    message: r.get(2)?,
                })
            })
            .map_err(err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(err)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
async fn search(
    build_id: String,
    query: String,
    limit: Option<usize>,
) -> CmdResult<search::Results> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = builds_dir()?;
        let conn = schema::open_read(&registry::db_path(&dir, checked_id(&build_id)?))
            .map_err(anyhow_err)?;
        search::search(&conn, &query, limit.unwrap_or(100)).map_err(anyhow_err)
    })
    .await
    .map_err(err)?
}

/// Starts the app. Called from `main`.
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Jobs::default())
        .invoke_handler(tauri::generate_handler![
            app_info,
            list_builds,
            inspect_folder,
            start_index,
            reindex_build,
            cancel_index,
            remove_build,
            build_log,
            search
        ])
        .run(tauri::generate_context!())
        .expect("Horadric Codex failed to start");
}
