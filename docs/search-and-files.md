# Search and read files

This page covers finding a file, reading it tab by tab, reading its logic in plain English, and the keyboard
shortcuts.

## Find something

Pick your build in the switcher at the top, then type in the search box (Ctrl+K jumps there). You can type:

- part of a file name: `Lantern`, `QST_`, `Bounty`
- an in-game name or a phrase from item, quest or dialogue text
- an SNO ID (the number every game file has) or a `Group/Name` such as `Quest/QST_Example`
- a number that appears in a file

Results come grouped by kind: Internal names, In-game names, Text, SNO ids, GBIDs & rows, Server messages, Missing
SNOs (ids the build has no file for), Hashes & numbers and Field matches. The chips at the top, and **Groups**, filter
them. In-game names come before parts of file names, and art and audio files (textures, materials, meshes, sounds)
come last among those, so a word like "cow" shows the cows before the hundreds of cow textures. Move with the arrow
keys or J/K and press Enter to open one.

The Search page adds more:

- **Look in** picks which kinds to search, and **Builds** searches several builds at once.
- A **field query** such as `Recipe.bRecipeIsHidden = 1` finds files by a field's value; **Field query builder**
  helps write one from a group's fields. **Changed since** another build keeps only files whose value changed.
- **Sort by** relevance, name, group or SNO id, and **Export** copies or saves the results as CSV or Markdown.
- The star saves a search; **Saved searches** and **Recent searches** run one again.

## Read a file

Opening a file shows its group, SNO ID and display name, and a set of tabs:

| Tab | What it shows |
|---|---|
| **Summary** | The tab a file opens on: what it is and what its text says, its logic in short, where it's placed and what gates it there, and what links to it and from it. Each card shows the first few items and has a button to the tab with the whole list. |
| **Fields** | The file as a tree. References to other files are chips you can click. A chip also tells you when its target is encrypted, replaced, not exported or missing. |
| **References** | Everything this file points at. |
| **Referenced by** | Everything that points at this file, grouped by group and by the field that holds the reference. Below, **Also linked by name** lists files tied to it only by their names (see [Name links](graph.md#name-links)). |
| **Strings** | The file's text (names, descriptions, dialogue) with the game's colour and icon markup rendered. |
| **Logic** | Plain-English logic, when the file has any (see below). |
| **Placements** | Where it's placed in the world: marker sets, global markers, world coordinates and conditions. |
| **Versions** | Marker sets and actors: markers that stand on the same spot but show under different conditions, side by side (see below). |
| **Unusual** | What sets the file apart: rare fields, rare words and lists sized unlike its closest siblings (see below). |
| **Model** | Actors and appearances: the 3D model (an actor shows its appearance). Needs the game install, like the [3D map](map-and-textures.md). |
| **History** | The file in every indexed build, oldest first, and what changed at each step. Marker sets and scenes start with their [area history](compare.md#area-history). |
| **Raw** | The JSON exactly as exported. |
| **Graph** | A reference graph starting from this file (see [The graph](graph.md)). |

A link to a GameBalance row or a marker opens on Fields at that row or marker instead. The Logic tab appears only on
files that have logic, Versions only on marker sets and actors, and Model only on actors and appearances. Alt+← and Alt+→
(or the mouse side buttons) go back and forward, and **P** pins the file to Home.

### Versions

Some books, signs, doors and portals exist several times at one spot, each with its own condition, so the game
shows the one that fits what the character did. **Versions** lays them out side by side: the rule that picks each one
as a sentence ("Player variable X is set, and keyed dungeon Y is not active"), its condition chips, and the full text
of the actor's string list. On an actor it reads the marker sets that place it (up to 200). Conversations that change
by speaker aren't covered: nothing in the files ties a conversation to a placed speaker.

### Unusual

**Unusual** shows what sets a file apart from the rest of its group, one card per finding:

- **Rare field**: a field that fewer than 1 % of the group's files fill in (500 at most), with the other files that do.
- **Rare word**: a word in the file's text (or its string list's) that at most two lines in the whole game use, with
  a related word (one prefix or ending added or taken off) and where that one appears.
- **Unlike its siblings**: a list whose length differs from what its three closest siblings agree on. Siblings are
  files of the same group and type with the most fields in common; files over 4 MB aren't compared.

Rare fields are counted when the build is indexed, so a build indexed by an older version needs to be indexed again.

## Read logic in plain English

The Logic tab changes with the kind of file:

- **Conditions** read as a tree: "All of", "Any of", "None of", each test in words. A condition that uses another
  condition can be expanded in place. **Show fields** reveals the raw values behind each line.
- **Quests** show a **Quest flow**: a diagram of the phases and the links between them, then a card per phase.
  - Each card has its journal text, the events it waits for (with counts, filters and conditions) and the phase it
    leads to.
  - Click a phase in the diagram to jump to its card.
- **Worlds** answer **How do I get in?**: the portals that lead into the world, where they stand, what makes them
  visible or usable, and where you arrive. It also lists other markers, quests and conditions that mention the
  world.
- **Other files** that contain conditions (items, actors, and so on) list them under **Conditions**.
- A marker opened from a marker set lists its gates: what makes it visible, usable or linked, and any lock. A lock
  that asks for an item the data doesn't name says so, since there's nothing to link.

### About the names in these views

The export stores many settings as plain numbers. Some of their meanings come from d4data's enum files; the rest the
app infers from how the data uses them.

- Guesses are marked with an orange **?**.
- If you know better, rename a value in **Settings → Enum names**. Your names take priority and apply everywhere.
- A number with no known name stays a number, so nothing is hidden.

## Keyboard shortcuts

Press **?** in the app for the full list. The most useful:

| Keys | Action |
|---|---|
| Ctrl+K | Search |
| Ctrl+1 … Ctrl+9 | Switch section |
| Alt+← / Alt+→ | Back / forward |
| J / K or ↑ / ↓, Enter | Move through results and open one |
| A, F, O, I, S, C, L, H, M, R, G | On a file: Summary, Fields, References, Referenced by, Strings, Logic, Placements, History, Model, Raw, Graph |
| P | Pin the open file |
| F1 | Open or close the help panel |
