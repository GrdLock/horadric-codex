import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { App } from '../../../App';
import { createAppRouter } from '../../../router';
import * as api from '../../../api';
import * as cipher from './api';
import { readyBuild, useFakeLayout } from '../../../test/fixtures';
import { CHAT_DEFAULTS, chatCodes, chatSummary, defaultMethod, formatDuration, newRecipe, parseCodes, sentence, singleChoices, splitCode, tryAllOnEverything, type RunOutcome } from './model';

vi.mock('../../../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api')>();
  return { ...actual, listBuilds: vi.fn(), groupCounts: vi.fn(), pinsList: vi.fn() };
});
vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ...actual,
    cipherEstimate: vi.fn(),
    cipherRun: vi.fn(),
    cipherRecipes: vi.fn(),
    cipherRuns: vi.fn(),
    onCipherProgress: vi.fn(),
  };
});

useFakeLayout();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listBuilds).mockResolvedValue([readyBuild]);
  vi.mocked(api.groupCounts).mockResolvedValue([{ group: 'Quest', files: 4 }]);
  vi.mocked(api.pinsList).mockResolvedValue([]);
  vi.mocked(cipher.cipherRecipes).mockResolvedValue([]);
  vi.mocked(cipher.cipherRuns).mockResolvedValue([]);
  vi.mocked(cipher.onCipherProgress).mockResolvedValue(() => undefined);
  vi.mocked(cipher.cipherEstimate).mockResolvedValue({ versions: 4, texts: 1, letters: 120, ms: 20, tooBig: false });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('cipher model', () => {
  test('reads codes and splits them like the engine', () => {
    expect(parseCodes('12-3-4, 7-1-2;\nfoo 0704').map((c) => c.text)).toEqual(['12-3-4', '7-1-2', '0704']);
    expect(splitCode('12-3-4', { kind: 'asWritten' })).toEqual([12, 3, 4]);
    expect(splitCode('120304', { kind: 'pairs' })).toEqual([12, 3, 4]);
    expect(splitCode('1203', { kind: 'digits' })).toEqual([1, 2, 0, 3]);
    expect(splitCode('12-03', { kind: 'whole' })).toEqual([1203]);
    expect(splitCode('12345', { kind: 'widths', widths: [2, 1] })).toEqual([12, 3, 45]);
  });

  test("takes the gem's codes out of chat lines, each once, and leaves the rest out", () => {
    const lines = [
      '1:26 PM Chat Gem Activated',
      '1:26 PM 99: 123456',
      '[12:34] [System] 512384096',
      'Perfect Chat Gem Activated',
      'Moooooooo!',
      '21:07:55 99: 123456',
      '(9:05 PM) 99: 654321',
      'Someone#1234: meet at 7-1-2',
      '',
      'Chat Gem Deactivated',
    ].join('\n');
    const r = chatCodes(lines);
    expect(r.codes.map((c) => c.text)).toEqual(['123456', '654321']);
    expect(r).toMatchObject({ lines: 9, codeLines: 3, numberLines: 1, gemLines: 4, otherLines: 1, repeats: 1, labels: ['99'] });
    expect(chatSummary(r, CHAT_DEFAULTS)).toBe(
      '2 codes from 9 lines (3 code lines (1 repeat left out), 1 nine-digit number left out, 4 gem lines with no number, 1 other line with digits left out): 123456 654321',
    );

    const all = chatCodes(lines, { label: true, numbers: true, other: true, once: false });
    expect(all.codes.map((c) => c.text)).toEqual(['99:123456', '512384096', '99:123456', '99:654321', '7-1-2']);
    expect(splitCode('99:123456', { kind: 'pairs' })).toEqual([99, 12, 34, 56]);
    expect(splitCode('123456', { kind: 'pairs' })).toEqual([12, 34, 56]);
  });

  test('presets set every choice at once and the sentence follows', () => {
    const r = { ...newRecipe(), codes: parseCodes('1-1-1 2-1-1') };
    const all = tryAllOnEverything(r);
    expect(all.split.length).toBeGreaterThan(1);
    expect(sentence(all)).toContain('every way of naming the parts');
    const one = singleChoices(all);
    expect(one.split).toHaveLength(1);
    expect(sentence(one)).toBe(
      'Read 2 codes, split at the marks between numbers (12-3-4), as a book cipher (line › word › letter), taking the first letter, counting from 0 from the top, lines as stored, against books and lore; judged by reads like English, against 3 shuffled copies.',
    );
    const swap = { ...r, method: defaultMethod('letterSwap') };
    expect(sentence(tryAllOnEverything(swap))).toContain('shifted by every choice (26)');
    expect(formatDuration(400)).toBe('under a second');
    expect(formatDuration(125_000)).toBe('about 2 min');
  });
});

describe('cipher bench page', () => {
  test('sizes the run, runs it and shows readings against the control', async () => {
    const outcome: RunOutcome = {
      versions: 4,
      done: 4,
      finished: true,
      elapsedMs: 15,
      texts: 1,
      control: { shuffles: 3, best: [20, 25, 31], max: 31 },
      rows: [
        {
          score: 88,
          readable: 88,
          fit: null,
          names: [],
          consistent: null,
          beatsControl: true,
          text: 'test words here',
          pieces: ['test', 'words', 'here'],
          words: true,
          settings: [{ label: 'Parts mean', value: 'line › word' }],
          item: 'Invented text',
          trace: [{ code: '1-1', piece: 'test', from: 'line 1, word 1' }],
          plot: null,
        },
      ],
    };
    vi.mocked(cipher.cipherRun).mockResolvedValue({ outcome, record: null });
    const router = createAppRouter(createMemoryHistory({ initialEntries: ['/detective?tool=cipher'] }));
    render(<App router={router} />);

    const codes = await screen.findByRole('textbox', { name: 'Codes' });
    fireEvent.change(codes, { target: { value: '1-1 2-1' } });
    expect(await screen.findByText(/Read 2 codes/)).toBeInTheDocument();
    expect(screen.getByText(/Few codes: short readings/)).toBeInTheDocument();
    await waitFor(() => expect(cipher.cipherEstimate).toHaveBeenCalled(), { timeout: 3000 });
    expect(await screen.findByLabelText('Run size')).toHaveTextContent('4 versions');

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    const results = await screen.findByRole('region', { name: 'Results' });
    expect(within(results).getByText('test words here')).toBeInTheDocument();
    expect(within(results).getByText('beats control')).toBeInTheDocument();
    expect(within(results).getByText(/best of 3 shuffled copies scored 31/)).toBeInTheDocument();
    expect(cipher.cipherRun).toHaveBeenCalledWith('test-build', expect.objectContaining({ codes: [{ text: '1-1' }, { text: '2-1' }] }), expect.stringMatching(/^Read 2 codes/));

    fireEvent.click(within(results).getByRole('button', { name: 'Show where it came from' }));
    expect(within(results).getByText('line 1, word 1')).toBeInTheDocument();
  });
});
