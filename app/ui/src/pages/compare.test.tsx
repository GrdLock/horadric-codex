import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { App } from '../App';
import { createAppRouter } from '../router';
import * as api from '../api';
import { readyBuild, useFakeLayout } from '../test/fixtures';
import { tokenize, wordDiff } from './compare/wordDiff';
import { compareBuilds, compareVersions, defaultPair } from './ComparePage';
import { gmMatches } from './compare/MarkerChanges';
import { foldStringLists } from './compare/ReportsView';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    listBuilds: vi.fn(),
    groupCounts: vi.fn(),
    compareSummary: vi.fn(),
    compareChanges: vi.fn(),
    compareFile: vi.fn(),
    compareJobs: vi.fn(),
    comparePatterns: vi.fn(),
    compareNoisePatterns: vi.fn(),
    compareGmPatterns: vi.fn(),
    compareMarkers: vi.fn(),
    compareMarkerFile: vi.fn(),
    compareGlobalMarkers: vi.fn(),
    watchLists: vi.fn(),
    setWatchList: vi.fn(),
    compareWatch: vi.fn(),
    compareRefReport: vi.fn(),
    startCompareFields: vi.fn(),
  };
});

useFakeLayout();

// Invented builds and changes (no game content).
const older: api.BuildRow = { ...readyBuild, id: 'older-build', label: 'Older build', version: '9.9.8.1' };

const counts = (over: Partial<api.CompareCounts>): api.CompareCounts => ({
  identical: 0,
  modified: 0,
  added: 0,
  removed: 0,
  renamed: 0,
  real: 0,
  noise: 0,
  same: 0,
  pending: 0,
  errors: 0,
  ...over,
});

const summary: api.CompareSummary = {
  a: { id: 'older-build', label: 'Older build', version: '9.9.8.1' },
  b: { id: 'test-build', label: 'Test build', version: '9.9.9.1' },
  comparedAt: 1,
  filePassMs: 1800,
  rulesVersion: 1,
  rulesOutdated: false,
  markersPending: 0,
  totals: counts({ identical: 900, modified: 5, added: 3, removed: 1, real: 2, noise: 2, same: 1 }),
  groups: [
    { grp: 1, group: 'Quest', art: false, ...counts({ identical: 100, modified: 3, added: 2, real: 2, noise: 1 }) },
    { grp: 2, group: 'StringList', art: false, ...counts({ identical: 700, modified: 1, added: 1, noise: 1 }) },
    { grp: 3, group: 'Texture', art: true, ...counts({ identical: 100, modified: 1, removed: 1, same: 1 }) },
  ],
};

