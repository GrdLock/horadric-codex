//! Cipher bench commands: size a run, run it (one at a time, with pause and cancel and `cipher` progress events),
//! and keep recipes and finished runs in the app data folder.

use std::sync::{Arc, Mutex, PoisonError};

use codex_core::cipher::{self, Estimate, Progress, Recipe, RunControl, RunOutcome, store};
use codex_core::registry;
use codex_core::rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use super::{CmdResult, anyhow_err, app_home, blocking, builds_dir, checked_id, open_build};

const EVENT: &str = "cipher";
static RUN: Mutex<Option<Arc<RunControl>>> = Mutex::new(None);

fn slot() -> std::sync::MutexGuard<'static, Option<Arc<RunControl>>> {
    RUN.lock().unwrap_or_else(PoisonError::into_inner)
}

fn older(recipe: &Recipe) -> CmdResult<Option<Connection>> {
    let Some(id) = recipe.text.game.as_ref().and_then(|g| g.new_since.clone()) else {
        return Ok(None);
    };
    let (conn, _) = open_build(checked_id(&id)?)?;
    Ok(Some(conn))
}

fn context(build_id: &str, recipe: &Recipe) -> CmdResult<cipher::Ctx> {
    let (conn, _) = open_build(build_id)?;
    let old = older(recipe)?;
    cipher::prepare(Some(&conn), old.as_ref(), recipe).map_err(anyhow_err)
}

/// How many versions a recipe covers and about how long it takes.
#[tauri::command]
pub async fn cipher_estimate(build_id: String, recipe: Recipe) -> CmdResult<Estimate> {
    blocking(move || {
        let ctx = context(&build_id, &recipe)?;
        cipher::estimate(&recipe, &ctx).map_err(anyhow_err)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CipherResult {
    pub outcome: RunOutcome,
    /// The saved record (rows trimmed); None when the run was cancelled.
    pub record: Option<store::RunRecord>,
}

/// Runs a recipe and saves it as ruled out or worth a look.
#[tauri::command]
pub async fn cipher_run(
    app: AppHandle,
    build_id: String,
    recipe: Recipe,
    sentence: String,
) -> CmdResult<CipherResult> {
    blocking(move || {
        let control = Arc::new(RunControl::default());
        {
            let mut s = slot();
            if s.is_some() {
                return Err("A cipher run is already going.".into());
            }
            *s = Some(control.clone());
        }
        struct Clear;
        impl Drop for Clear {
            fn drop(&mut self) {
                *slot() = None;
            }
        }
        let _clear = Clear;
        let label = registry::info(&builds_dir()?, &build_id)
            .map(|b| b.label)
            .unwrap_or_default();
        log::info!(target: "index", "cipher bench: {sentence} ({label})");
        let ctx = context(&build_id, &recipe)?;
        let outcome = cipher::run(&recipe, &ctx, &control, None, &mut |p: Progress| {
            let _ = app.emit(EVENT, p);
        })
        .map_err(anyhow_err)?;
        let record = if outcome.finished {
            let rec = store::RunRecord::from_outcome(sentence, recipe, &outcome);
            Some(store::save_run(&app_home()?, rec).map_err(anyhow_err)?)
        } else {
            None
        };
        Ok(CipherResult { outcome, record })
    })
    .await
}

#[tauri::command]
pub fn cipher_pause(paused: bool) {
    if let Some(c) = slot().as_ref() {
        c.pause.store(paused, std::sync::atomic::Ordering::Relaxed);
    }
}

#[tauri::command]
pub fn cipher_cancel() {
    if let Some(c) = slot().as_ref() {
        c.cancel.store(true, std::sync::atomic::Ordering::Relaxed);
    }
}

#[tauri::command]
pub async fn cipher_recipes() -> CmdResult<Vec<store::SavedRecipe>> {
    blocking(|| store::recipes(&app_home()?).map_err(anyhow_err)).await
}

#[tauri::command]
pub async fn cipher_save_recipe(recipe: store::SavedRecipe) -> CmdResult<store::SavedRecipe> {
    blocking(move || store::save_recipe(&app_home()?, recipe).map_err(anyhow_err)).await
}

#[tauri::command]
pub async fn cipher_remove_recipe(id: String) -> CmdResult<()> {
    blocking(move || store::remove_recipe(&app_home()?, &id).map_err(anyhow_err)).await
}

#[tauri::command]
pub async fn cipher_runs() -> CmdResult<Vec<store::RunRecord>> {
    blocking(|| store::runs(&app_home()?).map_err(anyhow_err)).await
}

#[tauri::command]
pub async fn cipher_set_verdict(
    id: String,
    verdict: store::Verdict,
) -> CmdResult<store::RunRecord> {
    blocking(move || store::set_verdict(&app_home()?, &id, verdict).map_err(anyhow_err)).await
}

#[tauri::command]
pub async fn cipher_remove_run(id: String) -> CmdResult<()> {
    blocking(move || store::remove_run(&app_home()?, &id).map_err(anyhow_err)).await
}

#[tauri::command]
pub async fn cipher_export() -> CmdResult<String> {
    blocking(|| store::export(&app_home()?).map_err(anyhow_err)).await
}

#[tauri::command]
pub async fn cipher_import(text: String) -> CmdResult<store::Imported> {
    blocking(move || store::import(&app_home()?, &text).map_err(anyhow_err)).await
}
