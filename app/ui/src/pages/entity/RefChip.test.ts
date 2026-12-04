import { describe, expect, test } from 'vitest';
import { chipLabel, chipTags, openAtOf } from './RefChip';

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

describe('marker chips', () => {
  test('are named after what the marker places', () => {
    const marker = { sno: 7, group: 'Actor', name: 'World_SecretCellar_Door', display: null, status: 'ok' as const };
    expect(chipLabel({ kind: 'marker', sno: 3, name: 'OWC_Special', display: null, detail: '#28', marker })).toBe(
      'World_SecretCellar_Door',
    );
    expect(chipLabel({ kind: 'marker', sno: 3, name: 'OWC_Special', display: null, detail: '#28' })).toBe('OWC_Special');
  });
});

describe('outgoing references', () => {
  test('open GameBalance rows and markers inside their file', async () => {
    const { outAt } = await import('./RefsOut');
    const base = { target: { sno: 1, group: 'GameBalance', name: 'DungeonArchetypes', display: null, status: 'ok' as const }, paths: [], count: 1 };
    expect(outAt({ ...base, kind: 'gbid', detail: 'S15_PopupRift (type 41)', value: 5 })).toEqual({ row: 'S15_PopupRift' });
    expect(outAt({ ...base, kind: 'gbid', detail: 'GBID 5 (type 41)', value: 5 })).toBeNull();
    expect(outAt({ ...base, kind: 'marker', detail: 'marker #28', value: 28 })).toEqual({ marker: 28 });
    expect(outAt({ ...base, kind: 'sno', detail: null, value: null })).toBeNull();
  });
});

describe('chip tags', () => {
  test('mark PTR / cheat files and placeholders by name', () => {
    expect(chipTags('PTR_CheatVendor_Test', null)).toEqual(['PTR']);
    expect(chipTags('Test', '[PH] Test Vendor')).toEqual(['PH']);
    expect(chipTags('Test', 'Test Tracker (PH)')).toEqual(['PH']);
    expect(chipTags('Test', 'Phalanx')).toEqual([]);
  });
});
