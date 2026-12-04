//! Horadric Codex core: indexing, queries, diffs and logic rendering shared by the app, CLI and MCP server.

pub mod areacache;
pub mod assets;
pub mod badges;
pub mod calendar;
pub mod casc;
pub mod compare;
pub mod d4data;
pub mod detective;
pub mod doc;
pub mod dormant;
pub mod dungeon;
pub mod dungeontype;
pub mod emotes;
pub mod entity;
pub mod enums;
pub mod extract;
pub mod fielddiff;
pub mod fieldquery;
pub mod fieldstats;
pub mod fromgame;
pub mod geom;
pub mod graph;
pub mod hash;
pub mod history;
pub mod index;
pub mod install;
pub mod layout;
pub mod logic;
pub mod map;
pub mod mapfind;
pub mod markerdiff;
pub mod mesh;
pub mod noise;
pub mod notebook;
pub mod paths;
pub mod patterns;
pub mod placement;
pub mod registry;
pub mod reports;
pub mod schema;
pub mod search;
pub mod servertext;
pub mod snapshot;
pub mod source;
pub mod storage;
pub mod tex;
pub mod texview;
pub mod triggers;
pub mod tripwires;
pub mod update;
pub mod util;
pub mod variables;

/// Re-exported so the app and CLI use the same SQLite bindings.
pub use rusqlite;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
