// The in-app release notes ("What's new"): a short list per version, newest first. Kept brief on purpose; the
// GitHub release page has the full text. Add an entry with every version bump (the version must match
// package.json exactly, or the list won't open on its own after the update).

export interface ReleaseNote {
  version: string;
  new?: string[];
  improved?: string[];
  fixed?: string[];
}

export const RELEASE_NOTES: ReleaseNote[] = [
  {
    version: '1.0.1',
    fixed: ['Build from your install and Get d4data no longer refuse a folder that sits beside an export you already indexed.'],
  },
  {
    version: '1.0.0',
    new: [
      'The first full release: no longer a beta. Your builds, indexes and settings carry over.',
      'Compare noise rules can be edited in Settings: turn built-in rules off, or add keys and field path rules of your own.',
      "This What's new list. It opens once after each update; Settings → About opens it again.",
      'Closing the app while something is running asks whether to stop it first.',
      'Updates install from inside the app: Update available downloads the new version, checks its signature and installs it when you click.',
      'Settings → Storage lists data kept for builds you removed, with a Remove button for each.',
      'Builds can be renamed (Rename… in a build’s ⋯ menu on Home); compares and saved layouts stay with them.',
      'The menu can sit in a row across the top instead of on the left (Settings → Appearance → Menu position), in any theme.',
      'Detective → Tripwires: save a fact (a reference count, a field value, a row list, a logic text, a label count, a file) and hear when it stops being true; checked after every index, with an eye button on files, rows and fields.',
      'Detective → Variables: every designer variable with its reset timers and the files that read it, flagging the unread, the rare and the changed.',
      'Detective → Server text: lines in free-standing string lists with how many files use each one, the first build that has it, and filters for no sender, blank templates and new lines.',
      'Detective → Calendar: season tests, files and rows named after days, dates and events, and variables with unusual reset timers, with what each one switches on.',
      'Detective → Emotes: quest steps that wait for an emote, where to stand (with a map button) and what happens next, plus steps unlocked by emote conditions.',
      "Detective → Dormant interactables: placed gizmos, portals and global markers that wait on a condition, each with a verdict (can't be met yet, season or date, the server decides, nothing rules it out) and its evidence; search any part of a name, place or condition across every tab.",
      'Area history: what changed at one place, build by build (a marker set or scene on its History tab, or the area on the map): markers added, removed or moved, or "no change".',
      'Map → Your pins: put your own list of places on the map from pasted rows or a CSV file (strongholds, waypoints, places, actors, files or coordinates), review what matched, colour, label or connect pins by a column, and export or import a layer.',
      `Map → What's near this?: everything placed around a spot on every layer (off ones too), with distance, height, layer and gates, a small plot, and what lies along the object's facing line. Also on placement rows and a selected global marker's card.`,
      'Home → Start here: four ways in, each with a button, and Take the tour. Hide it with ×; the Start here button brings it back.',
      'Tours: a quick look round the window, and three walkthroughs (about 5 minutes each) that follow a real hunt from a name to what gates it on your own index, with steps you do yourself or let the tour do; leave any time and carry on later. Also from every help panel.',
      'Home → Leads to follow: counts from your own index (text nothing sends, links into encrypted files, files nothing uses, variables nothing reads, placed things that can’t be met yet), each opening the Detective tool that lists them.',
      'File page → Summary, the tab files now open on: what the file is and what its text says, its logic in short, where it’s placed and what gates it, and what links to it and from it, each with a button to the full list (A).',
      'File page → Unusual tab: what sets a file apart, as cards: fields few files of its group fill in, words almost no other text uses, and lists sized unlike its closest siblings.',
      'File page → Versions tab: books, signs, doors and portals that stand on one spot under different conditions, side by side with the rule that picks each one and its full text.',
      'Textures → Captures: record which version of every texture your install holds and compare two captures after a patch: what changed, was added or removed, with swipe, blink and side-by-side views and the changed parts outlined.',
      'Textures → Symbols: turn, flip, invert or add contrast to a texture, mark its symbols with letters, and read the whole texture with that glyph map (unknown shapes show as ?); glyph maps save on this PC and export as one file.',
      'Detective → Cipher bench, built for the Chat Gem: import Chat Gem lines as pasted or from a file (each code once, the gem’s other lines skipped), then test ways of reading the codes (book cipher, running key, letter swap, list lookup, numbers, map walks, reorder or your own steps) against game text or your own, with Try all on any setting, the run sized before it starts, every reading checked against shuffled codes, and runs kept as ruled out or worth a look (export and import).',
      'Help on every screen: the ? button says what you are looking at, what you can do and what it can tell you, with one thing to try; underlined words explain themselves, and the guide has a Glossary page. Data screens add a Technical tab for dataminers: where the data comes from, how it is linked, how each verdict is reached and what it can’t see.',
      'Themes: the app starts in Dark, and a brush button at the top right (a small note points at it the first time) switches between light, dark and Grimoire, a charcoal and steel theme in the spirit of the game with its own serif typeface (also in Settings → Appearance). The title bar is the app’s own and follows the theme.',
      'd4data: the app checks once a day whether d4data has a new commit, only for copies it made itself; a copy that is behind gets Update… on Home (which asks first). Off in Settings → Updates.',
      'Graph → Name links: dashed links between files tied only by their names (a world and its layer marker sets, a file and its string list, a conversation and its voice lines), each saying why; also listed under Referenced by.',
      'Community: the app now carries the D4 - Not Finding A Cow Level name and mark: its crest above the content in every theme (Light and Dark now in the community’s red and gold), a line on the splash and in About, and a Community card on Home with Join the Discord and Share a finding.',
      'Shared notebooks (Markdown, .md, posts) and graph pictures end with a small credit line; Settings → Sharing turns it off.',
    ],
    improved: [
      'Home uses two columns on a wide window: Start here across the top, then builds, leads, file counts and Community on the left, and pinned and recent files and what changed on the right.',
      'Scrollbars match the app: slim, rounded and in the theme’s colours.',
      'The window opens larger (most of the screen up to 1920 pixels across, or maximized on a small one) and comes back where you left it: size, position and maximized.',
      'Search puts in-game names before parts of file names, and art and audio files last, so a short word finds the things it names before their textures.',
      'Dormant interactables opens faster, and the first graph of a build no longer waits for its name links (they are prepared in the background once the build is picked).',
      'Map coverage and the Dungeon view open much faster: a slow lookup over every reference now starts from the worlds.',
      'Compares redo their field diffs on their own after the noise rules change.',
      'Removing a build also removes its compares, map cache and install choice; its saved graph layouts only if you ask.',
      'Large graphs (1,500+ nodes) lay out in the background, so the page stays responsive while they settle.',
      'The 3D map uses less memory, most of all with 1024 textures, and the app itself is smaller.',
      'Detective lists its tools down the side in groups (Keep watch, Find, Check, Workbench), each with a one-line hint.',
      'The index now also records which fields each file fills in and the text labels files name: builds need a re-index (the app asks).',
    ],
    fixed: [
      'Adding a build under a name another build already uses no longer replaces that build; the dialog asks for another name.',
      'Cancelling a d4data download or an update download stops at once (it took a few seconds on a busy PC).',
      'Fixes for notebooks, refreshing pages after a re-index, a build card vanishing while it re-indexes, table headers and badges on the Detective pages, Nearby IDs opening scrolled to the id, Dormant columns fitting the window, graph labels at the right edge, rows squashed together in the map’s side panel, clearer wording for locks whose item the data doesn’t name, long names in narrow windows, stopping d4data downloads and field searches, graphs after a theme change, how the app checks folders and saves its settings, and Windows programs the app starts are named by full path.',
    ],
  },
  {
    version: '0.1.0-beta.1',
    new: [
      'First public beta: index d4data JSON exports, search, references and graphs, readable logic, build compare, detective tools, map, textures, notebooks and the hcodex MCP server.',
      'Update check: Update available, above Settings, opens the newer release (daily; can be turned off in Settings).',
    ],
  },
];

