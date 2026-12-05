import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { App } from '../App';
import { createAppRouter } from '../router';
import * as api from '../api';
import { readyBuild, useFakeLayout } from '../test/fixtures';
import { idGap, parseEvents } from './DetectivePage';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    listBuilds: vi.fn(),
    groupCounts: vi.fn(),
    detectiveNeighbours: vi.fn(),
    detectiveValues: vi.fn(),
    detectiveDangling: vi.fn(),
    detectiveTriggers: vi.fn(),
    detectiveOrphans: vi.fn(),
    detectiveDormant: vi.fn(),
    watchLists: vi.fn(),
  };
});

useFakeLayout();

// Invented ids and names (no game content).
const older: api.BuildRow = { ...readyBuild, id: 'older-build', label: 'Older build', version: '9.9.8.1' };
const brief = (sno: number, group: string, name: string): api.FileBrief => ({ id: sno, sno, group, name, display: null });

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} />);
  return router;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listBuilds).mockResolvedValue([readyBuild, older]);
  vi.mocked(api.groupCounts).mockResolvedValue([
    { group: 'Item', files: 10 },
    { group: 'Quest', files: 4 },
  ]);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('id gaps', () => {
  test('name the ids missing between two known ones', () => {
    expect(idGap(10, 11, 5)).toBeNull();
    expect(idGap(10, 12, 5)).toBe('11: no file with this id, not in the table of contents');
    expect(idGap(10, 15, 12)).toBe('11–14: 4 ids with no file (including 12, the id you asked for), not in the table of contents');
  });
});

