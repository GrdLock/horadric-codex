<p align="center">
  <img src="assets/logo/logo.webp" width="240" alt="Horadric Codex logo">
</p>

<h1 align="center">Horadric Codex</h1>

<p align="center">
  A fast, read-only Windows 11 app for exploring Diablo IV game data exported to JSON by the open-source
  <a href="https://github.com/DiabloTools/d4data">d4data</a> project.
</p>

> **Fan-made tool.** Not affiliated with, endorsed or sponsored by Blizzard Entertainment.
> Diablo, Diablo IV and the Diablo IV logo (shown in the app's startup and loading animations) are trademarks of
> Blizzard Entertainment, Inc. **This repository contains no game data**:
> the app reads the JSON files on your own machine and never bundles or uploads them.

Diablo IV's data is spread over almost 900,000 files that point at each other by number. A quest names a
condition, the condition names a world tier and another quest, the world is reached through a portal placed in a
marker set somewhere else. Horadric Codex indexes an export once and then lets you search it, follow those links
in both directions, read quest and condition logic in plain English, and see exactly what changed between two
patches.

It's meant for anyone curious about how the game is put together. If you've never looked at game data before,
the [Getting started](#getting-started) section walks you through it. If you have, skip to
[Tips for dataminers](#tips-for-dataminers).

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="assets/screenshots/home.png" alt="Home page with two indexed builds and the changes between them"></td>
    <td width="50%"><img src="assets/screenshots/how-do-i-get-in.png" alt="How do I get in? tab of a World"></td>
  </tr>
  <tr>
    <td><b>Home</b>: your indexed builds, what changed between them group by group, and the files you opened
      recently.</td>
    <td><b>How do I get in?</b>: for any world, the portals that lead there, where they stand, the conditions that
      enable and show them, and the quests that name it.</td>
  </tr>
  <tr>
    <td><img src="assets/screenshots/graph.png" alt="Reference graph around an item"></td>
    <td><img src="assets/screenshots/map-3d.webp" alt="3D map of a town area"></td>
  </tr>
  <tr>
    <td><b>Graph</b>: the files a file references and the ones that reference it, grown outward a level at a
      time.</td>
    <td><b>Map</b>: a 3D view of any area built from your own install, with each tile layer and zone marker set as
      a toggle and click-to-identify on every object.</td>
  </tr>
</table>

The screenshots show the app reading a local export; the repository itself holds no game data files.

## What you can do with it

- **Get the data without leaving the app**: download d4data's latest export, or build the same JSON from your own
  install for a patch d4data hasn't published yet.
- **Search everything from one box**: internal file names, in-game display names, text, SNO IDs, GBIDs,
  label hashes and raw numbers.
- **Open any file** as a readable tree in which every reference is a clickable link, and see what references it in
  return, grouped by type and by the field that holds the reference.
- **Explore a reference graph** that grows outward from a file, filtered by depth, direction and group, and find
  the shortest chain of references between any two files.
- **Ask your AI assistant**: `hcodex mcp` lets Claude, ChatGPT, Gemini, Grok, Copilot and other assistants that
  support MCP query your indexes with the same tools.
- **Read logic in plain English**:
  - conditions as a tree of tests ("Player's world tier ≥ Torment X");
  - quests as a flow chart of phases with what each one waits for;
  - worlds with a "How do I get in?" view that lists the portals leading there and the conditions that gate them.
- **Compare two builds**: added, removed, renamed and modified files, and for each modified file whether anything
  changed beyond formatting noise, down to the field and the word. Files changed the same way are grouped into
  patterns, so one edit made to 40 files reads as one entry. Marker sets are also compared marker by marker
  (what was placed, removed or moved), and every entrance in the global markers is checked.
- **Compare several builds at once**: each one against the same older build, group by group.
- **Keep a build after its folder is gone**: a compressed copy in the app data folder keeps it readable,
  comparable and re-indexable when the export is deleted or replaced by a newer one.
- **Follow clues across a whole build**: the files whose ids sit next to one (made around the same time), every
  file holding a given number and the field that holds it, references that lead nowhere, and files nothing
  references.
- **See where things are placed**: the marker sets and global markers that put an actor in the world, with world
  coordinates and the conditions that switch them on.
- **Look at the map in 2D or 3D**: every tile, marker and placed object of a world or a dungeon room, including
  places players can't reach and content that was never switched on. Click anything to open its files.
- **View textures**: any texture at any mip, one channel at a time, with its atlas frames outlined; items and other
  files show their icon in their header.
- **Write up what you find**: notebooks collect notes, file cards, JSON snippets, diffs, logic and pictures of graphs,
  maps and textures, and turn them into Markdown you can paste anywhere, a .md file with its pictures, or a series of
  posts that each fit a length limit.

## Why it reads JSON exports instead of the game files

The game keeps its data in Blizzard's CASC archives: about 200 compressed files of 1 GB each, partly
encrypted, holding records in binary formats that change with every patch. Reading them means locating each
record, decompressing it and decoding it with the format definitions for that exact build. d4data already does
that work and keeps up with every patch, and its output is plain JSON with readable field names.

Horadric Codex is built for questions that touch the whole data set at once. Who references this file? Which
files contain this number? What changed across 46,000 modified files between two patches? Each of those means
looking at every one of the ~880,000 records. Decoding them from the archives for every question would be far too
slow. Instead, d4data decodes them once, Horadric Codex indexes the JSON once into a local database, and from
then on most questions take milliseconds.

Working from exports has other benefits too:

- **Several builds side by side.** Your game install only holds the current patch. An export folder keeps a patch
  around, so you can compare 3.2.4 with 3.3.0 long after you've updated, or look at a PTR build next to live.
- **No game needed.** Everything except the map's backdrops, scenery and 3D view works without Diablo IV
  installed. For those, the map reads your install's files on disk, read-only; the game and Battle.net don't need
  to be running.
- **The same names everyone else uses.** File and field names are d4data's, so what you find lines up with what
  other dataminers and tools refer to.

## Getting started

### What you need

- Windows 11.
- A d4data JSON export. A full export is about 20 GB.
- About 1.5 GB of free space per build you index (more with decimal numbers), on the drive that holds your user
  profile.

### 1. Get the data

The d4data project publishes exports of the current patch in its GitHub repository. Both ways of getting one need
[Git for Windows](https://git-scm.com/download/win).

**In the app:** on Home, choose **Get d4data…**, pick a new or empty folder and confirm. The app downloads only the
latest version (about 0.7 GB, no history; about 21 GB on disk), shows the progress, and offers to add its `json`
folder as a build when it's done. Later, **Update d4data…** in that build's **⋯** menu fetches only the newest
version. It offers to keep a compressed copy of the build first (see **Keep a compressed copy…** below), so the old
version stays readable and comparable, and it stops if any file in the clone was edited.

**Yourself:**

```powershell
git clone --depth 1 https://github.com/DiabloTools/d4data.git
```

This downloads only the latest version into a `d4data` folder. To update later, run `git pull` in that folder (the
app's **Update d4data…** only changes clones the app made itself).

Either way, the `json` folder inside (with `base`, `enUS_Text` and `enUS_Speech` in it) is what Horadric Codex
reads.

**From your own install** (for a patch d4data hasn't published yet, or a PTR): on Home, choose **Build from your
install…**. The app first shows a short disclaimer that you have to accept: decoding your own game files sits in a
legal gray area, all game data is Blizzard's property (with a link to
[Blizzard's End User License Agreement](https://www.blizzard.com/legal/2c72a35c-bf1b-4ae6-99ec-80624e1b429c)), and
d4data is the recommended route. It's shown again whenever its wording changes. Then pick the install, a d4data folder
whose `definitions.json` and `attributeList.json` match the install's patch (the app warns when they don't), and a new
or empty output folder. Keep Diablo IV closed while it runs; the app won't start while the game is running. The app
reads the install's files the same read-only way the map does and decodes them like d4data's `parse.js`. Encrypted
files are skipped, never decrypted. A full run writes the same ~878,000 files as d4data in about 13 minutes (much of
that is antivirus scanning of the new files), and then offers to add the `json` folder as a build.

Want to compare patches? Keep a copy of the `json` folder before you update, for example `json_3.2.4`. Each copy
can be indexed as its own build.

### 2. Install the app

Download the latest `…_x64-setup.exe` from the [Releases](https://github.com/GrdLock/horadric-codex/releases) page
and run it. It installs for your Windows account only (no administrator rights needed), adds a Start menu shortcut,
and puts `hcodex.exe` (the [command-line tool](#command-line-tool)) next to the app. If no release is listed yet,
see [Build it yourself](#build-it-yourself).

Prefer not to install? Download `HoradricCodex-…-portable-x64.zip` instead, unzip it anywhere and run
`Horadric Codex.exe`. It keeps its data in the same place as the installed app (see
[Privacy and safety](#privacy-and-safety)).

The installer isn't code-signed, so Windows SmartScreen may say "Windows protected your PC". Choose **More info**,
then **Run anyway**.

**Updating.** When a newer version is out, **Update available** appears above **Settings**. In the installed app
it offers **Download**, then **Install and restart**: the installer is checked against the release's signature
before it runs, and it replaces the installed version in place. Your builds, indexes and settings are kept, since
they live in the app data folder. For the portable zip (or a release without a signed installer) it opens the
release page; unzip the new zip over the old folder. The check can be turned off in **Settings → Updates**.

### 3. Index a build

1. On **Home**, choose **Add build…**, then **Choose folder…** and pick the `json` folder. For a d4data clone or a
   **Build from your install** output you can also pick the folder above it. A renamed copy such as `json_3.2.4`
   has to be picked itself.
2. The dialog shows what it found: the game version, the sections and the helper files. Give the build a name you'll
   recognise, such as "3.3.0 live" or "3.3.0 PTR".
3. Start indexing. The first index of a full export takes around 10 minutes. Much of that time is Windows Defender
   scanning each file as it's opened. A progress bar and a live log show what's happening, and you can keep using
   the app.

You can cancel at any time and resume later. When the export updates, add the same folder again: only files whose
size or date changed are read again, so it's much faster.

The option **Index decimal numbers so they can be searched** makes the index larger. Turn it on if you want to
find files by values like `0.35`.

**Keep a compressed copy…** in a build's **⋯** menu packs every file of the build into the app data folder, in
about 4 % of the space (a 20 GB build takes under 1 GB). Use it before deleting an export or updating a d4data clone
in place: the build stays readable, comparable and re-indexable from the copy, and its card says **Reading from
snapshot** once the folder is gone. Reading the files once takes about as long as the first index. You can stop and
resume it, the copy follows the index when you update the build, and **Remove snapshot…** deletes it.

### 4. Find something

Pick your build in the switcher at the top, then type in the search box (Ctrl+K jumps there). You can type:

- part of a file name: `Lantern`, `QST_`, `Bounty`
- an in-game name or a phrase from item, quest or dialogue text
- an SNO ID (the number every game file has) or a `Group/Name` such as `Quest/QST_Example`
- a number that appears in a file

Results are grouped by kind (Files, Display names, Text, GBIDs & hashes, Numbers), and the chips at the top filter
them. Move with the arrow keys or J/K and press Enter to open one.

### 5. Read a file

Opening a file shows its group, SNO ID and display name, and a set of tabs:

| Tab | What it shows |
|---|---|
| **Fields** | The file as a tree. References to other files are chips you can click. A chip also tells you when its target is encrypted, replaced, not exported or missing. |
| **References** | Everything this file points at. |
| **Referenced by** | Everything that points at this file, grouped by group and by the field that holds the reference. |
| **Strings** | The file's text (names, descriptions, dialogue) with the game's colour and icon markup rendered. |
| **Logic** | Plain-English logic, when the file has any (see below). |
| **Placements** | Where it's placed in the world: marker sets, global markers, world coordinates and conditions. |
| **Raw** | The JSON exactly as exported. |
| **Graph** | A reference graph starting from this file. |

The Logic tab appears only on files that have logic. Alt+← and Alt+→ (or the mouse side buttons) go back and
forward, and **P** pins the file to Home.

### 6. Read logic in plain English

The Logic tab changes with the kind of file:

- **Conditions** read as a tree: "All of", "Any of", "None of", each test in words. A condition that uses another
  condition can be expanded in place. **Show fields** reveals the raw values behind each line.
- **Quests** show a **Quest flow**: a diagram of the phases and the links between them, then a card per phase with
  its journal text, the events it waits for (with counts, filters and conditions) and the phase it leads to. Click a
  phase in the diagram to jump to its card.
- **Worlds** answer **How do I get in?**: the portals that lead into the world, where they stand, what makes
  them visible or usable, and where you arrive. It also lists other markers, quests and conditions that mention the
  world.
- **Other files** that contain conditions (items, actors, and so on) list them under **Conditions**.

**About the names in these views.** The export stores many settings as plain numbers. Some of their meanings come
from d4data's enum files. The rest the app infers from how the data uses them. Guesses are marked with an orange
**?**. If you know better, rename a value in **Settings → Enum names**. Your names take priority and apply
everywhere. A number with no known name stays a number, so nothing is hidden.

### 7. Explore the graph

**Graph** (or the Graph tab of any file) draws a file and its neighbours. Set the depth, the direction
(References, Referenced by or Both ways), which groups to include and how many nodes to allow. **Hide art** drops
textures, materials and similar files that mostly add clutter. Double-click a node to expand or collapse it, and
click one to see its details. Drag a node to pin it where you want it; **Lay out again** leaves pinned nodes alone.

- **Find in this graph** (side panel) jumps to a node by name or SNO id.
- **Find a path** looks for the shortest chain of references from the selected file (or the starting one) to any
  other file, even one that isn't on the graph yet, and draws it with the field that holds each link. **Another path**
  looks for a different chain.
- Save the view as a PNG or SVG, or copy it. **Save layout** keeps the positions, pins and expanded nodes for that
  file; they come back the next time you open its graph with the same settings.

### 8. Compare two builds

With two builds indexed, open **Compare** and pick the older and the newer build. Pairing the files takes a few
seconds. Files are matched by path, and renames are recognised by their SNO ID. Then every modified file is
compared field by field in the background, which takes about a minute for a typical patch. Each modified file gets
a verdict:

- **Real change**: at least one change that isn't formatting noise.
- **Format only**: every change is a known kind of noise, such as renumbered marker IDs or rebaked data.
- **Same content**: only ignored bookkeeping fields differ.

Filter by group, kind of change or file name, and open a file to see a side-by-side diff of its fields and its text
(word by word). Art and audio groups are hidden by default. Turn on **Include art and audio groups** to see them.

**Patterns** groups the files with real changes by their first five changes, so files edited the same way sit
together ("40 files: changed `eRefundCostCurrencyType` 0 → 98, …"). Turn on **Group by changed fields only** to
ignore the values and group files that changed the same fields in different ways. Global markers changed between
the builds are grouped the same way, by the fields that changed. Above them, **Odd one out** cards name a marker that
didn't get a change most of its siblings got (same actor, marker-set family, dungeon type or change), such as one
portal of nine that wasn't given the new visibility condition. Turn on **Show noise rules** to see what the
classifier folded away: one entry per rule and field, with how many files it touched, the most common values and
sample files, so a game-wide change hidden as format-only noise can be checked by eye.

**Markers** lists every global marker (entrances, waypoints, hidden caches) that was added, removed or changed,
with a map button for each, and every modified marker set whose markers changed: objects placed or removed,
markers moved, and changes to the conditions that switch a layer on. Markers are matched by what they place and
where, so renumbered marker IDs don't count. By default it shows gameplay changes only; turn on **Show lights,
decals, effects and baked data** for everything. Opening a marker set shows the same marker summary above its
field diff. The marker comparison runs right after the field diff and takes well under a minute.

**Reports** holds your watch lists and six reference reports. A watch list is a name and a pattern (a regular
expression matched against file names, ignoring case, such as `^S1[0-9]_|secret`). Picking one sorts the matching
files into new, real changes, renamed, not diffed yet and removed. Create, edit and delete lists right there; they
are kept in `watch-lists.json` in the app data folder, never in the export. The reference reports list new files
that nothing references, old files that nothing referenced before and something references now, files whose
references changed (targets added and removed), and references that newly point at a file the newer build doesn't
export (missing, not exported, encrypted or replaced). **Unlocked** lists files that were encrypted in the older
build and are readable now, and **Newly encrypted** the reverse, each with its key name where the export gives one.
Each takes a few seconds. Click a file to see its diff, or to
open it when it's the same in both builds.
**Across builds** compares several builds with the older build at once (up to four, such as the live build, the
PTR and a release candidate), one column each, with the changed groups as rows. Each cell shows the files with real
changes and the files added and removed; click it to open that pair's changes for the group.

Results are saved, so reopening a comparison is instant. Home also shows what changed in the selected build since
another one.

### 9. Play detective

**Detective** works on the build selected at the top left and has six tools:

- **Nearby IDs** lists the SNO ids on either side of one, exported or not. The export has no dates, but files made
  in the same batch get neighbouring ids, so this is the best clue to what was made together. Pick a group to see
  only its ids, and an older build to mark the ids it doesn't know as **New**. The button next to **Open in Graph** on
  a file's page opens this tool on that file.
- **Values** finds every file holding a number and shows the fields that hold it, with array positions
  (`.arCosts[2].nValue`). Integers match exactly; decimals match at six significant digits.
- **Triggers** lists every quest callback by the event it waits for (server message, interact, pick up, equip,
  phase started, and the rest), with its parameter (the message, actor, item or marker it filters on), its quest,
  phase and condition. Filter by parameter (`EVENT_WORLD_SECRET_KILL`) or quest, pick event types, and pick an older
  build to list only the callbacks that are new or changed since then. Event names are inferred.
- **Dangling references** lists the files this build references but doesn't export, most referenced first, by
  status (missing, encrypted, replaced, not exported) and by group, with the files that point at each one. Type
  in the filter box to narrow it to an SNO id or part of a name, and click a target to open its page.
- **Unreferenced files** lists the files nothing references. StringLists that belong to an entity, GameBalance tables
  used through GBIDs and the "Axe Bad Data" placeholders don't count. Groups that are 90% or more unreferenced
  (the game seems to load them by type) are left out unless you include them.
- **Map coverage** sorts every world by whether the map can draw it (from scene chunks, from linked tiles, or
  neither) and lists the layer marker sets no world reaches.

### 10. Look at the map

**Map** starts with **Find a place**: type the name of a town, zone, dungeon or area as the game shows it (or part of
its internal name, or an SNO id) and pick it from the list. The map opens around it with the place outlined in gold;
a place that spans several worlds lists the others under **Also in**. Below that is the list of worlds. Pick one to
see all of it in 2D: every tile, with its minimap, and every global marker. Click a spot to open the tiles around it
(1 × 1 up to 7 × 7). Dungeon rooms and arenas that aren't part of an open world open on their own under **Scenes**.
You can also get here from a file: World and Scene files have an **Open map** button in their header, zones and
level areas a **Show on map** button, and placements and global markers a **Show on map** button that opens the area
around them with a pin.

An area shows everything placed in it, in two views. Switch between them at the top right; Settings → Map chooses
which one opens first.

- **2D** draws the markers over the minimap, coloured by the tile layer or zone marker set they come from.
  Hover a marker to see its name and the prefab chain that placed it. Click one to open its actor or marker set.
- **3D** draws the ground and the placed models with their textures. Drag to orbit, right-drag to pan, scroll to
  zoom, and click any model to identify it. The first load of a large area can take half a minute; it's quicker
  after that.

The panel on the right turns each tile layer and zone marker set on or off. Zone sets start on only for the
gameplay layers (Game and Public); quest, event and lighting sets start off. Tile layers work the same way: the
base layers (Merged, Game, Props and the like) start on, and quest, theme, event and variant layers start off. A
layer's scenery follows its toggle too, including props the game baked into the tile's Merged set, and clicking an
object names the layer it belongs to. **Highlight markers** finds markers by name or by the prefab that
placed them. In 3D, **Editor helpers** shows the trigger volumes, spawn points and blockers that designers placed
but the game never draws, and **Greybox blockout** shows leftover level-design shapes.

Minimaps, scenery and 3D need a Diablo IV install (live or PTR) of the same version as the build. The app finds the
usual install folders by itself; Settings → Map lets you choose another one per build. Without an install, 2D still
shows the tiles and every marker. Models that are encrypted in your install appear as grey boxes and are counted
in the corner, since encrypted content can't be read.

**Accuracy.** Open-world areas and fixed scenes are drawn from the client files as placed. Dungeons are best effort:
the server assembles their layouts and picks their quest, theme and variant layers when a run starts, and those
rules aren't in the client data. The map shows each dungeon's tiles, layers and entrances, but not necessarily the
arrangement or props you'll see in a given run.

### 11. Look at textures

**Textures** lists the build's texture files; type part of a name or an SNO ID, or keep only atlases (icon sheets
and UI art). Pick one to see it decoded from your install. The toolbar picks the mip, shows one channel at a time
(alpha included) and zooms; enlarged pixels stay sharp. On an atlas, every frame is outlined: click one to see it
on its own, with its image handle and how many files name it (**Find files using it** searches for them).

Files that name an atlas frame through an image handle, such as items, show that icon in their header; click it to
open the frame here. Texture files have an **Open in Textures** button.

Like the map, this needs a Diablo IV install matching the build. Textures encrypted in your install say so and show
only their stored average colour; they're never decrypted. Two rare formats (a few dozen files) aren't identified yet
and show their average colour too.

### 12. Write it up in a notebook

Most views have an **Add to notebook** button (the notebook icon with a plus): a file's header adds a file card, the
Logic tab adds its conditions or quest flow as text, the Raw tab adds the lines you selected, a compared file adds
its field or text changes (the first 200 rows), and the graph, the 2D map and the texture viewer add a picture (the
graph also adds the path you found, one file per line). Pick a notebook from the menu, or **New notebook**.

**Notebooks** lists them. In a notebook you can retitle it, write notes in Markdown, add snippets, edit captions and
text, move blocks up and down, copy one block, or remove it; changes are saved as you type. To share it:

- **Copy as Markdown** puts the whole notebook on the clipboard as plain CommonMark, which reads the same in chat
  apps, on GitHub and on forums. Pictures can't travel on the clipboard, so each one is named where it was.
- **Save as .md…** writes the Markdown file where you choose, with its pictures in a folder next to it.
- **Posts** cuts it into pieces of at most the number of characters you set, for places that limit message length:
  blocks stay whole where they fit, and a long one is cut at line ends with its code fence closed and reopened.

### Keyboard shortcuts

Press **?** in the app for the full list. The most useful:

| Keys | Action |
|---|---|
| Ctrl+K | Search |
| Ctrl+1 … Ctrl+9 | Switch section |
| Alt+← / Alt+→ | Back / forward |
| J / K or ↑ / ↓, Enter | Move through results and open one |
| F, O, I, S, C, L, R, G | On a file: Fields, References, Referenced by, Strings, Logic, Placements, Raw, Graph |
| P | Pin the open file |

## Tips for dataminers

- **Keys.** Anywhere a file is asked for, an SNO ID, `Group/Name` or a bare internal name works.
- **References are detected only from d4data's type markers** (`DT_SNO`, `DT_SNO_NAME`, `DT_GBID`,
  `MarkerHandle`), never guessed from numbers. File-level edges are checked against d4data's own
  `outgoingSnoReferences.json` after every index, and the result is in the build's log.
- **Reference status.** A target that can't be shown is labelled **encrypted** (listed in
  `EncryptedSNOs.dat`), **replaced**, **not exported** (its group isn't in the export) or **missing**.
  Encrypted content can't be read, and the app says so instead of guessing.
- **GBIDs and label hashes** are resolved with the game's ×33 name hash, so a GameBalance row or StringList label
  can be found from its name and vice versa. When a label hash appears in more than one StringList, the app shows
  the most likely list and how many others use the same label.
- **Placements.** World positions are composed from scene chunks, prefab marker sets and marker transforms. Zone
  marker sets that a Subzone lists are already in world coordinates. Global markers carry their own world
  transform and conditions.
- **Noise rules** in Compare cover things like `__typeHash__`, renumbered marker `nID`s, rebaked bounds and the
  3.3.0 `eAttribute` shift. A file's diff has a switch to show the rows they filtered out. In **Settings →
  Compare noise rules** you can turn any of them off and add ignored keys and field-path rules of your own; your
  changes are kept in the app data folder, and compares redo their field diffs the next time they run.
- **Map coordinates** are the game's world coordinates, the same ones placements and global markers show. A tile
  is 96 units on a side.
- **Inferred names are opinions.** Every inferred enum name carries a confidence. When the meaning matters, check
  **Show fields** or the Raw tab.

## Privacy and safety

- The app only **reads** your JSON folders, and for the map your Diablo IV install. It never changes, moves or
  deletes anything in them. The install's archives are opened read-only and shared, so they can be read while the
  game or Battle.net is running, and nothing is decrypted.
- Everything it writes (indexes, snapshots, comparison results, notebooks, saved graph layouts, watch lists, your
  enum names, the install chosen for each build, logs) goes to
  `%LOCALAPPDATA%\HoradricCodex`, except files you save yourself (PNG, SVG and Markdown exports) where you pick. The
  only other exception is the window's own browser data (your theme and your pinned
  and recent files), which WebView2 keeps in `%LOCALAPPDATA%\io.github.grdlock.horadriccodex`.
- **Remove index…** on a build's card deletes that build's index and snapshot, its compares with other builds, its
  map cache and its install choice; its saved graph layouts go too only if you tick that box. **Remove snapshot…**
  deletes only the snapshot. **Settings → Storage** lists anything still kept for builds that are gone, each with its
  own Remove button. To remove everything, uninstall the app and delete both folders.
- It makes **three kinds of network request** and nothing else: no telemetry, no accounts.
  - **The update check**: once a day at most, when the app starts, one request to GitHub's list of this project's
    releases (`api.github.com/repos/GrdLock/horadric-codex/releases`), made with Windows' own `curl.exe`. Nothing
    about you or your data is sent, and the answer is only compared with the app's version. Turn it off in
    **Settings → Updates** (the last result is kept in `%LOCALAPPDATA%\HoradricCodex\update-check.json`).
  - **Installing an update**, only when you click **Update available → Download**: the new version's installer and
    its signature are downloaded from this project's GitHub release (with `curl.exe`) into
    `%LOCALAPPDATA%\HoradricCodex\updates`. The installer runs only after its signature matches the key built into
    the app, and only when you click **Install and restart**. Nothing is downloaded or installed in the background.
    The portable zip, and releases without a signed installer, open the release page in your browser instead.
  - **Get d4data…** and **Update d4data…**, which run Git for Windows against `github.com/DiabloTools/d4data` only
    after you confirm. A clone goes only into a new or empty folder you pick (or a new `d4data` folder inside it), never
  into your install or an existing export folder, and the app updates only clones it made itself (it lists them in
  `%LOCALAPPDATA%\HoradricCodex\d4data-clones.json`). The disclaimer's EULA link opens in your own browser.
- **Build from your install…** writes JSON only into a new or empty folder you pick (or a new `export-<version>`
  folder inside it), never into the install, a d4data folder or an existing export, and only after you've accepted
  its disclaimer (your acceptance and its date are kept in `%LOCALAPPDATA%\HoradricCodex\disclaimers.json`). It
  refuses to start while Diablo IV is running, only reads the install, and never decrypts anything. **Stop** removes
  the files that run wrote.

## Build it yourself

You need Windows 11, [Rust](https://rustup.rs) (stable, MSVC toolchain), the Visual Studio C++ Build Tools
(the "Desktop development with C++" workload) and [Node.js](https://nodejs.org) 24. WebView2 ships with
Windows 11.

```powershell
git clone https://github.com/GrdLock/horadric-codex.git
cd horadric-codex
npm install          # also turns on the pre-commit data guard
npm run dev          # run the app with hot reload
npm run build        # optimised build plus an installer without hcodex.exe, in target\release\bundle\nsis
pwsh scripts/package.ps1               # installer (with hcodex.exe) and portable zip, in dist\
pwsh scripts/package.ps1 -NoInstaller  # portable zip only
```

The first installer build downloads Tauri's NSIS tools from Tauri's GitHub releases.

The checks CI runs:

```powershell
npm run ui:build; npm run ui:test
cargo fmt --all --check; cargo clippy --workspace --all-targets -- -D warnings; cargo test --workspace
npm run guard; pwsh scripts/guard.tests.ps1
```

On a clean checkout, run `npm run ui:build` before the cargo commands: the Tauri crate embeds the built UI.

### Command-line tool

`hcodex` uses the same index as the app and prints JSON, which makes it handy for scripts and AI assistants.

```powershell
cargo build --release -p codex-cli
$env:Path += ";$PWD\target\release"

hcodex index D:\d4data\json --label "3.3.0 live"         # Ctrl+C stops; run again to resume
hcodex builds
hcodex snapshot --build "3.3.0 live"                       # keep a compressed copy (run again to update/resume)
hcodex search "humming lantern" --build "3.3.0 live"
hcodex get Quest/QST_Example --build "3.3.0 live"         # header, strings and references
hcodex refs Actor/Example --in --build "3.3.0 live"       # who references it, per group
hcodex graph QST_Example --depth 2 --build "3.3.0 live"
hcodex path Quest/QST_Example LevelArea/Example --build "3.3.0 live"   # shortest reference chain
hcodex placements Actor/Example --explain --build "3.3.0 live"     # with the gating conditions in English
hcodex cond Some_Condition --text --build "3.3.0 live"    # also: quest, entrances (aliases of logic)
hcodex enums                                              # enum names in use; enum-set to rename one
hcodex hash Alpha_Row                                     # the ×33 hash used for GBIDs and labels
hcodex compare "3.2.4 live" "3.3.0 live" --fields         # pair the files, then diff the modified ones
hcodex compare "3.2.4 live" "3.3.0 live" --verdict real --group Quest
hcodex compare "3.2.4 live" "3.3.0 live" --patterns --group Quest   # files grouped by what changed
hcodex compare "3.2.4 live" "3.3.0 live" --markers                  # marker sets with gameplay changes
hcodex compare "3.2.4 live" "3.3.0 live" --global-markers           # entrances added, removed, changed
hcodex watch "New seasons" "^S1[0-9]_"                              # save a watch list (no arguments: list them)
hcodex compare "3.2.4 live" "3.3.0 live" --watch "New seasons"      # matching files by what happened to them
hcodex compare "3.2.4 live" "3.3.0 live" --report new-dangling      # also unreferenced, newly-referenced,
                                                                    # refs-changed
hcodex near QST_Example --vs "3.2.4 live" --build "3.3.0 live"     # ids made around the same time
hcodex values 1250 --build "3.3.0 live"                            # files holding a number, with fields
hcodex dangling --status missing --build "3.3.0 live"
hcodex orphans --group Item --build "3.3.0 live"                   # files nothing references
hcodex triggers --param EVENT_WORLD_SECRET_KILL --build "3.3.0 live"   # quest callbacks waiting on it
hcodex row PopupRift --build "3.3.0 live"                          # GameBalance rows by part of a name
hcodex diff QST_Example --build "3.3.0 live" --vs "3.2.4 live"
hcodex validate --build "3.3.0 live"                      # check references against d4data's list
hcodex casc installs                                      # Diablo IV installs found on this PC
hcodex extract --defs D:\d4data --out E:\d4-export # build JSON from your install (disclaimer first)
hcodex map worlds --build "3.3.0 live"                    # worlds made of tiles, largest first
hcodex map find "some town" --build "3.3.0 live"          # worlds, zones, areas and scenes by name
hcodex map place LevelArea/Example --build "3.3.0 live"   # the tiles and markers where a place is
hcodex map area --world Some_World --center -400,-240 --tiles 3 --build "3.3.0 live"
hcodex map texture Texture/Example --info --build "3.3.0 live"     # mips, atlas frames, decode check
hcodex map formats --candidates --build "3.3.0 live"               # how well each texture format decodes
```

`hcodex --help` and `hcodex <command> --help` describe every option. Set `HORADRIC_CODEX_HOME` to use a different
data folder, for example to keep test indexes apart from your real ones.

### Use it from an AI assistant (MCP)

`hcodex mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server. It serves the read-only commands
(builds, search, get, refs, graph, path, placements, logic, fields, compare, diff, history, near, values,
triggers, dangling, orphans, hash, enums, map coverage, GameBalance rows and server messages) as tools to any
assistant that can start a local MCP server (the "stdio" kind). Each tool runs the command of the same name, so the
answers match the CLI. Results leave out empty fields, and a long one comes in pages the assistant can step
through. `hcodex` itself indexes, writes and sends nothing; the answers it gives
go to your assistant's service like anything else you share with it.

Every setup below runs the same thing: `hcodex.exe` with the arguments `mcp --build "3.3.0 live"`. `--build` picks
the build a question uses when it doesn't name one; use the name you gave yours. `hcodex.exe` is in
`%LOCALAPPDATA%\Horadric Codex` when you used the installer, in the folder you unzipped for the portable app, or in
`target\release` when you built it yourself. The commands below expect its path in `$hc`:

```powershell
$hc = "$env:LOCALAPPDATA\Horadric Codex\hcodex.exe"
```

Most apps that are set up with a file use this JSON. If the file already has an `mcpServers` section, add the
`horadric-codex` entry to it. JSON needs every backslash doubled, and `<you>` is your Windows user name:

```json
{
  "mcpServers": {
    "horadric-codex": {
      "command": "C:\\Users\\<you>\\AppData\\Local\\Horadric Codex\\hcodex.exe",
      "args": ["mcp", "--build", "3.3.0 live"]
    }
  }
}
```

Restart the app after editing its file. Then ask things like "what references Actor/Example, and under which
conditions is it placed in the world?"

**Claude Code**

```powershell
claude mcp add --transport stdio --scope user horadric-codex -- "$hc" mcp --build "3.3.0 live"
```

`--scope user` makes it available in every folder; leave it out to add it to the current project only. `claude mcp
list` checks it.

**Claude Desktop**: open the menu at the top left of the app and choose **Help → Troubleshooting → Enable Developer
Mode**. Then open the menu again and choose **Developer → Open App Config File**, which opens
`%APPDATA%\Claude\claude_desktop_config.json`. Add the JSON above, save the file, then quit Claude completely (from
the tray icon too) and start it again.

**ChatGPT desktop app and OpenAI Codex CLI**

```powershell
codex mcp add horadric-codex -- "$hc" mcp --build "3.3.0 live"
```

This writes to `%USERPROFILE%\.codex\config.toml`, which the ChatGPT desktop app reads too. In the app you can also
use Settings → MCP servers → **Add server** → STDIO. To edit the file by hand:

```toml
[mcp_servers.horadric-codex]
command = 'C:\Users\<you>\AppData\Local\Horadric Codex\hcodex.exe'
args = ["mcp", "--build", "3.3.0 live"]
```

ChatGPT in a browser connects only to servers on the internet, so it can't start `hcodex` on your PC.

**Gemini CLI**

```powershell
gemini mcp add -s user horadric-codex "$hc" mcp -- --build "3.3.0 live"
```

The `--` keeps Gemini from reading `--build` as its own option, and `-s user` makes it available in every folder.
**Antigravity CLI** (`agy`), which replaced Gemini CLI for most accounts, has no add command: put the JSON above in
`~/.gemini/config/mcp_config.json` and type `/mcp` to reload.

**Grok Build** (xAI's command-line assistant)

```powershell
grok mcp add horadric-codex -- "$hc" mcp --build "3.3.0 live"
```

`grok mcp list` checks it. Grok Build also picks up servers you added to Claude Code or Cursor. Grok on the web and
the xAI API connect only to servers on the internet.

**GitHub Copilot** (VS Code and Copilot CLI): add the entry to `%USERPROFILE%\.copilot\mcp-config.json`, with two
more fields Copilot expects:

```json
{
  "mcpServers": {
    "horadric-codex": {
      "type": "stdio",
      "command": "C:\\Users\\<you>\\AppData\\Local\\Horadric Codex\\hcodex.exe",
      "args": ["mcp", "--build", "3.3.0 live"],
      "tools": ["*"]
    }
  }
}
```

**Cursor**: put the JSON above in `%USERPROFILE%\.cursor\mcp.json` (every project) or `.cursor\mcp.json` in a project.

**Devin Desktop (formerly Windsurf) and Devin CLI**

```powershell
devin mcp add -s user horadric-codex -- "$hc" mcp --build "3.3.0 live"
```

**Other apps**: anything that can start a local MCP server works with the same command and arguments. In Zed it's
Settings → AI → MCP Servers → **Add Local Server**; in LM Studio, the Program tab → Install → **Edit mcp.json**, which
takes the JSON above.

### Project layout

- `crates/codex-core`: all the real work (indexing, queries, references, compare, logic, and for the map a
  read-only reader for the game's storage and decoders for its models, textures and terrain), shared by the app
  and the CLI.
- `crates/codex-cli`: `hcodex`.
- `app/src-tauri`: the Tauri 2 shell. `app/ui`: the React 19 and Fluent UI v9 front end.
- `rules/`: the plain-English templates for conditions and quest events, and the inferred enum names.
  These files hold only field and type names. Improvements are welcome.
- `scripts/`: the data guard and a benchmark script.

### Keeping game data out of this repository

Nothing derived from game files may be committed: exports, d4data helper files, indexes, text, textures,
screenshots of game content. `scripts/guard.ps1` runs as a pre-commit hook (turned on by `npm install`) and in CI,
and blocks exported files, indexes, raw game formats, images outside `assets/`, files over 1 MB, and any text that
carries exported values. Tests use invented fixtures in `fixtures/synthetic/`, marked `__synthetic__`. Samples
made from real files belong in the git-ignored `fixtures/local/`.

## License

[MIT](LICENSE). Third-party credits are in [NOTICE](NOTICE).

## Thanks

Thanks to the [D4 - Not Finding A Cow Level](https://discord.gg/HQQ3QUyJHz) Discord community for their support, and
for sharing what they find in the game data.
