// The community mark: one colour, read from its one file (assets/community/community-mark.svg) so the art can be
// swapped without touching code. The page draws it inline (to take the text colour), the splash builds it as markup,
// and picture exports trace it on a canvas or copy its paths into an SVG. The mark is original art drawn for this
// project, not taken from, or modelled on, any game artwork.
import markSource from '../../../../assets/community/community-mark.svg?raw';

export interface ArtPath {
  d: string;
  fillRule?: 'evenodd' | 'nonzero';
}

export interface Art {
  /** min x, min y, width, height */
  viewBox: [number, number, number, number];
  paths: ArtPath[];
}

const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** The view box and the filled paths of a one-colour SVG (its comment and metadata are skipped). */
export function parseArt(svg: string): Art {
  const root = /<svg\b[^>]*>/.exec(svg)?.[0] ?? '';
  const box = (attr(root, 'viewBox') ?? '0 0 100 100').split(/[\s,]+/).map(Number);
  const paths: ArtPath[] = [];
  for (const m of svg.matchAll(/<path\b[^>]*>/g)) {
    const d = attr(m[0], 'd');
    if (!d) continue;
    const rule = attr(m[0], 'fill-rule');
    paths.push(rule === 'evenodd' || rule === 'nonzero' ? { d, fillRule: rule } : { d });
  }
  return { viewBox: [box[0] ?? 0, box[1] ?? 0, box[2] ?? 100, box[3] ?? 100], paths };
}

export const MARK: Art = parseArt(markSource);

/** Height for a given width, keeping the mark's shape. */
export const markHeight = (width: number) => (width * MARK.viewBox[3]) / MARK.viewBox[2];

const escapeAttr = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c] ?? c);

/** The mark's paths as SVG elements (for an SVG export or the splash), in `fill`. */
export function markPathsMarkup(fill: string): string {
  return MARK.paths
    .map((p) => `<path${p.fillRule ? ` fill-rule="${p.fillRule}"` : ''} fill="${escapeAttr(fill)}" d="${escapeAttr(p.d)}"/>`)
    .join('');
}

/** A standalone inline SVG of the mark, `width` px wide, in the surrounding text colour. Decorative. */
export function markMarkup(width: number, className = ''): string {
  const [x, y, w, h] = MARK.viewBox;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${w} ${h}" width="${width}" height="${Math.round(markHeight(width) * 100) / 100}"${className ? ` class="${escapeAttr(className)}"` : ''} aria-hidden="true" focusable="false">${markPathsMarkup('currentColor')}</svg>`;
}

/** Fills the mark on a canvas with its top-left corner at (x, y), `width` px wide. */
export function drawMark(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, color: string) {
  const [vx, vy, vw] = MARK.viewBox;
  const scale = width / vw;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.translate(-vx, -vy);
  ctx.fillStyle = color;
  for (const p of MARK.paths) ctx.fill(new Path2D(p.d), p.fillRule ?? 'nonzero');
  ctx.restore();
}

/** The mark, `size` px wide, in the text colour. Decorative unless it has a `title`. */
export function CommunityMark({ size, className, title }: { size: number; className?: string; title?: string }) {
  const [x, y, w, h] = MARK.viewBox;
  return (
    <svg
      viewBox={`${x} ${y} ${w} ${h}`}
      width={size}
      height={Math.round(markHeight(size) * 100) / 100}
      className={className}
      fill="currentColor"
      focusable="false"
      {...(title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true })}
      data-community-mark=""
    >
      {MARK.paths.map((p, i) => (
        <path key={i} d={p.d} fillRule={p.fillRule} />
      ))}
    </svg>
  );
}
