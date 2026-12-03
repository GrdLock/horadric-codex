import { describe, expect, test } from 'vitest';
import { cameraViews, medianZ, nearDistance, sectionColour, splitLod } from './lod';

describe('3D detail switching', () => {
  test('near distance grows with model size, within limits', () => {
    expect(nearDistance(1, 600)).toBe(45);
    expect(nearDistance(10, 600)).toBe(140);
    expect(nearDistance(100, 600)).toBe(600);
  });

  test('splits instances into near, far and culled', () => {
    // instances at x = 0, 50, 100, 1000 along a line from the camera at the origin
    const pos = new Float32Array([0, 0, 0, 50, 0, 0, 100, 0, 0, 1000, 0, 0]);
    const near = new Int32Array(4);
    const far = new Int32Array(4);
    expect(splitLod(pos, 4, [0, 0, 0], 60, 500, 1, true, near, far)).toEqual([2, 1]);
    expect(Array.from(near.slice(0, 2))).toEqual([0, 1]);
    expect(far[0]).toBe(2);
    // without a low LOD everything within reach is drawn in full
    expect(splitLod(pos, 4, [0, 0, 0], 60, 500, 1, false, near, far)).toEqual([3, 0]);
    // a big model reaches a bit past the cull distance
    expect(splitLod(pos, 4, [0, 0, 0], 60, 900, 60, true, near, far)).toEqual([2, 2]);
  });

  test('aims the camera at the median height', () => {
    expect(medianZ([0, 0, 5, 0, 0, 1, 0, 0, 3])).toBe(3);
    expect(medianZ([])).toBe(0);
    const views = cameraViews([0, 0, 100, 100], 10, false);
    expect(views.map((v) => v.key)).toEqual(['overview', 'ground', 'top']);
    expect(views[2].target).toEqual([50, 50, 10]);
    expect(views[2].position[2]).toBeCloseTo(115);
    expect(cameraViews([0, 0, 10, 10], 0, true)[1].label).toBe('Inside');
  });

  test('blends section colours across a tile', () => {
    const red: [number, number, number] = [1, 0, 0];
    const blue: [number, number, number] = [0, 0, 1];
    const colours = [
      [red, red],
      [blue, blue],
    ];
    expect(sectionColour(colours, 2, 0, 0)).toEqual([1, 0, 0]);
    expect(sectionColour(colours, 2, 1, 1)).toEqual([0, 0, 1]);
    const mid = sectionColour(colours, 2, 0.5, 0.5);
    expect(mid[0]).toBeCloseTo(0.5);
    expect(mid[2]).toBeCloseTo(0.5);
  });
});
