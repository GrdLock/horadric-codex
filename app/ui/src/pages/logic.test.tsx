// Readable logic views with invented data (no game content): condition trees, quest flow, entrances and
// conditions on placements.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { App } from '../App';
import { createAppRouter } from '../router';
import * as api from '../api';
import type { CondNode, EntityHeader, JsonLink, LogicPart, LogicView, RefTarget } from '../api';
import { readyBuild, useFakeLayout } from '../test/fixtures';
import { layoutFlow } from './entity/logic/flowLayout';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    listBuilds: vi.fn(),
    entityHeader: vi.fn(),
    entityLogic: vi.fn(),
    conditionTrees: vi.fn(),
    entityPlacements: vi.fn(),
    jsonChildren: vi.fn(async () => ({
      pointer: ['ptData', '0', 'tEntries', '4'],
      total: 2,
      offset: 0,
      hidden: 0,
      nodes: [
        { key: 'tHeader', kind: 'object', count: 2 },
        { key: 'bIsSeasonal', kind: 'number', text: '1' },
      ],
    })),
    filesWithString: vi.fn(async () => [
      {
        kind: 'string' as const,
        source: { id: 2002, sno: 2002, group: 'Quest', name: 'QST_Test_Lantern', display: null },
        paths: ['.arQuestPhases[].arCallbackSets[].arCallbacks[].tScriptMessageMap.arEventFilters[].pMessageFilter[].szString'],
        count: 1,
        detail: null,
      },
      {
        kind: 'string' as const,
        source: { id: 2099, sno: 2099, group: 'Quest', name: 'QST_Test_Listener', display: null },
        paths: ['.szString'],
        count: 1,
        detail: null,
      },
    ]),
  };
});

vi.mock('../map/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../map/api')>();
  return { ...actual, mapWorlds: vi.fn(async () => [{ sno: 2003, name: 'Test_World_Cave', scenes: 9 }]) };
});

useFakeLayout();

function header(sno: number, group: string, name: string, logic: EntityHeader['logic']): EntityHeader {
  return {
    sno,
    file: {
      id: sno,
      sno,
      group,
      name,
      display: null,
      typeName: null,
      size: 500,
      relpath: `base/meta/${group}/${name}.json`,
      inDeg: 0,
      outDeg: 1,
      parseError: false,
    },
    toc: null,
    status: 'ok',
    stringLists: [],
    entity: null,
    logic,
    icon: null,
    referencedBy: 0,
  };
}

const HEADERS: Record<number, EntityHeader> = {
  2001: header(2001, 'Condition', 'Test_Cond_Gate', 'condition'),
  2002: header(2002, 'Quest', 'Test_Quest_Lantern', 'quest'),
  2003: header(2003, 'World', 'Test_World_Cave', 'world'),
  2004: header(2004, 'Actor', 'Test_Portal_Actor', null),
};

const text = (t: string): LogicPart => ({ t: 'text', text: t });
const named = (field: string, value: number, name: string | null, uncertain = false): LogicPart => ({
  t: 'enum',
  field,
  key: name ? field : null,
  value,
  name,
  uncertain,
  confidence: uncertain ? 'low' : 'high',
  note: null,
  source: name ? 'seed' : null,
});
const link = (sno: number, group: string, name: string): JsonLink => ({
  kind: 'sno',
  sno,
  group,
  name,
  display: null,
  status: 'ok',
  value: null,
  gbType: null,
  detail: null,
});
const target = (sno: number, group: string, name: string): RefTarget => ({ sno, group, name, display: null, status: 'ok' });
const leaf = (ty: string, parts: LogicPart[], extra: Partial<CondNode> = {}): CondNode => ({
  ty,
  kind: 'leaf',
  negate: false,
  negationInText: false,
  parts,
  children: [],
  templated: true,
  fields: [],
  ...extra,
});

const CONDITION: LogicView = {
  kind: 'condition',
  unknownTypes: ['TestMadeUpSubcondition'],
  roots: [
    {
      ty: 'AllLogicSubcondition',
      kind: 'all',
      negate: false,
      negationInText: false,
      parts: [text('All of')],
      templated: true,
      fields: [],
      children: [
        leaf('PlayerWorldTierSubcondition', [text("Player's world tier "), named('eComparisonOp', 5, '≥'), text(' '), named('eWorldTier', 13, 'Torment X')], {
          fields: [
            ['eComparisonOp', '5'],
            ['eWorldTier', '13'],
          ],
        }),
        leaf('TestMadeUpSubcondition', [text('Test made up: count '), { t: 'value', text: '3' }], { negate: true, templated: false }),
        leaf('QuestSubcondition', [text('Quest step '), { t: 'step', kind: 'phase', quest: 2002, uid: 3, text: 'Find the lantern' }, text(' state '), named('eState', 7, null)]),
        {
          ty: 'ConditionWrapper',
          kind: 'ref',
          negate: false,
          negationInText: false,
          parts: [text('Condition '), { t: 'link', link: link(2005, 'Condition', 'Test_Cond_Inner') }],
          children: [],
          templated: true,
          fields: [],
        },
      ],
    },
  ],
};