/** Compares two versions like `0.1.0-beta.3` (semver order: a pre-release sorts before its release). */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [main, pre] = v.trim().replace(/^v/i, '').split('-', 2) as [string, string | undefined];
    return { main: main.split('.').map((n) => Number(n) || 0), pre: pre ? pre.split('.') : [] };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.main.length, y.main.length); i++) {
    const d = (x.main[i] ?? 0) - (y.main[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  if (x.pre.length === 0 && y.pre.length === 0) return 0;
  if (x.pre.length === 0) return 1;
  if (y.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) {
      const d = Number(p) - Number(q);
      if (d !== 0) return Math.sign(d);
    } else if (pn !== qn) {
      return pn ? -1 : 1;
    } else if (p !== q) {
      return p < q ? -1 : 1;
    }
  }
  return 0;
}

/** Every entry up to the running version (all of them when it isn't known, e.g. in the browser preview). */
export function notesUpTo(current: string | null | undefined): ReleaseNote[] {
  if (!current) return RELEASE_NOTES;
  return RELEASE_NOTES.filter((n) => compareVersions(n.version, current) <= 0);
}

/**
 * What to show on start after an update: the entries newer than the last version seen, up to the running one.
 * With nothing seen yet (a new install, or an update from a version before this list existed) only the running
 * version's entry is shown.
 */
export function notesSince(seen: string | null, current: string): ReleaseNote[] {
  if (seen === null) return RELEASE_NOTES.filter((n) => compareVersions(n.version, current) === 0);
  return notesUpTo(current).filter((n) => compareVersions(n.version, seen) > 0);
}
