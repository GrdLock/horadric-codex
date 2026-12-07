// The credit line on shared output (Settings → Sharing): notebook Markdown, posts and the graph's SVG. Invented
// notebook content, no game data.
import { afterEach, describe, expect, test } from 'vitest';
import { buildSvg } from '../graph/graphTools';
import { emptyNotebook, notebookMarkdown, notebookParts, splitPosts, type Notebook } from '../notebooks/model';
import { CREDIT_LINE } from './community';
import { CREDIT_MARKDOWN, readShareCredit, setShareCredit, SHARE_CREDIT_KEY } from './credit';
import { MARK } from './mark';

const NB: Notebook = {
  ...emptyNotebook('Test findings', 1000),
  blocks: [
    { id: 'b1', type: 'text', text: 'A note about the alpha quest.' },
    { id: 'b2', type: 'code', language: 'json', code: '{"a": 1}', caption: 'The start field' },
  ],
};

afterEach(() => localStorage.clear());

describe('the switch', () => {
  test('is on until turned off, and remembered', () => {
    expect(readShareCredit()).toBe(true);
    setShareCredit(false);
    expect(localStorage.getItem(SHARE_CREDIT_KEY)).toBe('off');
    expect(readShareCredit()).toBe(false);
    setShareCredit(true);
    expect(readShareCredit()).toBe(true);
  });
});

describe('Markdown (Copy as Markdown, Save as .md)', () => {
  test('ends with the credit in italics on its own last line when on', () => {
    const md = notebookMarkdown(NB, 'note', true);
    expect(CREDIT_MARKDOWN).toBe(`*${CREDIT_LINE}*`);
    expect(md.endsWith(`\n\n${CREDIT_MARKDOWN}\n`)).toBe(true);
    expect(notebookMarkdown(NB, 'folder', true).endsWith(`${CREDIT_MARKDOWN}\n`)).toBe(true);
  });

  test('has no credit when off', () => {
    expect(notebookMarkdown(NB, 'note', false)).not.toContain(CREDIT_LINE);
    expect(notebookMarkdown(NB, 'note')).not.toContain(CREDIT_LINE);
  });
});

describe('posts', () => {
  test('the last post ends with the credit, and it counts toward the limit', () => {
    for (const limit of [200, 260, 300, 1000]) {
      const filler = { id: 'b3', type: 'text' as const, text: 'x'.repeat(limit - 40) };
      const posts = splitPosts(notebookParts({ ...NB, blocks: [...NB.blocks, filler] }, 'note', true), limit);
      expect(posts.at(-1)!.endsWith(CREDIT_MARKDOWN), `limit ${limit}`).toBe(true);
      expect(posts.filter((p) => p.includes(CREDIT_LINE)), `limit ${limit}`).toHaveLength(1);
      for (const p of posts) expect(p.length, `limit ${limit}`).toBeLessThanOrEqual(limit);
    }
  });

  test('have no credit when off', () => {
    expect(splitPosts(notebookParts(NB, 'note', false), 400).join('\n')).not.toContain(CREDIT_LINE);
  });
});

describe('graph SVG', () => {
  const scene = {
    width: 400,
    height: 300,
    background: '#14161c',
    labelColor: '#ecedf2',
    font: 'Segoe UI',
    title: 'Test graph',
    nodes: [{ x: 50, y: 50, r: 5, color: '#ff0000', label: 'Alpha' }],
    edges: [],
  };

  test('gets the mark and the credit line in the bottom-left corner when on', () => {
    const svg = buildSvg({ ...scene, credit: { color: '#9ea2ae' } });
    expect(svg).toContain(`>${CREDIT_LINE.replace('&', '&amp;')}</text>`);
    expect(svg).toContain(MARK.paths[0].d);
    expect(svg).toMatch(/<g transform="translate\(10 2\d\d(\.\d+)?\)/);
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
  });

  test('has none when off', () => {
    const svg = buildSvg(scene);
    expect(svg).not.toContain(CREDIT_LINE);
    expect(svg).not.toContain(MARK.paths[0].d);
  });
});