const QUEST: LogicView = {
  kind: 'quest',
  startCondition: link(2001, 'Condition', 'Test_Cond_Gate'),
  requiredQuests: [],
  unknownTypes: [],
  phases: [
    {
      uid: 0,
      kind: named('eType', 0, 'Step'),
      kindValue: 0,
      text: 'Bring the lantern home.',
      linkedFrom: [3],
      sets: [
        {
          uid: 4,
          goesTo: [],
          callbacks: [
            {
              uid: 5,
              event: named('eEventType', 11, 'Conversation finished'),
              needed: 1,
              filters: [[text('by a player')], [text('message “'), { t: 'message', text: 'TEST_SIGNAL' }, text('”')]],
              condition: null,
              world: null,
              objective: 'Speak with the keeper',
            },
          ],
        },
      ],
    },
    {
      uid: 3,
      kind: named('eType', 1, 'Start trigger'),
      kindValue: 1,
      text: null,
      linkedFrom: [],
      sets: [
        {
          uid: 11,
          goesTo: [0],
          callbacks: [{ uid: 12, event: named('eEventType', 18, 'Item picked up'), needed: 2, filters: [], condition: null, world: null, objective: null }],
        },
      ],
    },
    { uid: 8, kind: named('eType', 3, 'Empty phase', true), kindValue: 3, text: null, linkedFrom: [], sets: [] },
  ],
};

const WORLD: LogicView = {
  kind: 'world',
  portals: [
    {
      index: 3,
      fromWorld: target(2006, 'World', 'Test_World_Outside'),
      levelArea: target(2007, 'LevelArea', 'Test_Area_Gate'),
      actor: target(2004, 'Actor', 'Test_Portal_Actor'),
      markerSet: target(2009, 'MarkerSet', 'Test_Zone (Hidden)'),
      pos: { x: -10.5, y: 20, z: 1 },
      archetype: { ...link(2008, 'GameBalance', 'Test_Archetypes'), kind: 'gbid', name: 'TestDungeon', value: 77, gbType: 90 },
      destLevelArea: null,
      destSubzone: null,
      objectiveQuest: null,
      conditions: [['visibility', target(2001, 'Condition', 'Test_Cond_Gate')]],
      entrance: null,
      arrivals: [],
    },
  ],
  arrivals: [],
  markerPortals: [],
  referencedBy: [
    { kind: 'sno', source: { id: 2002, sno: 2002, group: 'Quest', name: 'Test_Quest_Lantern', display: null }, paths: ['.snoWorld'], count: 1, detail: null },
  ],
  notes: [],
};

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} />);
  return router;
}

