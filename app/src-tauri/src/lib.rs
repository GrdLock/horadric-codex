//! Tauri shell for Horadric Codex.
//!
//! This crate stays thin: it exposes `codex-core` to the UI as commands and runs long jobs (indexing,
//! compare, texture decoding) off the UI thread. It never writes outside the app data folder.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use codex_core::compare::{self, FieldPhase, FieldProgress};
use codex_core::detective;
use codex_core::doc::{self, ChildOptions, DocCache};
use codex_core::entity::{self, RefKind};
use codex_core::enums::{self, EnumTable};
use codex_core::fieldquery::{self, FieldQuery};
use codex_core::graph;
use codex_core::logic;
use codex_core::noise::{self, NoiseSettings, NoiseView};
use codex_core::placement::{self, PlacementCache};
use codex_core::rusqlite::Connection;
use codex_core::source::Source;
use codex_core::{
    index, layout, markerdiff, notebook, paths, patterns, registry, reports, schema, search,
    snapshot, storage,
};
use serde::{Deserialize, Serialize};
use tauri::window::{Effect, EffectsBuilder};
use tauri::{AppHandle, Emitter, Manager, State, Theme, WebviewWindow};

mod activity;
mod cipher;
mod fromgame;
mod getdata;
mod jobslot;
mod map;
mod quit;
mod update;
mod winstate;

pub(crate) type CmdResult<T> = Result<T, String>;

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
    /// Name and folder of the build, so the list can show it while its index file is briefly gone (a run
    /// over an index made by an older version deletes the old file before it writes the new one).
    label: String,
    folder: String,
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
    snapshot_running: bool,
    snapshot_progress: Option<snapshot::Progress>,
}

#[tauri::command]
fn list_builds(jobs: State<Jobs>, snaps: State<SnapJobs>) -> CmdResult<Vec<BuildRow>> {
    let dir = builds_dir()?;
    let jobs = jobs.inner.lock().map_err(err)?;
    let snaps = snaps.inner.lock().map_err(err)?;
    let mut rows: Vec<BuildRow> = registry::list(&dir)
        .into_iter()
        .map(|info| {
            let job = jobs.get(&info.id);
            let snap = snaps.get(&info.id);
            BuildRow {
                running: job.is_some(),
                progress: job.and_then(|j| j.progress.clone()),
                snapshot_running: snap.is_some(),
                snapshot_progress: snap.and_then(|j| j.progress.clone()),
                info,
            }
        })
        .collect();
    // A build being indexed whose index file can't be read yet (just deleted to start fresh, or not created)
    // stays in the list, so its card and progress don't vanish.
    for (id, job) in jobs.iter() {
        if !rows.iter().any(|r| &r.info.id == id) {
            rows.push(BuildRow {
                info: registry::BuildInfo::starting(id, &job.label, &job.folder),
                running: true,
                progress: job.progress.clone(),
                snapshot_running: false,
                snapshot_progress: None,
            });
        }
    }
    rows.sort_by_key(|r| r.info.label.to_lowercase());
    Ok(rows)
}

/// Snapshot jobs in progress, keyed by build id.
#[derive(Default)]
struct SnapJobs {
    inner: Mutex<HashMap<String, SnapJob>>,
}

struct SnapJob {
    cancel: Arc<AtomicBool>,
    progress: Option<snapshot::Progress>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase", tag = "kind")]
enum SnapEvent {
    #[serde(rename_all = "camelCase")]
    Progress {
        build_id: String,
        progress: snapshot::Progress,
    },
    #[serde(rename_all = "camelCase")]
    Finished {
        build_id: String,
        summary: snapshot::Summary,
    },
    #[serde(rename_all = "camelCase")]
    Failed { build_id: String, error: String },
}

const SNAPSHOT_EVENT: &str = "snapshot-event";

/// Makes or updates a build's snapshot in the background. Progress arrives as `snapshot-event` events.
fn spawn_snapshot(app: &AppHandle, build_id: &str) -> CmdResult<()> {
    let dir = builds_dir()?;
    let id = checked_id(build_id)?.to_owned();
    if app
        .state::<Jobs>()
        .inner
        .lock()
        .map_err(err)?
        .contains_key(&id)
    {
        return Err("Wait for indexing to finish before keeping a snapshot.".into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let snaps = app.state::<SnapJobs>();
        let mut map = snaps.inner.lock().map_err(err)?;
        if map.contains_key(&id) {
            return Err("A snapshot of this build is already being made.".into());
        }
        map.insert(
            id.clone(),
            SnapJob {
                cancel: cancel.clone(),
                progress: None,
            },
        );
    }
    let handle = app.clone();
    let build_id = id.clone();
    let guard = {
        let (app, id) = (app.clone(), id.clone());
        jobslot::Guard::new(move |panicked| {
            jobslot::clear(&app.state::<SnapJobs>().inner, |m| {
                m.remove(&id);
            });
            if panicked {
                let _ = app.emit(
                    SNAPSHOT_EVENT,
                    SnapEvent::Failed {
                        build_id: id,
                        error: jobslot::PANIC_MESSAGE.into(),
                    },
                );
            }
        })
    };
    std::thread::Builder::new()
        .name(format!("hc-snapshot-{id}"))
        .spawn(move || {
            let app = handle;
            let snaps = app.state::<SnapJobs>();
            let report = |p: &snapshot::Progress| {
                if let Ok(mut map) = snaps.inner.lock()
                    && let Some(job) = map.get_mut(&build_id)
                {
                    job.progress = Some(p.clone());
                }
                let _ = app.emit(
                    SNAPSHOT_EVENT,
                    SnapEvent::Progress {
                        build_id: build_id.clone(),
                        progress: p.clone(),
                    },
                );
            };
            let result = snapshot::write(&dir.join(&build_id), &cancel, &report);
            drop(guard);
            let event = match result {
                Ok(summary) => SnapEvent::Finished {
                    build_id: build_id.clone(),
                    summary,
                },
                Err(e) => {
                    log::warn!(target: "snapshot", "{e:#}");
                    SnapEvent::Failed {
                        build_id: build_id.clone(),
                        error: anyhow_err(e),
                    }
                }
            };
            let _ = app.emit(SNAPSHOT_EVENT, event);
        })
        .map_err(err)?;
    Ok(())
}

/// Keeps (or updates, or resumes) a compressed copy of a build's export in the app data folder.
#[tauri::command]
fn start_snapshot(app: AppHandle, build_id: String) -> CmdResult<()> {
    spawn_snapshot(&app, &build_id)
}

#[tauri::command]
fn cancel_snapshot(snaps: State<SnapJobs>, build_id: String) -> CmdResult<()> {
    if let Some(job) = snaps.inner.lock().map_err(err)?.get(&build_id) {
        job.cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Deletes a build's snapshot (never the export folder or the index).
#[tauri::command]
async fn remove_snapshot(snaps: State<'_, SnapJobs>, build_id: String) -> CmdResult<()> {
    if snaps.inner.lock().map_err(err)?.contains_key(&build_id) {
        return Err("Stop the snapshot before removing it.".into());
    }
    blocking(move || {
        let dir = builds_dir()?;
        snapshot::remove(&dir.join(checked_id(&build_id)?)).map_err(anyhow_err)?;
        log::info!(target: "snapshot", "removed the snapshot");
        Ok(())
    })
    .await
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
    repoint: Option<bool>,
) -> CmdResult<String> {
    let folder = PathBuf::from(folder);
    let dir = builds_dir()?;
    let layout = layout::detect(&folder).map_err(anyhow_err)?;
    let target = registry::resolve_target(&dir, &layout.root, &label, repoint.unwrap_or(false))
        .map_err(|e| e.to_string())?;
    spawn_index(
        &app,
        &jobs,
        target.id().to_owned(),
        folder,
        label.trim().to_owned(),
        floats,
    )
}

/// What indexing a folder under a name would do, for the Add build dialog: update, repoint, a new build, or why not.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TargetCheck {
    target: Option<registry::IndexTarget>,
    taken: Option<registry::NameTaken>,
    error: Option<String>,
}

#[tauri::command]
fn index_target(folder: String, label: String, repoint: Option<bool>) -> CmdResult<TargetCheck> {
    let dir = builds_dir()?;
    let layout = layout::detect(Path::new(&folder)).map_err(anyhow_err)?;
    Ok(
        match registry::resolve_target(&dir, &layout.root, &label, repoint.unwrap_or(false)) {
            Ok(target) => TargetCheck {
                target: Some(target),
                taken: None,
                error: None,
            },
            Err(registry::TargetError::Taken(t)) => TargetCheck {
                target: None,
                error: Some(registry::TargetError::Taken(t.clone()).to_string()),
                taken: Some(t),
            },
            Err(e) => TargetCheck {
                target: None,
                taken: None,
                error: Some(e.to_string()),
            },
        },
    )
}

/// Starts an index run into build `id`.
fn spawn_index(
    app: &AppHandle,
    jobs: &State<Jobs>,
    id: String,
    folder: PathBuf,
    label: String,
    floats: Option<bool>,
) -> CmdResult<String> {
    let dir = builds_dir()?;
    let app = app.clone();
    if app
        .state::<SnapJobs>()
        .inner
        .lock()
        .map_err(err)?
        .contains_key(&id)
    {
        return Err("Wait for the snapshot to finish (or stop it) before indexing.".into());
    }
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
                label: label.clone(),
                folder: folder.display().to_string(),
            },
        );
    }

    let build_id = id.clone();
    let guard = {
        let (app, id) = (app.clone(), id.clone());
        jobslot::Guard::new(move |panicked| {
            jobslot::clear(&app.state::<Jobs>().inner, |m| {
                m.remove(&id);
            });
            if panicked {
                let _ = app.emit(
                    INDEX_EVENT,
                    IndexEvent::Failed {
                        build_id: id,
                        error: jobslot::PANIC_MESSAGE.into(),
                    },
                );
            }
        })
    };
    std::thread::Builder::new()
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
            drop(guard);
            // A snapshot follows its index: update it once the index is ready.
            let ready = result.as_ref().is_ok_and(|s| s.state == "ready");
            let follow =
                ready && registry::info(&dir, &build_id).is_ok_and(|b| b.snapshot.is_some());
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
            if ready {
                emit_tripwires(&app, &build_id);
            }
            if follow && let Err(e) = spawn_snapshot(&app, &build_id) {
                log::warn!(target: "snapshot", "couldn't update the snapshot: {e}");
            }
        })
        .map_err(err)?;
    Ok(id)
}

const TRIPWIRES_EVENT: &str = "tripwires";

