// Technical help (the help panel's Technical tab): see TechTopic in ../types.ts.
import type { TechTopic } from '../types';

export const TECH_SEARCH: Record<string, TechTopic> = {
  'page.search': {
    source: [
      "Everything comes from the build's `index.sqlite`; only field queries read export files.",
      'Internal names: `file.name`, exact, then the `fts_name` trigram table. In-game names: `file.display`, the `Name` [[label]] of the string list named after the file.',
      'Text: `fts_text` (FTS5 over `label.text`). Every word must appear, the last may be a prefix; quotes make a phrase. Lines whose markup splits a word are matched again with the markup removed.',
      'Rows: `gb_row` names and GBIDs. Server messages: `str_link` (`szString` values). Values: `label.hash`, `hash_link` (`h*` fields), `num` and `numf`.',
    ],
    links: [
      'An integer is tried as an SNO id, a [[gbid|GBID]] (negative values read as unsigned 32-bit), a label hash, a handle and a plain number. A word without spaces is also hashed with the ×33 name hash and tried as a GBID and a label hash.',
      'A text hit opens the file its string list belongs to (table `strlist`: lists named `<Group>_<Name>`, `Conv_` for `Conversation`).',
      'Missing SNOs: an id with no file, from `sno_ref` (its status and one referencing file) or from the `toc` alone.',
      '`Group.path op value` runs as a field query instead (`fieldquery.rs`).',
    ],
    rules: [
      'Each kind returns at most 200 hits; a kind that reaches the cap is marked as cut.',
      'Relevance is the backend order: exact names, then in-game names (exact, then starting with the query, then shorter), then name fragments with art and audio groups last (then starting with the query, then shorter); text by FTS rank. Several builds interleave by rank.',
      'Decimals are rounded to 6 significant digits on both sides, so a typed value matches the stored float.',
      'An exact hit (`Group/Name`, an SNO id with a file, a name only one file has, or a GameBalance row whose ×33 GBID hash matches the text) opens directly from the top box.',
      'Field queries list up to 1,000 files by name, 5 matches each. `=` and `contains` with an integer of 2 or more, a decimal or a `Group/Name` narrow the files through `num`, `numf` and `sno_ref` before reading.',
    ],
    limits: [
      'Integers -1, 0 and 1 and `dwType` values are not indexed. Floats are not indexed for art and geometry groups (`MarkerSet`, `Scene`, `World`, `Material` and others).',
      'Ids inside reference objects are stored as references, not numbers: Number hits never list the files that reference an id. The Referenced by tab does.',
      'Substring search of names, in-game names, rows and messages needs 3 characters. Missing SNOs are found by id only.',
      'Field queries skip files over 32 MB. The changed-since form needs a [[compare]] whose field pass has finished.',
    ],
  },

  'page.graph': {
    source: [
      'Index tables only: `sno_ref` (one row per `DT_SNO` / `DT_SNO_NAME` field) and `gbid_ref` joined to `gb_row`. Names come from `file`, or from `toc` (CoreTOC, EncryptedSNOs) for SNOs without a file.',
      'The start accepts an SNO id, `Group/Name`, an internal name or a GameBalance row name (its table).',
      "Name links (dashed) come from `implied.rs`: a scene and the sets named “<Scene> (<Layer>)”, a world and the scenes and sets its dungeon rules give it, a file and its string list, a `Conversation` and the `wWiseSoundBank` of the same name. Pairs a reference field already ties are left out.",
    ],
    links: [
      'A GBID link points at the GameBalance file holding the row (matched on GBID and type), not at the row.',
      'After the walk, every edge between reached nodes is drawn, so links between siblings show. Each edge lists its field paths and how often they occur.',
    ],
    rules: [
      'Breadth-first from the start: depth 1 to 5 (default 2), node cap 500 to 20,000 (default 2,000). The start is always expanded.',
      'A node with more than 300 links in the walked direction is shown but not expanded. Degrees count distinct files over SNO references only.',
      'Hide art drops 35 art and rendering groups (`Texture`, `Material`, `Particle` and others). Group filters drop the rest; the start always stays.',
      'Disc size grows with log2 of in + out degree (6 to 15 px, the start 20). Colour is per group; SNOs without a file are grey.',
      'Double-click expands one node by one level, up to 500 new nodes, with no hub limit.',
      'Find a path: bidirectional breadth-first search for the shortest chain, at most 8 links. Art groups and hubs over 1,000 links are skipped (the ends excepted); it gives up after 200,000 SNOs. Name links only when asked.',
    ],
    limits: [
      'Encrypted, not exported and missing SNOs have no file, so they are dead ends.',
      'Walking inward reads at most 4 × the node cap (2,000 minimum) referrers per node and link kind.',
      '`h*` handles (images, string labels) and shared strings are not edges.',
      'Name links rest on naming patterns, not fields; each says why it was made.',
    ],
  },

  'entity.summary': {
    source: [
      'Nothing of its own: each card asks for what another tab reads and shows the start of it. What it is: the group sentence (`groupAbout.ts`), `file.display`, the type name and the `label` rows of its string lists. Logic: `entity_logic`. Placements: the first 5 marker sets (`entity_placements`) plus every global marker. Links: `entity_incoming_groups`, the name links (`implied.rs`) and `entity_outgoing`.',
    ],
    links: [
      'Gated by lists the conditions and locks on the placements shown: global marker conditions by role, marker conditions, the set’s own condition and a lock’s item, each once.',
      'What links to it counts distinct files per group over every kind of link (SNO, GBID, image, label). What it links to counts distinct target files of SNO links; rows, images and labels are counted apart.',
    ],
    rules: [
      'Text lines: labels containing desc, flavor, tooltip, lore, title, header, summary, text or body first, then the rest, never Name; up to 4, markup removed, cut at 300 characters.',
      'Groups: the 6 largest, the rest folded into one line. Example targets put art and audio groups last.',
      'A link to a GameBalance row or a marker opens on Fields instead.',
    ],
    limits: [
      'Gated by covers only the placements shown, not every placement; the Placements tab has them all.',
      'The group sentence is general: it says what files of that group usually are, not what this one does.',
    ],
  },

  'entity.fields': {
    source: [
      "The export file itself, from the build folder or its [[snapshot]], kept in a 512 MB cache of recently opened files. Only the link details come from the index.",
      'Each request parses one level of one node (`doc.rs`), 500 children at a time. Expand all fetches the whole tree and is offered for files up to 2 MB.',
    ],
    links: [
      'Chips come from `__type__` markers: `DT_SNO` / `DT_SNO_NAME` (target in `__raw__`), `DT_GBID` (GBID plus `group`, the GameBalance type) and `MarkerHandle` (`snoMarkerSet` + `nID`).',
      'A GBID chip is looked up in `gb_row` by GBID and type and names the GameBalance file that holds the row.',
      "A marker chip also names what the marker places (`tMarkerSet[nID].snoname`, read from that set).",
      "`h*` number fields (h, then a capital letter, non-zero) are matched to an atlas frame (`image`) first, then a `label.hash`, this file's own string lists first; \"also in N other lists\" counts the rest (5+ at most). Unmatched handles stay plain numbers.",
    ],
    rules: [
      'Status: ok when the SNO has a file; otherwise encrypted (`EncryptedSNOs.dat.json`), not exported (named in `CoreTOC.dat.json`) or missing. For a target without a file, the JSON’s own `__encrypted__` / `__replaced__` flag wins.',
      'Row labels: the first of `szName`, `tHeader.szName`, `szLabel: szText`, `dwUID` / `uID` / `nID` / `dwID`, then the name in `snoname` / `snoName` / `snoActor`.',
      'A struct of 16 fields or fewer holding a named reference is summed up by it, with the display name and an `n*Quantity`-style count.',
      'Hide technical fields hides keys starting with `__` and leaves them out of the counts.',
    ],
    limits: [
      'Strings over 1,000 characters are cut here; Raw shows them whole.',
      'Enum fields show their numbers; the Logic, Quest flow and Conditions tabs name them.',
      'GBIDs 0, -1 and 0xFFFFFFFF and SNO ids of 0 or less are empty, not links.',
      "Display names are the `Name` label of the target's string list, tied by name.",
    ],
  },

  'entity.fields.markerset': {
    source: [
      "The MarkerSet's JSON, from the folder or [[snapshot]], parsed one level at a time (500 children per page). `tMarkerSet` holds the markers: `nID`, `snoname` (what it places), `transform.wp` (position) and `ptBase` (marker data).",
      'Opened at a marker (`#nID`), the file is searched for that `nID` and the panel reads its gates from the same file.',
    ],
    links: [
      'Conditions: SNO references in the marker’s `ptBase` (not `tPrefabData`) whose key ends in `Condition` or whose target group is `Condition`. `snoGizmoCondition` reads usable when, `snoPhasingVisibilityCondition` / `snoVisibilityCondition` visible when, `snoCampaignEnableCondition` enabled by.',
      'Lock: the first `LockingGizmoData` in `ptBase`: item `snoGizmoLockItemRequiredToOperate`, count `nGizmoLockItemCountRequiredToOperate`, used up when `fGizmoLockItemConsumedOnOperation` is non-zero.',
      'Linked markers: this marker’s `ptMarkerLinks[].nMarkerID`, and the markers whose links reach it, followed back 4 steps, each with its own conditions and lock.',
      'The set’s own `snoCampaignEnableCondition` gates the whole layer; `nLabel` names the layer.',
    ],
    rules: [
      'Chips come from `DT_SNO`, `DT_GBID` and `MarkerHandle` markers. Status: ok when the target has a file, else encrypted, not exported or missing; for a target without a file, the JSON’s `__encrypted__` / `__replaced__` flag wins.',
      'Marker rows are labelled by `nID` (`#4`) unless a name field comes first.',
      'Hide technical fields hides `__` keys and leaves them out of the counts.',
    ],
    limits: [
      '`transform.wp` is shown as written: local to the set unless a Subzone lists it in `arWorldMarkerSets`.',
      'Conditions inside prefab data are not read.',
      'The panel names conditions; it never evaluates them.',
    ],
  },

  'entity.refs': {
    source: [
      'Index tables only: the `sno_ref`, `gbid_ref`, `marker_ref`, `hash_link` and `str_link` rows written for this file, each with its field path (array indexes folded to `[]`).',
      'The indexer finds them by `__type__` marker (`DT_SNO`, `DT_SNO_NAME`, `DT_GBID`, `MarkerHandle`), by `h*` number fields and by `szString` text.',
    ],
    links: [
      'Files: one row per target SNO; name and display name from `file`, else from `toc`.',
      'GameBalance rows: matched in `gb_row` on GBID and type; the target is the table holding the row.',
      'Markers: one row per set and `nID`, plus what the marker places, read from the set’s `tMarkerSet`.',
      'Images and string labels: an `h*` value equal to an `image` frame handle, else to a `label.hash` (this file’s own lists first, up to 5 others counted).',
      'Shared strings: each `szString` value and how many other files hold exactly the same one.',
    ],
    rules: [
      'Sections: files, markers, GameBalance rows, images, string labels, shared strings; inside each, by group then name.',
      'SNO status: ok when a file has the SNO; otherwise encrypted (`EncryptedSNOs.dat.json`), not exported (named in `CoreTOC.dat.json`) or missing; for a target without a file, the JSON’s `__encrypted__` / `__replaced__` flag is kept. A GBID with no row is missing.',
      '×N counts every occurrence; the paths list each distinct field once.',
    ],
    limits: [
      'Only marked fields count: a bare number that equals an SNO id is not a reference.',
      '`h*` values that match no frame and no label are left out.',
      'Empty values are skipped: SNO ids of 0 or less, GBIDs 0, -1 and 0xFFFFFFFF, marker `nID` below 0.',
      'Label matches are by hash; a hash used by several lists is ambiguous.',
    ],
  },

  'entity.in': {
    source: [
      'Index only: `sno_ref` rows whose target is this SNO; `gbid_ref` rows that hit one of its `gb_row` rows; `hash_link` rows equal to one of its `image` frame handles or `label` hashes.',
      "Also linked by name: links from `implied.rs` that no field holds: a scene's “<Scene> (<Layer>)” sets, a world's scenes and sets by the dungeon rules, a file's string list, a `Conversation`'s same-named `wWiseSoundBank`.",
    ],
    links: [
      'SNO references match on the id, so an SNO without a file (encrypted, missing) still lists who points at it. The other kinds need the file.',
      'GBID references match on GBID and GameBalance type together.',
      'Image and label references are hash matches: any `h*` field holding the same value.',
    ],
    rules: [
      'Groups are per kind and source group: files, rows, images, labels, then most files first.',
      'Files counts distinct source files; references counts every field occurrence. The header sums distinct files per kind, so a file can count once per kind.',
      'Each group pages 200 files at a time by name, with up to 4 row, frame or label names per file, then +N more. Four groups or fewer with 200 files or fewer open fully.',
      'A GameBalance table opens By row: every row in file order with its distinct readers by GBID; rows nobody reads stay hidden until you ask.',
      'Name links carry a confidence: exact name, name prefix or inferred.',
    ],
    limits: [
      'Only marked fields count. Server scripts and code that load a file by type are invisible.',
      'An empty tab means no indexed reference, not proof the file is unused.',
      'A label hash shared by several lists credits each of them.',
    ],
  },

  'entity.strings': {
    source: [
      'The `label` table: one row per `StringTableEntry` (`szLabel`, `hLabel`, `szText`), stored at index time in file order.',
      'A StringList shows its own rows; any other file shows the rows of every StringList tied to it in `strlist`.',
    ],
    links: [
      'A list is tied to a file by name only: `<Group>_<Name>`, case ignored, with `Conv_` standing for `Conversation`. No field joins them.',
      "The file's in-game name (`file.display`) is the non-empty `Name` label of those lists (alphabetically first when there are several).",
      "Hover a label for its `hLabel`: the hash other files put in `h*` fields to point at that line.",
      '`{ITEM:name}` opens `Item/<name>`, else any file with that internal name.',
    ],
    rules: [
      '`{c_*}…{/c}` colours are drawn (named ones mapped, others get the accent colour), `{icon:…}` shows as a marker, `{if:…}`, `{else}` and `{/if}` as tags.',
      '`[SF_n]` and any other `{…}` token is shown as a token, never dropped. Show raw markup prints the stored text.',
    ],
    limits: [
      "Lists that don't follow the naming pattern aren't tied to any file; they still show their own rows.",
      'Whether a line is ever shown in game cannot be told from the export.',
      'An encrypted StringList has no file, so its lines are absent.',
    ],
  },

  'entity.logic': {
    source: [
      "The file's JSON, read on demand (refused over 16 MB). Nothing here is in the index.",
      'Inline conditions: every `ConditionWrapper` with a non-empty `ptInlineCondition` and every non-empty `ptRootCondition`, up to 200 per file, each with its field path.',
      'Below them, the Condition files this file references (`sno_ref` targets in group `Condition`).',
    ],
    links: [
      'A `ConditionWrapper` shows its `snoCondition` as a link and its inline subconditions as a tree. Expanding a linked condition reads that file in place, up to 6 levels.',
      'A server message (`ScriptEventParamString.szString`) lists the files holding the same string (`str_link`).',
      'Attribute ids are named from `attributeList.json`; an id with the top bit set is named after the rest.',
    ],
    rules: [
      '`AllLogicSubcondition` reads All of, `AnyLogicSubcondition` Any of, `AtLeastLogicSubcondition` At least N of (`nMinimum`). `bNegate` turns them into Not all of, None of, Fewer than N of. A plain group with one child shows just the child.',
      'Leaf types use sentence templates from `rules/conditions.toml`. A type without one is shown by name with its fields, in italics, and listed at the top.',
      '[[enum|Enum]] names: your own (Settings), then d4data’s `eActorType.json` / `eGizmoType.json`, then seeds inferred from usage (`rules/enums.seed.toml`). Numeric fields named `e` + capital letter count as enums.',
    ],
    limits: [
      'The tab appears only when the file references at least one exported Condition file.',
      'Inferred names below high confidence carry a ?. Show fields gives the raw values.',
      'Conditions are named, not evaluated: whether one holds for a character cannot be known.',
    ],
  },

  'entity.logic.condition': {
    source: [
      "The Condition file's `ptRootCondition`, read on demand (16 MB at most). Nothing here is in the index.",
      'Sentence templates: `rules/conditions.toml`, one per subcondition `__type__`.',
      '[[enum|Enum]] names: your own (Settings → Enum names), then d4data’s `eActorType.json` / `eGizmoType.json`, then seeds in `rules/enums.seed.toml`. Attribute names: `attributeList.json`.',
    ],
    links: [
      'A `ConditionWrapper` shows its `snoCondition` as a link (expanding reads that file in place, up to 6 levels) and draws its `ptInlineCondition` inline.',
      "References in a template resolve through the index (name, display name, status). A quest phase or callback named by UID shows its `Phase<UID>Description` or `Callback<UID>Header` text from the quest's string list.",
      '`ScriptEventParamString.szString` opens the files holding the same message (`str_link`).',
    ],
    rules: [
      '`AllLogicSubcondition`: All of. `AnyLogicSubcondition`: Any of. `AtLeastLogicSubcondition`: At least N of (`nMinimum`). With `bNegate`: Not all of, None of, Fewer than N of.',
      'A plain All or Any group with a single child shows just the child. `NotLogicSubcondition` reads Not over its `ptCondition`.',
      'A type without a template shows its name split into words plus its fields, leaving out `__*`, `dwType`, `nMaxDepth`, `dwPaddingSub`, `bNegate` and `unk_*`.',
      'Numeric `e*` fields are enums, looked up as `Type.field`, then `field`. Attribute ids with the top bit set are named after the rest.',
    ],
    limits: [
      'Inferred names below high confidence carry a ?: an opinion, not a fact. Show fields gives the raw values.',
      'Nesting deeper than 32 levels is not drawn.',
      'Nothing is evaluated: which branch holds for a character cannot be known.',
    ],
  },

  'entity.logic.quest': {
    source: [
      'The Quest JSON, read on demand (16 MB at most): `snoStartCondition`, `arRequiredCompletedQuests` and `arQuestPhases`.',
      'Phase: `dwUID`, `eType`, `arCallbackSets`. Set: `arCallbacks` and `ptLink[].dwDestinationPhaseUID`. [[callback|Callback]]: `dwUID`, `nNeeded` (1 when absent), `tScriptMessageMap.eEventType`, its `arEventFilters[].pMessageFilter[]`, `snoCondition`, `snoWorld`.',
      "Journal and objective text: the labels `Phase<UID>Description` and `Callback<UID>Header` in the quest's string list.",
    ],
    links: [
      'Phase links are UIDs inside the file: a set’s `ptLink` names the phases it moves to; linked from is the reverse.',
      'Filters use templates from `rules/quest-events.toml`; some types are skipped as adding nothing, and types without a template show their name and fields.',
      'Conditions, worlds and quests resolve through the index. The string list is tied by name (`Quest_<Name>`).',
    ],
    rules: [
      'Diagram order: breadth-first from phases of type 1 (the hidden start trigger), else from linked phases nothing leads to; then linked phases the start cannot reach, in file order; then phases with no links.',
      'Phase and event types are enums (`QuestPhase.eType`, `ScriptMessageMap.eEventType`) named like everywhere else: your names, d4data’s enum files, then inferred seeds.',
      'A set with no `ptLink` reads no link: moving on is left to the server script.',
    ],
    limits: [
      'Server scripts are not in the export, so phases moved by script show no links.',
      'Inferred names below high confidence carry a ?.',
      'A missing label leaves a phase or callback without text.',
    ],
  },

  'entity.logic.world': {
    source: [
      '`Global/global_markers` (`arGlobalMarkerActors`): portals whose `ptData` is `GlobalMarkerActorPortalData` with `snoSpecifiedWorld` set to this world, and this world’s `PortalDest` entries (arrival points).',
      'MarkerSets that reference the world (`sno_ref`), the first 40 by name: markers whose `ptBase` holds an SNO reference to it, usually portal gizmos.',
      'Quests and Conditions that reference the world (up to 50 each), and its dungeon type: the DungeonArchetypes row and the KeyedDungeonTypes `arDungeons` lists that include it.',
    ],
    links: [
      'A portal finds its arrival point by `dwEntranceNameToFind` = the arrival’s `dwEntranceName`; all bits set means none (the default start).',
      'Portal gates: `snoCampaignEnableCondition` (enabled by), `snoPhasingVisibilityCondition` (visible when), `snoGizmoCondition` (usable when).',
      'Marker portals carry the marker’s own gates, lock and the markers linking to it, 4 steps back.',
    ],
    rules: [
      'Global marker positions are `tWorldTransform.wp`, in world coordinates.',
      'A marker position is in world coordinates only when a Subzone lists its set in `arWorldMarkerSets`; otherwise it is local to the set (badge world or local).',
    ],
    limits: [
      'An empty answer can mean a server script, or an entrance outside `global_markers`.',
      'Past 40 marker sets, the rest are not read; a note says so.',
      'Gates are named, not evaluated.',
    ],
  },

  'entity.history': {
    source: [
      "Every ready indexed [[build]], ordered by version numbers (the build's version, else the first number run in its label), then by indexing time.",
      'Per build: the file by SNO, else by group + name taken from the newest build that has it. Without a file, the build’s `toc` gives encrypted or not exported; otherwise absent.',
      'Both files of each step are read (folder or [[snapshot]]) and diffed on demand with the field diff of [[compare]] (`fielddiff.rs`); no compare pair is needed.',
    ],
    links: [
      'Each step pairs neighbouring builds. Text changes compare the string lists tied to the file by name.',
      'For a MarkerSet or Scene, an area history above compares its marker sets build by build.',
    ],
    rules: [
      'Same content hash (xxh3-128 of the bytes): unchanged, without reading.',
      'Changed: at least one real row. Noise only: every row matched a noise rule. Format only: bytes differ, values do not.',
      'Renamed: the name differs and nothing real changed besides `__fileName__`. Text changes in the string list turn unchanged, noise or format only into changed.',
      'Added, removed, encrypted, unlocked: from what each side has (a file, encrypted, not exported, absent).',
      'Up to 400 rows are kept per step; all are counted. The active [[noise]] rules (Settings → Compare noise rules) decide what Show noise reveals.',
    ],
    limits: [
      'Builds that are not ready are left out.',
      'A file whose SNO and name both changed in one step is not matched.',
    ],
  },

  'entity.versions': {
    source: [
      'A MarkerSet: the set itself. An Actor: sets with a `.tMarkerSet[].snoname` reference to it and some `.tMarkerSet[].…Condition` reference (`sno_ref`), smallest first, up to 200. Sets over 48 MB are skipped.',
      "Each version's text: the placed actor's string list, `Name` first.",
    ],
    links: [
      'Markers share a spot when `transform.wp` rounds to the same cell of a 0.5 m grid on every axis.',
      'A marker’s conditions are SNO references in its `ptBase` (not `tPrefabData`) whose key ends in `Condition` or whose target group is `Condition`.',
    ],
    rules: [
      'A spot has versions when 2 or more markers there place an `Actor` file and they have at least two different condition sets, not all empty. For an Actor, the spot must place it.',
      'The rule is each condition rendered as on the Conditions tab, joined with and / or. No condition: Always.',
      'The title is the display name most versions share.',
    ],
    limits: [
      'Conversations gated per speaker are not covered: nothing in the files ties a conversation to a placed speaker.',
      'Positions are local to the set unless it is world-authored.',
      'Which version a character sees depends on state the export does not hold.',
    ],
  },

  'entity.unusual': {
    source: [
      '`file_field`: per file, the field paths holding a non-default value (non-zero number, non-empty string, true, a set reference), indexes folded to `[]`. `field_stat` and `field_rare` count them per group after every index.',
      '`fts_vocab`: how many string lines use each word.',
      'Shape cards read this file and its closest siblings from the export.',
    ],
    links: [
      'Rare field: the other files in `field_rare` with the same path (20 linked).',
      "Rare word: where it is used (the string list's owner via `strlist`, else the list; 50 files at most).",
      'Siblings: same group and `__type__`, ranked by the share of field paths they have in common (Jaccard); the top 3 up to 4 MB.',
    ],
    rules: [
      "Rare field: filled in by fewer than 1 % of the group's files and by 500 at most. Rarest first.",
      'Rare word: 5+ letters, letters only, markup removed, used by at most 2 string lines; up to 8, rarest first. A related word (un-, re-, dis- and so on, or -s, -ed, -ness and so on, added or taken off) is named with where it appears.',
      'Shape: lists at the top level and one level down. A card when more than half of the siblings agree on a size and this file differs.',
    ],
    limits: [
      'Rare is not wrong: new, cut and one-off content look alike.',
      '`dwType` values and `__*` keys are not counted.',
      'Files over 4 MB get no shape cards.',
    ],
  },

  'entity.graph': {
    source: [
      'Index tables only: `sno_ref` (`DT_SNO` / `DT_SNO_NAME` fields) and `gbid_ref` joined to `gb_row`, starting from this file. Names come from `file`, or from `toc` for SNOs without a file.',
      "Name links (dashed) come from `implied.rs`: a scene's “<Scene> (<Layer>)” sets, a world's scenes and sets by its dungeon rules, a file's string list, a `Conversation`'s same-named `wWiseSoundBank`.",
    ],
    links: [
      'A GBID link points at the GameBalance file that holds the row (matched on GBID and type).',
      'Every edge between reached nodes is drawn, with its field paths and counts, so siblings link too.',
    ],
    rules: [
      'Breadth-first from this file, depth 1 to 5 (default 2), 500 to 20,000 nodes (default 2,000).',
      'Nodes with more than 300 links in the walked direction (distinct files, SNO references only) are shown but not expanded. This file always is.',
      'Hide art drops 35 art and rendering groups. Disc size follows log2 of in + out degree; SNOs without a file are grey.',
      'Double-click adds one level for one node, up to 500 nodes, without the hub limit.',
      'Find a path: the shortest chain up to 8 links, by bidirectional breadth-first search, skipping art groups and hubs over 1,000 links (the ends excepted), stopping after 200,000 SNOs.',
    ],
    limits: [
      'Encrypted, not exported and missing SNOs have no file, so the walk stops there.',
      'Inward walks read at most 4 × the node cap (2,000 minimum) referrers per node and link kind.',
      '`h*` handles and shared strings are not edges.',
    ],
  },

  'entity.raw': {
    source: [
      'The export file’s bytes, from the build folder or its [[snapshot]] (a current snapshot is read first), as UTF-8 with a leading BOM dropped.',
      'Shared with Fields through a 512 MB cache of recently opened files. Lines come 500 at a time as you scroll.',
    ],
    links: [
      'Line numbers count the file’s own lines from 1.',
      'Selected lines go into a notebook as a JSON snippet captioned with the file and line numbers.',
    ],
    rules: [
      'Colours come from a per-line scan: keys, strings, numbers, true / false / null.',
      'Lines over 2,000 characters are cut and end in …',
      'Files over 1,500,000 lines are shown in windows of that many lines; Go to line moves the window.',
    ],
    limits: [
      'This is d4data’s JSON, not the game’s binary: `__type__`, `__raw__` and other `__` keys are d4data’s additions.',
      'A snippet copies lines as shown, so a cut line stays cut.',
      'Read from a current snapshot, the text is the build as indexed, even if the folder changed since.',
    ],
  },
};
