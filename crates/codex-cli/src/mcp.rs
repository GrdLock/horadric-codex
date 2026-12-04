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

/// Longest tool result, in characters. Longer JSON results come in pages over their largest list (text ones
/// by characters); only a single item longer than this is cut.
const MAX_TEXT: usize = 60_000;

const INSTRUCTIONS: &str = "Read-only access to Horadric Codex indexes of Diablo IV data JSON exports. Files are \
named by SNO id, Group/Name (e.g. Quest/QST_Example) or a bare name. Most tools take `build` (a build label or \
id from `builds`); it can be left out when only one build is indexed or the server was started with --build. \
Start with `search` to find files, `get` to read one, `refs` (incoming with `incoming: true`) for what references \
it, `placements` for where it is placed in the world (with the conditions in plain English) and `logic` for \
conditions, quests and how to get into a world. Enum names marked '?' are inferred, not confirmed. Results leave out empty fields (compact: false keeps them). A long result comes in pages: it carries `_page` (list, offset, returned, total, nextCursor); call the tool again with the same arguments plus cursor = nextCursor for the next page, and page_limit to take fewer items at a time.";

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
        name: "gb_row",
        description: "GameBalance rows whose name contains the text, across every table (or one table). A single or exact match comes back in full: its fields, where it sits in the table and the files that read it.",
        command: &["row"],
        args: &[
            pos("name", "Part of a row name, e.g. PopupRift."),
            BUILD,
            opt(
                "table",
                Kind::Str,
                "--table",
                "Only this GameBalance table (SNO id, Group/Name or name).",
            ),
            opt_or("limit", Kind::Int, "--limit", "30", "Rows to list."),
            opt_or(
                "depth",
                Kind::Int,
                "--depth",
                "3",
                "JSON depth of the matched row.",
            ),
        ],
    },
    Tool {
        name: "messages",
        description: "Server messages (ScriptEventParamString text, e.g. EVENT_WORLD_SECRET_KILL) containing the text, with the files that send or listen for each. For the quest callbacks waiting on a message, use triggers with param.",
        command: &["search", "--scope=messages"],
        args: &[
            pos("query", "Part of a message."),
            BUILD,
            opt_or("limit", Kind::Int, "--limit", "30", "Hits to return."),
            opt(
                "group",
                Kind::Str,
                "--group",
                "Only files of these groups, comma-separated.",
            ),
        ],
    },
    Tool {
        name: "triggers",
        description: "Trigger census: quest callbacks by the event they wait for (36 server message, 57 power or emote, 32 interact, 22 equip, 18 pickup, 74 phase started, ...), each with its parameter (message, actor, item, marker), quest, phase, filters and condition, plus counts per event type. vs lists only callbacks new or changed since that older build.",
        command: &["triggers"],
        args: &[
            BUILD,
            opt(
                "event",
                Kind::List,
                "--event",
                "Event type numbers, e.g. [\"36\", \"32\"].",
            ),
            opt(
                "param",
                Kind::Str,
                "--param",
                "Part of the parameter (message, actor, item, marker) or the condition's name.",
            ),
            opt(
                "quest",
                Kind::Str,
                "--quest",
                "Part of the quest name, or its SNO.",
            ),
            opt(
                "vs",
                Kind::Str,
                "--vs",
                "Older build: only callbacks new or changed since it.",
            ),
            LIMIT_50,
            OFFSET,
        ],
    },
    Tool {
        name: "variables",
        description: "Designer variables (the notes the game keeps on a character): every row of every *DesignerVariables table with scope, type, storage and reset fields (raw numbers; names marked uncertain), the files that read it by GBID, and flags: unread, rare (a reset value at most 2 variables use), new / changed since vs.",
        command: &["variables"],
        args: &[
            BUILD,
            opt(
                "vs",
                Kind::Str,
                "--vs",
                "Older build: flag rows new or changed since it.",
            ),
            opt(
                "name",
                Kind::Str,
                "--name",
                "Part of the row or table name.",
            ),
            opt(
                "flag",
                Kind::Str,
                "--flag",
                "Only rows with this flag: unread, rare, new or changed.",
            ),
        ],
    },
    Tool {
        name: "server_text",
        description: "Text with no sender in the client: rows of string lists that aren't an entity's own strings, each with how many files use the label (by name, by hash, as a server message; hashLists > 1 means a hash match may be another list's label), whether it is a blank template, and the first indexed build that has it. Per-list counts in lists.",
        command: &["server-text"],
        args: &[
            BUILD,
            opt("text", Kind::Str, "--text", "Part of the label or text."),
            opt("list", Kind::Str, "--list", "Only this string list."),
            opt(
                "no_sender",
                Kind::Bool,
                "--no-sender",
                "Only labels nothing in the client uses.",
            ),
            opt(
                "templates",
                Kind::Bool,
                "--templates",
                "Only blank templates.",
            ),
            opt(
                "new_since",
                Kind::Str,
                "--new-since",
                "Only labels this earlier build doesn't have.",
            ),
            opt_or("limit", Kind::Int, "--limit", "200", "Rows to return."),
            OFFSET,
        ],
    },
    Tool {
        name: "calendar",
        description: "Everything that depends on the real-world clock: Conditions testing the season (by reference), files and GameBalance rows whose name has a weekday, date or event/anniversary word (found by name), and designer variable timers (rare values flagged), each with the files that use it.",
        command: &["calendar"],
        args: &[
            BUILD,
            opt(
                "kind",
                Kind::Str,
                "--kind",
                "Only one kind: season, date, event or timer.",
            ),
            opt(
                "rare",
                Kind::Bool,
                "--rare",
                "Only timers with a rare value.",
            ),
            opt(
                "text",
                Kind::Str,
                "--text",
                "Part of a file or row name, or of the description.",
            ),
        ],
    },
    Tool {
        name: "tripwires",
        description: "The user's tripwires (saved facts about a build's contents: reference counts, field values, GameBalance row lists, logic text, label counts, file existence), each checked on the newest build (or build) and the one before it (or vs): status changed / stillTrue / unknown, what was found now and before, and the user's note. Changed first.",
        command: &["tripwire"],
        args: &[
            BUILD,
            opt(
                "vs",
                Kind::Str,
                "--vs",
                "The build to compare with (default: the one before).",
            ),
        ],
    },
    Tool {
        name: "implied",
        description: "Implied links of a file: files tied to it only by matching names, never by a reference field (a scene or world and its layer marker sets '<Scene> (<Layer>)', a world's own marker sets and tilesets, a file and its string list, a conversation and the sound bank of the same name). direction out = this file is the owner. Each link says why it was made and how sure it is (exact, prefix, inferred). The graph tool follows these links too (dashed, with 'why').",
        command: &["implied"],
        args: &[BUILD, KEY],
    },
    Tool {
        name: "pins_match",
        description: "Matches place names to map spots, as the Map's pin layers do: strongholds (by in-game name, placed at their subzone, linked to their quest), waypoints (by their level area's in-game name), worlds/subzones/level areas/scenes (by name or in-game name), placed actors (global markers), a file key (SNO or Group/Name) or coordinates 'x,y' (with world). Each name gets matched / ambiguous / unmatched and its candidate spots (world, x/y/z, the file and links).",
        command: &["pins", "match"],
        args: &[
            BUILD,
            opt(
                "world",
                Kind::Str,
                "--world",
                "World for bare coordinates; its matches come first.",
            ),
            Arg {
                kind: Kind::List,
                ..pos("names", "Place names, file names or coordinates.")
            },
        ],
    },
    Tool {
        name: "cipher_runs",
        description: "The finished Cipher bench runs (newest first): each with the recipe as one sentence, the recipe itself (codes, split, steps, method and its settings, texts, judges), how many versions it covered, its verdict (ruledOut / worthALook), the best score, the shuffled-control score and its top readings. Use it to see which ways of reading a set of codes were already tried. Runs are made in the app (Detective → Cipher bench) or with `hcodex cipher run`.",
        command: &["cipher", "runs"],
        args: &[],
    },
    Tool {
        name: "texture_captures",
        description: "The saved texture captures (oldest first): each recorded the content key of every texture in one install (label, install version and build key, the build that named the textures, when, how many textures, how many small copies were kept). Captures are taken in the app or with `hcodex captures take`.",
        command: &["captures", "list"],
        args: &[],
    },
    Tool {
        name: "texture_capture_compare",
        description: "Compares two texture captures (ids or labels, older first): counts of changed / added / removed / same textures (and 'recoded' when only encoding keys could be compared), then rows (SNO, name, status, which mips changed, whether both kept a copy). Changed content key = changed pixels.",
        command: &["captures", "compare"],
        args: &[
            pos("a", "The older capture (id or label)."),
            pos("b", "The newer capture (id or label)."),
            opt(
                "status",
                Kind::Str,
                "--status",
                "changed / recoded / added / removed / same (default: all but same).",
            ),
            opt(
                "name",
                Kind::Str,
                "--name",
                "Only textures whose name contains this.",
            ),
            opt(
                "kept",
                Kind::Bool,
                "--kept",
                "Only textures both captures kept a copy of.",
            ),
            opt(
                "limit",
                Kind::Int,
                "--limit",
                "Rows to return (default 100).",
            ),
            opt("offset", Kind::Int, "--offset", "Rows to skip."),
        ],
    },
    Tool {
        name: "area_history",
        description: "What changed at one place, build by build, across every indexed build (oldest first): a marker set (set, by name), a scene with all its layer sets (scene), or a box of a world (world + box 'x0,y0,x1,y1'). Each build lists its marker count and most common kinds; each step says 'no change' or what was added, removed (with nIDs), moved or changed, per set. Uses the marker diff; a box compares the placed actors and prefabs inside it.",
        command: &["area-history"],
        args: &[
            opt("set", Kind::Str, "--set", "MarkerSet name."),
            opt(
                "scene",
                Kind::Str,
                "--scene",
                "Scene name (all its layer sets).",
            ),
            opt("world", Kind::Str, "--world", "World name, with box."),
            opt(
                "box",
                Kind::Str,
                "--box",
                "x0,y0,x1,y1 in world coordinates.",
            ),
        ],
    },
    Tool {
        name: "near_spot",
        description: "Everything placed near a spot, on every tile layer and zone set including ones the map starts with off, sorted by distance: what it is, distance across, height above (+) or below (−), its layer, its prefab chain and its gate conditions. Give world + at (x,y or x,y,z), scene + at for a standalone scene, or set + marker for a marker of a world-coordinate set (a zone set such as '<Subzone> (<Layer>)'). With set + marker it also gives the object's facing (degrees from +x, local +x taken as forward) and what lies within 6° of that line, ahead or behind, up to 120 m. Reads marker sets only (no static scenery); generated worlds have no tiles, so they aren't covered.",
        command: &["near-spot"],
        args: &[
            BUILD,
            opt(
                "world",
                Kind::Str,
                "--world",
                "World (SNO, World/Name or name).",
            ),
            opt(
                "scene",
                Kind::Str,
                "--scene",
                "A standalone scene instead of a world.",
            ),
            opt("at", Kind::Str, "--at", "The spot: x,y or x,y,z."),
            opt(
                "set",
                Kind::Str,
                "--set",
                "The MarkerSet holding the object on the spot.",
            ),
            opt(
                "marker",
                Kind::Int,
                "--marker",
                "The object's marker nID in that set.",
            ),
            opt(
                "radius",
                Kind::Str,
                "--radius",
                "Metres (default 15, at most 60).",
            ),
        ],
    },
    Tool {
        name: "unusual",
        description: "What makes a file unusual: fields that few files of its group fill in (with the others that do), words in its text that at most 2 lines in the whole game use (with a related word, e.g. one prefix off, and where that appears), and lists whose length differs from its 3 closest siblings (same group and type, most shared fields). Each card has a big number, a sentence and links.",
        command: &["unusual"],
        args: &[BUILD, KEY],
    },
    Tool {
        name: "versions",
        description: "Every version of a text: markers in a MarkerSet (or in the sets that place an Actor) that stand on the same spot with different gate conditions, so the game shows one of them. Each version has its actor, its conditions, the rule that picks it as one sentence and the actor's string list (Name first). Conversations aren't covered.",
        command: &["versions"],
        args: &[BUILD, KEY],
    },
    Tool {
        name: "dormant",
        description: "Dormant interactables: every placed marker (gizmo, portal, ...) and global marker gated by a condition (gizmo, visibility, enable, layer), with the condition in plain English and a verdict with its evidence: open (nothing in the client rules it out), blocked (the client data rules it out, e.g. a keyed dungeon test for a world in no key list; inferred), season (depends on the season or date) or server (a variable or state the client doesn't set). counts are per verdict after the other filters.",
        command: &["dormant"],
        args: &[
            BUILD,
            opt(
                "vs",
                Kind::Str,
                "--vs",
                "An older build: rows whose marker set, actor or a condition is missing there are marked new.",
            ),
            opt(
                "verdict",
                Kind::Str,
                "--verdict",
                "Only one verdict: open, blocked, season or server.",
            ),
            opt("new", Kind::Bool, "--new", "Only rows new since vs."),
            opt(
                "watch",
                Kind::Str,
                "--watch",
                "Only rows whose actor, marker set or a condition matches this watch list (by name).",
            ),
            opt(
                "text",
                Kind::Str,
                "--text",
                "Part of an actor, marker set or condition name.",
            ),
            opt(
                "limit",
                Kind::Int,
                "--limit",
                "Rows to return (default 200).",
            ),
            opt("offset", Kind::Int, "--offset", "Rows to skip."),
        ],
    },
    Tool {
        name: "emotes",
        description: "Emote responders: every Emote with its power and how many quest callbacks wait for it; each responder (a callback waiting for the emote's power) with its quest, where to stand (the marker of the 'marker reached' step in the same phase, its zone and world position) and the phases it leads to; plus callbacks gated by a condition whose name mentions emotes (spelled out). hashRefs counts hash fields holding the emote's name hash.",
        command: &["emotes"],
        args: &[
            BUILD,
            opt(
                "text",
                Kind::Str,
                "--text",
                "Part of an emote, power or quest name.",
            ),
        ],
    },
    Tool {
        name: "history",
        description: "One file across every indexed build, oldest first: whether each build has it (file, encrypted, not exported, absent) and what changed between neighbouring builds (added, changed with field rows and string changes, renamed, removed, same). Noise rows are left out unless noise.",
        command: &["history"],
        args: &[
            KEY,
            opt(
                "build",
                Kind::Str,
                "--build",
                "The build to look the key up in (default: the newest).",
            ),
            opt(
                "noise",
                Kind::Bool,
                "--noise",
                "Include rows the noise rules filter out.",
            ),
        ],
    },
    Tool {
        name: "map_coverage",
        description: "Map coverage: every world drawn from scene chunks, linked to tiles, or neither, and the layer marker sets no world reaches (summary unless full).",
        command: &["map", "coverage"],
        args: &[
            BUILD,
            opt("full", Kind::Bool, "--full", "List every world and set."),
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
    for (name, ty, description) in PAGING_ARGS {
        props.insert(
            (*name).to_owned(),
            json!({"type": ty, "description": description}),
        );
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

// ---- paging and compact results ----

/// Arguments every tool takes, handled here rather than by the command.
const PAGING_ARGS: &[(&str, &str, &str)] = &[
    (
        "cursor",
        "string",
        "From a previous result's _page.nextCursor: the next page of the same call (same arguments).",
    ),
    (
        "page_limit",
        "integer",
        "Most list items per page (default: as many as fit).",
    ),
    (
        "compact",
        "boolean",
        "Leave out empty fields, nulls and timings (default true).",
    ),
];

/// Room kept for the `_page` note.
const PAGE_NOTE: usize = 400;

/// A fingerprint of a call, so a cursor can't be used with other arguments.
fn fingerprint(name: &str, args: &Map<String, Value>) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    name.hash(&mut h);
    let mut keys: Vec<&String> = args
        .keys()
        .filter(|k| !PAGING_ARGS.iter().any(|p| p.0 == k.as_str()))
        .collect();
    keys.sort();
    for k in keys {
        k.hash(&mut h);
        args[k].to_string().hash(&mut h);
    }
    format!("{:08x}", h.finish() as u32)
}

/// Drops nulls, empty strings, arrays and objects, and timing fields.
fn compact(v: Value) -> Value {
    match v {
        Value::Object(m) => Value::Object(
            m.into_iter()
                .filter(|(k, _)| k != "elapsedMs" && k != "elapsed_ms")
                .map(|(k, v)| (k, compact(v)))
                .filter(|(_, v)| match v {
                    Value::Null => false,
                    Value::String(s) => !s.is_empty(),
                    Value::Array(a) => !a.is_empty(),
                    Value::Object(o) => !o.is_empty(),
                    _ => true,
                })
                .collect(),
        ),
        Value::Array(a) => Value::Array(a.into_iter().map(compact).collect()),
        other => other,
    }
}

fn size(v: &Value) -> usize {
    v.to_string().chars().count()
}

/// The path (keys and indexes) of the largest array worth paging, searched a few levels deep.
fn largest_array(
    v: &Value,
    path: &mut Vec<String>,
    best: &mut Option<(usize, Vec<String>)>,
    depth: usize,
) {
    if depth > 5 {
        return;
    }
    match v {
        Value::Array(a) => {
            if a.len() >= 2 {
                let n = size(v);
                if best.as_ref().is_none_or(|b| n > b.0) {
                    *best = Some((n, path.clone()));
                }
            }
            // a list of one big item: look inside it
            if a.len() == 1 {
                path.push("0".into());
                largest_array(&a[0], path, best, depth + 1);
                path.pop();
            }
        }
        Value::Object(m) => {
            for (k, child) in m {
                path.push(k.clone());
                largest_array(child, path, best, depth + 1);
                path.pop();
            }
        }
        _ => {}
    }
}

fn at_path<'a>(v: &'a mut Value, path: &[String]) -> Option<&'a mut Value> {
    path.iter().try_fold(v, |v, k| match v {
        Value::Object(m) => m.get_mut(k),
        Value::Array(a) => k.parse::<usize>().ok().and_then(|i| a.get_mut(i)),
        _ => None,
    })
}

