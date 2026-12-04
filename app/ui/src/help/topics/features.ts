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
};
