# The map and textures

**Map** draws every tile, marker and placed object of a world or a dungeon room, in 2D or 3D. **Textures** shows
any texture decoded from your install. This page covers both, what needs a Diablo IV install, and how accurate the
map is.

## Find a place

**Map** starts with **Find a place**: type the name of a town, zone, dungeon or area as the game shows it (or part of
its internal name, or an SNO id) and pick it from the list.

- The map opens around it with the place outlined in gold.
- A place that spans several worlds lists the others under **Also in**.

Below that is the list of worlds. Pick one to see all of it in 2D: every tile, with its minimap, and every global
marker. Under **Show**, **Game orientation (45°)** turns it like the in-game map (off shows the raw x and y axes)
and **Territory outlines** draws its regions. Click a spot to open the tiles around it (1 × 1 up to 7 × 7). Dungeon rooms and arenas that aren't part of
an open world open on their own under **Scenes**.

You can also get here from a file:

- World and Scene files have an **Open map** button in their header;
- zones and level areas have a **Show on map** button;
- placements and global markers have a **Show on map** button that opens the area around them with a pin.

## 2D and 3D

An area shows everything placed in it, in two views. Switch between them at the top right; **Settings → Map**
chooses which one opens first, the 2D orientation, the 3D texture quality and how far 3D draws.

- **2D** draws the markers over the minimap, coloured by the tile layer or zone marker set they come from. Hover a
  marker to see its name and the prefab chain that placed it. Click one to open its actor or marker set.
- **3D** draws the ground and the placed models with their textures. Drag to orbit, right-drag to pan, scroll to
  zoom, and click any model to identify it. The first load of a large area can take half a minute; it's quicker
  after that.

## Layers and toggles

The panel on the right turns each tile layer and zone marker set on or off.

- Zone sets start on only for the gameplay layers (Game and Public); quest, event and lighting sets start off.
- Tile layers: in 3D the base layers (Merged, Game, Props and the like) start on, and quest, theme, event and variant
  layers start off. In 2D only the Game layer starts on, like the in-game map.
- A layer's scenery follows its toggle too, including props the game baked into the tile's Merged set, and clicking
  an object names the layer it belongs to.

**Highlight markers** finds markers by name or by the prefab that placed them. In 3D, **Editor helpers** shows the
trigger volumes, spawn points and blockers that designers placed but the game never draws, and **Greybox blockout**
shows leftover level-design shapes.

## What's near this?

Pick a marker or model on the map and press **What's near this?** in the panel (a selected global marker's card has
the button too), or press the ripple button next to a position on a file's **Placements** tab. It lists everything placed within a radius (15 m to start, up to 60 m),
nearest first:

- what it is, how far away across, and how far above or below;
- the tile layer or zone set it's on, marked "(off)" when the map starts with that layer off;
- the prefab chain that placed it and its gate conditions.

A small plot shows the spot from above (+x right, +y up). When you started from a placed object, it also shows which
way the object faces (its local +x is taken as forward) and what lies within 6° of that line, ahead or behind, up
to 120 m. Only placed markers are listed, not static scenery, and generated worlds have no tiles to read. **Add to
notebook** saves the list as a table.

