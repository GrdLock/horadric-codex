import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { App } from '../App';
import { createAppRouter } from '../router';
import type { SearchResults } from '../api';
import * as api from '../api';
import { HEADERS, readyBuild, rootNodes, useFakeLayout } from '../test/fixtures';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    listBuilds: vi.fn(),
    search: vi.fn(),
    fieldQuery: vi.fn(),
    entityHeader: vi.fn(),
    jsonChildren: vi.fn(),
    groupCounts: vi.fn(),
    startSnapshot: vi.fn(),
    removeSnapshot: vi.fn(),
    removeBuild: vi.fn(),
    renameBuild: vi.fn(),
    buildData: vi.fn(),
  };
});

const results: SearchResults = {
  query: 'lantern',
  elapsedMs: 4.2,
  truncated: [],
  exact: null,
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

useFakeLayout();

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} />);
  return router;
}

beforeEach(() => {
  vi.mocked(api.listBuilds).mockResolvedValue([readyBuild]);
  vi.mocked(api.search).mockResolvedValue(results);
  vi.mocked(api.entityHeader).mockImplementation(async (_build, sno) => HEADERS[sno] ?? null);
  vi.mocked(api.jsonChildren).mockResolvedValue({ pointer: [], total: rootNodes.length, offset: 0, nodes: rootNodes, hidden: 0 });
  vi.mocked(api.groupCounts).mockResolvedValue([]);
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
    expect(api.search).toHaveBeenCalledWith('test-build', 'lantern', expect.anything());
    expect(within(list).getAllByText('Glow Lantern')).toHaveLength(2);
    expect(within(list).getByText('lantern', { selector: 'mark' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Text (1)' })).toBeInTheDocument();
    // which label the text matched
    expect(within(list).getByText('Text · Flavor')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hashes & numbers (0)' })).toBeDisabled();
    expect(screen.getByRole('searchbox', { name: 'Search query' })).toHaveValue('lantern');
  });

  test('filters by type and opens the selected hit with Enter', async () => {
    const router = renderAt('/search?q=lantern');
    await screen.findByRole('listbox', { name: 'Search results' });
    fireEvent.click(screen.getByRole('button', { name: 'Text (1)' }));
    const list = screen.getByRole('listbox', { name: 'Search results' });
    expect(within(list).getAllByRole('option')).toHaveLength(1);
    expect(screen.getByText(/1 hidden by filters/)).toBeInTheDocument();
    fireEvent.keyDown(list, { key: 'Enter' });
    expect(await screen.findByRole('heading', { name: 'Glow Lantern' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/entity/test-build/1001');
  });

  test('filters stay while the query changes and say when they hide everything', async () => {
    renderAt('/search?q=lantern');
    await screen.findByRole('listbox', { name: 'Search results' });
    fireEvent.click(screen.getByRole('button', { name: 'Text (1)' }));
    vi.mocked(api.search).mockResolvedValue({ ...results, query: 'glow', hits: [results.hits[0]] });
    const box = screen.getByRole('searchbox', { name: 'Search query' });
    fireEvent.change(box, { target: { value: 'glow' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByText(/1 result hidden by filters/)).toBeInTheDocument();
    expect(screen.queryByText('There is no cow level.')).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByText('Clear filters')[0]);
    expect(await screen.findByRole('listbox', { name: 'Search results' })).toBeInTheDocument();
  });

  test('a search with no matches at all says so, with one more line', async () => {
    vi.mocked(api.search).mockResolvedValue({ ...results, query: 'nothing', hits: [] });
    renderAt('/search?q=nothing');
    expect(await screen.findByText(/No matches in/)).toBeInTheDocument();
    expect(screen.getByText('There is no cow level.')).toBeInTheDocument();
  });

  test('a query from the top box that names one file opens it', async () => {
    vi.mocked(api.search).mockResolvedValue({ ...results, query: 'Item/Test_Lantern_01', exact: results.hits[0].file });
    const router = renderAt('/search?q=Item%2FTest_Lantern_01&open=true');
    expect(await screen.findByRole('heading', { name: 'Glow Lantern' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/entity/test-build/1001');
    expect(screen.getByText(/names exactly/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show all results' }));
    expect(await screen.findByRole('listbox', { name: 'Search results' })).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ q: 'Item/Test_Lantern_01' });
  });

  test('a referenced SNO without a file says so and opens the file referencing it', async () => {
    vi.mocked(api.search).mockResolvedValue({
      ...results,
      query: '2684538',
      hits: [
        {
          kind: 'missing',
          file: { id: 0, sno: 2684538, group: 'Conversation', name: '', display: null },
          detail: 'Missing · referenced by Item/Test_Lantern_01',
          entity: results.hits[0].file,
        },
      ],
    });
    const router = renderAt('/search?q=2684538');
    const list = await screen.findByRole('listbox', { name: 'Search results' });
    expect(within(list).getByText('Missing SNO')).toBeInTheDocument();
    expect(within(list).getByText('SNO 2684538')).toBeInTheDocument();
    expect(within(list).getByText('Missing · referenced by Item/Test_Lantern_01')).toBeInTheDocument();
    fireEvent.click(within(list).getByRole('button', { name: 'Open the referencing file' }));
    expect(await screen.findByRole('heading', { name: 'Glow Lantern' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/entity/test-build/1001');
  });

  test('a field query reads the group and lists the matching fields', async () => {
    vi.mocked(api.fieldQuery).mockResolvedValue({
      query: 'Item.bHidden = 1',
      group: 'Item',
      groupFiles: 40,
      scanned: 40,
      total: 1,
      files: [{ file: results.hits[0].file, matches: [{ path: '.bHidden', value: '1', old: null }], more: 0 }],
      narrowedBy: null,
      skipped: 0,
      changed: null,
      cancelled: false,
      elapsedMs: 12,
    });
    renderAt('/search?q=Item.bHidden%20%3D%201');
    const list = await screen.findByRole('listbox', { name: 'Search results' });
    expect(api.fieldQuery).toHaveBeenCalledWith('test-build', 'Item.bHidden = 1', undefined, undefined, expect.any(AbortSignal));
    expect(api.search).not.toHaveBeenCalled();
    expect(within(list).getByText('Field match')).toBeInTheDocument();
    expect(within(list).getByText('.bHidden = 1')).toBeInTheDocument();
    expect(screen.getByText(/Item: read 40 of 40 files/)).toBeInTheDocument();
  });

  test('a stopped field query says so and reads everything when searched again', async () => {
    const hits = {
      query: 'Item.bHidden = 1',
      group: 'Item',
      groupFiles: 40,
      total: 1,
      files: [{ file: results.hits[0].file, matches: [{ path: '.bHidden', value: '1', old: null }], more: 0 }],
      narrowedBy: null,
      skipped: 0,
      changed: null,
      elapsedMs: 12,
    };
    vi.mocked(api.fieldQuery)
      .mockResolvedValueOnce({ ...hits, scanned: 7, cancelled: true })
      .mockResolvedValueOnce({ ...hits, scanned: 40, cancelled: false });
    renderAt('/search?q=Item.bHidden%20%3D%201');
    expect(await screen.findByText(/stopped early/)).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Search query' }), { key: 'Enter' });
    expect(await screen.findByText(/Item: read 40 of 40 files/)).toBeInTheDocument();
    expect(screen.queryByText(/stopped early/)).not.toBeInTheDocument();
    expect(api.fieldQuery).toHaveBeenCalledTimes(2);
  });

  test('world, scene and place results have a map button', async () => {
    vi.mocked(api.search).mockResolvedValue({
      ...results,
      query: 'arena',
      hits: [{ kind: 'nameContains', file: { id: 5, sno: 5005, group: 'World', name: 'Test_Arena', display: null }, detail: null, entity: null }],
    });
    const router = renderAt('/search?q=arena');
    const list = await screen.findByRole('listbox', { name: 'Search results' });
    fireEvent.click(within(list).getByRole('button', { name: 'Show on the map' }));
    expect(router.state.location.pathname).toBe('/map');
    expect(router.state.location.search).toMatchObject({ build: 'test-build', world: 5005 });
  });

  test('remembers recent searches and saves one', async () => {
    const router = renderAt('/search?q=lantern');
    await screen.findByRole('listbox', { name: 'Search results' });
    fireEvent.click(screen.getByRole('button', { name: 'Save this search' }));
    void router.navigate({ to: '/search' });
    const recent = await screen.findByRole('group', { name: 'Recent searches' });
    expect(within(recent).getByText('lantern')).toBeInTheDocument();
    const saved = screen.getByRole('group', { name: 'Saved searches' });
    fireEvent.click(within(saved).getByText('lantern'));
    expect(await screen.findByRole('listbox', { name: 'Search results' })).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ q: 'lantern' });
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

  test('offers a compressed copy and shows a build read from its snapshot', async () => {
    vi.mocked(api.startSnapshot).mockResolvedValue(undefined);
    vi.mocked(api.listBuilds).mockResolvedValue([
      readyBuild,
      {
        ...readyBuild,
        id: 'kept',
        label: 'Kept build',
        folderMissing: true,
        snapshot: { state: 'ready', files: 1240, bytes: 5_000_000, diskBytes: 600_000, madeAt: null, current: true },
      },
    ]);
    renderAt('/');
    expect(await screen.findByText('Reading from snapshot')).toBeInTheDocument();
    expect(screen.getByText('586 KB holding 1,240 files (4.8 MB)')).toBeInTheDocument();
    expect(screen.getByText(/files are read from the snapshot/)).toBeInTheDocument();
    expect(screen.getByText('(not found)')).toBeInTheDocument();

    const cards = screen.getAllByRole('button', { name: 'More actions' });
    fireEvent.click(cards[0]);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Keep a compressed copy…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep a copy' }));
    expect(api.startSnapshot).toHaveBeenCalledWith('test-build');

    fireEvent.click(cards[1]);
    expect(await screen.findByRole('menuitem', { name: 'Remove snapshot…' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Keep a compressed copy…' })).toBeNull();
  });

  test('renaming a build shows a taken name inline and saves a new one', async () => {
    vi.mocked(api.renameBuild)
      .mockRejectedValueOnce("A build named 'Other' already exists for X:\other\json. Pick another name (e.g. 'Other (2)').")
      .mockResolvedValueOnce(undefined);
    renderAt('/');
    fireEvent.click((await screen.findAllByRole('button', { name: 'More actions' }))[0]);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
    const dialog = await screen.findByRole('dialog');
    const hidden = true;
    const name = within(dialog).getByRole('textbox', { name: 'Name', hidden });
    const rename = within(dialog).getByRole('button', { name: 'Rename', hidden });
    expect(name).toHaveValue(readyBuild.label);
    // nothing to save until the name changes
    expect(rename).toBeDisabled();
    fireEvent.change(name, { target: { value: 'other' } });
    fireEvent.click(rename);
    expect(api.renameBuild).toHaveBeenLastCalledWith('test-build', 'other');
    expect(await within(dialog).findByText(/already exists/)).toBeInTheDocument();
    const lists = vi.mocked(api.listBuilds).mock.calls.length;
    fireEvent.change(name, { target: { value: '  New name  ' } });
    expect(within(dialog).queryByText(/already exists/)).toBeNull();
    fireEvent.click(rename);
    expect(api.renameBuild).toHaveBeenLastCalledWith('test-build', 'New name');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // the build list is read again, so the new name shows everywhere
    await waitFor(() => expect(vi.mocked(api.listBuilds).mock.calls.length).toBeGreaterThan(lists));
  });

  test('removing a build says what else goes, and keeps saved layouts unless asked', async () => {
    vi.mocked(api.buildData).mockResolvedValue([
      { kind: 'compare', builds: ['test-build', 'other-build'], path: 'X:/hc/compare/a.sqlite', bytes: 2_000_000, files: 0 },
      { kind: 'map', builds: ['test-build'], path: 'X:/hc/map/test-build', bytes: 1_000_000, files: 0 },
      { kind: 'layouts', builds: ['test-build'], path: 'X:/hc/layouts/test-build', bytes: 2_000, files: 3 },
    ]);
    vi.mocked(api.removeBuild).mockResolvedValue({ items: 2, bytes: 3_000_000, keptLayouts: 3 });
    renderAt('/');
    const openRemove = async () => {
      fireEvent.click((await screen.findAllByRole('button', { name: 'More actions' }))[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /Remove index/ }));
      return screen.findByRole('dialog');
    };
    // `hidden` inside the dialog: tabster can mark a dialog aria-hidden in jsdom before focus reaches it (see quitGuard.test)
    const hidden = true;
    let dialog = await openRemove();
    expect(await within(dialog).findByText(/1 compare with other builds, its map cache/)).toBeInTheDocument();
    const keep = within(dialog).getByRole('checkbox', { name: /Also delete its 3 saved graph layouts/, hidden });
    expect(keep).not.toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove index', hidden }));
    expect(api.removeBuild).toHaveBeenLastCalledWith('test-build', true);
    // the first dialog closes before the second opens (findByRole would otherwise pick the closing one)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    dialog = await openRemove();
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /saved graph layouts/, hidden }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove index', hidden }));
    expect(api.removeBuild).toHaveBeenLastCalledWith('test-build', false);
  });
});
