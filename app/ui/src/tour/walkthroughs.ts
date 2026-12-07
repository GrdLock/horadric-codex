// The three walkthroughs: a beginner follows a real hunt, step by step, through the user's own index.
//
// Owner-approved exception (2026-12-06) to "no game names in the repo": this file, and only this file, may hold the
// in-game names a player would type or see for these three secrets and the internal names of the files each step
// opens. No other game text (descriptions, flavour text), no numbers or coordinates from the data, and no game names
// in tests, docs or help. Files are resolved through the index when a walkthrough starts; steps find things the way
// a user would (search, then follow the links) and name an internal file only where a step must land on one exact file.
import type { Tour, TourStep } from './tour';

const RECAP_LINES = [
  'You searched a name you knew.',
  'You opened the file and read its Summary.',
  'You read what gates the way in.',
  'You followed the links to the next clue.',
];

function recap(text: string): TourStep {
  return { target: '', title: 'That’s the method', text, recap: RECAP_LINES };
}

// ---- A. The Secret Cow Level: "How do you get in?" ----

const COW_FINALE_AREA = 'LevelArea/OWCSMP_Finale';
const COW_FINALE = 'World/OWCSMP_Finale';
const COW_PORTAL = 'Actor/OWCSMP_Portal';
const COW_CHOICE = 'Condition/Frac_Prologue_SecretChoice';
const COW_BOOK = 'Actor/OWCSMP_Book_00';
const COW_SECOND = 'World/OWCSMP_Cow';

