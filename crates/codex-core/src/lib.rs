//! Horadric Codex core: indexing, queries, diffs and logic rendering shared by the app, CLI and MCP server.

pub mod extract;
pub mod hash;
pub mod index;
pub mod layout;
pub mod paths;
pub mod registry;
pub mod schema;
pub mod search;
pub mod util;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