/// After an index: re-checks the tripwires when `build_id` is the newest build and tells the page how many changed.
fn emit_tripwires(app: &AppHandle, build_id: &str) {
    let (Ok(dir), Some(home)) = (builds_dir(), paths::app_data_dir()) else {
        return;
    };
    if codex_core::tripwires::read(&home).map_or(true, |t| t.is_empty()) {
        return;
    }
    let newest = codex_core::history::ordered(registry::list(&dir)).pop();
    if newest.as_ref().is_none_or(|b| b.id != build_id) {
        return;
    }
    match codex_core::tripwires::check_saved(&dir, &home, Some(build_id), None) {
        Ok(r) => {
            log::info!(target: "index", "tripwires: {} of {} changed", r.changed, r.rows.len());
            let _ = app.emit(
                TRIPWIRES_EVENT,
                serde_json::json!({"buildId": build_id, "changed": r.changed, "total": r.rows.len()}),
            );
        }
        Err(e) => log::warn!(target: "index", "couldn't check the tripwires: {e:#}"),
    }
}

/// Tripwires checked on a build (default the newest) against another (default the one before it).
#[tauri::command]
async fn tripwires_check(
    build_id: Option<String>,
    vs: Option<String>,
) -> CmdResult<codex_core::tripwires::TripwireReport> {
    blocking(move || {
        let home = paths::app_data_dir().ok_or("no app data folder")?;
        codex_core::tripwires::check_saved(
            &builds_dir()?,
            &home,
            build_id.as_deref(),
            vs.as_deref(),
        )
        .map_err(anyhow_err)
    })
    .await
}

/// A check with its expected answer taken from a build (the sentence builder's "use what this build says").
#[tauri::command]
async fn tripwire_capture(
    build_id: String,
    check: codex_core::tripwires::Check,
) -> CmdResult<codex_core::tripwires::Check> {
    blocking(move || {
        let (conn, src) = open_build(&build_id)?;
        codex_core::tripwires::capture(&conn, &src, &check).map_err(anyhow_err)
    })
    .await
}

