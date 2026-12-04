//! `hcodex mcp`: a Model Context Protocol server on stdin/stdout (JSON-RPC 2.0, one message per line).
//!
//! Every tool runs the `hcodex` command of the same name with the same arguments, so a Claude session gets
//! exactly what the CLI prints. Only read-only commands are offered: nothing here indexes, snapshots, edits
//! watch lists or enum names, or runs the long field pass of a compare. Logs and errors go to stderr; stdout
//! carries protocol messages only.

use std::io::{BufRead, Write};

use anyhow::Result;
use clap::Parser;
use serde_json::{Map, Value, json};

use crate::{Cli, run};

/// Protocol revisions this server speaks (newest first). A client asking for another gets the newest.
const PROTOCOLS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/// Longest tool result, in characters. Longer ones are cut with a note on how to page.
const MAX_TEXT: usize = 60_000;

const INSTRUCTIONS: &str = "Read-only access to Horadric Codex indexes of Diablo IV d4data exports. Files are \
named by SNO id, Group/Name (e.g. Quest/QST_Example) or a bare name. Most tools take `build` (a build label or \
id from `builds`); it can be left out when only one build is indexed or the server was started with --build. \
Start with `search` to find files, `get` to read one, `refs` (incoming with `incoming: true`) for what references \
it, `placements` for where it is placed in the world (with the conditions in plain English) and `logic` for \
conditions, quests and how to get into a world. Enum names marked '?' are inferred, not confirmed.";

#[derive(Clone, Copy)]
enum Kind {
    Str,
    Int,
    Bool,
    /// Several values: comma-joined for an option, one argument each when positional.
    List,
}

struct Arg {
    name: &'static str,
    kind: Kind,
    /// `None`: positional, in table order.
    flag: Option<&'static str>,
    required: bool,
    /// Used when the call leaves the argument out (MCP defaults are smaller than the CLI's where results
    /// can get large).
    default: Option<&'static str>,
    description: &'static str,
}

struct Tool {
    name: &'static str,
    description: &'static str,
    /// The command line before the arguments, without the program name.
    command: &'static [&'static str],
    args: &'static [Arg],
}

const fn pos(name: &'static str, description: &'static str) -> Arg {
    Arg {
        name,
        kind: Kind::Str,
        flag: None,
        required: true,
        default: None,
        description,
    }
}

const fn opt(name: &'static str, kind: Kind, flag: &'static str, description: &'static str) -> Arg {
    Arg {
        name,
        kind,
        flag: Some(flag),
        required: false,
        default: None,
        description,
    }
}

const fn opt_or(
    name: &'static str,
    kind: Kind,
    flag: &'static str,
    default: &'static str,
    description: &'static str,
) -> Arg {
    Arg {
        name,
        kind,
        flag: Some(flag),
        required: false,
        default: Some(default),
        description,
    }
}

const BUILD: Arg = opt(
    "build",
    Kind::Str,
    "--build",
    "Build label or id (see `builds`).",
);
const KEY: Arg = pos("key", "SNO id, Group/Name or name of a file.");
const LIMIT_50: Arg = opt_or("limit", Kind::Int, "--limit", "50", "Rows to return.");
const OFFSET: Arg = opt("offset", Kind::Int, "--offset", "Rows to skip (paging).");
const GROUP: Arg = opt(
    "group",
    Kind::Str,
    "--group",
    "Only this group, e.g. Quest.",
);
const ART: Arg = opt(
    "art",
    Kind::Bool,
    "--art",
    "Include art groups (textures, materials, appearances, ...).",
);

