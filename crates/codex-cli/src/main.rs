//! `hcodex`: command-line access to Horadric Codex indexes.
//!
//! Every command prints JSON on stdout so Claude sessions and scripts can use it.
//! Index queries (search, refs, diff, …) arrive with the indexer in milestone M1;
//! `hcodex mcp` (an MCP stdio server exposing the same commands) arrives in M7.

use clap::{Parser, Subcommand};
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
    let output = match cli.command {
        Command::Info => serde_json::to_string_pretty(&Info {
            cli_version: env!("CARGO_PKG_VERSION"),
            core_version: codex_core::VERSION,
            app_data_dir: codex_core::paths::app_data_dir().map(|p| p.display().to_string()),
            builds_dir: codex_core::paths::builds_dir().map(|p| p.display().to_string()),
        }),
        Command::Hash { text } => serde_json::to_string_pretty(&hash_all(text)),
    };
    match output {
        Ok(json) => println!("{json}"),
        Err(err) => {
            eprintln!("hcodex: failed to write JSON: {err}");
            std::process::exit(1);
        }
    }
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
