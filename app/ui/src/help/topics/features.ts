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
};