const cow: Tour = {
  id: 'cow',
  title: 'The Secret Cow Level',
  learn: 'How do you get in? Search, the file page, How do I get in?, conditions, variables and versions.',
  minutes: 5,
  needs: [COW_FINALE_AREA, COW_FINALE, COW_PORTAL, COW_CHOICE, COW_BOOK, COW_SECOND],
  steps: [
    {
      target: 'search',
      kind: 'do',
      title: 'Search for it by name',
      todo: 'Click the search box at the top, type The Secret Cow Level and press Enter.',
      text: 'A name you saw in the game is always a good place to start.',
      done: { path: '/search', q: 'cow level' },
      doIt: { to: '/search', q: 'The Secret Cow Level' },
      expect: 'the search box at the top',
    },
    {
      target: 'search-results',
      row: COW_FINALE_AREA,
      kind: 'do',
      place: { to: '/search', q: 'The Secret Cow Level', match: 'cow level' },
      skipWhen: { file: COW_FINALE_AREA },
      title: 'Read the results',
      todo: 'Click the highlighted result: LevelArea OWCSMP_Finale.',
      text: 'In-game names come first, then parts of file names. No World is listed: both of its worlds are titled ???, so the name lives on the level areas.',
      why: 'Secrets often hide their own name. Coming in through a neighbouring file is the usual way round.',
      done: { file: COW_FINALE_AREA },
      expect: 'the result for LevelArea OWCSMP_Finale',
    },
    {
      target: 'refs-in',
      row: COW_FINALE,
      kind: 'do',
      place: { file: COW_FINALE_AREA, tab: 'in' },
      title: 'Follow a link backwards',
      todo: 'Click the highlighted file: World OWCSMP_Finale.',
      text: 'This is the level area’s Referenced by tab: every file with a [[reference]] to this one. A World lists the level areas it is made of.',
      done: { file: COW_FINALE },
      expect: 'World OWCSMP_Finale in the Referenced by list',
    },
    {
      target: 'summary-what',
      place: { file: COW_FINALE },
      title: 'The Summary',
      text: 'Every file opens on its Summary: what it is, how to get in, where it is placed and what links to it. This [[world]] is the level itself.',
      expect: 'the Summary’s What it is card',
    },
    {
      target: 'entrances-portals',
      row: COW_PORTAL,
      place: { file: COW_FINALE, tab: 'logic' },
      title: 'How do I get in?',
      text: 'This tab lists every way into a world. One portal leads here, a [[globalmarker|global marker]] standing at Mount Hefaetrus East Face.',
      why: 'A portal record proves a way in exists, even if you have never seen it in the game.',
      expect: 'the portal into this world',
    },
    {
      target: 'portal-conditions',
      row: COW_PORTAL,
      pick: COW_CHOICE,
      kind: 'do',
      place: { file: COW_FINALE, tab: 'logic' },
      title: 'What gates the portal',
      todo: 'Click the highlighted condition: Frac_Prologue_SecretChoice.',
      text: 'A portal’s [[condition|conditions]] decide when it shows (visible when) and when you can use it (usable when). Here both are this one.',
      done: { file: COW_CHOICE },
      expect: 'the portal’s conditions',
    },
    {
      target: 'condition-tree',
      place: { file: COW_CHOICE, tab: 'logic' },
      title: 'Read the condition',
      text: 'Read it like a sentence: the player [[variable]] PrologueMoo is set, and no secret-level keyed dungeon is running. A variable is a note the game keeps on your character.',
      why: 'Variables are how the game remembers what you did. Find what sets one and you have found the trigger.',
      expect: 'the condition’s tests',
    },
    {
      target: 'variables-rows',
      row: 'PrologueMoo',
      place: { to: '/detective', search: { tool: 'variables', text: 'PrologueMoo' } },
      title: 'Who reads the variable',
      text: 'Detective → Variables lists every variable with the files that read it. Two conditions read PrologueMoo: the one you opened, and one for when it isn’t set.',
      expect: 'the PrologueMoo row',
    },
    {
      target: 'versions',
      place: { file: COW_BOOK, tab: 'versions' },
      title: 'One spot, several versions',
      text: 'Versions shows things placed on one spot that take turns by condition. Several Outcast’s Journal books share this spot; one of them only appears after the moo.',
      why: 'When a text has versions, the rare one is usually the clue.',
      expect: 'the versions of the journal',
    },
    {
      target: 'show-portal',
      row: COW_PORTAL,
      kind: 'do',
      place: { file: COW_FINALE, tab: 'logic' },
      title: 'See it on the map',
      todo: 'Click the highlighted button: Show where the portal stands.',
      text: 'The map opens around the portal, with it selected and its conditions beside it. The next step brings you back.',
      done: { path: '/map' },
      doIt: 'click',
      expect: 'the Show where the portal stands button',
    },
    {
      target: 'dungeon-keys',
      place: { file: COW_SECOND, tab: 'logic' },
      title: 'The second door',
      text: 'World OWCSMP_Cow is the other half. Its portal shows only while a secret-level keyed dungeon runs there, and the dungeon type’s key list names the sigil that starts one.',
      why: 'A key list says which item opens which world. A world in no list can’t be opened yet.',
      expect: 'the dungeon type’s key list',
    },
    recap('You found a hidden level from its name alone. The same four moves work for any secret:'),
  ],
};

// ---- B. Whimsyshire: "Find a door that isn't open yet" ----

const WHIMSY_POTION = 'Item/S15_Playhouse_Portal_Potion';
const WHIMSY_WORLD = 'World/S15_Playhouse';
const WHIMSY_SEASON_PORTAL = 'Actor/S15_Portal_Dungeon_Generic_Invisible';
const WHIMSY_PORTAL = 'Actor/S15_Playhouse_Portal';
const WHIMSY_HORSE = 'World/OWCSMP_Horse';
const KEY_TABLE = 'GameBalance/KeyedDungeonTypes';

