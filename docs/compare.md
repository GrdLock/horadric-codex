# Compare two builds

**Compare** shows what changed between two indexed builds: files added, removed, renamed and modified, and for each
modified file whether anything changed beyond formatting noise. This page covers the verdicts, Patterns, Markers,
Reports and comparing several builds at once.

## Start a comparison

With two builds indexed, open **Compare** and pick the older and the newer build.

1. Pairing the files takes a few seconds. Files are matched by path, and renames are recognised by their SNO ID.
2. Then every modified file is compared field by field in the background, which takes about a minute for a typical
   patch.

Results are saved, so reopening a comparison is instant. Home also shows what changed in the selected build since
another one.

## Verdicts

Each modified file gets a verdict:

- **Real change**: at least one change that isn't formatting noise.
- **Format only**: every change is a known kind of noise, such as renumbered marker IDs or rebaked data.
- **Same content**: only ignored bookkeeping fields differ.

Filter by group, kind of change or file name, and open a file to see a side-by-side diff of its fields and its text
(word by word). Art and audio groups are hidden by default. Turn on **Include art and audio groups** to see them.

What counts as noise is covered in [Tips for dataminers](dataminer-notes.md#noise-rules).

## Patterns

**Patterns** groups the files with real changes by their first five changes, so files edited the same way sit
together ("40 files: changed `eRefundCostCurrencyType` 0 → 98, …").

- Turn on **Group by changed fields only** to ignore the values and group files that changed the same fields in
  different ways.
- Global markers changed between the builds are grouped the same way, by the fields that changed.
- Above them, **Odd one out** cards name a marker that didn't get a change most of its siblings got (same actor,
  marker-set family, dungeon type or change), such as one portal of nine that wasn't given the new visibility
  condition.
- Turn on **Show noise rules** to see what the classifier folded away: one entry per rule and field, with how many
  files it touched, the most common values and sample files. A game-wide change hidden as format-only noise can be
  checked by eye this way.

## Markers

**Markers** lists:

- every global marker (entrances, waypoints, hidden caches) that was added, removed or changed, with a map button for
  each;
- every modified marker set whose markers changed: objects placed or removed, markers moved, and changes to the
  conditions that switch a layer on.

Markers are matched by what they place and where, so renumbered marker IDs don't count. By default it shows gameplay
changes only; turn on **Show lights, decals, effects and baked data** for everything.

Opening a marker set shows the same marker summary above its field diff. The marker comparison runs right after the
field diff and takes well under a minute.

## Reports

**Reports** holds your watch lists and six reference reports.

**Watch lists.** A watch list is a name and a pattern (a regular expression matched against file names, ignoring
case, such as `^S1[0-9]_|secret`). Picking one sorts the matching files into new, real changes, renamed, not diffed
yet and removed. Create, edit and delete lists right there; they are kept in `watch-lists.json` in the app data
folder, never in the export.

**Reference reports.** Each takes a few seconds:

| Report | Lists |
|---|---|
| **New files nothing references** | New files that nothing references |
| **Old files newly referenced** | Old files that nothing referenced before and something references now |
| **References changed** | Files whose references changed (targets added and removed) |
| **New dangling references** | References that newly point at a file the newer build doesn't export (missing, not exported, encrypted or replaced) |
| **Unlocked** | Files that were encrypted in the older build and are readable now, with the key name where the export gives one |
| **Newly encrypted** | Files that were readable in the older build and are encrypted now, with the key name where the export gives one |

Click a file to see its diff, or to open it when it's the same in both builds.

## Across builds

**Across builds** compares several builds with the older build at once (up to four, such as the live build, the
PTR and a release candidate), one column each, with the changed groups as rows. Each cell shows the files with real
changes and the files added and removed; click it to open that pair's changes for the group.

## Area history

**Area history** follows one place through every indexed build, oldest first (snapshots included):

- a marker set: its **History** tab starts with it;
- a scene with all its layer sets (listed by the scene or named "<scene> (<layer>)"): also on its **History** tab;
- a box of a world: **History of this area** in the Map's side panel uses the area on screen.

Each build shows how many markers the place holds and the most common kinds. Each step between two builds says
"No change" or what happened: markers added or removed (with their nID), moved, or with changed fields, and sets
that appeared or went. Marker sets are compared like [Markers](#markers); a box compares the placed actors and
prefabs inside it by name and position.
