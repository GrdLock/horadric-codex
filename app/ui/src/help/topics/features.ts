// Help topics for the secret-hunting tools, added as each tool lands. Invented examples only.
import type { HelpTopic } from '../types';

export const FEATURE_TOPICS: Record<string, HelpTopic> = {
  'detective.variables': {
    title: 'Variables',
    looking: [
      'Every [[variable|designer variable]]: a counter, flag or timer the game keeps on a character.',
      'Its table, how it is kept and reset, and the files that read it.',
    ],
    can: [
      'Filter by name, table or flag, and sort by any column.',
      'Pick an older build to see what is new or changed.',
      'Click a row to see all of its fields.',
    ],
    tells: [
      '"Nothing reads it": no file in this build checks the variable. The server may still use it.',
      '"Rare reset value": a timer few other variables share, like 4242.',
    ],
    tryThis: { text: 'Pick "Nothing reads it" in the flag list.', target: 'variables-flag' },
  },
  'detective.servertext': {
    title: 'Server text',
    looking: [
      'Lines from [[stringlist|string lists]] that belong to no file of their own, such as messages shown on screen.',
      'For each line: its [[label]], its text and the files that use it.',
    ],
    can: [
      'Show only lines with no sender, or only blank templates like "{param1}: {param2}".',
      'Pick an older build to see only the lines added since.',
      'Click a file to open it.',
    ],
    tells: [
      '"No sender": nothing in the game files names the line, so the server must send it if players ever see it.',
      'Which build a line first appeared in.',
    ],
    tryThis: { text: 'Pick an older build under "New since" to see lines added since then.', target: 'servertext-new-since' },
  },
  'detective.calendar': {
    title: 'Calendar',
    looking: [
      'Everything that depends on the real-world clock: season tests, days and dates, events, and timers.',
      'For each: what it is, the file it lives in, and what uses it.',
    ],
    can: [
      'Pick one kind with the tabs, or type part of a name.',
      'Show only timers with a rare reset value.',
      'Click a row to open its file or table row.',
    ],
    tells: [
      'Which [[condition|conditions]] switch with the season, such as an invented Season 99.',
      'Files named after a day or an event. These are found by name only, and the list says so.',
    ],
    tryThis: { text: 'Click the Timers tab to see variables with an unusual reset time.', target: 'calendar-kinds' },
  },
  'detective.emotes': {
    title: 'Emotes',
    looking: [
      'Quest [[callback|steps]] that wait for a player to use an [[emote]], with where to stand and what happens next.',
      'Steps unlocked by a [[condition]] about emotes, spelled out.',
    ],
    can: [
      'Click an emote to see only its steps, or switch on "Show every emote".',
      'Open the map at the spot where the player has to stand.',
      'Click a quest or condition to open it.',
    ],
    tells: [
      'An invented "TestWave" step: stand at a marker, wave, and the next phase starts.',
      'Emotes with no listener at all: if anything reacts to them in the game, the server decides it.',
    ],
    tryThis: { text: 'Click one of the emote buttons to see only its steps.', target: 'emotes-list' },
  },
  'detective.tripwires': {
    title: 'Tripwires',
    looking: [
      'Your [[tripwire|tripwires]]: facts you asked to hear about when they stop being true.',
      'Each is checked on the newest [[build]]; the build before it is shown beside it for comparison.',
    ],
    can: [
      'Click New tripwire and fill in the sentence, such as "Tell me when the files referencing Item/Test_Gem stop being 0".',
      'Use the eye button on a file, a GameBalance row or a selected field to start one there.',
      'Edit why you set it, or remove it.',
    ],
    tells: [
      '"Changed": the fact is no longer true; the found column shows both builds.',
      'A warning badge: the app could not check it (the file is too large, or its folder is gone).',
    ],
    tryThis: { text: 'Click New tripwire and pick "the logic of" for a quest.', target: 'tripwires-new' },
  },
  'detective.dormant': {
    title: 'Dormant interactables',
    looking: [
      'Placed [[gizmo|gizmos]], portals and [[globalmarker|global markers]] that wait on a [[condition]].',
      'A verdict for each, with the evidence behind it.',
    ],
    can: [
      'Pick a verdict with the tabs.',
      'Show only rows new since an older build, or only names on a [[watchlist|watch list]].',
      'Open the map at the spot, or click a name to open its file.',
    ],
    tells: [
      `"Can't be met yet": the files rule it out, like a keyed dungeon test for an invented Test_World no key list holds.`,
      `"The server decides": a variable or state the client never sets.`,
      '"Nothing in the client rules it out": only player or game tests. Not a promise.',
    ],
    tryThis: { text: `Click the "Can't be met yet" tab and read why each row is there.`, target: 'dormant-verdicts' },
  },
  'detective.cipher': {
    title: 'Cipher bench',
    looking: [
      'Ways of reading the Chat Gem’s codes (or any numbers), in four steps that fold away.',
      'At the top: the recipe as one sentence, how many versions it covers, about how long they take, and Run.',
    ],
    can: [
      'Import Chat Gem lines as pasted or from a file: each code once, other lines skipped. Tick "Try all" to test every choice.',
      'Read them as a book cipher, running key, letter swap, list lookup, numbers or map walk, or reorder first.',
      'Mark runs "ruled out" or "worth a look"; export them to share.',
    ],
    tells: [
      '"Reads like English" runs from 0 (random letters) to 100 (real text).',
      '"Beats control": it scores above every [[control]] run on shuffled codes. Without that, a high score is likely luck.',
    ],
    tryThis: { text: 'Paste 1-1-1 2-1-1 3-1-1, add a short text of your own and press Run.', target: 'cipher-codes' },
  },
  'entity.versions': {
    title: 'File: Versions',
    looking: [
      '[[marker|Markers]] that stand on the same spot but show under different [[condition|conditions]], so the game picks one.',
      'Each version side by side: the rule that picks it, its condition chips and its full text.',
    ],
    can: [
      'Click a condition chip to read it in full.',
      'Click a name to open that actor or [[markerset|marker set]].',
    ],
    tells: [
      'Books and signs that read differently depending on what the character did, like an invented Test_Journal with one page per choice.',
      'Doors or portals swapped by a quest state.',
    ],
    tryThis: { text: 'Click a condition chip under a version to read when it shows.', target: 'entity-versions' },
  },
  'map.world': {
    title: 'Map: a whole world',
    looking: [
      'A [[world]] drawn from its tiles, with every [[globalmarker|global marker]] on it (portals, waypoints, caches).',
      'Your pin layers, if any are on.',
    ],
    can: [
      'Click a marker for its card: where it leads and the [[condition|conditions]] that show it.',
      'Click anywhere else to open the tiles around that spot; pick how many with the size list.',
      'Find a place by name, or add a picture of the map to a notebook.',
    ],
    tells: ['Where things sit across the whole world, including corners players never reach.'],
    tryThis: { text: 'Pick a size, then click a spot on the map to open the area around it.', target: 'map-find-place' },
  },
  'map.area': {
    title: 'Map: an area',
    looking: [
      'The tiles around one spot (or one [[scene]]) with everything placed on them, in 2D or 3D.',
      'In the panel on the right, the [[layer|layers]] and [[markerset|marker sets]] of the area, each with a switch.',
    ],
    can: [
      'Turn layers and marker sets on and off; some only show under a [[condition]].',
      'Click a marker or model to see what it is and open its file.',
      `Use What's near this? and the History button to see what sits around a spot and how the area changed.`,
    ],
    tells: ['Which parts of an area appear only for a quest, an event or a season.'],
    tryThis: { text: 'Open the History of this area to see what changed here, build by build.', target: 'map-area-history' },
  },
  'map.dungeon': {
    title: 'Map: a world built by the server',
    looking: [
      'A [[world]] with no fixed tiles: the server puts it together from a set of tiles each time.',
      'The tiles it can use, its rules, and every way in found in the files.',
    ],
    can: [
      'Open any tile to see it on its own, with its layers.',
      'Click an entrance to see where it stands on its world map.',
      'Open the world file for the raw rules.',
    ],
    tells: ['What a dungeon can be made of, and how players reach it.'],
    tryThis: { text: 'Click a tile in the list to open it on its own.' },
  },
  'map.history': {
    title: 'History of this area',
    looking: [
      'The area on screen in every indexed [[build]], oldest first: how many [[marker|markers]] it holds and what kinds.',
      'Between two builds: "No change", or what was added, removed or moved, per [[markerset|marker set]].',
    ],
    can: ['Read the nID of each added or removed marker, then open its set at that marker.'],
    tells: ['Whether a patch touched a spot you are watching, like an invented Test_Shrine that gained one marker.'],
    tryThis: { text: 'Read the badge between two builds: it says whether anything changed.', target: 'area-history' },
  },
  'map.near': {
    title: `What's near this?`,
    looking: [
      `Everything placed within a radius of a spot, on every [[layer|layer]] and zone set, even ones the map starts with off.`,
      'Distance across, height above or below, the layer, and its [[condition|gate conditions]].',
    ],
    can: [
      'Change the radius (up to 60 m).',
      'Click a name to open that [[actor]] or [[markerset|marker set]].',
      'Add the list to a notebook as a table.',
    ],
    tells: [
      'Hidden objects next to a landmark, like an invented Test_Chest under a bridge.',
      'What an object faces: things lying along its facing line.',
    ],
    tryThis: { text: 'Change the radius and watch the list grow.', target: 'near-spot' },
  },
  'map.pins': {
    title: 'Your pins',
    looking: [
      'Layers of your own rows drawn on the map: one column names a spot, the other columns are your notes.',
      `A spot can be a stronghold, waypoint, place or [[actor|actor]] by its in-game name, a [[file|file]] (an SNO or Group/Name), or coordinates in the open world.`,
    ],
    can: [
      'Paste rows or open a CSV or TSV file, then review rows that matched several spots or none.',
      'Colour, label or connect pins by one of your columns.',
      'Export a layer as one file to share, and import one.',
    ],
    tells: [
      'Where a list of places from a guide or a spreadsheet sits, such as an invented route through Test Keep.',
      'Which rows the game data has no spot for.',
    ],
    tryThis: { text: 'Click New, paste a few place names and press Next.', target: 'map-pins' },
  },
  'textures.captures': {
    title: 'Texture captures',
    looking: [
      `A capture records which version of every [[texture]] your [[install]] holds (its content key), plus small copies of the textures you watch.`,
      'Comparing two captures lists the textures that changed, were added or removed between them.',
    ],
    can: [
      'Take a capture now, and another after the next patch.',
      'Pick which textures keep copies: name patterns, or Keep copies in captures on one texture.',
      'Click a changed texture with copies to swipe, blink or set the two side by side, with changed parts outlined.',
    ],
    tells: [
      'Which images a patch quietly changed, like an invented test_map_a that gained a mark.',
      'Where in the picture it changed.',
    ],
    tryThis: { text: 'Click Take a capture, then come back after the next patch.', target: 'texture-capture-take' },
  },
  'textures.symbols': {
    title: 'Symbols',
    looking: [
      'Tools for reading symbols drawn in a [[texture]]: turn, flip, invert or add contrast to the view.',
      'A glyph map pairs symbols you marked with the letters you typed for them.',
    ],
    can: [
      'Drag over one symbol and type its letter; repeat for each symbol.',
      'Read this texture: every shape gets the letter of its closest mark, or a red ? when nothing is close.',
      'Save a glyph map on this PC, or export it as one file to share.',
    ],
    tells: [
      'What an invented rune strip says once each rune has a letter.',
      'Which symbols nobody has marked yet.',
    ],
    tryThis: { text: 'Open a texture, click Symbols and drag over one symbol.', target: 'texture-symbols' },
  },
  'entity.unusual': {
    title: 'File: Unusual',
    looking: [
      'What sets this [[file|file]] apart from the rest of its [[group|group]], one card per finding: a big number, a sentence and links.',
      `Rare fields few files fill in, words almost no other text uses, and lists sized unlike its closest siblings'.`,
    ],
    can: [
      'Click a name on a card to open the other files that share the rare field or word.',
      'Open a sibling to compare the two side by side.',
    ],
    tells: [
      'An item with a field only a handful of others set, like an invented Test_Gem with a forced affix.',
      'A word used once in the whole game, next to a related word used once somewhere else.',
    ],
    tryThis: { text: 'Click a name on a rare-field card to see the other files that set it.', target: 'entity-unusual' },
  },
};