describe('detective page', () => {
  test('lists the ids next to one, marking new and unexported ones', async () => {
    localStorage.setItem('hc.compareBase', 'older-build');
    const scrolled: Element[] = [];
    const scroll = vi.fn(function (this: Element) {
      scrolled.push(this);
    });
    Element.prototype.scrollIntoView = scroll;
    vi.mocked(api.detectiveNeighbours).mockResolvedValue({
      center: 9002,
      before: 1,
      rows: [
        { sno: 9001, group: 'Item', name: 'Test_Before', file: brief(9001, 'Item', 'Test_Before'), encrypted: false, keyId: null, new: false },
        { sno: 9002, group: 'Item', name: 'Test_Center', file: brief(9002, 'Item', 'Test_Center'), encrypted: false, keyId: null, new: true },
        { sno: 9004, group: 'Power', name: null, file: null, encrypted: true, keyId: 'ABCD', new: true },
      ],
    });
    const router = renderAt('/detective?tool=near&key=9002');
    expect(await screen.findByText('Test_Center')).toBeInTheDocument();
    expect(api.detectiveNeighbours).toHaveBeenCalledWith('test-build', '9002', 25, undefined, 'older-build');
    expect(screen.getByText('encrypted (key ABCD)')).toBeInTheDocument();
    expect(screen.getAllByText('New')).toHaveLength(2);
    const center = screen.getByText('Test_Center').closest('[aria-current]');
    expect(center).not.toBeNull();
    // the looked-up id is scrolled into view
    await waitFor(() => expect(scrolled).toContain(center));
    // 9003 isn't in the TOC: the gap is shown
    expect(screen.getByText('9003: no file with this id, not in the table of contents')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Test_Before'));
    expect(router.state.location.pathname).toBe('/entity/test-build/9001');
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  test('finds the files holding a number with their fields', async () => {
    vi.mocked(api.detectiveValues).mockResolvedValue({
      value: '1250',
      kind: 'integer',
      total: 2,
      groups: [
        { group: 'Item', files: 1 },
        { group: 'Quest', files: 1 },
      ],
      offset: 0,
      files: [
        { file: brief(9001, 'Item', 'Test_Lantern'), paths: ['.nPrice', '.arCosts[2].nValue'], more: 3, note: null },
        { file: brief(9005, 'Quest', 'QST_Test_Alpha'), paths: [], more: 0, note: 'only inside fields the index skips' },
      ],
    });
    const router = renderAt('/detective?tool=values');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Number' }), { target: { value: '1250' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByText('.arCosts[2].nValue')).toBeInTheDocument();
    expect(screen.getByText('2 files hold the integer 1250')).toBeInTheDocument();
    expect(screen.getByText('and 3 more fields')).toBeInTheDocument();
    expect(router.state.location.search).toMatchObject({ tool: 'values', value: '1250' });

    fireEvent.click(within(screen.getByRole('group', { name: 'Groups' })).getByText('Quest'));
    expect(router.state.location.search).toMatchObject({ group: 'Quest' });
  });

  test('dangling references filter by status', async () => {
    vi.mocked(api.detectiveDangling).mockResolvedValue({
      statuses: [
        { status: 'missing', targets: 1, references: 3 },
        { status: 'encrypted', targets: 1, references: 1 },
      ],
      groups: [{ group: 'Power', files: 2 }],
      total: 1,
      offset: 0,
      rows: [{ sno: 9100, group: 'Power', name: null, status: 'encrypted', keyId: 'ABCD', sources: 1, sample: [brief(9001, 'Item', 'Test_Lantern')] }],
    });
    const router = renderAt('/detective?tool=dangling');
    expect(await screen.findByText('Power #9100')).toBeInTheDocument();
    expect(screen.getByText('referenced by 1 file')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Missing: 1 targets, 3 references/ }));
    expect(router.state.location.search).toMatchObject({ status: 'missing' });

    // a filter box (SNO id, name or group) goes to the backend
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter dangling references' }), { target: { value: '9100' } });
    await waitFor(() => expect(router.state.location.search).toMatchObject({ text: '9100' }));
    await waitFor(() =>
      expect(api.detectiveDangling).toHaveBeenLastCalledWith('test-build', 'missing', undefined, '9100', 0, expect.any(Number)),
    );

    // each target opens its own page
    fireEvent.click(await screen.findByRole('button', { name: 'Power #9100' }));
    expect(router.state.location.pathname).toBe('/entity/test-build/9100');
  });

  test('the trigger census lists callbacks by event with their parameter and filters', async () => {
    const event = (value: number, name: string): api.LogicPart => ({
      t: 'enum',
      field: 'eEventType',
      key: 'ScriptMessageMap.eEventType',
      value,
      name,
      uncertain: false,
      confidence: 'high',
      note: null,
      source: 'seed',
    });
    vi.mocked(api.detectiveTriggers).mockResolvedValue({
      quests: 2,
      callbacks: 5,
      events: [
        { value: 36, name: 'Server message', count: 2 },
        { value: 32, name: 'Interact', count: 1 },
      ],
      total: 1,
      rows: [
        {
          quest: { sno: 9200, group: 'Quest', name: 'Test_Secret_Quest', display: null, status: 'ok' },
          phase: 34,
          phaseText: null,
          set: 3,
          callback: 4,
          event: event(36, 'Server message'),
          eventValue: 36,
          needed: 1,
          param: 'TEST_SECRET_KILL',
          filters: [[{ t: 'text', text: 'message ' }, { t: 'message', text: 'TEST_SECRET_KILL' }]],
          condition: null,
          world: null,
          objective: null,
          change: 'new',
        },
      ],
      removed: 0,
      unknownTypes: [],
    });
    const router = renderAt('/detective?tool=triggers');
    expect(await screen.findByRole('button', { name: 'Test_Secret_Quest' })).toBeInTheDocument();
    expect(screen.getByText('phase 34 · callback 4')).toBeInTheDocument();
    expect(screen.getByText('new')).toBeInTheDocument();

    // event chips toggle into the URL and the query
    fireEvent.click(screen.getByRole('button', { name: /Server message \(36\)/ }));
    expect(router.state.location.search).toMatchObject({ events: '36' });
    await waitFor(() =>
      expect(api.detectiveTriggers).toHaveBeenLastCalledWith('test-build', [36], undefined, undefined, undefined, 0, expect.any(Number)),
    );

    // parameter filter and "new or changed since"
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter by parameter' }), { target: { value: 'SECRET' } });
    await waitFor(() => expect(router.state.location.search).toMatchObject({ param: 'SECRET' }));
    await waitFor(() =>
      expect(api.detectiveTriggers).toHaveBeenLastCalledWith('test-build', [36], 'SECRET', undefined, undefined, 0, expect.any(Number)),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Test_Secret_Quest' }));
    expect(router.state.location.pathname).toBe('/entity/test-build/9200');
  });

  test('dormant: a search with nothing on the open tab moves to a tab with matches', async () => {
    vi.mocked(api.watchLists).mockResolvedValue([]);
    const target = (sno: number, group: string, name: string, display: string | null = null): api.RefTarget => ({
      sno,
      group,
      name,
      display,
      status: 'ok',
    });
    const row: api.DormantRow = {
      source: 'marker',
      actor: target(9001, 'Actor', 'Test_Portal', 'Test Land'),
      actorType: 'Gizmo',
      markerSet: target(9002, 'MarkerSet', 'Test_Set'),
      nid: 4,
      index: null,
      data: null,
      world: null,
      levelArea: null,
      pos: null,
      gates: [{ role: 'visibility', condition: target(9003, 'Condition', 'Test_Cond'), text: 'Test text', judged: { verdict: 'server', evidence: [] } }],
      verdict: 'server',
      evidence: ['Test evidence'],
      new: false,
    };
    vi.mocked(api.detectiveDormant).mockImplementation((_b, q) =>
      Promise.resolve({
        rows: q.verdict === 'server' ? [row] : [],
        total: q.verdict === 'server' ? 1 : 0,
        counts: { server: 1 },
        setsRead: 1,
        setsSkipped: 0,
        vs: null,
        elapsedMs: 1,
      }),
    );
    const router = renderAt('/detective?tool=dormant&text=land');
    expect(await screen.findByText('Test Land')).toBeInTheDocument();
    // each cell carries its column's name for the stacked layout in a narrow panel
    await waitFor(() => expect(screen.getByText('Test Land').closest('td')).toHaveAttribute('data-label', 'What'));
    expect((router.state.location.search as { verdict?: string }).verdict).toBe('server');
    expect(api.detectiveDormant).toHaveBeenCalledWith('test-build', expect.objectContaining({ verdict: 'blocked', text: 'land' }));
  });

  test('event lists parse from the URL', () => {
    expect(parseEvents('36,32, 74')).toEqual([36, 32, 74]);
    expect(parseEvents('')).toEqual([]);
    expect(parseEvents('x,5')).toEqual([5]);
  });

  test('unreferenced files hide groups loaded by type unless asked', async () => {
    vi.mocked(api.detectiveOrphans).mockResolvedValue({
      groups: [
        { group: 'Item', orphans: 2, files: 10, byType: false },
        { group: 'Global', orphans: 5, files: 5, byType: true },
      ],
      total: 2,
      offset: 0,
      rows: [brief(9001, 'Item', 'Test_Lantern'), brief(9003, 'Item', 'Test_Unused')],
    });
    const router = renderAt('/detective?tool=orphans');
    expect(await screen.findByText('Test_Unused')).toBeInTheDocument();
    expect(screen.getByText('2 unreferenced files')).toBeInTheDocument();
    expect(api.detectiveOrphans).toHaveBeenCalledWith('test-build', undefined, false, 0, 200);
    fireEvent.click(screen.getByRole('switch', { name: /load by type \(90%\+ unreferenced: Global\)/ }));
    expect(router.state.location.search).toMatchObject({ tool: 'orphans', all: true });
  });
});
