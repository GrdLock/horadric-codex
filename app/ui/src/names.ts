// What to call a file: its in-game name, with the internal name added when the in-game one says nothing.

import { plainText } from './markup';

/** Whether an in-game name (markup already stripped) is a placeholder: "???", "PH: …", "TBD" or just a number. */
export function isPlaceholderName(text: string): boolean {
  const t = text.trim();
  return t === '' || /^[?\s]+$/.test(t) || /^\[?PH\b/i.test(t) || /^TBD\b/i.test(t) || /^-?\d+$/.test(t);
}

/**
 * The display name (markup stripped) when it is a real name; "??? · OWCSMP_Horse" when it is a placeholder; the
 * internal name when there is no display name; `SNO n` when there is neither.
 */
export function nameOf(display: string | null | undefined, name: string | null | undefined, sno?: number | null): string {
  const d = display ? plainText(display) : '';
  const fallback = name || (sno !== null && sno !== undefined ? `SNO ${sno}` : '?');
  if (!d) return fallback;
  if (isPlaceholderName(d) && name && d !== name) return `${d} · ${name}`;
  return d;
}

/** Whether `nameOf` shows a real in-game name (so a subtitle should repeat the internal name). */
export function hasRealName(display: string | null | undefined): boolean {
  return Boolean(display && !isPlaceholderName(plainText(display)));
}
