// Technical help (the help panel's Technical tab): see TechTopic in ../types.ts.
import type { TechTopic } from '../types';

export const TECH_DETECTIVE: Record<string, TechTopic> = {
  'detective.near': {
    source: [
      'The `toc` table: every [[sno|SNO]] in `base/CoreTOC.dat.json` (group and name) plus `base/EncryptedSNOs.dat.json` (encrypted flag and key id).',
      'The `file` table says which ids are exported; the display name is the `Name` label of the file\'s own [[stringlist|StringList]].',
    ],
    links: [
      'The key becomes an SNO: a number is used as is, otherwise `Group/Name`, an exact internal name, or a [[gamebalance|GameBalance]] row name (its table).',
      'New compares against the older build\'s `toc` only. It starts on the base build chosen in Compare.',
    ],
    rules: [
      'Reads the 25 ids below the key and the 25 above it (plus the key) in SNO order; each click adds 25 per side, up to 500.',
      'A group filter keeps only `toc` rows of that group. The asked id is shown only when the TOC lists it.',
      'Badges: Encrypted (TOC flag; the key id shows by the name), Not exported (in the TOC, no file), New (not in the older TOC).',
      'Without a group filter, a jump in the run is shown as a gap: the number of ids between two neighbours that the TOC doesn\'t list.',
    ],
    limits: [
      'Neighbouring ids meaning "made together" is an inference; the export carries no dates.',
      'Ids the TOC doesn\'t list are invisible, and unexported entries have only a group and maybe a name.',
    ],
  },
  'detective.values': {
    source: [
      'The `num` table for integers and `numf` for decimals, one row per distinct value per file.',
      'The field list comes from re-reading the listed export files now, in parallel (100 files a page).',
    ],
    links: [
      'Values are matched by number only; nothing ties them to a field in the index. Hex input (`0x…`) is read as an integer.',
      'Array elements that are [[gamebalance|GameBalance]] rows get their `tHeader.szName` in the path, e.g. `.tEntries[3] (Row_Name)`.',
    ],
    rules: [
      'Integers match exactly; a whole decimal such as `12.0` searches as the integer 12.',
      'Decimals are rounded to 6 significant digits on both sides, then compared.',
      'Up to 12 field paths per file, then "and N more". Group chips count files per group; the list is ordered by group, then name.',
    ],
    limits: [
      'Not indexed: values -1, 0 and 1, keys starting `__`, `dwType`, handle keys (`h` + capital, stored as hashes), and anything inside `DT_SNO`/`DT_GBID` objects, string table entries and texture frames.',
      'Decimals are skipped in art and geometry groups (`MarkerSet`, `Scene`, `World`, `Material`, `Texture` and others), and decimals below 1e-6.',
      'Files over 32 MB are listed without fields. The re-scan skips only `__typeHash__`, so it can also show a reference\'s `__raw__` id.',
    ],
  },
  'detective.triggers': {
    source: [
      'Every `Quest` file up to 32 MB, read once per index (cached per `indexed_at`) at `arQuestPhases[].arCallbackSets[].arCallbacks[]`.',
      'Per [[callback]]: `tScriptMessageMap.eEventType`, `arEventFilters[].pMessageFilter[]`, `snoCondition`, `snoWorld` and `nNeeded` (1 when absent).',
      'Phase and objective text are the labels `Phase<dwUID>Description` and `Callback<dwUID>Header` in the quest\'s own [[stringlist|StringList]].',
    ],
    links: [
      'A callback is keyed by quest SNO plus the `dwUID` of its phase, callback set and callback.',
      'The parameter text joins each filter\'s strings, reference names, marker handles (`set #nID`) and other numbers as `key=value`.',
    ],
    rules: [
      'Filters that only say "any", self, player, ally, party, spawner parent or any linked marker are left out of the parameter.',
      'The parameter box matches the parameter text or the condition\'s name; the quest box matches part of the name or the exact SNO.',
      'With an older build: new = key absent there; changed = different xxh3 of the message map, `snoWorld` and `nNeeded` with `__typeHash__`, `dwType` and `__raw__` removed. "Gone" counts older keys missing now.',
      'Event counts follow the text and change filters, not the event pick, and sort by count.',
    ],
    limits: [
      'Event names are [[enum]] names for `ScriptMessageMap.eEventType`: inferred, and renamable in Settings.',
      'A renumbered phase or callback `dwUID` shows as new, and its old key as gone.',
    ],
  },
  'detective.dangling': {
    source: [
      '`sno_ref` rows whose status isn\'t ok and whose target SNO has no row in `file`.',
      'Group and name from `toc`; when the TOC lacks the id, the group comes from the reference\'s `__group__`.',
    ],
    links: [
      'References are only `DT_SNO` and `DT_SNO_NAME` objects with a `__raw__` id above 0.',
      'Each target lists up to 5 referring files, ordered by group and name.',
    ],
    rules: [
      'Status is set per reference: `__encrypted__` or `__replaced__` in the reference object wins.',
      'Otherwise the index post-pass decides: encrypted (in `EncryptedSNOs.dat.json`), not exported (named in the TOC, no file), missing (no TOC name).',
      'When a target\'s references disagree, the lowest code shows: encrypted, then replaced, not exported, missing.',
      'Sorted by distinct referring files, then SNO. Status buttons count targets and reference rows.',
      'The text filter matches the exact SNO, part of the id, the name or the group.',
    ],
    limits: [
      'Only SNO references count: [[gbid|GBID]], hash (`hash_link`) and string (`str_link`) links are not checked here.',
      'Missing targets have no TOC name, so they are known by id and group only. The app never decrypts [[encrypted]] files.',
    ],
  },
  'detective.orphans': {
    source: [
      '`file.in_deg`: distinct files with an `sno_ref` to this SNO, counted in the index post-pass.',
      '`strlist` (StringList to entity), `gb_row` and `gbid_ref` for the exceptions.',
    ],
    links: [
      'A StringList belongs to an entity when its name is `<Group>_<Name>` of an existing file (`Conv_` stands for Conversation).',
      'A [[gamebalance|GameBalance]] table is used when any of its rows matches a `gbid_ref` on both [[gbid|GBID]] and GameBalance type.',
    ],
    rules: [
      'Unreferenced = `in_deg` 0, not an entity\'s StringList, no row used through a GBID, and not named `Axe Bad Data`.',
      'A group with at least 5 files that is 90% or more unreferenced is marked "by type" and hidden unless included.',
      'Groups sort by unreferenced count; files by group, then name, 200 per page.',
    ],
    limits: [
      'Links through hashes (`hash_link`) or plain strings (`str_link`) don\'t count, so files reached only that way show here.',
      'A file referring to itself has `in_deg` 1 and is not listed.',
      'Files the game or server loads by type or by name never show a reference; the list is a lead, not proof of disuse.',
    ],
  },
  'detective.coverage': {
    source: [
      '`World`, `Scene` and `MarkerSet` file names, `eLayoutType` read from each [[world]] file, and [[globalmarker|global markers]] (for entrance counts).',
      'Rules in `rules/map-links.toml`, or `map-links.toml` in the app data folder when it parses. The report is cached per build until a re-index or a rules change.',
    ],
    links: [
      'Scene chunks: distinct `sno_ref` targets at `.ptServerData[].ptSceneChunks[].snoname` in a World.',
      'Tile [[layer|layers]]: [[markerset|marker sets]] named `<Scene> (<Layer>)` on an existing scene, minus the `standard_layers` (Game, Public, Merged…).',
      'Portals: marker-set references at `ptPortalGizmoData[].snoSpecifiedWorld`.',
    ],
    rules: [
      'Drawable: at least one scene chunk. Tiles linked: a rule found a tile. Content only: own marker sets (`<World>` or `<World>_…`). Otherwise nothing found. Entrances don\'t change the status.',
      'Exact: layer named after the world. Prefix: layer starting `<World>_`, or a family layer (first name token, not generic, at most 3 layers, one world in the family).',
      'Inferred: a layer named after a file that references the world or that it references; a layer with a portal to the same world as the world\'s own set (at most 6); tilesets named by prefabs or by the world\'s name.',
      'Unreached layers: not linked and their tile in no world\'s chunks. Prefixes in `variant_layer_prefixes` count as variants and sort last.',
    ],
    limits: [
      'Generated worlds are built by the server from tilesets the export lacks, so every tile link, exact ones included, rests on names and references.',
      'An unreached layer\'s reason is the first that fits: a variant prefix, named after a world, holds a portal, or simply not linked.',
      '"Scenes no world uses" counts scenes in no world\'s chunks that no rule links.',
    ],
  },
  'detective.tripwires': {
    source: [
      'Saved in `tripwires.json` in the app data folder, each with the expected answer taken from the [[build]] it was made on.',
      'Reference counts read `sno_ref`, label counts the `label` table; field, row and logic checks read the export file (up to 64 MB).',
    ],
    links: [
      'The file key is stored as `Group/Name` and resolved again in each build; a renamed or removed file reads as "not in this build".',
      'Referencing files are distinct `sno_ref` sources other than the file itself.',
      'Row lists find the row by `tHeader.szName`; entries are array items, references by target name, scalars as written.',
    ],
    rules: [
      'Checked on the newest ready build (version order, then index time) against the saved answer; the build before is evaluated only for display.',
      'Runs after an index of the newest build, when the page opens and on Check again.',
      'A field holds when it has at least one value and every value at the path equals the saved one (field-query path: matches the end of the key list, array indexes ignored).',
      'Logic is the plain-English text with the built-in [[enum]] names, compared exactly; the diff lists trimmed lines only on one side.',
      'Label patterns: `*` any text, `?` one character, any case. An SNO without a file counts as not existing.',
      'Order: changed, then could not check (an error), then still true.',
    ],
    limits: [
      'A "zero" rule saved while references exist becomes "exactly N". Only SNO references count, not [[gbid|GBID]] reads.',
    ],
  },
};
