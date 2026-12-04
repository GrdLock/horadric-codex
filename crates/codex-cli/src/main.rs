//! `hcodex`: command-line access to Horadric Codex indexes.
//!
//! Every command prints JSON on stdout so Claude sessions and scripts can use it; progress and errors go
//! to stderr. `hcodex mcp` serves the read-only commands to Claude and other MCP clients over stdio.

mod mcp;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};
use codex_core::casc::{Casc, PayloadKind};
use codex_core::compare::{self, FieldProgress, Filter};
use codex_core::doc::{ChildOptions, Doc};
use codex_core::entity::{self, RefKind};
use codex_core::enums::{self, EnumTable};
use codex_core::graph::{self, Direction, GraphRequest, PathRequest};
use codex_core::placement::PlacementCache;
use codex_core::source::Source;
use codex_core::{
    detective, fieldquery, index, install, layout, logic, map, markerdiff, paths, registry,
    reports, schema, search, snapshot,
};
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
    /// Index a Diablo IV data JSON export folder (or update/resume an existing index with the same label).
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
        /// Point the build with this name at the folder when its own folder is gone (moved).
        #[arg(long)]
        repoint: bool,
    },
    /// Search names, display names, string text, SNO ids, GBIDs and row names, server messages, missing SNOs,
    /// hashes and numbers.
    Search {
        query: String,
        /// Build label or id (optional when only one build is indexed).
        #[arg(long)]
        build: Option<String>,
        /// Maximum hits per kind.
        #[arg(long, default_value_t = 50)]
        limit: usize,
        /// Only these kinds: names, display, text, ids, rows, messages, missing, values (comma-separated).
        #[arg(long, value_delimiter = ',')]
        scope: Vec<String>,
        /// Only files of these groups (comma-separated).
        #[arg(long, value_delimiter = ',')]
        group: Vec<String>,
    },
    /// Field query: files of a group whose field matches, e.g. "Recipe.bRecipeIsHidden = 1",
    /// "Item.arSeasons contains Season/Season 15", "Condition.eWorldTier >= 13". The path may be partial; `[]` and
    /// indexes don't count and `*` is any one key. Operators: = != < <= > >= contains ~ (text contains), or none
    /// (the field exists). --since OLDER keeps fields that changed from that build (needs the compare's field
    /// pass). --list GROUP lists a group's fields from a sample of its files instead.
    Fields {
        query: Option<String>,
        #[arg(long)]
        build: Option<String>,
        /// Only fields that changed since this (older) build.
        #[arg(long)]
        since: Option<String>,
        /// List the fields of this group (path, files holding it, kind, examples).
        #[arg(long)]
        list: Option<String>,
        /// Files sampled for --list.
        #[arg(long, default_value_t = 400)]
        sample: usize,
        #[arg(long, default_value_t = 200)]
        limit: usize,
    },
    /// SNO ids next to one (exported or not): the closest thing the export has to "created around the same
    /// time". KEY is an SNO id, Group/Name or a name. --vs marks ids the older build doesn't know.
    Near {
        key: String,
        #[arg(long)]
        build: Option<String>,
        /// Ids listed on each side.
        #[arg(long, default_value_t = 25)]
        count: usize,
        /// Only ids of this group.
        #[arg(long)]
        group: Option<String>,
        /// An older build: ids it doesn't know are marked new.
        #[arg(long)]
        vs: Option<String>,
    },
    /// Every file holding a number (integer, or a float at 6 significant digits), with the fields holding it.
    Values {
        value: String,
        #[arg(long)]
        build: Option<String>,
        #[arg(long)]
        group: Option<String>,
        #[arg(long, default_value_t = 50)]
        limit: usize,
        #[arg(long, default_value_t = 0)]
        offset: usize,
    },
    /// Quest callbacks by the event they wait for, with their parameter, quest, phase and condition.
    Triggers {
        #[arg(long)]
        build: Option<String>,
        /// Event type numbers, comma-separated (36 server message, 32 interact, 74 phase started…).
        #[arg(long, value_delimiter = ',')]
        event: Vec<i64>,
        /// Part of the parameter (message, actor, item, marker…) or the condition's name.
        #[arg(long)]
        param: Option<String>,
        /// Part of the quest name, or its SNO.
        #[arg(long)]
        quest: Option<String>,
        /// Only callbacks new or changed since this build.
        #[arg(long)]
        vs: Option<String>,
        #[arg(long, default_value_t = 100)]
        limit: usize,
        #[arg(long, default_value_t = 0)]
        offset: usize,
    },
    /// Designer variables: every row of every *DesignerVariables table with its scope, type, storage and reset fields,
    /// the files that read it, and flags (unread, rare reset value, new or changed since --vs).
    Variables {
        #[arg(long)]
        build: Option<String>,
        /// Older build: flag rows that are new or changed since it.
        #[arg(long)]
        vs: Option<String>,
        /// Part of the row or table name.
        #[arg(long)]
        name: Option<String>,
        /// Only rows with this flag: unread, rare, new or changed.
        #[arg(long)]
        flag: Option<String>,
    },
    /// Text with no sender in the client: rows of string lists that aren't an entity's own strings, with how many
    /// files use each label (by name, by hash, as a server message) and the first indexed build that has it.
    ServerText {
        #[arg(long)]
        build: Option<String>,
        /// Part of the label or text.
        #[arg(long)]
        text: Option<String>,
        /// Only this string list.
        #[arg(long)]
        list: Option<String>,
        /// Only labels nothing in the client uses.
        #[arg(long)]
        no_sender: bool,
        /// Only blank templates (placeholders and punctuation only).
        #[arg(long)]
        templates: bool,
        /// Only labels this earlier build doesn't have.
        #[arg(long)]
        new_since: Option<String>,
        #[arg(long, default_value_t = 200)]
        limit: usize,
        #[arg(long, default_value_t = 0)]
        offset: usize,
    },
    /// Everything that depends on the real-world clock: season tests, weekday/date and event names, variable timers.
    Calendar {
        #[arg(long)]
        build: Option<String>,
        /// Only one kind: season, date, event or timer.
        #[arg(long)]
        kind: Option<String>,
        /// Only timers with a rare value.
        #[arg(long)]
        rare: bool,
        /// Part of a file or row name, or of the description.
        #[arg(long)]
        text: Option<String>,
    },
    /// Tripwires: saved facts re-checked on the newest build (or --build) against the one before it (or --vs).
    /// --add saves a new one, with its expected answer taken from the build: a JSON check such as
    /// '{"kind":"refCount","file":"Item/Example","rule":{"rule":"zero"}}' (kinds refCount, fieldEquals, rowList,
    /// logicText, labelCount, fileExists).
    Tripwire {
        #[arg(long)]
        build: Option<String>,
        #[arg(long)]
        vs: Option<String>,
        /// A check (JSON) to save, its expected answer taken from the build.
        #[arg(long)]
        add: Option<String>,
        /// Why you set it (with --add).
        #[arg(long)]
        note: Option<String>,
        /// Remove the tripwire with this id.
        #[arg(long)]
        remove: Option<String>,
    },
    /// Cipher bench: `cipher run <recipe.json>` reads codes with a recipe (the JSON the Detective page saves) and
    /// prints the best readings; `cipher estimate` sizes a run; `cipher runs` and `cipher recipes` list what's saved.
    Cipher {
        #[command(subcommand)]
        command: CipherCommand,
    },
    /// Your own map pins: `pins match <names…>` matches place names, file names or coordinates to spots (strongholds,
    /// waypoints, places, placed actors); `pins list` prints the saved layers.
    Pins {
        #[command(subcommand)]
        command: PinsCommand,
    },
    /// Texture captures: `captures take` records the content key of every texture in an install (plus small copies
    /// of the watched ones); `captures compare <a> <b>` lists what changed; `captures regions <a> <b> <sno>` outlines
    /// the changed regions of a kept texture.
    Captures {
        #[command(subcommand)]
        command: CapturesCommand,
    },
    /// What changed at one place, build by build, across every indexed build: a marker set (--set), a scene with
    /// its layer sets (--scene), or a box of a world (--world and --box x0,y0,x1,y1). Uses the marker diff.
    AreaHistory {
        #[arg(long)]
        set: Option<String>,
        #[arg(long)]
        scene: Option<String>,
        #[arg(long)]
        world: Option<String>,
        /// x0,y0,x1,y1 (with --world).
        #[arg(long = "box")]
        bounds: Option<String>,
    },
    /// Everything placed near a spot (every layer and zone set, off ones too), sorted by distance, with height,
    /// layer and gate conditions; with --set/--marker, also which way that object faces and what lies along the line.
    /// Give --world and --at, --scene and --at, or a marker of a world-coordinate set (--set and --marker).
    NearSpot {
        #[arg(long)]
        world: Option<String>,
        #[arg(long)]
        scene: Option<String>,
        /// x,y or x,y,z.
        #[arg(long)]
        at: Option<String>,
        /// The MarkerSet holding the object on the spot.
        #[arg(long)]
        set: Option<String>,
        /// The object's marker nID in --set.
        #[arg(long)]
        marker: Option<i64>,
        #[arg(long, default_value_t = codex_core::nearspot::DEFAULT_RADIUS)]
        radius: f64,
        #[arg(long)]
        build: Option<String>,
    },
    /// What makes a file unusual: fields few files of its group fill in, rare words in its text, and lists whose size
    /// differs from its closest siblings.
    Unusual {
        key: String,
        #[arg(long)]
        build: Option<String>,
    },
    /// Implied links of a file: files tied to it only by matching names (a world and its layer marker sets, a file and
    /// its string list, a conversation and its sound bank), each with why it was made.
    Implied {
        key: String,
        #[arg(long)]
        build: Option<String>,
    },
    /// Every version of a text: markers in a MarkerSet (or in the sets that place an Actor) that stand on one spot
    /// with different gate conditions, each with the rule that picks it and its actor's text.
    Versions {
        /// A MarkerSet or an Actor: SNO, Group/Name or name.
        key: String,
        #[arg(long)]
        build: Option<String>,
    },
    /// Dormant interactables: placed markers and global markers gated by a condition, each with a verdict (open,
    /// blocked, season, server) and its evidence.
    Dormant {
        #[arg(long)]
        build: Option<String>,
        /// Mark rows new since this older build.
        #[arg(long)]
        vs: Option<String>,
        /// Only one verdict: open, blocked, season or server.
        #[arg(long)]
        verdict: Option<String>,
        /// Only rows new since --vs.
        #[arg(long)]
        new: bool,
        /// Only rows whose actor, marker set or a condition matches this watch list (its name).
        #[arg(long)]
        watch: Option<String>,
        /// Part of an actor, marker set or condition name.
        #[arg(long)]
        text: Option<String>,
        #[arg(long, default_value_t = 200)]
        limit: usize,
        #[arg(long, default_value_t = 0)]
        offset: usize,
    },
    /// Emote responders: quest steps that wait for an emote, where to stand and what happens next.
    Emotes {
        #[arg(long)]
        build: Option<String>,
        /// Part of an emote, power or quest name.
        #[arg(long)]
        text: Option<String>,
    },
    /// References that point at no exported file (missing, notExported, encrypted, replaced), most used first.
    Dangling {
        #[arg(long)]
        build: Option<String>,
        /// missing, notExported, encrypted or replaced.
        #[arg(long)]
        status: Option<String>,
        /// Only targets of this group.
        #[arg(long)]
        group: Option<String>,
        /// Only targets whose SNO id, name or group contains this text.
        #[arg(long)]
        text: Option<String>,
        #[arg(long, default_value_t = 100)]
        limit: usize,
        #[arg(long, default_value_t = 0)]
        offset: usize,
    },
    /// Files nothing references, per group. Groups that are 90 %+ unreferenced (loaded by type) are left out of the
    /// list unless --all or --group.
    Orphans {
        #[arg(long)]
        build: Option<String>,
        #[arg(long)]
        group: Option<String>,
        #[arg(long)]
        all: bool,
        #[arg(long, default_value_t = 200)]
        limit: usize,
        #[arg(long, default_value_t = 0)]
        offset: usize,
    },
    /// Keep a compressed copy of a build's export in the app data folder, so the build stays readable after its
    /// folder is deleted or replaced (run again to update or resume it).
    Snapshot {
        #[arg(long)]
        build: Option<String>,
        /// Delete the snapshot instead (the index and the export folder stay).
        #[arg(long)]
        remove: bool,
    },
    /// Compare the index's file-level references with d4data's outgoingSnoReferences.json.
    Validate {
        #[arg(long)]
        build: Option<String>,
    },
    /// Show one file: header, strings and what it references. KEY is an SNO id, Group/Name or a name.
    Get {
        key: String,
        #[arg(long)]
        build: Option<String>,
        /// Include the JSON tree (without `__*` fields) down to this depth.
        #[arg(long)]
        json_depth: Option<u32>,
        /// Show only this GameBalance row (by name), with the files that read it.
        #[arg(long)]
        row: Option<String>,
        /// Show only this MarkerSet marker (by nID).
        #[arg(long)]
        marker: Option<i64>,
        /// Show only the sub-tree at this path, e.g. `ptData.0.tEntries.3`, `.arPhases[2].arCallbackSets` or
        /// `ptData[0].tEntries[name=S15_Example]` (an element by field value; a bare name matches `name`,
        /// `tHeader.szName`, `szName` or a reference's name).
        #[arg(long)]
        path: Option<String>,
    },
    /// GameBalance rows whose name contains NAME, in every table (or one). A single or exact match comes with
    /// its fields and the files that read it.
    Row {
        name: String,
        #[arg(long)]
        build: Option<String>,
        /// Only rows of this table (SNO id, Group/Name or name of a GameBalance file).
        #[arg(long)]
        table: Option<String>,
        #[arg(long, default_value_t = 50)]
        limit: usize,
        /// JSON depth of the matched row's fields.
        #[arg(long, default_value_t = 3)]
        depth: u32,
    },
    /// List references to or from a file. Without --group, incoming references are counted per group.
    Refs {
        key: String,
        #[arg(long)]
        build: Option<String>,
        /// Incoming references (default: outgoing).
        #[arg(long = "in")]
        incoming: bool,
        /// Source group for incoming references, e.g. Quest.
        #[arg(long)]
        group: Option<String>,
        /// Reference kind for incoming references: sno, gbid, image or label.
        #[arg(long, default_value = "sno")]
        kind: String,
        #[arg(long, default_value_t = 200)]
        limit: usize,
        #[arg(long, default_value_t = 0)]
        offset: usize,
    },
    /// Walk the reference graph from a file.
    Graph {
        key: String,
        #[arg(long)]
        build: Option<String>,
        #[arg(long, default_value_t = 2)]
        depth: u32,
        /// out, in or both.
        #[arg(long, default_value = "out")]
        direction: String,
        #[arg(long, default_value_t = 2000)]
        max_nodes: usize,
        /// Only these groups (comma-separated).
        #[arg(long, value_delimiter = ',')]
        groups: Vec<String>,
        /// Include art groups (textures, materials, appearances, ...).
        #[arg(long)]
        art: bool,
        /// Don't expand nodes with more references than this (0: no limit).
        #[arg(long, default_value_t = 300)]
        hub_limit: i64,
        /// Leave out implied links (files tied only by matching names).
        #[arg(long)]
        no_implied: bool,
    },
    /// A shortest reference chain between two files (or SNO ids).
    Path {
        from: String,
        to: String,
        #[arg(long)]
        build: Option<String>,
        /// out (from references its way to to), in (the reverse) or both (links either way round).
        #[arg(long, default_value = "out")]
        direction: String,
        /// Include art groups (textures, materials, appearances, ...).
        #[arg(long)]
        art: bool,
        /// Don't walk through nodes with more references than this (0: no limit).
        #[arg(long, default_value_t = 1000)]
        hub_limit: i64,
        /// Files or SNO ids the chain must not pass through (comma-separated).
        #[arg(long, value_delimiter = ',')]
        avoid: Vec<String>,
        /// Longest chain, in links (1-12).
        #[arg(long, default_value_t = 8)]
        max_links: u32,
        /// Also walk implied links (files tied only by matching names).
        #[arg(long)]
        implied: bool,
    },
    /// Where a file is placed: MarkerSets that place it (with marker positions) and global markers.
    Placements {
        key: String,
        #[arg(long)]
        build: Option<String>,
        #[arg(long, default_value_t = 50)]
        limit: i64,
        #[arg(long, default_value_t = 0)]
        offset: i64,
        /// Add the plain-English text of every condition that gates the global markers listed.
        #[arg(long)]
        explain: bool,
    },
    /// Readable logic. A Condition reads as a tree of plain-English tests, a Quest as its phases and what each
    /// waits for, a World as "how do I get in?" (portals, arrival points, quests); any other file lists the
    /// conditions inside it.
    #[command(visible_aliases = ["cond", "quest", "entrances"])]
    Logic {
        key: String,
        #[arg(long)]
        build: Option<String>,
        /// Print readable text instead of JSON.
        #[arg(long)]
        text: bool,
    },
    /// Enum names in use: inferred seeds, the export's enum files and your own names. With KEY, one enum.
    Enums {
        key: Option<String>,
        /// The build whose enum files to include.
        #[arg(long)]
        build: Option<String>,
    },
    /// Watch lists: named patterns over file names, kept in watch-lists.json in the app data folder. Without
    /// arguments, lists them; with NAME and PATTERN, adds or replaces one; with --remove, drops it.
    Watch {
        name: Option<String>,
        /// A regular expression matched against file names, ignoring case.
        pattern: Option<String>,
        #[arg(long)]
        remove: bool,
    },
    /// Name an enum value (kept in enums.json in the app data folder), or drop your name with --reset.
    EnumSet {
        key: String,
        value: i64,
        name: Option<String>,
        #[arg(long)]
        note: Option<String>,
        #[arg(long)]
        reset: bool,
    },
    /// Compare two builds: A is the older one, B the newer. Prints a summary per group, or with --list (or any
    /// filter) the changed files. Results are kept in the app data folder.
    Compare {
        a: String,
        b: String,
        /// Also diff the modified files field by field (resumable; Ctrl+C stops and keeps what's done).
        #[arg(long)]
        fields: bool,
        /// List changed files instead of the summary.
        #[arg(long)]
        list: bool,
        /// added, removed, modified or renamed.
        #[arg(long)]
        status: Option<String>,
        /// real, noise, pending or error (needs --fields first).
        #[arg(long)]
        verdict: Option<String>,
        #[arg(long)]
        group: Option<String>,
        /// Part of the file name.
        #[arg(long)]
        text: Option<String>,
        /// Include art and audio groups in lists.
        #[arg(long)]
        art: bool,
        /// Group the files with real changes by what changed in them (needs --fields first). Takes --group,
        /// --text and --art.
        #[arg(long)]
        patterns: bool,
        /// With --patterns: group by the changed fields only, leaving the values out.
        #[arg(long)]
        fields_only: bool,
        /// With --patterns: the rows the noise rules folded away, grouped by rule and field (any verdict).
        #[arg(long)]
        noise_rules: bool,
        /// Marker sets whose markers changed (needs --fields first): gameplay changes only, unless --all.
        /// Takes --text.
        #[arg(long)]
        markers: bool,
        /// With --markers: every marker change, lights, decals and baked data included.
        #[arg(long)]
        all: bool,
        /// Every global marker (entrance, waypoint, cache) added, removed or changed. With --patterns: the
        /// changes grouped by field, plus the odd ones out (a marker that didn't change a field most of its
        /// siblings did: same actor, marker-set family, dungeon type or change). Takes --text.
        #[arg(long)]
        global_markers: bool,
        /// Files of both builds matching a watch list (its name) or a pattern, sorted by what happened to them.
        /// Takes --art.
        #[arg(long)]
        watch: Option<String>,
        /// A reference report: unreferenced (new files nothing references), newly-referenced, refs-changed,
        /// new-dangling, unlocked (encrypted before, readable now) or newly-encrypted. Takes --group and --art.
        #[arg(long)]
        report: Option<String>,
        #[arg(long, default_value_t = 200)]
        limit: i64,
        #[arg(long, default_value_t = 0)]
        offset: i64,
    },
    /// One file across every indexed build, oldest first: where it exists (file, encrypted, not exported,
    /// absent) and what changed between neighbouring builds (added, changed, noise, renamed, removed,
    /// encrypted, unlocked) with the field rows. KEY is resolved in --build (default: the newest build).
    History {
        key: String,
        #[arg(long)]
        build: Option<String>,
        /// Include rows the noise rules filter out.
        #[arg(long)]
        noise: bool,
    },
    /// What changed in one file between two builds, field by field. KEY is an SNO id, Group/Name or a name.
    Diff {
        key: String,
        /// The newer build.
        #[arg(long)]
        build: String,
        /// The older build to compare against.
        #[arg(long)]
        vs: String,
        /// Include rows the noise rules filter out.
        #[arg(long)]
        noise: bool,
    },
    /// Serve the read-only commands to Claude (or any MCP client) over stdio: `claude mcp add horadric-codex --
    /// hcodex mcp`. Every tool runs the command of the same name, so answers match the CLI.
    Mcp {
        /// Build used when a tool call names none.
        #[arg(long)]
        build: Option<String>,
    },
    /// Read-only look at a Diablo IV install's storage (CASC). Prints only; never writes files.
    Casc {
        #[command(subcommand)]
        command: CascCommand,
    },
    /// Map data: models, textures and areas read from a build plus its game install. Prints only.
    Map {
        #[command(subcommand)]
        command: MapCommand,
    },
    /// Build d4data-format JSON from your own install (read only; encrypted files are skipped, never decrypted).
    /// Extracting data from game files sits in a legal gray area: proceed at your own risk, keep Diablo IV closed,
    /// and prefer the community d4data repository. All game data is the property of Blizzard Entertainment.
    /// The first run prints the full disclaimer and needs --accept-risk.
    Extract {
        /// Accept the disclaimer (printed when it hasn't been accepted yet, or when its text changed).
        #[arg(long)]
        accept_risk: bool,
        /// The d4data folder whose definitions.json and attributeList.json match the install's patch.
        #[arg(long)]
        defs: PathBuf,
        /// A new or empty folder for the output (JSON goes to <out>/json).
        #[arg(long)]
        out: PathBuf,
        /// The game install (default: the first one found).
        #[arg(long)]
        install: Option<PathBuf>,
        /// Only these meta folders and packs, comma-separated (e.g. `Quest,StringList`), for tests.
        #[arg(long)]
        only: Option<String>,
    },
}

