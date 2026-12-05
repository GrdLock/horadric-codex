// Technical help (the help panel's Technical tab): see TechTopic in ../types.ts.
import type { TechTopic } from '../types';

export const TECH_COMPARE: Record<string, TechTopic> = {
  'compare.real': {
    source: [
      "Each build's `file` table: relative path, [[sno|SNO]], group, size and an xxh3-128 hash of the file's bytes. The pairing is stored in `compare/<a>__<b>.sqlite`, one `change` row per file that differs.",
      'The field pass (Diff fields) reads both export files, from the folder or the [[snapshot]], and stores diff rows in `fdiff` (paths in `fpath`) plus `n_total`, `n_noise` and `verdict` on the `change` row.',
      "The Text section compares StringList rows from each index's `label` table, label by label.",
    ],
    links: [
      'Files are paired by relative path, compared byte for byte, so letter case counts. Same path and hash: identical, not stored. Same path, other hash: modified.',
      'The diff walks objects key by key; a row path looks like `.arQuestPhases[].dwUID`.',
      'Arrays are multisets: each element gets a canonical hash and equal elements cancel wherever they sit. The leftovers on each side are paired by position and walked further.',
      'A reference in a row shows as `Group/Name` (SNO) or the row name (GBID).',
    ],
    rules: [
      'Real change: at least one row matches no [[noise]] rule. The count covers every row, also those past the 1,000 kept.',
      'Integers must match exactly. Other numbers are equal within a relative 1e-5, and `1` equals `1.0`.',
      'Ignored keys such as `__typeHash__` and `dwType` are skipped everywhere.',
      'Renamed files whose content changed are diffed too and can be listed here.',
      'Art and audio groups (`graph::ART_GROUPS` plus `EffectGroup`, `Sound`, `SoundTable`, `wWiseSoundBank`) are diffed but hidden unless you switch them on or pick the group.',
      'Groups sort by count. Files sort by group, then name, ignoring case.',
    ],
    limits: [
      'Real only means no noise rule explains a row. Nothing checks what the change does in game.',
      'Leftover array elements are paired by order, not by a key, so when several elements change, a row can pair two unrelated elements.',
      'Only the first 1,000 rows per file are kept, and values are cut at 160 characters.',
      "A file that can't be read or parsed gets an error and no verdict.",
    ],
  },

  'compare.patterns': {
    source: [
      'Files whose `change` verdict is real (art and audio only when switched on) and their stored `fdiff` rows that no noise rule matched.',
      'Global marker cards read `global_markers.glo.json` (`ptContent[0].arGlobalMarkerActors`) from both builds each time; nothing is stored.',
      'Show noise rules reads the `fdiff` rows that carry a rule name, from files of any verdict.',
    ],
    links: [
      'Signature: the first 5 real rows in diff order, skipping paths that end in `__raw__`, `__targetFileName__` or `hImageHandle`. Each row is `kind tail: old>new` (tail = the last two path segments, old cut to 45 characters, new to 70), then `; +N` for the rest.',
      'Files of one group with the same signature share a card. Group by changed fields only drops the values.',
      'Changed [[globalmarker|global markers]] (paired as on Markers) are grouped by the set of fields that changed, then split by one field’s values whenever some values repeat.',
    ],
    rules: [
      'Cards sort by file count, and so do groups. A file whose only real rows are skipped paths is left out.',
      'Values that differ inside a marker card show as one value, a shared prefix of 4+ characters plus `*`, or `N values`.',
      "Odd one out: the newer build's markers (new ones left out) form sibling sets by `snoActor`, marker-set family (text in the set name's last parentheses), `gbidDungeonArchetype` or identical change.",
      'A set needs 3+ members. When at least 2 and at least 60 % of them, but not all, changed a field, each member that didn’t is flagged. Per marker and field the highest share wins.',
      'The noise panel has one entry per rule and path tail: files, files that are format only, the 3 most common value changes and up to 12 sample files.',
    ],
    limits: [
      'Two files with the same edit but an extra change earlier in the file get different signatures.',
      'Signatures and noise counts come from the 1,000 stored rows per file, so counts for longer diffs are lower bounds.',
      'An odd one out is inferred from its siblings. The missing change may be intended.',
    ],
  },

  'compare.markers': {
    source: [
      'Marker sets: `change` rows of group `MarkerSet` that are modified, or renamed with different content. The Diff fields job compares them after the field diff and stores one JSON result per set in `mdiff`.',
      'Global markers: `global_markers.glo.json` from both builds, read on demand and not stored.',
    ],
    links: [
      'A marker in `tMarkerSet` is named `Group:Name` from `snoname`, or `typeN` from `eType` when it has no file. Its position is `transform.wp`.',
      'Pass 1 pairs markers with the same name and position on a 0.5 grid. Pass 2 pairs the leftovers by name alone and counts them as moved. Both take pairs in file order.',
      'Unpaired markers are added or removed, listed by name with positions rounded to 0.1.',
      'Global markers are keyed by `snoMarkerSet` name plus `dwMarkerPathID`. Entries sharing a key are paired in order.',
    ],
    rules: [
      'Paired markers compare objects by key and arrays by index, numbers within a relative 1e-4. `nID`, `dwHash`, `transform`, `ptMarkerLinks`, `arLines`, `nMarkerIndex` and type bookkeeping are skipped, so renumbered IDs don’t count.',
      "The set's own fields (all but `tMarkerSet`, `unk_2bbd1d`, `ptChunks`) are compared the same way; [[layer]] conditions show there.",
      'Gameplay view: adds and removes of `Actor:` and `MarkerSet:` only; no `Light`, `FogVolume`, `Particle` or `EffectGroup` markers; rows under `.tPrefabData.`, `vecScale` and baked mesh fields such as `tInstanceData` hidden; set fields `arPrefabDataInfo`, `__payloadOverride__`, `dwMarkerSetFlags` and `ptMergedMsgTriggeredEvents` hidden.',
      'A global marker changed when its JSON differs. It lists actor, world, `snoCampaignEnableCondition`, from `ptData[0]` `snoSpecifiedWorld`, `gbidDungeonArchetype`, `snoPhasingVisibilityCondition`, `snoGizmoCondition`, `snoPortalDestObjectiveQuest`, `dwWorldFeatureFlags`, `fHiddenMapIcon`, and position (0.1). Anything else shows as other fields.',
    ],
    limits: [
      'The gameplay filter is a fixed list inferred from one patch, not game logic.',
      'A marker whose `snoname` changed counts as removed plus added, even in place. Same-named markers are paired by order, so moves can be mismatched.',
      'A comparison stops after about 40 rows, keeps 8 per marker and cuts values at 300 characters. The noise rules don’t apply here.',
    ],
  },

  'compare.reports': {
    source: [
      'Watch lists: name plus regular expression, kept in `watch-lists.json` in the app data folder.',
      "Reports read the compare `change` table and both builds' indexes: `file` (with `in_deg`), `sno_ref`, `toc` and `strlist`.",
    ],
    links: [
      'Files are matched across builds by SNO (`sno_a`, `sno_b`).',
      "Watch: the pattern (case ignored) is matched against internal file names in the newer index. Each match is looked up in `change` by SNO: no row means identical; otherwise added, renamed, or modified sorted by verdict (no verdict = not diffed yet). Removed: matches in the older index whose change is removed.",
      "String lists can fold under the file that owns them, through `strlist`.",
    ],
    rules: [
      'New files nothing references: added, with `in_deg` 0 in the newer build.',
      'Old files newly referenced: the SNO is in both indexes, `in_deg` 0 before and above 0 now.',
      'References changed: modified or renamed pairs that aren’t byte-identical whose distinct `sno_ref` targets differ; up to 40 targets per side.',
      "New dangling references: source and target SNO pairs whose status isn't ok and whose target isn't a file of that build, present now but not before; grouped by target, 20 referrers listed.",
      "Unlocked / Newly encrypted: marked encrypted in one build's `toc`, exported only in the other; the key name comes from `toc.key_id`.",
      'Art and audio groups are left out unless switched on. Each list shows at most 2,000 entries; the counts cover all.',
    ],
    limits: [
      '`in_deg` counts files with `DT_SNO`/`DT_SNO_NAME` references only. A file reached only by GBID, by type or from code looks [[orphan|unreferenced]].',
      'Watch buckets use the field verdicts. Until Diff fields has run, modified files sit under not diffed yet.',
      'Watch patterns see internal names, not in-game names.',
    ],
  },

  'compare.builds': {
    source: [
      'One compare summary per ticked build (up to 4), each paired with the older build in its own `compare/<a>__<b>.sqlite`.',
      'Counts come from `grp_count` (file statuses per group) and from `change` grouped by diff state and verdict.',
    ],
    links: [
      'Every column shares the older build. Rows are joined on group name.',
      "A cell opens that pair's Real changes view, filtered to the group.",
    ],
    rules: [
      'A cell shows real changes plus files not diffed yet or failed, then added, then removed. `≤` means some files aren’t diffed yet, so the first number is an upper bound.',
      'Renamed files count in the tooltip and the row order only.',
      'Rows sort by their total across columns, then by name. Art and audio groups are hidden unless switched on.',
      'Each column follows the pair rules: path pairing, renames by SNO, verdicts from that pair’s own field diff.',
    ],
    limits: [
      'Columns are never compared with each other. The same file can change differently in two columns.',
      "Opening a column runs that pair's file pass if needed; Diff N files starts its field diff.",
    ],
  },

  'compare.added': {
    source: [
      "`change` rows with status added: a relative path that exists only in the newer build's `file` table, with SNO, group, name and size from that index.",
    ],
    links: [
      'Paths are compared byte for byte, so letter case counts.',
      'A leftover path becomes a rename instead when its SNO is the only leftover with that SNO on both sides.',
      'Open in shows the file by SNO in the newer build.',
    ],
    rules: [
      'Added files have no field diff.',
      'When two or more leftovers share an SNO on either side, none of them counts as a rename; each is listed as added or removed.',
      'Art and audio groups are hidden unless switched on. The filter is a case-insensitive substring of the file name.',
    ],
    limits: [
      'A file that moved and also got a new SNO shows as added here and removed in the older build.',
      'Nothing links an added file to content that moved out of another file.',
      'Being added says nothing about use: Reports → New files nothing references checks `in_deg`.',
    ],
  },

  'compare.removed': {
    source: [
      "`change` rows with status removed: a relative path that exists only in the older build's `file` table, with SNO, group, name and size from that index.",
    ],
    links: [
      'Paths are compared byte for byte, so letter case counts.',
      'A leftover path becomes a rename instead when its SNO is the only leftover with that SNO on both sides.',
      'Open in shows the file by SNO in the older build.',
    ],
    rules: [
      'Removed files have no field diff.',
      'When two or more leftovers share an SNO on either side, none of them counts as a rename; each is listed as added or removed.',
      'Art and audio groups are hidden unless switched on. The filter is a case-insensitive substring of the file name.',
    ],
    limits: [
      'A file that moved and also got a new SNO shows as removed here and added in the newer build.',
      'Removed from the export is not proof of removal from the game: a group the newer export left out also shows as removed.',
      'Newer files that still [[reference]] its SNO now point at nothing: Reports → New dangling references lists them.',
    ],
  },

  'compare.renamed': {
    source: [
      '`change` rows with status renamed: both relative paths, both SNOs (equal), sizes and hashes, plus flags.',
    ],
    links: [
      'After path pairing, a removed path and an added path are joined when they share an SNO that no other leftover has on either side.',
      'The group and name shown come from the newer build.',
    ],
    rules: [
      'Case only: the two paths are equal once lowercased.',
      'Same content: the two hashes are equal. No field diff runs, and the file counts in no verdict.',
      'Otherwise the pair is diffed like a modified file, and its verdict also counts under Real changes or Format only. This list shows every rename, whatever its verdict.',
      'Same path with a different SNO is not a rename: it stays modified and shows the old SNO.',
    ],
    limits: [
      'A rename that also changed the SNO is not detected; it shows as removed plus added.',
      'Duplicate SNOs among the leftovers block the match.',
    ],
  },

  'compare.noise': {
    source: [
      '`change` rows with verdict noise (Format only) or same (Same content). Each `fdiff` row stores the name of the rule it matched.',
      "Rules: the built-ins in `fielddiff.rs` plus your changes in `noise-rules.json` (Settings → Compare noise rules).",
    ],
    links: [
      'The rule set has a key: `2` for the built-ins, `2-<xxh3>` once changed. It is stored as `rules_version`; when it differs, all field diffs are dropped and redone on the next run.',
      'Value rules are checked first, then path rules; the first match names the row.',
    ],
    rules: [
      'Format only: at least one row, and every row matches a rule. Same content: no row at all, so only ignored keys, number form (`1` vs `1.0`, floats within 1e-5), key order or array order differ.',
      'Built-in ignored keys, skipped everywhere: `__typeHash__`, `dwType`, seven hair-clipping fields and `unk_e94181e`.',
      'Path rules (literal; `^` anchors the start, `$` the end): `.compiled$`, `^.unk_2bbd1d.`, `.arLines[]`, `^.ptChunks[]`, `.tMarkerSet[].nID$`, `^.aabb`, `^.wsBounds`, `.arUniqueSubObjectNameInfoPerAppearance`, `^.arMaxLegendaryRanks[]$`, `.dwHash$`.',
      'Value rules: `dwContentLicenseRequirements` became a hex string equal to the old value shifted left by 5; `eAttribute` grew by exactly 1; `snoStaggerPower` pointing at a `Generic` file became null.',
    ],
    limits: [
      'Rules match paths and values, not meaning: any `eAttribute` +1 or any row under a noise path is noise, even if the designers meant it.',
      'Ignored keys never appear as rows, not even with Show noise.',
    ],
  },

  'compare.pending': {
    source: [
      '`change` rows in diff state pending: modified files, and renames with different content, that have no field diff yet.',
    ],
    links: [
      'Diff fields starts one background job per pair: the field diff, then the marker comparison of modified marker sets.',
      'Opening a pending file diffs it at once and stores the result.',
    ],
    rules: [
      'Largest pairs first, one thread per logical CPU, with at most 768 MB of file bytes in flight (a bigger pair runs alone).',
      'Results commit every 1.5 s. Stop keeps what is done; the next run continues from there.',
      'Diffs return to pending when the noise rules change. After a re-index the file pass runs again: pairs whose paths and hashes are unchanged keep their diffs, the rest are pending.',
      'The count includes art and audio; the list hides them unless switched on.',
    ],
    limits: [
      'Until the job ends, Real changes and Format only are incomplete, and pending files are missing from Patterns and Markers; watch lists file them under not diffed yet.',
      "A file that can't be read or parsed is marked error, not pending. It shows only under All and stays until the rules or the file change.",
    ],
  },

  'compare.all': {
    source: [
      'Every `change` row of the pair: modified, added, removed and renamed. Identical files are only counted, in `grp_count`, for the Identical tile.',
    ],
    links: [
      'Files pair by relative path; leftovers with a unique shared SNO become renames.',
      'Same path with another SNO stays modified and shows the old SNO.',
    ],
    rules: [
      'Status comes from the file pass (path and xxh3-128 hash); verdict from the field pass.',
      'A modified or renamed row shows real and [[noise]] counts: `n_total` − `n_noise`, and `n_noise`.',
      'The count is added + removed + renamed + modified. Rows sort by group, then name, ignoring case, 200 per page.',
      'Art and audio groups are hidden unless switched on or picked.',
    ],
    limits: [
      'The compare database keeps nothing about identical files beyond the count, and diff rows only for modified files and renames with changed content.',
      "Results are tied to both builds' `indexed_at`; re-indexing either build reruns the file pass.",
    ],
  },
};
