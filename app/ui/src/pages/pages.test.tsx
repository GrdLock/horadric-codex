import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { App } from '../App';
import { createAppRouter } from '../router';
import type { BuildRow, SearchResults } from '../api';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, listBuilds: vi.fn(), search: vi.fn() };
});

// Invented example data (no game content).
const readyBuild: BuildRow = {
  id: 'test-build',
  label: 'Test build',
  folder: 'X:\\exports',
  root: 'X:\\exports\\json',
  version: '9.9.9.1',
  state: 'ready',
  files: 1234,
  bytes: 5_000_000,
  indexBytes: 2_000_000,
  indexedAt: Math.floor(Date.now() / 1000) - 120,
  indexMs: 61_000,
  partial: false,
  encrypted: 3,
  running: false,
  progress: null,
};

const results: SearchResults = {
  query: 'lantern',
  elapsedMs: 4.2,
  truncated: [],
  hits: [
    {
      kind: 'nameContains',
      file: { id: 1, sno: 1001, group: 'Item', name: 'Test_Lantern_01', display: 'Glow Lantern' },
      detail: null,
      entity: null,
    },
    {
      kind: 'text',
      file: { id: 2, sno: 1002, group: 'StringList', name: 'Item_Test_Lantern_01', display: null },
      detail: 'Flavor: A \u0002lantern\u0003 that hums.',
      entity: { id: 1, sno: 1001, group: 'Item', name: 'Test_Lantern_01', display: 'Glow Lantern' },
    },
  ],
};

// jsdom has no layout; give elements a size so the virtualized result list renders rows.
const sizeProps = ['clientHeight', 'clientWidth'] as const;
beforeAll(() => {
  for (const prop of sizeProps) {
    Object.defineProperty(HTMLElement.prototype, prop, {
      configurable: true,
      get: () => (prop === 'clientHeight' ? 600 : 800),
    });
  }
});
afterAll(() => {
  for (const prop of sizeProps) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop];
});

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} />);
  return router;
}

beforeEach(() => {
  vi.mocked(api.listBuilds).mockResolvedValue([readyBuild]);
  vi.mocked(api.search).mockResolvedValue(results);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

describe('search page', () => {
  test('shows hits grouped by type with highlighted text', async () => {
    renderAt('/search?q=lantern');
    const list = await screen.findByRole('listbox', { name: 'Search results' }, { timeout: 5000 });
    expect(api.search).toHaveBeenCalledWith('test-build', 'lantern');
    expect(within(list).getAllByText('Glow Lantern')).toHaveLength(2);
    expect(within(list).getByText('lantern', { selector: 'mark' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Text (1)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Numbers (0)' })).toBeDisabled();
  });

  test('filters by type and opens the selected hit with Enter', async () => {
    const router = renderAt('/search?q=lantern');
    await screen.findByRole('listbox', { name: 'Search results' });
    fireEvent.click(screen.getByRole('tab', { name: 'Text (1)' }));
    const list = screen.getByRole('listbox', { name: 'Search results' });
    expect(within(list).getAllByRole('option')).toHaveLength(1);
    fireEvent.keyDown(list, { key: 'Enter' });
    await screen.findByText('Coming in milestone M2');
    expect(router.state.location.pathname).toBe('/entity/test-build/1001');
  });

  test('asks for a build when none is indexed', async () => {
    vi.mocked(api.listBuilds).mockResolvedValue([]);
    renderAt('/search?q=lantern');
    expect(await screen.findByText(/Index a build on the Home page first/)).toBeInTheDocument();
    expect(api.search).not.toHaveBeenCalled();
  });
});

describe('home page', () => {
  test('lists builds with their facts and live progress', async () => {
    vi.mocked(api.listBuilds).mockResolvedValue([
      readyBuild,
      {
        ...readyBuild,
        id: 'second',
        label: 'Second build',
        version: '9.9.9.2',
        files: 999,
        state: 'indexing',
        indexedAt: null,
        running: true,
        progress: {
          phase: 'parsing',
          step: null,
          filesTotal: 1000,
          filesDone: 250,
          filesParsed: 250,
          filesUnchanged: 0,
          filesRemoved: 0,
          bytesTotal: 4000,
          bytesDone: 1000,
          errors: 2,
          elapsedMs: 5000,
        },
      },
    ]);
    renderAt('/');
    expect(await screen.findByText('Version 9.9.9.1')).toBeInTheDocument();
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.getByText('1,234 (4.8 MB of JSON)')).toBeInTheDocument();
    expect(screen.getByText('Second build')).toBeInTheDocument();
    expect(screen.getByText('Indexing')).toBeInTheDocument();
    expect(screen.getByText(/Reading files: 250 of 1,000 \(25%\)/)).toBeInTheDocument();
    expect(screen.getByText(/2 errors/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    // The switcher only offers builds that finished indexing.
    expect(screen.getByRole('combobox', { name: 'Build' })).toHaveTextContent('Test build');
  });
});
