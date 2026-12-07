# Tips for dataminers

How Horadric Codex reads the export, for people who already know d4data's JSON: keys, references, hashes,
placements, noise rules and map coordinates. For one screen at a time, open the **?** panel and pick its **Technical**
tab.

## Keys

Anywhere a file is asked for, an SNO ID, `Group/Name` or a bare internal name works.

## References

References are detected only from d4data's type markers (`DT_SNO`, `DT_SNO_NAME`, `DT_GBID`, `MarkerHandle`), never
guessed from numbers. File-level edges are checked against d4data's own `outgoingSnoReferences.json` after every
index, and the result is in the build's log.

**Reference status.** A target that can't be shown is labelled:

- **encrypted** (listed in `EncryptedSNOs.dat`);
- **replaced**;
- **not exported** (the game's table of contents, `CoreTOC.dat`, names it, but the export has no file for it, for
  example because its group wasn't exported);
- **missing** (no file and no name in the table of contents).

Encrypted content can't be read, and the app says so instead of guessing.

## GBIDs and label hashes

GBIDs and label hashes are resolved with the game's ×33 name hash, so a GameBalance row or StringList label can be
found from its name and vice versa. When a label hash appears in more than one StringList, the app shows the most
likely list and how many others use the same label.

## Placements

World positions are composed from scene chunks, prefab marker sets and marker transforms.

- Zone marker sets that a Subzone lists are already in world coordinates.
- Global markers carry their own world transform and conditions.

## Noise rules

Noise rules in [Compare](compare.md) cover things like `__typeHash__`, renumbered marker `nID`s, rebaked bounds and
the 3.3.0 `eAttribute` shift. A file's diff has a switch to show the rows they filtered out.

In **Settings → Compare noise rules** you can turn any of them off and add ignored keys and field-path rules of your
own. Your changes are kept in the app data folder, and compares redo their field diffs the next time they run.

## Map coordinates

Map coordinates are the game's world coordinates, the same ones placements and global markers show. A tile is 96
units on a side. The 2D map is turned 45° like the in-game map; turn off **Game orientation (45°)** (or change
**Settings → Map → 2D orientation**) to see the raw axes.

## Inferred names are opinions

Every inferred enum name carries a confidence (see
[About the names in these views](search-and-files.md#about-the-names-in-these-views)). When the meaning matters,
check **Show fields** or the Raw tab.
