// Links into the Map page from elsewhere in the app ("Show on map", "Open map", "Open in map").
import type { MapSearch } from '../pages/MapPage';
import { areaAround } from './view2d';

const round1 = (v: number) => Math.round(v * 10) / 10;

/** The 3 × 3 tiles around a world position, with a pin on it. `on` names area tags to turn on (e.g. the zone
 *  set a marker sits in, which may be off by default). */
export function placeOnMap(build: string, world: number, p: { x: number; y: number; z: number }, on?: string): MapSearch {
  const a = areaAround(p.x, p.y, 3);
  const out: MapSearch = { build, world, x0: a.x0, y0: a.y0, n: a.n, px: round1(p.x), py: round1(p.y), pz: round1(p.z) };
  if (on) out.on = on;
  return out;
}

/** A whole world, to pick an area from. */
export function worldOnMap(build: string, world: number): MapSearch {
  return { build, world };
}

/** A zone or level area: the map finds the world tiles it covers and outlines them. */
export function placeLink(build: string, place: number): MapSearch {
  return { build, place };
}

/** One scene (a dungeon room, an arena) on its own. */
export function sceneOnMap(build: string, scene: number): MapSearch {
  return { build, scene };
}
