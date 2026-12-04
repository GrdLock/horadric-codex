// Glossary terms, one line each (the full Glossary page is docs/glossary.md). English only for now: another language
// is a second table with the same keys.
import type { GlossaryEntry } from './types';

export const GLOSSARY = {
  build: { term: 'build', short: 'One version of the game data, indexed under a name you chose.' },
  index: { term: 'index', short: "The app's own catalogue of a build: names, links, text and numbers, made once so searches are fast." },
  export: { term: 'export', short: 'A folder of game files turned into readable JSON, one file per game file.' },
  file: { term: 'file', short: 'One game file in the export: a quest, an item, a condition, a texture and so on.' },
  group: { term: 'group', short: 'The kind of a file (Quest, Item, Condition...). Each group has its own folder in the export.' },
  sno: { term: 'SNO', short: 'The id number every game file has. References between files use it.' },
  reference: { term: 'reference', short: 'A field in one file that names another file (or a row of a table).' },
  dangling: { term: 'dangling reference', short: 'A reference to a file the export does not have: missing, encrypted, replaced or never exported.' },
  encrypted: { term: 'encrypted', short: 'Locked by the game until later. The app never unlocks it; it only says it is there.' },
  gamebalance: { term: 'GameBalance', short: 'Big tables of tuning rows (items, variables, dungeon lists). Files point at rows by GBID.' },
  gbid: { term: 'GBID', short: "A row's id inside a GameBalance table, made from the row's name." },
  stringlist: { term: 'string list', short: 'A table of text lines (labels and their text). Names, descriptions and dialogue live here.' },
  label: { term: 'label', short: 'The name of one line in a string list, like "Name" or "Description".' },
  condition: { term: 'condition', short: 'A yes/no test the game checks: a quest state, a season, a variable value and so on.' },
  quest: { term: 'quest', short: 'A file of phases and steps. Each step waits for events (talk, pick up, kill) and moves on.' },
  callback: { term: 'callback', short: 'One step inside a quest phase: the event it waits for and how many it needs.' },
  trigger: { term: 'trigger', short: 'The event a quest step waits for, such as using a power or reaching a marker.' },
  variable: { term: 'variable', short: 'A note the game keeps on a character (a counter or a flag), defined in a DesignerVariables table.' },
  enum: { term: 'enum', short: 'A number that stands for a named choice. The export keeps the number; names marked "?" are guesses.' },
  world: { term: 'world', short: 'A playable map: the overworld, a town, a dungeon.' },
  scene: { term: 'scene', short: 'One tile of a world, with its own layers of placed things.' },
  subzone: { term: 'subzone', short: 'A named region of a world, with its own sets of placed markers.' },
  markerset: { term: 'marker set', short: 'A list of things placed in a scene or zone: actors, portals, lights, spawn points.' },
  marker: { term: 'marker', short: 'One placed thing in a marker set, with its position, rotation and conditions.' },
  layer: { term: 'layer', short: 'A named part of a scene ("Game", "Public", a quest name) that can be switched on or off.' },
  globalmarker: { term: 'global marker', short: 'A world-wide placed object (portal, waypoint, cache) listed in one big table, with its conditions.' },
  actor: { term: 'actor', short: 'Anything that can be placed in the world: a monster, a chest, a sign, a portal.' },
  gizmo: { term: 'gizmo', short: 'An actor you can click: doors, chests, books, portals, levers.' },
  emote: { term: 'emote', short: 'A gesture a player can make (wave, cheer, bow). Each one plays a power that quests can listen for.' },
  power: { term: 'power', short: 'A skill or action, including emotes. Quests can wait for one to be used.' },
  snapshot: { term: 'snapshot', short: "A compressed copy of a build's files the app keeps, so the build stays readable after its folder changes." },
  compare: { term: 'compare', short: 'Two builds side by side: what was added, removed, renamed or changed.' },
  noise: { term: 'noise', short: 'Changes that mean nothing for play (re-numbering, art paths). Compare hides them by default.' },
  watchlist: { term: 'watch list', short: 'Your list of name patterns to look out for when comparing builds.' },
  tripwire: { term: 'tripwire', short: 'A saved fact the app re-checks after each index, telling you when it stops being true.' },
  orphan: { term: 'unreferenced file', short: 'A file no other file points at. Some are loaded by type; others may be unused.' },
  texture: { term: 'texture', short: 'An image the game draws: icons, map art, surfaces.' },
  install: { term: 'install', short: 'The Diablo IV game folder on your PC. The app only reads it.' },
  control: { term: 'control', short: 'The same search run on shuffled codes. A reading only counts if it beats the best shuffled one.' },
  notebook: { term: 'notebook', short: 'Your write-up of a finding: notes, file cards, snippets and pictures, ready to share.' },
} satisfies Record<string, GlossaryEntry>;

export type TermId = keyof typeof GLOSSARY;

export function isTermId(id: string): id is TermId {
  return Object.prototype.hasOwnProperty.call(GLOSSARY, id);
}
