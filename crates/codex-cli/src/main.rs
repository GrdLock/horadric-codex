//! `hcodex`: command-line access to Horadric Codex indexes.
//!
//! Every command prints JSON on stdout so Claude sessions and scripts can use it; progress and errors go
//! to stderr. `hcodex mcp` (an MCP stdio server exposing the same commands) arrives in milestone M7.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};
use codex_core::{index, layout, paths, registry, schema, search};
use serde::Serialize;

#[derive(Parser)]
#[command(
    name = "hcodex",
    version,
    about = "Query Horadric Codex indexes from the command line. Output is JSON."
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Show versions and where the app keeps its data.
    Info,
    /// Compute the ×33 name hash used for GBIDs and StringList labels.
    Hash {
        /// One or more names, e.g. a GameBalance row name or a StringList label.
        #[arg(required = true)]
        text: Vec<String>,
    },
    /// List indexed builds.
    Builds,
    /// Index a d4data export folder (or update/resume an existing index with the same label).
    /// Writes only to the app data folder. Ctrl+C cancels; run again to resume.
    Index {
        /// The export's `json` folder or its parent.
        folder: PathBuf,
        /// Name shown in the app, e.g. "3.3.0 own".
        #[arg(long)]
        label: String,
        /// Parser threads (default: all logical CPUs).
        #[arg(long)]
        threads: Option<usize>,
        /// Don't index float values.
        #[arg(long)]
        no_floats: bool,
    },
    /// Search names, display names, string text, SNO ids, GBIDs, hashes and numbers.
    Search {
        query: String,
        /// Build label or id (optional when only one build is indexed).
        #[arg(long)]
        build: Option<String>,
        /// Maximum hits per kind.
        #[arg(long, default_value_t = 50)]
        limit: usize,
    },
    /// Compare the index's file-level references with d4data's outgoingSnoReferences.json.
    Validate {
        #[arg(long)]
        build: Option<String>,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    cli_version: &'static str,
    core_version: &'static str,
    app_data_dir: Option<String>,
    builds_dir: Option<String>,
}

#[derive(Serialize)]
struct HashResult {
    text: String,
    hash: u32,
    hex: String,
}

fn main() {
    let cli = Cli::parse();
    match run(cli) {
        Ok(json) => println!("{json}"),
        Err(err) => {
            eprintln!("hcodex: {err:#}");
            std::process::exit(1);
        }
    }
}

fn builds_dir() -> Result<PathBuf> {
    paths::builds_dir()
        .context("can't find the app data folder (LOCALAPPDATA or HORADRIC_CODEX_HOME)")
}

fn pick_build(dir: &Path, key: Option<&str>) -> Result<registry::BuildInfo> {
    match key {
        Some(k) => registry::find(dir, k),
        None => {
            let builds = registry::list(dir);
            match builds.len() {
                0 => bail!("no builds indexed yet; run `hcodex index <folder> --label <name>`"),
                1 => Ok(builds.into_iter().next().unwrap_or_else(|| unreachable!())),
                _ => {
                    let labels: Vec<_> = builds.iter().map(|b| b.label.as_str()).collect();
                    bail!(
                        "several builds are indexed; pick one with --build ({})",
                        labels.join(", ")
                    )
                }
            }
        }
    }
}

fn run(cli: Cli) -> Result<String> {
    Ok(match cli.command {
        Command::Info => serde_json::to_string_pretty(&Info {
            cli_version: env!("CARGO_PKG_VERSION"),
            core_version: codex_core::VERSION,
            app_data_dir: paths::app_data_dir().map(|p| p.display().to_string()),
            builds_dir: paths::builds_dir().map(|p| p.display().to_string()),
        })?,
        Command::Hash { text } => serde_json::to_string_pretty(&hash_all(text))?,
        Command::Builds => serde_json::to_string_pretty(&registry::list(&builds_dir()?))?,
        Command::Index {
            folder,
            label,
            threads,
            no_floats,
        } => serde_json::to_string_pretty(&run_index(&folder, &label, threads, !no_floats)?)?,
        Command::Search {
            query,
            build,
            limit,
        } => {
            let dir = builds_dir()?;
            let b = pick_build(&dir, build.as_deref())?;
            let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
            serde_json::to_string_pretty(&search::search(&conn, &query, limit)?)?
        }
        Command::Validate { build } => {
            let dir = builds_dir()?;
            let b = pick_build(&dir, build.as_deref())?;
            let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
            serde_json::to_string_pretty(&index::validate_edges(&conn, Path::new(&b.root))?)?
        }
    })
}

fn run_index(
    folder: &Path,
    label: &str,
    threads: Option<usize>,
    floats: bool,
) -> Result<index::Summary> {
    let dir = builds_dir()?;
    layout::detect(folder)?;
    let id = match registry::find(&dir, label) {
        Ok(b) => b.id,
        Err(_) => registry::new_id(&dir, label),
    };
    let db = registry::db_path(&dir, &id);
    eprintln!(
        "hcodex: indexing {} as '{label}' into {}",
        folder.display(),
        db.display()
    );

    let cancel = Arc::new(AtomicBool::new(false));
    {
        let cancel = cancel.clone();
        ctrlc::set_handler(move || {
            eprintln!("\nhcodex: cancelling after the current batch…");
            cancel.store(true, Ordering::Relaxed);
        })?;
    }
    let last = std::sync::Mutex::new((Instant::now() - Duration::from_secs(10), None::<String>));
    let report = |p: &index::Progress| {
        let Ok(mut last) = last.lock() else { return };
        let label = format!(
            "{:?}{}",
            p.phase,
            p.step
                .as_deref()
                .map(|s| format!(":{s}"))
                .unwrap_or_default()
        );
        if last.0.elapsed() < Duration::from_secs(2) && last.1.as_deref() == Some(label.as_str()) {
            return;
        }
        *last = (Instant::now(), Some(label.clone()));
        let pct = if p.bytes_total > 0 {
            p.bytes_done as f64 * 100.0 / p.bytes_total as f64
        } else {
            0.0
        };
        eprintln!(
            "  {:>7.1}s {label:<22} {}/{} files ({pct:.1}% of {:.1} GB), {} parsed, {} unchanged, {} errors",
            p.elapsed_ms as f64 / 1000.0,
            p.files_done,
            p.files_total,
            p.bytes_total as f64 / 1e9,
            p.files_parsed,
            p.files_unchanged,
            p.errors
        );
    };
    index::run(
        &index::IndexRequest {
            db_path: &db,
            folder,
            label,
            threads,
            floats,
        },
        &cancel,
        &report,
    )
}

fn hash_all(texts: Vec<String>) -> Vec<HashResult> {
    texts
        .into_iter()
        .map(|text| {
            let hash = codex_core::hash::name_hash(&text);
            HashResult {
                text,
                hash,
                hex: format!("0x{hash:08x}"),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{Cli, hash_all};
    use clap::CommandFactory;

    #[test]
    fn cli_definition_is_valid() {
        Cli::command().debug_assert();
    }

    #[test]
    fn hash_output_has_hex() {
        let out = hash_all(vec!["Name".into()]);
        assert_eq!(out[0].hash, 4_062_401);
        assert_eq!(out[0].hex, "0x003dfcc1");
    }
}
