import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { App } from '../App';
import { createAppRouter } from '../router';
import * as api from '../api';
import { HEADERS, readyBuild, rootNodes, tagNodes, useFakeLayout } from '../test/fixtures';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    listBuilds: vi.fn(),
    entityHeader: vi.fn(),
    jsonChildren: vi.fn(),
    entityOutgoing: vi.fn(),
    entityIncomingGroups: vi.fn(),
    entityIncoming: vi.fn(),
    entityStrings: vi.fn(),
    groupCounts: vi.fn(),
    resolveEntity: vi.fn(),
    entityPlacements: vi.fn(),
    jsonFind: vi.fn(),
    rowReaders: vi.fn(),
    markerGates: vi.fn(),
    entityHistory: vi.fn(),
    entityBadges: vi.fn(async () => ({ badges: [], speech: null })),
  };
});

// sigma needs WebGL, which jsdom lacks; the graph itself is checked in the app.
vi.mock('../graph/GraphView', () => ({
  default: ({ rootSno }: { rootSno: number }) => <div>Graph of {rootSno}</div>,
}));

// three.js needs WebGL too; the model view is checked in the app.
vi.mock('./entity/ModelView', () => ({
  default: ({ appearance }: { appearance: number }) => <div>Model of {appearance}</div>,
}));

useFakeLayout();

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} />);
  return router;
}

