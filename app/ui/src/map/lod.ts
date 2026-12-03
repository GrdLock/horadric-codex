// Detail switching and camera framing for the 3D view, kept free of three.js so they can be unit-tested.

export type V3 = [number, number, number];
export type Bounds = [number, number, number, number];

/** Distance within which a model of bounding radius `r` (already scaled) is drawn in full detail. Big models
 *  switch later, so buildings don't pop; nothing switches beyond the draw distance. */
export function nearDistance(r: number, drawDistance: number): number {
  return Math.min(Math.max(45, r * 14), drawDistance);
}

/**
 * Splits instances by distance to the camera. `pos` holds x, y, z per instance. Instances within `near` go to
 * `nearOut`, the rest within `cull` (plus the model's size `r`) to `farOut`, and the rest aren't drawn. A model
 * without a low LOD (`hasFar` false) draws every instance within reach in full detail. Returns the two counts.
 */
export function splitLod(
  pos: Float32Array,
  n: number,
  cam: V3,
  near: number,
  cull: number,
  r: number,
  hasFar: boolean,
  nearOut: Int32Array,
  farOut: Int32Array,
): [number, number] {
  const near2 = near * near;
  const reach = cull + 2 * r;
  const cull2 = reach * reach;
  let a = 0;
  let b = 0;
  for (let i = 0; i < n; i++) {
    const dx = pos[i * 3] - cam[0];
    const dy = pos[i * 3 + 1] - cam[1];
    const dz = pos[i * 3 + 2] - cam[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > cull2) continue;
    if (!hasFar || d2 < near2) nearOut[a++] = i;
    else farOut[b++] = i;
  }
  return [a, b];
}

/** The median of up to `sample` heights from x, y, z triples (the ground level to aim the camera at). */
export function medianZ(pos: ArrayLike<number>, sample = 4000): number {
  const n = Math.floor(pos.length / 3);
  if (n === 0) return 0;
  const step = Math.max(1, Math.floor(n / sample));
  const zs: number[] = [];
  for (let i = 0; i < n; i += step) zs.push(pos[i * 3 + 2]);
  zs.sort((x, y) => x - y);
  return zs[zs.length >> 1];
}

export interface CameraView {
  key: 'overview' | 'ground' | 'top';
  label: string;
  position: V3;
  target: V3;
}

/** Camera presets for an area: a three-quarter overview, a view near the ground, and straight down. */
export function cameraViews(bounds: Bounds, groundZ: number, interior: boolean): CameraView[] {
  const [x0, y0, x1, y1] = bounds;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const span = Math.max(x1 - x0, y1 - y0, 10);
  return [
    {
      key: 'overview',
      label: 'Overview',
      position: [cx + span * 0.32, cy - span * 0.42, groundZ + span * 0.33],
      target: [cx, cy, groundZ],
    },
    {
      key: 'ground',
      label: interior ? 'Inside' : 'Ground level',
      position: [cx + span * 0.08, cy - span * 0.1, groundZ + (interior ? 6 : 14)],
      target: [cx - span * 0.05, cy + span * 0.06, groundZ + 2],
    },
    { key: 'top', label: 'Top-down', position: [cx + 0.01, cy, groundZ + span * 1.05], target: [cx, cy, groundZ] },
  ];
}

/** Bilinear blend of per-section colours over a heightfield vertex, as fractions of the tile (0..1). */
export function sectionColour(colours: V3[][], lines: number, u: number, v: number): V3 {
  const L = Math.max(lines, 1);
  const fu = Math.min(Math.max(u * L - 0.5, 0), L - 1);
  const fv = Math.min(Math.max(v * L - 0.5, 0), L - 1);
  const u0 = Math.floor(fu);
  const v0 = Math.floor(fv);
  const u1 = Math.min(u0 + 1, L - 1);
  const v1 = Math.min(v0 + 1, L - 1);
  const tu = fu - u0;
  const tv = fv - v0;
  const out: V3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    out[c] =
      (colours[u0][v0][c] * (1 - tu) + colours[u1][v0][c] * tu) * (1 - tv) +
      (colours[u0][v1][c] * (1 - tu) + colours[u1][v1][c] * tu) * tv;
  }
  return out;
}
