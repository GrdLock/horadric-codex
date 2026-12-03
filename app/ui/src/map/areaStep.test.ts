import { describe, expect, test } from 'vitest';
import { areaStep, type AreaEvent } from './api';

const ev = (stage: string, done: number, total: number): AreaEvent => ({
  buildId: 'b',
  spec: { kind: 'scene', scene: 1 },
  stage,
  done,
  total,
});

describe('area build progress', () => {
  test('names the step and counts across all steps', () => {
    expect(areaStep(ev('tiles', 0, 9))).toEqual({ detail: 'Tiles 1 of 9', progress: 0 });
    expect(areaStep(ev('zone sets', 6, 12)).detail).toBe('Zone sets 7 of 12');
    expect(areaStep(ev('zone sets', 6, 12)).progress).toBeCloseTo(1.5 / 4);
    expect(areaStep(ev('ground colours', 0, 1))).toEqual({ detail: 'Ground colours', progress: 0.75 });
    expect(areaStep(ev('cached', 1, 1)).progress).toBe(1);
  });
});