/// What a build says about a check right now (the builder's preview).
#[tauri::command]
async fn tripwire_evaluate(
    build_id: String,
    check: codex_core::tripwires::Check,
) -> CmdResult<codex_core::tripwires::Found> {
    blocking(move || {
        let (conn, src) = open_build(&build_id)?;
        codex_core::tripwires::evaluate(&conn, &src, &check).map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
async fn tripwire_save(
    tripwire: codex_core::tripwires::Tripwire,
) -> CmdResult<Vec<codex_core::tripwires::Tripwire>> {
    blocking(move || {
        let home = paths::app_data_dir().ok_or("no app data folder")?;
        codex_core::tripwires::save(&home, tripwire).map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
async fn tripwire_remove(id: String) -> CmdResult<Vec<codex_core::tripwires::Tripwire>> {
    blocking(move || {
        let home = paths::app_data_dir().ok_or("no app data folder")?;
        codex_core::tripwires::remove(&home, &id).map_err(anyhow_err)
    })
    .await
}

/// Re-runs indexing for an existing build with its stored folder and label (update or resume).
#[tauri::command]
fn reindex_build(app: AppHandle, jobs: State<Jobs>, build_id: String) -> CmdResult<String> {
    let dir = builds_dir()?;
    let info = registry::info(&dir, checked_id(&build_id)?).map_err(anyhow_err)?;
    if let Err(e) = layout::detect(Path::new(&info.folder)) {
        // A build whose folder is gone can still be indexed again from its snapshot.
        if !info.snapshot.as_ref().is_some_and(|s| s.state != "writing") {
            return Err(anyhow_err(e));
        }
    }
    spawn_index(
        &app,
        &jobs,
        info.id,
        PathBuf::from(info.folder),
        info.label,
        None,
    )
}

#[tauri::command]
fn cancel_index(jobs: State<Jobs>, build_id: String) -> CmdResult<()> {
    if let Some(job) = jobs.inner.lock().map_err(err)?.get(&build_id) {
        job.cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Renames a build (its id, and so everything the app keeps for it, stays), and the name its compares store. Not
/// while it is being indexed or compared, since those runs write the name they started with.
#[tauri::command]
fn rename_build(
    jobs: State<Jobs>,
    compares: State<CompareJobs>,
    build_id: String,
    label: String,
) -> CmdResult<registry::BuildInfo> {
    if jobs.inner.lock().map_err(err)?.contains_key(&build_id) {
        return Err(
            "Wait for indexing to finish (or cancel it) before renaming this build.".into(),
        );
    }
    if compares
        .inner
        .lock()
        .map_err(err)?
        .values()
        .any(|j| j.a == build_id || j.b == build_id)
    {
        return Err(
            "Wait for the field compare with this build to finish before renaming it.".into(),
        );
    }
    let dir = builds_dir()?;
    let info = registry::rename(&dir, checked_id(&build_id)?, &label).map_err(|e| e.to_string())?;
    if let Err(e) = compare::relabel(&compare_dir()?, &info.id, &info.label) {
        log::warn!(target: "compare", "couldn't update the build name in its compares: {e:#}");
    }
    Ok(info)
}

/// Deletes a build's index (never the export folder).
#[tauri::command]
fn remove_build(
    jobs: State<Jobs>,
    snaps: State<SnapJobs>,
    compares: State<CompareJobs>,
    maps: State<Arc<map::MapState>>,
    build_id: String,
    keep_layouts: Option<bool>,
) -> CmdResult<storage::Removed> {
    if jobs.inner.lock().map_err(err)?.contains_key(&build_id) {
        return Err("Cancel indexing before removing this build.".into());
    }
    if snaps.inner.lock().map_err(err)?.contains_key(&build_id) {
        return Err("Stop the snapshot before removing this build.".into());
    }
    if compares
        .inner
        .lock()
        .map_err(err)?
        .values()
        .any(|j| j.a == build_id || j.b == build_id)
    {
        return Err("Stop the field compare with this build before removing it.".into());
    }
    let dir = builds_dir()?;
    registry::remove(&dir, checked_id(&build_id)?).map_err(anyhow_err)?;
    maps.forget_build(&build_id);
    // what the app kept for it elsewhere: compares, map cache, install choice (layouts only if asked)
    let home = paths::app_data_dir().ok_or("Can't find the app data folder.")?;
    storage::remove_build_data(&home, &build_id, keep_layouts.unwrap_or(true)).map_err(anyhow_err)
}

/// What the app keeps for a build besides its index (shown before removing it).
#[tauri::command]
async fn build_data(build_id: String) -> CmdResult<Vec<storage::Item>> {
    blocking(move || {
        let home = paths::app_data_dir().ok_or("Can't find the app data folder.")?;
        Ok(storage::build_data(&home, checked_id(&build_id)?))
    })
    .await
}

/// Data kept for builds that are no longer indexed (Settings → Storage).
#[tauri::command]
async fn storage_leftovers() -> CmdResult<Vec<storage::Item>> {
    blocking(move || {
        let home = paths::app_data_dir().ok_or("Can't find the app data folder.")?;
        Ok(storage::leftovers(&home))
    })
    .await
}

/// Removes one leftover listed by `storage_leftovers` (anything else is refused).
#[tauri::command]
async fn storage_remove_leftover(
    kind: storage::Kind,
    builds: Vec<String>,
    path: String,
) -> CmdResult<u64> {
    blocking(move || {
        let home = paths::app_data_dir().ok_or("Can't find the app data folder.")?;
        storage::remove_leftover(&home, kind, &builds, &path).map_err(anyhow_err)
    })
    .await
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
    scopes: Option<Vec<search::Scope>>,
    groups: Option<Vec<String>>,
) -> CmdResult<search::Results> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = builds_dir()?;
        let conn = schema::open_read(&registry::db_path(&dir, checked_id(&build_id)?))
            .map_err(anyhow_err)?;
        let opts = search::SearchOptions {
            limit: limit.unwrap_or(100).clamp(1, 5000),
            scopes: scopes.unwrap_or_default(),
            groups: groups.unwrap_or_default(),
        };
        search::search_with(&conn, &query, &opts).map_err(anyhow_err)
    })
    .await
    .map_err(err)?
}

/// Runs blocking work (SQLite, file reads) off the async runtime.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> CmdResult<T> + Send + 'static,
) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(err)?
}

/// Opens a build's index read-only and returns it with where its export files are read from (the build's `json`
/// folder, or its snapshot).
fn open_build(build_id: &str) -> CmdResult<(Connection, Source)> {
    let dir = builds_dir()?;
    let id = checked_id(build_id)?;
    let conn = schema::open_read(&registry::db_path(&dir, id)).map_err(anyhow_err)?;
    let meta = |k: &str| schema::get_meta(&conn, k).map_err(anyhow_err);
    let root = meta("root")?.unwrap_or_default();
    let indexed_at = meta("indexed_at")?.and_then(|v| v.parse().ok());
    let src = Source::for_build(&dir.join(id), Path::new(&root), indexed_at);
    Ok((conn, src))
}

fn file_of(conn: &Connection, sno: i64) -> CmdResult<entity::FileInfo> {
    entity::file_by_sno(conn, sno)
        .map_err(anyhow_err)?
        .ok_or_else(|| format!("SNO {sno} has no file in this build."))
}

#[tauri::command]
async fn resolve_entity(build_id: String, key: String) -> CmdResult<Option<i64>> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        entity::resolve(&conn, &key).map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
async fn entity_header(build_id: String, sno: i64) -> CmdResult<Option<entity::Header>> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        entity::header(&conn, sno).map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
async fn entity_outgoing(build_id: String, sno: i64) -> CmdResult<Vec<entity::OutRef>> {
    blocking(move || {
        let (conn, root) = open_build(&build_id)?;
        let file = file_of(&conn, sno)?;
        let mut out = entity::outgoing(&conn, file.id).map_err(anyhow_err)?;
        placement::describe_out(&conn, &root, &mut out).map_err(anyhow_err)?;
        Ok(out)
    })
    .await
}

/// Header badges (Season N, placeholder, unreferenced, voiced, ...) and the speech link.
#[tauri::command]
async fn entity_badges(build_id: String, sno: i64) -> CmdResult<codex_core::badges::FileBadges> {
    blocking(move || {
        let (conn, root) = open_build(&build_id)?;
        codex_core::badges::badges(&conn, &root, sno).map_err(anyhow_err)
    })
    .await
}

/// One file across every indexed build (oldest first), with the field rows of each change.
#[tauri::command]
async fn entity_history(sno: i64) -> CmdResult<codex_core::history::History> {
    blocking(move || {
        let dir = builds_dir()?;
        codex_core::history::history(&dir, sno).map_err(anyhow_err)
    })
    .await
}

/// What changed at one place across every indexed build: a marker set, a scene's layer sets, or a box of a world
/// (`world` is an SNO in `build_id`).
#[tauri::command]
async fn area_history(
    build_id: String,
    set: Option<String>,
    scene: Option<String>,
    world: Option<i64>,
    bounds: Option<[f64; 4]>,
) -> CmdResult<codex_core::areahistory::AreaHistory> {
    use codex_core::areahistory::{self, Place};
    blocking(move || {
        let place = match (set, scene, world, bounds) {
            (Some(s), ..) => Place::Set(s),
            (None, Some(s), ..) => Place::Scene(s),
            (None, None, Some(w), Some(b)) => {
                let (conn, _) = open_build(&build_id)?;
                let name = entity::file_by_sno(&conn, w)
                    .map_err(anyhow_err)?
                    .ok_or_else(|| format!("World {w} isn't in this build"))?
                    .name;
                Place::Box {
                    world: name,
                    bounds: b,
                }
            }
            _ => return Err("give a marker set, a scene, or a world and a box".to_string()),
        };
        areahistory::history(&builds_dir()?, &place).map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
async fn entity_incoming_groups(build_id: String, sno: i64) -> CmdResult<Vec<entity::InGroup>> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        entity::incoming_groups(&conn, sno).map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
async fn entity_incoming(
    build_id: String,
    sno: i64,
    kind: RefKind,
    group: String,
    offset: usize,
    limit: usize,
) -> CmdResult<Vec<entity::InRef>> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        entity::incoming(&conn, sno, kind, &group, offset, limit.min(2000)).map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
async fn entity_strings(build_id: String, sno: i64) -> CmdResult<Vec<entity::StringTable>> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        let file = file_of(&conn, sno)?;
        entity::strings(&conn, file.id).map_err(anyhow_err)
    })
    .await
}

const FIELD_EVENT: &str = "field-query";

/// The running field queries by request id (Search runs one per picked build at once), each with its own stop flag.
static FIELD_RUNS: Mutex<Vec<(String, Arc<AtomicBool>)>> = Mutex::new(Vec::new());

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FieldEvent {
    request_id: String,
    build_id: String,
    done: usize,
    total: usize,
}

/// A field query (`Recipe.bRecipeIsHidden = 1`) over one build; with `since`, over the field diffs of the compare
/// from that older build.
#[tauri::command]
async fn field_query(
    app: AppHandle,
    build_id: String,
    query: String,
    since: Option<String>,
    limit: Option<usize>,
    request_id: Option<String>,
) -> CmdResult<fieldquery::FieldHits> {
    blocking(move || {
        let q = FieldQuery::parse(&query).map_err(anyhow_err)?;
        let (conn, src) = open_build(&build_id)?;
        let limit = limit.unwrap_or(1000).clamp(1, 20_000);
        if let Some(older) = since {
            let db = compare_db(&older, &build_id)?;
            let cmp = compare::open_read(&db).map_err(anyhow_err)?;
            return fieldquery::run_changed(&cmp, &conn, &q, limit).map_err(anyhow_err);
        }
        let request_id = request_id.unwrap_or_default();
        let cancel = Arc::new(AtomicBool::new(false));
        jobslot::clear(&FIELD_RUNS, |runs| {
            runs.push((request_id.clone(), cancel.clone()));
        });
        let _registered = jobslot::Guard::new(|_| {
            jobslot::clear(&FIELD_RUNS, |runs| {
                runs.retain(|(_, c)| !Arc::ptr_eq(c, &cancel));
            });
        });
        let last = Mutex::new(std::time::Instant::now());
        let progress = |done: usize, total: usize| {
            let mut t = last.lock().unwrap_or_else(|e| e.into_inner());
            if t.elapsed() >= std::time::Duration::from_millis(150) || done == total {
                *t = std::time::Instant::now();
                let _ = app.emit(
                    FIELD_EVENT,
                    FieldEvent {
                        request_id: request_id.clone(),
                        build_id: build_id.clone(),
                        done,
                        total,
                    },
                );
            }
        };
        fieldquery::run(&conn, &src, &q, limit, &cancel, &progress).map_err(anyhow_err)
    })
    .await
}

/// Stops one field query, or every running one when no id is given.
#[tauri::command]
fn field_query_cancel(request_id: Option<String>) {
    jobslot::clear(&FIELD_RUNS, |runs| {
        for (id, cancel) in runs.iter() {
            if request_id.as_ref().is_none_or(|r| r == id) {
                cancel.store(true, Ordering::Relaxed);
            }
        }
    });
}

/// The fields of a group from a sample of its files, for the query builder.
#[tauri::command]
async fn group_fields(
    build_id: String,
    group: String,
    sample: Option<usize>,
) -> CmdResult<fieldquery::GroupFields> {
    blocking(move || {
        let (conn, src) = open_build(&build_id)?;
        fieldquery::group_fields(&conn, &src, &group, sample.unwrap_or(400).clamp(1, 5000))
            .map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
async fn files_with_string(
    build_id: String,
    value: String,
    limit: Option<usize>,
) -> CmdResult<Vec<entity::InRef>> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        entity::files_with_string(&conn, &value, limit.unwrap_or(500).min(5000)).map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
async fn group_counts(build_id: String) -> CmdResult<Vec<entity::GroupCount>> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        entity::group_counts(&conn).map_err(anyhow_err)
    })
    .await
}

/// Children of one node of an export file (a page at a time), with links resolved against the index.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn json_children(
    docs: State<'_, Arc<DocCache>>,
    build_id: String,
    sno: i64,
    pointer: Vec<String>,
    offset: Option<usize>,
    limit: Option<usize>,
    clean: Option<bool>,
    depth: Option<u32>,
) -> CmdResult<doc::Children> {
    let docs = docs.inner().clone();
    blocking(move || {
        let (conn, root) = open_build(&build_id)?;
        let file = file_of(&conn, sno)?;
        let doc = docs.open(&root, &file.relpath).map_err(anyhow_err)?;
        let mut children = doc
            .children(
                &pointer,
                &ChildOptions {
                    offset: offset.unwrap_or(0),
                    limit: limit.unwrap_or(500).clamp(1, 5000),
                    clean: clean.unwrap_or(true),
                    depth: depth.unwrap_or(1).clamp(1, 64),
                    budget: 20_000,
                },
            )
            .map_err(anyhow_err)?;
        entity::resolve_links(&conn, Some(file.id), &mut children.nodes).map_err(anyhow_err)?;
        placement::describe_markers(&conn, &root, &mut children.nodes).map_err(anyhow_err)?;
        Ok(children)
    })
    .await
}

/// Raw lines of an export file, for the raw view.
#[tauri::command]
async fn json_lines(
    docs: State<'_, Arc<DocCache>>,
    build_id: String,
    sno: i64,
    start: usize,
    count: usize,
) -> CmdResult<doc::Lines> {
    let docs = docs.inner().clone();
    blocking(move || {
        let (conn, root) = open_build(&build_id)?;
        let file = file_of(&conn, sno)?;
        let doc = docs.open(&root, &file.relpath).map_err(anyhow_err)?;
        Ok(doc.lines(start, count.min(5000)))
    })
    .await
}

/// The pointer of a GameBalance row (by name) or a MarkerSet marker (by nID) inside a file.
#[tauri::command]
async fn json_find(
    docs: State<'_, Arc<DocCache>>,
    build_id: String,
    sno: i64,
    row: Option<String>,
    marker: Option<i64>,
) -> CmdResult<Option<Vec<String>>> {
    let docs = docs.inner().clone();
    blocking(move || {
        let (conn, root) = open_build(&build_id)?;
        let file = file_of(&conn, sno)?;
        let doc = docs.open(&root, &file.relpath).map_err(anyhow_err)?;
        let found = match (row, marker) {
            (Some(name), _) => doc.find_row(&name),
            (None, Some(nid)) => doc.find_marker(nid),
            (None, None) => Ok(None),
        };
        found.map_err(anyhow_err)
    })
    .await
}

/// What gates one marker of a MarkerSet: conditions, lock, linked markers, the set's condition.
#[tauri::command]
async fn marker_gates(
    docs: State<'_, Arc<DocCache>>,
    build_id: String,
    sno: i64,
    nid: i64,
) -> CmdResult<Option<placement::MarkerGates>> {
    let docs = docs.inner().clone();
    blocking(move || {
        let (conn, root) = open_build(&build_id)?;
        let file = file_of(&conn, sno)?;
        let doc = docs.open(&root, &file.relpath).map_err(anyhow_err)?;
        placement::GateSet::parse(doc.text())
            .and_then(|set| set.gates(&conn, nid))
            .map_err(anyhow_err)
    })
    .await
}

/// Every row of a GameBalance table with its reader counts.
#[tauri::command]
async fn entity_rows(build_id: String, sno: i64) -> CmdResult<Vec<entity::RowIn>> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        let file = file_of(&conn, sno)?;
        entity::incoming_rows(&conn, file.id).map_err(anyhow_err)
    })
    .await
}

/// The files that read one row of a GameBalance table.
#[tauri::command]
async fn row_readers(
    build_id: String,
    sno: i64,
    row: String,
    limit: Option<usize>,
) -> CmdResult<Vec<entity::InRef>> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        let file = file_of(&conn, sno)?;
        let Some((gbid, gb_type)) = entity::row_key(&conn, file.id, &row).map_err(anyhow_err)?
        else {
            return Ok(Vec::new());
        };
        entity::row_readers(&conn, gbid, gb_type, limit.unwrap_or(500).clamp(1, 5000))
            .map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
async fn graph_slice(
    build_id: String,
    request: graph::GraphRequest,
) -> CmdResult<graph::GraphSlice> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        graph::slice(&conn, &request).map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
async fn graph_path(build_id: String, request: graph::PathRequest) -> CmdResult<graph::PathResult> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        graph::path(&conn, &request).map_err(anyhow_err)
    })
    .await
}

/// True when `path` is inside an export folder of a registered build (those are read-only inputs).
fn inside_build_folder(path: &Path) -> bool {
    let Ok(dir) = builds_dir() else {
        return false;
    };
    // Windows paths compare case-insensitively; `Path::starts_with` matches whole components.
    let lower = PathBuf::from(path.to_string_lossy().to_lowercase());
    registry::list(&dir).iter().any(|b| {
        [&b.root, &b.folder]
            .iter()
            .any(|f| !f.is_empty() && lower.starts_with(Path::new(&f.to_lowercase())))
    })
}