const whimsy: Tour = {
  id: 'whimsy',
  title: 'Whimsyshire',
  learn: 'Find a door that isn’t open yet: item to world, season gates, dormant portals, the map and tripwires.',
  minutes: 5,
  needs: [WHIMSY_POTION, WHIMSY_WORLD, WHIMSY_SEASON_PORTAL, WHIMSY_PORTAL, WHIMSY_HORSE, KEY_TABLE],
  steps: [
    {
      target: 'search',
      kind: 'do',
      title: 'Start from an item',
      todo: 'Click the search box at the top, type Liquid Rainbow and press Enter.',
      text: 'Items are often the first clue to a hidden place.',
      done: [{ path: '/search', q: 'rainbow' }, { file: WHIMSY_POTION }],
      doIt: { to: '/search', q: 'Liquid Rainbow' },
      expect: 'the search box at the top',
    },
    {
      target: 'search-results',
      row: WHIMSY_POTION,
      kind: 'do',
      place: { to: '/search', q: 'Liquid Rainbow', match: 'rainbow' },
      skipWhen: { file: WHIMSY_POTION },
      title: 'Open the item',
      todo: 'Click the highlighted result: Item S15_Playhouse_Portal_Potion.',
      text: 'The internal name already hints at what it does: it is a portal.',
      done: { file: WHIMSY_POTION },
      expect: 'the result for the item',
    },
    {
      target: 'history',
      optional: 'twoBuilds',
      place: { file: WHIMSY_POTION, tab: 'history' },
      title: 'What changed between builds',
      text: 'History shows one file across every build you indexed. If your builds span the patch that added it, its stack size changes here.',
      why: 'A small change in a patch is often the first public sign that new content is coming.',
      expect: 'the item’s History',
    },
    {
      target: 'search',
      kind: 'do',
      title: 'Search the place',
      todo: 'Click the search box at the top, type Whimsyshire and press Enter.',
      text: 'Several files share that name: a level area, some actors and a World.',
      done: { path: '/search', q: 'whimsy' },
      doIt: { to: '/search', q: 'Whimsyshire' },
      expect: 'the search box at the top',
    },
    {
      target: 'search-results',
      row: WHIMSY_WORLD,
      kind: 'do',
      place: { to: '/search', q: 'Whimsyshire', match: 'whimsy' },
      title: 'Open the World',
      todo: 'Click the highlighted result: World S15_Playhouse.',
      text: 'The World is the place itself; the other results are parts of it.',
      done: { file: WHIMSY_WORLD },
      expect: 'the result for World S15_Playhouse',
    },
    {
      target: 'portal-conditions',
      row: WHIMSY_SEASON_PORTAL,
      place: { file: WHIMSY_WORLD, tab: 'logic' },
      title: 'A season gate',
      text: 'One portal leads in, in Gea Kul. It is enabled by Season_Active_Season15, so it only works while that season runs. That is a season gate.',
      why: 'A season gate means the content is finished and waiting for its date.',
      expect: 'the portal’s conditions',
    },
    {
      target: 'search-results',
      row: WHIMSY_PORTAL,
      kind: 'do',
      place: { to: '/search', q: 'Whimsyshire', match: 'whimsy' },
      title: 'The other portal',
      todo: 'Click the highlighted result: Actor S15_Playhouse_Portal.',
      text: 'Back in the results there is a second portal with the same name.',
      done: { file: WHIMSY_PORTAL },
      expect: 'the result for Actor S15_Playhouse_Portal',
    },
    {
      target: 'placements-global',
      row: WHIMSY_HORSE,
      kind: 'do',
      place: { file: WHIMSY_PORTAL, tab: 'places' },
      title: 'Where it is placed',
      todo: 'Click the highlighted world: OWCSMP_Horse.',
      text: 'Placements lists every spot an actor is put in the world. This portal stands on Scylara and leads to World OWCSMP_Horse, not to Whimsyshire.',
      done: { file: WHIMSY_HORSE },
      expect: 'the world this portal leads to',
    },
    {
      target: 'dungeon-keys',
      place: { file: WHIMSY_HORSE, tab: 'logic' },
      title: 'A door with no key',
      text: 'Its portal shows only while a secret-level keyed dungeon runs in this world (Condition OWCSMP_Horse). But no key list names this world, so nothing in the game can open it yet.',
      why: 'A door with no key is the classic sign of content that is placed but not switched on.',
      expect: 'the dungeon type’s key list',
    },
    {
      target: 'dormant-rows',
      row: WHIMSY_PORTAL,
      place: { to: '/detective', search: { tool: 'dormant', verdict: 'blocked', text: 'S15_Playhouse_Portal' } },
      title: 'Found without a name',
      text: 'Detective → Dormant interactables lists placed things that wait on a condition. This portal sits under Can’t be met yet, with the evidence. You could have found it here without knowing any name.',
      expect: 'the portal’s row',
    },
    {
      target: 'show-portal',
      row: WHIMSY_PORTAL,
      kind: 'do',
      place: { file: WHIMSY_HORSE, tab: 'logic' },
      title: 'See it on the map',
      todo: 'Click the highlighted button: Show where the portal stands.',
      text: 'On the map, the selected portal’s card has What’s near this?, which lists everything placed around it, even on layers that are off.',
      done: { path: '/map' },
      doIt: 'click',
      expect: 'the Show where the portal stands button',
    },
    {
      target: 'row-watch',
      place: { file: KEY_TABLE, row: 'NightmareDungeon_SecretLevels' },
      action: 'Open Watch this',
      title: 'Hear when it opens',
      text: 'This is the key list that would open it. Watch this sets a [[tripwire]]: after each index the app checks the list and tells you the day the world is added. Nothing is saved until you confirm.',
      expect: 'the row’s Watch this button',
    },
    recap('You found a door nobody can open yet, and set a tripwire for the day it opens. The method:'),
  ],
};

