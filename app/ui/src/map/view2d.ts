// Pure helpers for the 2D map: the world ↔ screen transform (world y points up, screen y down), zooming,
// hit testing, area picking and colours. Kept free of React and the DOM so they can be unit-tested.
import type { Area } from './api';

/** Side of an open-world tile, in metres (matches codex-core). */
export const TILE = 96;
/** Most tiles per side of an area (matches codex-core). */
export const MAX_TILES = 7;

/** Screen = (ox + (x - minx)·s, oy + (maxy - y)·s), in device pixels. */
export interface View {
  s: number;
  ox: number;
  oy: number;
  minx: number;
  maxy: number;
}

export type Bounds = [number, number, number, number];

/** A view showing `bounds` centred in a `width` × `height` canvas, leaving `left` pixels free on the left. */
export function fitView(bounds: Bounds, width: number, height: number, left = 0, margin = 0.94): View {
  const [minx, miny, maxx, maxy] = bounds;
  const w = Math.max(maxx - minx, 1);
  const h = Math.max(maxy - miny, 1);
  const free = Math.max(width - left, 1);
  const s = Math.min(free / w, height / h) * margin;
  return { s, ox: left + (free - w * s) / 2, oy: (height - h * s) / 2, minx, maxy };
}

export function toScreen(v: View, x: number, y: number): [number, number] {
  return [v.ox + (x - v.minx) * v.s, v.oy + (v.maxy - y) * v.s];
}

export function toWorld(v: View, X: number, Y: number): [number, number] {
  return [v.minx + (X - v.ox) / v.s, v.maxy - (Y - v.oy) / v.s];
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
  return { ...v, s, ox: width / 2 - (x - v.minx) * s, oy: height / 2 - (v.maxy - y) * s };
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