/// Kinds of file the save dialog writes: (dialog title, filter name, extension).
fn export_kind(kind: &str) -> Option<(&'static str, &'static str, &'static str)> {
    match kind {
        "png" => Some(("Save image", "PNG image", "png")),
        "svg" => Some(("Save image", "SVG image", "svg")),
        "md" => Some(("Save Markdown", "Markdown", "md")),
        "csv" => Some(("Save CSV", "CSV", "csv")),
        "json" => Some(("Save file", "Horadric Codex file", "json")),
        "txt" => Some(("Save text", "Text", "txt")),
        _ => None,
    }
}

/// True when `bytes` look like a file of that kind (the UI only ever sends these).
fn export_bytes_ok(ext: &str, bytes: &[u8]) -> bool {
    match ext {
        "png" => bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]),
        "svg" => std::str::from_utf8(bytes).is_ok_and(|s| {
            let t = s.trim_start();
            t.starts_with("<svg") || t.starts_with("<?xml")
        }),
        "md" | "csv" | "txt" => std::str::from_utf8(bytes).is_ok(),
        "json" => serde_json::from_slice::<serde_json::Value>(bytes).is_ok(),
        _ => false,
    }
}

/// The file name the UI suggests (percent-encoded), cut down to safe characters.
fn suggested_name(request: &tauri::ipc::Request<'_>, fallback: &str) -> String {
    request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(|v| {
            v.replace("%20", " ")
                .chars()
                .filter(|c| c.is_alphanumeric() || " ._-()".contains(*c))
                .collect::<String>()
        })
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| fallback.to_owned())
}

/// Asks where to save, then writes the bytes there (never into an export folder). None when cancelled.
async fn save_export(
    app: AppHandle,
    bytes: Vec<u8>,
    name: String,
    kind: &'static str,
) -> CmdResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let (title, filter, ext) = export_kind(kind).ok_or("Unknown file kind.")?;
    if !export_bytes_ok(ext, &bytes) {
        return Err(format!("That isn't a {filter} file."));
    }
    blocking(move || {
        let Some(picked) = app
            .dialog()
            .file()
            .set_title(title)
            .set_file_name(&name)
            .add_filter(filter, &[ext])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let mut path = picked.into_path().map_err(err)?;
        if path
            .extension()
            .is_none_or(|e| !e.eq_ignore_ascii_case(ext))
        {
            path.set_extension(ext);
        }
        if inside_build_folder(&path) {
            return Err(
                "Export folders are read-only for Horadric Codex. Choose a different folder."
                    .into(),
            );
        }
        std::fs::write(&path, &bytes).map_err(err)?;
        Ok(Some(path.display().to_string()))
    })
    .await
}

/// Saves an exported PNG (sent as raw bytes) where the user chooses in a save dialog.
#[tauri::command]
async fn save_png(app: AppHandle, request: tauri::ipc::Request<'_>) -> CmdResult<Option<String>> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the image as raw bytes.".into());
    };
    let name = suggested_name(&request, "graph.png");
    save_export(app, bytes.clone(), name, "png").await
}

/// Saves an exported file (raw bytes; `x-file-kind`: png, svg or md) where the user chooses.
#[tauri::command]
async fn save_file(app: AppHandle, request: tauri::ipc::Request<'_>) -> CmdResult<Option<String>> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the file as raw bytes.".into());
    };
    let kind = request
        .headers()
        .get("x-file-kind")
        .and_then(|v| v.to_str().ok())
        .and_then(|k| export_kind(k).map(|(_, _, ext)| ext))
        .ok_or("Unknown file kind.")?;
    let name = suggested_name(&request, &format!("export.{kind}"));
    save_export(app, bytes.clone(), name, kind).await
}

/// A text file the user picked to import.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct UserFile {
    name: String,
    text: String,
}

/// Largest file an import reads.
const USER_FILE_MAX: u64 = 32 << 20;

/// Asks for a file to import (`kind`: table = CSV/TSV/text, text = text/Markdown, json = a Horadric Codex file) and
/// returns its text. The file is only read. None when cancelled.
#[tauri::command]
async fn open_user_file(app: AppHandle, kind: String) -> CmdResult<Option<UserFile>> {
    use tauri_plugin_dialog::DialogExt;
    let (title, filter, exts): (&str, &str, &[&str]) = match kind.as_str() {
        "table" => ("Import a table", "CSV, TSV or text", &["csv", "tsv", "txt"]),
        "text" => ("Import text", "Text", &["txt", "md"]),
        "json" => ("Import a file", "Horadric Codex file", &["json"]),
        _ => return Err("Unknown file kind.".into()),
    };
    blocking(move || {
        let Some(picked) = app
            .dialog()
            .file()
            .set_title(title)
            .add_filter(filter, exts)
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = picked.into_path().map_err(err)?;
        let size = std::fs::metadata(&path).map_err(err)?.len();
        if size > USER_FILE_MAX {
            return Err(format!(
                "That file is {} MB; imports take up to {} MB.",
                size >> 20,
                USER_FILE_MAX >> 20
            ));
        }
        let bytes = std::fs::read(&path).map_err(err)?;
        let text = String::from_utf8(bytes)
            .map_err(|_| "That file isn't plain text (UTF-8).".to_string())?;
        let text = match text.strip_prefix('\u{feff}') {
            Some(rest) => rest.to_owned(),
            None => text,
        };
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        Ok(Some(UserFile { name, text }))
    })
    .await
}

/// Where a saved graph layout lives: `<home>/layouts/<build id>/<sno>.json`.
fn layout_path(build_id: &str, sno: i64) -> CmdResult<PathBuf> {
    checked_id(build_id)?;
    let home = paths::app_data_dir().ok_or("Can't find the app data folder.")?;
    Ok(home
        .join("layouts")
        .join(build_id)
        .join(format!("{sno}.json")))
}

/// The layout saved for a graph's starting file, if any.
#[tauri::command]
async fn graph_layout_load(build_id: String, sno: i64) -> CmdResult<Option<serde_json::Value>> {
    blocking(move || {
        let path = layout_path(&build_id, sno)?;
        match std::fs::read(&path) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(err(e)),
        }
    })
    .await
}