fn chars_cut(text: &str, from: usize, n: usize) -> (String, bool) {
    let mut it = text.chars().skip(from);
    let chunk: String = it.by_ref().take(n).collect();
    let more = it.next().is_some();
    (chunk, more)
}

/// One page of a tool's output: JSON is paged over its largest list, text by characters. Small results come back
/// whole. Errors are about the cursor.
fn page(
    text: String,
    fp: &str,
    cursor: Option<&str>,
    limit: Option<usize>,
    compact_mode: bool,
) -> Result<String, String> {
    // cursor: v1:<fingerprint>:<path or #text>:<offset>
    let parsed = match cursor {
        Some(c) => {
            let parts: Vec<&str> = c.splitn(4, ':').collect();
            let [v, f, path, offset] = parts[..] else {
                return Err("the cursor isn't one this server made".into());
            };
            if v != "v1" {
                return Err("the cursor isn't one this server made".into());
            }
            if f != fp {
                return Err("the cursor belongs to a call with other arguments; repeat that call's arguments".into());
            }
            let offset: usize = offset
                .parse()
                .map_err(|_| "bad cursor offset".to_string())?;
            Some((path.to_string(), offset))
        }
        None => None,
    };
    let value = serde_json::from_str::<Value>(&text).ok();
    let Some(mut value) = value else {
        // plain text, by characters
        let from = match &parsed {
            Some((p, o)) if p == "#text" => *o,
            Some(_) => return Err("this result is text; its cursor names a list".into()),
            None => 0,
        };
        if from == 0 && text.chars().count() <= MAX_TEXT {
            return Ok(text);
        }
        let n = MAX_TEXT - PAGE_NOTE;
        let (chunk, more) = chars_cut(&text, from, n);
        let note = if more {
            format!(
                "\n… characters {from}–{} of {}. Next page: cursor \"v1:{fp}:#text:{}\".",
                from + n,
                text.chars().count(),
                from + n
            )
        } else {
            format!("\n… characters {from}– (end).")
        };
        return Ok(chunk + &note);
    };
    if compact_mode {
        value = compact(value);
    }
    let whole = value.to_string();
    if parsed.is_none() && limit.is_none() && whole.chars().count() <= MAX_TEXT {
        return Ok(whole);
    }
    let (path, offset) = match parsed {
        Some((p, o)) if p != "#text" => (
            if p.is_empty() {
                Vec::new()
            } else {
                p.split('.').map(String::from).collect()
            },
            o,
        ),
        Some(_) => return Err("this result is JSON; its cursor names text".into()),
        None => {
            let mut best = None;
            largest_array(&value, &mut Vec::new(), &mut best, 0);
            match best {
                Some((_, p)) => (p, 0),
                None => return Ok(cut(whole)),
            }
        }
    };
    let items = match at_path(&mut value, &path) {
        Some(Value::Array(a)) => std::mem::take(a),
        _ => return Err("the cursor's list isn't in this result any more".into()),
    };
    let total = items.len();
    let rest = size(&value) + PAGE_NOTE;
    let budget = MAX_TEXT.saturating_sub(rest);
    let mut taken = Vec::new();
    let mut used = 0usize;
    for item in items.into_iter().skip(offset) {
        let n = size(&item) + 1;
        if !taken.is_empty() && (used + n > budget || limit.is_some_and(|l| taken.len() >= l)) {
            break;
        }
        used += n;
        taken.push(item);
    }
    let returned = taken.len();
    if let Some(slot) = at_path(&mut value, &path) {
        *slot = Value::Array(taken);
    }
    let next = offset + returned;
    let mut note = json!({
        "list": path.join("."),
        "offset": offset,
        "returned": returned,
        "total": total,
    });
    if next < total {
        note["nextCursor"] = json!(format!("v1:{fp}:{}:{next}", path.join(".")));
    }
    let out = match value {
        Value::Object(mut m) => {
            m.insert("_page".into(), note);
            Value::Object(m)
        }
        other => json!({"items": other, "_page": note}),
    };
    Ok(cut(out.to_string()))
}

