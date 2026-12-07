// Static checks over every tour: each part a step points at exists in the UI source, and the text stays short.
import { describe, expect, test } from 'vitest';
import { allTours, appearsTarget, STEP_LIMITS } from './tour';

const SOURCES = Object.values(
  import.meta.glob(['../**/*.tsx', '!../**/*.test.tsx'], { query: '?raw', import: 'default', eager: true }),
) as string[];

/** data-tour values built from a template in the source: the prefix is enough. */
const TEMPLATES = ['nav-', 'entity-tab-', 'detective-tool-'];

/** Every data-tour value named in the source: `data-tour="x"`, `tour="x"` (a prop passed on), or a quoted value on a
 * `data-tour={…}` line (`data-tour={ready ? 'x' : undefined}`). */
const NAMED = new Set<string>();
for (const src of SOURCES) {
  for (const m of src.matchAll(/\btour="([^"]+)"/g)) NAMED.add(m[1]);
  for (const line of src.split('\n')) {
    if (!line.includes('data-tour={')) continue;
    for (const m of line.matchAll(/'([a-z0-9-]+)'/g)) NAMED.add(m[1]);
  }
}

const named = (target: string) => NAMED.has(target) || TEMPLATES.some((p) => target.startsWith(p));

describe('tour targets', () => {
  const tours = allTours();

  test('every part a step points at or waits for is in the UI source', () => {
    const missing: string[] = [];
    for (const t of tours) {
      for (const [i, s] of t.steps.entries()) {
        if (s.target && !named(s.target)) missing.push(`${t.id} step ${i + 1}: ${s.target}`);
        const appears = appearsTarget(s.done);
        if (appears && !named(appears)) missing.push(`${t.id} step ${i + 1} (done): ${appears}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test('only recap cards have no part to point at', () => {
    for (const t of tours) for (const s of t.steps) if (!s.target) expect(s.recap, `${t.id}: ${s.title}`).toBeDefined();
  });
});

describe('tour text', () => {
  const tours = allTours();

  test('titles, text, why lines and recap lines stay short', () => {
    const long: string[] = [];
    for (const t of tours) {
      for (const [i, s] of t.steps.entries()) {
        const at = `${t.id} step ${i + 1}`;
        if (s.title.length > STEP_LIMITS.title) long.push(`${at} title (${s.title.length})`);
        if (s.todo && s.todo.length > STEP_LIMITS.todo) long.push(`${at} todo (${s.todo.length})`);
        if (s.text.length > STEP_LIMITS.text) long.push(`${at} text (${s.text.length})`);
        if (s.why && s.why.length > STEP_LIMITS.why) long.push(`${at} why (${s.why.length})`);
        for (const l of s.recap ?? []) if (l.length > STEP_LIMITS.recapLine) long.push(`${at} recap line (${l.length})`);
      }
    }
    expect(long).toEqual([]);
  });

  test('walkthroughs have 9 to 13 steps, a learn line, the files they open, and end on a recap', () => {
    for (const t of tours.filter((x) => !x.quick)) {
      expect(t.steps.length, t.id).toBeGreaterThanOrEqual(9);
      expect(t.steps.length, t.id).toBeLessThanOrEqual(13);
      expect(t.learn.length, t.id).toBeGreaterThan(0);
      expect(t.needs.length, t.id).toBeGreaterThan(0);
      expect(t.steps.at(-1)?.recap?.length, t.id).toBe(4);
    }
  });

  test('every Your turn step says the one thing to do, and only those steps do', () => {
    for (const t of tours)
      for (const [i, s] of t.steps.entries()) expect(Boolean(s.todo), `${t.id} step ${i + 1}`).toBe(s.kind === 'do');
  });

  test('every file a step opens is in its tour’s needs, so the chooser checks it first', () => {
    for (const t of tours) {
      const needs = new Set(t.needs);
      for (const s of t.steps) {
        const files = [s.place, typeof s.doIt === 'object' ? s.doIt : undefined].flatMap((p) => [
          ...(p && 'file' in p && p.file ? [p.file] : []),
          ...(p && 'path' in p && p.path ? [p.path] : []),
        ]);
        if (s.pick) files.push(s.pick);
        for (const f of files) expect(needs.has(f), `${t.id}: ${f}`).toBe(true);
      }
    }
  });
});
