// Pure helpers for the graph view: in-graph search, SVG export, saved layouts and placing a found chain.
// Kept apart from GraphView (WebGL) so they can be tested.
import type { GraphDirection, PathResult, RefKind } from '../api';
import { nameOf } from '../names';
import { svgCredit } from '../community/credit';

export interface SearchItem {
  key: string;
  label: string;
  name: string | null;
  sno: number;
}

/** Nodes matching `text`: an exact SNO first, then labels and names that start with it, then ones containing it. */
export function matchNodes<T extends SearchItem>(items: T[], text: string, limit = 30): T[] {
  const q = text.trim().toLowerCase();
  if (!q) return [];
  const scored: [number, T][] = [];
  for (const it of items) {
    const label = it.label.toLowerCase();
    const name = (it.name ?? '').toLowerCase();
    let score = -1;
    if (String(it.sno) === q) score = 0;
    else if (label.startsWith(q) || name.startsWith(q)) score = 1;
    else if (label.includes(q) || name.includes(q)) score = 2;
    else if (String(it.sno).startsWith(q)) score = 3;
    if (score >= 0) scored.push([score, it]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].label.localeCompare(b[1].label));
  return scored.slice(0, limit).map(([, it]) => it);
}

export interface SvgNode {
  x: number;
  y: number;
  r: number;
  color: string;
  label?: string;
  /** Drawn with a ring (pinned or on a found chain). */
  ring?: string;
}

export interface SvgEdge {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  width: number;
  /** Radius of the target node, so the arrow stops at its edge. */
  targetR: number;
  /** Control point of a curved link (a quadratic curve); straight when absent. */
  cx?: number;
  cy?: number;
  opacity?: number;
}

export interface SvgScene {
  width: number;
  height: number;
  background: string;
  labelColor: string;
  font: string;
  title: string;
  nodes: SvgNode[];
  edges: SvgEdge[];
  /** The credit for the bottom-left corner (Settings → Sharing), in this colour; left out when absent. */
  credit?: { color: string };
}

/** A node for `separate`: position in layout units, radius in pixels. */
export interface Disc {
  x: number;
  y: number;
  r: number;
  fixed?: boolean;
}

/**
 * One pass that pushes apart discs that overlap (with `margin` pixels to spare). `scale` turns pixels into layout
 * units. Pinned discs stay put and the other one moves the whole way. Returns the largest move, in pixels.
 */
export function separate(discs: Disc[], scale: number, margin = 4): number {
  if (discs.length < 2 || !(scale > 0)) return 0;
  const maxR = discs.reduce((m, d) => Math.max(m, d.r), 0);
  const cell = (2 * maxR + margin) * scale;
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  discs.forEach((d, i) => {
    const k = key(d.x, d.y);
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
  });
  let moved = 0;
  discs.forEach((a, i) => {
    const cx = Math.floor(a.x / cell);
    const cy = Math.floor(a.y / cell);
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        for (const j of grid.get(`${gx},${gy}`) ?? []) {
          if (j <= i) continue;
          const b = discs[j];
          if (a.fixed && b.fixed) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy);
          const want = (a.r + b.r + margin) * scale;
          if (dist >= want) continue;
          // same spot: a direction from the indexes, so the result doesn't depend on chance
          const angle = (i * 2.399 + j) % (2 * Math.PI);
          const ux = dist > 0 ? dx / dist : Math.cos(angle);
          const uy = dist > 0 ? dy / dist : Math.sin(angle);
          const push = want - dist;
          const share = a.fixed ? [0, 1] : b.fixed ? [1, 0] : [0.5, 0.5];
          a.x -= ux * push * share[0];
          a.y -= uy * push * share[0];
          b.x += ux * push * share[1];
          b.y += uy * push * share[1];
          moved = Math.max(moved, push / scale);
        }
      }
    }
  });
  return moved;
}

function rgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h.slice(0, 6);
  const v = Number.parseInt(full, 16);
  return /^[0-9a-f]{6}$/i.test(full) && Number.isFinite(v) ? [(v >> 16) & 255, (v >> 8) & 255, v & 255] : [128, 128, 128];
}