beforeEach(() => {
  vi.mocked(api.listBuilds).mockResolvedValue([readyBuild]);
  vi.mocked(api.entityHeader).mockImplementation(async (_build, sno) => HEADERS[sno] ?? null);
  vi.mocked(api.jsonChildren).mockImplementation(async (_build, _sno, pointer) => ({
    pointer,
    total: pointer.length === 0 ? rootNodes.length : tagNodes.length,
    offset: 0,
    nodes: pointer.length === 0 ? rootNodes : tagNodes,
    hidden: pointer.length === 0 ? 4 : 0,
  }));
  vi.mocked(api.entityOutgoing).mockResolvedValue([
    {
      kind: 'sno',
      target: { sno: 1003, group: 'Actor', name: 'Test_Lantern_Actor', display: null, status: 'ok' },
      paths: ['snoActor'],
      count: 1,
      detail: null,
      value: null,
    },
    {
      kind: 'sno',
      target: { sno: 1999, group: 'Quest', name: 'Test_Secret', display: null, status: 'encrypted' },
      paths: ['arQuests[]'],
      count: 1,
      detail: null,
      value: null,
    },
  ]);
  vi.mocked(api.entityIncomingGroups).mockResolvedValue([{ kind: 'sno', group: 'Quest', files: 1, refs: 1 }]);
  vi.mocked(api.entityIncoming).mockResolvedValue([
    {
      kind: 'sno',
      source: { id: 5, sno: 1005, group: 'Quest', name: 'Test_Quest', display: 'Find the Lantern' },
      paths: ['arRewards[].snoItem'],
      count: 1,
      detail: null,
    },
  ]);
  vi.mocked(api.entityStrings).mockResolvedValue([]);
  vi.mocked(api.groupCounts).mockResolvedValue([
    { group: 'Item', files: 1200 },
    { group: 'Actor', files: 34 },
  ]);
  vi.mocked(api.entityPlacements).mockResolvedValue({
    setsTotal: 1,
    setsOffset: 0,
    sets: [
      {
        markerSet: { id: 7, sno: 1007, group: 'MarkerSet', name: 'Test_Zone (Public)', display: null },
        worldCoords: true,
        world: 1008,
        markers: [{ nid: 4, hash: 123, kind: 'MarkerActorData', pos: { x: 10.25, y: -3, z: 0.5 } }],
        error: null,
      },
    ],
    globalTotal: 1,
    global: [
      {
        index: 0,
        roles: ['actor'],
        actor: { sno: 1003, group: 'Actor', name: 'Test_Lantern_Actor', display: null, status: 'ok' },
        markerSet: null,
        world: { sno: 1008, group: 'World', name: 'Test_World', display: 'Testland', status: 'ok' },
        levelArea: null,
        condition: { sno: 1999, group: 'Condition', name: 'Test_Secret', display: null, status: 'encrypted' },
        pos: { x: 1, y: 2, z: 3 },
        data: 'Portal',
        destWorld: null,
        conditions: [],
      },
    ],
    globalNote: null,
    elapsedMs: 3,
  });
  vi.mocked(api.resolveEntity).mockImplementation(async (_build, key) =>
    key === 'Test_Lantern_01' || key === 'Item/Test_Lantern_01' ? 1001 : null,
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

describe('entity page', () => {
  test('opens on the summary: what it is, what it says, where it is placed and what links to it', async () => {
    vi.mocked(api.entityStrings).mockResolvedValue([
      {
        list: { id: 2, sno: 1002, group: 'StringList', name: 'Item_Test_Lantern_01', display: null },
        rows: [
          { label: 'Name', text: 'Glow Lantern', hash: 1 },
          { label: 'Flavor', text: 'It hums {c_gold}softly{/c}.', hash: 2 },
        ],
      },
    ]);
    const router = renderAt('/entity/test-build/1001');
    expect(await screen.findByRole('heading', { name: 'Glow Lantern' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Summary' })).toHaveAttribute('aria-selected', 'true');
    const what = screen.getByRole('region', { name: 'What it is' });
    expect(within(what).getByText(/An item: gear/)).toBeInTheDocument();
    expect(await within(what).findByText('It hums softly.')).toBeInTheDocument();

    const placed = screen.getByRole('region', { name: 'Where it’s placed' });
    expect(await within(placed).findByText('In 1 marker set and 1 global marker.')).toBeInTheDocument();
    expect(within(placed).getByRole('button', { name: /Testland/ })).toBeInTheDocument();
    expect(within(placed).getByText('enabled when')).toBeInTheDocument();
    expect(api.entityPlacements).toHaveBeenCalledWith('test-build', 1001, 0, 5);

    const linksIn = screen.getByRole('region', { name: 'What links to it' });
    expect(await within(linksIn).findByText('Quest')).toBeInTheDocument();
    const linksOut = screen.getByRole('region', { name: 'What it links to' });
    expect(await within(linksOut).findByRole('button', { name: /Test_Lantern_Actor/ })).toBeInTheDocument();
    expect(api.jsonChildren).not.toHaveBeenCalled();

    // the corner button opens the whole list
    fireEvent.click(within(linksIn).getByRole('button', { name: 'Referenced by' }));
    expect(router.state.location.search).toEqual({ tab: 'in' });
  });

  test('shows the header, the string list and the field tree', async () => {
    renderAt('/entity/test-build/1001?tab=fields');
    expect(await screen.findByRole('heading', { name: 'Glow Lantern' })).toBeInTheDocument();
    expect(screen.getByText('Item/Test_Lantern_01')).toBeInTheDocument();
    expect(screen.getByText('ItemDefinition')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Item_Test_Lantern_01/ })).toBeInTheDocument();

    const tree = await screen.findByRole('tree', { name: 'Fields' });
    expect(within(tree).getByRole('button', { name: /Test_Lantern_Actor/ })).toBeInTheDocument();
    expect(screen.getByText(/4 header fields/)).toBeInTheDocument();
    expect(api.jsonChildren).toHaveBeenCalledWith('test-build', 1001, [], expect.objectContaining({ clean: true }));

    // Keyboard: down to arTags, right to expand it.
    fireEvent.keyDown(tree, { key: 'ArrowDown' });
    fireEvent.keyDown(tree, { key: 'ArrowRight' });
    expect(await within(tree).findByText('"glow"')).toBeInTheDocument();
    expect(api.jsonChildren).toHaveBeenCalledWith('test-build', 1001, ['arTags'], expect.anything());
  });

  test('following a reference keeps the References tab, and Back returns', async () => {
    const router = renderAt('/entity/test-build/1001?tab=refs');
    expect(await screen.findByText('Encrypted in this build')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Test_Lantern_Actor/ }));
    expect(await screen.findByRole('heading', { name: 'Test_Lantern_Actor' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/entity/test-build/1003');
    expect(router.state.location.search).toEqual({ tab: 'refs' });
    expect(screen.getByRole('tab', { name: 'References' })).toHaveAttribute('aria-selected', 'true');

    router.history.back();
    expect(await screen.findByRole('heading', { name: 'Glow Lantern' })).toBeInTheDocument();
  });

  test('single keys switch tabs and pin the file', async () => {
    renderAt('/entity/test-build/1001');
    await screen.findByRole('heading', { name: 'Glow Lantern' });
    fireEvent.keyDown(window, { key: 'i' });
    expect(await screen.findByText('Find the Lantern')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Referenced by' })).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(window, { key: 'g' });
    expect(await screen.findByText('Graph of 1001')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'p' });
    expect(await screen.findByRole('button', { name: 'Unpin (P)' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('hc.pinned') ?? '[]')).toEqual([
      expect.objectContaining({ build: 'test-build', sno: 1001, name: 'Test_Lantern_01' }),
    ]);
  });

  test('an encrypted file explains itself and offers what references it', async () => {
    vi.mocked(api.entityIncomingGroups).mockResolvedValue([]);
    renderAt('/entity/test-build/1999');
    expect(await screen.findByRole('heading', { name: 'Test_Secret' })).toBeInTheDocument();
    expect(screen.getByText(/encrypted in this build \(key ABCDEF0123456789\)/)).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(5);
    expect(screen.getByRole('tab', { name: 'Summary' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText(/Its contents aren’t in this export/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Referenced by' }));
    expect(screen.getByRole('tab', { name: 'Placements' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'History' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Graph' })).toBeInTheDocument();
    expect(await screen.findByText('Nothing in this build references this file.')).toBeInTheDocument();
    expect(api.jsonChildren).not.toHaveBeenCalled();
  });

  test('the History tab shows each build and the real changes between them', async () => {
    const presence = (build: string, label: string, state: 'file' | 'absent' | 'encrypted') => ({
      build,
      label,
      version: null,
      state,
      sno: state === 'file' ? 1001 : null,
      group: state === 'file' ? 'Item' : null,
      name: state === 'file' ? 'Test_Lantern_01' : null,
      key: null,
      snapshotOnly: false,
    });
    const step = (from: string, to: string, extra: Partial<api.HistoryStep>): api.HistoryStep => ({
      from,
      to,
      status: 'none',
      renamedFrom: null,
      rows: [],
      total: 0,
      noise: 0,
      truncated: false,
      strings: null,
      error: null,
      ...extra,
    });
    vi.mocked(api.entityHistory).mockResolvedValue({
      sno: 1001,
      builds: [presence('old', '1.0 test', 'absent'), presence('mid', '1.1 test', 'file'), presence('test-build', '1.2 test', 'file')],
      steps: [
        step('old', 'mid', { status: 'added' }),
        step('mid', 'test-build', {
          status: 'changed',
          total: 2,
          noise: 1,
          rows: [
            { path: '.nMaxStackSize', kind: 'chg', old: '1', new: '1000', noise: null },
            { path: '.dwType', kind: 'chg', old: '1', new: '2', noise: 'type id' },
          ],
        }),
      ],
    });
    renderAt('/entity/test-build/1001?tab=history');
    expect(await screen.findByText('1.0 test')).toBeInTheDocument();
    expect(screen.getByText('added')).toBeInTheDocument();
    expect(screen.getByText('.nMaxStackSize')).toBeInTheDocument();
    expect(screen.getByText('1 real change · 1 noise')).toBeInTheDocument();
    expect(screen.queryByText('.dwType')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Show noise (1)' }));
    expect(screen.getByText('.dwType')).toBeInTheDocument();
    expect(screen.getByText('(open build)')).toBeInTheDocument();
  });

  test('header badges say what they were read from, and a Conversation links its voice lines', async () => {
    vi.mocked(api.entityBadges).mockResolvedValue({
      badges: [
        { label: 'Season 15', why: 'arSeasons names Season/Season 15' },
        { label: 'Voiced', why: 'wWiseSoundBank/Test_Lantern_01 has the same name' },
      ],
      speech: { sno: 1077, group: 'wWiseSoundBank', name: 'Test_Lantern_01', display: null, status: 'ok' },
    });
    renderAt('/entity/test-build/1001');
    const row = await screen.findByLabelText('Badges');
    expect(within(row).getByText('Season 15')).toBeInTheDocument();
    expect(within(row).getByText('Voiced')).toBeInTheDocument();
    expect(within(row).getByText('Voice lines in')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: /wWiseSoundBank/ })).toBeInTheDocument();
  });

  test('an Actor has a Model tab that shows its appearance; other files have none', async () => {
    vi.mocked(api.entityOutgoing).mockResolvedValue([
      {
        kind: 'sno',
        target: { sno: 1050, group: 'Appearance', name: 'Test_Lantern_App', display: null, status: 'ok' },
        paths: ['.snoAppearance'],
        count: 1,
        detail: null,
        value: null,
      },
    ]);
    renderAt('/entity/test-build/1003?tab=model');
    expect(await screen.findByText('Model of 1050')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Test_Lantern_App/ })).toBeInTheDocument();
    cleanup();

    renderAt('/entity/test-build/1001');
    await screen.findByRole('heading', { name: 'Glow Lantern' });
    expect(screen.queryByRole('tab', { name: 'Model' })).not.toBeInTheDocument();
  });

  test('an unknown SNO says so', async () => {
    renderAt('/entity/test-build/4242');
    expect(await screen.findByText(/SNO 4242 isn't in this build/)).toBeInTheDocument();
  });
});

describe('placements and string links', () => {
  test('lists global markers and marker sets with positions', async () => {
    renderAt('/entity/test-build/1003?tab=places');
    expect(await screen.findByText('Global markers')).toBeInTheDocument();
    expect(screen.getByText('Portal')).toBeInTheDocument();
    expect(screen.getByText('1.0, 2.0, 3.0')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Testland/ })).toBeInTheDocument();
    expect(screen.getByText('Encrypted in this build')).toBeInTheDocument();
    expect(screen.getByText(/at 10\.3, -3\.0, 0\.5/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '#4' })).toHaveAttribute('title', expect.stringContaining('at marker #4'));
    expect(screen.getByText(/world coordinates · 1 marker/)).toBeInTheDocument();
    expect(api.entityPlacements).toHaveBeenCalledWith('test-build', 1003, 0, 50);
  });

  test('"Show on map" opens the tiles around a placement with a pin', async () => {
    const router = renderAt('/entity/test-build/1003?tab=places');
    await screen.findByText('Global markers');
    const buttons = screen.getAllByRole('button', { name: 'Show on map' });
    expect(buttons).toHaveLength(2); // the global marker and the world-coordinate marker
    fireEvent.click(buttons[1]);
    await waitFor(() => expect(router.state.location.pathname).toBe('/map'));
    expect(router.state.location.search).toMatchObject({ build: 'test-build', world: 1008, n: 3, px: 10.3, py: -3, pz: 0.5 });
  });

  test('an {ITEM:…} token in a string opens that file', async () => {
    vi.mocked(api.entityStrings).mockResolvedValue([
      {
        list: { id: 2, sno: 1002, group: 'StringList', name: 'Item_Test_Lantern_01', display: null },
        rows: [{ label: 'Hint', text: 'Bring the {ITEM:Test_Lantern_01} home', hash: 1 }],
      },
    ]);
    const router = renderAt('/entity/test-build/1003?tab=strings');
    fireEvent.click(await screen.findByRole('button', { name: 'Test_Lantern_01' }));
    expect(await screen.findByRole('heading', { name: 'Glow Lantern' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/entity/test-build/1001');
  });
});

describe('home dashboard', () => {
  test('shows files per group and recently opened files', async () => {
    const router = renderAt('/entity/test-build/1001');
    await screen.findByRole('heading', { name: 'Glow Lantern' });
    await router.navigate({ to: '/' });
    expect(await screen.findByText('Files per group in Test build')).toBeInTheDocument();
    expect(screen.getByText('1,200')).toBeInTheDocument();
    expect(screen.getByText('Recent')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Glow Lantern/ }));
    expect(await screen.findByRole('heading', { name: 'Glow Lantern' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/entity/test-build/1001');
  });
});

describe('graph page', () => {
  test('finds a file by name and shows its graph', async () => {
    const router = renderAt('/graph');
    const input = await screen.findByPlaceholderText('Internal name, Group/Name or SNO id');
    fireEvent.change(input, { target: { value: 'Nope' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText(/Nothing called “Nope”/)).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'Test_Lantern_01' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('Graph of 1001')).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ build: 'test-build', sno: 1001 });
    expect(await screen.findByRole('heading', { name: 'Glow Lantern' })).toBeInTheDocument();
  });
});

describe('rows and markers', () => {
  test('a row link opens the fields at the row with its readers', async () => {
    vi.mocked(api.jsonFind).mockResolvedValue(['arTags']);
    vi.mocked(api.rowReaders).mockResolvedValue([
      {
        kind: 'gbid',
        source: { id: 5, sno: 1005, group: 'Quest', name: 'Test_Quest', display: 'Find the Lantern' },
        paths: ['.gbidReward'],
        count: 1,
        detail: null,
      },
    ]);
    renderAt('/entity/test-build/1001?row=Beta_Row');
    const panel = await screen.findByRole('region', { name: 'Row Beta_Row' });
    expect(await within(panel).findByText('glow')).toBeInTheDocument();
    expect(await within(panel).findByRole('button', { name: /Find the Lantern/ })).toBeInTheDocument();
    expect(api.jsonFind).toHaveBeenCalledWith('test-build', 1001, { row: 'Beta_Row', marker: undefined });
    // the tree opens the row too
    const tree = screen.getByRole('tree', { name: 'Fields' });
    expect(await within(tree).findByText('"hum"')).toBeInTheDocument();
    expect(within(tree).getByText('arTags').closest('[role="treeitem"]')).toHaveAttribute('aria-expanded', 'true');
  });

  test('a missing row or marker says so', async () => {
    vi.mocked(api.jsonFind).mockResolvedValue(null);
    vi.mocked(api.rowReaders).mockResolvedValue([]);
    renderAt('/entity/test-build/1001?row=Nope_Row');
    expect(await screen.findByText('This file has no row named “Nope_Row”.')).toBeInTheDocument();
    cleanup();
    renderAt('/entity/test-build/1001?marker=7');
    expect(await screen.findByText('This file has no marker #7.')).toBeInTheDocument();
  });
});

describe('marker gates', () => {
  test('a marker link shows its conditions and the markers linking to it', async () => {
    const cond = (sno: number, name: string) => ({ sno, group: 'Condition', name, display: null, status: 'ok' as const });
    vi.mocked(api.jsonFind).mockResolvedValue(['arTags']);
    vi.mocked(api.markerGates).mockResolvedValue({
      conditions: [['visibility', cond(11, 'Test_PortalOpen')]],
      lock: null,
      linksTo: [],
      linkedFrom: [
        {
          nid: 7,
          actor: { sno: 12, group: 'Actor', name: 'Test_Sheep', display: null, status: 'ok' },
          conditions: [['gizmo', cond(13, 'Test_Activate')]],
          lock: { count: 1, item: null, consumed: false },
          depth: 1,
        },
      ],
      setCondition: null,
      layer: 'Test_Layer',
    });
    renderAt('/entity/test-build/1001?marker=8');
    const panel = await screen.findByRole('region', { name: 'Marker #8' });
    expect(await within(panel).findByText('visible when')).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: /Test_PortalOpen/ })).toBeInTheDocument();
    expect(within(panel).getByText('linked from')).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: /Test_Sheep/ })).toBeInTheDocument();
    expect(within(panel).getByText('usable when')).toBeInTheDocument();
    expect(within(panel).getByText('locked: needs an item the data doesn’t name')).toBeInTheDocument();
    expect(within(panel).getByText('layer Test_Layer')).toBeInTheDocument();
    expect(api.markerGates).toHaveBeenCalledWith('test-build', 1001, 8);
  });
});
