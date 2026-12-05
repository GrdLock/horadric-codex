// Technical help (the help panel's Technical tab): see TechTopic in ../types.ts.
import type { TechTopic } from '../types';

export const TECH_MAP: Record<string, TechTopic> = {
  'page.map': {
    source: [
      'Worlds: every `World` file, with its count of `.ptServerData[].ptSceneChunks[].snoname` rows in `sno_ref`. A count of 0 marks a generated world.',
      'Find a place: `World`, `Subzone`, `LevelArea` and `Scene` files whose internal name or in-game name contains the text, or whose [[sno|SNO]] equals it.',
      'The [[install]] is read through CASC, read-only: `.build.info`, build config, local `.idx` indexes, `data.NNN` archives, BLTE, then TVFS down to `base:payload\\<SNO>` and `base:paylow\\<SNO>`.',
      'The install for a build: your pick in `map-settings.json`, else a detected install whose `.build.info` version equals the build version, else the first usable one, flagged as a mismatch.',
    ],
    links: [
      'A level area is found in tiles whose `tSceneSpec.snoLevelArea` names it and in tiles of scenes that reference it. A subzone is found in tiles whose `tSceneSpec.arSubzones` list it, and through the level areas it references. A scene is found in the tiles that use it.',
      'Global markers whose `snoLevelArea` is a matched area add points to the outline.',
      'Worlds tried: those referencing a matched scene, area or subzone, the worlds a subzone references, and the worlds of matching global markers. A world with neither tile nor marker goes under Also in.',
    ],
    rules: [
      'Hits sort by match: equal, starts with, at a word start, anywhere; then World, Subzone, LevelArea, Scene; then shorter names.',
      'A found place opens on the smallest of 3, 5 or 7 tiles that spans it, on the world with the most tiles and points. Wider than 7 tiles opens the whole world, outlined.',
      'A Scene that no world tile uses opens on its own, as one scene.',
    ],
    limits: [
      'Generated worlds have no tiles: the server builds them, so they open the dungeon view instead.',
      'Minimaps, scenery, ground and models need the install. Without one, tiles and markers still come from the export.',
      '[[encrypted|Encrypted]] payloads are reported, never decrypted.',
    ],
  },

  'map.world': {
    source: [
      'Tiles: the World file\'s `ptServerData[0].ptSceneChunks`: the scene in `snoname`, its position in `transform.wp`, and its first `tSceneSpec.arSubzones` entry as the tile\'s zone.',
      'Minimaps: the Texture named `mmap_<scene>` (case ignored), decoded from the [[install]]. Its red channel is drawn as the walkable mask.',
      'Markers: entries of `Global/global_markers` (`ptContent[].arGlobalMarkerActors[]`) whose `snoWorld` is this world and that have a `tWorldTransform.wp`. #N is the entry\'s position in that list.',
      'Outlines: `arRegionBoundaries` entries with 3 or more `arPoints`, named by `snoTerritory`.',
    ],
    links: [
      'Type: the `ptData` `__type__` without its `GlobalMarkerActor` prefix and `Data` suffix (Portal, PortalDest, Waypoint...).',
      'Actor `snoActor`, set `snoMarkerSet`, and for portals, leads to `snoSpecifiedWorld`.',
      'Enabled when: `snoCampaignEnableCondition`. Visible when: `snoVisibilityCondition` or the portal\'s `snoPhasingVisibilityCondition`. Usable when: the portal\'s `snoGizmoCondition`.',
    ],
    rules: [
      'Positions are world coordinates as stored; a tile is 96 m on a side.',
      'Markers within 0.5 m of each other across are listed together, lowest #N first.',
      'A click opens n × n tiles (1, 3, 5 or 7) snapped to the tile grid: x0 = round(x / 96 − n / 2) × 96, and the same for y.',
    ],
    limits: [
      'Only global markers are drawn here. Marker sets, scenery and actors appear when you open an area.',
      'A tile whose minimap is missing, [[encrypted]] or not in the install shows without one.',
    ],
  },

  'map.area': {
    source: [
      'World area: the chunks of `ptServerData[0].ptSceneChunks` inside the box. Each tile\'s Scene lists layer [[markerset|marker sets]] in `arLayers[].snoLayerMarkerset`.',
      'Zone sets: MarkerSets named `<subzone> (<layer>)` plus those a Subzone lists in `arWorldMarkerSets`, for the subzones of the area\'s tiles and the ring of tiles around them.',
      'Static scenery: a set\'s `ptChunks[].ptInstanceGroups` give offset and size into its `base:payload`: 64-byte groups (appearance at 0, instance array at 32 and 36), 88-byte instances (rotation, position at 16, scale at 28, `snoDebugMarkerSet` at 80).',
      'Ground: the Scene\'s `snoAppearance` mesh and its collision heightfield (`ptSceneData[0].ptCollisionHeightFields`). Section colours: the first `arBakedLayers` material of the Merged set\'s heightfield marker, via its colour map\'s `rgbavalAvgColor`.',
    ],
    links: [
      'Every marker is composed down to world space: tile chunk transform, then each prefab marker\'s transform and `vecScale`. Zone sets are already in world coordinates.',
      'Markers naming a MarkerSet are walked as prefabs, stopping past 10 nested levels or on a loop. Markers naming an Actor are drawn with its `snoAppearance` model.',
      'A Merged instance goes to the tile layer that reached its `snoDebugMarkerSet`; otherwise it is base scenery.',
    ],
    rules: [
      'Lighting, Audio, Cameras and VFX layers are skipped.',
      'Zone markers are kept inside the area; zone scenery up to 8 m outside it.',
      'In 3D, base tile layers (Merged, Game, Props, Terrain and the like) start on; in 2D only Game does. Zone sets start on only for Game and Public.',
      'A scene opened alone has no zone sets; it also lists `<Scene> (<Layer>)` sets it does not list itself, switched off.',
      'Built areas are cached in `map/<build>/areas`, keyed by the index time, the install and its version; 512 MB per build.',
    ],
    limits: [
      'Without the install, static scenery, ground and models are missing; Not shown counts them.',
      '[[encrypted|Encrypted]] models are drawn as grey boxes. Editor helpers are guessed from names and debug materials.',
      'Ground blending is approximated: one base texture tinted per 16 m section.',
    ],
  },

  'map.dungeon': {
    source: [
      'Shown for a World with no `ptSceneChunks` scenes. `eLayoutType` comes from the World file.',
      'Candidate tiles: MarkerSets named `<Scene> (<Layer>)` where the Scene exists and the layer is not a standard one (Merged, Game, Props...). Tileset rules add bare scenes.',
      'Entrances: global markers whose portal `snoSpecifiedWorld` is this world, and MarkerSets with a `ptPortalGizmoData[].snoSpecifiedWorld` reference to it.',
      'Exits: each tile Scene\'s `eDRLGTileType` bits: N 1, S 2, E 4, W 8.',
    ],
    links: [
      'Exact: the layer is the world\'s name.',
      'Prefix: the layer starts with the world\'s name, or shares a name family (first token) that only this world has, on a tile no world\'s chunks hold.',
      'Inferred: the layer is named after a file that references the world or that it references; or it has a portal to the same world as one of the world\'s own sets (ignored when more than 6 layers do).',
      'Inferred: tileset families named by prefabs in the world\'s own sets, or by the world\'s own name.',
      'Content sets: MarkerSets named exactly like the world (exact) or `<World>_...` (prefix).',
    ],
    rules: [
      'The rules (generic name tokens, standard layers, tileset kinds, family size of 3 layers at most) come from built-in rules or `map-links.toml` in the app data folder.',
      'Tiles sort by confidence, then scene and layer. Apart from exact names, a layer with a portal into this world counts as a way in, not part of the inside.',
      'The sketch joins 2 to 4 tiles only when every exit meets an opposite exit and none is left open.',
      'Opening a tile shows that scene alone with its layer turned on.',
    ],
    limits: [
      'Every link is inferred from names and references: the tilesets and assembly rules live on the server.',
      'The sketch is a guess; a real run can join the tiles differently and pick other layers.',
    ],
  },

  'map.history': {
    source: [
      'From the map, the place is the box on screen in the World of this name. Every indexed [[build]] is read in history order, through its [[snapshot]] when its folder is gone.',
      'Per build, the area walk runs without the install over the tiles around the box (one more tile than its size, at most 7).',
      'It keeps every placed actor and prefab (a MarkerSet inside a MarkerSet) whose x and y fall inside the box, on every tile layer and zone set, switched off ones too.',
    ],
    links: [
      'Objects are grouped by prefab chain: the MarkerSets from the layer or zone set down to the set holding the marker.',
      'Within a chain, objects are matched by `Group:Name` and position on a 0.5 m grid.',
      'A removed and an added object with the same MarkerSet, nID and name count as one moved.',
    ],
    rules: [
      'Markers is the number of objects in the box; kinds are the 8 most common names.',
      'Each step between two builds is same, changed, appeared (first seen), gone, or absent from both.',
      'The summary counts added, removed and moved objects; up to 60 added or removed are listed per chain, each with its nID.',
      'No change is a result: every chain matched exactly.',
    ],
    limits: [
      'The World is found by name in each build; a renamed world reads as absent.',
      'Static scenery and global markers are not compared, only marker-set markers.',
      'A changed field on an object that stayed put is not reported in box mode.',
    ],
  },

  'map.near': {
    source: [
      'The area walk over the 3 × 3 tiles around the spot (or the scene opened alone), without the install: only MarkerSet files are read.',
      'It lists placed actors and prefabs on every tile layer and zone set, switched off ones too.',
      'Gates: condition references in each marker\'s `ptBase` (outside `tPrefabData`) by field role, plus the set\'s own `snoCampaignEnableCondition`.',
    ],
    links: [
      'Positions are composed down to world space like the area: tile chunk, prefab markers, the marker\'s own transform.',
      'Layer: the tile layer or zone set the walk reached it from; "(off)" when that toggle starts off in 3D. Chain: the MarkerSets down to the one holding the marker.',
      'Started from a placed marker (its MarkerSet and nID), that marker is the origin; its position replaces the clicked one.',
    ],
    rules: [
      'Distance is measured across (x, y); the height difference is shown apart.',
      'Radius 15 m to start, up to 60 m; nearest first, at most 400 listed.',
      'Facing: the object\'s local +x turned by its rotation, in degrees from +x on the map.',
      'Along the line: objects 1 to 120 m away within 6° of the facing line, ahead or behind; 25 at most, closest to the line first.',
    ],
    limits: [
      'Only markers count, not static scenery or tile meshes.',
      'Generated worlds have no tiles, so nothing is found.',
      'Facing is shown only when started from a placed marker; that +x is forward is an assumption.',
    ],
  },

  'map.pins': {
    source: [
      'Your rows, saved in `pins/<id>.json` in the app data folder. One column is the key; the others are kept as notes.',
      'Matching reads the index, `Global/global_markers`, World files and the marker set of a stronghold\'s start marker.',
    ],
    links: [
      'Coordinates (2 or 3 numbers) are placed in the world that is open.',
      'A file key (SNO or `Group/Name`): an Actor lands on its global markers, a Quest is placed like a stronghold, other files like a place.',
      'A stronghold: a stronghold Quest by in-game name, at its `tMarkerHandleStartLocation` marker when that set is in world coordinates, else the middle of the subzone its quest or quest chain names in `snoSubzone`.',
      'A waypoint: a `Waypoint` global marker whose `snoLevelArea` has that in-game name.',
      'A place: a World, Subzone, LevelArea or Scene by name, at the middle of the tiles it covers, else of its global markers.',
      'An actor: an Actor by name or in-game name, at its global markers.',
    ],
    rules: [
      'The kinds are tried in that order; the first that finds anything wins. Places and actors must match the whole name.',
      'Names compare as lower-case letters and digits only, with markup removed.',
      'One spot is matched; several are ambiguous unless exactly one is in the open world. At most 8 candidates.',
      'A layer holds 5,000 pins and 40 columns at most.',
    ],
    limits: [
      'Actors match only through global markers; actors placed by marker sets are not found.',
      'Pins show on the world map and on world areas in 2D, not in 3D or on scenes opened alone.',
    ],
  },

  'entity.places': {
    source: [
      'Marker sets: MarkerSets with a `.tMarkerSet[].snoname` reference to this file in `sno_ref`, 50 at a time by name. Each set file is read for its markers.',
      'Global markers: every `Global/global_markers` entry whose actor, marker set, world, level area, campaign condition, portal destination, visibility or gizmo condition is this file. Up to 500 are listed; all are counted.',
    ],
    links: [
      'A marker\'s position is its `transform.wp` as written. A set is in world coordinates when a Subzone lists it in `arWorldMarkerSets[].snoMarkerSet`; others are local to their tile or prefab.',
      'The world of a world-coordinate set: the `snoWorld` the listing Subzones name, used only when there is exactly one.',
      'Type: the first `ptBase` entry\'s `__type__`. Global positions come from `tWorldTransform.wp`.',
    ],
    rules: [
      'Gates: condition references in the marker\'s `ptBase` (outside `tPrefabData`) by role (`snoGizmoCondition` usable, `snoPhasingVisibilityCondition` and `snoVisibilityCondition` visible), the first `LockingGizmoData`, `ptMarkerLinks` both ways up to 4 steps back, and the set\'s `snoCampaignEnableCondition` and `nLabel`.',
      'Show on map appears for global markers and world-coordinate markers with one world. It opens 3 × 3 tiles around the spot with a pin, and turns on the zone set it sits in.',
      'Each set shows its first 20 markers.',
    ],
    limits: [
      'Local positions are not composed to world space here; open the tile on the Map to see them placed.',
      'Only direct markers are listed. A prefab that places this file, placed itself by a scene, shows as that prefab only.',
    ],
  },

  'entity.places.markerset': {
    source: [
      'Other MarkerSets with a `.tMarkerSet[].snoname` reference to this set in `sno_ref`, 50 at a time by name: the prefabs or zone sets that place it as a marker.',
      'Global markers: `Global/global_markers` entries that name this set, normally as `snoMarkerSet`.',
    ],
    links: [
      'Positions are the outer marker\'s `transform.wp` as written. The outer set is in world coordinates only when a Subzone lists it in `arWorldMarkerSets[].snoMarkerSet`.',
      'The world of such a set: the `snoWorld` the listing Subzones name, used only when there is exactly one.',
    ],
    rules: [
      'Gates on each outer marker: its `ptBase` conditions by role, its lock, `ptMarkerLinks` both ways, and the outer set\'s `snoCampaignEnableCondition` and `nLabel`.',
      'Show on map opens 3 × 3 tiles around a world position and turns the zone set on.',
      'Each outer set shows its first 20 markers. Up to 500 global markers are listed; all are counted.',
    ],
    limits: [
      'Layer sets are attached without a marker: a Scene lists them in `arLayers[].snoLayerMarkerset`, or the server attaches `<Scene> (<Layer>)` by name. Subzones list zone sets in `arWorldMarkerSets`. None of these show here, so an empty tab does not mean unused.',
      'Local positions are not composed to world space here; the Map does that.',
    ],
  },

  'entity.model': {
    source: [
      'An Actor shows the Appearance its `.snoAppearance` references; an Appearance shows itself.',
      'Geometry: the Appearance\'s `tStructure.ptChunks` (`ptLODs`, `ptChunkVertexBuffers`, `ptChunkIndexBuffers`) give offsets into its `base:payload` in the [[install]].',
      'The payload SNO: the target in the export\'s `base/CoreTOCSharedPayloadsMapping.dat.json`, else the file in `__payloadOverride__`, else the Appearance itself.',
    ],
    links: [
      'Materials: each `ptAppearanceMaterials` entry takes the first of up to 16 looks whose Material has a colour map.',
      'Colour map: a texture named like `*_Color` or `*_ColorandHeight`, else shader slots 1 and 11; normal, mask and roughness maps are skipped. Textures are decoded at up to 1024 pixels.',
    ],
    rules: [
      'Each chunk keeps LOD 0 and its least detailed non-empty LOD (shown as LOD 1). One part per sub-object segment.',
      'Positions are 32- or 16-bit floats, UVs 16-bit. Normals are not read: they are computed from the triangles.',
      'Effect shells: parts with no texture and a material name starting with `fx`.',
      'Counts are the parts, vertices and triangles of the parts shown.',
    ],
    limits: [
      '[[encrypted|Encrypted]] payloads are never decrypted; the tab says so. Missing, not downloaded or empty payloads are named too.',
      'Shading is plain: one colour map per part, no other maps or shader effects.',
    ],
  },

  'page.textures': {
    source: [
      'The list: `Texture` files whose name contains the text or whose [[sno|SNO]] equals it. Atlases are textures with rows in the `image` table.',
      'Facts: `eTexFormat`, `dwWidth`, `dwHeight`, `dwDepth`, `dwFaceCount`, `rgbavalAvgColor`, and the mip table `serTex` (`dwOffset`, `dwSizeAndFlags`).',
      'Pixels: `base:payload\\<SNO>` for the mips before the first offset that goes back to 0, `base:paylow\\<SNO>` for the rest, from the [[install]]. Rows are padded to a 256-byte pitch.',
      'Shared pixels: the export\'s `CoreTOCSharedPayloadsMapping.dat.json`, else `__payloadOverride__`.',
    ],
    links: [
      'Frames: `ptFrame` entries (`hImageHandle`, `flU0`..`flV1`, trim rectangle). Frames with a handle go into the `image` table.',
      'Named by: the files with an `h*` field of that value in `hash_link`.',
      'File icons: among a file\'s `hash_link` handles found in `image`, `hDefaultImage` ranks first; UI template frames are skipped.',
    ],
    rules: [
      'Formats: 9/10/46/47 BC1, 12/48/49 BC3, 41 BC4, 42 BC5, 44/50 BC7, 0 BGRA8, 7 R8, 25 RGBA16F, 26 RGBA32F, identified from stored mip sizes and the average-colour check.',
      'The check compares the decoded mean with `rgbavalAvgColor`: under 3 % reads as a match.',
      'The default mip is the largest, up to 2048 pixels a side, that the install has.',
    ],
    limits: [
      'Formats 43 and 45 are not identified; only the average colour is shown.',
      '[[encrypted|Encrypted]] pixels are never decrypted. Mips with more pixels than 4096 × 4096 are not shown.',
    ],
  },

  'textures.captures': {
    source: [
      'Every Texture SNO in the build\'s `toc`, exported or not, named from the index.',
      'For each, the spans of its `payload` and `paylow` in the install set for this [[build]], mapped to content keys through the install\'s ENCODING table. Nothing is decoded, so [[encrypted]] textures get keys too.',
      'Kept copies: the stored bytes of the largest mip within the copy size (16 to 2048, 256 by default), zstd-compressed.',
      'Saved in `captures/<id>/capture.sqlite`; the watch settings in `texture-watch.json`.',
    ],
    links: [
      'Watched: names matching your patterns (`*` any text, `?` one character, whole name, case ignored), plus textures with Keep copies in captures switched on.',
      'Captures are compared by SNO.',
    ],
    rules: [
      'A key reads `c` + content keys when every span has one, else `e` + encoding keys.',
      'Changed: the keys differ. Maybe re-compressed: they differ and either side has only encoding keys. Added or removed: in one capture only. The parts column says payload, paylow or both.',
      'Outlines: a pixel changed when a channel differs by more than 24. Changed 4 × 4 cells within 2 cells of each other form one box; a new size outlines the whole image.',
    ],
    limits: [
      'A Texture SNO that the install lists no payload or paylow for is left out.',
      'Copies of encrypted or unidentified formats fail and are counted.',
      'A capture holds only what the install had when it was taken.',
    ],
  },

  'textures.symbols': {
    source: [
      'The texture as shown: the decoded mip, the channel view, then turn, flip, invert and contrast.',
      'Glyph maps: `glyphs/<id>.json` in the app data folder (format `horadric-codex-glyphs/1`), at most 2,000 glyphs.',
    ],
    links: [
      'A glyph is the ink inside the box you drew, scaled to 16 × 16 keeping its proportions, made zero-mean and unit-length, with the letter you typed.',
      'Each glyph keeps where it was marked: texture SNO, name and rectangle.',
    ],
    rules: [
      'Grey = luminance × alpha, so alpha-only symbols still show. Otsu\'s method picks the threshold; the side covering less of the image is the ink.',
      'Shapes: ink pixels joined 8-way with 1 pixel of slack; shapes under 4 pixels are dropped.',
      'Each shape takes the letter of the glyph with the highest normalised correlation, when it is at least 0.6; otherwise a red ?.',
      'Lines: shapes whose vertical middles lie within half the typical height. Gaps wider than 0.8 of the typical width become spaces.',
    ],
    limits: [
      'Pixel matching only: no rotation or mirroring, so turn the view to match the glyphs first.',
      'Symbols closer than 2 pixels read as one shape; parts of a symbol 2 or more pixels apart read as several.',
      'The letters are yours: nothing here comes from game text.',
    ],
  },
};