/// Saves a graph layout (node positions, pins, expansions, camera) for its starting file.
#[tauri::command]
async fn graph_layout_save(build_id: String, sno: i64, layout: serde_json::Value) -> CmdResult<()> {
    blocking(move || {
        let path = layout_path(&build_id, sno)?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(err)?;
        }
        codex_core::util::write_atomic(&path, &serde_json::to_vec(&layout).map_err(err)?)
            .map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
async fn graph_layout_delete(build_id: String, sno: i64) -> CmdResult<()> {
    blocking(move || {
        let path = layout_path(&build_id, sno)?;
        match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(err(e)),
            _ => Ok(()),
        }
    })
    .await
}

/// The Logic view of a file: a condition tree, a quest flow, a world's entrances, or the conditions inside it.
#[tauri::command]
async fn entity_logic(
    cache: State<'_, Arc<PlacementCache>>,
    build_id: String,
    sno: i64,
) -> CmdResult<Option<logic::LogicView>> {
    let cache = cache.inner().clone();
    blocking(move || {
        let (conn, root) = open_build(&build_id)?;
        let home = paths::app_data_dir();
        logic::logic_for(&conn, &root, home.as_deref(), &cache, sno).map_err(anyhow_err)
    })
    .await
}

/// The Logic view of a file as plain text (what `hcodex logic --text` prints), for notebooks.
#[tauri::command]
async fn entity_logic_text(
    cache: State<'_, Arc<PlacementCache>>,
    build_id: String,
    sno: i64,
) -> CmdResult<Option<String>> {
    let cache = cache.inner().clone();
    blocking(move || {
        let (conn, root) = open_build(&build_id)?;
        let home = paths::app_data_dir();
        let view =
            logic::logic_for(&conn, &root, home.as_deref(), &cache, sno).map_err(anyhow_err)?;
        Ok(view.map(|v| logic::plain_view(&v)))
    })
    .await
}

fn app_home() -> CmdResult<PathBuf> {
    paths::app_data_dir().ok_or_else(|| "Can't find the app data folder.".to_owned())
}

// ---- Glyph maps (Textures symbol tools) ----

#[tauri::command]
async fn glyphs_list() -> CmdResult<Vec<codex_core::glyphs::GlyphMap>> {
    blocking(move || codex_core::glyphs::list(&app_home()?).map_err(anyhow_err)).await
}

#[tauri::command]
async fn glyphs_save(map: codex_core::glyphs::GlyphMap) -> CmdResult<codex_core::glyphs::GlyphMap> {
    blocking(move || codex_core::glyphs::save(&app_home()?, map).map_err(anyhow_err)).await
}

#[tauri::command]
async fn glyphs_delete(id: String) -> CmdResult<()> {
    blocking(move || codex_core::glyphs::remove(&app_home()?, &id).map_err(anyhow_err)).await
}

#[tauri::command]
async fn glyphs_import(text: String) -> CmdResult<codex_core::glyphs::GlyphMap> {
    blocking(move || codex_core::glyphs::import(&app_home()?, &text).map_err(anyhow_err)).await
}

#[tauri::command]
async fn glyphs_export(map: codex_core::glyphs::GlyphMap) -> CmdResult<String> {
    blocking(move || codex_core::glyphs::export(&map).map_err(anyhow_err)).await
}

// ---- Your pins ----

#[tauri::command]
async fn pins_list() -> CmdResult<Vec<codex_core::pins::PinLayer>> {
    blocking(move || codex_core::pins::list(&app_home()?).map_err(anyhow_err)).await
}

#[tauri::command]
async fn pins_save(layer: codex_core::pins::PinLayer) -> CmdResult<codex_core::pins::PinLayer> {
    blocking(move || codex_core::pins::save(&app_home()?, layer).map_err(anyhow_err)).await
}

#[tauri::command]
async fn pins_delete(id: String) -> CmdResult<()> {
    blocking(move || codex_core::pins::remove(&app_home()?, &id).map_err(anyhow_err)).await
}

/// Saves an exported layer file's text as a new layer.
#[tauri::command]
async fn pins_import(text: String) -> CmdResult<codex_core::pins::PinLayer> {
    blocking(move || codex_core::pins::import(&app_home()?, &text).map_err(anyhow_err)).await
}

/// A layer as the text of one file to share.
#[tauri::command]
async fn pins_export(layer: codex_core::pins::PinLayer) -> CmdResult<String> {
    blocking(move || codex_core::pins::export(&layer).map_err(anyhow_err)).await
}

/// Matches pin keys (place names, file names, coordinates) to spots; `world` places bare coordinates.
#[tauri::command]
async fn pins_match(
    cache: State<'_, Arc<PlacementCache>>,
    build_id: String,
    keys: Vec<String>,
    world: Option<i64>,
) -> CmdResult<Vec<codex_core::pins::RowMatch>> {
    let cache = cache.inner().clone();
    blocking(move || {
        let (conn, root) = open_build(&build_id)?;
        let globals = placement::global_markers_of(&conn, &root, &cache).map_err(anyhow_err)?;
        codex_core::pins::match_rows(
            &conn,
            &root,
            globals.as_deref().map(Vec::as_slice),
            world,
            &keys,
        )
        .map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
async fn notebook_list() -> CmdResult<Vec<notebook::NotebookInfo>> {
    blocking(move || notebook::list(&app_home()?).map_err(anyhow_err)).await
}

#[tauri::command]
async fn notebook_load(id: String) -> CmdResult<Option<serde_json::Value>> {
    blocking(move || notebook::load(&app_home()?, &id).map_err(anyhow_err)).await
}

#[tauri::command]
async fn notebook_save(id: String, notebook: serde_json::Value) -> CmdResult<()> {
    blocking(move || notebook::save(&app_home()?, &id, &notebook).map_err(anyhow_err)).await
}

#[tauri::command]
async fn notebook_delete(id: String) -> CmdResult<()> {
    blocking(move || notebook::delete(&app_home()?, &id).map_err(anyhow_err)).await
}

/// Stores a PNG (raw bytes; `x-notebook-id` names the notebook) and returns its image name.
#[tauri::command]
async fn notebook_image_add(request: tauri::ipc::Request<'_>) -> CmdResult<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the image as raw bytes.".into());
    };
    let id = request
        .headers()
        .get("x-notebook-id")
        .and_then(|v| v.to_str().ok())
        .ok_or("Which notebook?")?
        .to_owned();
    let bytes = bytes.clone();
    blocking(move || notebook::add_image(&app_home()?, &id, &bytes).map_err(anyhow_err)).await
}

#[tauri::command]
async fn notebook_image(id: String, name: String) -> CmdResult<tauri::ipc::Response> {
    blocking(move || {
        notebook::image(&app_home()?, &id, &name)
            .map(tauri::ipc::Response::new)
            .map_err(anyhow_err)
    })
    .await
}

/// Saves a notebook's Markdown where the user picks, with its images in a folder beside it.
#[tauri::command]
async fn notebook_export(
    app: AppHandle,
    id: String,
    markdown: String,
    file_name: String,
) -> CmdResult<Option<notebook::Exported>> {
    use tauri_plugin_dialog::DialogExt;
    let name: String = file_name
        .chars()
        .filter(|c| c.is_alphanumeric() || " ._-()".contains(*c))
        .collect();
    let name = if name.trim().is_empty() {
        "notebook.md".to_owned()
    } else {
        name
    };
    blocking(move || {
        let Some(picked) = app
            .dialog()
            .file()
            .set_title("Save notebook as Markdown")
            .set_file_name(&name)
            .add_filter("Markdown", &["md"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let mut path = picked.into_path().map_err(err)?;
        if path
            .extension()
            .is_none_or(|e| !e.eq_ignore_ascii_case("md"))
        {
            path.set_extension("md");
        }
        if inside_build_folder(&path) {
            return Err(
                "Export folders are read-only for Horadric Codex. Choose a different folder."
                    .into(),
            );
        }
        notebook::export(&app_home()?, &id, &markdown, &path)
            .map(Some)
            .map_err(anyhow_err)
    })
    .await
}

/// Condition trees for Condition files shown next to what uses them (placements, global markers).
#[tauri::command]
async fn condition_trees(
    build_id: String,
    snos: Vec<i64>,
) -> CmdResult<Vec<logic::ConditionEntry>> {
    blocking(move || {
        let (conn, root) = open_build(&build_id)?;
        let home = paths::app_data_dir();
        let snos: Vec<i64> = snos.into_iter().take(200).collect();
        Ok(logic::conditions_for(&conn, &root, home.as_deref(), &snos))
    })
    .await
}

/// Settings → Compare noise rules: the built-in rules and the user's changes.
#[tauri::command]
fn noise_rules() -> NoiseView {
    noise::view(&noise::active())
}

/// Saves the user's changes to the noise rules. Compares redo their field diffs on the next run.
#[tauri::command]
fn noise_rules_save(settings: NoiseSettings) -> CmdResult<NoiseView> {
    let home = paths::app_data_dir().ok_or("Can't find the app data folder.")?;
    let rules = noise::save(&home, &settings).map_err(anyhow_err)?;
    Ok(noise::view(&rules))
}

/// Every enum name in use (seeds, the build's enum files, the user's names), for the Settings editor.
#[tauri::command]
async fn enum_table(build_id: Option<String>) -> CmdResult<Vec<enums::EnumGroup>> {
    blocking(move || {
        let root = match build_id {
            Some(id) => Some(open_build(&id)?.1),
            None => None,
        };
        let home = paths::app_data_dir();
        Ok(EnumTable::load(home.as_deref(), root.as_ref()).groups())
    })
    .await
}

/// Names an enum value, or (with no name) drops the user's name so the inferred one shows again.
#[tauri::command]
async fn set_enum_name(
    key: String,
    value: i64,
    name: Option<String>,
    note: Option<String>,
) -> CmdResult<()> {
    blocking(move || {
        let home = paths::app_data_dir().ok_or_else(|| {
            "Can't find the app data folder (LOCALAPPDATA is not set).".to_owned()
        })?;
        enums::set_override(&home, &key, value, name.as_deref(), note.as_deref())
            .map_err(anyhow_err)
    })
    .await
}

/// Where a file is placed: a page of the MarkerSets that place it, and global markers involving it.
#[tauri::command]
async fn entity_placements(
    cache: State<'_, Arc<PlacementCache>>,
    build_id: String,
    sno: i64,
    offset: Option<i64>,
    limit: Option<i64>,
) -> CmdResult<placement::Placements> {
    let cache = cache.inner().clone();
    blocking(move || {
        let (conn, root) = open_build(&build_id)?;
        placement::placements(
            &conn,
            &root,
            &cache,
            sno,
            offset.unwrap_or(0).max(0),
            limit.unwrap_or(50).clamp(1, 200),
        )
        .map_err(anyhow_err)
    })
    .await
}

// ---- Detective (M5) ----

/// The SNO ids next to one (exported or not); KEY is an id, Group/Name or a name. `vs` marks ids an older build
/// doesn't know.
#[tauri::command]
async fn detective_neighbours(
    build_id: String,
    key: String,
    count: Option<usize>,
    group: Option<String>,
    vs: Option<String>,
) -> CmdResult<detective::Neighbours> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        let sno = match key.trim().parse::<i64>() {
            Ok(n) => n,
            Err(_) => entity::resolve(&conn, &key)
                .map_err(anyhow_err)?
                .ok_or_else(|| format!("No file matches '{}'.", key.trim()))?,
        };
        let older = match vs.as_deref() {
            Some(v) if v != build_id => Some(open_build(v)?.0),
            _ => None,
        };
        detective::neighbours(
            &conn,
            sno,
            count.unwrap_or(25),
            group.as_deref(),
            older.as_ref(),
        )
        .map_err(anyhow_err)
    })
    .await
}

/// Every file holding a number, a page at a time, with the fields holding it.
#[tauri::command]
async fn detective_values(
    build_id: String,
    value: String,
    group: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> CmdResult<detective::ValueHits> {
    blocking(move || {
        let (conn, root) = open_build(&build_id)?;
        detective::value_files(
            &conn,
            &root,
            &value,
            group.as_deref(),
            offset.unwrap_or(0),
            limit.unwrap_or(50),
        )
        .map_err(anyhow_err)
    })
    .await
}

/// Designer variables of a build, flagged against an older build when `vs` is given.
#[tauri::command]
async fn detective_variables(
    build_id: String,
    vs: Option<String>,
) -> CmdResult<codex_core::variables::VariablesReport> {
    blocking(move || {
        let (conn, src) = open_build(&build_id)?;
        let older = match vs.as_deref() {
            Some(v) if v != build_id => Some(open_build(v)?),
            _ => None,
        };
        let home = paths::app_data_dir();
        let enums = EnumTable::load(home.as_deref(), Some(&src));
        codex_core::variables::report(&conn, &src, &enums, older.as_ref().map(|(c, s)| (c, s)))
            .map_err(anyhow_err)
    })
    .await
}

/// Everything that depends on the real-world clock (Detective → Calendar).
#[tauri::command]
async fn detective_calendar(build_id: String) -> CmdResult<codex_core::calendar::CalendarReport> {
    blocking(move || {
        let (conn, src) = open_build(&build_id)?;
        let home = paths::app_data_dir();
        let enums = EnumTable::load(home.as_deref(), Some(&src));
        codex_core::calendar::report(&conn, &src, &enums).map_err(anyhow_err)
    })
    .await
}

type DormantKey = (String, Option<i64>, Option<String>, Option<i64>);
/// The last dormant report, so filters and pages don't re-read every marker set.
static DORMANT: std::sync::Mutex<Option<(DormantKey, codex_core::dormant::DormantReport)>> =
    std::sync::Mutex::new(None);

/// Placed markers waiting on a condition, each with a verdict (Detective → Dormant).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn detective_dormant(
    build_id: String,
    vs: Option<String>,
    verdict: Option<String>,
    new_only: bool,
    watch: Option<String>,
    text: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> CmdResult<codex_core::dormant::DormantPage> {
    use codex_core::dormant;
    blocking(move || {
        let dir = builds_dir()?;
        let stamp = |id: &str| -> CmdResult<Option<i64>> {
            Ok(registry::info(&dir, checked_id(id)?)
                .map_err(anyhow_err)?
                .indexed_at)
        };
        let key: DormantKey = (
            build_id.clone(),
            stamp(&build_id)?,
            vs.clone(),
            match vs.as_deref() {
                Some(v) => stamp(v)?,
                None => None,
            },
        );
        let cached = DORMANT.lock().ok().and_then(|c| {
            c.as_ref()
                .filter(|(k, _)| *k == key)
                .map(|(_, r)| r.clone())
        });
        let mut r = match cached {
            Some(r) => r,
            None => {
                let (conn, src) = open_build(&build_id)?;
                let home = paths::app_data_dir();
                let enums = EnumTable::load(home.as_deref(), Some(&src));
                let older = match vs.as_deref() {
                    Some(v) => {
                        let label = registry::info(&dir, checked_id(v)?)
                            .map_err(anyhow_err)?
                            .label;
                        Some((label, open_build(v)?.0))
                    }
                    None => None,
                };
                let r = dormant::report(
                    &conn,
                    &src,
                    &enums,
                    older.as_ref().map(|(l, c)| (l.as_str(), c)),
                )
                .map_err(anyhow_err)?;
                if let Ok(mut c) = DORMANT.lock() {
                    *c = Some((key, r.clone()));
                }
                r
            }
        };
        let pattern = match watch.as_deref() {
            Some(name) => {
                let home = paths::app_data_dir().ok_or("no app data folder")?;
                let list = codex_core::reports::read_watch_lists(&home)
                    .map_err(anyhow_err)?
                    .into_iter()
                    .find(|l| l.name == name)
                    .ok_or_else(|| format!("no watch list called {name}"))?;
                Some(codex_core::reports::compile(&list.pattern).map_err(anyhow_err)?)
            }
            None => None,
        };
        dormant::filter(
            &mut r,
            verdict.as_deref().and_then(dormant::Verdict::parse),
            new_only,
            pattern.as_ref(),
            text.as_deref(),
        );
        Ok(dormant::page(r, offset.unwrap_or(0), limit.unwrap_or(200)))
    })
    .await
}

/// Builds the build's name links in the background (the top bar picked it), so its first graph or Referenced by
/// doesn't wait for them. Returns at once; a failure is only logged.
#[tauri::command]
fn warm_build(build_id: String) {
    std::thread::spawn(move || {
        let warm = || -> anyhow::Result<()> {
            let (conn, _) = open_build(&build_id).map_err(anyhow::Error::msg)?;
            let rules = codex_core::dungeon::LinkRules::load(paths::app_data_dir().as_deref())?;
            codex_core::implied::cached(&conn, rules)?;
            Ok(())
        };
        if let Err(e) = warm() {
            log::debug!(target: "graph", "no warm-up for {build_id}: {e:#}");
        }
    });
}

/// Files tied to this one only by matching names (Referenced by → Also linked by name).
#[tauri::command]
async fn entity_implied(
    build_id: String,
    sno: i64,
) -> CmdResult<Vec<codex_core::implied::ImpliedRow>> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        let rules = codex_core::dungeon::LinkRules::load(paths::app_data_dir().as_deref())
            .map_err(anyhow_err)?;
        let map = codex_core::implied::cached(&conn, rules).map_err(anyhow_err)?;
        codex_core::implied::rows_for(&conn, &map, sno).map_err(anyhow_err)
    })
    .await
}