const TOOLS: &[Tool] = &[
    Tool {
        name: "builds",
        description: "Indexed builds: label, id, game version, file counts, whether a snapshot exists.",
        command: &["builds"],
        args: &[],
    },
    Tool {
        name: "search",
        description: "Search one build by SNO id, file name, display name (colour markup ignored), string text, \
            GBID or GameBalance row name, server message, label hash or raw number. An SNO id the build has no \
            file for comes back as a `missing` hit with its status and a referencing file. Hits are grouped by how \
            they matched.",
        command: &["search"],
        args: &[
            pos("query", "What to look for."),
            BUILD,
            opt_or("limit", Kind::Int, "--limit", "20", "Hits per kind."),
            opt(
                "scope",
                Kind::Str,
                "--scope",
                "Only these kinds, comma-separated: names, display, text, ids, rows, messages, missing, values.",
            ),
            opt(
                "group",
                Kind::Str,
                "--group",
                "Only files of these groups, comma-separated.",
            ),
        ],
    },
    Tool {
        name: "get",
        description: "One file: header (group, name, display name, SNO, icon), its StringList text and \
            everything it references, with each target's status (ok, encrypted, replaced, notExported, missing). \
            row, marker or path return just that sub-tree of the JSON (row also lists the files reading the row).",
        command: &["get"],
        args: &[
            KEY,
            BUILD,
            opt(
                "json_depth",
                Kind::Int,
                "--json-depth",
                "Also include the file's JSON (without __* fields) down to this depth.",
            ),
            opt(
                "row",
                Kind::Str,
                "--row",
                "A GameBalance row name: return that row's fields and the files that read it.",
            ),
            opt(
                "marker",
                Kind::Int,
                "--marker",
                "A MarkerSet marker nID: return that marker.",
            ),
            opt(
                "path",
                Kind::Str,
                "--path",
                "A JSON path such as ptData.0.tEntries.3 or ptData[0].tEntries[name=S15_Example] (an array element by field value; a bare name matches name, tHeader.szName, szName or a reference's name): return that sub-tree.",
            ),
        ],
    },
    Tool {
        name: "refs",
        description: "References from a file (default) or to it (incoming: true). Incoming without a group \
            gives counts per source group; add group (and kind) to list the files.",
        command: &["refs"],
        args: &[
            KEY,
            BUILD,
            opt(
                "incoming",
                Kind::Bool,
                "--in",
                "List what references the file instead.",
            ),
            opt(
                "group",
                Kind::Str,
                "--group",
                "Source group for incoming references, e.g. Quest.",
            ),
            opt(
                "kind",
                Kind::Str,
                "--kind",
                "Incoming reference kind: sno (default), gbid, image or label.",
            ),
            opt_or("limit", Kind::Int, "--limit", "100", "Rows to return."),
            OFFSET,
        ],
    },
    Tool {
        name: "graph",
        description: "Breadth-first reference graph from a file: nodes (group, name, depth, degrees) and the \
            links between them with their field paths. Art groups and hubs are left out unless asked.",
        command: &["graph"],
        args: &[
            KEY,
            BUILD,
            opt_or("depth", Kind::Int, "--depth", "1", "Levels to walk (1-5)."),
            opt(
                "direction",
                Kind::Str,
                "--direction",
                "out (default), in or both.",
            ),
            opt_or("max_nodes", Kind::Int, "--max-nodes", "150", "Node cap."),
            opt(
                "groups",
                Kind::List,
                "--groups",
                "Only reach files in these groups.",
            ),
            ART,
            opt(
                "hub_limit",
                Kind::Int,
                "--hub-limit",
                "Don't expand nodes with more references than this (default 300, 0: no limit).",
            ),
        ],
    },
    Tool {
        name: "path",
        description: "A shortest reference chain between two files or SNO ids, with the field path of each \
            link. direction out: `from` references its way to `to`; in: the reverse; both: links either way. \
            Pass the middle of a chain in `avoid` to look for another one.",
        command: &["path"],
        args: &[
            pos("from", "Start: SNO id, Group/Name or name."),
            pos("to", "End: SNO id, Group/Name or name."),
            BUILD,
            opt(
                "direction",
                Kind::Str,
                "--direction",
                "out (default), in or both.",
            ),
            ART,
            opt(
                "hub_limit",
                Kind::Int,
                "--hub-limit",
                "Don't walk through nodes with more references than this (default 1000, 0: no limit).",
            ),
            opt(
                "avoid",
                Kind::List,
                "--avoid",
                "Files or SNO ids the chain must not pass through.",
            ),
            opt(
                "max_links",
                Kind::Int,
                "--max-links",
                "Longest chain in links (default 8, at most 12).",
            ),
        ],
    },
    Tool {
        name: "placements",
        description: "Where a file is placed in the world: markers in MarkerSets that place it (positions, \
            world or tile coordinates) and global_markers entries (world positions, portals and their \
            destinations), plus the plain-English text of every condition that gates those entries.",
        command: &["placements", "--explain"],
        args: &[KEY, BUILD, LIMIT_50, OFFSET],
    },
    Tool {
        name: "logic",
        description: "Readable logic: a Condition as a tree of plain-English tests, a Quest as its phases and \
            what each waits for, a World as how to get in (portals, arrival points, quests); other files list \
            the conditions inside them.",
        command: &["logic"],
        args: &[
            KEY,
            BUILD,
            opt_or(
                "text",
                Kind::Bool,
                "--text",
                "true",
                "Readable text (default) instead of JSON.",
            ),
        ],
    },
    Tool {
        name: "near",
        description: "SNO ids next to one, exported or not: the closest thing the export has to \"created \
            around the same time\". With vs, ids an older build doesn't know are marked new.",
        command: &["near"],
        args: &[
            KEY,
            BUILD,
            opt_or("count", Kind::Int, "--count", "15", "Ids on each side."),
            GROUP,
            opt(
                "vs",
                Kind::Str,
                "--vs",
                "An older build to mark new ids against.",
            ),
        ],
    },
    Tool {
        name: "values",
        description: "Every file holding a number (an integer, or a float at 6 significant digits), with the \
            fields that hold it.",
        command: &["values"],
        args: &[pos("value", "The number."), BUILD, GROUP, LIMIT_50, OFFSET],
    },
    Tool {
        name: "dangling",
        description: "References that point at no exported file (missing, notExported, encrypted, replaced), \
            most used first.",
        command: &["dangling"],
        args: &[
            BUILD,
            opt(
                "status",
                Kind::Str,
                "--status",
                "missing, notExported, encrypted or replaced.",
            ),
            opt("group", Kind::Str, "--group", "Only targets of this group."),
            opt(
                "text",
                Kind::Str,
                "--text",
                "Only targets whose SNO id, name or group contains this text.",
            ),
            LIMIT_50,
            OFFSET,
        ],
    },
    Tool {
        name: "orphans",
        description: "Files nothing references, per group. Groups that are 90 %+ unreferenced (loaded by type) \
            are left out unless all or group is given.",
        command: &["orphans"],
        args: &[
            BUILD,
            GROUP,
            opt("all", Kind::Bool, "--all", "Include groups loaded by type."),
            opt_or("limit", Kind::Int, "--limit", "100", "Rows to return."),
            OFFSET,
        ],
    },
    Tool {
        name: "diff",
        description: "What changed in one file between two builds, field by field (noise rules applied \
            unless noise is true).",
        command: &["diff"],
        args: &[
            KEY,
            Arg {
                required: true,
                ..opt("build", Kind::Str, "--build", "The newer build.")
            },
            Arg {
                required: true,
                ..opt("vs", Kind::Str, "--vs", "The older build.")
            },
            opt(
                "noise",
                Kind::Bool,
                "--noise",
                "Include rows the noise rules filter out.",
            ),
        ],
    },
    Tool {
        name: "fields",
        description: "Field query: files of a group whose field matches, e.g. `Recipe.bRecipeIsHidden = 1`, \
            `Item.tRequirementsToBeActive.arSeasons contains Season/Season 15`, `Condition.eWorldTier >= 13`. The \
            path after the group may be partial (matched at the end of each field path); array indexes don't count \
            and `*` is any one key. Operators: = != < <= > >= contains ~ (text contains), or none (field exists). \
            References match by SNO id, Group/Name or name. Reads the group's files (seconds for big groups). \
            With since, only fields that changed from that older build (needs the compare's field pass). With \
            list, the group's fields (path, files holding it in a sample, kind, examples) instead.",
        command: &["fields"],
        args: &[
            Arg {
                name: "query",
                kind: Kind::Str,
                flag: None,
                required: false,
                default: None,
                description: "The query (leave out with list).",
            },
            BUILD,
            opt(
                "since",
                Kind::Str,
                "--since",
                "Older build: only fields changed since it.",
            ),
            opt(
                "list",
                Kind::Str,
                "--list",
                "A group whose fields to list instead of querying.",
            ),
            opt_or("limit", Kind::Int, "--limit", "100", "Files to return."),
        ],
    },
    Tool {
        name: "compare",
        description: "Compare two builds (a older, b newer): a summary per group, or with list or a filter \
            the changed files. patterns, markers, global_markers, watch and report need the field pass, which \
            this server doesn't run (run `hcodex compare A B --fields` or open Compare in the app first).",
        command: &["compare"],
        args: &[
            pos("a", "The older build."),
            pos("b", "The newer build."),
            opt("list", Kind::Bool, "--list", "List changed files."),
            opt(
                "status",
                Kind::Str,
                "--status",
                "added, removed, modified or renamed.",
            ),
            opt(
                "verdict",
                Kind::Str,
                "--verdict",
                "real, noise, pending or error.",
            ),
            GROUP,
            opt("text", Kind::Str, "--text", "Part of the file name."),
            ART,
            opt(
                "patterns",
                Kind::Bool,
                "--patterns",
                "Group real changes by what changed.",
            ),
            opt(
                "fields_only",
                Kind::Bool,
                "--fields-only",
                "With patterns: leave the values out.",
            ),
            opt(
                "noise_rules",
                Kind::Bool,
                "--noise-rules",
                "With patterns: what the noise rules folded away, by rule and field, with counts and sample files.",
            ),
            opt(
                "markers",
                Kind::Bool,
                "--markers",
                "Marker sets whose markers changed (gameplay only unless all).",
            ),
            opt(
                "all",
                Kind::Bool,
                "--all",
                "With markers: every marker change.",
            ),
            opt(
                "global_markers",
                Kind::Bool,
                "--global-markers",
                "Global markers added, removed or changed. With patterns: grouped by field, plus odd ones out (a marker that didn't get a change most of its siblings got).",
            ),
            opt(
                "watch",
                Kind::Str,
                "--watch",
                "A watch list name or a pattern over file names.",
            ),
            opt(
                "report",
                Kind::Str,
                "--report",
                "unreferenced, newly-referenced, refs-changed, new-dangling, unlocked or newly-encrypted.",
            ),
            opt_or("limit", Kind::Int, "--limit", "100", "Rows to return."),
            OFFSET,
        ],
    },
    Tool {
        name: "hash",
        description: "The ×33 name hash used for GBIDs and StringList labels.",
        command: &["hash"],
        args: &[Arg {
            kind: Kind::List,
            ..pos("text", "One or more names.")
        }],
    },
    Tool {
        name: "enums",
        description: "Enum value names in use (inferred seeds, the export's enum files and the user's own \
            names). With key, one enum.",
        command: &["enums"],
        args: &[
            Arg {
                required: false,
                ..pos("key", "An enum name.")
            },
            BUILD,
        ],
    },
    Tool {
        name: "watch_lists",
        description: "The user's watch lists (named patterns over file names) for compare's watch report.",
        command: &["watch"],
        args: &[],
    },
];