/** `a` moved toward `b` by `t` (0 = a, 1 = b), as #rrggbb. Opaque, so it also suits the WebGL canvas. */
export function blend(a: string, b: string, t: number): string {
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  const mix = (x: number, y: number) => Math.round(x + (y - x) * t);
  return `#${[mix(r1, r2), mix(g1, g2), mix(b1, b2)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export function escapeXml(text: string): string {
  return text.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c] ?? c);
}

const n2 = (v: number) => (Math.round(v * 100) / 100).toString();

/** A standalone SVG of what the graph view shows (viewport coordinates). Items outside the view are left out. */
export function buildSvg(scene: SvgScene): string {
  const { width, height } = scene;
  const inside = (x: number, y: number, pad: number) => x >= -pad && y >= -pad && x <= width + pad && y <= height + pad;
  const colors = [...new Set(scene.edges.map((e) => e.color))];
  const markerId = (c: string) => `a${colors.indexOf(c)}`;
  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(width)}" height="${Math.round(height)}" viewBox="0 0 ${n2(width)} ${n2(height)}">`,
    `<title>${escapeXml(scene.title)}</title>`,
    '<defs>',
    ...colors.map(
      (c) =>
        `<marker id="${markerId(c)}" viewBox="0 0 10 10" refX="10" refY="5" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="${escapeXml(c)}"/></marker>`,
    ),
    '</defs>',
    `<rect width="100%" height="100%" fill="${escapeXml(scene.background)}"/>`,
    '<g stroke-linecap="round">',
  );
  for (const e of scene.edges) {
    if (!inside(e.x1, e.y1, 50) && !inside(e.x2, e.y2, 50)) continue;
    const dx = e.x2 - e.x1;
    const dy = e.y2 - e.y1;
    const len = Math.hypot(dx, dy);
    if (len < 0.5) continue;
    const opacity = e.opacity !== undefined && e.opacity < 1 ? ` stroke-opacity="${n2(e.opacity)}"` : '';
    const stroke = `stroke="${escapeXml(e.color)}" stroke-width="${n2(e.width)}"${opacity} marker-end="url(#${markerId(e.color)})"`;
    if (e.cx !== undefined && e.cy !== undefined) {
      // stop at the target's edge, along the curve's direction there
      const tx = e.x2 - e.cx;
      const ty = e.y2 - e.cy;
      const tl = Math.hypot(tx, ty) || 1;
      const cut = Math.min(len, e.targetR + 1);
      out.push(
        `<path d="M${n2(e.x1)},${n2(e.y1)}Q${n2(e.cx)},${n2(e.cy)} ${n2(e.x2 - (tx / tl) * cut)},${n2(e.y2 - (ty / tl) * cut)}" fill="none" ${stroke}/>`,
      );
      continue;
    }
    const cut = Math.min(len, e.targetR + 1);
    const x2 = e.x2 - (dx / len) * cut;
    const y2 = e.y2 - (dy / len) * cut;
    out.push(`<line x1="${n2(e.x1)}" y1="${n2(e.y1)}" x2="${n2(x2)}" y2="${n2(y2)}" ${stroke}/>`);
  }
  // nodes are shaded like the view: lighter toward the upper left, a darker rim
  const fills = [...new Set(scene.nodes.map((n) => n.color))];
  out.push(
    '</g>',
    '<defs>',
    ...fills.map(
      (c, i) =>
        `<radialGradient id="n${i}" cx="38%" cy="32%" r="70%"><stop offset="0" stop-color="${blend(c, '#ffffff', 0.35)}"/><stop offset="0.7" stop-color="${escapeXml(c)}"/><stop offset="1" stop-color="${blend(c, '#000000', 0.35)}"/></radialGradient>`,
    ),
    '</defs>',
    '<g>',
  );
  for (const n of scene.nodes) {
    if (!inside(n.x, n.y, n.r + 2)) continue;
    const ring = n.ring
      ? `<circle cx="${n2(n.x)}" cy="${n2(n.y)}" r="${n2(n.r + 3)}" fill="none" stroke="${escapeXml(n.ring)}" stroke-width="2.5"/>`
      : '';
    out.push(
      `${ring}<circle cx="${n2(n.x)}" cy="${n2(n.y)}" r="${n2(n.r)}" fill="url(#n${fills.indexOf(n.color)})" stroke="${blend(n.color, '#000000', 0.5)}" stroke-width="1"/>`,
    );
  }
  out.push(
    '</g>',
    `<g font-family="${escapeXml(scene.font)}" font-size="12" fill="${escapeXml(scene.labelColor)}" stroke="${escapeXml(scene.background)}" stroke-width="3" stroke-linejoin="round" paint-order="stroke">`,
  );
  for (const n of scene.nodes) {
    if (!n.label || !inside(n.x, n.y, 0)) continue;
    out.push(`<text x="${n2(n.x + n.r + 5)}" y="${n2(n.y + 4)}">${escapeXml(n.label)}</text>`);
  }
  out.push('</g>');
  if (scene.credit) out.push(svgCredit(height, scene.credit.color, scene.font));
  out.push('</svg>');
  return out.join('\n');
}

/** The graph settings a layout was saved with. */
export interface LayoutRequest {
  depth: number;
  direction: GraphDirection;
  maxNodes: number;
  groups: string[];
  hideArt: boolean;
  kinds: RefKind[];
  /** Implied links shown (missing in layouts saved before they existed: on). */
  implied?: boolean;
}

