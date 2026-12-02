// Stable colours per group, shared by reference chips and graph nodes. Mid-tone colours so they read on
// both the light and the dark theme.

const FIXED: Record<string, string> = {
  Actor: '#4f8bd6',
  Condition: '#d65f7a',
  Conversation: '#c97ad6',
  GameBalance: '#d6814f',
  Global: '#b56cc9',
  Item: '#c9a227',
  LevelArea: '#6fae4f',
  MarkerSet: '#8a6fd6',
  Quest: '#e0a030',
  Scene: '#4fa08a',
  StringList: '#7d8b99',
  Subzone: '#5fae9e',
  Texture: '#9a9a9a',
  World: '#4caf50',
};

const PALETTE = [
  '#4f8bd6',
  '#d6814f',
  '#5fae6e',
  '#b56cc9',
  '#c9b24f',
  '#4fb3b3',
  '#d65f7a',
  '#8a9a4f',
  '#6f7fd6',
  '#c97a4f',
  '#4fa08a',
  '#a35fd6',
];

/** Grey used for targets that aren't in the export (encrypted, not exported, missing). */
export const GHOST_COLOR = '#8a8a8a';

export function groupColor(group: string | null | undefined): string {
  if (!group) return GHOST_COLOR;
  const fixed = FIXED[group];
  if (fixed) return fixed;
  let h = 0;
  for (let i = 0; i < group.length; i++) h = (h * 31 + group.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

/** Plain-English text for a reference status. */
export const STATUS_TEXT: Record<string, string> = {
  ok: 'In this export',
  encrypted: 'Encrypted in this build',
  replaced: 'Replaced',
  notExported: 'Not exported',
  missing: 'Missing',
  unresolved: 'Unresolved',
};
