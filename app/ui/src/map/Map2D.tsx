// The 2D map: a world overview (every tile with its minimap, every global marker; click to pick an area)
// and an area view (every placement in the area, coloured by toggle, with hover names and click to identify).
// Both draw in the game's 45° orientation or on raw world axes (`rot`); tiles are drawn as world paths, so a
// turned tile is a diamond.
import { useEffect, useMemo, useRef, useState } from 'react';
import { makeStyles } from '@fluentui/react-components';
import type { Area, OverviewMarker, Region, WorldOverview } from './api';
import { markerTip, stackAt } from './globals';
import { useCanvas2D, type PointerInfo } from './useCanvas2D';
import type { Minimaps } from './useMinimaps';
import type { PinDrawing, PinMark } from './pins';
import {
  areaAround,
  compassDirs,
  inPolygon,
  labelSearchText,
  markerColour,
  nearest,
  screenBox,
  screenCorners,
  shortTileName,
  tagColour,
  toScreen,
  toWorld,
  TILE,
  worldMatrix,
  type Bounds,
  type View,
} from './view2d';

const BACKGROUND = '#141414';
const GOLD = '#d9b26a';
/** A tile with no minimap texture at all. */
const NO_MINIMAP = '#25303a';
/** A minimap that couldn't be read (encrypted, missing). */
const UNREADABLE = '#3a2530';
/** A mask with no walkable ground (open water, void). */
const EMPTY_MASK = '#18222c';
const REGION = 'rgba(126, 200, 255, 0.75)';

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

function pinTip(m: PinMark): string {
  return `${m.label || 'Your pin'}\nx ${m.p[0].toFixed(1)}, y ${m.p[1].toFixed(1)} (click for details)`;
}

/** A place found with "Find a place": the tiles it covers (lower-left corners) and its global markers. */
export interface PlaceMark {
  tiles: [number, number][];
  points: [number, number, number][];
}

/** Adds a world rectangle to the current path. */
function rectPath(ctx: CanvasRenderingContext2D, v: View, x0: number, y0: number, x1: number, y1: number) {
  const c = screenCorners(v, x0, y0, x1, y1);
  ctx.moveTo(c[0][0], c[0][1]);
  for (let i = 1; i < 4; i++) ctx.lineTo(c[i][0], c[i][1]);
  ctx.closePath();
}

function line(ctx: CanvasRenderingContext2D, v: View, x0: number, y0: number, x1: number, y1: number) {
  const [X0, Y0] = toScreen(v, x0, y0);
  const [X1, Y1] = toScreen(v, x1, y1);
  ctx.moveTo(X0, Y0);
  ctx.lineTo(X1, Y1);
}

/** Gold fill on the place's tiles, an outline around their outer edges, and rings on its markers. When the
 *  tiles are too small to see (a zoomed-out world), a ring around the whole place shows where it is. */
