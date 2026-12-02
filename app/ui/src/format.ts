const countFormat = new Intl.NumberFormat('en-US');

export function formatCount(n: number): string {
  return countFormat.format(n);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return `${minutes}m ${rest.toString().padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${(minutes % 60).toString().padStart(2, '0')}m`;
}

/** "3 minutes ago" style text for a Unix timestamp in seconds. */
export function formatAgo(unixSeconds: number, now = Date.now()): string {
  const diff = Math.max(0, Math.round(now / 1000 - unixSeconds));
  if (diff < 60) return 'just now';
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (diff < 3600) return rtf.format(-Math.round(diff / 60), 'minute');
  if (diff < 86400) return rtf.format(-Math.round(diff / 3600), 'hour');
  return rtf.format(-Math.round(diff / 86400), 'day');
}

/** Splits text carrying search highlight markers (U+0002 … U+0003) into plain and highlighted parts. */
export function splitHighlights(text: string): { text: string; hit: boolean }[] {
  const parts: { text: string; hit: boolean }[] = [];
  let hit = false;
  let current = '';
  for (const ch of text) {
    if (ch === '\u0002' || ch === '\u0003') {
      if (current) parts.push({ text: current, hit });
      current = '';
      hit = ch === '\u0002';
    } else {
      current += ch;
    }
  }
  if (current) parts.push({ text: current, hit });
  return parts;
}
