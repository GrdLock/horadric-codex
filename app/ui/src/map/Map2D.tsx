// The 2D map: a world overview (every tile with its minimap, every global marker; click to pick an area)
// and an area view (every placement in the area, coloured by toggle, with hover names and click to identify).
import { useEffect, useMemo, useRef, useState } from 'react';
import { makeStyles } from '@fluentui/react-components';
import type { Area, WorldOverview } from './api';
import { useCanvas2D, type PointerInfo } from './useCanvas2D';
import type { Minimaps } from './useMinimaps';
import {
  areaAround,
  labelSearchText,
  markerColour,
  nearest,
  shortTileName,
  tagColour,
  toScreen,
  toWorld,
  TILE,
  type Bounds,
  type View,
} from './view2d';

const BACKGROUND = '#141414';
const GOLD = '#d9b26a';

const useStyles = makeStyles({
  box: { position: 'relative', flex: '1 1 auto', minHeight: 0, minWidth: 0, overflow: 'hidden', borderRadius: '8px' },
  canvas: { display: 'block', width: '100%', height: '100%', cursor: 'grab', backgroundColor: BACKGROUND },
  tip: {
    position: 'absolute',
    pointerEvents: 'none',
    backgroundColor: 'rgba(20, 20, 20, 0.92)',
    color: '#e8e4dc',
    border: '1px solid #555',
    borderRadius: '6px',
    padding: '4px 8px',
    fontSize: '12px',
    whiteSpace: 'pre',
    zIndex: 2,
    maxWidth: '520px',
    overflow: 'hidden',
  },
});

interface Tip {
  x: number;
  y: number;
  text: string;
}

function Tooltip({ tip }: { tip: Tip | null }) {
  const styles = useStyles();
  if (!tip) return null;
  return (
    <div className={styles.tip} style={{ left: tip.x + 14, top: tip.y + 10 }}>
      {tip.text}
    </div>
  );
}

/** A place found with "Find a place": the tiles it covers (lower-left corners) and its global markers. */
export interface PlaceMark {
  tiles: [number, number][];
  points: [number, number, number][];
}

/** Gold fill on the place's tiles, an outline around their outer edges, and rings on its markers. When the
 *  tiles are too small to see (a zoomed-out world), a ring around the whole place shows where it is. */
function drawPlace(ctx: CanvasRenderingContext2D, v: View, mark: PlaceMark, fill: number, dpr: number) {
  const px = TILE * v.s;
  const keys = new Set(mark.tiles.map(([x, y]) => `${x},${y}`));
  const has = (x: number, y: number) => keys.has(`${x},${y}`);
  ctx.fillStyle = `rgba(217, 178, 106, ${fill})`;
  for (const [x, y] of mark.tiles) {
    const [X, Y] = toScreen(v, x, y + TILE);
    ctx.fillRect(X, Y, px, px);
  }
  ctx.beginPath();
  for (const [x, y] of mark.tiles) {
    // screen: (X, Y) is the top-left corner (world y + TILE is the top edge)
    const [X, Y] = toScreen(v, x, y + TILE);
    const edge = (x0: number, y0: number, x1: number, y1: number) => {
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
    };
    if (!has(x, y + TILE)) edge(X, Y, X + px, Y);
    if (!has(x, y - TILE)) edge(X, Y + px, X + px, Y + px);
    if (!has(x - TILE, y)) edge(X, Y, X, Y + px);
    if (!has(x + TILE, y)) edge(X + px, Y, X + px, Y + px);
  }
  ctx.strokeStyle = GOLD;
  ctx.lineWidth = 2.5 * dpr;
  ctx.stroke();
  for (const p of mark.points) {
    const [X, Y] = toScreen(v, p[0], p[1]);
    ctx.beginPath();
    ctx.arc(X, Y, 7 * dpr, 0, Math.PI * 2);
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 4 * dpr;
    ctx.stroke();
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 2 * dpr;
    ctx.stroke();
  }
  if (px < 12 * dpr) {
    const b = placeBounds(mark);
    if (b) {
      const [X0, Y0] = toScreen(v, b[0], b[3]);
      const [X1, Y1] = toScreen(v, b[2], b[1]);
      const r = Math.max(Math.hypot(X1 - X0, Y1 - Y0) / 2 + 8 * dpr, 16 * dpr);
      ctx.beginPath();
      ctx.arc((X0 + X1) / 2, (Y0 + Y1) / 2, r, 0, Math.PI * 2);
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 2 * dpr;
      ctx.stroke();
    }
  }
}

