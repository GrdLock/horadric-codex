//! Tauri shell for Horadric Codex.
//!
//! This crate stays thin: it exposes `codex-core` to the UI as commands and runs long jobs (indexing,
//! compare, texture decoding) off the UI thread. It never writes outside the app data folder.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use codex_core::doc::{self, ChildOptions, DocCache};
use codex_core::entity::{self, RefKind};
use codex_core::graph;
use codex_core::placement::{self, PlacementCache};
use codex_core::rusqlite::Connection;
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

/// Runs blocking work (SQLite, file reads) off the async runtime.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> CmdResult<T> + Send + 'static,
) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(err)?
}

/// Opens a build's index read-only and returns it with the build's `json` folder.
fn open_build(build_id: &str) -> CmdResult<(Connection, PathBuf)> {
    let dir = builds_dir()?;
    let conn =
        schema::open_read(&registry::db_path(&dir, checked_id(build_id)?)).map_err(anyhow_err)?;
    let root = schema::get_meta(&conn, "root")
        .map_err(anyhow_err)?
        .unwrap_or_default();
    Ok((conn, PathBuf::from(root)))
}

fn file_of(conn: &Connection, sno: i64) -> CmdResult<entity::FileInfo> {
    entity::file_by_sno(conn, sno)
        .map_err(anyhow_err)?
        .ok_or_else(|| format!("SNO {sno} has no file in this build."))
}

/// The export file of an SNO. Paths come from the index; anything that would leave the build folder
/// is refused.
fn export_path(root: &Path, relpath: &str) -> CmdResult<PathBuf> {
    let rel = Path::new(relpath);
    if rel.is_absolute()
        || rel
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return Err(format!("Refusing to open '{relpath}'."));
    }
    Ok(root.join(rel))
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
        let (conn, _) = open_build(&build_id)?;
        let file = file_of(&conn, sno)?;
        entity::outgoing(&conn, file.id).map_err(anyhow_err)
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
        let doc = docs
            .open(&export_path(&root, &file.relpath)?)
            .map_err(anyhow_err)?;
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
        let doc = docs
            .open(&export_path(&root, &file.relpath)?)
            .map_err(anyhow_err)?;
        Ok(doc.lines(start, count.min(5000)))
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

/// Saves an exported PNG (sent as raw bytes) where the user chooses in a save dialog.
#[tauri::command]
async fn save_png(app: AppHandle, request: tauri::ipc::Request<'_>) -> CmdResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the image as raw bytes.".into());
    };
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("That isn't a PNG image.".into());
    }
    let bytes = bytes.clone();
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(|v| {
            // The UI percent-encodes the name; keep only safe file-name characters.
            let decoded = v.replace("%20", " ");
            decoded
                .chars()
                .filter(|c| c.is_alphanumeric() || " ._-()".contains(*c))
                .collect::<String>()
        })
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| "graph.png".to_owned());
    blocking(move || {
        let Some(picked) = app
            .dialog()
            .file()
            .set_title("Save graph image")
            .set_file_name(&name)
            .add_filter("PNG image", &["png"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let mut path = picked.into_path().map_err(err)?;
        if path
            .extension()
            .is_none_or(|e| !e.eq_ignore_ascii_case("png"))
        {
            path.set_extension("png");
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

/// Starts the app. Called from `main`.
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Jobs::default())
        // Recently opened export files (their text only), so paging through a big file stays fast.
        .manage(Arc::new(DocCache::new(512 * 1024 * 1024)))
        // The parsed global_markers of the build in use.
        .manage(Arc::new(PlacementCache::new()))
        .invoke_handler(tauri::generate_handler![
            app_info,
            list_builds,
            inspect_folder,
            start_index,
            reindex_build,
            cancel_index,
            remove_build,
            build_log,
            search,
            resolve_entity,
            entity_header,
            entity_outgoing,
            entity_incoming_groups,
            entity_incoming,
            entity_strings,
            files_with_string,
            group_counts,
            json_children,
            json_lines,
            graph_slice,
            entity_placements,
            save_png
        ])
        .run(tauri::generate_context!())
        .expect("Horadric Codex failed to start");
}
