// Pure helpers for the 2D map: the world ↔ screen transform, zooming, hit testing, area picking and colours.
// Kept free of React and the DOM so they can be unit-tested.
//
// Two orientations: raw axes (world x right, world y up) and the game's, which turns the world 45° like the
// in-game map: screen right = (y − x)/√2, screen up = −(x + y)/√2. The view works in that "plane" and maps world
// points into it first.
import type { Area } from './api';

/** Side of an open-world tile, in metres (matches codex-core). */
export const TILE = 96;
/** Most tiles per side of an area (matches codex-core). */
export const MAX_TILES = 7;

/** Screen = (ox + (u - minx)·s, oy + (maxy - v)·s) in device pixels, where (u, v) is the world point in the
 *  view's plane (see `toPlane`); minx and maxy are plane coordinates. */
export interface View {
  s: number;
  ox: number;
  oy: number;
  minx: number;
  maxy: number;
  /** The game's 45° orientation (otherwise raw world axes). */
  rot?: boolean;
}

export type Bounds = [number, number, number, number];

const R = Math.SQRT1_2;

/** A world point in the view plane: itself on raw axes, turned 45° in the game's orientation. */
export function toPlane(rot: boolean | undefined, x: number, y: number): [number, number] {
  return rot ? [(y - x) * R, -(x + y) * R] : [x, y];
}

export function fromPlane(rot: boolean | undefined, u: number, v: number): [number, number] {
  return rot ? [-(u + v) * R, (u - v) * R] : [u, v];
}

/** The plane bounds around a world rectangle (all four corners, so a turned rectangle fits). */
export function planeBounds(b: Bounds, rot?: boolean): Bounds {
  if (!rot) return b;
  const corners = [toPlane(true, b[0], b[1]), toPlane(true, b[2], b[1]), toPlane(true, b[2], b[3]), toPlane(true, b[0], b[3])];
  const us = corners.map((c) => c[0]);
  const vs = corners.map((c) => c[1]);
  return [Math.min(...us), Math.min(...vs), Math.max(...us), Math.max(...vs)];
}

/** A view showing `bounds` (world) centred in a `width` × `height` canvas, leaving `left` pixels free on the left. */
export function fitView(bounds: Bounds, width: number, height: number, left = 0, margin = 0.94, rot = false): View {
  const [minx, miny, maxx, maxy] = planeBounds(bounds, rot);
  const w = Math.max(maxx - minx, 1);
  const h = Math.max(maxy - miny, 1);
  const free = Math.max(width - left, 1);
  const s = Math.min(free / w, height / h) * margin;
  return { s, ox: left + (free - w * s) / 2, oy: (height - h * s) / 2, minx, maxy, rot };
}

export function toScreen(v: View, x: number, y: number): [number, number] {
  const [u, p] = toPlane(v.rot, x, y);
  return [v.ox + (u - v.minx) * v.s, v.oy + (v.maxy - p) * v.s];
}

export function toWorld(v: View, X: number, Y: number): [number, number] {
  return fromPlane(v.rot, v.minx + (X - v.ox) / v.s, v.maxy - (Y - v.oy) / v.s);
}

/** The world → screen transform as a canvas matrix [a, b, c, d, e, f] (screen = (a·x + c·y + e, b·x + d·y + f)). */
export function worldMatrix(v: View): [number, number, number, number, number, number] {
  const e = v.ox - v.minx * v.s;
  const f = v.oy + v.maxy * v.s;
  return v.rot ? [-v.s * R, v.s * R, v.s * R, v.s * R, e, f] : [v.s, 0, 0, -v.s, e, f];
}

/** The screen corners of a world rectangle, in order around it. */
export function screenCorners(v: View, x0: number, y0: number, x1: number, y1: number): [number, number][] {
  return [toScreen(v, x0, y0), toScreen(v, x1, y0), toScreen(v, x1, y1), toScreen(v, x0, y1)];
}