beforeEach(() => {
  vi.mocked(api.listBuilds).mockResolvedValue([readyBuild]);
  vi.mocked(api.entityHeader).mockImplementation(async (_build, sno) => HEADERS[sno] ?? null);
  vi.mocked(api.entityLogic).mockImplementation(async (_build, sno) =>
    sno === 2001 ? CONDITION : sno === 2002 ? QUEST : sno === 2003 ? WORLD : null,
  );
  vi.mocked(api.conditionTrees).mockImplementation(async (_build, snos) =>
    snos.map((sno) => ({
      sno,
      view: { roots: [leaf('TestInnerSubcondition', [text('Player is in a test rift')])], unknownTypes: [] },
      error: null,
    })),
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

describe('flow layout', () => {
  test('columns follow the links from the start trigger; unlinked phases are set apart', () => {
    const layout = layoutFlow([
      { uid: 0, kindValue: 0, sets: [{ goesTo: [5] }] },
      { uid: 3, kindValue: 1, sets: [{ goesTo: [0] }] },
      { uid: 5, kindValue: 0, sets: [{ goesTo: [0] }, { goesTo: [99] }] },
      { uid: 8, kindValue: 3, sets: [] },
    ]);
    expect(layout.nodes).toEqual([
      { uid: 3, rank: 0, row: 0 },
      { uid: 0, rank: 1, row: 0 },
      { uid: 5, rank: 2, row: 0 },
    ]);
    expect(layout.unlinked).toEqual([8]);
    expect(layout.edges).toEqual([
      { from: 0, to: 5, back: false },
      { from: 3, to: 0, back: false },
      { from: 5, to: 0, back: true },
    ]);
    expect([layout.ranks, layout.rows]).toEqual([3, 1]);
  });

  test('without a start trigger, phases nothing links into start the flow', () => {
    const layout = layoutFlow([
      { uid: 1, kindValue: 0, sets: [{ goesTo: [2, 3] }] },
      { uid: 2, kindValue: 0, sets: [] },
      { uid: 3, kindValue: 0, sets: [] },
    ]);
    expect(layout.nodes.map((n) => [n.uid, n.rank, n.row])).toEqual([
      [1, 0, 0],
      [2, 1, 0],
      [3, 1, 1],
    ]);
  });
});

describe('logic tab', () => {
  test('a condition shows its plain-English tree', async () => {
    renderAt('/entity/test-build/2001?tab=logic');
    expect(await screen.findByText('All of')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Logic' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Torment X')).toBeInTheDocument();
    expect(screen.getByText('NOT')).toBeInTheDocument();
    expect(screen.getByText('(by name)')).toBeInTheDocument();
    expect(screen.getByText('eState 7')).toBeInTheDocument();
    expect(screen.getByText('phase 3')).toBeInTheDocument();
    expect(screen.getByText(/No template yet for TestMadeUpSubcondition/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('switch', { name: 'Show fields' }));
    expect(screen.getByText('PlayerWorldTierSubcondition')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show this condition' }));
    expect(await screen.findByText('Player is in a test rift')).toBeInTheDocument();
    expect(api.conditionTrees).toHaveBeenCalledWith('test-build', [2005]);
  });

  test('the summary shows what a condition tests, and the tabs keep their URL', async () => {
    const router = renderAt('/entity/test-build/2001');
    const tests = await screen.findByRole('region', { name: 'What it tests' });
    expect(await within(tests).findByText('All of')).toBeInTheDocument();
    expect(within(tests).getByText('Torment X')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Fields' }));
    expect(router.state.location.search).toEqual({ tab: 'fields' });
    fireEvent.keyDown(window, { key: 'c' });
    expect(await screen.findByText(/No template yet for TestMadeUpSubcondition/)).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ tab: 'logic' });
    fireEvent.keyDown(window, { key: 'a' });
    expect(await screen.findByRole('region', { name: 'What it tests' })).toBeInTheDocument();
    expect(router.state.location.search).toEqual({});
  });

  test('a quest shows its phases, links and objectives', async () => {
    renderAt('/entity/test-build/2002?tab=logic');
    const start = await screen.findByRole('region', { name: 'Phase 3' });
    expect(screen.getByRole('tab', { name: 'Quest flow' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('img', { name: 'Phases and the links between them' })).toBeInTheDocument();
    expect(within(start).getByText('Item picked up')).toBeInTheDocument();
    expect(within(start).getByText('×2')).toBeInTheDocument();
    expect(within(start).getByRole('button', { name: 'phase 0' })).toBeInTheDocument();

    const step = screen.getByRole('region', { name: 'Phase 0' });
    expect(within(step).getByText('Bring the lantern home.')).toBeInTheDocument();
    expect(within(step).getByText('Speak with the keeper')).toBeInTheDocument();
    expect(within(step).getByText('by a player')).toBeInTheDocument();
    expect(within(step).getByText(/no link/)).toBeInTheDocument();
    expect(screen.getByText(/Not linked to other phases/)).toBeInTheDocument();
    expect(screen.getByText('Starts when')).toBeInTheDocument();

    // a server message lists every file sending or listening for it
    fireEvent.click(within(step).getByRole('button', { name: 'Server message TEST_SIGNAL: files using it' }));
    const files = await screen.findByLabelText('Files using TEST_SIGNAL');
    expect(await within(files).findByText('QST_Test_Listener')).toBeInTheDocument();
    expect(api.filesWithString).toHaveBeenCalledWith('test-build', 'TEST_SIGNAL');
  });

  test('a world answers "how do I get in?"', async () => {
    renderAt('/entity/test-build/2003?tab=logic');
    expect(await screen.findByText('Portals into this world')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'How do I get in?' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('global marker #3')).toBeInTheDocument();
    expect(screen.getByText('visible when')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Test_Cond_Gate/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /TestDungeon/ })).toBeInTheDocument();
    expect(screen.getByText(/at -10\.5, 20\.0, 1\.0/)).toBeInTheDocument();
    expect(screen.getByText("the world's default start")).toBeInTheDocument();
    expect(screen.getByText('Quests and conditions that name it')).toBeInTheDocument();
  });

  test('a world shows its dungeon type, key lists and badges', async () => {
    const archetype: JsonLink = { ...link(2008, 'GameBalance', 'Test_Archetypes'), kind: 'gbid', name: 'TestDungeon', value: 77, gbType: 90 };
    const keys = { id: 2010, sno: 2010, group: 'GameBalance', name: 'Test_Keys', display: null };
    const reader = { id: 2011, sno: 2011, group: 'Condition', name: 'DungeonStatus_IsKeyActive_Test', display: null };
    vi.mocked(api.entityLogic).mockResolvedValue({
      ...WORLD,
      dungeon: {
        archetype,
        rowPointer: ['ptData', '0', 'tEntries', '4'],
        seasonal: true,
        mapIconCondition: target(2012, 'Condition', 'Test_Cond_MapIcon'),
        keyLists: [{ row: 'Test_KeyList', table: keys, dungeons: 9, sigil: target(2013, 'Item', 'Test_Sigil'), conditions: [reader] }],
        enabledBy: [],
        badges: [{ label: 'Season-gated', why: 'bIsSeasonal is 1' }],
      },
    } as LogicView);
    renderAt('/entity/test-build/2003?tab=logic');
    const card = await screen.findByRole('region', { name: 'Dungeon type' });
    expect(within(card).getByText('Season-gated')).toBeInTheDocument();
    expect(within(card).getByText('bIsSeasonal 1 (seasonal)')).toBeInTheDocument();
    expect(await within(card).findByText('bIsSeasonal')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /Test_Cond_MapIcon/ })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /Test_KeyList/ })).toBeInTheDocument();
    expect(within(card).getByText('9 dungeons')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /Test_Sigil/ })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /DungeonStatus_IsKeyActive_Test/ })).toBeInTheDocument();
    expect(api.jsonChildren).toHaveBeenCalledWith('test-build', 2008, ['ptData', '0', 'tEntries', '4'], expect.anything());
    cleanup();

    vi.mocked(api.entityLogic).mockResolvedValue({
      ...WORLD,
      dungeon: { archetype, rowPointer: null, seasonal: false, mapIconCondition: null, keyLists: [], enabledBy: [], badges: [] },
    } as LogicView);
    renderAt('/entity/test-build/2003?tab=logic');
    expect(await screen.findByText(/No key or sigil list .* includes this world/)).toBeInTheDocument();
  });

  test('"How do I get in?" opens the world and shows where each portal stands', async () => {
    const router = renderAt('/entity/test-build/2003?tab=logic');
    const open = await screen.findByRole('button', { name: 'Open this world' });
    await waitFor(() => expect(open).toBeEnabled());
    fireEvent.click(open);
    await waitFor(() => expect(router.state.location.pathname).toBe('/map'));
    expect(router.state.location.search).toMatchObject({ build: 'test-build', world: 2003 });

    await router.navigate({ to: '/entity/$build/$sno', params: { build: 'test-build', sno: '2003' }, search: { tab: 'logic' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Show where the portal stands' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/map'));
    // the portal's world, framed on it, its zone set on and the global marker selected
    expect(router.state.location.search).toMatchObject({
      world: 2006,
      px: -10.5,
      py: 20,
      gm: 3,
      on: 'zone:Test_Zone (Hidden)',
    });
  });

  test('the World header map menu offers the world and its portals', async () => {
    const router = renderAt('/entity/test-build/2003?tab=logic');
    fireEvent.click(await screen.findByRole('button', { name: 'World map' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '#3 · Test_Portal_Actor in Test_World_Outside' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/map'));
    expect(router.state.location.search).toMatchObject({ world: 2006, gm: 3 });
  });

  test('files without logic have no Logic tab', async () => {
    vi.mocked(api.entityPlacements).mockResolvedValue({
      setsTotal: 0,
      setsOffset: 0,
      sets: [],
      globalTotal: 1,
      global: [
        {
          index: 3,
          roles: ['actor'],
          actor: target(2004, 'Actor', 'Test_Portal_Actor'),
          markerSet: null,
          world: target(2006, 'World', 'Test_World_Outside'),
          levelArea: null,
          condition: null,
          pos: { x: 1, y: 2, z: 3 },
          data: 'Portal',
          destWorld: target(2003, 'World', 'Test_World_Cave'),
          conditions: [['visibility', target(2001, 'Condition', 'Test_Cond_Gate')]],
        },
      ],
      globalNote: null,
      elapsedMs: 1,
    });
    renderAt('/entity/test-build/2004?tab=places');
    expect(await screen.findByText('Global markers')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Logic|Quest flow|How do I get in/ })).not.toBeInTheDocument();
    expect(screen.getByText('leads to')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Test_World_Cave/ })).toBeInTheDocument();
    expect(screen.getByText('visible when')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Read this condition' }));
    expect(await screen.findByText('Player is in a test rift')).toBeInTheDocument();
    expect(api.conditionTrees).toHaveBeenCalledWith('test-build', [2001]);
  });
});