/** x0, y0, x1, y1 around a place's tiles and markers, or null when it has neither. */
export function placeBounds(mark: PlaceMark): Bounds | null {
  let b: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of mark.tiles) b = [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x + TILE), Math.max(b[3], y + TILE)];
  for (const [x, y] of mark.points) b = [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)];
  return Number.isFinite(b[0]) ? b : null;
}

/** Draws a tile's minimap: image row = world x, column = world y. */
function drawMinimap(ctx: CanvasRenderingContext2D, v: View, img: HTMLCanvasElement, x: number, y: number, size: number) {
  const k = (size / img.width) * v.s;
  const [X, Y] = toScreen(v, x, y);
  ctx.setTransform(0, -k, k, 0, X, Y);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(img, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

// ---- world mode ------------------------------------------------------------------------------------------

export interface WorldMap2DProps {
  overview: WorldOverview;
  minimaps: Minimaps;
  /** Tiles per side of the area a click picks. */
  areaSize: number;
  onPickArea: (x0: number, y0: number, n: number) => void;
  /** A found place to outline; the view starts framed on it. */
  place?: PlaceMark | null;
  /** Changes when another place is outlined (refits the view). */
  placeKey?: string;
}

export function WorldMap2D({ overview, minimaps, areaSize, onPickArea, place, placeKey }: WorldMap2DProps) {
  const styles = useStyles();
  const [tip, setTip] = useState<Tip | null>(null);
  const hover = useRef<[number, number] | null>(null);
  const markerXY = useRef<Float32Array>(new Float32Array(0));
  const framed = place ? placeBounds(place) : null;
  // frame a found place with some of its surroundings (at least 9 tiles across)
  const bounds: Bounds = framed
    ? (() => {
        const cx = (framed[0] + framed[2]) / 2;
        const cy = (framed[1] + framed[3]) / 2;
        const half = Math.max(framed[2] - framed[0], framed[3] - framed[1], 9 * TILE) * 0.65;
        return [cx - half, cy - half, cx + half, cy + half];
      })()
    : overview.bounds;

  const draw = (ctx: CanvasRenderingContext2D, v: View, w: number, h: number) => {
    ctx.fillStyle = BACKGROUND;
    ctx.fillRect(0, 0, w, h);
    const px = TILE * v.s;
    const wanted: number[] = [];
    for (const t of overview.tiles) {
      const [X, Y] = toScreen(v, t.x, t.y + TILE);
      if (X > w || Y > h || X + px < 0 || Y + px < 0) continue;
      const img = t.minimap !== null ? minimaps.get(t.minimap) : null;
      if (img) drawMinimap(ctx, v, img, t.x, t.y, TILE);
      else {
        ctx.fillStyle = '#2a2520';
        ctx.fillRect(X, Y, px, px);
        if (t.minimap !== null && img === undefined && px >= 10) wanted.push(t.minimap);
      }
      if (px >= 8) {
        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.lineWidth = 1;
        ctx.strokeRect(X, Y, px, px);
      }
    }
    if (wanted.length) minimaps.request(wanted);
    if (place) drawPlace(ctx, v, place, 0.3, window.devicePixelRatio || 1);
    const r = Math.min(Math.max(v.s * 1.5, 2), 6);
    const xy = new Float32Array(overview.markers.length * 2);
    overview.markers.forEach((m, i) => {
      const [X, Y] = toScreen(v, m.p[0], m.p[1]);
      xy[i * 2] = X;
      xy[i * 2 + 1] = Y;
      if (X < -10 || Y < -10 || X > w + 10 || Y > h + 10) return;
      ctx.beginPath();
      ctx.arc(X, Y, r, 0, Math.PI * 2);
      ctx.fillStyle = markerColour(m.data);
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#111';
      ctx.stroke();
    });
    markerXY.current = xy;
    if (hover.current) {
      const a = areaAround(hover.current[0], hover.current[1], areaSize);
      const [X, Y] = toScreen(v, a.x0, a.y0 + a.n * TILE);
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 2;
      ctx.strokeRect(X, Y, a.n * TILE * v.s, a.n * TILE * v.s);
    }
  };

  const onHover = (p: PointerInfo | null, v: View) => {
    if (!p) {
      hover.current = null;
      setTip(null);
      redraw();
      return;
    }
    const [x, y] = toWorld(v, p.X, p.Y);
    hover.current = [x, y];
    redraw();
    const dpr = window.devicePixelRatio || 1;
    const i = nearest(markerXY.current, p.X, p.Y, 8 * dpr);
    if (i >= 0) {
      const m = overview.markers[i];
      setTip({ x: p.cssX, y: p.cssY, text: `${m.name ?? `Actor ${m.actor ?? '?'}`}  ·  ${m.data ?? 'marker'}` });
      return;
    }
    const tile = overview.tiles.find((t) => x >= t.x && x < t.x + TILE && y >= t.y && y < t.y + TILE);
    setTip(tile ? { x: p.cssX, y: p.cssY, text: shortTileName(tile.name, overview.name) } : null);
  };

  const onClick = (p: PointerInfo, v: View) => {
    const [x, y] = toWorld(v, p.X, p.Y);
    const a = areaAround(x, y, areaSize);
    onPickArea(a.x0, a.y0, a.n);
  };

  const fitKey = `world:${overview.world}:${framed ? (placeKey ?? 'place') : ''}`;
  const { canvasRef, redraw } = useCanvas2D({ bounds, draw, onHover, onClick, fitKey });
  useEffect(redraw, [minimaps.version, areaSize, place, redraw]);

  return (
    <div className={styles.box}>
      <canvas ref={canvasRef} className={styles.canvas} aria-label={`Map of ${overview.name}`} />
      <Tooltip tip={tip} />
    </div>
  );
}

// ---- area mode -------------------------------------------------------------------------------------------

export interface AreaMap2DProps {
  area: Area;
  minimaps: Minimaps;
  /** Tag key → shown. */
  on: Record<string, boolean>;
  showMinimap: boolean;
  showOutlines: boolean;
  /** Static scenery positions (x, y pairs), drawn as faint dots when given. */
  staticXY: Float32Array | null;
  /** Labels whose name or prefab chain contains this (lowercase) are highlighted. */
  query: string;
  selected: number | null;
  onSelect: (label: number | null) => void;
  worldName?: string;
  /** A place to mark (x, y), e.g. the placement a "Show on map" link came from. */
  pin?: [number, number] | null;
  /** A found place to outline. */
  place?: PlaceMark | null;
}

/** A map pin whose point is at (X, Y): a gold head on a short needle, drawn over the markers. */
function drawPin(ctx: CanvasRenderingContext2D, X: number, Y: number, dpr: number) {
  const r = 7 * dpr;
  const top = Y - 22 * dpr;
  ctx.beginPath();
  ctx.moveTo(X, Y);
  ctx.lineTo(X, top + r);
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 2 * dpr;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(X, top, r, 0, Math.PI * 2);
  ctx.fillStyle = GOLD;
  ctx.fill();
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 1.5 * dpr;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(X, Y, 2.5 * dpr, 0, Math.PI * 2);
  ctx.fillStyle = '#111';
  ctx.fill();
}

export function labelTagKeys(area: Area): string[] {
  return area.labels.map((l) => area.tags[area.sources[l.source]?.tag]?.key ?? '');
}

export function AreaMap2D(props: AreaMap2DProps) {
  const { area, minimaps, on, showMinimap, showOutlines, staticXY, query, selected, onSelect, worldName, pin, place } = props;
  const styles = useStyles();
  const [tip, setTip] = useState<Tip | null>(null);
  const shownXY = useRef<{ xy: Float32Array; index: Int32Array }>({ xy: new Float32Array(0), index: new Int32Array(0) });
  const keys = useMemo(() => labelTagKeys(area), [area]);
  const searchText = useMemo(() => labelSearchText(area), [area]);
  const tagLabel = useMemo(() => new Map(area.tags.map((t) => [t.key, t.label])), [area]);
  const bounds: Bounds = area.bounds;

  const draw = (ctx: CanvasRenderingContext2D, v: View, w: number, h: number) => {
    ctx.fillStyle = BACKGROUND;
    ctx.fillRect(0, 0, w, h);
    // Ask for missing minimaps on every draw (not once in an effect): the loader starts over when the build
    // or install changes, which drops requests made before it, and each restart triggers a redraw.
    const wanted: number[] = [];
    for (const t of area.tiles) {
      if (showMinimap && t.minimap !== null) {
        const img = minimaps.get(t.minimap);
        if (img) drawMinimap(ctx, v, img, t.p[0], t.p[1], t.size);
        else if (img === undefined) wanted.push(t.minimap);
      }
    }
    if (wanted.length) minimaps.request(wanted);
    const dpr = window.devicePixelRatio || 1;
    if (showOutlines) {
      for (const t of area.tiles) {
        const [X, Y] = toScreen(v, t.p[0], t.p[1] + t.size);
        const px = t.size * v.s;
        ctx.strokeStyle = 'rgba(255,255,255,0.3)';
        ctx.lineWidth = 1;
        ctx.strokeRect(X, Y, px, px);
        if (px > 90 * dpr) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(X, Y, px, px);
          ctx.clip();
          ctx.fillStyle = 'rgba(255,255,255,0.55)';
          ctx.font = `${11 * dpr}px "Segoe UI", sans-serif`;
          ctx.fillText(shortTileName(t.name, worldName), X + 6 * dpr, Y + 16 * dpr);
          ctx.restore();
        }
      }
    }
    if (place) drawPlace(ctx, v, place, 0.1, dpr);
    if (staticXY) {
      ctx.fillStyle = 'rgba(120, 108, 92, 0.55)';
      ctx.beginPath();
      for (let i = 0; i + 1 < staticXY.length; i += 2) {
        const [X, Y] = toScreen(v, staticXY[i], staticXY[i + 1]);
        if (X >= 0 && Y >= 0 && X <= w && Y <= h) ctx.rect(X - 1, Y - 1, 2, 2);
      }
      ctx.fill();
    }
    const r = Math.min(Math.max(v.s * 0.3, 2.5), 9);
    const order: number[] = [];
    const matches = (i: number) => query !== '' && searchText[i].includes(query);
    area.labels.forEach((_, i) => {
      if (on[keys[i]]) order.push(i);
    });
    const rank = (i: number) => (matches(i) ? 3 : i === selected ? 4 : keys[i].startsWith('zone:') ? 1 : 0);
    order.sort((a, b) => rank(a) - rank(b));
    const xy = new Float32Array(order.length * 2);
    const index = new Int32Array(order.length);
    order.forEach((i, k) => {
      const l = area.labels[i];
      const [X, Y] = toScreen(v, l.p[0], l.p[1]);
      xy[k * 2] = X;
      xy[k * 2 + 1] = Y;
      index[k] = i;
      if (X < -10 || Y < -10 || X > w + 10 || Y > h + 10) return;
      const hit = matches(i);
      ctx.globalAlpha = query !== '' && !hit ? 0.35 : 1;
      ctx.beginPath();
      ctx.arc(X, Y, keys[i].startsWith('layer:') && !hit ? r * 0.7 : r * (hit ? 1.3 : 1), 0, Math.PI * 2);
      ctx.fillStyle = tagColour(keys[i]);
      ctx.fill();
      ctx.lineWidth = hit || i === selected ? 2 * dpr : 1;
      ctx.strokeStyle = i === selected ? GOLD : hit ? '#fff' : '#111';
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
    shownXY.current = { xy, index };
    if (pin) drawPin(ctx, ...toScreen(v, pin[0], pin[1]), dpr);
  };

  const pick = (p: PointerInfo) => {
    const dpr = window.devicePixelRatio || 1;
    const k = nearest(shownXY.current.xy, p.X, p.Y, 8 * dpr);
    return k >= 0 ? shownXY.current.index[k] : -1;
  };

  const onHover = (p: PointerInfo | null) => {
    if (!p) return setTip(null);
    const i = pick(p);
    if (i < 0) return setTip(null);
    const l = area.labels[i];
    const src = area.sources[l.source];
    const chain = src ? area.chains[src.chain] : '';
    const label = (tagLabel.get(keys[i]) ?? keys[i]).replace(/^Tile layer: |^Zone set: /, '');
    setTip({ x: p.cssX, y: p.cssY, text: `${l.name}  ·  ${label}${chain ? `\n${chain}` : ''}` });
  };

  const onClick = (p: PointerInfo) => {
    const i = pick(p);
    onSelect(i >= 0 ? i : null);
  };

  const fitKey = `area:${JSON.stringify(area.spec)}`;
  const { canvasRef, redraw } = useCanvas2D({ bounds, draw, onHover, onClick, fitKey });
  useEffect(redraw, [minimaps.version, on, showMinimap, showOutlines, staticXY, query, selected, worldName, pin, place, redraw]);

  return (
    <div className={styles.box}>
      <canvas ref={canvasRef} className={styles.canvas} aria-label={`2D map of ${area.title}`} />
      <Tooltip tip={tip} />
    </div>
  );
}
