import { describe, expect, test } from 'vitest';
import type { Hit } from '../api';
import { applyFilters, countBy, hitRow, looksLikeFieldQuery, matchedLabel, sortRows, toCsv, toMarkdown } from './model';

const hit = (kind: Hit['kind'], sno: number, name: string, group = 'Item', detail: string | null = null): Hit => ({
  kind,
  file: { id: sno, sno, group, name, display: null },
  detail,
  entity: null,
});

describe('search model', () => {
  test('recognises field queries for known groups', () => {
    const groups = ['Recipe', 'Quest'];
    expect(looksLikeFieldQuery('Recipe.bRecipeIsHidden = 1', groups)).toBe(true);
    expect(looksLikeFieldQuery('quest.eRepeatType', groups)).toBe(true);
    expect(looksLikeFieldQuery('Quest.arPhases[].eType >= 2', groups)).toBe(true);
    expect(looksLikeFieldQuery('Item.arSeasons contains Season/Season 15', groups)).toBe(false);
    expect(looksLikeFieldQuery('Item.arSeasons contains Season/Season 15', [])).toBe(true);
    expect(looksLikeFieldQuery('Quest/QST_Example', groups)).toBe(false);
    expect(looksLikeFieldQuery('Mr. Smith', groups)).toBe(false);
  });

  test('names the matched label and the category', () => {
    expect(matchedLabel('Flavor: a \u0002lantern\u0003')).toBe('Flavor');
    expect(matchedLabel('no label here')).toBeNull();
    const row = hitRow(hit('text', 2, 'Item_X', 'StringList', 'Description: glows'), 'b', 'B', 0);
    expect(row.label).toBe('Text · Description');
    expect(hitRow(hit('rowName', 3, 'Table'), 'b', 'B', 0).category).toBe('rows');
    expect(hitRow(hit('message', 4, 'Quest_X'), 'b', 'B', 0).category).toBe('messages');
  });

  test('sorts, filters and counts', () => {
    const rows = [hit('name', 30, 'Zeta'), hit('name', 10, 'alpha', 'Quest'), hit('number', 20, 'Mid')].map((h, i) =>
      hitRow(h, 'b', 'B', i),
    );
    expect(sortRows(rows, 'name').map((r) => r.target.name)).toEqual(['alpha', 'Mid', 'Zeta']);
    expect(sortRows(rows, 'sno').map((r) => r.target.sno)).toEqual([10, 20, 30]);
    expect(sortRows(rows, 'group').map((r) => r.target.group)).toEqual(['Item', 'Item', 'Quest']);
    expect(sortRows(rows, 'relevance').map((r) => r.target.sno)).toEqual([30, 10, 20]);
    const counts = countBy(rows);
    expect(counts.categories.names).toBe(2);
    expect(counts.groups.get('Item')).toBe(2);
    expect(applyFilters(rows, { categories: new Set(['values']), groups: new Set() })).toHaveLength(1);
    expect(applyFilters(rows, { categories: new Set(), groups: new Set(['Quest']) })).toHaveLength(1);
  });

  test('exports CSV and Markdown without highlight marks', () => {
    const rows = [hitRow(hit('text', 2, 'Item_X', 'StringList', 'Flavor: a "big", \u0002bright\u0003 | lamp'), 'b', 'B', 0)];
    const csv = toCsv(rows);
    expect(csv.split('\r\n')[0]).toBe('Match,Group,Name,In-game name,SNO,Detail,Found in');
    expect(csv).toContain('"Flavor: a ""big"", bright | lamp"');
    const md = toMarkdown(rows, 'Search: lamp');
    expect(md).toContain('## Search: lamp');
    expect(md).toContain('a "big", bright \\| lamp');
  });
});
