// Help topics for the main screens: pages, Compare views, Detective tools and file-page tabs. Invented examples only.
import type { HelpTopic } from '../types';

export const CORE_TOPICS: Record<string, HelpTopic> = {
  // ---- pages ----
  'page.home': {
    title: 'Home',
    looking: [
      'Your [[build|builds]]: each card is one version of the game data that the app has indexed.',
      'Below them: what changed since another build, your pinned and recent files, and how many files each [[group]] has.',
      'Start here: four ways in, plus tours. Leads to follow: counts that open Detective. Community: its Discord.',
    ],
    can: [
      'Add a build from a JSON [[export]] folder, download the community export (Get d4data) or build one from your game [[install]].',
      'Re-index a build, keep a [[snapshot]] of it or remove it from its card.',
      'Reopen a pinned or recent file in one click.',
    ],
    tells: [
      'Whether a build is ready to search, still indexing or needs attention.',
      'Which kinds of files a build holds, and how many.',
    ],
    tryThis: {
      text: 'Click Add build… and pick the export folder that contains base, enUS_Text and enUS_Speech.',
      target: 'home-add-build',
    },
  },
  'page.search': {
    title: 'Search',
    looking: [
      'One box that searches the selected [[build]]: file names, in-game names, text, [[sno|SNO]] ids, numbers and more.',
      'Results are grouped by kind, with chips to show only one kind or one [[group]].',
    ],
    can: [
      'Type part of a name, a phrase from the game text, an id or a number, then press Enter.',
      'Use Look in to choose what is searched, and Field query builder to find files by the value of a field.',
      'Star a search to keep it; Export copies the results.',
    ],
    tells: ['Which files mention a word, a name or a number.', 'Whether an id exists in this build at all.'],
    tryThis: {
      text: 'Type a name you remember from the game, such as a town or an item, and press Enter.',
      target: 'search-box',
    },
  },
  'page.graph': {
    title: 'Graph',
    looking: [
      'A picture of links: each dot is a [[file]], each line a [[reference]] from one file to another.',
      'It starts from one file and reaches a few steps out.',
    ],
    can: [
      'Pick a file by name or [[sno|SNO]] id, or reopen a pinned or recent one.',
      'Double-click a dot to expand it, and drag dots to arrange them.',
      'Change the depth, direction and [[group|groups]], find a path between two files, or save a picture.',
    ],
    tells: ['What a file uses and what uses it, at a glance.', 'How two files are connected, with Find a path.'],
    tryThis: { text: 'Type a file name or an SNO id in the box and click Show graph.', target: 'graph-pick-file' },
  },
  'page.map': {
    title: 'Map',
    looking: [
      'Every [[world]] of the build drawn from its tiles, with everything placed on it, even places players never reach.',
      'An area opens in 2D (markers over the minimap) or 3D (ground and models).',
      'Minimaps, scenery and 3D need your game [[install]]; the app only reads it.',
    ],
    can: [
      'Find a place by the name the game shows, its internal name or an [[sno|SNO]] id.',
      'Open a whole world, then click a spot to open the tiles around it.',
      'Turn [[layer|layers]] and [[markerset|marker sets]] on and off, and click anything to open its file.',
    ],
    tells: ['Where something is placed and what sits around it.', 'Which parts of an area appear only under some conditions.'],
    tryThis: { text: 'Type a town or zone name in Find a place and pick it from the list.', target: 'map-find-place' },
  },
  'page.textures': {
    title: 'Textures',
    looking: [
      'A list of every [[texture]] (game image) in the build, and a viewer for the one you pick.',
      'Images are decoded from your Diablo IV [[install]], which the app only reads.',
    ],
    can: [
      'Find a texture by name or [[sno|SNO]] id, or show only atlases (sheets of icons and UI art).',
      'Switch the mip level (size) and colour channels, zoom, and show the frames of an atlas.',
      'Click a frame to find the files that use it, or add the picture to a notebook.',
    ],
    tells: ['What an icon or a piece of UI art looks like.', 'Which files point at one frame of an atlas.'],
    tryThis: { text: 'Type part of a texture name in the box, then click a texture in the list.', target: 'textures-find' },
  },
  'page.notebooks': {
    title: 'Notebooks',
    looking: [
      'Your [[notebook|notebooks]]: write-ups of what you found, kept on this PC.',
      'Each one is a list of blocks: notes, file cards, snippets, diffs, logic and pictures.',
    ],
    can: [
      'Make a notebook, retitle it, write notes in Markdown and move blocks up and down.',
      'Add blocks from other screens with their Add to notebook button.',
      'Copy as Markdown, save a .md file, or cut it into posts under Posts; each ends with a credit line unless Settings → Sharing turns it off.',
    ],
    tells: ['Everything you collected about one finding, in one place.', 'How it will read when shared, under Markdown.'],
    tryThis: { text: 'Click New notebook, give it a title, then click Add a note.', target: 'notebooks-new' },
  },
  'page.settings': {
    title: 'Settings',
    looking: ['Settings for the whole app: Appearance, Sharing, Enum names, Compare noise rules, Map, Storage, Updates and About.'],
    can: [
      'Pick a theme: light, dark, or Grimoire (dark stone, red and gold); the brush button at the top right switches it too. Menu position puts the menu on the left or across the top. Sharing turns the credit line on posts and pictures off or on.',
      'Rename [[enum]] values, change what Compare treats as [[noise]], and choose the game [[install]] each build uses.',
      'Remove what removed builds left behind, and turn the daily checks for a new version or d4data commit off or on.',
    ],
    tells: [
      'Which install the Map and Textures read for each build.',
      'Where the app keeps its data, and which version you run.',
    ],
    tryThis: { text: 'Look under Map and check that a game install is listed for your build.', target: 'settings-map' },
  },

  // ---- Compare views ----
  'compare.real': {
    title: 'Compare: Real changes',
    looking: [
      'Two [[build|builds]] side by side ([[compare]]): the older one before the arrow, the newer one after it.',
      'Real changes lists modified files with at least one change that is not formatting [[noise]], by [[group]].',
    ],
    can: [
      'Pick a group on the left, then a file, to see its fields and text, old against new.',
      'Filter by file name, or switch view with the tabs or the counts at the top.',
    ],
    tells: ['What the game makers actually changed in a patch.', 'How many files of each kind changed.'],
    tryThis: { text: 'Click a group on the left, then a file in the list next to it.', target: 'compare-groups' },
  },
  'compare.patterns': {
    title: 'Compare: Patterns',
    looking: [
      'Files with real changes, grouped into cards by their first few changes, so files edited the same way sit together.',
      'Above them, changed [[globalmarker|global markers]] and Odd one out cards: a marker that missed a change its siblings got.',
    ],
    can: [
      'Turn on Group by changed fields only to ignore the values.',
      'Turn on Show noise rules to see what was folded away as [[noise]].',
      'Click a file in a card to see its diff.',
    ],
    tells: [
      'The big edits of a patch, such as 40 files all getting the same new [[condition]].',
      'Files that were left out of such an edit.',
    ],
    tryThis: { text: 'Click a file inside one of the pattern cards to see what changed.', target: 'compare-patterns' },
  },
  'compare.markers': {
    title: 'Compare: Markers',
    looking: [
      '[[globalmarker|Global markers]] (entrances, waypoints, caches) that were added, removed or changed.',
      'Modified [[markerset|marker sets]]: things placed, removed or moved, and changed [[condition|conditions]] that switch a [[layer]] on.',
    ],
    can: [
      'Click a marker set to see its marker changes above its field diff.',
      'Use the map button to see a global marker where it stands.',
      'Turn on Show lights, decals, effects and baked data to see every change.',
    ],
    tells: ['What was put into or taken out of the world.', 'Which places now need a different condition to appear.'],
    tryThis: { text: 'Click a marker set in the Marker sets list.', target: 'compare-marker-sets' },
  },
  'compare.reports': {
    title: 'Compare: Reports',
    looking: [
      'Your [[watchlist|watch lists]] and six reference reports, picked from one menu.',
      'A watch list is a name pattern; its report sorts the matching files into new, changed, renamed, not diffed yet and removed.',
    ],
    can: [
      'Pick a report, or New watch list… to make your own pattern.',
      'Edit or delete a watch list with the buttons next to the menu.',
      'Click a file to see its diff, or open it.',
    ],
    tells: [
      'New files nothing [[reference|references]] yet: often content still to come.',
      'Files that became readable, or newly [[encrypted]].',
    ],
    tryThis: { text: 'Open the report menu and pick New files nothing references.', target: 'compare-report-picker' },
  },
  'compare.builds': {
    title: 'Compare: Across builds',
    looking: [
      'The older build against up to four others at once, one column each (for example live, a test realm and a release candidate).',
      'Rows are [[group|groups]]; each cell counts real changes, added files and removed files.',
    ],
    can: ['Tick the builds to show as columns.', "Click a cell to open that pair's changes for the group."],
    tells: ['Which build a change first appeared in.', 'Whether two newer builds changed the same files.'],
    tryThis: { text: 'Tick another build in the row at the top to add a column.', target: 'compare-across-builds' },
  },
  'compare.added': {
    title: 'Compare: Added',
    looking: ['Files that exist only in the newer [[build]], by [[group]].'],
    can: ['Pick a group on the left, or type part of a name in the filter.', 'Click a file, then Open in to read it in full.'],
    tells: [
      'What a patch brought in: new [[quest|quests]], items, places and text.',
      'Clues to upcoming content, since new files often arrive before anything uses them.',
    ],
    tryThis: { text: 'Type part of a name in Filter by file name.', target: 'compare-filter' },
  },
  'compare.removed': {
    title: 'Compare: Removed',
    looking: ['Files that were in the older [[build]] and are gone from the newer one, by [[group]].'],
    can: ['Pick a group or filter by name.', 'Click a file, then Open in (the older build) to read what it held.'],
    tells: ['What a patch took out of the game data.', 'Whether something was cut or only moved: check Renamed too.'],
    tryThis: { text: 'Click a file in the list, then Open in to read the old copy.', target: 'compare-change-list' },
  },
  'compare.renamed': {
    title: 'Compare: Renamed',
    looking: [
      'Files that kept their [[sno|SNO]] id but now have a different name or path.',
      'You get here from the Renamed count above the lists.',
    ],
    can: ['Click a file to see its old and new path, and any field changes.', 'Open either copy with its Open in button.'],
    tells: ['Which files were renamed rather than removed and added.', 'When only the letter case changed.'],
    tryThis: { text: 'Click a file in the list to see its old and new path.', target: 'compare-change-list' },
  },
  'compare.noise': {
    title: 'Compare: Format only',
    looking: [
      'Modified files whose changes are all formatting [[noise]], such as renumbered ids or rebaked data.',
      'Also files where only bookkeeping fields differ.',
    ],
    can: [
      'Click a file and turn on Show noise to see the hidden rows.',
      'Change what counts as noise in Settings, under Compare noise rules.',
    ],
    tells: [
      'Which files changed on disk without a change that matters for play.',
      'Whether a rule hides something it should not.',
    ],
    tryThis: { text: 'Click a file in the list to see why it counts as format only.', target: 'compare-change-list' },
  },
  'compare.pending': {
    title: 'Compare: Not diffed yet',
    looking: [
      'Modified files not yet compared field by field, so they are not sorted into real changes and format only.',
    ],
    can: [
      'Click Diff fields to compare them in the background (about a minute per 40,000 files).',
      'Leave the page meanwhile; the job keeps going.',
    ],
    tells: ['How much of the comparison is still to do.', 'That the counts in the other views are not final yet.'],
    tryThis: { text: 'Click Diff fields in the bar above the lists.', target: 'compare-diff-fields' },
  },
  'compare.all': {
    title: 'Compare: All',
    looking: [
      'Every file that differs between the two [[build|builds]]: added, removed, renamed and modified.',
      'Each row shows its status and, for modified files, how many changes are real and how many are [[noise]].',
    ],
    can: [
      'Pick other builds at the top, or swap older and newer.',
      'Filter by group and name; turn on Include art and audio groups to see those too.',
    ],
    tells: ['The full size of a patch.', 'Files the other views leave out.'],
    tryThis: { text: 'Pick a different older or newer build at the top.', target: 'compare-pick-builds' },
  },

  // ---- Detective tools ----
  'detective.near': {
    title: 'Detective: Nearby IDs',
    looking: [
      "The [[sno|SNO]] ids just before and after one file's id, whether the build exports those files or not.",
      'The export has no dates, but files made in the same batch get neighbouring ids.',
    ],
    can: [
      'Type an id or a file name and click Look.',
      'Pick a [[group]] to see only its ids.',
      'Pick an older build to mark the ids it did not have as New.',
    ],
    tells: [
      'What was made together with a file, such as the other parts of one event.',
      'Ids that exist but are not exported: possible hidden content.',
    ],
    tryThis: { text: 'Type an SNO id, such as 4242, and click Look.', target: 'detective-near-key' },
  },
  'detective.values': {
    title: 'Detective: Values',
    looking: [
      'Every [[file]] that holds one number, with the fields that hold it.',
      'Whole numbers match exactly; decimals match to six digits.',
    ],
    can: ['Type a number (or a hex value such as 0x1A2) and click Find.', 'Click a group chip to narrow the list, then open a file.'],
    tells: [
      'Where a value you saw in game (a cost, a cooldown, a chance) is set.',
      'Which files share the same tuning number.',
    ],
    tryThis: { text: 'Type a number, such as 4242, and click Find.', target: 'detective-values-number' },
  },
  'detective.triggers': {
    title: 'Detective: Triggers',
    looking: [
      'Every [[quest]] step ([[callback]]) sorted by the [[trigger|event]] it waits for: talk, pick up, kill, use a [[power]] and so on.',
      'Each row shows what it filters on, its quest, phase and [[condition]]. Event names are guesses.',
    ],
    can: [
      'Click an event type to list only those steps.',
      'Filter by parameter or by quest name.',
      'Pick an older build to see only new or changed steps.',
    ],
    tells: [
      'What a player must do to move a quest on, including secret steps.',
      'Which quests listen for one message or object.',
    ],
    tryThis: { text: 'Click one of the event type buttons to list only those steps.', target: 'detective-triggers-events' },
  },
  'detective.dangling': {
    title: 'Detective: Dangling references',
    looking: [
      '[[dangling|Dangling references]]: files this build points at but does not export, most referenced first.',
      'Each has a status: missing, [[encrypted]], replaced or not exported.',
    ],
    can: [
      'Click a status button to show only that kind.',
      'Filter by id, name or [[group]], and click a target to open its page.',
    ],
    tells: ['Content the game knows about but keeps locked or on its servers.', 'Hints of files still to come.'],
    tryThis: { text: 'Click the Encrypted in this build button to list only locked files.', target: 'detective-dangling-status' },
  },
  'detective.orphans': {
    title: 'Detective: Unreferenced files',
    looking: [
      '[[orphan|Unreferenced files]]: files no other file points at.',
      "A file's own [[stringlist|string list]] and [[gamebalance|GameBalance]] tables used through a [[gbid|GBID]] don't count.",
    ],
    can: [
      'Click a group chip to narrow the list.',
      'Include the groups the game seems to load by type (hidden at first).',
      'Open a file and check its Referenced by tab.',
    ],
    tells: [
      'Files that may be unused, cut or not hooked up yet.',
      'Not proof: the game loads some files on its own.',
    ],
    tryThis: { text: 'Click a file in the list to open it.', target: 'detective-orphans-list' },
  },
  'detective.coverage': {
    title: 'Detective: Map coverage',
    looking: [
      'Every [[world]] sorted by whether the Map can draw it: drawable, tiles linked, content only or nothing found.',
      'Also the tile [[layer|layers]] that no world reaches.',
    ],
    can: [
      'Click a status button to list only those worlds, and filter by name.',
      "Click Map to open a world, or File to open a layer's file.",
    ],
    tells: [
      'Which dungeons the server builds from tiles the export does not have.',
      'Tile layers no world uses: possibly unused or upcoming areas.',
    ],
    tryThis: { text: 'Click Layers no world reaches to list the unused tile layers.', target: 'detective-coverage-status' },
  },

  // ---- file page tabs ----
  'entity.summary': {
    title: 'File: Summary',
    looking: [
      'This [[file]] at a glance: what it is, what its text says, its logic in short, where it is placed and what links to it.',
      'Each card shows the first few items of a longer list.',
    ],
    can: [
      'Click a chip to open that file.',
      'Use the button in a card’s corner to open the tab with the whole list.',
      'Press A to come back here from any tab.',
    ],
    tells: [
      'Whether the file is used, placed or gated, before you read its fields.',
      'Which tab to open next.',
    ],
    tryThis: { text: 'Click the button in the corner of a card to see its whole list.', target: 'entity-summary-cards' },
  },
  'entity.fields': {
    title: 'File: Fields',
    looking: [
      'The [[file]] as a tree of fields, opened one level at a time.',
      '[[reference|References]] to other files are chips; a chip also says when its target is [[encrypted]], replaced or missing.',
    ],
    can: [
      'Open and close branches, or all of them with the buttons at the top.',
      'Turn on Hide technical fields to skip bookkeeping.',
      'Click a chip to open that file.',
    ],
    tells: ['Every setting the game data holds for this file.', 'Which files it links to, and from where in the file.'],
    tryThis: { text: 'Turn on Hide technical fields in the bar above the tree.', target: 'entity-fields-toolbar' },
  },
  'entity.fields.markerset': {
    title: 'Marker set: Fields',
    looking: [
      'A [[markerset|marker set]]: a list of [[marker|markers]], each one thing placed in a [[scene]] or zone, with its position.',
      "Opened at one marker, a panel above the tree shows that marker's [[condition|conditions]], lock and linked markers.",
    ],
    can: [
      'Open a marker to see what it places and where.',
      'Click a chip to open the [[actor]] or file a marker places.',
      'Close the marker panel to see the whole set.',
    ],
    tells: ['What a place contains and how it is laid out.', 'When a marker appears, from its conditions.'],
    tryThis: { text: 'Turn on Hide technical fields to see just the markers.', target: 'entity-fields-toolbar' },
  },
  'entity.refs': {
    title: 'File: References',
    looking: [
      'Everything this file points at: other files, table rows and text, grouped by kind.',
      'Each entry shows the fields that hold it and how many times.',
    ],
    can: [
      'Filter by name, [[group]] or field.',
      'Click an entry to open it; this tab stays open, so you can hop from file to file.',
      'For a line of text, see which other files use it too.',
    ],
    tells: ['What this file depends on.', 'Which links lead to files that are [[encrypted]] or missing.'],
    tryThis: { text: 'Type a group name, such as Quest, in the filter box.', target: 'entity-refs-filter' },
  },
  'entity.in': {
    title: 'File: Referenced by',
    looking: [
      'Every file that points at this one, grouped by [[group]] and by kind of link.',
      'A [[gamebalance|GameBalance]] table can also list them by row.',
    ],
    can: [
      'Open a group to see its files and the fields that hold the link.',
      'Click a file to open it; this tab stays open as you hop.',
    ],
    tells: [
      'Where this file is used, and how widely.',
      'An empty list means an [[orphan|unreferenced file]], perhaps unused.',
    ],
    tryThis: { text: 'Click a group heading to open its list of files.', target: 'entity-in-groups' },
  },
  'entity.strings': {
    title: 'File: Strings',
    looking: [
      'The text that belongs to this file (names, descriptions, dialogue) from its [[stringlist|string lists]].',
      "Each row is a [[label]] and its text, with the game's colours and icons drawn.",
    ],
    can: [
      'Turn on Show raw markup to see the text exactly as stored.',
      'Click an item named in the text to open it.',
      'Click a linked string list to open it.',
    ],
    tells: ['What players read in game for this file.', 'Text that exists but may never be shown.'],
    tryThis: { text: 'Turn on Show raw markup to see the colour and icon codes.', target: 'entity-strings-toolbar' },
  },
  'entity.logic': {
    title: 'File: Conditions',
    looking: [
      'The [[condition|conditions]] inside this file, read as plain sentences: "All of", "Any of", "None of".',
      'Below them, the condition files it uses.',
    ],
    can: [
      'Expand a condition that uses another one, in place.',
      'Turn on Show fields to see the raw values behind each line.',
      'Add the logic to a notebook as text.',
    ],
    tells: [
      'When this thing is active, visible or allowed.',
      'Names marked ? are guesses; hover one to see its number.',
    ],
    tryThis: { text: 'Turn on Show fields in the bar at the top.', target: 'entity-logic-toolbar' },
  },
  'entity.logic.condition': {
    title: 'Condition: Logic',
    looking: [
      'This [[condition]] as a tree of plain sentences: "All of", "Any of", "None of", then each test in words.',
      'Tests check things such as a quest state, a season or a [[variable]].',
    ],
    can: [
      'Expand a test that uses another condition, in place.',
      'Turn on Show fields to see the raw values.',
      'Add it to a notebook as text.',
    ],
    tells: [
      'Exactly what must be true for this condition to pass.',
      'Names marked ? are guesses: hover one for its number, and rename it in Settings, under Enum names.',
    ],
    tryThis: { text: 'Turn on Show fields to see the values behind each line.', target: 'entity-logic-toolbar' },
  },
  'entity.logic.quest': {
    title: 'Quest: Quest flow',
    looking: [
      "A diagram of the [[quest]]'s phases and the links between them.",
      'Below it, one card per phase: its journal text, the steps ([[callback|callbacks]]) it waits for and the phase each leads to.',
    ],
    can: [
      'Click a phase in the diagram to jump to its card.',
      'Click a [[condition]] chip to read it.',
      'Add the flow to a notebook as text.',
    ],
    tells: ['What a player must do, in order, to finish the quest.', 'What starts it and which quests must come first.'],
    tryThis: { text: 'Click a box in the diagram to jump to that phase.', target: 'entity-quest-diagram' },
  },
  'entity.logic.world': {
    title: 'World: How do I get in?',
    looking: [
      'The ways into this [[world]]: portals that lead here, where they stand and where you arrive.',
      'Also the [[marker|markers]], [[quest|quests]] and [[condition|conditions]] that name it.',
    ],
    can: [
      'Click Open this world to see it on the Map.',
      "Click a portal's map button to see where it stands.",
      'Open the conditions that make a portal visible or usable.',
    ],
    tells: [
      'How players reach this place, and what unlocks it.',
      'No way in can mean an unused world, or one a server script opens.',
    ],
    tryThis: { text: 'Click Open this world to see it on the Map.', target: 'entity-world-open' },
  },
  'entity.places': {
    title: 'File: Placements',
    looking: [
      'Where this file is put into the game world.',
      '[[globalmarker|Global markers]] with world positions, and [[markerset|marker sets]] whose [[marker|markers]] place it, with their [[condition|conditions]].',
    ],
    can: [
      'Click a map icon to open the Map there, with a pin.',
      'Click a #number to open the marker set at that marker.',
      'Click a condition chip to read when it appears.',
    ],
    tells: ['Where in the world you can find this thing.', 'When it shows up, and what it is linked from.'],
    tryThis: { text: 'Click a map icon next to a position to open the Map there.', target: 'entity-places-map' },
  },
  'entity.places.markerset': {
    title: 'Marker set: Placements',
    looking: [
      'Where this [[markerset|marker set]] itself is used.',
      '[[globalmarker|Global markers]] that name it, and other marker sets with a marker that places it.',
    ],
    can: [
      'Click a map icon to open the Map at a position.',
      'Click a #number to open the outer marker set at that marker.',
      'Read the [[condition|conditions]] that switch it on.',
    ],
    tells: ['Which [[world]] or [[scene]] this set ends up in.', 'Whether it is used at all: an empty tab is a clue.'],
    tryThis: { text: 'Click a map icon next to a position to open the Map there.', target: 'entity-places-map' },
  },
  'entity.model': {
    title: 'File: Model',
    looking: [
      'The 3D model of this [[actor]] or appearance, read from your game [[install]].',
      'For an actor, the appearance it uses is shown above as a chip.',
    ],
    can: [
      'Drag to orbit, right-drag to pan, scroll to move in.',
      'Switch the detail level, show effect shells, and click Reset view.',
      'Click a [[texture]] chip to open the image.',
    ],
    tells: ['What this thing looks like in game.', 'How detailed the model is: parts, vertices and triangles.'],
    tryThis: { text: 'Click Reset view to frame the whole model.', target: 'entity-model-reset' },
  },
  'entity.history': {
    title: 'File: History',
    looking: [
      'This file in every indexed [[build]], oldest first.',
      'Between two builds, a step shows what changed: added, removed or which fields.',
    ],
    can: ['Turn on Show noise to see formatting changes too.', 'Turn on Show unchanged steps to see every build.'],
    tells: [
      'When the file first appeared, and in which patch it changed.',
      'Whether it was ever [[encrypted]] or missing.',
    ],
    tryThis: { text: 'Turn on Show unchanged steps in the bar at the top.', target: 'entity-history-bar' },
  },
  'entity.raw': {
    title: 'File: Raw',
    looking: ['The file exactly as exported: its JSON text, line by line, coloured for reading.'],
    can: ['Jump to a line with Go to line.', 'Select lines and add them to a notebook as a snippet.'],
    tells: ['Every value, with nothing hidden or renamed.', 'The exact text to quote when you share a finding.'],
    tryThis: { text: 'Type a line number in Go to line and click Go.', target: 'entity-raw-goto' },
  },
  'entity.graph': {
    title: 'File: Graph',
    looking: ['A picture of links starting from this [[file]]: each dot is a file, each line a [[reference]].'],
    can: [
      'Double-click a dot to expand it; click one to see its details at the side.',
      'Change Depth, direction and [[group|groups]], or hide art.',
      'Find a path to another file, or save the picture.',
    ],
    tells: ['What this file is connected to, a few steps out.', 'How it links to another file you name.'],
    tryThis: { text: 'Set Depth to 2 to see files two steps away.', target: 'graph-depth' },
  },
};
