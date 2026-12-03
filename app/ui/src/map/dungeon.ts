// Pure helpers for the Dungeon view: one tile per scene, and a guess at how 2–4 tiles join from their exits.
import type { InteriorTile } from './api';

export type Dir = 'N' | 'S' | 'E' | 'W';
const STEP: Record<Dir, [number, number]> = { N: [0, 1], S: [0, -1], E: [1, 0], W: [-1, 0] };
const OPPOSITE: Record<Dir, Dir> = { N: 'S', S: 'N', E: 'W', W: 'E' };
const DIRS: Dir[] = ['N', 'E', 'S', 'W'];

/** A tile placed on the guessed grid (x east, y north). */
export interface Placed {
  tile: InteriorTile;
  x: number;
  y: number;
}

/** Most tiles this guesses for; bigger dungeons are shown side by side. */
export const MAX_ASSEMBLED = 4;

/** The interior's tiles, one per scene (the surest link wins; the list comes sorted that way). */
export function uniqueTiles(tiles: InteriorTile[]): InteriorTile[] {
  const seen = new Set<number>();
  return tiles.filter((t) => !seen.has(t.scene.sno) && seen.add(t.scene.sno));
}

function exitsOf(t: InteriorTile): Set<Dir> {
  return new Set([...(t.exits ?? '')].filter((c): c is Dir => c in STEP));
}

/**
 * Joins 2–4 tiles so that every exit meets the opposite exit of a neighbour and no exit is left open; starts from
 * an entrance (a tile named "Entrance", else one with a single exit). Null when the tiles can't be joined that way
 * (or there are too few or too many).
 */
export function assemble(tiles: InteriorTile[]): Placed[] | null {
  const list = uniqueTiles(tiles);
  if (list.length < 2 || list.length > MAX_ASSEMBLED || list.some((t) => !t.exits)) return null;
  const exits = new Map(list.map((t) => [t.scene.sno, exitsOf(t)]));
  if ([...exits.values()].some((e) => e.size === 0)) return null;
  const starts = [...list].sort((a, b) => score(b, exits) - score(a, exits));
  for (const start of starts) {
    const placed: Placed[] = [{ tile: start, x: 0, y: 0 }];
    if (grow(placed, list, exits)) return placed;
  }
  return null;
}

function score(t: InteriorTile, exits: Map<number, Set<Dir>>): number {
  return (/entrance/i.test(t.scene.name) ? 2 : 0) + (exits.get(t.scene.sno)!.size === 1 ? 1 : 0);
}

function grow(placed: Placed[], all: InteriorTile[], exits: Map<number, Set<Dir>>): boolean {
  const at = (x: number, y: number) => placed.find((p) => p.x === x && p.y === y);
  // the first exit that leads nowhere yet
  let open: { x: number; y: number; dir: Dir } | null = null;
  for (const p of placed) {
    for (const d of exits.get(p.tile.scene.sno)!) {
      const [dx, dy] = STEP[d];
      if (!at(p.x + dx, p.y + dy)) {
        open = { x: p.x + dx, y: p.y + dy, dir: d };
        break;
      }
    }
    if (open) break;
  }
  const left = all.filter((t) => !placed.some((p) => p.tile.scene.sno === t.scene.sno));
  if (!open) return left.length === 0;
  for (const t of left) {
    const e = exits.get(t.scene.sno)!;
    if (!e.has(OPPOSITE[open.dir])) continue;
    // every side must agree with what is already next to it
    const fits = DIRS.every((d) => {
      const [dx, dy] = STEP[d];
      const n = at(open!.x + dx, open!.y + dy);
      return !n || e.has(d) === exits.get(n.tile.scene.sno)!.has(OPPOSITE[d]);
    });
    if (!fits) continue;
    placed.push({ tile: t, x: open.x, y: open.y });
    if (grow(placed, all, exits)) return true;
    placed.pop();
  }
  return false;
}

/** Words for a confidence badge. */
export const CONFIDENCE_TEXT = { exact: 'Exact', prefix: 'Prefix', inferred: 'Inferred' } as const;

/** What each rule means, for tooltips. */
export const RULE_TEXT: Record<string, string> = {
  layerName: 'The layer is named after the world',
  family: "The layer shares the world's name family",
  relatedLayer: 'The layer is named after a file linked to the world',
  portalSibling: 'The layer has a portal to the same place as the world',
  tileset: "The tile belongs to the world's tileset",
};
