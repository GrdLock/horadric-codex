// Loads minimap textures (walkable-area masks) on demand, tints them and keeps them as small canvases.
// Requests are batched and a few run at once; tiles asked for most recently load first.
import { useCallback, useEffect, useRef, useState } from 'react';
import { mapTextures } from './api';
import { tintMask } from './view2d';

const BATCH = 48;
const IN_FLIGHT = 3;

export interface Minimaps {
  /** The tinted canvas for a texture, undefined while unknown, null when it can't be shown. */
  get: (sno: number) => HTMLCanvasElement | null | undefined;
  /** Asks for textures (in priority order); ones already known or pending are skipped. */
  request: (snos: number[]) => void;
  /** Changes whenever new canvases arrive (redraw on it). */
  version: number;
  /** Why minimaps can't be shown at all (no install, …), once a request has said so. */
  unavailable: string | null;
  /** True for a loaded mask with no walkable ground at all (open water, void). */
  empty: (sno: number) => boolean;
  /** Why one texture couldn't be shown (encrypted, missing, …). */
  problem: (sno: number) => string | undefined;
}

function toCanvas(rgba: Uint8Array, w: number, h: number, interior: boolean): HTMLCanvasElement | null {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  if (!g) return null;
  const img = g.createImageData(w, h);
  tintMask(rgba, img.data, interior);
  g.putImageData(img, 0, 0);
  return c;
}

/** A mask with no walkable pixel (every red value near zero). */
export function isEmptyMask(rgba: ArrayLike<number>): boolean {
  for (let k = 0; k < rgba.length; k += 4) if (rgba[k] > 8) return false;
  return true;
}

/** `install` names the install the textures come from; changing it starts over like a new build. */
export function useMinimaps(buildId: string | null, size: number, interior = false, install: string | null = null): Minimaps {
  const cache = useRef(new Map<number, HTMLCanvasElement | null>());
  const empties = useRef(new Set<number>());
  const problems = useRef(new Map<number, string>());
  const pending = useRef(new Set<number>());
  const queue = useRef<number[]>([]);
  const running = useRef(0);
  const generation = useRef(0);
  const [version, setVersion] = useState(0);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const stop = useRef(false);

  useEffect(() => {
    // a new build, install or size starts over
    generation.current += 1;
    cache.current = new Map();
    empties.current = new Set();
    problems.current = new Map();
    pending.current = new Set();
    queue.current = [];
    running.current = 0;
    stop.current = false;
    setUnavailable(null);
    setVersion((v) => v + 1);
  }, [buildId, size, interior, install]);

  const pump = useCallback(() => {
    if (!buildId || stop.current) return;
    while (running.current < IN_FLIGHT && queue.current.length > 0) {
      const batch = queue.current.splice(0, BATCH);
      const gen = generation.current;
      running.current += 1;
      mapTextures(buildId, batch, size)
        .then((textures) => {
          if (gen !== generation.current) return;
          for (const t of textures) {
            const canvas = t.rgba && t.width > 0 ? toCanvas(t.rgba, t.width, t.height, interior) : null;
            cache.current.set(t.sno, canvas);
            if (canvas && t.rgba && isEmptyMask(t.rgba)) empties.current.add(t.sno);
            if (t.problem) problems.current.set(t.sno, t.problem.kind);
            pending.current.delete(t.sno);
            if (t.problem?.kind === 'noInstall') {
              stop.current = true;
              setUnavailable(t.problem.detail);
            }
          }
          setVersion((v) => v + 1);
        })
        .catch((e: unknown) => {
          if (gen !== generation.current) return;
          for (const sno of batch) {
            cache.current.set(sno, null);
            pending.current.delete(sno);
          }
          stop.current = true;
          setUnavailable(String(e));
        })
        .finally(() => {
          if (gen === generation.current) {
            running.current -= 1;
            pump();
          }
        });
    }
  }, [buildId, size, interior]);

  const request = useCallback(
    (snos: number[]) => {
      if (!buildId || stop.current) return;
      const fresh = snos.filter((s) => !cache.current.has(s) && !pending.current.has(s));
      if (fresh.length === 0) return;
      for (const s of fresh) pending.current.add(s);
      // newest requests first: they are what's on screen now
      queue.current = [...fresh, ...queue.current.filter((s) => !fresh.includes(s))];
      pump();
    },
    [buildId, pump],
  );

  const get = useCallback((sno: number) => cache.current.get(sno), []);
  const empty = useCallback((sno: number) => empties.current.has(sno), []);
  const problem = useCallback((sno: number) => problems.current.get(sno), []);
  return { get, request, version, unavailable, empty, problem };
}
