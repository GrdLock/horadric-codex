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
};