/// Everything placed near a spot (Map → What's near this?, Placements → What's near this?).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn map_near_spot(
    build_id: String,
    world: Option<i64>,
    scene: Option<i64>,
    at: [f64; 3],
    radius: Option<f64>,
    anchor_set: Option<i64>,
    anchor_nid: Option<i64>,
) -> CmdResult<codex_core::nearspot::NearSpot> {
    blocking(move || {
        let (conn, src) = open_build(&build_id)?;
        let q = codex_core::nearspot::SpotQuery {
            world,
            scene,
            at,
            radius: radius.unwrap_or(codex_core::nearspot::DEFAULT_RADIUS),
            anchor: anchor_set.zip(anchor_nid),
        };
        codex_core::nearspot::near(&conn, &src, &q).map_err(anyhow_err)
    })
    .await
}

/// What makes a file unusual: rare fields, rare words, lists sized unlike its closest siblings (file page → Unusual).
#[tauri::command]
async fn entity_unusual(
    build_id: String,
    sno: i64,
) -> CmdResult<codex_core::unusual::UnusualReport> {
    blocking(move || {
        let (conn, src) = open_build(&build_id)?;
        codex_core::unusual::report(&conn, &src, sno).map_err(anyhow_err)
    })
    .await
}

/// Markers on one spot picked by condition, in a MarkerSet or the sets placing an Actor (file page → Versions).
#[tauri::command]
async fn entity_versions(
    build_id: String,
    sno: i64,
) -> CmdResult<codex_core::versions::VersionsReport> {
    blocking(move || {
        let (conn, src) = open_build(&build_id)?;
        let home = paths::app_data_dir();
        let enums = EnumTable::load(home.as_deref(), Some(&src));
        codex_core::versions::for_file(&conn, &src, &enums, sno).map_err(anyhow_err)
    })
    .await
}

/// Quest steps that wait for an emote (Detective → Emotes).
#[tauri::command]
async fn detective_emotes(build_id: String) -> CmdResult<codex_core::emotes::EmotesReport> {
    blocking(move || {
        let (conn, src) = open_build(&build_id)?;
        let home = paths::app_data_dir();
        let enums = EnumTable::load(home.as_deref(), Some(&src));
        codex_core::emotes::report(&conn, &src, &enums).map_err(anyhow_err)
    })
    .await
}

/// Text with no sender in the client (Detective → Server text).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn detective_server_text(
    build_id: String,
    text: Option<String>,
    list: Option<String>,
    no_sender: bool,
    templates: bool,
    new_since: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> CmdResult<codex_core::servertext::ServerTextReport> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        let dir = builds_dir()?;
        let earlier: Vec<(String, Connection)> = codex_core::history::open_earlier(&dir, &build_id)
            .into_iter()
            .map(|(b, c)| (b.label, c))
            .collect();
        let new_since = match new_since.as_deref() {
            Some(id) => Some(
                registry::info(&dir, checked_id(id)?)
                    .map_err(anyhow_err)?
                    .label,
            ),
            None => None,
        };
        let q = codex_core::servertext::TextQuery {
            text,
            list,
            no_sender,
            templates,
            new_since,
            offset: offset.unwrap_or(0),
            limit: limit.unwrap_or(200),
        };
        codex_core::servertext::report(&conn, &earlier, &q).map_err(anyhow_err)
    })
    .await
}

/// References that point at no exported file, most used first.
#[tauri::command]
async fn detective_dangling(
    build_id: String,
    status: Option<String>,
    group: Option<String>,
    text: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> CmdResult<detective::DanglingReport> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        detective::dangling(
            &conn,
            status.as_deref(),
            group.as_deref(),
            text.as_deref(),
            offset.unwrap_or(0),
            limit.unwrap_or(100),
        )
        .map_err(anyhow_err)
    })
    .await
}

/// Quest callbacks by event type with their parameter, quest, phase and condition (Detective → Triggers).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn detective_triggers(
    build_id: String,
    events: Option<Vec<i64>>,
    param: Option<String>,
    quest: Option<String>,
    vs: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> CmdResult<codex_core::triggers::Census> {
    blocking(move || {
        let (conn, src) = open_build(&build_id)?;
        let older = match vs.as_deref() {
            Some(v) if v != build_id => Some(open_build(v)?),
            _ => None,
        };
        let home = paths::app_data_dir();
        let enums = EnumTable::load(home.as_deref(), Some(&src));
        let q = codex_core::triggers::TriggerQuery {
            events: events.unwrap_or_default(),
            param,
            quest,
            offset: offset.unwrap_or(0),
            limit: limit.unwrap_or(100),
        };
        codex_core::triggers::census(&conn, &src, &enums, &q, older.as_ref().map(|(c, s)| (c, s)))
            .map_err(anyhow_err)
    })
    .await
}