function drawPlace(ctx: CanvasRenderingContext2D, v: View, mark: PlaceMark, fill: number, dpr: number) {
  const px = TILE * v.s;
  const keys = new Set(mark.tiles.map(([x, y]) => `${x},${y}`));
  const has = (x: number, y: number) => keys.has(`${x},${y}`);
  ctx.fillStyle = `rgba(217, 178, 106, ${fill})`;
  ctx.beginPath();
  for (const [x, y] of mark.tiles) rectPath(ctx, v, x, y, x + TILE, y + TILE);
  ctx.fill();
  ctx.beginPath();
  for (const [x, y] of mark.tiles) {
    if (!has(x, y + TILE)) line(ctx, v, x, y + TILE, x + TILE, y + TILE);
    if (!has(x, y - TILE)) line(ctx, v, x, y, x + TILE, y);
    if (!has(x - TILE, y)) line(ctx, v, x, y, x, y + TILE);
    if (!has(x + TILE, y)) line(ctx, v, x + TILE, y, x + TILE, y + TILE);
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
      const [X0, Y0, X1, Y1] = screenBox(v, b[0], b[1], b[2], b[3]);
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
  const m = size / img.width;
  const [a, b, c, d] = worldMatrix(v);
  const [X, Y] = toScreen(v, x, y);
  // image column i → world y + i·m, row j → world x + j·m
  ctx.setTransform(m * c, m * d, m * a, m * b, X, Y);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(img, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** A small compass in the lower-left corner: N is the game's north; x and y show the raw world axes. */
function drawCompass(ctx: CanvasRenderingContext2D, v: View, h: number, dpr: number) {
  const r = 22 * dpr;
  const cx = 16 * dpr + r;
  const cy = h - 16 * dpr - r;
  const { north, x, y } = compassDirs(v);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(20, 20, 20, 0.75)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 1;
  ctx.stroke();
  const arrow = (dir: [number, number], len: number, colour: string, label: string) => {
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + dir[0] * len, cy + dir[1] * len);
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2 * dpr;
    ctx.stroke();
    ctx.fillStyle = colour;
    ctx.font = `${10 * dpr}px "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx + dir[0] * (len + 7 * dpr), cy + dir[1] * (len + 7 * dpr));
  };
  arrow(x, r * 0.45, 'rgba(255, 140, 120, 0.9)', 'x');
  arrow(y, r * 0.45, 'rgba(140, 220, 140, 0.9)', 'y');
  arrow(north, r * 0.62, GOLD, 'N');
  ctx.restore();
}

function drawRegions(ctx: CanvasRenderingContext2D, v: View, regions: Region[], hovered: number, dpr: number) {
  ctx.save();
  regions.forEach((r, i) => {
    ctx.beginPath();
    r.points.forEach(([x, y], k) => {
      const [X, Y] = toScreen(v, x, y);
      if (k === 0) ctx.moveTo(X, Y);
      else ctx.lineTo(X, Y);
    });
    ctx.closePath();
    if (i === hovered) {
      ctx.fillStyle = 'rgba(126, 200, 255, 0.15)';
      ctx.fill();
    }
    ctx.strokeStyle = REGION;
    ctx.lineWidth = (i === hovered ? 2 : 1.2) * dpr;
    ctx.setLineDash([5 * dpr, 3 * dpr]);
    ctx.stroke();
  });
  ctx.restore();
}

/** Whether a world point lies on one of the tiles. */
function onTile(keys: Set<string>, x: number, y: number): boolean {
  return keys.has(`${Math.floor(x / TILE) * TILE},${Math.floor(y / TILE) * TILE}`);
}

/** Your pins on a map: what to draw, which one is picked, and what a click does. */
export interface PinsOnMap {
  drawing: PinDrawing;
  selected: string | null;
  onPick: (m: PinMark | null) => void;
}

/** Draws your pins (a coloured head on a short needle, lines first) and returns their head positions for picking. */
function drawPinMarks(ctx: CanvasRenderingContext2D, v: View, pins: PinsOnMap, w: number, h: number, dpr: number): Float32Array {
  const { marks, lines } = pins.drawing;
  ctx.save();
  for (const l of lines) {
    ctx.beginPath();
    l.points.forEach(([x, y], k) => {
      const [X, Y] = toScreen(v, x, y);
      if (k === 0) ctx.moveTo(X, Y);
      else ctx.lineTo(X, Y);
    });
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 4 * dpr;
    ctx.stroke();
    ctx.strokeStyle = l.colour;
    ctx.lineWidth = 2 * dpr;
    ctx.stroke();
  }
  const heads = new Float32Array(marks.length * 2);
  const r = 5.5 * dpr;
  const visible: number[] = [];
  marks.forEach((m, k) => {
    const [X, Y] = toScreen(v, m.p[0], m.p[1]);
    const top = Y - 16 * dpr;
    heads[k * 2] = X;
    heads[k * 2 + 1] = top;
    if (X < -20 || top < -20 || X > w + 20 || Y > h + 20) return;
    visible.push(k);
    const picked = m.key === pins.selected;
    ctx.beginPath();
    ctx.moveTo(X, Y);
    ctx.lineTo(X, top + r);
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 2 * dpr;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(X, top, picked ? r * 1.3 : r, 0, Math.PI * 2);
    ctx.fillStyle = m.colour;
    ctx.fill();
    ctx.strokeStyle = picked ? '#fff' : '#111';
    ctx.lineWidth = (picked ? 2.5 : 1.5) * dpr;
    ctx.stroke();
  });
  // labels while few enough are on screen to read
  if (visible.length <= 150) {
    ctx.font = `${11 * dpr}px "Segoe UI", sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3 * dpr;
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    for (const k of visible) {
      const m = marks[k];
      if (!m.label) continue;
      const X = heads[k * 2] + r + 4 * dpr;
      const Y = heads[k * 2 + 1];
      ctx.strokeText(m.label, X, Y);
      ctx.fillStyle = '#f2eee6';
      ctx.fillText(m.label, X, Y);
    }
  }
  ctx.restore();
  return heads;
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
  /** The game's 45° orientation (otherwise raw world axes). */
  rot?: boolean;
  /** Territory outlines. */
  showRegions?: boolean;
  /** The global marker shown in the side panel (its #N). */
  selectedGlobal?: number | null;
  /** A click on a global marker picks it (instead of opening the tiles around it). */
  onPickGlobal?: (m: OverviewMarker | null) => void;
  /** Your pins in this world. */
  pins?: PinsOnMap | null;
}

/** A global marker drawn over an area's own markers: a diamond in its data type's colour. */
function drawGlobal(ctx: CanvasRenderingContext2D, X: number, Y: number, r: number, fill: string, selected: boolean, dpr: number) {
  ctx.beginPath();
  ctx.moveTo(X, Y - r);
  ctx.lineTo(X + r, Y);
  ctx.lineTo(X, Y + r);
  ctx.lineTo(X - r, Y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = (selected ? 2.5 : 1.2) * dpr;
  ctx.strokeStyle = selected ? GOLD : '#111';
  ctx.stroke();
}

/** Why a tile looks the way it does, for its tooltip. */
export function tileNote(t: WorldOverview['tiles'][number], minimaps: Minimaps): string {
  const notes: string[] = [];
  if (t.minimap === null) notes.push('no minimap texture');
  else if (minimaps.get(t.minimap) === null) notes.push(`minimap ${minimaps.problem(t.minimap) ?? 'unreadable'}`);
  else if (minimaps.empty(t.minimap)) notes.push('no walkable ground');
  if (t.zone === null) notes.push('in no zone');
  else if (t.zone) notes.push(t.zone);
  return notes.join(' · ');
}

export function WorldMap2D({
  overview,
  minimaps,
  areaSize,
  onPickArea,
  place,
  placeKey,
  rot = false,
  showRegions = false,
  selectedGlobal = null,
  onPickGlobal,
  pins,
}: WorldMap2DProps) {
  const styles = useStyles();
  const [tip, setTip] = useState<Tip | null>(null);
  const hover = useRef<[number, number] | null>(null);
  const hoveredRegion = useRef(-1);
  const markerXY = useRef<Float32Array>(new Float32Array(0));
  const pinXY = useRef<Float32Array>(new Float32Array(0));
  const regions = useMemo(() => overview.regions ?? [], [overview]);
  const tileKeys = useMemo(() => new Set(overview.tiles.map((t) => `${t.x},${t.y}`)), [overview]);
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
    const dpr = window.devicePixelRatio || 1;
    ctx.fillStyle = BACKGROUND;
    ctx.fillRect(0, 0, w, h);
    const px = TILE * v.s;
    const wanted: number[] = [];
    const special: { t: (typeof overview.tiles)[number]; fill: string }[] = [];
    for (const t of overview.tiles) {
      const [X0, Y0, X1, Y1] = screenBox(v, t.x, t.y, t.x + TILE, t.y + TILE);
      if (X0 > w || Y0 > h || X1 < 0 || Y1 < 0) continue;
      const img = t.minimap !== null ? minimaps.get(t.minimap) : null;
      if (img && t.minimap !== null && minimaps.empty(t.minimap)) special.push({ t, fill: EMPTY_MASK });
      else if (img) drawMinimap(ctx, v, img, t.x, t.y, TILE);
      else if (t.minimap === null) special.push({ t, fill: NO_MINIMAP });
      else if (img === null) special.push({ t, fill: UNREADABLE });
      else {
        ctx.fillStyle = '#2a2520';
        ctx.beginPath();
        rectPath(ctx, v, t.x, t.y, t.x + TILE, t.y + TILE);
        ctx.fill();
        if (px >= 10) wanted.push(t.minimap!);
      }
    }
    // tiles without a usable minimap: their own fill, and a dashed edge so they don't read as blocked ground
    for (const { t, fill } of special) {
      ctx.beginPath();
      rectPath(ctx, v, t.x, t.y, t.x + TILE, t.y + TILE);
      ctx.fillStyle = fill;
      ctx.fill();
      if (px >= 6) {
        ctx.setLineDash([3 * dpr, 3 * dpr]);
        ctx.strokeStyle = fill === UNREADABLE ? 'rgba(255,140,170,0.45)' : 'rgba(150,190,230,0.35)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    if (px >= 8) {
      ctx.beginPath();
      for (const t of overview.tiles) if (t.zone !== null) rectPath(ctx, v, t.x, t.y, t.x + TILE, t.y + TILE);
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1;
      ctx.stroke();
      // tiles in no zone: a dotted outline
      ctx.beginPath();
      for (const t of overview.tiles) if (t.zone === null) rectPath(ctx, v, t.x, t.y, t.x + TILE, t.y + TILE);
      ctx.setLineDash([1.5 * dpr, 3 * dpr]);
      ctx.strokeStyle = 'rgba(255,255,255,0.3)';
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (wanted.length) minimaps.request(wanted);
    if (showRegions) drawRegions(ctx, v, regions, hoveredRegion.current, dpr);
    if (place) drawPlace(ctx, v, place, 0.3, dpr);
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
      const isSelected = selectedGlobal !== null && m.index === selectedGlobal;
      ctx.lineWidth = isSelected ? 2.5 * dpr : 1;
      ctx.strokeStyle = isSelected ? GOLD : '#111';
      ctx.stroke();
      // placed off every tile: a red ring
      if (!onTile(tileKeys, m.p[0], m.p[1])) {
        ctx.beginPath();
        ctx.arc(X, Y, r + 3 * dpr, 0, Math.PI * 2);
        ctx.strokeStyle = '#ff6b6b';
        ctx.lineWidth = 1.5 * dpr;
        ctx.stroke();
      }
    });
    markerXY.current = xy;
    pinXY.current = pins ? drawPinMarks(ctx, v, pins, w, h, dpr) : new Float32Array(0);
    if (hover.current) {
      const a = areaAround(hover.current[0], hover.current[1], areaSize);
      ctx.beginPath();
      rectPath(ctx, v, a.x0, a.y0, a.x0 + a.n * TILE, a.y0 + a.n * TILE);
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    drawCompass(ctx, v, h, dpr);
  };

  const onHover = (p: PointerInfo | null, v: View) => {
    if (!p) {
      hover.current = null;
      hoveredRegion.current = -1;
      setTip(null);
      redraw();
      return;
    }
    const [x, y] = toWorld(v, p.X, p.Y);
    hover.current = [x, y];
    hoveredRegion.current = showRegions ? regions.findIndex((r) => inPolygon(r.points, x, y)) : -1;
    redraw();
    const dpr = window.devicePixelRatio || 1;
    const pi = pins ? nearest(pinXY.current, p.X, p.Y, 9 * dpr) : -1;
    if (pi >= 0 && pins) {
      setTip({ x: p.cssX, y: p.cssY, text: pinTip(pins.drawing.marks[pi]) });
      return;
    }
    const i = nearest(markerXY.current, p.X, p.Y, 8 * dpr);
    if (i >= 0) {
      const m = overview.markers[i];
      const off = onTile(tileKeys, m.p[0], m.p[1]) ? '' : '\nplaced outside every tile';
      const more = stackAt(overview.markers, m).length - 1;
      const stacked = more > 0 ? `\n+${more} more on this spot (click to list them)` : '';
      setTip({ x: p.cssX, y: p.cssY, text: `${markerTip(m)}${off}${stacked}` });
      return;
    }
    const tile = overview.tiles.find((t) => x >= t.x && x < t.x + TILE && y >= t.y && y < t.y + TILE);
    const region = hoveredRegion.current >= 0 ? `\nTerritory: ${regions[hoveredRegion.current].name || '?'}` : '';
    if (tile) {
      const note = tileNote(tile, minimaps);
      setTip({ x: p.cssX, y: p.cssY, text: `${shortTileName(tile.name, overview.name)}${note ? `\n${note}` : ''}${region}` });
    } else setTip(region ? { x: p.cssX, y: p.cssY, text: region.trim() } : null);
  };

  const onClick = (p: PointerInfo, v: View) => {
    if (pins) {
      const i = nearest(pinXY.current, p.X, p.Y, 9 * (window.devicePixelRatio || 1));
      if (i >= 0) return pins.onPick(pins.drawing.marks[i]);
    }
    if (onPickGlobal) {
      const i = nearest(markerXY.current, p.X, p.Y, 8 * (window.devicePixelRatio || 1));
      if (i >= 0) return onPickGlobal(overview.markers[i]);
    }
    const [x, y] = toWorld(v, p.X, p.Y);
    const a = areaAround(x, y, areaSize);
    onPickArea(a.x0, a.y0, a.n);
  };

  const fitKey = `world:${overview.world}:${framed ? (placeKey ?? 'place') : ''}`;
  const { canvasRef, redraw } = useCanvas2D({ bounds, draw, onHover, onClick, fitKey, rot });
  useEffect(redraw, [minimaps.version, areaSize, place, showRegions, selectedGlobal, pins, redraw]);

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
  /** The game's 45° orientation (otherwise raw world axes). */
  rot?: boolean;
  /** Global markers in the area, drawn as diamonds over its markers. */
  globals?: OverviewMarker[];
  selectedGlobal?: number | null;
  onPickGlobal?: (m: OverviewMarker | null) => void;
  /** Your pins in this world. */
  pins?: PinsOnMap | null;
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

/** Whether a point lies on one of the area's tiles. */
function inTiles(area: Area, x: number, y: number): boolean {
  return area.tiles.some((t) => x >= t.p[0] && x <= t.p[0] + t.size && y >= t.p[1] && y <= t.p[1] + t.size);
}

export function AreaMap2D(props: AreaMap2DProps) {
  const { area, minimaps, on, showMinimap, showOutlines, staticXY, query, selected, onSelect, worldName, pin, place, rot = false } =
    props;
  const { globals, selectedGlobal = null, onPickGlobal, pins } = props;
  const globalXY = useRef<Float32Array>(new Float32Array(0));
  const pinXY = useRef<Float32Array>(new Float32Array(0));
  const styles = useStyles();
  const [tip, setTip] = useState<Tip | null>(null);
  const shownXY = useRef<{ xy: Float32Array; index: Int32Array }>({ xy: new Float32Array(0), index: new Int32Array(0) });
  const keys = useMemo(() => labelTagKeys(area), [area]);
  const searchText = useMemo(() => labelSearchText(area), [area]);
  const tagLabel = useMemo(() => new Map(area.tags.map((t) => [t.key, t.label])), [area]);
  // world tiles only: a lone scene's markers are in its own frame, and its bounds are its extent
  const outside = useMemo(
    () => (area.interior ? area.labels.map(() => false) : area.labels.map((l) => !inTiles(area, l.p[0], l.p[1]))),
    [area],
  );
  const bounds: Bounds = area.bounds;

  const draw = (ctx: CanvasRenderingContext2D, v: View, w: number, h: number) => {
    ctx.fillStyle = BACKGROUND;
    ctx.fillRect(0, 0, w, h);
    // Ask for missing minimaps on every draw (not once in an effect): the loader starts over when the build
    // or install changes, which drops requests made before it, and each restart triggers a redraw.
    const wanted: number[] = [];
    const dpr = window.devicePixelRatio || 1;
    for (const t of area.tiles) {
      const img = showMinimap && t.minimap !== null ? minimaps.get(t.minimap) : undefined;
      if (showMinimap && t.minimap !== null && img && !minimaps.empty(t.minimap)) drawMinimap(ctx, v, img, t.p[0], t.p[1], t.size);
      else if (showMinimap && (t.minimap === null || img === null || (img && minimaps.empty(t.minimap!)))) {
        ctx.beginPath();
        rectPath(ctx, v, t.p[0], t.p[1], t.p[0] + t.size, t.p[1] + t.size);
        ctx.fillStyle = t.minimap === null ? NO_MINIMAP : img === null ? UNREADABLE : EMPTY_MASK;
        ctx.fill();
      } else if (showMinimap && img === undefined && t.minimap !== null) wanted.push(t.minimap);
    }
    if (wanted.length) minimaps.request(wanted);
    if (showOutlines) {
      for (const t of area.tiles) {
        ctx.beginPath();
        rectPath(ctx, v, t.p[0], t.p[1], t.p[0] + t.size, t.p[1] + t.size);
        ctx.strokeStyle = 'rgba(255,255,255,0.3)';
        ctx.lineWidth = 1;
        ctx.stroke();
        const [X0, Y0, X1, Y1] = screenBox(v, t.p[0], t.p[1], t.p[0] + t.size, t.p[1] + t.size);
        if (X1 - X0 > 90 * dpr) {
          ctx.save();
          ctx.clip();
          ctx.fillStyle = 'rgba(255,255,255,0.55)';
          ctx.font = `${11 * dpr}px "Segoe UI", sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillText(shortTileName(t.name, worldName), (X0 + X1) / 2, (Y0 + Y1) / 2 - (Y1 - Y0) * 0.3);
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
      const radius = keys[i].startsWith('layer:') && !hit ? r * 0.7 : r * (hit ? 1.3 : 1);
      ctx.beginPath();
      ctx.arc(X, Y, radius, 0, Math.PI * 2);
      ctx.fillStyle = tagColour(keys[i]);
      ctx.fill();
      ctx.lineWidth = hit || i === selected ? 2 * dpr : 1;
      ctx.strokeStyle = i === selected ? GOLD : hit ? '#fff' : '#111';
      ctx.stroke();
      if (outside[i]) {
        ctx.beginPath();
        ctx.arc(X, Y, radius + 2.5 * dpr, 0, Math.PI * 2);
        ctx.strokeStyle = '#ff6b6b';
        ctx.lineWidth = 1.5 * dpr;
        ctx.stroke();
      }
    });
    ctx.globalAlpha = 1;
    shownXY.current = { xy, index };
    const gxy = new Float32Array((globals?.length ?? 0) * 2);
    globals?.forEach((m, k) => {
      const [X, Y] = toScreen(v, m.p[0], m.p[1]);
      gxy[k * 2] = X;
      gxy[k * 2 + 1] = Y;
      if (X < -10 || Y < -10 || X > w + 10 || Y > h + 10) return;
      drawGlobal(ctx, X, Y, r * 1.5, markerColour(m.data), m.index === selectedGlobal, dpr);
    });
    globalXY.current = gxy;
    pinXY.current = pins ? drawPinMarks(ctx, v, pins, w, h, dpr) : new Float32Array(0);
    if (pin) drawPin(ctx, ...toScreen(v, pin[0], pin[1]), dpr);
    drawCompass(ctx, v, h, dpr);
  };

  const pick = (p: PointerInfo) => {
    const dpr = window.devicePixelRatio || 1;
    const k = nearest(shownXY.current.xy, p.X, p.Y, 8 * dpr);
    return k >= 0 ? shownXY.current.index[k] : -1;
  };
  /** A global marker under the pointer, when it is nearer than any area marker. */
  const pickGlobal = (p: PointerInfo, label: number): OverviewMarker | null => {
    const dpr = window.devicePixelRatio || 1;
    const g = globals?.length ? nearest(globalXY.current, p.X, p.Y, 9 * dpr) : -1;
    if (g < 0 || !globals) return null;
    if (label >= 0) {
      const k = shownXY.current.index.indexOf(label);
      const dl = Math.hypot(shownXY.current.xy[k * 2] - p.X, shownXY.current.xy[k * 2 + 1] - p.Y);
      const dg = Math.hypot(globalXY.current[g * 2] - p.X, globalXY.current[g * 2 + 1] - p.Y);
      if (dl < dg) return null;
    }
    return globals[g];
  };

  const pinAt = (p: PointerInfo) => (pins ? nearest(pinXY.current, p.X, p.Y, 9 * (window.devicePixelRatio || 1)) : -1);

  const onHover = (p: PointerInfo | null) => {
    if (!p) return setTip(null);
    const pi = pinAt(p);
    if (pi >= 0 && pins) return setTip({ x: p.cssX, y: p.cssY, text: pinTip(pins.drawing.marks[pi]) });
    const i = pick(p);
    const g = pickGlobal(p, i);
    if (g) {
      const more = stackAt(globals ?? [], g).length - 1;
      const stacked = more > 0 ? `\n+${more} more on this spot (click to list them)` : '';
      return setTip({ x: p.cssX, y: p.cssY, text: `Global marker ${markerTip(g)}${stacked}` });
    }
    if (i < 0) return setTip(null);
    const l = area.labels[i];
    const src = area.sources[l.source];
    const chain = src ? area.chains[src.chain] : '';
    const label = (tagLabel.get(keys[i]) ?? keys[i]).replace(/^Tile layer: |^Zone set: /, '');
    const off = outside[i] ? '\nplaced outside the tiles' : '';
    setTip({ x: p.cssX, y: p.cssY, text: `${l.name}  ·  ${label}${chain ? `\n${chain}` : ''}${off}` });
  };

  const onClick = (p: PointerInfo) => {
    const pi = pinAt(p);
    if (pi >= 0 && pins) return pins.onPick(pins.drawing.marks[pi]);
    const i = pick(p);
    const g = pickGlobal(p, i);
    onPickGlobal?.(g);
    onSelect(!g && i >= 0 ? i : null);
  };

  const fitKey = `area:${JSON.stringify(area.spec)}`;
  const { canvasRef, redraw } = useCanvas2D({ bounds, draw, onHover, onClick, fitKey, rot });
  useEffect(redraw, [
    minimaps.version,
    on,
    showMinimap,
    showOutlines,
    staticXY,
    query,
    selected,
    worldName,
    pin,
    place,
    globals,
    selectedGlobal,
    pins,
    redraw,
  ]);

  return (
    <div className={styles.box}>
      <canvas ref={canvasRef} className={styles.canvas} aria-label={`2D map of ${area.title}`} />
      <Tooltip tip={tip} />
    </div>
  );
}
