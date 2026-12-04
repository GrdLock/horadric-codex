import { describe, expect, test } from 'vitest';
import { isEffectPart } from './modelScene';

describe('model preview', () => {
  test('hides untextured fx parts unless asked', () => {
    expect(isEffectPart('fxShellMat', undefined)).toBe(true);
    expect(isEffectPart('FXMeshMat', undefined)).toBe(true);
    expect(isEffectPart('fxShellMat', 12)).toBe(false);
    expect(isEffectPart('Test_Staff_mat', undefined)).toBe(false);
  });
});
