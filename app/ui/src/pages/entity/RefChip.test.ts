import { describe, expect, test } from 'vitest';
import { chipLabel, openAtOf } from './RefChip';

describe('reference chips', () => {
  test('row and marker chips point inside their target', () => {
    expect(openAtOf({ kind: 'gbid', name: 'S15_PopupRift', value: 123 })).toEqual({ row: 'S15_PopupRift' });
    expect(openAtOf({ kind: 'marker', name: 'OWC_Special', value: 28 })).toEqual({ marker: 28 });
    expect(openAtOf({ kind: 'marker', name: 'OWC_Special', value: null })).toBeUndefined();
    expect(openAtOf({ kind: 'sno', name: 'Test', value: null })).toBeUndefined();
  });

  test('labels say what a person would call the target', () => {
    expect(chipLabel({ kind: 'gbid', sno: 1, name: 'Row', display: null, detail: 'GameBalance/T' })).toBe('Row');
  });
});