#[derive(Subcommand)]
enum CapturesCommand {
    /// The saved captures, oldest first.
    List,
    /// Takes a capture of an install, naming textures from a build's index (writes only to the app data folder).
    Take {
        #[arg(long)]
        build: Option<String>,
        /// The install folder (default: the first one found).
        #[arg(long)]
        install: Option<PathBuf>,
        #[arg(long)]
        label: Option<String>,
    },
    /// Compares two captures (ids or labels), older first.
    Compare {
        a: String,
        b: String,
        /// changed / recoded / added / removed / same (default: all but same).
        #[arg(long)]
        status: Option<String>,
        #[arg(long)]
        name: Option<String>,
        /// Only textures both captures kept a copy of.
        #[arg(long)]
        kept: bool,
        #[arg(long, default_value_t = 100)]
        limit: i64,
        #[arg(long, default_value_t = 0)]
        offset: i64,
    },
    /// The changed regions of one kept texture between two captures.
    Regions { a: String, b: String, sno: i64 },
    /// Shows or edits which textures get a small copy kept.
    Watch {
        #[arg(long)]
        add: Option<String>,
        #[arg(long)]
        remove: Option<String>,
        /// The longest side of a kept copy.
        #[arg(long)]
        side: Option<u32>,
    },
    /// Deletes a capture.
    Remove { id: String },
}

#[derive(Subcommand)]
enum CipherCommand {
    /// Runs a recipe file and prints the best readings (with --save, keeps it with the app's saved runs).
    Run {
        recipe: PathBuf,
        #[arg(long)]
        build: Option<String>,
        /// How many readings to print.
        #[arg(long, default_value_t = 20)]
        limit: usize,
        #[arg(long)]
        save: bool,
    },
    /// How many versions a recipe file covers and about how long it takes.
    Estimate {
        recipe: PathBuf,
        #[arg(long)]
        build: Option<String>,
    },
    /// Finished runs, newest first (ruled out or worth a look).
    Runs,
    /// Saved recipes and methods.
    Recipes,
}

