import { describe, expect, test } from 'vitest';
import {
  blockMarkdown,
  emptyNotebook,
  fenceFor,
  notebookMarkdown,
  notebookParts,
  readNotebook,
  splitPosts,
  type Block,
  type Notebook,
} from './model';

// Invented names and values (no game content).
const NB: Notebook = {
  ...emptyNotebook('Test findings', 1000),
  blocks: [
    { id: 'b1', type: 'text', text: 'The giver points at the *alpha* quest.\n' },
    {
      id: 'b2',
      type: 'file',
      build: 'test-build',
      buildLabel: '9.9 test',
      sno: 9001,
      group: 'Quest',
      name: 'QST_Test_Alpha',
      display: 'Test Alpha',
      note: 'Starts the chain.',
    },
    { id: 'b3', type: 'code', language: 'json', code: '{"a": 1}', caption: 'The start field' },
    {
      id: 'b4',
      type: 'diff',
      title: 'QST_Test_Alpha 9.8 → 9.9',
      rows: [
        { kind: 'chg', path: '.nValue', old: '1', new: '2' },
        { kind: 'add', path: '.arList[3]', old: '', new: 'Alpha_Row' },
        { kind: 'del', path: '.flOld', old: 'line one\nline two', new: '' },
      ],
      more: 4,
    },
    { id: 'b5', type: 'logic', title: 'Cond_Test', text: 'all of:\n  Quest Test Alpha is completed\n' },
    { id: 'b6', type: 'image', image: 'img-1.png', caption: 'The graph', width: 10, height: 10 },
  ],
};

describe('notebook markdown', () => {
  test('each block reads as plain CommonMark', () => {
    const md = notebookMarkdown(NB, 'folder');
    expect(md.startsWith('# Test findings\n\nThe giver points at the *alpha* quest.\n\n')).toBe(true);
    expect(md).toContain('**Test Alpha** · `Quest/QST_Test_Alpha` · SNO 9001 · 9.9 test\nStarts the chain.');
    expect(md).toContain('The start field\n```json\n{"a": 1}\n```');
    expect(md).toContain('```diff\n- .nValue: 1\n+ .nValue: 2\n+ .arList[3]: Alpha_Row\n- .flOld: line one ⏎ line two\n# … and 4 more\n```');
    expect(md).toContain('**Cond\\_Test**\n```text\nall of:\n  Quest Test Alpha is completed\n```');
    expect(md).toContain('![The graph]({{images}}/img-1.png)');
    expect(notebookMarkdown(NB, 'note')).toContain('*[Image: The graph. Save the notebook as a .md file to keep its images.]*');
  });

  test('fences outgrow backticks in the code', () => {
    expect(fenceFor('plain')).toBe('```');
    expect(fenceFor('has ```` four')).toBe('`````');
    const code: Block = { id: 'c', type: 'code', language: '', code: 'a ``` b', caption: '' };
    expect(blockMarkdown(code)).toBe('````\na ``` b\n````');
  });

  test('stored notebooks are checked when read back', () => {
    expect(readNotebook({ id: 'nb-1', title: 'T', blocks: [{ type: 'text', text: 'x' }, null, 5] })?.blocks).toHaveLength(1);
    expect(readNotebook({ title: 'no id', blocks: [] })).toBeNull();
    expect(readNotebook(null)).toBeNull();
  });
});

describe('splitting into posts', () => {
  test('whole blocks are packed until the limit', () => {
    const parts = ['# Title', 'a'.repeat(150), 'b'.repeat(150), 'c'.repeat(150)];
    const posts = splitPosts(parts, 320);
    expect(posts).toHaveLength(2);
    expect(posts[0]).toBe(`# Title\n\n${'a'.repeat(150)}\n\n${'b'.repeat(150)}`);
    expect(posts.every((p) => p.length <= 320)).toBe(true);
  });

  test('a long code block is cut at line ends with its fence closed and reopened', () => {
    const lines = Array.from({ length: 60 }, (_, i) => `line ${String(i).padStart(2, '0')} ${'x'.repeat(20)}`);
    const part = `Caption\n\`\`\`json\n${lines.join('\n')}\n\`\`\``;
    const posts = splitPosts(notebookParts({ ...NB, blocks: [] }).concat(part), 400);
    expect(posts.length).toBeGreaterThan(3);
    for (const p of posts) {
      expect(p.length).toBeLessThanOrEqual(400);
      // every post has balanced fences
      expect((p.match(/^```/gm) ?? []).length % 2).toBe(0);
    }
    const body = posts.join('\n').split('\n').filter((l) => l.startsWith('line '));
    expect(body).toEqual(lines);
  });

  test('a single line longer than the limit is cut by characters', () => {
    const posts = splitPosts(['z'.repeat(450)], 200);
    expect(posts.map((p) => p.length)).toEqual([200, 200, 50]);
  });
});