/// Files nothing references, per group, and a page of them.
#[tauri::command]
async fn detective_orphans(
    build_id: String,
    group: Option<String>,
    all: Option<bool>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> CmdResult<detective::Orphans> {
    blocking(move || {
        let (conn, _) = open_build(&build_id)?;
        detective::orphans(
            &conn,
            group.as_deref(),
            all.unwrap_or(false),
            offset.unwrap_or(0),
            limit.unwrap_or(200),
        )
        .map_err(anyhow_err)
    })
    .await
}

// ---- Compare (M3) ----

/// Field-diff jobs in progress, keyed by `a__b`.
#[derive(Default)]
struct CompareJobs {
    inner: Mutex<HashMap<String, CompareJob>>,
}

struct CompareJob {
    a: String,
    b: String,
    cancel: Arc<AtomicBool>,
    progress: Option<FieldProgress>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase", tag = "kind")]
enum CompareEvent {
    Progress {
        a: String,
        b: String,
        progress: FieldProgress,
    },
    Finished {
        a: String,
        b: String,
        progress: FieldProgress,
    },
    Failed {
        a: String,
        b: String,
        error: String,
    },
}

const COMPARE_EVENT: &str = "compare-event";

fn compare_dir() -> CmdResult<PathBuf> {
    compare::compare_dir().ok_or_else(|| "Can't find the app data folder.".to_owned())
}

/// The compare database of two builds, brought up to date with both indexes.
fn compare_db(a: &str, b: &str) -> CmdResult<PathBuf> {
    compare::ensure(
        &builds_dir()?,
        &compare_dir()?,
        checked_id(a)?,
        checked_id(b)?,
    )
    .map_err(anyhow_err)
}

/// Where a build's export files are read from (its folder, or its snapshot).
fn build_root(id: &str) -> CmdResult<Source> {
    let dir = builds_dir()?;
    let info = registry::info(&dir, checked_id(id)?).map_err(anyhow_err)?;
    Ok(registry::source(&dir, &info))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CompareJobRow {
    a: String,
    b: String,
    progress: Option<FieldProgress>,
}

/// Pairs the files of two builds (if not done yet) and counts the changes per group.
#[tauri::command]
async fn compare_summary(a: String, b: String) -> CmdResult<compare::Summary> {
    blocking(move || {
        let db = compare_db(&a, &b)?;
        compare::summary(
            &compare::open_read(&db).map_err(anyhow_err)?,
            &noise::active(),
        )
        .map_err(anyhow_err)
    })
    .await
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ChangeQuery {
    status: Option<String>,
    verdict: Option<String>,
    group: Option<String>,
    text: Option<String>,
    art: Option<bool>,
}

#[tauri::command]
async fn compare_changes(
    a: String,
    b: String,
    query: ChangeQuery,
    offset: Option<i64>,
    limit: Option<i64>,
) -> CmdResult<compare::ChangePage> {
    blocking(move || {
        let db = compare_db(&a, &b)?;
        let status = match query.status.as_deref() {
            Some(s) => {
                Some(compare::status::parse(s).ok_or_else(|| format!("Unknown status '{s}'."))?)
            }
            None => None,
        };
        let filter = compare::Filter {
            status,
            verdict: query.verdict,
            group: query.group,
            text: query.text,
            art: query.art.unwrap_or(false),
        };
        compare::changes(
            &compare::open_read(&db).map_err(anyhow_err)?,
            &filter,
            offset.unwrap_or(0).max(0),
            limit.unwrap_or(200).clamp(1, 1000),
        )
        .map_err(anyhow_err)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileCompare {
    #[serde(flatten)]
    diff: compare::FileDiff,
    /// StringList rows that differ, when the file has any.
    strings: Option<compare::StringDiff>,
}

/// Marker sets whose markers changed: gameplay changes only unless `all`.
#[tauri::command]
async fn compare_markers(
    a: String,
    b: String,
    all: Option<bool>,
    text: Option<String>,
) -> CmdResult<markerdiff::MarkerReport> {
    blocking(move || {
        let db = compare_db(&a, &b)?;
        let conn = compare::open_read(&db).map_err(anyhow_err)?;
        markerdiff::marker_report(&conn, !all.unwrap_or(false), text.as_deref()).map_err(anyhow_err)
    })
    .await
}

/// The marker comparison of one changed MarkerSet (`None` for other files).
#[tauri::command]
async fn compare_marker_file(
    a: String,
    b: String,
    id: i64,
) -> CmdResult<Option<markerdiff::MarkerFile>> {
    blocking(move || {
        let db = compare_db(&a, &b)?;
        markerdiff::marker_file(&compare::open_read(&db).map_err(anyhow_err)?, id)
            .map_err(anyhow_err)
    })
    .await
}

/// Every global marker (entrance, waypoint, cache) added, removed or changed between two builds.
#[tauri::command]
async fn compare_global_markers(a: String, b: String) -> CmdResult<markerdiff::GmReport> {
    blocking(move || {
        let (root_a, root_b) = (build_root(&a)?, build_root(&b)?);
        markerdiff::global_marker_changes(&root_a, &root_b).map_err(anyhow_err)
    })
    .await
}

/// Global marker changes grouped by field, with the odd ones out among siblings (Patterns view).
#[tauri::command]
async fn compare_gm_patterns(
    a: String,
    b: String,
    text: Option<String>,
) -> CmdResult<markerdiff::GmPatterns> {
    blocking(move || {
        let (root_a, root_b) = (build_root(&a)?, build_root(&b)?);
        markerdiff::global_marker_pattern_report(&root_a, &root_b, text.as_deref())
            .map_err(anyhow_err)
    })
    .await
}

/// The saved watch lists (named patterns over file names).
#[tauri::command]
async fn watch_lists() -> CmdResult<Vec<reports::WatchList>> {
    blocking(move || match paths::app_data_dir() {
        Some(home) => reports::read_watch_lists(&home).map_err(anyhow_err),
        None => Ok(Vec::new()),
    })
    .await
}

/// Adds or replaces a watch list, or removes it when `pattern` is missing. Returns the lists.
#[tauri::command]
async fn set_watch_list(
    name: String,
    pattern: Option<String>,
) -> CmdResult<Vec<reports::WatchList>> {
    blocking(move || {
        let home = paths::app_data_dir().ok_or_else(|| {
            "Can't find the app data folder (LOCALAPPDATA is not set).".to_owned()
        })?;
        reports::set_watch_list(&home, &name, pattern.as_deref()).map_err(anyhow_err)
    })
    .await
}

fn open_pair(a: &str, b: &str) -> CmdResult<(Connection, Connection, Connection)> {
    let db = compare_db(a, b)?;
    let dir = builds_dir()?;
    Ok((
        compare::open_read(&db).map_err(anyhow_err)?,
        schema::open_read(&registry::db_path(&dir, checked_id(a)?)).map_err(anyhow_err)?,
        schema::open_read(&registry::db_path(&dir, checked_id(b)?)).map_err(anyhow_err)?,
    ))
}

/// The files of both builds matching a pattern, sorted by what happened to them.
#[tauri::command]
async fn compare_watch(
    a: String,
    b: String,
    pattern: String,
    art: Option<bool>,
) -> CmdResult<reports::WatchReport> {
    blocking(move || {
        let (cmp, conn_a, conn_b) = open_pair(&a, &b)?;
        reports::watch_report(&cmp, &conn_a, &conn_b, &pattern, art.unwrap_or(false))
            .map_err(anyhow_err)
    })
    .await
}

/// One of the reference reports: unreferenced, newlyReferenced, refsChanged or newDangling.
#[tauri::command]
async fn compare_ref_report(
    a: String,
    b: String,
    kind: String,
    group: Option<String>,
    art: Option<bool>,
) -> CmdResult<reports::RefReport> {
    blocking(move || {
        let kind = reports::RefReportKind::parse(&kind)
            .ok_or_else(|| format!("Unknown report '{kind}'."))?;
        let (cmp, conn_a, conn_b) = open_pair(&a, &b)?;
        reports::ref_report(
            &cmp,
            &conn_a,
            &conn_b,
            kind,
            group.as_deref(),
            art.unwrap_or(false),
        )
        .map_err(anyhow_err)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatternQuery {
    group: Option<String>,
    text: Option<String>,
    art: Option<bool>,
    fields_only: Option<bool>,
}

/// The files with real changes grouped by what changed in them.
#[tauri::command]
async fn compare_patterns(
    a: String,
    b: String,
    query: PatternQuery,
) -> CmdResult<patterns::PatternReport> {
    blocking(move || {
        let db = compare_db(&a, &b)?;
        let filter = patterns::PatternFilter {
            group: query.group,
            text: query.text,
            art: query.art.unwrap_or(false),
            fields_only: query.fields_only.unwrap_or(false),
        };
        patterns::patterns(&compare::open_read(&db).map_err(anyhow_err)?, &filter)
            .map_err(anyhow_err)
    })
    .await
}

/// What the noise rules folded away, grouped by rule and field (Patterns → Show noise rules).
#[tauri::command]
async fn compare_noise_patterns(
    a: String,
    b: String,
    query: PatternQuery,
) -> CmdResult<patterns::NoiseReport> {
    blocking(move || {
        let db = compare_db(&a, &b)?;
        let filter = patterns::PatternFilter {
            group: query.group,
            text: query.text,
            art: query.art.unwrap_or(false),
            fields_only: false,
        };
        patterns::noise_patterns(&compare::open_read(&db).map_err(anyhow_err)?, &filter)
            .map_err(anyhow_err)
    })
    .await
}

/// One change with its field diff (computed now if the background pass hasn't reached it yet).
#[tauri::command]
async fn compare_file(a: String, b: String, id: i64) -> CmdResult<Option<FileCompare>> {
    blocking(move || {
        let db = compare_db(&a, &b)?;
        let Some(diff) = compare::diff_now(
            &db,
            &build_root(&a)?,
            &build_root(&b)?,
            id,
            &noise::active(),
        )
        .map_err(anyhow_err)?
        else {
            return Ok(None);
        };
        let dir = builds_dir()?;
        let conn_a = schema::open_read(&registry::db_path(&dir, &a)).map_err(anyhow_err)?;
        let conn_b = schema::open_read(&registry::db_path(&dir, &b)).map_err(anyhow_err)?;
        let strings = compare::string_diff(&conn_a, &conn_b, diff.change.sno_a, diff.change.sno_b)
            .map_err(anyhow_err)?;
        let has_rows = strings.unchanged > 0 || !strings.changes.is_empty();
        Ok(Some(FileCompare {
            diff,
            strings: has_rows.then_some(strings),
        }))
    })
    .await
}

/// The change recorded for a file (by SNO, in either build), if it differs between the two builds.
#[tauri::command]
async fn compare_change_for(a: String, b: String, sno: i64) -> CmdResult<Option<compare::Change>> {
    blocking(move || {
        let db = compare_db(&a, &b)?;
        compare::change_for_sno(&compare::open_read(&db).map_err(anyhow_err)?, sno)
            .map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
fn compare_jobs(jobs: State<CompareJobs>) -> CmdResult<Vec<CompareJobRow>> {
    Ok(jobs
        .inner
        .lock()
        .map_err(err)?
        .values()
        .map(|j| CompareJobRow {
            a: j.a.clone(),
            b: j.b.clone(),
            progress: j.progress.clone(),
        })
        .collect())
}

/// Starts the background field diff of two builds. Progress arrives as `compare-event` events.
#[tauri::command]
fn start_compare_fields(
    app: AppHandle,
    jobs: State<CompareJobs>,
    a: String,
    b: String,
) -> CmdResult<()> {
    let key = format!("{}__{}", checked_id(&a)?, checked_id(&b)?);
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut map = jobs.inner.lock().map_err(err)?;
        if map.contains_key(&key) {
            return Ok(());
        }
        map.insert(
            key.clone(),
            CompareJob {
                a: a.clone(),
                b: b.clone(),
                cancel: cancel.clone(),
                progress: None,
            },
        );
    }
    let job_key = key.clone();
    let guard = {
        let (app, key, a, b) = (app.clone(), key.clone(), a.clone(), b.clone());
        jobslot::Guard::new(move |panicked| {
            jobslot::clear(&app.state::<CompareJobs>().inner, |m| {
                m.remove(&key);
            });
            if panicked {
                let _ = app.emit(
                    COMPARE_EVENT,
                    CompareEvent::Failed {
                        a,
                        b,
                        error: jobslot::PANIC_MESSAGE.into(),
                    },
                );
            }
        })
    };
    std::thread::Builder::new()
        .name(format!("hc-compare-{key}"))
        .spawn(move || {
            let jobs = app.state::<CompareJobs>();
            let result = (|| -> CmdResult<FieldProgress> {
                let db = compare_db(&a, &b)?;
                let (root_a, root_b) = (build_root(&a)?, build_root(&b)?);
                let report = |p: &FieldProgress| {
                    if let Ok(mut map) = jobs.inner.lock()
                        && let Some(job) = map.get_mut(&job_key)
                    {
                        job.progress = Some(p.clone());
                    }
                    if matches!(p.phase, FieldPhase::Diffing | FieldPhase::Markers) {
                        let _ = app.emit(
                            COMPARE_EVENT,
                            CompareEvent::Progress {
                                a: a.clone(),
                                b: b.clone(),
                                progress: p.clone(),
                            },
                        );
                    }
                };
                let rules = noise::active();
                let req = compare::FieldRequest {
                    rules: &rules,
                    db_path: &db,
                    a_root: &root_a,
                    b_root: &root_b,
                    threads: None,
                };
                let fields = compare::run_fields(&req, &cancel, &report).map_err(anyhow_err)?;
                if fields.phase == FieldPhase::Cancelled {
                    return Ok(fields);
                }
                // then the markers of the modified marker sets
                markerdiff::run_markers(&req, &cancel, &report).map_err(anyhow_err)
            })();
            drop(guard);
            let event = match result {
                Ok(progress) => CompareEvent::Finished {
                    a: a.clone(),
                    b: b.clone(),
                    progress,
                },
                Err(error) => CompareEvent::Failed {
                    a: a.clone(),
                    b: b.clone(),
                    error,
                },
            };
            let _ = app.emit(COMPARE_EVENT, event);
        })
        .map_err(err)?;
    Ok(())
}

#[tauri::command]
fn cancel_compare_fields(jobs: State<CompareJobs>, a: String, b: String) -> CmdResult<()> {
    if let Some(job) = jobs.inner.lock().map_err(err)?.get(&format!("{a}__{b}")) {
        job.cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Recent activity log lines (those after `after`, or all that are kept).
#[tauri::command]
fn activity_log(after: Option<u64>) -> Vec<activity::Line> {
    activity::recent(after)
}

/// The window starts hidden so the page's splash is the first thing on screen; the page shows it once the
/// splash has painted. If the page never gets that far, show the window anyway.
const SHOW_WINDOW_FALLBACK: std::time::Duration = std::time::Duration::from_secs(4);

/// Re-applies Mica with an explicit light or dark tint matching the window's theme.
///
/// Mica takes its tint when the backdrop is set. Tauri sets it at window creation without a tint, so a
/// window that starts hidden (or changes theme later) can end up with dark controls on a light backdrop.
fn refresh_mica(window: &WebviewWindow) {
    let dark = window.theme().map(|t| t == Theme::Dark).unwrap_or(false);
    let effect = if dark {
        Effect::MicaDark
    } else {
        Effect::MicaLight
    };
    if let Err(e) = window.set_effects(EffectsBuilder::new().effect(effect).build()) {
        log::warn!("can't apply the Mica backdrop: {e}");
    }
}

/// Shows the main window (called by the page once the splash is on screen).
#[tauri::command]
fn show_window(window: WebviewWindow) -> CmdResult<()> {
    window.show().map_err(err)?;
    refresh_mica(&window);
    Ok(())
}

/// Sets the window's light/dark theme (`system` follows Windows) and the matching Mica tint. `grimoire` is dark,
/// with the window border in the theme's steel (the title bar is the page's own, so it follows the theme there).
#[tauri::command]
fn set_window_theme(window: WebviewWindow, mode: String) -> CmdResult<()> {
    let theme = match mode.as_str() {
        "light" => Some(Theme::Light),
        "dark" | "grimoire" => Some(Theme::Dark),
        _ => None,
    };
    window.set_theme(theme).map_err(err)?;
    refresh_mica(&window);
    // #3a4040 as a Windows COLORREF (0x00BBGGRR)
    tint_border(&window, (mode == "grimoire").then_some(0x0040_403a));
    Ok(())
}

/// Colours the window's 1 px border through DWM (Windows 11); `None` puts the system colour back. Older Windows
/// ignores the attribute, which is fine.
#[cfg(windows)]
#[allow(unsafe_code)]
fn tint_border(window: &WebviewWindow, colour: Option<u32>) {
    use std::ffi::c_void;
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_COLOR_DEFAULT: u32 = 0xFFFF_FFFF;
    #[link(name = "dwmapi")]
    unsafe extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            attribute: u32,
            value: *const c_void,
            size: u32,
        ) -> i32;
    }
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let value = colour.unwrap_or(DWMWA_COLOR_DEFAULT);
    // SAFETY: `hwnd` is this window's live handle; `value` is a u32 that outlives the call, and its size is passed.
    let hr =
        unsafe { DwmSetWindowAttribute(hwnd.0, DWMWA_BORDER_COLOR, (&raw const value).cast(), 4) };
    if hr < 0 {
        log::warn!("can't set the window border colour: {hr:#x}");
    }
}

#[cfg(not(windows))]
fn tint_border(_window: &WebviewWindow, _colour: Option<u32>) {}

fn startup_lines() {
    log::info!(
        "Horadric Codex {} (core {}) starting",
        env!("CARGO_PKG_VERSION"),
        codex_core::VERSION
    );
    let Ok(dir) = builds_dir() else {
        log::warn!("no app data folder: LOCALAPPDATA is not set");
        return;
    };
    let builds = registry::list(&dir);
    if builds.is_empty() {
        log::info!("no builds indexed yet");
    } else {
        let labels: Vec<_> = builds.iter().map(|b| b.label.as_str()).collect();
        log::info!(
            "{} builds in the app data folder: {}",
            builds.len(),
            labels.join(", ")
        );
    }
}

/// Starts the app. Called from `main`.
pub fn run() {
    activity::init();
    tauri::Builder::default()
        .setup(|app| {
            activity::attach(app.handle().clone());
            startup_lines();
            if let Some(window) = app.get_webview_window("main") {
                winstate::restore(&window);
                std::thread::spawn(move || {
                    std::thread::sleep(SHOW_WINDOW_FALLBACK);
                    if !window.is_visible().unwrap_or(true) {
                        log::warn!("the page didn't show the window in time; showing it now");
                        let _ = window.show();
                        refresh_mica(&window);
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if !quit::allow_close(window.app_handle()) {
                    api.prevent_close();
                }
            }
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)
                if window.label() == "main" =>
            {
                winstate::note(window);
            }
            _ => {}
        })
        .plugin(tauri_plugin_dialog::init())
        .manage(Jobs::default())
        .manage(winstate::Track::default())
        .manage(update::UpdateDownload::default())
        .manage(SnapJobs::default())
        .manage(getdata::GitJob::default())
        .manage(fromgame::ExtractJob::default())
        .manage(CompareJobs::default())
        // Recently opened export files (their text only), so paging through a big file stays fast.
        .manage(Arc::new(DocCache::new(512 * 1024 * 1024)))
        // The parsed global_markers of the build in use.
        .manage(Arc::new(PlacementCache::new()))
        // Open installs, recent areas and decoded map assets.
        .manage(Arc::new(map::MapState::default()))
        .invoke_handler(tauri::generate_handler![
            app_info,
            update::update_check,
            update::update_set_enabled,
            update::update_open_release,
            update::update_download,
            update::update_cancel_download,
            update::update_install,
            update::open_community,
            list_builds,
            warm_build,
            inspect_folder,
            start_index,
            index_target,
            quit::jobs_running,
            quit::quit_app,
            reindex_build,
            cancel_index,
            start_snapshot,
            cancel_snapshot,
            remove_snapshot,
            rename_build,
            remove_build,
            build_log,
            search,
            resolve_entity,
            entity_header,
            entity_outgoing,
            entity_history,
            area_history,
            entity_badges,
            entity_incoming_groups,
            entity_incoming,
            entity_strings,
            files_with_string,
            field_query,
            field_query_cancel,
            build_data,
            storage_leftovers,
            storage_remove_leftover,
            group_fields,
            group_counts,
            json_children,
            json_lines,
            json_find,
            marker_gates,
            entity_rows,
            row_readers,
            graph_slice,
            graph_path,
            entity_placements,
            entity_logic,
            condition_trees,
            enum_table,
            noise_rules,
            noise_rules_save,
            set_enum_name,
            save_png,
            save_file,
            open_user_file,
            graph_layout_load,
            graph_layout_save,
            graph_layout_delete,
            entity_logic_text,
            notebook_list,
            notebook_load,
            notebook_save,
            notebook_delete,
            notebook_image_add,
            notebook_image,
            notebook_export,
            compare_summary,
            compare_changes,
            compare_file,
            compare_patterns,
            compare_noise_patterns,
            compare_gm_patterns,
            compare_markers,
            compare_marker_file,
            compare_global_markers,
            detective_neighbours,
            detective_values,
            detective_variables,
            detective_server_text,
            detective_calendar,
            detective_emotes,
            detective_dormant,
            entity_versions,
            entity_implied,
            entity_unusual,
            map::texcap_list,
            map::texcap_take,
            map::texcap_cancel,
            map::texcap_remove,
            map::texcap_compare,
            map::texcap_image,
            map::texcap_regions,
            map::texcap_watch,
            map::texcap_set_watch,
            cipher::cipher_estimate,
            cipher::cipher_run,
            cipher::cipher_pause,
            cipher::cipher_cancel,
            cipher::cipher_recipes,
            cipher::cipher_save_recipe,
            cipher::cipher_remove_recipe,
            cipher::cipher_runs,
            cipher::cipher_set_verdict,
            cipher::cipher_remove_run,
            cipher::cipher_export,
            cipher::cipher_import,
            glyphs_list,
            glyphs_save,
            glyphs_delete,
            glyphs_import,
            glyphs_export,
            pins_list,
            pins_save,
            pins_delete,
            pins_import,
            pins_export,
            pins_match,
            map_near_spot,
            tripwires_check,
            tripwire_capture,
            tripwire_evaluate,
            tripwire_save,
            tripwire_remove,
            detective_dangling,
            detective_triggers,
            detective_orphans,
            watch_lists,
            set_watch_list,
            compare_watch,
            compare_ref_report,
            compare_change_for,
            compare_jobs,
            start_compare_fields,
            cancel_compare_fields,
            activity_log,
            show_window,
            set_window_theme,
            getdata::d4data_git,
            getdata::d4data_status,
            getdata::d4data_clones,
            getdata::d4data_target,
            getdata::d4data_job,
            getdata::d4data_cancel,
            getdata::d4data_clone,
            getdata::d4data_update,
            getdata::d4data_check,
            getdata::d4data_check_set_enabled,
            fromgame::fromgame_disclaimer,
            fromgame::fromgame_accept,
            fromgame::fromgame_open_eula,
            fromgame::fromgame_check,
            fromgame::fromgame_installs,
            fromgame::fromgame_defs_candidates,
            fromgame::fromgame_target,
            fromgame::fromgame_job,
            fromgame::fromgame_cancel,
            fromgame::fromgame_start,
            map::map_installs,
            map::map_set_install,
            map::map_worlds,
            map::map_world_overview,
            map::map_find_places,
            map::map_locate_place,
            map::map_dungeon,
            map::map_coverage,
            map::map_area,
            map::map_area_instances,
            map::map_models,
            map::map_textures,
            map::map_heightfields,
            map::texture_list,
            map::texture_info,
            map::texture_image,
            map::texture_frames
        ])
        .build(tauri::generate_context!())
        .expect("Horadric Codex failed to start")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                winstate::save(app);
            }
        });
}