#[derive(Subcommand)]
enum PinsCommand {
    /// The saved pin layers.
    List,
    /// Matches place names, file names (Group/Name, SNO) or coordinates (x,y with --world) to spots.
    Match {
        names: Vec<String>,
        /// The world for bare coordinates; its matches come first.
        #[arg(long)]
        world: Option<String>,
        #[arg(long)]
        build: Option<String>,
    },
}

#[derive(Subcommand)]
enum MapCommand {
    /// Decode appearances: parts, vertices, triangles, textures and anything that couldn't be read.
    /// Several keys print an array.
    Model {
        #[arg(required = true)]
        keys: Vec<String>,
        #[arg(long)]
        build: Option<String>,
        /// Install folder (default: the one set for the build, else one with the build's version).
        #[arg(long)]
        install: Option<PathBuf>,
    },
    /// Decode textures and compare each with its stored average colour. Several keys print an array.
    Texture {
        #[arg(required = true)]
        keys: Vec<String>,
        #[arg(long)]
        build: Option<String>,
        #[arg(long)]
        install: Option<PathBuf>,
        /// Largest side to decode.
        #[arg(long, default_value_t = 512)]
        max: u32,
        /// Decode this exact mip level instead (full size).
        #[arg(long)]
        level: Option<usize>,
        /// Also print the texture's mips and atlas frames.
        #[arg(long)]
        info: bool,
    },
    /// Sample textures of every format and report how well each decodes (average-colour check).
    Formats {
        #[arg(long)]
        build: Option<String>,
        #[arg(long)]
        install: Option<PathBuf>,
        /// Samples per format.
        #[arg(long, default_value_t = 20)]
        per_format: usize,
        /// Texture files to read while looking for samples.
        #[arg(long, default_value_t = 6000)]
        scan: usize,
        /// For formats without a decoder, try every layout whose size fits and report each one's error.
        #[arg(long)]
        candidates: bool,
    },
    /// Worlds made of scene-chunk tiles, largest first.
    Worlds {
        #[arg(long)]
        build: Option<String>,
    },
    /// Worlds, zones, level areas and scenes whose name or in-game name contains the text (or with that SNO id).
    Find {
        query: String,
        #[arg(long, default_value_t = 20)]
        limit: usize,
        #[arg(long)]
        build: Option<String>,
    },
    /// Where a world, zone, level area or scene lies: the world tiles it covers and its global markers.
    Place {
        /// SNO id, Group/Name or name.
        key: String,
        #[arg(long)]
        build: Option<String>,
    },
    /// A generated world's inferred interior tiles, own marker sets and entrances, each with its evidence.
    Dungeon {
        /// SNO id, Group/Name or name of a World.
        key: String,
        #[arg(long)]
        build: Option<String>,
    },
    /// Every world: drawn from scene chunks, linked to tiles, or neither; plus the layer marker sets no world
    /// reaches (summary; --full lists every world and set).
    Coverage {
        #[arg(long)]
        build: Option<String>,
        #[arg(long)]
        full: bool,
    },
    /// A world's tiles, minimaps and global markers (summary; --full prints everything).
    World {
        key: String,
        #[arg(long)]
        build: Option<String>,
        #[arg(long)]
        full: bool,
    },
    /// Builds an area (tiles of a world around a point, or one scene) and prints a summary of what it holds.
    Area {
        /// The world (SNO, Group/Name or name).
        #[arg(long, required_unless_present = "scene")]
        world: Option<String>,
        /// The centre, as x,y.
        #[arg(long, allow_hyphen_values = true, required_unless_present = "scene")]
        center: Option<String>,
        /// Tiles per side (96 m each, at most 7).
        #[arg(long, default_value_t = 3)]
        tiles: u32,
        /// A scene on its own (dungeon rooms), instead of world tiles.
        #[arg(long, conflicts_with_all = ["world", "center"])]
        scene: Option<String>,
        #[arg(long)]
        build: Option<String>,
        #[arg(long)]
        install: Option<PathBuf>,
        /// Print the whole area (tiles, tags, labels, sources) instead of a summary.
        #[arg(long)]
        full: bool,
    },
}

