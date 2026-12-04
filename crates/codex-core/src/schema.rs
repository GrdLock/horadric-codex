//! The per-build index database (`builds/<id>/index.sqlite`).

use std::path::Path;
use std::time::Duration;

use anyhow::{Context, Result};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};

/// Bump when the tables or the extraction rules change; older indexes are rebuilt from scratch.
pub const SCHEMA_VERSION: i64 = 2;

const TABLES: &str = r#"
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS grp (id INTEGER PRIMARY KEY, name TEXT NOT NULL, ext TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS file (
    id INTEGER PRIMARY KEY,
    sno INTEGER NOT NULL,
    grp INTEGER NOT NULL,
    name TEXT NOT NULL,
    relpath TEXT NOT NULL UNIQUE,
    size INTEGER NOT NULL,
    mtime INTEGER NOT NULL,
    hash BLOB NOT NULL,
    type TEXT,
    type_hash INTEGER,
    display TEXT,
    in_deg INTEGER NOT NULL DEFAULT 0,
    out_deg INTEGER NOT NULL DEFAULT 0,
    flags INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dead (id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS path (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS toc (sno INTEGER PRIMARY KEY, grp INTEGER, name TEXT, encrypted INTEGER NOT NULL DEFAULT 0, key_id TEXT);
CREATE TABLE IF NOT EXISTS sno_ref (src INTEGER NOT NULL, dst INTEGER NOT NULL, dst_grp INTEGER NOT NULL, path INTEGER NOT NULL, status INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS gbid_ref (src INTEGER NOT NULL, gb_type INTEGER NOT NULL, gbid INTEGER NOT NULL, path INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS marker_ref (src INTEGER NOT NULL, marker_set INTEGER NOT NULL, nid INTEGER NOT NULL, path INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS hash_link (src INTEGER NOT NULL, hash INTEGER NOT NULL, path INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS str_link (src INTEGER NOT NULL, value TEXT NOT NULL, path INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS gb_row (file INTEGER NOT NULL, gb_type INTEGER NOT NULL, gbid INTEGER NOT NULL, name TEXT NOT NULL, ordinal INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS label (id INTEGER PRIMARY KEY, file INTEGER NOT NULL, label TEXT NOT NULL, hash INTEGER NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS image (handle INTEGER NOT NULL, tex INTEGER NOT NULL, frame INTEGER NOT NULL, u0 REAL, v0 REAL, u1 REAL, v1 REAL);
CREATE TABLE IF NOT EXISTS num (v INTEGER NOT NULL, file INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS numf (v REAL NOT NULL, file INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS strlist (stl INTEGER PRIMARY KEY, entity INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS label_ref (src INTEGER NOT NULL, list INTEGER NOT NULL, label TEXT NOT NULL, path INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS file_field (file INTEGER PRIMARY KEY, paths BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS field_stat (grp INTEGER NOT NULL, path INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (grp, path)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS field_rare (grp INTEGER NOT NULL, path INTEGER NOT NULL, file INTEGER NOT NULL, PRIMARY KEY (grp, path, file)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, level TEXT NOT NULL, message TEXT NOT NULL);
"#;

/// Secondary indexes, created after the bulk load (and kept up to date afterwards).
pub const INDEXES: &[(&str, &str)] = &[
    ("file_sno", "file(sno)"),
    ("file_grp_name", "file(grp, name COLLATE NOCASE)"),
    ("file_name", "file(name COLLATE NOCASE)"),
    ("sno_ref_src", "sno_ref(src, dst)"),
    ("sno_ref_dst", "sno_ref(dst, src)"),
    ("gbid_ref_src", "gbid_ref(src)"),
    ("gbid_ref_gbid", "gbid_ref(gbid, gb_type)"),
    ("marker_ref_src", "marker_ref(src)"),
    ("marker_ref_set", "marker_ref(marker_set, nid)"),
    ("hash_link_src", "hash_link(src)"),
    ("hash_link_hash", "hash_link(hash)"),
    ("str_link_src", "str_link(src)"),
    ("str_link_value", "str_link(value)"),
    ("gb_row_file", "gb_row(file)"),
    ("gb_row_gbid", "gb_row(gbid, gb_type)"),
    ("gb_row_name", "gb_row(name COLLATE NOCASE)"),
    ("label_file", "label(file)"),
    ("label_hash", "label(hash)"),
    ("image_handle", "image(handle)"),
    ("image_tex", "image(tex)"),
    ("num_v", "num(v)"),
    ("numf_v", "numf(v)"),
    ("strlist_entity", "strlist(entity)"),
    ("label_ref_src", "label_ref(src)"),
    ("label_ref_list", "label_ref(list, label)"),
    ("field_rare_file", "field_rare(file)"),
];

/// Child tables keyed by the file that produced the rows (cleaned up when a file is replaced or removed).
pub const CHILD_TABLES: &[(&str, &str)] = &[
    ("sno_ref", "src"),
    ("gbid_ref", "src"),
    ("marker_ref", "src"),
    ("hash_link", "src"),
    ("str_link", "src"),
    ("gb_row", "file"),
    ("label", "file"),
    ("image", "tex"),
    ("num", "file"),
    ("numf", "file"),
    ("label_ref", "src"),
    ("file_field", "file"),
];

fn tune(conn: &Connection) -> Result<()> {
    conn.busy_timeout(Duration::from_secs(10))?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "temp_store", "MEMORY")?;
    conn.pragma_update(None, "cache_size", -262_144)?; // 256 MB
    conn.pragma_update(None, "mmap_size", 1_073_741_824i64)?;
    Ok(())
}

/// Opens (creating if needed) an index for writing. Returns `true` when an existing index had an older
/// schema and was wiped.
pub fn open_for_write(db_path: &Path) -> Result<(Connection, bool)> {
    if let Some(dir) = db_path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut wiped = false;
    if db_path.exists() {
        let conn = Connection::open(db_path)?;
        let version = read_schema_version(&conn).unwrap_or(None);
        drop(conn);
        if version != Some(SCHEMA_VERSION) {
            remove_db_files(db_path)?;
            wiped = true;
        }
    }
    let conn =
        Connection::open(db_path).with_context(|| format!("opening {}", db_path.display()))?;
    // The writer uses more statements than rusqlite's default cache (16) holds; re-preparing them on
    // every insert made indexing ~10× slower.
    conn.set_prepared_statement_cache_capacity(128);
    // Only takes effect on a new, empty database.
    conn.pragma_update(None, "page_size", 8192)?;
    tune(&conn)?;
    conn.execute_batch(TABLES)?;
    set_meta(&conn, "schema_version", &SCHEMA_VERSION.to_string())?;
    Ok((conn, wiped))
}

/// Creates the tables in an empty database (tests use an in-memory one).
pub fn create_tables(conn: &Connection) -> Result<()> {
    conn.execute_batch(TABLES)?;
    Ok(())
}

/// Opens an index read-only (safe while the app is indexing it).
pub fn open_read(db_path: &Path) -> Result<Connection> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_URI,
    )
    .with_context(|| format!("opening {}", db_path.display()))?;
    conn.set_prepared_statement_cache_capacity(128);
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.pragma_update(None, "cache_size", -65_536)?;
    conn.pragma_update(None, "mmap_size", 1_073_741_824i64)?;
    Ok(conn)
}

fn read_schema_version(conn: &Connection) -> Result<Option<i64>> {
    let has_meta: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'",
            [],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if !has_meta {
        return Ok(None);
    }
    Ok(get_meta(conn, "schema_version")?.and_then(|v| v.parse().ok()))
}

pub fn remove_db_files(db_path: &Path) -> Result<()> {
    for suffix in ["", "-wal", "-shm"] {
        let mut p = db_path.as_os_str().to_owned();
        p.push(suffix);
        let p = std::path::PathBuf::from(p);
        if p.exists() {
            std::fs::remove_file(&p).with_context(|| format!("removing {}", p.display()))?;
        }
    }
    Ok(())
}

pub fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO meta(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

pub fn get_meta(conn: &Connection, key: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0))
        .optional()?)
}

pub fn log(conn: &Connection, level: &str, message: &str) -> Result<()> {
    let lvl = match level {
        "error" => log::Level::Error,
        "warn" => log::Level::Warn,
        _ => log::Level::Info,
    };
    log::log!(target: "index", lvl, "{message}");
    conn.execute(
        "INSERT INTO log(at, level, message) VALUES (?1, ?2, ?3)",
        params![crate::util::now_unix(), level, message],
    )?;
    Ok(())
}

pub fn create_indexes(conn: &Connection) -> Result<()> {
    for (name, on) in INDEXES {
        conn.execute_batch(&format!("CREATE INDEX IF NOT EXISTS {name} ON {on};"))?;
    }
    Ok(())
}

/// (Re)creates the full-text tables from `file` and `label`, plus `fts_vocab` (words with their string counts).
pub fn rebuild_fts(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        r#"
        DROP TABLE IF EXISTS fts_vocab;
        DROP TABLE IF EXISTS fts_name;
        DROP TABLE IF EXISTS fts_text;
        CREATE VIRTUAL TABLE fts_name USING fts5(name, display, content='file', content_rowid='id', tokenize='trigram');
        CREATE VIRTUAL TABLE fts_text USING fts5(text, content='label', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
        INSERT INTO fts_name(fts_name) VALUES ('rebuild');
        INSERT INTO fts_text(fts_text) VALUES ('rebuild');
        CREATE VIRTUAL TABLE fts_vocab USING fts5vocab(fts_text, 'row');
        "#,
    )?;
    Ok(())
}
