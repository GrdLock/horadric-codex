//! The activity log: what the app is doing right now, shown under the loading animations.
//!
//! `codex-core` and this crate write lines through the `log` facade, with the target naming the source
//! ("index", "compare", "doc", ...). The logger keeps the most recent lines in memory and sends new ones to
//! the page in small batches, so a burst of lines never floods the IPC channel. Nothing is written to disk.

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

pub const EVENT: &str = "activity";
const KEEP: usize = 500;
const FLUSH_EVERY: Duration = Duration::from_millis(80);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    pub seq: u64,
    /// Milliseconds since the Unix epoch.
    pub at: i64,
    pub level: &'static str,
    pub source: String,
    pub message: String,
}

struct Lines {
    next: u64,
    recent: VecDeque<Line>,
    pending: Vec<Line>,
}

struct Activity {
    lines: Mutex<Lines>,
    app: OnceLock<AppHandle>,
}

static ACTIVITY: Activity = Activity {
    lines: Mutex::new(Lines {
        next: 1,
        recent: VecDeque::new(),
        pending: Vec::new(),
    }),
    app: OnceLock::new(),
};

/// "codex_core::index" style targets (the default) become their last segment; explicit ones stay.
fn source_of(record: &log::Record) -> String {
    let target = record.target();
    match target.rsplit_once("::") {
        Some((_, last)) => last.to_owned(),
        None if target.starts_with("horadric_codex") => "app".to_owned(),
        None => target.to_owned(),
    }
}

impl log::Log for Activity {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() <= log::Level::Info
    }

    fn log(&self, record: &log::Record) {
        // Only our own crates: dependencies (tauri, wry, ...) have their own logging.
        let ours = record
            .module_path()
            .is_some_and(|m| m.starts_with("codex_core") || m.starts_with("horadric_codex"));
        if !ours || !self.enabled(record.metadata()) {
            return;
        }
        let at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let level = match record.level() {
            log::Level::Error => "error",
            log::Level::Warn => "warn",
            _ => "info",
        };
        let message = record.args().to_string();
        let source = source_of(record);
        if cfg!(debug_assertions) {
            eprintln!("[{source}] {message}");
        }
        let mut lines = self.lines.lock().unwrap_or_else(|e| e.into_inner());
        let line = Line {
            seq: lines.next,
            at,
            level,
            source,
            message,
        };
        lines.next += 1;
        if lines.recent.len() == KEEP {
            lines.recent.pop_front();
        }
        lines.recent.push_back(line.clone());
        if self.app.get().is_some() {
            lines.pending.push(line);
        }
    }

    fn flush(&self) {}
}

/// Installs the logger. Lines written before [`attach`] are kept and can be read with [`recent`].
pub fn init() {
    if log::set_logger(&ACTIVITY).is_ok() {
        log::set_max_level(log::LevelFilter::Info);
    }
}

/// Starts sending new lines to the page as `activity` events (an array of [`Line`] per event).
pub fn attach(app: AppHandle) {
    if ACTIVITY.app.set(app.clone()).is_err() {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("hc-activity".into())
        .spawn(move || {
            loop {
                std::thread::sleep(FLUSH_EVERY);
                let batch = {
                    let mut lines = ACTIVITY.lines.lock().unwrap_or_else(|e| e.into_inner());
                    std::mem::take(&mut lines.pending)
                };
                if !batch.is_empty() {
                    let _ = app.emit(EVENT, batch);
                }
            }
        });
    if let Err(e) = spawned {
        eprintln!("activity log: can't start the sender thread: {e}");
    }
}

/// The kept lines with a sequence number above `after` (all of them when `None`).
pub fn recent(after: Option<u64>) -> Vec<Line> {
    let lines = ACTIVITY.lines.lock().unwrap_or_else(|e| e.into_inner());
    lines
        .recent
        .iter()
        .filter(|l| after.is_none_or(|a| l.seq > a))
        .cloned()
        .collect()
}