#[derive(Subcommand)]
enum CascCommand {
    /// Diablo IV installs found in the usual folders.
    Installs,
    /// Version, build key and how many payloads the install lists.
    Info {
        /// Install folder (default: the first one found).
        #[arg(long)]
        install: Option<PathBuf>,
    },
    /// Where one payload lives and whether it can be read: size, spans, encrypted or not.
    Stat {
        sno: u32,
        /// payload or paylow (a texture's low mips).
        #[arg(long, default_value = "payload")]
        kind: String,
        #[arg(long)]
        install: Option<PathBuf>,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DiffResult {
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    change: Option<compare::Change>,
    rows: Vec<codex_core::fielddiff::Row>,
    hidden_noise: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    strings: Option<compare::StringDiff>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GetResult {
    header: entity::Header,
    strings: Vec<entity::StringTable>,
    references: Vec<entity::OutRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    json: Option<Vec<codex_core::doc::Node>>,
    /// Where `json` starts when --row, --marker or --path picked a sub-tree.
    #[serde(skip_serializing_if = "Option::is_none")]
    at: Option<Vec<String>>,
    /// The files that read the --row row.
    #[serde(skip_serializing_if = "Option::is_none")]
    readers: Option<Vec<entity::InRef>>,
    /// The --marker marker's conditions, lock and linked markers.
    #[serde(skip_serializing_if = "Option::is_none")]
    gates: Option<codex_core::placement::MarkerGates>,
    /// Season N, seasonal item, placeholder, unreferenced, voiced, ... and the speech link.
    badges: codex_core::badges::FileBadges,
    elapsed_ms: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RowHit {
    name: String,
    gbid: i64,
    gb_type: i64,
    ordinal: i64,
    table_sno: i64,
    table: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RowDetail {
    name: String,
    table: String,
    at: Vec<String>,
    fields: Vec<codex_core::doc::Node>,
    readers: Vec<entity::InRef>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RowResult {
    query: String,
    rows: Vec<RowHit>,
    /// More rows matched than `limit`.
    more: bool,
    /// The single or exact match, in full.
    #[serde(skip_serializing_if = "Option::is_none")]
    row: Option<RowDetail>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IncomingResult {
    sno: i64,
    groups: Vec<entity::InGroup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rows: Option<Vec<entity::InRef>>,
    elapsed_ms: f64,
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
    // the command tree is large: an unoptimized build overflows the 1 MB main-thread stack while parsing it
    let worker = std::thread::Builder::new()
        .stack_size(16 << 20)
        .spawn(real_main)
        .expect("start the main thread");
    if worker.join().is_err() {
        std::process::exit(101);
    }
}

fn real_main() {
    let cli = Cli::parse();
    if let Command::Mcp { build } = cli.command {
        if let Err(err) = mcp::serve(build) {
            eprintln!("hcodex mcp: {err:#}");
            std::process::exit(1);
        }
        return;
    }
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
            repoint,
        } => serde_json::to_string_pretty(&run_index(
            &folder, &label, threads, !no_floats, repoint,
        )?)?,
        Command::Search {
            query,
            build,
            limit,
            scope,
            group,
        } => {
            let dir = builds_dir()?;
            let b = pick_build(&dir, build.as_deref())?;
            let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
            let scopes = scope
                .iter()
                .map(|s| {
                    serde_json::from_value::<search::Scope>(serde_json::Value::String(s.trim().to_string()))
                        .map_err(|_| {
                            anyhow::anyhow!(
                                "unknown scope '{s}' (names, display, text, ids, rows, messages, missing, values)"
                            )
                        })
                })
                .collect::<Result<Vec<_>>>()?;
            let opts = search::SearchOptions {
                limit: limit.max(1),
                scopes,
                groups: group,
            };
            serde_json::to_string_pretty(&search::search_with(&conn, &query, &opts)?)?
        }
        Command::Fields {
            query,
            build,
            since,
            list,
            sample,
            limit,
        } => {
            let dir = builds_dir()?;
            let b = pick_build(&dir, build.as_deref())?;
            let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
            if let Some(group) = list {
                serde_json::to_string_pretty(&fieldquery::group_fields(
                    &conn,
                    &registry::source(&dir, &b),
                    &group,
                    sample.clamp(1, 5000),
                )?)?
            } else {
                let text = query.context(
                    "give a query, e.g. \"Recipe.bRecipeIsHidden = 1\", or --list GROUP",
                )?;
                let q = fieldquery::FieldQuery::parse(&text)?;
                match since {
                    Some(older) => {
                        let a = registry::find(&dir, &older)?;
                        let cmp_dir =
                            compare::compare_dir().context("can't find the app data folder")?;
                        let db = compare::ensure(&dir, &cmp_dir, &a.id, &b.id)?;
                        let cmp = compare::open_read(&db)?;
                        serde_json::to_string_pretty(&fieldquery::run_changed(
                            &cmp, &conn, &q, limit,
                        )?)?
                    }
                    None => {
                        let cancel = std::sync::atomic::AtomicBool::new(false);
                        serde_json::to_string_pretty(&fieldquery::run(
                            &conn,
                            &registry::source(&dir, &b),
                            &q,
                            limit,
                            &cancel,
                            &|_, _| {},
                        )?)?
                    }
                }
            }
        }
        Command::Validate { build } => {
            let dir = builds_dir()?;
            let b = pick_build(&dir, build.as_deref())?;
            let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
            serde_json::to_string_pretty(&index::validate_edges(
                &conn,
                &registry::source(&dir, &b),
            )?)?
        }
        Command::Row {
            name,
            build,
            table,
            limit,
            depth,
        } => {
            let (b, conn) = open_build(build.as_deref())?;
            let table = match table.as_deref() {
                Some(t) => Some(resolve_key(&conn, t)?),
                None => None,
            };
            let escaped = name
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            let mut stmt = conn.prepare(
                "SELECT r.name, r.gbid, r.gb_type, r.ordinal, f.id, f.sno, f.name, f.relpath
                 FROM gb_row r JOIN file f ON f.id = r.file
                 WHERE r.name LIKE ?1 ESCAPE '\\' AND (?2 IS NULL OR f.sno = ?2)
                 ORDER BY (r.name = ?3 COLLATE NOCASE) DESC, length(r.name), r.name LIMIT ?4",
            )?;
            let found: Vec<(RowHit, i64, String)> = stmt
                .query_map(
                    codex_core::rusqlite::params![
                        format!("%{escaped}%"),
                        table,
                        name,
                        limit as i64 + 1
                    ],
                    |r| {
                        Ok((
                            RowHit {
                                name: r.get(0)?,
                                gbid: r.get(1)?,
                                gb_type: r.get(2)?,
                                ordinal: r.get(3)?,
                                table_sno: r.get(5)?,
                                table: r.get(6)?,
                            },
                            r.get(4)?,
                            r.get(7)?,
                        ))
                    },
                )?
                .collect::<codex_core::rusqlite::Result<_>>()?;
            let more = found.len() > limit;
            let exact: Vec<&(RowHit, i64, String)> = found
                .iter()
                .filter(|(h, _, _)| h.name.eq_ignore_ascii_case(&name))
                .collect();
            let pick = match (found.len(), exact.len()) {
                (1, _) => found.first(),
                (_, 1) => exact.first().copied(),
                _ => None,
            };
            let mut row = None;
            if let Some((hit, file_id, relpath)) = pick {
                let doc = Doc::from_bytes(src(&b)?.read(relpath)?)?;
                if let Some(pointer) = doc.find_row(&hit.name)? {
                    let mut nodes = doc
                        .children(
                            &pointer,
                            &ChildOptions {
                                offset: 0,
                                limit: 500,
                                clean: true,
                                depth: depth.max(1),
                                budget: 20_000,
                            },
                        )?
                        .nodes;
                    entity::resolve_links(&conn, Some(*file_id), &mut nodes)?;
                    row = Some(RowDetail {
                        name: hit.name.clone(),
                        table: hit.table.clone(),
                        at: pointer,
                        fields: nodes,
                        readers: entity::row_readers(&conn, hit.gbid, hit.gb_type, 200)?,
                    });
                }
            }
            serde_json::to_string_pretty(&RowResult {
                query: name.clone(),
                rows: found.into_iter().take(limit).map(|f| f.0).collect(),
                more,
                row,
            })?
        }
        Command::Get {
            key,
            build,
            json_depth,
            row,
            marker,
            path,
        } => {
            let (b, conn) = open_build(build.as_deref())?;
            let started = Instant::now();
            let sno = resolve_key(&conn, &key)?;
            let header = entity::header(&conn, sno)?
                .with_context(|| format!("SNO {sno} is unknown to this build"))?;
            let picks = row.is_some() || marker.is_some() || path.is_some();
            let json_depth = json_depth.or(picks.then_some(2));
            let mut at = None;
            let mut readers = None;
            let mut gates = None;
            let (strings, references, json) = match &header.file {
                Some(f) => {
                    let json = match json_depth {
                        Some(depth) => {
                            let bytes = src(&b)?.read(&f.relpath)?;
                            let doc = Doc::from_bytes(bytes)?;
                            let pointer = if let Some(name) = &row {
                                let p = doc
                                    .find_row(name)?
                                    .with_context(|| format!("no row named {name} in this file"))?;
                                if let Some((gbid, gb_type)) = entity::row_key(&conn, f.id, name)? {
                                    readers = Some(entity::row_readers(&conn, gbid, gb_type, 500)?);
                                }
                                p
                            } else if let Some(nid) = marker {
                                gates = codex_core::placement::GateSet::parse(doc.text())?
                                    .gates(&conn, nid)?;
                                doc.find_marker(nid)?
                                    .with_context(|| format!("no marker #{nid} in this file"))?
                            } else if let Some(p) = &path {
                                doc.resolve_path(&codex_core::doc::parse_path(p))?
                            } else {
                                Vec::new()
                            };
                            let mut nodes = doc
                                .children(
                                    &pointer,
                                    &ChildOptions {
                                        offset: 0,
                                        limit: 500,
                                        clean: true,
                                        depth: depth.max(1),
                                        budget: 20_000,
                                    },
                                )?
                                .nodes;
                            entity::resolve_links(&conn, Some(f.id), &mut nodes)?;
                            codex_core::placement::describe_markers(&conn, &src(&b)?, &mut nodes)?;
                            if picks {
                                at = Some(pointer);
                            }
                            Some(nodes)
                        }
                        None => None,
                    };
                    (
                        entity::strings(&conn, f.id)?,
                        {
                            let mut out = entity::outgoing(&conn, f.id)?;
                            codex_core::placement::describe_out(&conn, &src(&b)?, &mut out)?;
                            out
                        },
                        json,
                    )
                }
                None => (Vec::new(), Vec::new(), None),
            };
            serde_json::to_string_pretty(&GetResult {
                header,
                strings,
                references,
                json,
                at,
                readers,
                gates,
                badges: codex_core::badges::badges(&conn, &src(&b)?, sno)?,
                elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
            })?
        }
        Command::Refs {
            key,
            build,
            incoming,
            group,
            kind,
            limit,
            offset,
        } => {
            let (b, conn) = open_build(build.as_deref())?;
            let started = Instant::now();
            let sno = resolve_key(&conn, &key)?;
            if incoming {
                let groups = entity::incoming_groups(&conn, sno)?;
                let rows = match group {
                    Some(g) => Some(entity::incoming(
                        &conn,
                        sno,
                        parse_kind(&kind)?,
                        &g,
                        offset,
                        limit,
                    )?),
                    None => None,
                };
                serde_json::to_string_pretty(&IncomingResult {
                    sno,
                    groups,
                    rows,
                    elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
                })?
            } else {
                let file = entity::file_by_sno(&conn, sno)?
                    .with_context(|| format!("SNO {sno} has no file in this build"))?;
                let mut out = entity::outgoing(&conn, file.id)?;
                codex_core::placement::describe_out(&conn, &src(&b)?, &mut out)?;
                serde_json::to_string_pretty(&out)?
            }
        }
        Command::Graph {
            key,
            build,
            depth,
            direction,
            max_nodes,
            groups,
            art,
            hub_limit,
            no_implied,
        } => {
            let (_, conn) = open_build(build.as_deref())?;
            let root = resolve_key(&conn, &key)?;
            let direction = parse_direction(&direction)?;
            serde_json::to_string_pretty(&graph::slice(
                &conn,
                &GraphRequest {
                    root,
                    depth,
                    direction,
                    max_nodes,
                    groups,
                    hide_art: !art,
                    hub_limit,
                    implied: !no_implied,
                    ..GraphRequest::default()
                },
            )?)?
        }
        Command::Path {
            from,
            to,
            build,
            direction,
            art,
            hub_limit,
            avoid,
            max_links,
            implied,
        } => {
            let (_, conn) = open_build(build.as_deref())?;
            let avoid = avoid
                .iter()
                .map(|k| resolve_any(&conn, k))
                .collect::<Result<Vec<_>>>()?;
            serde_json::to_string_pretty(&graph::path(
                &conn,
                &PathRequest {
                    from: resolve_any(&conn, &from)?,
                    to: resolve_any(&conn, &to)?,
                    direction: parse_direction(&direction)?,
                    hide_art: !art,
                    hub_limit,
                    avoid,
                    max_links,
                    implied,
                    ..PathRequest::default()
                },
            )?)?
        }
        Command::Near {
            key,
            build,
            count,
            group,
            vs,
        } => {
            let (_, conn) = open_build(build.as_deref())?;
            // a bare number needn't be a file: any id can be a center
            let sno = match key.trim().parse::<i64>() {
                Ok(n) => n,
                Err(_) => resolve_key(&conn, &key)?,
            };
            let older = match vs.as_deref() {
                Some(v) => Some(open_build(Some(v))?.1),
                None => None,
            };
            serde_json::to_string_pretty(&detective::neighbours(
                &conn,
                sno,
                count,
                group.as_deref(),
                older.as_ref(),
            )?)?
        }
        Command::Values {
            value,
            build,
            group,
            limit,
            offset,
        } => {
            let (b, conn) = open_build(build.as_deref())?;
            serde_json::to_string_pretty(&detective::value_files(
                &conn,
                &src(&b)?,
                &value,
                group.as_deref(),
                offset,
                limit,
            )?)?
        }
        Command::Triggers {
            build,
            event,
            param,
            quest,
            vs,
            limit,
            offset,
        } => {
            let (b, conn) = open_build(build.as_deref())?;
            let root = src(&b)?;
            let older = match vs.as_deref() {
                Some(v) => {
                    let (ob, oc) = open_build(Some(v))?;
                    Some((oc, src(&ob)?))
                }
                None => None,
            };
            let home = paths::app_data_dir();
            let enums = EnumTable::load(home.as_deref(), Some(&root));
            let q = codex_core::triggers::TriggerQuery {
                events: event,
                param,
                quest,
                offset,
                limit,
            };
            serde_json::to_string_pretty(&codex_core::triggers::census(
                &conn,
                &root,
                &enums,
                &q,
                older.as_ref().map(|(c, s)| (c, s)),
            )?)?
        }
        Command::Variables {
            build,
            vs,
            name,
            flag,
        } => {
            let (b, conn) = open_build(build.as_deref())?;
            let root = src(&b)?;
            let older = match vs.as_deref() {
                Some(v) => {
                    let (ob, oc) = open_build(Some(v))?;
                    Some((oc, src(&ob)?))
                }
                None => None,
            };
            let home = paths::app_data_dir();
            let enums = EnumTable::load(home.as_deref(), Some(&root));
            let mut r = codex_core::variables::report(
                &conn,
                &root,
                &enums,
                older.as_ref().map(|(c, s)| (c, s)),
            )?;
            codex_core::variables::filter(&mut r, name.as_deref(), flag.as_deref());
            serde_json::to_string_pretty(&r)?
        }
        Command::ServerText {
            build,
            text,
            list,
            no_sender,
            templates,
            new_since,
            limit,
            offset,
        } => {
            let (b, conn) = open_build(build.as_deref())?;
            let dir = builds_dir()?;
            let earlier: Vec<(String, codex_core::rusqlite::Connection)> =
                codex_core::history::open_earlier(&dir, &b.id)
                    .into_iter()
                    .map(|(b, c)| (b.label, c))
                    .collect();
            let new_since = match new_since {
                Some(k) => Some(registry::find(&dir, &k)?.label),
                None => None,
            };
            let q = codex_core::servertext::TextQuery {
                text,
                list,
                no_sender,
                templates,
                new_since,
                offset,
                limit,
            };
            serde_json::to_string_pretty(&codex_core::servertext::report(&conn, &earlier, &q)?)?
        }
        Command::Calendar {
            build,
            kind,
            rare,
            text,
        } => {
            let (b, conn) = open_build(build.as_deref())?;
            let root = src(&b)?;
            let home = paths::app_data_dir();
            let enums = EnumTable::load(home.as_deref(), Some(&root));
            let mut r = codex_core::calendar::report(&conn, &root, &enums)?;
            codex_core::calendar::filter(&mut r, kind.as_deref(), rare, text.as_deref());
            serde_json::to_string_pretty(&r)?
        }
        Command::Tripwire {
            build,
            vs,
            add,
            note,
            remove,
        } => {
            use codex_core::tripwires;
            let home = paths::app_data_dir()
                .context("can't find the app data folder (LOCALAPPDATA or HORADRIC_CODEX_HOME)")?;
            if let Some(id) = remove {
                tripwires::remove(&home, &id)?;
            }
            if let Some(json) = add {
                let check: tripwires::Check =
                    serde_json::from_str(&json).context("reading the check (JSON)")?;
                let (b, conn) = open_build(build.as_deref())?;
                let check = tripwires::capture(&conn, &src(&b)?, &check)?;
                tripwires::save(
                    &home,
                    tripwires::Tripwire {
                        id: String::new(),
                        check,
                        note: note.unwrap_or_default(),
                        created: 0,
                        created_on: Some(b.label.clone()),
                    },
                )?;
            }
            serde_json::to_string_pretty(&tripwires::check_saved(
                &builds_dir()?,
                &home,
                build.as_deref(),
                vs.as_deref(),
            )?)?
        }
        Command::Dormant {
            build,
            vs,
            verdict,
            new,
            watch,
            text,
            limit,
            offset,
        } => {
            use codex_core::dormant;
            let (b, conn) = open_build(build.as_deref())?;
            let root = src(&b)?;
            let home = paths::app_data_dir();
            let enums = EnumTable::load(home.as_deref(), Some(&root));
            let older = match vs.as_deref() {
                Some(k) => Some(open_build(Some(k))?),
                None => None,
            };
            let verdict = match verdict.as_deref() {
                Some(v) => Some(dormant::Verdict::parse(v).with_context(|| {
                    format!("unknown verdict {v}: use open, blocked, season or server")
                })?),
                None => None,
            };
            let pattern = match watch.as_deref() {
                Some(name) => {
                    let home = home.as_deref().context("can't find the app data folder")?;
                    let list = reports::read_watch_lists(home)?
                        .into_iter()
                        .find(|l| l.name.eq_ignore_ascii_case(name))
                        .with_context(|| format!("no watch list called {name}"))?;
                    Some(reports::compile(&list.pattern)?)
                }
                None => None,
            };
            let mut r = dormant::report(
                &conn,
                &root,
                &enums,
                older.as_ref().map(|(ob, oc)| (ob.label.as_str(), oc)),
            )?;
            dormant::filter(&mut r, verdict, new, pattern.as_ref(), text.as_deref());
            serde_json::to_string_pretty(&dormant::page(r, offset, limit))?
        }
        Command::Captures { command } => {
            use codex_core::texcapture;
            let home = paths::app_data_dir().context("no app data folder")?;
            let find = |key: &str| -> Result<String> {
                let all = texcapture::list(&home)?;
                all.iter()
                    .find(|c| c.id == key)
                    .or_else(|| all.iter().rev().find(|c| c.label == key))
                    .map(|c| c.id.clone())
                    .with_context(|| format!("no capture {key:?} (see `hcodex captures list`)"))
            };
            match command {
                CapturesCommand::List => serde_json::to_string_pretty(&texcapture::list(&home)?)?,
                CapturesCommand::Take {
                    build,
                    install,
                    label,
                } => {
                    let (b, conn) = open_build(build.as_deref())?;
                    let root = src(&b)?;
                    let casc = open_install(install)?;
                    let watch = texcapture::load_watch(&home);
                    let label = label.unwrap_or_else(|| b.label.clone());
                    let cancel = Arc::new(AtomicBool::new(false));
                    {
                        let cancel = cancel.clone();
                        ctrlc::set_handler(move || {
                            eprintln!("\nhcodex: cancelling; removing what was written…");
                            cancel.store(true, Ordering::Relaxed);
                        })?;
                    }
                    let last = std::sync::Mutex::new(Instant::now() - Duration::from_secs(10));
                    let report = |stage: &str, done: usize, total: usize| {
                        let Ok(mut last) = last.lock() else { return };
                        if last.elapsed() >= Duration::from_secs(2) {
                            *last = Instant::now();
                            eprintln!("hcodex: {stage} {done}/{total}");
                        }
                    };
                    let info = texcapture::capture(
                        &texcapture::CaptureRequest {
                            home: &home,
                            label: &label,
                            build_id: &b.id,
                            build_label: &b.label,
                            conn: &conn,
                            src: &root,
                            casc: &casc,
                            watch: &watch,
                        },
                        &cancel,
                        &report,
                    )?;
                    serde_json::to_string_pretty(&info)?
                }
                CapturesCommand::Compare {
                    a,
                    b,
                    status,
                    name,
                    kept,
                    limit,
                    offset,
                } => {
                    let d = texcapture::compare(
                        &home,
                        &find(&a)?,
                        &find(&b)?,
                        &texcapture::DiffFilter {
                            status: status.as_deref(),
                            name: name.as_deref(),
                            kept_only: kept,
                        },
                        offset,
                        limit,
                    )?;
                    serde_json::to_string_pretty(&d)?
                }
                CapturesCommand::Regions { a, b, sno } => serde_json::to_string_pretty(
                    &texcapture::regions(&home, &find(&a)?, &find(&b)?, sno)?,
                )?,
                CapturesCommand::Watch { add, remove, side } => {
                    let mut w = texcapture::load_watch(&home);
                    let changed = add.is_some() || remove.is_some() || side.is_some();
                    if let Some(p) = add
                        && !w.patterns.contains(&p)
                    {
                        w.patterns.push(p);
                    }
                    if let Some(p) = remove {
                        w.patterns.retain(|x| *x != p);
                    }
                    if let Some(n) = side {
                        w.max_side = n;
                    }
                    if changed {
                        texcapture::save_watch(&home, &w)?;
                    }
                    serde_json::to_string_pretty(&w)?
                }
                CapturesCommand::Remove { id } => {
                    texcapture::remove(&home, &find(&id)?)?;
                    "{}".to_string()
                }
            }
        }
        Command::Cipher { command } => {
            use codex_core::cipher;
            let home = || paths::app_data_dir().context("no app data folder");
            let load = |p: &PathBuf| -> Result<(cipher::Recipe, String)> {
                let text = std::fs::read_to_string(p)
                    .with_context(|| format!("couldn't read {}", p.display()))?;
                let v: serde_json::Value =
                    serde_json::from_str(&text).context("not a recipe file")?;
                // a saved recipe ({name, recipe}) or a bare recipe
                let name = v
                    .get("name")
                    .and_then(|n| n.as_str())
                    .unwrap_or("recipe")
                    .to_string();
                let r = v.get("recipe").cloned().unwrap_or(v);
                Ok((
                    serde_json::from_value(r).context("not a recipe file")?,
                    name,
                ))
            };
            let older = |r: &cipher::Recipe| -> Result<Option<codex_core::rusqlite::Connection>> {
                match r.text.game.as_ref().and_then(|g| g.new_since.as_deref()) {
                    Some(b) => Ok(Some(open_build(Some(b))?.1)),
                    None => Ok(None),
                }
            };
            match command {
                CipherCommand::Run {
                    recipe,
                    build,
                    limit,
                    save,
                } => {
                    let (r, name) = load(&recipe)?;
                    let (_, conn) = open_build(build.as_deref())?;
                    let old = older(&r)?;
                    let ctx = cipher::prepare(Some(&conn), old.as_ref(), &r)?;
                    let mut out =
                        cipher::run(&r, &ctx, &cipher::RunControl::default(), None, &mut |p| {
                            eprint!("\r{} / {} versions", p.done, p.total);
                        })?;
                    eprintln!();
                    if save && out.finished {
                        cipher::store::save_run(
                            &home()?,
                            cipher::store::RunRecord::from_outcome(name, r, &out),
                        )?;
                    }
                    out.rows.truncate(limit);
                    serde_json::to_string_pretty(&out)?
                }
                CipherCommand::Estimate { recipe, build } => {
                    let (r, _) = load(&recipe)?;
                    let (_, conn) = open_build(build.as_deref())?;
                    let old = older(&r)?;
                    let ctx = cipher::prepare(Some(&conn), old.as_ref(), &r)?;
                    serde_json::to_string_pretty(&cipher::estimate(&r, &ctx)?)?
                }
                CipherCommand::Runs => {
                    let mut runs = cipher::store::runs(&home()?)?;
                    for r in &mut runs {
                        r.rows.truncate(3);
                    }
                    serde_json::to_string_pretty(&runs)?
                }
                CipherCommand::Recipes => {
                    serde_json::to_string_pretty(&cipher::store::recipes(&home()?)?)?
                }
            }
        }
        Command::Pins { command } => match command {
            PinsCommand::List => {
                let home = paths::app_data_dir().context("no app data folder")?;
                serde_json::to_string_pretty(&codex_core::pins::list(&home)?)?
            }
            PinsCommand::Match {
                names,
                world,
                build,
            } => {
                let (b, conn) = open_build(build.as_deref())?;
                let root = src(&b)?;
                let cache = codex_core::placement::PlacementCache::new();
                let globals = codex_core::placement::global_markers_of(&conn, &root, &cache)?;
                let world = world.map(|w| resolve_in(&conn, &w, "World")).transpose()?;
                serde_json::to_string_pretty(&codex_core::pins::match_rows(
                    &conn,
                    &root,
                    globals.as_deref().map(Vec::as_slice),
                    world,
                    &names,
                )?)?
            }
        },
        Command::AreaHistory {
            set,
            scene,
            world,
            bounds,
        } => {
            use codex_core::areahistory::{self, Place};
            let strip = |s: String, g: &str| {
                s.strip_prefix(&format!("{g}/"))
                    .map(str::to_string)
                    .unwrap_or(s)
            };
            let place = match (set, scene, world, bounds) {
                (Some(s), None, None, None) => Place::Set(strip(s, "MarkerSet")),
                (None, Some(s), None, None) => Place::Scene(strip(s, "Scene")),
                (None, None, Some(w), Some(b)) => {
                    let v: Vec<f64> = b
                        .split(',')
                        .map(|x| x.trim().parse::<f64>())
                        .collect::<std::result::Result<_, _>>()
                        .with_context(|| format!("--box wants x0,y0,x1,y1, not {b:?}"))?;
                    let [x0, y0, x1, y1] = v[..] else {
                        bail!("--box wants x0,y0,x1,y1, not {b:?}")
                    };
                    Place::Box {
                        world: strip(w, "World"),
                        bounds: [x0.min(x1), y0.min(y1), x0.max(x1), y0.max(y1)],
                    }
                }
                _ => bail!("give one of --set, --scene, or --world with --box"),
            };
            serde_json::to_string_pretty(&areahistory::history(&builds_dir()?, &place)?)?
        }
        Command::NearSpot {
            world,
            scene,
            at,
            set,
            marker,
            radius,
            build,
        } => {
            use codex_core::nearspot;
            let (b, conn) = open_build(build.as_deref())?;
            let root = src(&b)?;
            let set = set
                .map(|s| resolve_in(&conn, &s, "MarkerSet"))
                .transpose()?;
            let anchor = match (set, marker) {
                (Some(s), Some(m)) => Some((s, m)),
                (None, None) => None,
                _ => bail!("--set and --marker go together"),
            };
            let at = at
                .map(|a| -> Result<[f64; 3]> {
                    let v: Vec<f64> = a
                        .split(',')
                        .map(|x| x.trim().parse::<f64>())
                        .collect::<std::result::Result<_, _>>()
                        .with_context(|| format!("--at wants x,y or x,y,z, not {a:?}"))?;
                    match v[..] {
                        [x, y] => Ok([x, y, 0.0]),
                        [x, y, z] => Ok([x, y, z]),
                        _ => bail!("--at wants x,y or x,y,z, not {a:?}"),
                    }
                })
                .transpose()?;
            let world = world.map(|w| resolve_in(&conn, &w, "World")).transpose()?;
            let scene = scene.map(|s| resolve_in(&conn, &s, "Scene")).transpose()?;
            let (world, at) = match (world, scene, at, anchor) {
                (_, _, Some(at), _) if world.is_some() || scene.is_some() => (world, at),
                (None, None, None, Some((s, m))) => {
                    let (w, p) = nearspot::marker_spot(&conn, &root, s, m)?;
                    (Some(w), p)
                }
                _ => bail!(
                    "give --world (or --scene) with --at, or --set and --marker of a world-coordinate set"
                ),
            };
            let q = nearspot::SpotQuery {
                world,
                scene,
                at,
                radius,
                anchor,
            };
            serde_json::to_string_pretty(&nearspot::near(&conn, &root, &q)?)?
        }
        Command::Unusual { key, build } => {
            let (b, conn) = open_build(build.as_deref())?;
            let root = src(&b)?;
            let sno = resolve_key(&conn, &key)?;
            serde_json::to_string_pretty(&codex_core::unusual::report(&conn, &root, sno)?)?
        }
        Command::Implied { key, build } => {
            let (_, conn) = open_build(build.as_deref())?;
            let sno = resolve_key(&conn, &key)?;
            let rules = codex_core::dungeon::LinkRules::load(paths::app_data_dir().as_deref())?;
            let map = codex_core::implied::cached(&conn, rules)?;
            serde_json::to_string_pretty(&codex_core::implied::rows_for(&conn, &map, sno)?)?
        }
        Command::Versions { key, build } => {
            let (b, conn) = open_build(build.as_deref())?;
            let root = src(&b)?;
            let home = paths::app_data_dir();
            let enums = EnumTable::load(home.as_deref(), Some(&root));
            let sno = resolve_key(&conn, &key)?;
            serde_json::to_string_pretty(&codex_core::versions::for_file(
                &conn, &root, &enums, sno,
            )?)?
        }
        Command::Emotes { build, text } => {
            let (b, conn) = open_build(build.as_deref())?;
            let root = src(&b)?;
            let home = paths::app_data_dir();
            let enums = EnumTable::load(home.as_deref(), Some(&root));
            let mut r = codex_core::emotes::report(&conn, &root, &enums)?;
            codex_core::emotes::filter(&mut r, text.as_deref());
            serde_json::to_string_pretty(&r)?
        }
        Command::Dangling {
            build,
            status,
            group,
            text,
            limit,
            offset,
        } => {
            let (_, conn) = open_build(build.as_deref())?;
            serde_json::to_string_pretty(&detective::dangling(
                &conn,
                status.as_deref(),
                group.as_deref(),
                text.as_deref(),
                offset,
                limit,
            )?)?
        }
        Command::Orphans {
            build,
            group,
            all,
            limit,
            offset,
        } => {
            let (_, conn) = open_build(build.as_deref())?;
            serde_json::to_string_pretty(&detective::orphans(
                &conn,
                group.as_deref(),
                all,
                offset,
                limit,
            )?)?
        }
        Command::Snapshot { build, remove } => {
            let dir = builds_dir()?;
            let b = pick_build(&dir, build.as_deref())?;
            let build_dir = dir.join(&b.id);
            if remove {
                snapshot::remove(&build_dir)?;
                serde_json::to_string_pretty(&serde_json::json!({ "removed": b.id }))?
            } else {
                serde_json::to_string_pretty(&run_snapshot(&build_dir)?)?
            }
        }
        Command::Placements {
            key,
            build,
            limit,
            offset,
            explain,
        } => {
            let (b, conn) = open_build(build.as_deref())?;
            let sno = resolve_key(&conn, &key)?;
            let root = src(&b)?;
            let cache = PlacementCache::new();
            let placements = codex_core::placement::placements(
                &conn,
                &root,
                &cache,
                sno,
                offset.max(0),
                limit.clamp(1, 1000),
            )?;
            if explain {
                let conditions = explain_conditions(&conn, &root, &cache, &placements)?;
                serde_json::to_string_pretty(&ExplainedPlacements {
                    placements,
                    conditions,
                })?
            } else {
                serde_json::to_string_pretty(&placements)?
            }
        }
        Command::Logic { key, build, text } => {
            let (b, conn) = open_build(build.as_deref())?;
            let sno = resolve_key(&conn, &key)?;
            let home = paths::app_data_dir();
            let view = logic::logic_for(
                &conn,
                &src(&b)?,
                home.as_deref(),
                &PlacementCache::new(),
                sno,
            )?
            .with_context(|| format!("'{key}' has no logic view (Conditions, Quests, Worlds and files that use conditions do)"))?;
            if text {
                logic::plain_view(&view)
            } else {
                serde_json::to_string_pretty(&view)?
            }
        }
        Command::Enums { key, build } => {
            let root = match open_build(build.as_deref()) {
                Ok((b, _)) => Some(src(&b)?),
                Err(_) if build.is_none() => None,
                Err(e) => return Err(e),
            };
            let home = paths::app_data_dir();
            let table = EnumTable::load(home.as_deref(), root.as_ref());
            let groups: Vec<_> = table
                .groups()
                .into_iter()
                .filter(|g| key.as_deref().is_none_or(|k| g.key == k))
                .collect();
            if let Some(k) = &key
                && groups.is_empty()
            {
                bail!("no enum named '{k}'");
            }
            serde_json::to_string_pretty(&groups)?
        }
        Command::Watch {
            name,
            pattern,
            remove,
        } => {
            let home = paths::app_data_dir()
                .context("can't find the app data folder (LOCALAPPDATA or HORADRIC_CODEX_HOME)")?;
            let lists = match (name, pattern, remove) {
                (None, _, _) => reports::read_watch_lists(&home)?,
                (Some(n), _, true) => reports::set_watch_list(&home, &n, None)?,
                (Some(n), Some(p), false) => reports::set_watch_list(&home, &n, Some(&p))?,
                (Some(_), None, false) => bail!("give a pattern, or --remove to drop the list"),
            };
            serde_json::to_string_pretty(&lists)?
        }
        Command::EnumSet {
            key,
            value,
            name,
            note,
            reset,
        } => {
            let home = paths::app_data_dir()
                .context("can't find the app data folder (LOCALAPPDATA or HORADRIC_CODEX_HOME)")?;
            if !reset && name.as_deref().is_none_or(|n| n.trim().is_empty()) {
                bail!("give a name, or --reset to drop yours");
            }
            let name = if reset { None } else { name.as_deref() };
            enums::set_override(&home, &key, value, name, note.as_deref())?;
            let table = EnumTable::load(Some(&home), None);
            serde_json::to_string_pretty(&serde_json::json!({
                "key": key,
                "value": value,
                "name": table.get(&key, value),
            }))?
        }
        Command::Compare {
            a,
            b,
            fields,
            list,
            status,
            verdict,
            group,
            text,
            art,
            patterns,
            fields_only,
            noise_rules,
            markers,
            all,
            global_markers,
            watch,
            report,
            limit,
            offset,
        } => {
            let dir = builds_dir()?;
            let (ba, bb) = (registry::find(&dir, &a)?, registry::find(&dir, &b)?);
            let cmp_dir = compare::compare_dir().context("can't find the app data folder")?;
            let db = compare::ensure(&dir, &cmp_dir, &ba.id, &bb.id)?;
            if fields {
                run_fields(&db, &src(&ba)?, &src(&bb)?)?;
            }
            if watch.is_some() || report.is_some() {
                let cmp = compare::open_read(&db)?;
                let conn_a = schema::open_read(&registry::db_path(&dir, &ba.id))?;
                let conn_b = schema::open_read(&registry::db_path(&dir, &bb.id))?;
                if let Some(w) = watch {
                    let lists = paths::app_data_dir()
                        .map(|h| reports::read_watch_lists(&h))
                        .transpose()?
                        .unwrap_or_default();
                    let pattern = lists
                        .iter()
                        .find(|l| l.name.eq_ignore_ascii_case(&w))
                        .map(|l| l.pattern.clone())
                        .unwrap_or(w);
                    return Ok(serde_json::to_string_pretty(&reports::watch_report(
                        &cmp, &conn_a, &conn_b, &pattern, art,
                    )?)?);
                }
                let r = report.unwrap_or_default();
                let kind = reports::RefReportKind::parse(&r).with_context(|| {
                    format!("--report must be unreferenced, newly-referenced, refs-changed, new-dangling, unlocked or newly-encrypted (got '{r}')")
                })?;
                return Ok(serde_json::to_string_pretty(&reports::ref_report(
                    &cmp,
                    &conn_a,
                    &conn_b,
                    kind,
                    group.as_deref(),
                    art,
                )?)?);
            }
            if global_markers && patterns {
                return Ok(serde_json::to_string_pretty(
                    &markerdiff::global_marker_pattern_report(
                        &src(&ba)?,
                        &src(&bb)?,
                        text.as_deref(),
                    )?,
                )?);
            }
            if global_markers {
                return Ok(serde_json::to_string_pretty(
                    &markerdiff::global_marker_changes(&src(&ba)?, &src(&bb)?)?,
                )?);
            }
            let conn = compare::open_read(&db)?;
            if markers {
                return Ok(serde_json::to_string_pretty(&markerdiff::marker_report(
                    &conn,
                    !all,
                    text.as_deref(),
                )?)?);
            }
            if patterns {
                let filter = codex_core::patterns::PatternFilter {
                    group,
                    text,
                    art,
                    fields_only,
                };
                if noise_rules {
                    return Ok(serde_json::to_string_pretty(
                        &codex_core::patterns::noise_patterns(&conn, &filter)?,
                    )?);
                }
                return Ok(serde_json::to_string_pretty(
                    &codex_core::patterns::patterns(&conn, &filter)?,
                )?);
            }
            let status = match status.as_deref() {
                Some(s) => Some(compare::status::parse(s).with_context(|| {
                    format!("--status must be added, removed, modified or renamed (got '{s}')")
                })?),
                None => None,
            };
            if list || status.is_some() || verdict.is_some() || group.is_some() || text.is_some() {
                let filter = Filter {
                    status,
                    verdict,
                    group,
                    text,
                    art,
                };
                serde_json::to_string_pretty(&compare::changes(
                    &conn,
                    &filter,
                    offset.max(0),
                    limit.clamp(1, 100_000),
                )?)?
            } else {
                serde_json::to_string_pretty(&compare::summary(
                    &conn,
                    &codex_core::noise::active(),
                )?)?
            }
        }
        Command::Casc { command } => run_casc(command)?,
        Command::Mcp { .. } => bail!("`hcodex mcp` runs as a server, not as a tool"),
        Command::Map { command } => run_map(command)?,
        Command::Extract {
            accept_risk,
            defs,
            out,
            install,
            only,
        } => run_extract(accept_risk, defs, out, install, only)?,
        Command::History { key, build, noise } => {
            let dir = builds_dir()?;
            let b = match build.as_deref() {
                Some(k) => registry::find(&dir, k)?,
                None => codex_core::history::ordered(registry::list(&dir))
                    .pop()
                    .context("no builds indexed yet")?,
            };
            let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
            let sno = resolve_any(&conn, &key)?;
            drop(conn);
            let mut h = codex_core::history::history(&dir, sno)?;
            if !noise {
                for s in &mut h.steps {
                    s.rows.retain(|r| r.noise.is_none());
                }
            }
            serde_json::to_string_pretty(&h)?
        }
        Command::Diff {
            key,
            build,
            vs,
            noise,
        } => serde_json::to_string_pretty(&diff_one(&key, &vs, &build, noise)?)?,
    })
}

fn diff_one(key: &str, a: &str, b: &str, noise: bool) -> Result<DiffResult> {
    let dir = builds_dir()?;
    let (ba, bb) = (registry::find(&dir, a)?, registry::find(&dir, b)?);
    let cmp_dir = compare::compare_dir().context("can't find the app data folder")?;
    let db = compare::ensure(&dir, &cmp_dir, &ba.id, &bb.id)?;
    let conn_a = schema::open_read(&registry::db_path(&dir, &ba.id))?;
    let conn_b = schema::open_read(&registry::db_path(&dir, &bb.id))?;
    let sno = match entity::resolve(&conn_b, key)? {
        Some(s) => s,
        None => resolve_key(&conn_a, key)?,
    };
    let conn = compare::open_read(&db)?;
    let Some(change) = compare::change_for_sno(&conn, sno)? else {
        let in_a = entity::file_by_sno(&conn_a, sno)?.is_some();
        let in_b = entity::file_by_sno(&conn_b, sno)?.is_some();
        return Ok(DiffResult {
            status: if in_a && in_b { "identical" } else { "absent" },
            change: None,
            rows: Vec::new(),
            hidden_noise: 0,
            strings: None,
        });
    };
    drop(conn);
    let fd = compare::diff_now(
        &db,
        &src(&ba)?,
        &src(&bb)?,
        change.id,
        &codex_core::noise::active(),
    )?
    .context("the change disappeared while diffing")?;
    let strings = compare::string_diff(&conn_a, &conn_b, fd.change.sno_a, fd.change.sno_b)?;
    let strings = (!strings.changes.is_empty()).then_some(strings);
    let total = fd.rows.len();
    let rows: Vec<_> = fd
        .rows
        .into_iter()
        .filter(|r| noise || r.noise.is_none())
        .collect();
    Ok(DiffResult {
        status: fd.change.status,
        hidden_noise: total - rows.len(),
        change: Some(fd.change),
        rows,
        strings,
    })
}

fn run_fields(db: &Path, a_root: &Source, b_root: &Source) -> Result<FieldProgress> {
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let cancel = cancel.clone();
        ctrlc::set_handler(move || {
            eprintln!("\nhcodex: stopping; finished files are kept…");
            cancel.store(true, Ordering::Relaxed);
        })?;
    }
    let last = std::sync::Mutex::new(Instant::now() - Duration::from_secs(10));
    let report = |p: &FieldProgress| {
        let Ok(mut last) = last.lock() else { return };
        let running = matches!(
            p.phase,
            compare::FieldPhase::Diffing | compare::FieldPhase::Markers
        );
        if last.elapsed() < Duration::from_secs(2) && running {
            return;
        }
        *last = Instant::now();
        let pct = if p.bytes_total > 0 {
            p.bytes_done as f64 * 100.0 / p.bytes_total as f64
        } else {
            100.0
        };
        eprintln!(
            "  {:>7.1}s {:?} {}/{} files ({pct:.1}% of {:.2} GB), {} errors",
            p.elapsed_ms as f64 / 1000.0,
            p.phase,
            p.files_done,
            p.files_total,
            p.bytes_total as f64 / 1e9,
            p.errors
        );
    };
    let rules = codex_core::noise::active();
    let req = compare::FieldRequest {
        rules: &rules,
        db_path: db,
        a_root,
        b_root,
        threads: None,
    };
    let fields = compare::run_fields(&req, &cancel, &report)?;
    if fields.phase == compare::FieldPhase::Cancelled {
        return Ok(fields);
    }
    // then the markers of the modified marker sets
    markerdiff::run_markers(&req, &cancel, &report)
}

fn run_snapshot(build_dir: &Path) -> Result<snapshot::Summary> {
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let cancel = cancel.clone();
        ctrlc::set_handler(move || {
            eprintln!("\nhcodex: stopping after the current chunk; run again to continue…");
            cancel.store(true, Ordering::Relaxed);
        })?;
    }
    let last = std::sync::Mutex::new(Instant::now() - Duration::from_secs(10));
    let report = |p: &snapshot::Progress| {
        let Ok(mut last) = last.lock() else { return };
        if last.elapsed() < Duration::from_secs(2) && p.phase == snapshot::Phase::Packing {
            return;
        }
        *last = Instant::now();
        eprintln!(
            "  {:>7.1}s {:?} {}/{} files, {:.2} of {:.2} GB read, pack {:.2} GB, {} errors",
            p.elapsed_ms as f64 / 1000.0,
            p.phase,
            p.files_done,
            p.files_total,
            p.bytes_done as f64 / 1e9,
            p.bytes_total as f64 / 1e9,
            p.pack_bytes as f64 / 1e9,
            p.errors
        );
    };
    snapshot::write(build_dir, &cancel, &report)
}

/// Where a build's export files are read from (its folder, or its snapshot).
fn src(b: &registry::BuildInfo) -> Result<Source> {
    Ok(registry::source(&builds_dir()?, b))
}

fn open_build(
    key: Option<&str>,
) -> Result<(registry::BuildInfo, codex_core::rusqlite::Connection)> {
    let dir = builds_dir()?;
    let b = pick_build(&dir, key)?;
    let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
    Ok((b, conn))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExplainedPlacements {
    #[serde(flatten)]
    placements: codex_core::placement::Placements,
    /// Every condition named by the global markers listed, in plain English.
    conditions: Vec<ConditionText>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConditionText {
    sno: i64,
    name: Option<String>,
    /// How the markers use it: campaign (enables the marker), visibility, gizmo.
    roles: Vec<&'static str>,
    /// Markers (their `index` in the global list) gated by it.
    markers: Vec<usize>,
    text: Option<String>,
    /// Why there is no text (the condition isn't exported, or couldn't be read).
    note: Option<String>,
}

fn explain_conditions(
    conn: &codex_core::rusqlite::Connection,
    root: &Source,
    cache: &PlacementCache,
    placements: &codex_core::placement::Placements,
) -> Result<Vec<ConditionText>> {
    let mut out: Vec<ConditionText> = Vec::new();
    let home = paths::app_data_dir();
    for g in &placements.global {
        let named = g
            .condition
            .iter()
            .map(|t| ("campaign", t))
            .chain(g.conditions.iter().map(|(role, t)| (*role, t)));
        for (role, target) in named {
            let Some(sno) = target.sno else { continue };
            if let Some(c) = out.iter_mut().find(|c| c.sno == sno) {
                if !c.roles.contains(&role) {
                    c.roles.push(role);
                }
                if !c.markers.contains(&g.index) {
                    c.markers.push(g.index);
                }
                continue;
            }
            let (text, note) = if target.status != "ok" {
                (None, Some(format!("the condition is {}", target.status)))
            } else {
                match logic::logic_for(conn, root, home.as_deref(), cache, sno) {
                    Ok(Some(view)) => (Some(logic::plain_view(&view)), None),
                    Ok(None) => (None, Some("no readable logic".to_owned())),
                    Err(e) => (None, Some(format!("{e:#}"))),
                }
            };
            out.push(ConditionText {
                sno,
                name: target.name.clone(),
                roles: vec![role],
                markers: vec![g.index],
                text,
                note,
            });
        }
    }
    Ok(out)
}

fn resolve_key(conn: &codex_core::rusqlite::Connection, key: &str) -> Result<i64> {
    entity::resolve(conn, key)?.with_context(|| format!("no file matches '{key}'"))
}

/// A file key, or any SNO id (it needn't have a file: chains can end at missing targets).
fn resolve_any(conn: &codex_core::rusqlite::Connection, key: &str) -> Result<i64> {
    match key.trim().parse::<i64>() {
        Ok(n) => Ok(n),
        Err(_) => resolve_key(conn, key),
    }
}

fn parse_direction(direction: &str) -> Result<Direction> {
    Ok(match direction {
        "out" => Direction::Out,
        "in" => Direction::In,
        "both" => Direction::Both,
        other => bail!("--direction must be out, in or both (got '{other}')"),
    })
}

fn parse_kind(kind: &str) -> Result<RefKind> {
    Ok(match kind {
        "sno" => RefKind::Sno,
        "gbid" => RefKind::Gbid,
        "image" => RefKind::Image,
        "label" => RefKind::Label,
        other => bail!("--kind must be sno, gbid, image or label (got '{other}')"),
    })
}

fn run_index(
    folder: &Path,
    label: &str,
    threads: Option<usize>,
    floats: bool,
    repoint: bool,
) -> Result<index::Summary> {
    let dir = builds_dir()?;
    let root = layout::detect(folder)?.root;
    let id = registry::resolve_target(&dir, &root, label, repoint)?
        .id()
        .to_owned();
    let label = label.trim();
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

fn run_extract(
    accept_risk: bool,
    defs: PathBuf,
    out: PathBuf,
    install: Option<PathBuf>,
    only: Option<String>,
) -> Result<String> {
    use codex_core::fromgame::{self, Outcome, disclaimer};
    let home = paths::app_data_dir().context("can't find the app data folder")?;
    if disclaimer::accepted(&home) != Some(disclaimer::VERSION) {
        eprintln!("{}", disclaimer::TEXT);
        if !accept_risk {
            bail!("read the disclaimer above; to accept it, run again with --accept-risk");
        }
        disclaimer::accept(&home, disclaimer::VERSION)?;
        eprintln!("hcodex: disclaimer accepted\n");
    }
    let install = match install {
        Some(p) => p,
        None => install::detect()
            .into_iter()
            .find(install::InstallInfo::usable)
            .map(|i| PathBuf::from(i.path))
            .context("no Diablo IV install found; pass --install <folder>")?,
    };
    let out = std::path::absolute(&out)?;
    let opts = fromgame::Options {
        install,
        defs,
        out,
        only: only.map(|o| o.split(',').map(|s| s.trim().to_owned()).collect()),
    };
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let cancel = cancel.clone();
        ctrlc::set_handler(move || {
            eprintln!("\nhcodex: cancelling; removing what was written…");
            cancel.store(true, Ordering::Relaxed);
        })?;
    }
    let last = std::sync::Mutex::new(Instant::now() - Duration::from_secs(10));
    let report = |p: fromgame::Progress| {
        let Ok(mut last) = last.lock() else { return };
        if last.elapsed() >= Duration::from_secs(2) {
            *last = Instant::now();
            eprintln!("hcodex: {} {}/{}", p.phase, p.done, p.total);
        }
    };
    Ok(match fromgame::extract(&opts, &cancel, &report)? {
        Outcome::Done(summary) => serde_json::to_string_pretty(&summary)?,
        Outcome::Cancelled => bail!("cancelled; the files this run wrote were removed"),
    })
}

fn open_install(path: Option<PathBuf>) -> Result<Casc> {
    let path = match path {
        Some(p) => p,
        None => install::detect()
            .into_iter()
            .find(install::InstallInfo::usable)
            .map(|i| PathBuf::from(i.path))
            .context("no Diablo IV install found; pass --install <folder>")?,
    };
    Casc::open(&path).with_context(|| format!("opening {}", path.display()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CascInfo<'a> {
    install: String,
    build: &'a codex_core::casc::BuildInfo,
    stats: &'a codex_core::casc::CascStats,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CascStat {
    sno: u32,
    kind: PayloadKind,
    listed: bool,
    spans: Vec<codex_core::casc::SpanInfo>,
    /// ok, missing, notLocal, encrypted, unsupported, corrupt or io.
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    size: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
    elapsed_ms: f64,
}

fn run_casc(command: CascCommand) -> Result<String> {
    Ok(match command {
        CascCommand::Installs => serde_json::to_string_pretty(&install::detect())?,
        CascCommand::Info { install } => {
            let casc = open_install(install)?;
            serde_json::to_string_pretty(&CascInfo {
                install: casc.install.display().to_string(),
                build: &casc.info,
                stats: &casc.stats,
            })?
        }
        CascCommand::Stat { sno, kind, install } => {
            let kind = PayloadKind::parse(&kind).context("--kind is payload or paylow")?;
            let casc = open_install(install)?;
            let t0 = Instant::now();
            let spans = casc.stat(kind, sno).unwrap_or_default();
            let read = casc.read(kind, sno);
            serde_json::to_string_pretty(&CascStat {
                sno,
                kind,
                listed: casc.has(kind, sno),
                spans,
                status: read.as_ref().map(|_| "ok").unwrap_or_else(|e| e.kind()),
                size: read.as_ref().ok().map(Vec::len),
                detail: read.err().map(|e| e.to_string()),
                elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            })?
        }
    })
}

/// The build's index, its JSON root and the install to read payloads from.
fn open_map_build(
    build: Option<&str>,
    install_path: Option<PathBuf>,
) -> Result<(
    registry::BuildInfo,
    codex_core::rusqlite::Connection,
    Option<Casc>,
)> {
    let dir = builds_dir()?;
    let b = pick_build(&dir, build)?;
    let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
    let path = match install_path {
        Some(p) => Some(p),
        None => install::install_for_build(
            paths::app_data_dir().as_deref(),
            &b.id,
            b.version.as_deref(),
        )
        .filter(|i| i.install.usable())
        .map(|i| {
            if !i.version_match {
                match (i.install.version.as_deref(), b.version.as_deref()) {
                    (Some(iv), Some(bv)) => {
                        eprintln!("hcodex: the install is version {iv} but the build is {bv}")
                    }
                    (iv, None) => eprintln!(
                        "hcodex: the build has no version file, so the install{} can't be checked against it",
                        iv.map(|v| format!(" ({v})")).unwrap_or_default()
                    ),
                    (None, Some(_)) => eprintln!(
                        "hcodex: the install's version can't be read, so it can't be checked against the build"
                    ),
                }
            }
            PathBuf::from(i.install.path)
        }),
    };
    let casc = match path {
        Some(p) => Some(Casc::open(&p).with_context(|| format!("opening {}", p.display()))?),
        None => None,
    };
    Ok((b, conn, casc))
}

fn resolve_sno(conn: &codex_core::rusqlite::Connection, key: &str) -> Result<i64> {
    entity::resolve(conn, key)?.with_context(|| format!("nothing called {key:?} in this build"))
}

/// Like [`resolve_sno`], trying `<group>/<key>` first for a bare name (a Scene and a World often share one).
fn resolve_in(conn: &codex_core::rusqlite::Connection, key: &str, group: &str) -> Result<i64> {
    if !key.contains('/')
        && key.trim().parse::<i64>().is_err()
        && let Some(sno) = entity::resolve(conn, &format!("{group}/{key}"))?
    {
        return Ok(sno);
    }
    resolve_sno(conn, key)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelSummary {
    #[serde(flatten)]
    loaded: codex_core::assets::LoadedModel,
    lod0: LodSummary,
    low: LodSummary,
    textures: Vec<i64>,
    elapsed_ms: f64,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct LodSummary {
    parts: usize,
    vertices: u64,
    triangles: u64,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct FormatRow {
    format: u32,
    decoder: Option<String>,
    sampled: usize,
    decoded: usize,
    problems: std::collections::BTreeMap<String, usize>,
    median_error: Option<f32>,
    worst_error: Option<f32>,
    worst: Option<String>,
    /// A few textures that couldn't be decoded, with the reason.
    examples: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    candidates: Vec<CandidateRow>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct CandidateRow {
    codec: String,
    /// Samples whose stored mip sizes match this layout.
    fits: usize,
    decoded: usize,
    median_error: Option<f32>,
    worst_error: Option<f32>,
}

fn run_map(command: MapCommand) -> Result<String> {
    use codex_core::assets::{Assets, SharedPayloads};
    Ok(match command {
        MapCommand::Model {
            keys,
            build,
            install,
        } => {
            let (b, conn, casc) = open_map_build(build.as_deref(), install)?;
            let root = src(&b)?;
            let shared = SharedPayloads::load(&root);
            let mut assets = Assets::new(&conn, &root, casc.as_ref(), &shared);
            let mut out = Vec::new();
            for key in &keys {
                let sno = resolve_sno(&conn, key)?;
                let t0 = Instant::now();
                let loaded = assets.model(sno)?;
                let (mut lod0, mut low) = (LodSummary::default(), LodSummary::default());
                let mut textures = Vec::new();
                if let Some(m) = &loaded.model {
                    for p in &m.parts {
                        let s = if p.lod == 0 { &mut lod0 } else { &mut low };
                        s.parts += 1;
                        s.vertices += u64::from(p.vertices);
                        s.triangles += u64::from(p.indices / 3);
                        if let Some(t) = p.texture
                            && !textures.contains(&t)
                        {
                            textures.push(t);
                        }
                    }
                }
                out.push(ModelSummary {
                    loaded,
                    lod0,
                    low,
                    textures,
                    elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                });
            }
            if out.len() == 1 {
                serde_json::to_string_pretty(&out[0])?
            } else {
                serde_json::to_string_pretty(&out)?
            }
        }
        MapCommand::Texture {
            keys,
            build,
            install,
            max,
            level,
            info,
        } => {
            let (b, conn, casc) = open_map_build(build.as_deref(), install)?;
            let root = src(&b)?;
            let shared = SharedPayloads::load(&root);
            let mut assets = Assets::new(&conn, &root, casc.as_ref(), &shared);
            let mut out = Vec::new();
            for key in &keys {
                let sno = resolve_sno(&conn, key)?;
                let t0 = Instant::now();
                let t = assets.texture_with(
                    sno,
                    &codex_core::assets::TextureRequest {
                        max_side: max,
                        level,
                        codec: None,
                    },
                )?;
                let mut v = serde_json::to_value(&t)?;
                v["elapsedMs"] = serde_json::json!(t0.elapsed().as_secs_f64() * 1000.0);
                if info {
                    v["info"] =
                        serde_json::to_value(codex_core::texview::info(&assets, &conn, sno)?)?;
                }
                out.push(v);
            }
            if out.len() == 1 {
                serde_json::to_string_pretty(&out[0])?
            } else {
                serde_json::to_string_pretty(&out)?
            }
        }
        MapCommand::Formats {
            build,
            install,
            per_format,
            scan,
            candidates,
        } => {
            let (b, conn, casc) = open_map_build(build.as_deref(), install)?;
            let root = src(&b)?;
            let shared = SharedPayloads::load(&root);
            let mut assets = Assets::new(&conn, &root, casc.as_ref(), &shared);
            let snos: Vec<i64> = conn
                .prepare(
                    "SELECT f.sno FROM file f JOIN grp g ON g.id = f.grp
                     WHERE g.name = 'Texture' ORDER BY f.sno",
                )?
                .query_map([], |r| r.get(0))?
                .collect::<codex_core::rusqlite::Result<_>>()?;
            let step = (snos.len() / scan.max(1)).max(1);
            let mut samples: std::collections::BTreeMap<u32, Vec<i64>> = Default::default();
            let mut docs: std::collections::HashMap<i64, codex_core::tex::TextureDoc> =
                Default::default();
            for &sno in snos.iter().step_by(step) {
                if let Some((_, doc)) = assets.json::<codex_core::tex::TextureDoc>(sno)? {
                    let v = samples.entry(doc.format).or_default();
                    if v.len() < per_format {
                        v.push(sno);
                        docs.insert(sno, doc);
                    }
                }
            }
            let mut rows = Vec::new();
            for (format, list) in samples {
                if candidates && codex_core::tex::Codec::of(format).is_none() {
                    let mut out = Vec::new();
                    for codec in codex_core::tex::Codec::ALL {
                        // a layout fits a sample when every stored mip size matches it
                        let fitting: Vec<i64> = list
                            .iter()
                            .copied()
                            .filter(|s| {
                                docs[s]
                                    .mips()
                                    .iter()
                                    .all(|m| m.size == codec.mip_bytes(m.width, m.height))
                            })
                            .collect();
                        if fitting.is_empty() {
                            continue;
                        }
                        let mut c = CandidateRow {
                            codec: format!("{codec:?}"),
                            fits: fitting.len(),
                            ..CandidateRow::default()
                        };
                        let mut errs = Vec::new();
                        for sno in fitting {
                            let t = assets.texture_with(
                                sno,
                                &codex_core::assets::TextureRequest {
                                    max_side: 256,
                                    level: None,
                                    codec: Some(codec),
                                },
                            )?;
                            if t.problem.is_none() {
                                c.decoded += 1;
                                if let Some(e) = t.avg_error {
                                    errs.push(e);
                                }
                            }
                        }
                        errs.sort_by(f32::total_cmp);
                        c.median_error = errs.get(errs.len() / 2).copied();
                        c.worst_error = errs.last().copied();
                        out.push(c);
                    }
                    out.sort_by(|a, b| {
                        b.fits.cmp(&a.fits).then(
                            a.median_error
                                .unwrap_or(9.0)
                                .total_cmp(&b.median_error.unwrap_or(9.0)),
                        )
                    });
                    rows.push(FormatRow {
                        format,
                        sampled: list.len(),
                        candidates: out,
                        ..FormatRow::default()
                    });
                    continue;
                }
                let mut row = FormatRow {
                    format,
                    decoder: codex_core::tex::Codec::of(format).map(|c| format!("{c:?}")),
                    sampled: list.len(),
                    ..FormatRow::default()
                };
                let mut errs = Vec::new();
                for sno in list {
                    let t = assets.texture(sno, 256)?;
                    match (&t.problem, t.avg_error) {
                        (Some(p), _) => {
                            *row.problems.entry(p.kind.clone()).or_insert(0) += 1;
                            if row.examples.len() < 3 && p.kind != "unsupported" {
                                row.examples
                                    .push(format!("{} ({}): {}", t.name, t.sno, p.detail));
                            }
                        }
                        (None, e) => {
                            row.decoded += 1;
                            if let Some(e) = e {
                                if row.worst_error.is_none_or(|w| e > w) {
                                    row.worst_error = Some(e);
                                    row.worst = Some(t.name.clone());
                                }
                                errs.push(e);
                            }
                        }
                    }
                }
                errs.sort_by(f32::total_cmp);
                row.median_error = errs.get(errs.len() / 2).copied();
                rows.push(row);
            }
            serde_json::to_string_pretty(&rows)?
        }
        MapCommand::Worlds { build } => {
            let dir = builds_dir()?;
            let b = pick_build(&dir, build.as_deref())?;
            let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
            serde_json::to_string_pretty(&map::worlds(&conn)?)?
        }
        MapCommand::Find {
            query,
            limit,
            build,
        } => {
            let dir = builds_dir()?;
            let b = pick_build(&dir, build.as_deref())?;
            let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
            serde_json::to_string_pretty(&codex_core::mapfind::find_places(&conn, &query, limit)?)?
        }
        MapCommand::Place { key, build } => {
            let dir = builds_dir()?;
            let b = pick_build(&dir, build.as_deref())?;
            let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
            let root = src(&b)?;
            let shared = SharedPayloads::load(&root);
            let assets = Assets::new(&conn, &root, None, &shared);
            let sno = match key.parse::<i64>() {
                Ok(n) => n,
                Err(_) => resolve_key(&conn, &key)?,
            };
            let cache = PlacementCache::new();
            let globals = codex_core::placement::global_markers_of(&conn, &root, &cache)?;
            let loc = codex_core::mapfind::locate_place(
                &assets,
                &conn,
                globals.as_deref().map(Vec::as_slice),
                sno,
            )?;
            serde_json::to_string_pretty(&loc)?
        }
        MapCommand::Dungeon { key, build } => {
            let dir = builds_dir()?;
            let b = pick_build(&dir, build.as_deref())?;
            let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
            let root = src(&b)?;
            let sno = match key.parse::<i64>() {
                Ok(n) => n,
                Err(_) => resolve_key(&conn, &key)?,
            };
            let cache = PlacementCache::new();
            let globals = codex_core::placement::global_markers_of(&conn, &root, &cache)?;
            let rules =
                codex_core::dungeon::LinkRules::load(codex_core::paths::app_data_dir().as_deref())?;
            let index = codex_core::dungeon::LinkIndex::build(&conn, rules)?;
            let view = index.dungeon(
                &conn,
                &root,
                globals.as_deref().map(Vec::as_slice),
                sno,
                true,
            )?;
            serde_json::to_string_pretty(&view)?
        }
        MapCommand::Coverage { build, full } => {
            let dir = builds_dir()?;
            let b = pick_build(&dir, build.as_deref())?;
            let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
            let root = src(&b)?;
            let cache = PlacementCache::new();
            let globals = codex_core::placement::global_markers_of(&conn, &root, &cache)?;
            let rules =
                codex_core::dungeon::LinkRules::load(codex_core::paths::app_data_dir().as_deref())?;
            let index = codex_core::dungeon::LinkIndex::build(&conn, rules)?;
            let cov = index.coverage(&conn, &root, globals.as_deref().map(Vec::as_slice))?;
            if full {
                serde_json::to_string_pretty(&cov)?
            } else {
                let mut by_rule: std::collections::BTreeMap<&str, usize> = Default::default();
                for w in &cov.worlds {
                    for r in &w.rules {
                        *by_rule.entry(r).or_default() += 1;
                    }
                }
                serde_json::to_string_pretty(&serde_json::json!({
                    "worlds": cov.worlds.len(),
                    "counts": cov.counts,
                    "worldsByRule": by_rule,
                    "unreachedLayersSample": cov.unreached_layers.iter().take(10).collect::<Vec<_>>(),
                }))?
            }
        }
        MapCommand::World { key, build, full } => {
            let dir = builds_dir()?;
            let b = pick_build(&dir, build.as_deref())?;
            let conn = schema::open_read(&registry::db_path(&dir, &b.id))?;
            let root = src(&b)?;
            let shared = SharedPayloads::load(&root);
            let assets = Assets::new(&conn, &root, None, &shared);
            let world = resolve_in(&conn, &key, "World")?;
            let cache = PlacementCache::new();
            let globals = codex_core::placement::global_markers_of(&conn, &root, &cache)?;
            let o =
                map::world_overview(&assets, &conn, world, globals.as_deref().map(Vec::as_slice))?;
            if full {
                serde_json::to_string_pretty(&o)?
            } else {
                let mut by_type: std::collections::BTreeMap<String, usize> = Default::default();
                for m in &o.markers {
                    *by_type
                        .entry(m.data.clone().unwrap_or_else(|| "(none)".into()))
                        .or_insert(0) += 1;
                }
                serde_json::to_string_pretty(&serde_json::json!({
                    "world": o.world,
                    "name": o.name,
                    "bounds": o.bounds,
                    "tiles": o.tiles.len(),
                    "tilesWithMinimap": o.tiles.iter().filter(|t| t.minimap.is_some()).count(),
                    "markers": o.markers.len(),
                    "markersByType": by_type,
                }))?
            }
        }
        MapCommand::Area {
            world,
            center,
            tiles,
            scene,
            build,
            install,
            full,
        } => {
            let (b, conn, casc) = open_map_build(build.as_deref(), install)?;
            let root = src(&b)?;
            let shared = SharedPayloads::load(&root);
            let mut assets = Assets::new(&conn, &root, casc.as_ref(), &shared);
            let spec = match (scene, world, center) {
                (Some(s), _, _) => map::AreaSpec::Scene {
                    scene: resolve_in(&conn, &s, "Scene")?,
                },
                (None, Some(w), Some(c)) => {
                    let (x, y) = c
                        .split_once(',')
                        .and_then(|(x, y)| Some((x.trim().parse().ok()?, y.trim().parse().ok()?)))
                        .with_context(|| format!("--center wants x,y, not {c:?}"))?;
                    map::AreaSpec::around(resolve_in(&conn, &w, "World")?, x, y, tiles)
                }
                _ => bail!("give --world and --center, or --scene"),
            };
            let area = map::build_area(&mut assets, &conn, &spec)?;
            if full {
                serde_json::to_string_pretty(&area)?
            } else {
                let tags: Vec<_> = area
                    .tags
                    .iter()
                    .map(|t| {
                        serde_json::json!({
                            "key": t.key, "on": t.on, "instances": t.instances, "labels": t.labels
                        })
                    })
                    .collect();
                let sections = area.tiles.iter().map(|t| t.sections.len()).sum::<usize>();
                serde_json::to_string_pretty(&serde_json::json!({
                    "title": area.title,
                    "spec": area.spec,
                    "bounds": area.bounds,
                    "tiles": area.tiles.len(),
                    "tilesWithMinimap": area.tiles.iter().filter(|t| t.minimap.is_some()).count(),
                    "terrainSections": sections,
                    "terrainMaterials": area.terrain_materials.len(),
                    "instances": area.instance_count,
                    "instanceBytes": area.instances.len(),
                    "models": area.models.len(),
                    "batches": area.batches.len(),
                    "labels": area.labels.len(),
                    "sources": area.sources.len(),
                    "zoneSets": area.zone_sets.len(),
                    "tags": tags,
                    "problems": area.problems.summary(),
                    "problemExamples": area.problems.examples,
                    "buildMs": area.build_ms,
                }))?
            }
        }
    })
}