fn schema(tool: &Tool) -> Value {
    let mut props = Map::new();
    let mut required = Vec::new();
    for a in tool.args {
        let mut p = match a.kind {
            Kind::Str => json!({"type": "string"}),
            Kind::Int => json!({"type": "integer"}),
            Kind::Bool => json!({"type": "boolean"}),
            Kind::List => json!({"type": "array", "items": {"type": "string"}}),
        };
        p["description"] = json!(a.description);
        if let Some(d) = a.default {
            p["default"] = match a.kind {
                Kind::Int => json!(d.parse::<i64>().unwrap_or_default()),
                Kind::Bool => json!(d == "true"),
                _ => json!(d),
            };
        }
        props.insert(a.name.to_owned(), p);
        if a.required {
            required.push(a.name);
        }
    }
    json!({"type": "object", "properties": props, "required": required, "additionalProperties": false})
}

fn tool_list() -> Value {
    let tools: Vec<Value> = TOOLS
        .iter()
        .map(|t| {
            json!({
                "name": t.name,
                "description": t.description,
                "inputSchema": schema(t),
                "annotations": {"readOnlyHint": true, "openWorldHint": false},
            })
        })
        .collect();
    json!({ "tools": tools })
}

fn scalar(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

/// The `hcodex` command line for one call.
fn argv(
    tool: &Tool,
    args: &Map<String, Value>,
    default_build: Option<&str>,
) -> Result<Vec<String>, String> {
    if let Some(extra) = args
        .keys()
        .find(|k| !tool.args.iter().any(|a| a.name == *k))
    {
        return Err(format!("{} doesn't take '{extra}'", tool.name));
    }
    let mut out: Vec<String> = vec!["hcodex".into()];
    out.extend(tool.command.iter().map(|s| s.to_string()));
    let mut options: Vec<String> = Vec::new();
    let mut positionals: Vec<String> = Vec::new();
    for a in tool.args {
        let given = args.get(a.name).filter(|v| !v.is_null());
        let value: Option<Value> = match (given, a.default, a.name) {
            (Some(v), _, _) => Some(v.clone()),
            (None, _, "build") => default_build.map(|b| json!(b)),
            (None, Some(d), _) => Some(match a.kind {
                Kind::Bool => json!(d == "true"),
                _ => json!(d),
            }),
            (None, None, _) => None,
        };
        let Some(value) = value else {
            if a.required {
                return Err(format!("{} needs '{}'", tool.name, a.name));
            }
            continue;
        };
        let bad = || format!("'{}' has the wrong type", a.name);
        let items: Vec<String> = match (&a.kind, &value) {
            (Kind::Bool, Value::Bool(false)) => continue,
            (Kind::Bool, Value::Bool(true)) => Vec::new(),
            (Kind::Bool, _) => return Err(bad()),
            (Kind::List, Value::Array(vs)) => vs
                .iter()
                .map(scalar)
                .collect::<Option<_>>()
                .ok_or_else(bad)?,
            (Kind::List, v) => vec![scalar(v).ok_or_else(bad)?],
            (Kind::Int, v) => {
                let s = scalar(v).ok_or_else(bad)?;
                s.parse::<i64>().map_err(|_| bad())?;
                vec![s]
            }
            (Kind::Str, v) => vec![scalar(v).ok_or_else(bad)?],
        };
        // `--name=value`, and positionals after `--`, keep values that start with '-' from reading as flags.
        match a.flag {
            Some(flag) if matches!(a.kind, Kind::Bool) => options.push(flag.into()),
            Some(flag) if matches!(a.kind, Kind::List) => {
                options.push(format!("{flag}={}", items.join(",")))
            }
            Some(flag) => options.push(format!("{flag}={}", items[0])),
            None => positionals.extend(items),
        }
    }
    out.extend(options);
    if !positionals.is_empty() {
        out.push("--".into());
        out.extend(positionals);
    }
    Ok(out)
}

/// Runs one tool call: (text, is_error).
fn call(name: &str, args: &Map<String, Value>, default_build: Option<&str>) -> (String, bool) {
    let Some(tool) = TOOLS.iter().find(|t| t.name == name) else {
        return (format!("no tool called '{name}'"), true);
    };
    let argv = match argv(tool, args, default_build) {
        Ok(a) => a,
        Err(e) => return (e, true),
    };
    let cli = match Cli::try_parse_from(&argv) {
        Ok(c) => c,
        Err(e) => return (e.to_string(), true),
    };
    let started = std::time::Instant::now();
    let result = run(cli);
    eprintln!(
        "hcodex mcp: {} in {:.0} ms{}",
        argv[1..].join(" "),
        started.elapsed().as_secs_f64() * 1000.0,
        if result.is_err() { " (failed)" } else { "" }
    );
    match result {
        // Compact JSON costs fewer tokens than the CLI's pretty print; readable text stays as it is.
        Ok(text) => (
            serde_json::from_str::<Value>(&text)
                .map(|v| v.to_string())
                .unwrap_or(text),
            false,
        ),
        Err(e) => (format!("{e:#}"), true),
    }
}

fn cut(mut text: String) -> String {
    if text.chars().count() <= MAX_TEXT {
        return text;
    }
    let at = text
        .char_indices()
        .nth(MAX_TEXT)
        .map(|(i, _)| i)
        .unwrap_or(text.len());
    text.truncate(at);
    text.push_str(&format!(
        "\n… cut at {MAX_TEXT} characters. Ask for fewer rows (limit, offset), narrow it (group, depth), or use \
         the hcodex CLI for the whole result."
    ));
    text
}

/// The reply to one message, or None for notifications.
pub fn handle(msg: &Value, default_build: Option<&str>) -> Option<Value> {
    let id = msg.get("id").cloned()?;
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let result = match method {
        "initialize" => {
            let asked = params.get("protocolVersion").and_then(Value::as_str);
            let version = asked
                .filter(|v| PROTOCOLS.contains(v))
                .unwrap_or(PROTOCOLS[0]);
            json!({
                "protocolVersion": version,
                "capabilities": {"tools": {"listChanged": false}},
                "serverInfo": {"name": "horadric-codex", "title": "Horadric Codex", "version": env!("CARGO_PKG_VERSION")},
                "instructions": INSTRUCTIONS,
            })
        }
        "ping" => json!({}),
        "tools/list" => tool_list(),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let empty = Map::new();
            let args = params
                .get("arguments")
                .and_then(Value::as_object)
                .unwrap_or(&empty);
            let (text, is_error) = call(name, args, default_build);
            json!({"content": [{"type": "text", "text": cut(text)}], "isError": is_error})
        }
        _ => {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": {"code": -32601, "message": format!("method not found: {method}")},
            }));
        }
    };
    Some(json!({"jsonrpc": "2.0", "id": id, "result": result}))
}

