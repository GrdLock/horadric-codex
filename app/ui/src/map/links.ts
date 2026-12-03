// Links into the Map page from elsewhere in the app ("Show on map", "Open map", "Open in map").
import type { MapSearch } from '../pages/MapPage';
import type { MarkerPortal, PortalIn } from '../api';
import { zoneKeyOf } from './globals';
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

/** Where a portal into a world stands: the tiles around it, with its zone set on and the global marker
 *  selected (its conditions show in the side panel). Null when it has no position or world. */
export function portalOnMap(build: string, p: PortalIn): MapSearch | null {
  if (!p.pos || p.fromWorld?.sno == null) return null;
  return { ...placeOnMap(build, p.fromWorld.sno, p.pos, zoneKeyOf(p.markerSet?.name)), gm: p.index };
}

/** A marker in a world-coordinate marker set that names a world (a portal gizmo), on its world's map. */
export function markerPortalOnMap(build: string, m: MarkerPortal): MapSearch | null {
  if (!m.pos || !m.worldCoords || m.world == null) return null;
  return placeOnMap(build, m.world, m.pos, zoneKeyOf(m.markerSet.name));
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