**History of this area** in the side panel shows what changed in the area on screen, build by build (see
[Area history](compare.md#area-history)).

## Your pins

**Your pins** in the side panel puts your own list of places on the map, for example a route from a guide or a
spreadsheet of spots to check. Press **New**, then paste rows with a header line or open a CSV or TSV file. One column
names the spot; the others are your notes and show on the pin's card.

A spot can be:

- a stronghold, waypoint, place (world, zone, area or scene) or placed actor, by its in-game name or file name;
- a file, by its SNO or Group/Name;
- coordinates such as `120, -45`, placed in the world that is open.

**Next** matches every row and shows a review: rows that matched one spot, rows that match several (pick one, or
leave it off the map) and rows with no match. Unmatched rows stay in the layer, and a layer's **Settings…** can match
them again later, for example against a newer build.

Each layer can **colour**, **label** or **connect** its pins by one of your columns (connecting goes in that column's
order, numbers by value). Pins show on the world map and on world areas in 2D. Click one for your columns, the spot it
matched, links to its files, **Show the area**, **Open in 3D** and **What's near this?**.

Layers are saved in the `pins` folder of the app data folder. **Export…** writes a layer as one file to share, and
**Import** adds one as a new layer.

## What needs an install

Minimaps, scenery, 3D and textures need a Diablo IV install (live or PTR) of the same version as the build.

- The app finds the usual install folders by itself; **Settings → Map** lets you choose another one per build.
- The install is read without changing it (see [Privacy and safety](privacy.md)).
- Without an install, 2D still shows the tiles and every marker.

**Encrypted content** can't be read, and nothing is decrypted. Models that are encrypted in your install appear as
grey boxes and are counted in the corner. Textures encrypted in your install say so and show only their stored
average colour.

## Accuracy

Open-world areas and fixed scenes are drawn from the client files as placed.

Dungeons are best effort: the server assembles their layouts and picks their quest, theme and variant layers when a
run starts, and those rules aren't in the client data. The map shows each dungeon's tiles, layers and entrances, but
not necessarily the arrangement or props you'll see in a given run. A world the server builds has no tiles of its
own, so it opens a **Dungeon view** instead: one tile per scene, a guess at how they join from their exits, and its
layer sets and entrances, each with the evidence for it.

## Textures

**Textures** lists the build's texture files; type part of a name or an SNO ID, or keep only atlases (icon sheets
and UI art). Pick one to see it decoded from your install.

- The toolbar picks the mip, shows one channel at a time (alpha included) and zooms; enlarged pixels stay sharp.
- On an atlas, every frame is outlined: click one to see it on its own, with its image handle and how many files
  name it (**Find files using it** searches for them).
- Files that name an atlas frame through an image handle, such as items, show that icon in their header; click it
  to open the frame here.
- Texture files have an **Open in Textures** button.

Two rare formats (a few dozen files) aren't identified yet and show their average colour.

### Read symbols

The second toolbar turns the view: flip left to right or upside down, turn a quarter at a time, invert the colours
and raise or lower the contrast. **Reset** puts it back. Frames are hidden while the view is turned.

**Symbols** opens a glyph map under the picture, for textures that draw runes or other symbols:

1. Drag over one symbol and type the letter it stands for, then **Add**. Do this once for each symbol.
2. **Read this texture** finds every separate shape and gives it the letter of the closest symbol you marked. Shapes
   that look like none of them get a red **?**. The text appears under the picture, one line per row of symbols.
3. **Save** keeps the glyph map on this PC (in the app data folder), so it works on other textures too. **Export…**
   writes it as one file to share; **Import…** adds one.

Reading works on the view as shown, so turn or invert it first when the symbols are mirrored or dark on light.

### Texture captures

The **Captures** tab records which version of every texture your install holds, so you can see what a patch changed
in the pictures themselves, not just in the JSON.

- **Take a capture** reads each texture's content key from the install and keeps small copies of
  the textures you watch: those whose names match your patterns (each `*` stands for any text), plus any texture
  with **Keep copies in captures** switched on in the viewer. **Copy size** sets the longest side of each copy.
- Captures are kept in the app data folder, labelled with the install's version. After a build is indexed the app
  offers to take one if that install has none yet (switch this off on the Captures tab).
- **Compare two captures** lists the textures that changed, were added or removed. "Maybe re-compressed" means the
  stored bytes differ but the install gave no content key to tell whether the picture did.
- Click a changed texture that has copies in both captures to compare them: **Swipe** drags a divider across,
  **Blink** switches between them, **Side by side** shows both. The parts that changed are outlined.

A capture only holds what the install had when it was taken, so take one before a patch to compare against later.