/// Serves until stdin closes.
pub fn serve(default_build: Option<String>) -> Result<()> {
    eprintln!(
        "hcodex mcp: ready ({} tools{})",
        TOOLS.len(),
        default_build
            .as_deref()
            .map(|b| format!(", default build {b}"))
            .unwrap_or_default()
    );
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(Value::Array(batch)) => {
                let replies: Vec<Value> = batch
                    .iter()
                    .filter_map(|m| handle(m, default_build.as_deref()))
                    .collect();
                (!replies.is_empty()).then(|| Value::Array(replies))
            }
            Ok(msg) => handle(&msg, default_build.as_deref()),
            Err(e) => Some(json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": {"code": -32700, "message": format!("parse error: {e}")},
            })),
        };
        if let Some(reply) = reply {
            writeln!(stdout, "{reply}")?;
            stdout.flush()?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap_or_default()
    }

    fn tool(name: &str) -> &'static Tool {
        TOOLS.iter().find(|t| t.name == name).unwrap()
    }

    #[test]
    fn every_tool_parses_as_a_command() {
        // Required arguments filled with placeholders must make a valid hcodex command line.
        for t in TOOLS {
            let mut a = Map::new();
            for arg in t.args.iter().filter(|a| a.required) {
                a.insert(
                    arg.name.into(),
                    match arg.kind {
                        Kind::List => json!(["x"]),
                        Kind::Int => json!(1),
                        _ => json!("x"),
                    },
                );
            }
            let line = argv(t, &a, Some("b")).unwrap();
            assert!(Cli::try_parse_from(&line).is_ok(), "{}: {line:?}", t.name);
        }
    }

    #[test]
    fn arguments_become_flags() {
        let line = argv(
            tool("path"),
            &args(json!({"from": "Quest/A", "to": "-5", "direction": "both", "art": true, "avoid": ["1", 2]})),
            None,
        )
        .unwrap();
        assert_eq!(
            line,
            [
                "hcodex",
                "path",
                "--direction=both",
                "--art",
                "--avoid=1,2",
                "--",
                "Quest/A",
                "-5"
            ]
        );
        assert!(Cli::try_parse_from(&line).is_ok());
        // defaults fill in, the server's build stands in, false flags vanish
        let line = argv(tool("logic"), &args(json!({"key": "9001"})), Some("3.3.0")).unwrap();
        assert_eq!(
            line,
            ["hcodex", "logic", "--build=3.3.0", "--text", "--", "9001"]
        );
        let line = argv(
            tool("logic"),
            &args(json!({"key": "9001", "text": false})),
            None,
        )
        .unwrap();
        assert_eq!(line, ["hcodex", "logic", "--", "9001"]);
        assert!(argv(tool("get"), &args(json!({})), None).is_err());
        assert!(argv(tool("get"), &args(json!({"key": "a", "nope": 1})), None).is_err());
        assert!(
            argv(
                tool("search"),
                &args(json!({"query": "a", "limit": "many"})),
                None
            )
            .is_err()
        );
    }

    #[test]
    fn protocol_messages() {
        let init = handle(
            &json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}),
            None,
        )
        .unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
        assert!(
            handle(
                &json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
                None
            )
            .is_none()
        );
        let list = handle(
            &json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
            None,
        )
        .unwrap();
        assert_eq!(
            list["result"]["tools"].as_array().unwrap().len(),
            TOOLS.len()
        );
        let hash = handle(
            &json!({"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "hash", "arguments": {"text": ["Dungeon"]}}}),
            None,
        )
        .unwrap();
        assert_eq!(hash["result"]["isError"], false);
        assert!(
            hash["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("\"hash\"")
        );
        let bad = handle(&json!({"jsonrpc": "2.0", "id": 4, "method": "nope"}), None).unwrap();
        assert_eq!(bad["error"]["code"], -32601);
        let unknown = handle(
            &json!({"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "index"}}),
            None,
        )
        .unwrap();
        assert_eq!(unknown["result"]["isError"], true);
    }

    #[test]
    fn long_results_are_cut() {
        let text = cut("é".repeat(MAX_TEXT + 10));
        assert!(text.starts_with(&"é".repeat(MAX_TEXT)));
        assert!(text.contains("cut at"));
    }
}