/** A saved graph: graphology's serialized graph, the expansions, the camera and the settings. */
export interface SavedLayout {
  version: 1;
  savedAt: number;
  request: LayoutRequest;
  graph: { nodes: unknown[]; edges: unknown[]; attributes?: unknown; options?: unknown };
  expansions: [string, string[]][];
  camera: { x: number; y: number; ratio: number; angle: number };
}

export function sameRequest(a: LayoutRequest, b: LayoutRequest): boolean {
  const sorted = (v: string[]) => [...v].sort().join('\u0000');
  return (
    a.depth === b.depth &&
    a.direction === b.direction &&
    a.maxNodes === b.maxNodes &&
    a.hideArt === b.hideArt &&
    sorted(a.groups) === sorted(b.groups) &&
    sorted(a.kinds) === sorted(b.kinds) &&
    (a.implied ?? true) === (b.implied ?? true)
  );
}

/** A layout file read back from disk, or null when it isn't one this version understands. */
export function readLayout(value: unknown): SavedLayout | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<SavedLayout>;
  if (v.version !== 1 || !v.request || !v.graph || !Array.isArray(v.graph.nodes) || !Array.isArray(v.graph.edges)) return null;
  if (!Array.isArray(v.expansions) || !v.camera) return null;
  return v as SavedLayout;
}

/**
 * Positions for the nodes of a found chain that aren't drawn yet: each goes a step on from the chain node
 * before it (or after it, for nodes before the first drawn one), so the chain reads as a line.
 */
export function placeChain(
  chain: string[],
  known: Map<string, { x: number; y: number }>,
  step = 8,
): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  const at = (k: string) => known.get(k) ?? out.get(k);
  const first = chain.findIndex((k) => known.has(k));
  if (first < 0) {
    chain.forEach((k, i) => out.set(k, { x: i * step, y: 0 }));
    return out;
  }
  // Away from the drawn graph's middle, so new nodes don't land on top of old ones.
  let cx = 0;
  let cy = 0;
  for (const p of known.values()) {
    cx += p.x;
    cy += p.y;
  }
  cx /= known.size;
  cy /= known.size;
  const dirFrom = (p: { x: number; y: number }) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const len = Math.hypot(dx, dy);
    return len > 1e-6 ? { x: dx / len, y: dy / len } : { x: 1, y: 0 };
  };
  // A run of new nodes keeps the direction it set off in from the last drawn node.
  const walk = (indices: number[], neighbour: (i: number) => number) => {
    let dir: { x: number; y: number } | null = null;
    for (const i of indices) {
      if (known.has(chain[i])) {
        dir = null;
        continue;
      }
      const from = at(chain[neighbour(i)])!;
      dir ??= dirFrom(from);
      out.set(chain[i], { x: from.x + dir.x * step, y: from.y + dir.y * step });
    }
  };
  walk(
    chain.map((_, i) => i).filter((i) => i > first),
    (i) => i - 1,
  );
  walk(
    chain.map((_, i) => i).filter((i) => i < first).reverse(),
    (i) => i + 1,
  );
  return out;
}

/** A found reference chain as plain text: one file per line, with the field that links each to the next. */
export function pathText(result: PathResult, plain: (s: string) => string = (s) => s): string {
  const lines: string[] = [];
  result.path.forEach((sno, i) => {
    const n = result.slice.nodes.find((x) => x.sno === sno);
    const where = n ? `${n.group ?? '?'}/${n.name ?? '?'}` : `SNO ${sno}`;
    lines.push(n?.display ? `${nameOf(plain(n.display), n.name)} (${where})` : where);
    const next = result.path[i + 1];
    if (next === undefined) return;
    const link =
      result.slice.edges.find((e) => e.src === sno && e.dst === next) ??
      result.slice.edges.find((e) => e.src === next && e.dst === sno);
    if (link) lines.push(`  ${link.src === sno ? '↓' : '↑'} ${link.paths[0] ?? ''}${link.kind === 'gbid' ? ' (GBID)' : ''}`);
  });
  return lines.join('\n');
}

/** A drawn hover card in viewport pixels. */
export interface PillRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Whether a viewport point falls on a drawn hover card. */
export function inPill(r: PillRect | undefined, x: number, y: number): boolean {
  return r !== undefined && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

/** Where a label's text starts: right of its node, or left of it when it would run past the right edge of the view. */
export function labelX(nodeX: number, nodeSize: number, textWidth: number, viewWidth: number): number {
  const right = nodeX + nodeSize + 7;
  if (right + textWidth + 5 <= viewWidth || viewWidth <= 0) return right;
  const left = nodeX - nodeSize - 7 - textWidth;
  // a label too long for either side stays where most of it shows
  return left - 5 >= 0 ? left : Math.max(5, Math.min(right, viewWidth - textWidth - 5));
}
