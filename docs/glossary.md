# Glossary

The words the app and this guide use, in plain English. In the app, a word with a dotted underline shows its line
when you point at it, and the **?** button on each screen explains that screen.

- **actor**: Anything that can be placed in the world: a monster, a chest, a sign, a portal.
- **build**: One version of the game data, indexed under a name you chose.
- **callback**: One step inside a quest phase: the event it waits for and how many it needs.
- **compare**: Two builds side by side: what was added, removed, renamed or changed.
- **condition**: A yes/no test the game checks: a quest state, a season, a variable value and so on.
- **control**: The same search run on shuffled codes. A reading only counts if it beats the best shuffled one.
- **dangling reference**: A reference to a file the export does not have: missing, encrypted, replaced or never exported.
- **emote**: A gesture a player can make (wave, cheer, bow). Each one plays a power that quests can listen for.
- **encrypted**: Locked by the game until later. The app never unlocks it; it only says it is there.
- **enum**: A number that stands for a named choice. The export keeps the number; names marked "?" are guesses.
- **export**: A folder of game files turned into readable JSON, one file per game file.
- **file**: One game file in the export: a quest, an item, a condition, a texture and so on.
- **GameBalance**: Big tables of tuning rows (items, variables, dungeon lists). Files point at rows by GBID.
- **GBID**: A row's id inside a GameBalance table, made from the row's name.
- **gizmo**: An actor you can click: doors, chests, books, portals, levers.
- **global marker**: A world-wide placed object (portal, waypoint, cache) listed in one big table, with its conditions.
- **group**: The kind of a file (Quest, Item, Condition...). Each group has its own folder in the export.
- **index**: The app's own catalogue of a build: names, links, text and numbers, made once so searches are fast.
- **install**: The Diablo IV game folder on your PC. The app only reads it.
- **label**: The name of one line in a string list, like "Name" or "Description".
- **layer**: A named part of a scene ("Game", "Public", a quest name) that can be switched on or off.
- **marker**: One placed thing in a marker set, with its position, rotation and conditions.
- **marker set**: A list of things placed in a scene or zone: actors, portals, lights, spawn points.
- **noise**: Changes that mean nothing for play (re-numbering, art paths). Compare hides them by default.
- **notebook**: Your write-up of a finding: notes, file cards, snippets and pictures, ready to share.
- **power**: A skill or action, including emotes. Quests can wait for one to be used.
- **quest**: A file of phases and steps. Each step waits for events (talk, pick up, kill) and moves on.
- **reference**: A field in one file that names another file (or a row of a table).
- **scene**: One tile of a world, with its own layers of placed things.
- **snapshot**: A compressed copy of a build's files the app keeps, so the build stays readable after its folder changes.
- **SNO**: The id number every game file has. References between files use it.
- **string list**: A table of text lines (labels and their text). Names, descriptions and dialogue live here.
- **subzone**: A named region of a world, with its own sets of placed markers.
- **texture**: An image the game draws: icons, map art, surfaces.
- **trigger**: The event a quest step waits for, such as using a power or reaching a marker.
- **tripwire**: A saved fact the app re-checks after each index, telling you when it stops being true.
- **unreferenced file**: A file no other file points at. Some are loaded by type; others may be unused.
- **variable**: A note the game keeps on a character (a counter or a flag), defined in a DesignerVariables table.
- **watch list**: Your list of name patterns to look out for when comparing builds.
- **world**: A playable map: the overworld, a town, a dungeon.
