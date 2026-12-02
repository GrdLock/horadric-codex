//! Core library for Horadric Codex.
//!
//! Everything heavy lives here (indexing, queries, reference graphs, build diffs,
//! plain-English logic, CASC/texture decoding) so the desktop app, the `hcodex`
//! CLI and its MCP server all give the same answers.
//!
//! Game data folders and the game install are read-only inputs. This crate only
//! ever writes below [`paths::app_data_dir`].

pub mod hash;
pub mod paths;

/// Version of this crate, shown in the app's About section and by `hcodex info`.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
