// Adding to notebooks and building blocks, with invented names (no game content).
import { afterEach, describe, expect, test, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import * as nbApi from './api';
import { addToNotebook } from './store';
import { menuOrder } from './AddToNotebook';
import { fieldDiffBlock, pngSize, textDiffBlock } from './blocks';
import { pathText } from '../graph/graphTools';
import type { Notebook } from './model';
import type { DiffRow, PathResult } from '../api';

vi.mock('./api', () => ({
  notebooksAvailable: () => true,
  notebookList: vi.fn(),
  notebookLoad: vi.fn(),
  notebookSave: vi.fn(),
  notebookImageAdd: vi.fn(),
}));

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 0, 64]);

afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('adding to a notebook', () => {
  test('a new notebook stores its pictures first, then saves the blocks', async () => {
    vi.mocked(nbApi.notebookImageAdd).mockResolvedValue('img-1.png');
    vi.mocked(nbApi.notebookSave).mockResolvedValue();
    const client = new QueryClient();
    const nb = await addToNotebook(
      client,
      null,
      [
        { type: 'image', png: PNG, caption: 'Test graph', width: 256, height: 64 },
        { type: 'text', text: 'Why it matters' },
      ],
      'Notes on Test_Lantern',
    );
    expect(nb.title).toBe('Notes on Test_Lantern');
    expect(nbApi.notebookImageAdd).toHaveBeenCalledWith(nb.id, PNG);
    const saved = vi.mocked(nbApi.notebookSave).mock.calls[0][0];
    expect(saved.blocks).toEqual([
      expect.objectContaining({ type: 'image', image: 'img-1.png', caption: 'Test graph' }),
      expect.objectContaining({ type: 'text', text: 'Why it matters' }),
    ]);
    expect(saved.blocks[0]).not.toHaveProperty('png');
    expect(new Set(saved.blocks.map((b) => b.id)).size).toBe(2);
    expect(client.getQueryData(['notebook', nb.id])).toBe(saved);
    expect(localStorage.getItem('hc.lastNotebook')).toBe(nb.id);
  });

  test('an existing notebook gets the blocks at the end', async () => {
    const existing: Notebook = {
      version: 1,
      id: 'nb-old',
      title: 'Old',
      created: 1,
      updated: 1,
      blocks: [{ id: 'b-0', type: 'text', text: 'kept' }],
    };
    vi.mocked(nbApi.notebookLoad).mockResolvedValue(existing);
    vi.mocked(nbApi.notebookSave).mockResolvedValue();
    const nb = await addToNotebook(new QueryClient(), 'nb-old', [{ type: 'text', text: 'new' }]);
    expect(nb.blocks.map((b) => (b.type === 'text' ? b.text : ''))).toEqual(['kept', 'new']);
    expect(nb.updated).toBeGreaterThan(1);

    vi.mocked(nbApi.notebookLoad).mockResolvedValue(null);
    await expect(addToNotebook(new QueryClient(), 'nb-gone', [{ type: 'text', text: 'x' }])).rejects.toThrow(/gone/);
  });

  test('the menu lists the last notebook used first', () => {
    const list = ['a', 'b', 'c'].map((id, i) => ({ id, title: id, updated: 10 - i, blocks: 0 }));
    expect(menuOrder(list, 'c').map((n) => n.id)).toEqual(['c', 'a', 'b']);
    expect(menuOrder(list, 'zzz', 2).map((n) => n.id)).toEqual(['a', 'b']);
  });
});

describe('blocks from views', () => {
  test('diff blocks keep the first 200 rows and count the rest', () => {
    const rows: DiffRow[] = Array.from({ length: 230 }, (_, i) => ({ path: `.a[${i}]`, kind: 'chg', old: '1', new: '2', noise: null }));
    const block = fieldDiffBlock('Test diff', rows, 70);
    expect(block).toMatchObject({ type: 'diff', title: 'Test diff', more: 100 });
    expect(block.type === 'diff' && block.rows.length).toBe(200);

    const text = textDiffBlock('Labels', [
      { label: 'Name', old: null, new: 'Glow' },
      { label: 'Desc', old: 'old {c_red}x{/c}', new: null },
      { label: 'Flavor', old: 'a', new: 'b' },
    ], (s) => s.replace(/\{[^}]*\}/g, ''));
    expect(text.type === 'diff' && text.rows.map((r) => [r.kind, r.path, r.old, r.new])).toEqual([
      ['add', 'Name', '', 'Glow'],
      ['del', 'Desc', 'old x', ''],
      ['chg', 'Flavor', 'a', 'b'],
    ]);
  });

  test('picture sizes come from the PNG header', () => {
    expect(pngSize(PNG)).toEqual({ width: 256, height: 64 });
    expect(pngSize(new Uint8Array(30))).toEqual({ width: 0, height: 0 });
  });

  test('a reference chain reads as one file per line with the linking field', () => {
    const node = (sno: number, name: string, display: string | null = null) => ({
      sno,
      group: 'Quest',
      name,
      display,
      status: 'ok' as const,
      depth: 0,
      inDeg: 0,
      outDeg: 0,
      capped: false,
    });
    const result: PathResult = {
      from: 1,
      to: 3,
      outcome: 'found',
      path: [1, 2, 3],
      slice: {
        root: 1,
        nodes: [node(1, 'Test_A', 'Alpha'), node(2, 'Test_B'), node(3, 'Test_C')],
        edges: [
          { src: 1, dst: 2, kind: 'sno', paths: ['.snoNext'], count: 1 },
          { src: 3, dst: 2, kind: 'gbid', paths: ['.gbidBack'], count: 1 },
        ],
        truncated: false,
        elapsedMs: 1,
      },
      visited: 3,
      hubsSkipped: 0,
      elapsedMs: 1,
    };
    expect(pathText(result)).toBe(
      'Alpha (Quest/Test_A)\n  ↓ .snoNext\nQuest/Test_B\n  ↑ .gbidBack (GBID)\nQuest/Test_C',
    );
  });
});
