import { describe, expect, test } from 'vitest';
import {
  areaAround,
  compassDirs,
  fitView,
  inPolygon,
  labelSearchText,
  nearest,
  overlaps,
  shortTileName,
  tagColour,
  tintMask,
  toScreen,
  toWorld,
  worldMatrix,
  zoomAt,
} from './view2d';
import { isEmptyMask } from './useMinimaps';

describe('2D view maths', () => {
  test('fits bounds into the canvas and round-trips points', () => {
    const v = fitView([-100, -50, 100, 50], 800, 600);
    // 200 m wide into 800 px with a 6% margin
    expect(v.s).toBeCloseTo((800 / 200) * 0.94);
    const [X, Y] = toScreen(v, 0, 0);
    expect(X).toBeCloseTo(400);
    expect(Y).toBeCloseTo(300);
    const [x, y] = toWorld(v, 123, 456);
    const [X2, Y2] = toScreen(v, x, y);
    expect(X2).toBeCloseTo(123);
    expect(Y2).toBeCloseTo(456);
  });

  test('world y points up on screen', () => {
    const v = fitView([0, 0, 10, 10], 100, 100);
    expect(toScreen(v, 0, 10)[1]).toBeLessThan(toScreen(v, 0, 0)[1]);
  });

  test('the game orientation turns the world 45°: right = (y − x)/√2, up = −(x + y)/√2', () => {
    const v = fitView([-100, -100, 100, 100], 800, 800, 0, 0.94, true);
    const [X0, Y0] = toScreen(v, 0, 0);
    expect(X0).toBeCloseTo(400);
    expect(Y0).toBeCloseTo(400);
    // world +y goes right and down; world +x goes left and down; −x −y goes straight up
    const [Xy, Yy] = toScreen(v, 0, 10);
    expect(Xy - X0).toBeCloseTo((10 / Math.SQRT2) * v.s);
    expect(Yy - Y0).toBeCloseTo((10 / Math.SQRT2) * v.s);
    const [Xn, Yn] = toScreen(v, -10, -10);
    expect(Xn).toBeCloseTo(X0);
    expect(Yn).toBeLessThan(Y0);
    // round trip, and the canvas matrix agrees with toScreen
    const [x, y] = toWorld(v, 123, 456);
    expect(toScreen(v, x, y)[0]).toBeCloseTo(123);
    expect(toScreen(v, x, y)[1]).toBeCloseTo(456);
    const [a, b, c, d, e, f] = worldMatrix(v);
    expect(a * 30 + c * -20 + e).toBeCloseTo(toScreen(v, 30, -20)[0]);
    expect(b * 30 + d * -20 + f).toBeCloseTo(toScreen(v, 30, -20)[1]);
    // a 200 m square turned 45° is 283 m across
    expect(v.s).toBeCloseTo((800 / (200 * Math.SQRT2)) * 0.94);
    // the compass: north is up when turned, down-left on raw axes
    expect(compassDirs(v).north[1]).toBeCloseTo(-1);
    const raw = compassDirs(fitView([0, 0, 10, 10], 100, 100));
    expect(raw.north[0]).toBeLessThan(0);
    expect(raw.north[1]).toBeGreaterThan(0);
    expect(raw.x).toEqual([1, 0]);
  });

  test('point in polygon and empty masks', () => {
    const tri: [number, number][] = [
      [0, 0],
      [10, 0],
      [5, 10],
    ];
    expect(inPolygon(tri, 5, 3)).toBe(true);
    expect(inPolygon(tri, 9, 9)).toBe(false);
    expect(isEmptyMask(new Uint8Array([0, 0, 0, 255, 3, 3, 3, 255]))).toBe(true);
    expect(isEmptyMask(new Uint8Array([0, 0, 0, 255, 200, 200, 200, 255]))).toBe(false);
  });

  test('zooming keeps the point under the cursor still', () => {
    const v = fitView([0, 0, 96, 96], 500, 400);
    const before = toWorld(v, 120, 80);
    const z = zoomAt(v, 120, 80, 2.5);
    expect(z.s).toBeCloseTo(v.s * 2.5);
    const after = toWorld(z, 120, 80);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
  });

  test('snaps areas to the tile grid like codex-core', () => {
    expect(areaAround(-390, -225, 5)).toEqual({ x0: -672, y0: -480, n: 5 });
    expect(areaAround(10, 10, 1)).toEqual({ x0: 0, y0: 0, n: 1 });
    // halves round away from zero, as Rust's f64::round does
    expect(areaAround(-96, 0, 1).x0).toBe(-192); // -1.5 → -2 (JS Math.round would give -1)
    expect(areaAround(96, 0, 1).x0).toBe(96); // 0.5 → 1
    expect(areaAround(0, 0, 40).n).toBe(7);
  });

  test('finds the nearest point within a radius', () => {
    const xy = [0, 0, 10, 10, 50, 50];
    expect(nearest(xy, 9, 9, 5)).toBe(1);
    expect(nearest(xy, 30, 30, 5)).toBe(-1);
    expect(nearest([], 0, 0, 5)).toBe(-1);
  });

  test('overlap, names and colours', () => {
    expect(overlaps([0, 0, 10, 10], [5, 5, 20, 20])).toBe(true);
    expect(overlaps([0, 0, 10, 10], [10, 0, 20, 10])).toBe(false);
    expect(shortTileName('Test_World_Tile_A', 'Test_World')).toBe('Tile_A');
    expect(shortTileName('Other_Tile', 'Test_World')).toBe('Other_Tile');
    expect(tagColour('layer:Game')).toBe('hsl(42 85% 60%)');
    expect(tagColour('zone:Test (Game)')).toBe(tagColour('zone:Test (Game)'));
    expect(tagColour('zone:Test (Game)')).toMatch(/^hsl\((19\d|2[0-2]\d) /);
  });

  test('the marker highlight searches names and prefab chains', () => {
    const text = labelSearchText({
      labels: [
        { p: [0, 0, 0], name: 'Test_Cairn', source: 0, model: false },
        { p: [0, 0, 0], name: 'Test_Loose', source: 5, model: false },
      ],
      sources: [{ tag: 0, chain: 0, actor: 1, set: 2 }],
      chains: ['Test_Zone (Game) › Test_Season_Prefab'],
    });
    expect(text).toEqual(['test_cairn test_zone (game) › test_season_prefab', 'test_loose ']);
  });

  test('tints a walkable mask from dark to parchment', () => {
    const out = new Uint8ClampedArray(8);
    tintMask(new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]), out);
    expect(Array.from(out)).toEqual([46, 40, 34, 255, 214, 196, 158, 255]);
  });
});
