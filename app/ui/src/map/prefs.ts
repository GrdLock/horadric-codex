// Map preferences kept in this browser profile (localStorage): the default view, texture quality and draw
// distance. The install chosen for each build is kept by the app in its data folder instead.
import { useEffect, useState } from 'react';

export type MapView = '2d' | '3d';

export interface MapPrefs {
  /** The view a newly opened area starts in; 'last' reuses the one used last. */
  defaultView: MapView | 'last';
  lastView: MapView;
  /** Largest texture side for the 3D view. */
  quality: 512 | 1024;
  /** How far the 3D view draws models, in metres: they fade into fog towards it and aren't drawn past it. */
  drawDistance: number;
  /** 2D on raw world axes (x right, y up) instead of the game's 45° orientation. */
  rawAxes: boolean;
  /** 2D world maps outline territories (arRegionBoundaries). */
  regions: boolean;
}

export const DEFAULT_PREFS: MapPrefs = {
  defaultView: '2d',
  lastView: '2d',
  quality: 512,
  drawDistance: 600,
  rawAxes: false,
  regions: false,
};

const KEY = 'hc.map';
const EVENT = 'hc-map-prefs';

export function readMapPrefs(): MapPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT_PREFS;
    const p = JSON.parse(raw) as Partial<MapPrefs>;
    return {
      defaultView: p.defaultView === '3d' || p.defaultView === 'last' ? p.defaultView : '2d',
      lastView: p.lastView === '3d' ? '3d' : '2d',
      quality: p.quality === 1024 ? 1024 : 512,
      drawDistance:
        typeof p.drawDistance === 'number' && Number.isFinite(p.drawDistance)
          ? Math.min(Math.max(p.drawDistance, 150), 2000)
          : DEFAULT_PREFS.drawDistance,
      rawAxes: p.rawAxes === true,
      regions: p.regions === true,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function writeMapPrefs(change: Partial<MapPrefs>): MapPrefs {
  const next = { ...readMapPrefs(), ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // private window or blocked storage: keep going with the in-memory value
  }
  window.dispatchEvent(new CustomEvent(EVENT));
  return next;
}

/** The view to open an area in. */
export function startView(p: MapPrefs): MapView {
  return p.defaultView === 'last' ? p.lastView : p.defaultView;
}

export function useMapPrefs(): [MapPrefs, (change: Partial<MapPrefs>) => void] {
  const [prefs, setPrefs] = useState(readMapPrefs);
  useEffect(() => {
    const sync = () => setPrefs(readMapPrefs());
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, []);
  return [prefs, (change) => setPrefs(writeMapPrefs(change))];
}
