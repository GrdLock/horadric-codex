// The credit line on what a user shares: the last line of notebook Markdown and posts, and the bottom-left corner of
// graph pictures. One switch turns it off (Settings → Sharing), kept in localStorage like the other interface
// choices; a missing value means on.
import { useSyncExternalStore } from 'react';
import { CREDIT_LINE } from './community';
import { drawMark, markHeight, markPathsMarkup, MARK } from './mark';

export const SHARE_CREDIT_KEY = 'hc.shareCredit';

const listeners = new Set<() => void>();

export function readShareCredit(): boolean {
  try {
    return localStorage.getItem(SHARE_CREDIT_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setShareCredit(on: boolean) {
  try {
    localStorage.setItem(SHARE_CREDIT_KEY, on ? 'on' : 'off');
  } catch {
    // not stored; nothing changes
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === SHARE_CREDIT_KEY || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useShareCredit(): boolean {
  return useSyncExternalStore(subscribe, readShareCredit, () => true);
}

/** The credit as the last line of Markdown: in italics, on its own line. */
export const CREDIT_MARKDOWN = `*${CREDIT_LINE}*`;

/** A colour for the credit that reads on a picture's background (dark or light). */
export const creditColor = (dark: boolean) => (dark ? '#9ea2ae' : '#585c68');

/** Sizes of the corner credit at scale 1 (on-screen pixels): small, like a caption. */
const CREDIT = { pad: 10, mark: 15, gap: 6, font: 10 };

/** The credit in an SVG's bottom-left corner: the mark's paths and the line, in `color`. */
export function svgCredit(height: number, color: string, font: string): string {
  const [vx, vy, vw] = MARK.viewBox;
  const scale = CREDIT.mark / vw;
  const markH = markHeight(CREDIT.mark);
  const y = height - CREDIT.pad - markH;
  const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c] ?? c);
  return [
    `<g aria-label="${esc(CREDIT_LINE)}">`,
    `<g transform="translate(${CREDIT.pad} ${round(y)}) scale(${round(scale, 4)}) translate(${-vx} ${-vy})">${markPathsMarkup(color)}</g>`,
    `<text x="${CREDIT.pad + CREDIT.mark + CREDIT.gap}" y="${round(y + markH / 2)}" dominant-baseline="central" font-family="${esc(font)}" font-size="${CREDIT.font}" fill="${esc(color)}">${esc(CREDIT_LINE)}</text>`,
    '</g>',
  ].join('');
}

const round = (v: number, places = 2) => Math.round(v * 10 ** places) / 10 ** places;

/** A PNG with the credit drawn in its bottom-left corner; `scale` is the picture's pixels per on-screen pixel. */
export async function stampCredit(png: Blob, opts: { dark: boolean; scale: number; font: string }): Promise<Blob> {
  const bitmap = await createImageBitmap(png);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return png;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const s = opts.scale;
  const color = creditColor(opts.dark);
  const markW = CREDIT.mark * s;
  const markH = markHeight(markW);
  const top = canvas.height - CREDIT.pad * s - markH;
  drawMark(ctx, CREDIT.pad * s, top, markW, color);
  ctx.fillStyle = color;
  ctx.font = `${CREDIT.font * s}px ${opts.font}`;
  ctx.textBaseline = 'middle';
  ctx.fillText(CREDIT_LINE, (CREDIT.pad + CREDIT.mark + CREDIT.gap) * s, top + markH / 2);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b ?? png), 'image/png'));
}
