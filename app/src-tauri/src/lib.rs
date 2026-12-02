//! Tauri shell for Horadric Codex.
//!
//! This crate stays thin: it exposes `codex-core` to the UI as commands and runs
//! long jobs (indexing, compare, texture decoding) off the UI thread. It never
//! writes outside the app data folder.

use serde::Serialize;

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
        app_data_dir: codex_core::paths::app_data_dir().map(|p| p.display().to_string()),
    }
}

/// Starts the app. Called from `main`.
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![app_info])
        .run(tauri::generate_context!())
        .expect("Horadric Codex failed to start");
}