/** The screen box (X0, Y0, X1, Y1) around a world rectangle. */
export function screenBox(v: View, x0: number, y0: number, x1: number, y1: number): Bounds {
  const c = screenCorners(v, x0, y0, x1, y1);
  const xs = c.map((p) => p[0]);
  const ys = c.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Unit screen directions of game north (world −x −y), world +x and world +y, for the compass. */
export function compassDirs(v: View): { north: [number, number]; x: [number, number]; y: [number, number] } {
  const [a, b, c, d] = worldMatrix(v);
  const unit = (X: number, Y: number): [number, number] => {
    const n = Math.hypot(X, Y) || 1;
    return [X / n, Y / n];
  };
  return { north: unit(-a - c, -b - d), x: unit(a, b), y: unit(c, d) };
}

/** True when (x, y) lies inside the polygon. */
export function inPolygon(points: [number, number][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Zooms by `factor` keeping the screen point (X, Y) over the same world point. */
export function zoomAt(v: View, X: number, Y: number, factor: number): View {
  const s = Math.min(Math.max(v.s * factor, 1e-4), 1e4);
  const f = s / v.s;
  return { ...v, s, ox: X - (X - v.ox) * f, oy: Y - (Y - v.oy) * f };
}

export function panBy(v: View, dx: number, dy: number): View {
  return { ...v, ox: v.ox + dx, oy: v.oy + dy };
}

/** A view centred on a world point at a given scale. */
export function centreOn(v: View, x: number, y: number, s: number, width: number, height: number): View {
  const [u, p] = toPlane(v.rot, x, y);
  return { ...v, s, ox: width / 2 - (u - v.minx) * s, oy: height / 2 - (v.maxy - p) * s };
}

/** Index of the screen point nearest to (X, Y) within `radius`, or -1. `xy` holds X, Y pairs. */
export function nearest(xy: ArrayLike<number>, X: number, Y: number, radius: number): number {
  let best = radius * radius;
  let hit = -1;
  for (let i = 0; i + 1 < xy.length; i += 2) {
    const dx = xy[i] - X;
    const dy = xy[i + 1] - Y;
    const d = dx * dx + dy * dy;
    if (d <= best) {
      best = d;
      hit = i / 2;
    }
  }
  return hit;
}

/** The n × n tile block around a world point, snapped to the tile grid as codex-core does. */
export function areaAround(x: number, y: number, n: number): { x0: number; y0: number; n: number } {
  const size = Math.min(Math.max(Math.round(n), 1), MAX_TILES);
  const half = size / 2;
  // Math.round rounds .5 up; Rust's f64::round rounds away from zero. Match Rust for negative halves.
  const round = (v: number) => (v < 0 ? -Math.round(-v) : Math.round(v)) || 0; // `|| 0` turns -0 into 0
  return { x0: round(x / TILE - half) * TILE, y0: round(y / TILE - half) * TILE, n: size };
}

/** True when two rectangles (x0, y0, x1, y1) overlap. */
export function overlaps(a: Bounds, b: Bounds): boolean {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

/** A colour per tag: zone sets in a blue–violet range, tile layers in muted earth tones. */
export function tagColour(key: string): string {
  if (key.startsWith('zone:')) {
    const layer = key.slice(key.lastIndexOf('(') + 1);
    if (layer.startsWith('Game') || layer.startsWith('Public')) return `hsl(${190 + (hash(key) % 40)} 80% 64%)`;
    return `hsl(${230 + (hash(key) % 90)} 70% 68%)`;
  }
  if (key === 'layer:Game') return 'hsl(42 85% 60%)';
  return `hsl(${(hash(key) % 60) + 20} 32% 56%)`;
}

/** Global markers by data type. */
export const MARKER_COLOURS: Record<string, string> = {
  Portal: '#e0a64b',
  PortalDest: '#7fb4ff',
  Waypoint: '#7ee0c3',
  HiddenCache: '#d68be8',
};

export function markerColour(data: string | null): string {
  return (data && MARKER_COLOURS[data]) || '#b8b0a2';
}

/** Walkable-mask tint: blocked ground dark, walkable ground parchment (lighter grey inside dungeons). */
export function tintMask(rgba: Uint8Array | Uint8ClampedArray, out: Uint8ClampedArray, interior = false): void {
  const lo = [46, 40, 34];
  const hi = interior ? [170, 160, 140] : [214, 196, 158];
  for (let k = 0; k + 3 < rgba.length; k += 4) {
    const v = rgba[k] / 255;
    out[k] = lo[0] + (hi[0] - lo[0]) * v;
    out[k + 1] = lo[1] + (hi[1] - lo[1]) * v;
    out[k + 2] = lo[2] + (hi[2] - lo[2]) * v;
    out[k + 3] = 255;
  }
}

/** What the marker highlight searches, per label (lowercase): its name and its prefab chain, so a search for a
 *  prefab or zone set finds everything placed through it. */
export function labelSearchText(area: Pick<Area, 'labels' | 'sources' | 'chains'>): string[] {
  return area.labels.map((l) => {
    const src = area.sources[l.source];
    return `${l.name} ${src ? (area.chains[src.chain] ?? '') : ''}`.toLowerCase();
  });
}

/** The short name of a tile: the world prefix dropped. */
export function shortTileName(name: string, world?: string): string {
  if (world && name.startsWith(`${world}_`)) return name.slice(world.length + 1);
  return name;
}