/// A tool call with paging and compact output.
fn call_paged(
    name: &str,
    args: &Map<String, Value>,
    default_build: Option<&str>,
) -> (String, bool) {
    let cursor = args
        .get("cursor")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let limit = args
        .get("page_limit")
        .and_then(Value::as_u64)
        .map(|n| n.max(1) as usize);
    let compact_mode = args.get("compact").and_then(Value::as_bool).unwrap_or(true);
    let fp = fingerprint(name, args);
    let own: Map<String, Value> = args
        .iter()
        .filter(|(k, _)| !PAGING_ARGS.iter().any(|p| p.0 == k.as_str()))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let (text, is_error) = call(name, &own, default_build);
    if is_error {
        return (cut(text), true);
    }
    match page(text, &fp, cursor.as_deref(), limit, compact_mode) {
        Ok(t) => (t, false),
        Err(e) => (e, true),
    }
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
            let (text, is_error) = call_paged(name, args, default_build);
            json!({"content": [{"type": "text", "text": text}], "isError": is_error})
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
    fn long_results_come_in_pages() {
        let rows: Vec<Value> = (0..3000)
            .map(
                |i| json!({"id": i, "name": format!("Test_Row_{i:05}"), "empty": null, "list": []}),
            )
            .collect();
        let text = json!({"total": 3000, "elapsedMs": 1.5, "rows": rows}).to_string();
        let fp = "abcd0123";
        let first: Value =
            serde_json::from_str(&page(text.clone(), fp, None, None, true).unwrap()).unwrap();
        let p = &first["_page"];
        assert_eq!(p["list"], "rows");
        assert_eq!(p["offset"], 0);
        assert_eq!(p["total"], 3000);
        let n = p["returned"].as_u64().unwrap() as usize;
        assert!(n > 100 && n < 3000);
        // compact: nulls, empty lists and timings are gone
        assert!(first.get("elapsedMs").is_none());
        assert!(first["rows"][0].get("empty").is_none() && first["rows"][0].get("list").is_none());
        let cursor = p["nextCursor"].as_str().unwrap();
        let second: Value =
            serde_json::from_str(&page(text.clone(), fp, Some(cursor), None, true).unwrap())
                .unwrap();
        assert_eq!(second["rows"][0]["id"], n as u64);
        // page_limit takes fewer; the last page has no cursor
        let small: Value =
            serde_json::from_str(&page(text.clone(), fp, None, Some(10), true).unwrap()).unwrap();
        assert_eq!(small["_page"]["returned"], 10);
        let last: Value = serde_json::from_str(
            &page(
                text.clone(),
                fp,
                Some(&format!("v1:{fp}:rows:2995")),
                None,
                true,
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(last["_page"]["returned"], 5);
        assert!(last["_page"].get("nextCursor").is_none());
        // a cursor from other arguments is refused
        assert!(page(text.clone(), "ffffffff", Some(cursor), None, true).is_err());
        // small results come back whole; compact: false keeps empty fields
        let small = json!({"a": null, "b": [1]}).to_string();
        assert_eq!(
            page(small.clone(), fp, None, None, true).unwrap(),
            r#"{"b":[1]}"#
        );
        assert_eq!(
            page(small, fp, None, None, false).unwrap(),
            r#"{"a":null,"b":[1]}"#
        );
        // plain text pages by characters
        let long = "x".repeat(MAX_TEXT * 2);
        let t = page(long.clone(), fp, None, None, true).unwrap();
        assert!(t.contains(&format!("cursor \"v1:{fp}:#text:")));
        let t2 = page(
            long,
            fp,
            Some(&format!("v1:{fp}:#text:{}", MAX_TEXT - PAGE_NOTE)),
            None,
            true,
        )
        .unwrap();
        assert!(t2.starts_with('x'));
        // the fingerprint ignores the paging arguments
        let a = args(json!({"key": "1", "cursor": "x", "page_limit": 3}));
        assert_eq!(
            fingerprint("get", &a),
            fingerprint("get", &args(json!({"key": "1"})))
        );
        assert_ne!(
            fingerprint("get", &a),
            fingerprint("get", &args(json!({"key": "2"})))
        );
    }

    #[test]
    fn long_results_are_cut() {
        let text = cut("é".repeat(MAX_TEXT + 10));
        assert!(text.starts_with(&"é".repeat(MAX_TEXT)));
        assert!(text.contains("cut at"));
    }
}