const questChange: api.Change = {
  id: 7,
  status: 'modified',
  group: 'Quest',
  art: false,
  name: 'QST_Test_Alpha',
  snoA: 1005,
  snoB: 1005,
  relpathA: 'base/meta/Quest/QST_Test_Alpha.qst.json',
  relpathB: 'base/meta/Quest/QST_Test_Alpha.qst.json',
  sizeA: 2000,
  sizeB: 2600,
  caseOnly: false,
  snoChanged: false,
  contentSame: false,
  diffState: 'done',
  verdict: 'real',
  nTotal: 2,
  nNoise: 1,
  truncated: false,
  error: null,
};

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} />);
  return router;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listBuilds).mockResolvedValue([readyBuild, older]);
  vi.mocked(api.groupCounts).mockResolvedValue([]);
  vi.mocked(api.compareSummary).mockResolvedValue(summary);
  vi.mocked(api.compareJobs).mockResolvedValue([]);
  vi.mocked(api.compareGmPatterns).mockResolvedValue({ changed: 0, patterns: [], odd: [] });
  vi.mocked(api.compareMarkerFile).mockResolvedValue(null);
  vi.mocked(api.watchLists).mockResolvedValue([]);
  vi.mocked(api.compareChanges).mockImplementation(async (_a, _b, query) => ({
    total: query.verdict === 'real' ? 1 : 0,
    offset: 0,
    rows: query.verdict === 'real' ? [questChange] : [],
  }));
  vi.mocked(api.compareFile).mockResolvedValue({
    change: questChange,
    rows: [
      { path: '.arPhases[].dwUID', kind: 'chg', old: '10', new: '12', noise: null },
      { path: '.tMarkerSet[].nID', kind: 'chg', old: '1', new: '2', noise: 'marker ID' },
    ],
    strings: {
      unchanged: 3,
      changes: [
        { label: 'Phase1Description', old: 'Find the old lantern.', new: 'Find the humming lantern.' },
        { label: 'Lore', old: null, new: 'Invented lore.' },
      ],
    },
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('compare page', () => {
  test('lists real changes and opens a file diff with noise hidden', async () => {
    const router = renderAt('/compare?a=older-build&b=test-build');
    expect(await screen.findByRole('heading', { level: 1, name: 'Compare' })).toBeInTheDocument();
    // Art groups are left out of the counts by default: 2 real, 2 format only (Texture's "same" excluded).
    const stats = await screen.findByRole('button', { name: /Real changes/ });
    expect(stats).toHaveTextContent('2');
    expect(screen.getByRole('button', { name: /Format only/ })).toHaveTextContent('2');
    const groups = screen.getByRole('listbox', { name: 'Groups' });
    expect(within(groups).getByText('Quest')).toBeInTheDocument();
    expect(within(groups).queryByText('Texture')).not.toBeInTheDocument();

    fireEvent.click(await screen.findByText('QST_Test_Alpha'));
    expect(router.state.location.search).toMatchObject({ change: 7 });
    expect(await screen.findByText('.arPhases[].dwUID')).toBeInTheDocument();
    expect(screen.queryByText('.tMarkerSet[].nID')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Show noise (1)'));
    expect(screen.getByText('.tMarkerSet[].nID')).toBeInTheDocument();
    expect(screen.getByText('noise: marker ID')).toBeInTheDocument();

    // StringList text, with the changed word marked on each side.
    expect(screen.getByText('Phase1Description')).toBeInTheDocument();
    expect(screen.getByText('old')).toBeInTheDocument();
    expect(screen.getByText('humming')).toBeInTheDocument();
    expect(screen.getByText('new label')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open in Older build' })).toBeInTheDocument();
  });

  test('groups real changes into patterns and opens a file from one', async () => {
    const pattern = (signature: string, files: { id: number; name: string }[]): api.Pattern => ({
      signature,
      parts: [{ kind: 'chg', path: 'arPhases[].dwUID', old: '10', new: '12' }],
      more: 3,
      files,
    });
    vi.mocked(api.comparePatterns).mockResolvedValue({
      files: 3,
      patterns: 2,
      groups: [
        {
          group: 'Quest',
          files: 3,
          patterns: [
            pattern('chg arPhases[].dwUID: 10>12 ; +3', [
              { id: 7, name: 'QST_Test_Alpha' },
              { id: 8, name: 'QST_Test_Beta' },
            ]),
            pattern('add x', [{ id: 9, name: 'QST_Test_Gamma' }]),
          ],
        },
      ],
    });
    const router = renderAt('/compare?a=older-build&b=test-build&view=patterns');
    expect(await screen.findByText('3 files in 2 patterns')).toBeInTheDocument();
    expect(screen.getByText('2 files')).toBeInTheDocument();
    expect(screen.getAllByText('and 3 more changes each')).toHaveLength(2);
    expect(screen.getAllByText('10 → 12')).toHaveLength(2);
    expect(api.comparePatterns).toHaveBeenCalledWith('older-build', 'test-build', {
      group: undefined,
      text: undefined,
      art: false,
      fieldsOnly: undefined,
    });
    fireEvent.click(screen.getByRole('button', { name: 'QST_Test_Beta' }));
    expect(router.state.location.search).toMatchObject({ change: 8, view: 'patterns' });

    fireEvent.click(screen.getByLabelText('Group by changed fields only (ignore values)'));
    expect(router.state.location.search).toMatchObject({ fields: true });
    await vi.waitFor(() =>
      expect(api.comparePatterns).toHaveBeenLastCalledWith('older-build', 'test-build', expect.objectContaining({ fieldsOnly: true })),
    );
  });

  test('global marker patterns flag the odd one out among siblings', async () => {
    vi.mocked(api.comparePatterns).mockResolvedValue({ files: 0, patterns: 0, groups: [] });
    const gm = (index: number, set: string, dest: string): api.GmBrief => ({
      index,
      actor: 'Test_Portal',
      markerSet: set,
      world: 'Test_World',
      worldSno: 9500,
      dest,
      pos: [1, 2, 3],
    });
    vi.mocked(api.compareGmPatterns).mockResolvedValue({
      changed: 3,
      patterns: [
        {
          signature: 'enable: Test_Old > Test_New ; visibility: ∅ > Test_Key_*',
          fields: [
            { field: 'enable', old: 'Test_Old', new: 'Test_New' },
            { field: 'visibility', old: null, new: 'Test_Key_*' },
          ],
          entries: [gm(10, 'Test_A (Test_Family)', 'Test_Dest_A'), gm(11, 'Test_B (Test_Family)', 'Test_Dest_B')],
        },
      ],
      odd: [
        {
          entry: gm(12, 'Test_C (Test_Family)', 'Test_Dest_C'),
          field: 'visibility',
          old: '',
          new: 'Test_Key_*',
          siblingKey: 'actor',
          siblingValue: 'Test_Portal',
          changed: 2,
          siblings: 3,
          others: [gm(10, 'Test_A (Test_Family)', 'Test_Dest_A'), gm(11, 'Test_B (Test_Family)', 'Test_Dest_B')],
          own: [{ field: 'enable', old: 'Test_Old', new: 'Test_New' }],
        },
      ],
    });
    const router = renderAt('/compare?a=older-build&b=test-build&view=patterns');
    const odd = await screen.findByLabelText('Odd one out: #12 visibility');
    expect(within(odd).getByText('#12 Test_C (Test_Family) → Test_Dest_C')).toBeInTheDocument();
    expect(
      within(odd).getByText(
        "2 of 3 siblings (same actor Test_Portal) changed visible when: ∅ → Test_Key_*; this one didn't (it changed enabled by).",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('2 markers')).toBeInTheDocument();
    expect(api.compareGmPatterns).toHaveBeenCalledWith('older-build', 'test-build', undefined);
    fireEvent.click(within(odd).getByRole('button', { name: 'Show #12 on map' }));
    expect(router.state.location.pathname).toBe('/map');
  });

  test('noise rules show as their own entries behind a switch', async () => {
    vi.mocked(api.comparePatterns).mockResolvedValue({ files: 0, patterns: 0, groups: [] });
    vi.mocked(api.compareNoisePatterns).mockResolvedValue({
      files: 2,
      rows: 2,
      truncatedFiles: 0,
      patterns: [
        {
          rule: 'default cleared',
          why: 'snoStaggerPower pointing at a Generic_ default became null',
          field: 'ptMonsterData[].snoStaggerPower',
          path: '.ptMonsterData[].snoStaggerPower',
          paths: 1,
          files: 2,
          noiseOnly: 2,
          rows: 2,
          values: [{ old: 'Power/Generic_Test', new: 'null', rows: 2 }],
          distinctValues: 1,
          groups: [['Actor', 2]],
          samples: [
            { id: 21, name: 'Test_Farmer', group: 'Actor' },
            { id: 22, name: 'Test_Miller', group: 'Actor' },
          ],
        },
      ],
    });
    const router = renderAt('/compare?a=older-build&b=test-build&view=patterns');
    fireEvent.click(await screen.findByLabelText('Show noise rules'));
    expect(router.state.location.search).toMatchObject({ noiseRules: true });
    const card = await screen.findByLabelText('Noise rule default cleared on ptMonsterData[].snoStaggerPower');
    expect(within(card).getByText('2 files')).toBeInTheDocument();
    expect(within(card).getByText('Power/Generic_Test → null')).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: 'Actor/Test_Miller' }));
    expect(router.state.location.search).toMatchObject({ change: 22 });
  });

  test('lists marker changes and global markers', async () => {
    const diff: api.MarkerDiff = {
      markersA: 10,
      markersB: 11,
      moved: 1,
      top: [{ path: '.snoCampaignEnableCondition.name', old: 'Test_Cond_Old', new: 'Test_Cond_New' }],
      added: [{ name: 'Actor:Test_Vendor', at: [[1.25, 2, 0]] }],
      removed: [],
      changed: [],
    };
    vi.mocked(api.compareMarkers).mockResolvedValue({
      compared: 4,
      pending: 0,
      errors: 0,
      gameplay: true,
      sets: [{ id: 21, name: 'Test_Zone (Public)', diff }],
    });
    vi.mocked(api.compareGlobalMarkers).mockResolvedValue({
      entriesA: 2,
      entriesB: 3,
      changes: [
        {
          kind: 'added',
          entry: {
            index: 7,
            markerSet: 'Test_Zone (Quest)',
            pathId: 1,
            actor: 'Test_Portal',
            world: 'Test_World',
            worldSno: 9001,
            enable: null,
            dest: 'Test_Dungeon',
            archetype: null,
            visibility: null,
            gizmo: null,
            objective: null,
            flags: null,
            hiddenIcon: null,
            pos: [-12.3, 45.6, 7],
          },
          fields: [],
        },
      ],
    });
    vi.mocked(api.compareMarkerFile).mockResolvedValue({
      pending: false,
      error: null,
      diff: {
        ...diff,
        added: [...diff.added, { name: 'Light:Test_Lamp', at: [[0, 0, 0]] }],
      },
      hidden: 1,
    });
    const markerChange: api.Change = { ...questChange, id: 21, group: 'MarkerSet', name: 'Test_Zone (Public)' };
    vi.mocked(api.compareFile).mockResolvedValue({ change: markerChange, rows: [], strings: null });

    const router = renderAt('/compare?a=older-build&b=test-build&view=markers');
    expect(await screen.findByText('Test_Zone (Quest)')).toBeInTheDocument();
    expect(screen.getByText('2 → 3 entries · 1 changed')).toBeInTheDocument();
    expect(screen.getByText('#7')).toBeInTheDocument();
    expect(screen.getByText(/leads to Test_Dungeon/)).toBeInTheDocument();
    expect(screen.getByText('1 of 4 modified sets')).toBeInTheDocument();
    expect(screen.getByText('1 added · 1 set setting')).toBeInTheDocument();
    expect(api.compareMarkers).toHaveBeenCalledWith('older-build', 'test-build', false, undefined);

    fireEvent.click(screen.getByLabelText('Show on map'));
    expect(router.state.location.pathname).toBe('/map');
    expect(router.state.location.search).toMatchObject({ build: 'test-build', world: 9001, px: -12.3 });
  });

  test('a marker set diff shows its markers, gameplay first', async () => {
    const markerChange: api.Change = { ...questChange, id: 21, group: 'MarkerSet', name: 'Test_Zone (Public)' };
    vi.mocked(api.compareFile).mockResolvedValue({ change: markerChange, rows: [], strings: null });
    vi.mocked(api.compareMarkerFile).mockResolvedValue({
      pending: false,
      error: null,
      diff: {
        markersA: 10,
        markersB: 12,
        moved: 0,
        top: [],
        added: [
          { name: 'Actor:Test_Vendor', at: [[1.25, 2, 0]] },
          { name: 'Light:Test_Lamp', at: [[0, 0, 0]] },
        ],
        removed: [],
        changed: [],
      },
      hidden: 1,
    });
    renderAt('/compare?a=older-build&b=test-build&change=21');
    expect(await screen.findByText('10 → 12 markers')).toBeInTheDocument();
    expect(screen.getByText(/Actor:Test_Vendor ×1/)).toBeInTheDocument();
    expect(screen.queryByText(/Light:Test_Lamp/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Show lights, decals, effects and baked data (1)'));
    expect(screen.getByText(/Light:Test_Lamp/)).toBeInTheDocument();
  });

  test('a watch list sorts matching files by what happened to them', async () => {
    vi.mocked(api.watchLists).mockResolvedValue([{ name: 'Test watch', pattern: '^QST_Test_' }]);
    vi.mocked(api.compareWatch).mockResolvedValue({
      pattern: '^QST_Test_',
      matched: 4,
      groups: [{ group: 'Quest', files: 4 }],
      added: [{ group: 'Quest', name: 'QST_Test_New', sno: 1010, change: 31 }],
      real: [{ group: 'Quest', name: 'QST_Test_Alpha', sno: 1005, change: 7 }],
      renamed: [],
      pending: [],
      format: 1,
      identical: 1,
      removed: [{ group: 'Quest', name: 'QST_Test_Gone', sno: 1002, change: 33 }],
    });
    const router = renderAt('/compare?a=older-build&b=test-build&view=reports');
    expect(await screen.findByText('QST_Test_New')).toBeInTheDocument();
    expect(screen.getByText('^QST_Test_')).toBeInTheDocument();
    expect(screen.getByText(/4 matching files in the newer build · 1 format only · 1 identical/)).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Removed' })).getByText('QST_Test_Gone')).toBeInTheDocument();
    expect(api.compareWatch).toHaveBeenCalledWith('older-build', 'test-build', '^QST_Test_', false);

    fireEvent.click(within(screen.getByRole('region', { name: 'Real changes' })).getByText('QST_Test_Alpha'));
    expect(router.state.location.search).toMatchObject({ view: 'reports', change: 7 });
  });

  test('saves a new watch list', async () => {
    vi.mocked(api.setWatchList).mockResolvedValue([{ name: 'Secrets', pattern: 'secret|hidden' }]);
    vi.mocked(api.compareWatch).mockResolvedValue({
      pattern: 'secret|hidden',
      matched: 0,
      groups: [],
      added: [],
      real: [],
      renamed: [],
      pending: [],
      format: 0,
      identical: 0,
      removed: [],
    });
    vi.mocked(api.compareRefReport).mockResolvedValue({ kind: 'unreferenced', total: 0, groups: [], files: [], dangling: [] });
    const router = renderAt('/compare?a=older-build&b=test-build&view=reports');
    // with no watch list yet, the first reference report is shown
    expect(await screen.findByText('Nothing to report.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('combobox', { name: 'Report' }));
    fireEvent.click(await screen.findByRole('option', { name: /New watch list/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Secrets' } });
    fireEvent.change(screen.getByRole('textbox', { name: /Pattern/ }), { target: { value: 'secret|hidden' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('No file name matches this pattern.')).toBeInTheDocument();
    expect(api.setWatchList).toHaveBeenCalledWith('Secrets', 'secret|hidden');
    expect(router.state.location.search).toMatchObject({ report: 'watch:Secrets' });
  });

  test('reference reports list changed targets and new dangling references', async () => {
    vi.mocked(api.compareRefReport).mockImplementation(async (_a, _b, kind) =>
      kind === 'refsChanged'
        ? {
            kind,
            total: 1,
            groups: [{ group: 'Quest', files: 1 }],
            files: [
              {
                file: { group: 'Quest', name: 'QST_Test_Alpha', sno: 1005, change: 7 },
                referrers: 0,
                added: [{ sno: 2001, group: 'Actor', name: 'Test_Vendor' }],
                removed: [{ sno: 2002, group: null, name: null }],
                addedTotal: 1,
                removedTotal: 1,
                owner: null,
              },
            ],
            dangling: [],
          }
        : {
            kind,
            total: 1,
            groups: [{ group: 'Quest', files: 1 }],
            files: [],
            dangling: [
              {
                target: { sno: 3003, group: 'Power', name: null },
                status: 'encrypted',
                sources: [{ group: 'Quest', name: 'QST_Test_Alpha', sno: 1005, change: 7 }],
                sourcesTotal: 1,
              },
            ],
          },
    );
    renderAt('/compare?a=older-build&b=test-build&view=reports&report=refsChanged');
    expect(await screen.findByText('+ Actor/Test_Vendor')).toBeInTheDocument();
    expect(screen.getByText('− SNO 2002')).toBeInTheDocument();
    cleanup();

    renderAt('/compare?a=older-build&b=test-build&view=reports&report=newDangling');
    expect(await screen.findByText('Power #3003')).toBeInTheDocument();
    expect(screen.getByText('Encrypted in this build')).toBeInTheDocument();
    expect(screen.getByText('newly referenced by 1 file')).toBeInTheDocument();
    expect(api.compareRefReport).toHaveBeenLastCalledWith('older-build', 'test-build', 'newDangling', false);
  });

  test('the Unlocked report names the key each file was encrypted with', async () => {
    vi.mocked(api.compareRefReport).mockResolvedValue({
      kind: 'unlocked',
      total: 1,
      groups: [{ group: 'Item', files: 1 }],
      files: [
        {
          file: { group: 'Item', name: 'Test_Store_Item', sno: 1101, change: 9 },
          referrers: 0,
          added: [],
          removed: [],
          addedTotal: 0,
          removedTotal: 0,
          owner: null,
          key: 'ABCDEF0123456789',
        },
      ],
      dangling: [],
    });
    renderAt('/compare?a=older-build&b=test-build&view=reports&report=unlocked');
    expect(await screen.findByText('was encrypted with key ABCDEF0123456789')).toBeInTheDocument();
    expect(screen.getByText(/that the newer build exports/)).toBeInTheDocument();
    expect(api.compareRefReport).toHaveBeenLastCalledWith('older-build', 'test-build', 'unlocked', false);
  });

  test('a group of a capped reference report is fetched on its own', async () => {
    const file = (group: string, name: string, sno: number): api.RefFile => ({
      file: { group, name, sno, change: sno },
      referrers: 0,
      added: [],
      removed: [],
      addedTotal: 0,
      removedTotal: 0,
      owner: null,
    });
    vi.mocked(api.compareRefReport).mockImplementation(async (_a, _b, kind, _art, group) =>
      group
        ? { kind, total: 1, groups: [{ group, files: 1 }], files: [file(group, 'Test_Zone (Public)', 21)], dangling: [] }
        : {
            kind,
            total: 3000,
            groups: [
              { group: 'Actor', files: 2999 },
              { group: 'MarkerSet', files: 1 },
            ],
            files: [file('Actor', 'Test_Actor', 5)],
            dangling: [],
          },
    );
    renderAt('/compare?a=older-build&b=test-build&view=reports&report=refsChanged');
    expect(await screen.findByText('Test_Actor')).toBeInTheDocument();
    expect(screen.getByText('3,000 files (first 1 listed)')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('group', { name: 'Groups' })).getByText('MarkerSet'));
    expect(await screen.findByText('Test_Zone (Public)')).toBeInTheDocument();
    expect(api.compareRefReport).toHaveBeenLastCalledWith('older-build', 'test-build', 'refsChanged', false, 'MarkerSet');
  });

  test('offers the field diff when modified files are pending', async () => {
    vi.mocked(api.compareSummary).mockResolvedValue({
      ...summary,
      totals: { ...summary.totals, pending: 4 },
      groups: [{ ...summary.groups[0], pending: 4 }],
    });
    vi.mocked(api.startCompareFields).mockResolvedValue(undefined);
    renderAt('/compare?a=older-build&b=test-build');
    const start = await screen.findByRole('button', { name: 'Diff fields' });
    fireEvent.click(start);
    expect(api.startCompareFields).toHaveBeenCalledWith('older-build', 'test-build');
    expect(await screen.findByText('Starting the field diff…')).toBeInTheDocument();
  });

  test('compares several builds with the same older one, group by group', async () => {
    const newest: api.BuildRow = { ...readyBuild, id: 'newest-build', label: 'Newest build', version: '9.9.9.5' };
    vi.mocked(api.listBuilds).mockResolvedValue([older, readyBuild, newest]);
    vi.mocked(api.compareSummary).mockImplementation(async (_a, b) =>
      b === 'newest-build'
        ? {
            ...summary,
            b: { id: 'newest-build', label: 'Newest build', version: '9.9.9.5' },
            totals: { ...summary.totals, pending: 2 },
            groups: [{ grp: 9, group: 'Condition', art: false, ...counts({ modified: 2, pending: 2, removed: 4 }) }],
          }
        : summary,
    );
    const router = renderAt('/compare?a=older-build&b=test-build&view=builds');
    const table = await screen.findByRole('table');
    expect(await within(table).findByText('Newest build')).toBeInTheDocument();
    expect(api.compareSummary).toHaveBeenCalledWith('older-build', 'newest-build');
    // Quest changed only in the first; Condition only in the second (not diffed yet, so "at most")
    const condition = within(table).getByText('Condition').closest('tr')!;
    expect(within(condition).getByText('≤2')).toBeInTheDocument();
    expect(within(condition).getByText('−4')).toBeInTheDocument();
    expect(within(table).getByRole('button', { name: 'Diff 2 files' })).toBeInTheDocument();
    // art groups stay out unless asked
    expect(within(table).queryByText('Texture')).toBeNull();

    fireEvent.click(within(condition).getByRole('button'));
    expect(router.state.location.search).toMatchObject({ b: 'newest-build', group: 'Condition', view: 'real' });
  });

  test('puts the older build first even when the older one is selected', async () => {
    vi.mocked(api.listBuilds).mockResolvedValue([older, readyBuild]);
    renderAt('/compare');
    await screen.findByRole('button', { name: /Real changes/ });
    expect(api.compareSummary).toHaveBeenCalledWith('older-build', 'test-build');
    expect(api.compareSummary).not.toHaveBeenCalledWith('test-build', 'older-build');
    cleanup();
    renderAt('/');
    expect(await screen.findByText(/Changes from Older build to/)).toBeInTheDocument();
  });

  test('needs two builds', async () => {
    vi.mocked(api.listBuilds).mockResolvedValue([readyBuild]);
    renderAt('/compare');
    expect(await screen.findByText(/Compare needs two indexed builds/)).toBeInTheDocument();
  });

  test('home shows what changed since the other build', async () => {
    renderAt('/');
    expect(await screen.findByText(/Changes in Test build since/)).toBeInTheDocument();
    expect(await screen.findByText('with real changes')).toBeInTheDocument();
    const quest = screen.getByRole('button', { name: /Quest/ });
    expect(quest).toHaveTextContent('+2');
    expect(quest).toHaveTextContent('~2');
    expect(api.compareSummary).toHaveBeenCalledWith('older-build', 'test-build');
  });
});

describe('global marker filter', () => {
  const change: api.GmChange = {
    kind: 'changed',
    entry: {
      index: 3107,
      markerSet: 'Test_Zone (Quest)',
      pathId: 1,
      actor: 'Test_Portal',
      world: 'Test_World',
      worldSno: 9001,
      enable: 'Test_Enable_Cond',
      dest: 'Test_Dungeon',
      archetype: null,
      visibility: null,
      gizmo: null,
      objective: null,
      flags: null,
      hiddenIcon: null,
      pos: null,
    },
    fields: [{ field: 'gizmo', old: null, new: 'Test_Gizmo_Cond' }],
  };
  test('matches the number, names and condition names', () => {
    for (const q of ['', '#3107', '3107', 'zone (quest)', 'portal', 'test_dungeon', 'enable_cond', 'gizmo_cond']) {
      expect(gmMatches(change, q)).toBe(true);
    }
    for (const q of ['#310', '310', 'nothing']) expect(gmMatches(change, q)).toBe(false);
  });
});

describe('string list folding', () => {
  const row = (sno: number, group: string, owner: number | null): api.RefFile => ({
    file: { group, name: `Test_${sno}`, sno, change: null },
    referrers: 0,
    added: [],
    removed: [],
    addedTotal: 0,
    removedTotal: 0,
    owner: owner === null ? null : { sno: owner, group: 'Item', name: `Test_${owner}` },
  });
  test('lists fold under an owner in the same list only', () => {
    const { rows, folded } = foldStringLists([row(1, 'Item', null), row(2, 'StringList', 1), row(3, 'StringList', 9)]);
    expect(rows.map((r) => r.file.sno)).toEqual([1, 3]);
    expect(folded.get(1)?.map((r) => r.file.sno)).toEqual([2]);
  });
});

describe('build order', () => {
  test('compares dotted versions numerically', () => {
    expect(compareVersions('3.2.4.74043', '3.3.0.74415')).toBe(-1);
    expect(compareVersions('3.10.0.1', '3.9.9.9')).toBe(1);
    expect(compareVersions('3.3.0', '3.3.0.0')).toBe(0);
    expect(compareVersions(null, '3.3.0')).toBe(0);
    expect(compareVersions('custom', '3.3.0')).toBe(0);
  });

  test('defaults to the remembered base, older first', () => {
    const third: api.BuildRow = { ...readyBuild, id: 'third-build', label: 'Third', version: '9.9.7.1' };
    expect(defaultPair([readyBuild, older, third], 'test-build')).toEqual(['older-build', 'test-build']);
    expect(defaultPair([readyBuild, older, third], 'older-build')).toEqual(['older-build', 'test-build']);
    localStorage.setItem('hc.compareBase', 'third-build');
    expect(defaultPair([readyBuild, older, third], 'test-build')).toEqual(['third-build', 'test-build']);
    expect(defaultPair([readyBuild], 'test-build')).toEqual([undefined, 'test-build']);
  });

  test('falls back to a version in the label or folder when the export has none', () => {
    const unversioned: api.BuildRow = { ...readyBuild, id: 'u', label: 'Old live', version: null, root: 'X:\\data\\json_9.9.8' };
    expect(compareBuilds(unversioned, readyBuild)).toBe(-1);
    expect(compareBuilds({ ...unversioned, label: '9.9.10 PTR' }, readyBuild)).toBe(1);
    expect(compareBuilds({ ...unversioned, root: 'X:\\data\\json' }, readyBuild)).toBe(0);
  });
});

describe('word diff', () => {
  test('keeps the text and marks the changed words', () => {
    expect(tokenize("It's a test, ok").join('')).toBe("It's a test, ok");
    const pieces = wordDiff('Find the old lantern.', 'Find the humming lantern.');
    expect(pieces).toEqual([
      { text: 'Find the ', op: 'same' },
      { text: 'old', op: 'del' },
      { text: 'humming', op: 'add' },
      { text: ' lantern.', op: 'same' },
    ]);
    expect(wordDiff('same', 'same')).toEqual([{ text: 'same', op: 'same' }]);
    expect(wordDiff('', 'new text')).toEqual([{ text: 'new text', op: 'add' }]);
  });
});