// ---- C. The Unlucky Council: "Read an entry requirement" ----

const UNLUCKY_ACHIEVEMENT = 'Achievement/X2_Hidden_UnluckyCouncil';
const UNLUCKY_WORLD = 'World/Unlucky_Council';
const UNLUCKY_PORTAL = 'Actor/Portal_Unlucky';
const UNLUCKY_ENTRY = 'Condition/Unlucky_Council_EntryReq';
const UNLUCKY_BUFF = 'Power/SMP_WishingWell_Ring';
const UNLUCKY_AFFIX = 'Affix/SMP_WishingWell_Ring';
const UNLUCKY_RING = 'Item/SMP_WishingWell_Ring';
const UNLUCKY_QUEST = 'Quest/DSQ_Unlucky_Council';

const unlucky: Tour = {
  id: 'unlucky',
  title: 'The Unlucky Council',
  learn: 'Read an entry requirement: achievements, the path finder, conditions, items, the graph, triggers and notebooks.',
  minutes: 5,
  needs: [UNLUCKY_ACHIEVEMENT, UNLUCKY_WORLD, UNLUCKY_PORTAL, UNLUCKY_ENTRY, UNLUCKY_BUFF, UNLUCKY_AFFIX, UNLUCKY_RING, UNLUCKY_QUEST],
  steps: [
    {
      target: 'search',
      kind: 'do',
      title: 'Search a word',
      todo: 'Click the search box at the top, type Unlucky and press Enter.',
      text: 'One word is enough: search matches any part of a name or a text.',
      done: [{ path: '/search', q: 'unlucky' }, { file: UNLUCKY_ACHIEVEMENT }],
      doIt: { to: '/search', q: 'Unlucky' },
      expect: 'the search box at the top',
    },
    {
      target: 'search-results',
      row: UNLUCKY_ACHIEVEMENT,
      kind: 'do',
      place: { to: '/search', q: 'Unlucky', match: 'unlucky' },
      skipWhen: { file: UNLUCKY_ACHIEVEMENT },
      title: 'An achievement',
      todo: 'Click the highlighted result: Achievement X2_Hidden_UnluckyCouncil.',
      text: 'It is the first hit. Its text tells you what to do to earn it.',
      why: 'A hidden achievement proves something exists to be done, even when nothing else mentions it.',
      done: { file: UNLUCKY_ACHIEVEMENT },
      expect: 'the result for the achievement',
    },
    {
      target: 'graph-path',
      kind: 'do',
      place: { to: '/graph', file: UNLUCKY_ACHIEVEMENT, find: true },
      title: 'Find a path',
      todo: 'In the highlighted box, type World/Unlucky_Council and press Find.',
      text: 'The Graph’s path finder looks for a chain of files, each pointing at the next, from the file you opened to the one you name.',
      done: { appears: 'graph-path-result' },
      doIt: { to: '/graph', file: UNLUCKY_ACHIEVEMENT, path: UNLUCKY_WORLD },
      expect: 'the path finder under the graph’s toolbar',
    },
    {
      target: 'graph-path-result',
      title: 'Read the chain',
      text: 'The achievement points at a [[quest]], and the quest names the world. That chain is how the files tie the achievement to a place.',
      why: 'When you know two ends, a path tells you which file to open next.',
      expect: 'the path beside the graph',
    },
    {
      target: 'entrances-portals',
      row: UNLUCKY_PORTAL,
      place: { file: UNLUCKY_WORLD, tab: 'logic' },
      title: 'Seeing versus using',
      text: 'One portal leads in: Echo of the Damned at Windswept Cabin, dungeon type CapstoneDungeon_Eternal. Visible when decides if it shows; usable when decides if it lets you in. Here they differ.',
      why: 'Many secrets are visible to everyone but usable by few. Always read both.',
      expect: 'the portal into this world',
    },
    {
      target: 'condition-tree',
      place: { file: UNLUCKY_ENTRY, tab: 'logic' },
      title: 'Read the entry test',
      text: 'Unlucky_Council_EntryReq needs all of these: three buffs on the player, Torment XII and max level. (Seeing the portal needs the three buffs alone.) Each buff comes from something you wear.',
      expect: 'the condition’s tests',
    },
    {
      target: 'refs-in',
      row: UNLUCKY_AFFIX,
      kind: 'do',
      place: { file: UNLUCKY_BUFF, tab: 'in' },
      title: 'Follow a buff back',
      todo: 'Click the highlighted file: Affix SMP_WishingWell_Ring.',
      text: 'This is the buff SMP_WishingWell_Ring, a [[power]]. Referenced by lists the conditions that test it and the Affix that grants it.',
      done: { file: UNLUCKY_AFFIX },
      expect: 'the Affix in the Referenced by list',
    },
    {
      target: 'refs-in',
      row: UNLUCKY_RING,
      kind: 'do',
      place: { file: UNLUCKY_AFFIX, tab: 'in' },
      title: 'To the item',
      todo: 'Click the highlighted file: Item SMP_WishingWell_Ring.',
      text: 'An Affix is a property an item carries. This one is carried by the Ring of Misfortune.',
      done: { file: UNLUCKY_RING },
      expect: 'the Item in the Referenced by list',
    },
    {
      target: 'graph-canvas',
      place: { to: '/graph', file: UNLUCKY_ENTRY, depth: 3, dir: 'both' },
      title: 'All three at once',
      text: 'The graph of the entry test, three levels out both ways, shows all three items: Ring of the Jinx, Ring of Misfortune and Amulet of Dark Omens. Scroll to zoom, click a file to see it.',
      expect: 'the graph',
    },
    {
      target: 'show-portal',
      row: UNLUCKY_PORTAL,
      kind: 'do',
      place: { file: UNLUCKY_WORLD, tab: 'logic' },
      title: 'See it on the map',
      todo: 'Click the highlighted button: Show where the portal stands.',
      text: 'The map opens on the cabin, with the portal selected. The next step brings you back.',
      done: { path: '/map' },
      doIt: 'click',
      expect: 'the Show where the portal stands button',
    },
    {
      target: 'triggers-rows',
      place: { to: '/detective', search: { tool: 'triggers', quest: 'DSQ_Unlucky_Council' } },
      title: 'What the fight waits for',
      text: 'Detective → [[trigger|Triggers]] lists what each quest step waits for. Filtered to the fight’s quest, DSQ_Unlucky_Council, it shows the messages and kills that move it on.',
      expect: 'the quest’s triggers',
    },
    {
      target: 'header-notebook',
      place: { file: UNLUCKY_WORLD },
      action: 'Open Add to notebook',
      title: 'Share what you found',
      text: 'Add to notebook puts a file into a [[notebook]]; a condition’s Logic tab has the same button. In Notebooks, Copy as Markdown turns it into text to paste anywhere. The button only opens its menu.',
      expect: 'the Add to notebook button',
    },
    recap('You read an entry requirement and traced it back to the items. The method:'),
  ],
};

export const WALKTHROUGHS: Tour[] = [cow, whimsy, unlucky];
