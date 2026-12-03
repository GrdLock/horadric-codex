// The Map page and Settings → Map, with the map commands mocked and invented worlds (no game content).
// The canvases are replaced by stubs: jsdom has no 2D canvas, and the drawing maths is tested in view2d.test.ts.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { App } from '../App';
import { createAppRouter } from '../router';
import * as api from '../api';
import * as mapApi from '../map/api';
import type { AreaMap2DProps, WorldMap2DProps } from '../map/Map2D';
import type { Map3DProps } from '../map/Map3D';
import { readyBuild, useFakeLayout } from '../test/fixtures';
import { defaultOn, problemText, specOf, validateMapSearch } from './MapPage';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  listBuilds: vi.fn(),
  resolveEntity: vi.fn(),
}));

vi.mock('../map/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../map/api')>()),
  mapWorlds: vi.fn(),
  mapInstalls: vi.fn(),
  mapSetInstall: vi.fn(),
  pickInstallFolder: vi.fn(),
  mapWorldOverview: vi.fn(),
  mapArea: vi.fn(),
  mapAreaInstances: vi.fn(),
  mapTextures: vi.fn(),
}));

vi.mock('../map/Map2D', () => ({
  WorldMap2D: ({ overview, areaSize, onPickArea }: WorldMap2DProps) => (
    <div data-testid="world-map">
      {overview.name} · {areaSize}
      <button onClick={() => onPickArea(-288, -96, areaSize)}>pick area</button>
    </div>
  ),
  AreaMap2D: ({ on, query, onSelect }: AreaMap2DProps) => (
    <div data-testid="area-map">
      <span data-testid="shown">
        {Object.keys(on)
          .filter((k) => on[k])
          .join(',')}
      </span>
      <span data-testid="query">{query}</span>
      <button onClick={() => onSelect(0)}>pick marker</button>
    </div>
  ),
}));

// WebGL doesn't run in jsdom; the stub shows what the page passes in and lets a test "click" something.
vi.mock('../map/Map3D', () => ({
  default: ({ on, helpers, greybox, labels, quality, onPick }: Map3DProps) => (
    <div data-testid="area-3d">
      <span data-testid="shown3d">
        {Object.keys(on)
          .filter((k) => on[k])
          .join(',')}
      </span>
      <span data-testid="extras">{JSON.stringify({ helpers, greybox, labels, quality })}</span>
      <button
        onClick={() =>
          onPick({ title: 'Test_Boulder_01', subtitle: 'Static scenery', p: [1, 2, 3], actor: 0, set: 9010 })
        }
      >
        pick model
      </button>
    </div>
  ),
}));

useFakeLayout();

const worlds: mapApi.WorldInfo[] = [
  { sno: 9001, name: 'Test_World', scenes: 40 },
  { sno: 9002, name: 'Test_Small_World', scenes: 2 },
];

const install: mapApi.InstallInfo = {
  path: 'X:\\Games\\Test Install',
  version: '9.9.9.1',
  buildKey: 'abc',
  product: 'fenris',
  branch: 'us',
  error: null,
};

const noInstall: mapApi.MapInstalls = { buildVersion: '9.9.9.1', current: null, detected: [] };

const overview: mapApi.WorldOverview = {
  world: 9001,
  name: 'Test_World',
  tileSize: 96,
  bounds: [-288, -96, 0, 192],
  tiles: [{ name: 'Test_World_Tile_A', scene: 9003, x: -288, y: -96, minimap: null }],
  markers: [
    { p: [-270, -80, 0], actor: 9050, name: 'Test_Portal', data: 'Portal', markerSet: 9010, destWorld: 9002, condition: null },
  ],
};

const area: mapApi.Area = {
  spec: { kind: 'world', world: 9001, x0: -288, y0: -96, nx: 3, ny: 3 },
  title: 'Test_World · 3 × 3 tiles',
  interior: false,
  bounds: [-288, -96, 0, 192],
  tiles: [
    {
      name: 'Test_World_Tile_A',
      scene: 9003,
      p: [-288, -96, 0],
      q: [0, 0, 0, 1],
      size: 96,
      terrain: null,
      minimap: null,
      lines: 0,
      sections: [],
      subzones: [],
    },
  ],
  tags: [
    { key: 'terrain', label: 'Tile meshes', on: true, instances: 1, labels: 0 },
    { key: 'layer:Game', label: 'Tile layer: Game', on: true, instances: 2, labels: 2 },
    { key: 'layer:Props', label: 'Tile layer: Props', on: true, instances: 5, labels: 1 },
    { key: 'zone:Test_Zone (Game)', label: 'Zone set: Test_Zone (Game)', on: true, instances: 1, labels: 1 },
    { key: 'zone:Test_Zone (Hidden)', label: 'Zone set: Test_Zone (Hidden)', on: false, instances: 1, labels: 1 },
  ],
  chains: ['Test_Tile_A (Game) › Test_Prefab'],
  sources: [{ tag: 1, chain: 0, actor: 9050, set: 9010 }],
  batches: [],
  models: [],
  labels: [{ p: [-270, -80, 5], name: 'Test_Cairn', source: 0, model: false }],
  zoneSets: ['Test_Zone (Game)', 'Test_Zone (Hidden)'],
  terrainMaterials: {},
  instanceCount: 10,
  problems: { missingFiles: { Actor: 1 }, unreadable: 0, chunkPayloads: { noInstall: 3 }, examples: [] },
  buildMs: 1200,
};

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} />);
  return router;
}

beforeEach(() => {
  vi.mocked(api.listBuilds).mockResolvedValue([readyBuild]);
  vi.mocked(mapApi.mapWorlds).mockResolvedValue(worlds);
  vi.mocked(mapApi.mapInstalls).mockResolvedValue(noInstall);
  vi.mocked(mapApi.mapWorldOverview).mockResolvedValue(overview);
  vi.mocked(mapApi.mapArea).mockResolvedValue(area);
  vi.mocked(mapApi.mapTextures).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

describe('map helpers', () => {
  test('reads areas from the address', () => {
    expect(validateMapSearch({ world: '9001', x0: '-288', y0: -96, n: 12, view: '4d' })).toEqual({
      world: 9001,
      x0: -288,
      y0: -96,
      n: 7,
    });
    expect(specOf({ world: 9001, x0: -288, y0: -96 })).toEqual({ kind: 'world', world: 9001, x0: -288, y0: -96, nx: 3, ny: 3 });
    expect(specOf({ world: 9001 })).toBeNull();
    expect(specOf({ world: 9001, scene: 9100 })).toEqual({ kind: 'scene', scene: 9100 });
  });

  test('2D starts with only the Game tile layer; 3D with every layer', () => {
    const props = area.tags[2];
    expect(defaultOn(props, '2d')).toBe(false);
    expect(defaultOn(props, '3d')).toBe(true);
    expect(defaultOn(area.tags[1], '2d')).toBe(true);
    expect(defaultOn(area.tags[4], '3d')).toBe(false);
  });

  test('describes what could not be read', () => {
    expect(problemText(area.problems)).toBe('1 Actor file missing · scenery in 3 chunks needs the game install');
    expect(problemText({ missingFiles: {}, unreadable: 0, chunkPayloads: {}, examples: [] })).toBeNull();
  });
});

describe('map page', () => {
  test('picks a world, then an area', async () => {
    const router = renderAt('/map');
    expect(await screen.findByText('No Diablo IV install found')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /Test_World\s*40/ }));
    expect(await screen.findByTestId('world-map')).toHaveTextContent('Test_World · 3');
    expect(mapApi.mapWorldOverview).toHaveBeenCalledWith('test-build', 9001);
    expect(screen.getByText(/Portal · 1/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'pick area' }));
    expect(await screen.findByTestId('area-map')).toBeInTheDocument();
    expect(mapApi.mapArea).toHaveBeenCalledWith('test-build', area.spec);
    expect(router.state.location.search).toMatchObject({ world: 9001, x0: -288, y0: -96, n: 3 });
  });

  test('toggles layers and identifies a marker', async () => {
    const router = renderAt('/map?world=9001&x0=-288&y0=-96&n=3');
    const shown = await screen.findByTestId('shown');
    expect(shown).toHaveTextContent('terrain,layer:Game,zone:Test_Zone (Game)');
    expect(screen.getByText('Not shown: 1 Actor file missing · scenery in 3 chunks needs the game install')).toBeInTheDocument();
    // without an install there is no minimap backdrop to show
    expect(screen.getByRole('checkbox', { name: 'Minimap backdrop' })).toBeDisabled();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Props' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Test_Zone (Game)' }));
    expect(shown).toHaveTextContent('terrain,layer:Game,layer:Props');

    fireEvent.change(screen.getByRole('textbox', { name: 'Highlight markers' }), { target: { value: 'Cairn' } });
    expect(screen.getByTestId('query')).toHaveTextContent('cairn');

    fireEvent.click(screen.getByRole('button', { name: 'pick marker' }));
    expect(await screen.findByText('Test_Cairn')).toBeInTheDocument();
    expect(screen.getByText('Test_Tile_A (Game) › Test_Prefab')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open actor' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/entity/test-build/9050'));
  });

  test('the 2D/3D switch keeps the area and is remembered', async () => {
    const router = renderAt('/map?world=9001&x0=-288&y0=-96&n=3');
    await screen.findByTestId('area-map');
    fireEvent.click(screen.getByRole('tab', { name: '3D' }));
    // no install in this test: 3D says what it needs instead
    expect(await screen.findByText(/3D view needs a Diablo IV install/)).toBeInTheDocument();
    expect(router.state.location.search).toMatchObject({ world: 9001, x0: -288, y0: -96, view: '3d' });
    expect(JSON.parse(localStorage.getItem('hc.map') ?? '{}').lastView).toBe('3d');
    // 3D lists every tag that has something placed, counted by instances
    expect(screen.getByRole('checkbox', { name: 'Props' })).toBeChecked();
    expect(mapApi.mapArea).toHaveBeenCalledTimes(1);
  });

  test('3D with an install: toggles reach the view, clicks fill the identify panel', async () => {
    vi.mocked(mapApi.mapInstalls).mockResolvedValue({
      buildVersion: '9.9.9.1',
      current: { install, choice: 'matched', versionMatch: true },
      detected: [install],
    });
    renderAt('/map?world=9001&x0=-288&y0=-96&n=3&view=3d');
    await screen.findByTestId('area-3d');
    // every layer starts on in 3D, the hidden zone set doesn't
    expect(screen.getByTestId('shown3d').textContent).toBe('terrain,layer:Game,layer:Props,zone:Test_Zone (Game)');
    expect(JSON.parse(screen.getByTestId('extras').textContent!)).toEqual({
      helpers: false,
      greybox: false,
      labels: true,
      quality: 512,
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Editor helpers' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Props' }));
    expect(JSON.parse(screen.getByTestId('extras').textContent!).helpers).toBe(true);
    expect(screen.getByTestId('shown3d').textContent).not.toContain('layer:Props');

    fireEvent.click(screen.getByRole('button', { name: 'pick model' }));
    const panel = screen.getByRole('region', { name: 'Selected' });
    expect(panel).toHaveTextContent('Test_Boulder_01');
    expect(panel).toHaveTextContent('Static scenery');
    expect(screen.getByRole('button', { name: 'Open marker set' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open actor' })).not.toBeInTheDocument();
  });

  test('a pinned place shows in the panel and can be removed', async () => {
    expect(validateMapSearch({ px: '10.25', py: 'x', pz: -3 })).toEqual({ px: 10.3, pz: -3 });
    const router = renderAt('/map?world=9001&x0=-288&y0=-96&n=3&px=-250.5&py=-60&pz=4');
    await screen.findByTestId('area-map');
    expect(screen.getByText(/Pinned at x -250\.5, y -60\.0, z 4\.0/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(router.state.location.search.px).toBeUndefined());
    expect(router.state.location.search).toMatchObject({ world: 9001, x0: -288 });
  });

  test('changing the area size keeps it centred', async () => {
    const router = renderAt('/map?world=9001&x0=-288&y0=-96&n=3');
    await screen.findByTestId('area-map');
    fireEvent.change(screen.getByRole('combobox', { name: 'Area size' }), { target: { value: '5' } });
    await waitFor(() => expect(router.state.location.search).toMatchObject({ x0: -384, y0: -192, n: 5 }));
  });

  test('opens a scene by name', async () => {
    vi.mocked(api.resolveEntity).mockResolvedValue(9100);
    const router = renderAt('/map');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Scene' }), { target: { value: 'Test_Room' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open scene' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ scene: 9100 }));
    expect(api.resolveEntity).toHaveBeenCalledWith('test-build', 'Scene/Test_Room');
    await waitFor(() => expect(mapApi.mapArea).toHaveBeenCalledWith('test-build', { kind: 'scene', scene: 9100 }));
  });

  test('warns when the install is another version', async () => {
    vi.mocked(mapApi.mapInstalls).mockResolvedValue({
      buildVersion: '9.9.9.1',
      current: { install: { ...install, version: '9.9.8.0' }, choice: 'other', versionMatch: false },
      detected: [install],
    });
    renderAt('/map?world=9001');
    expect(await screen.findByText('Install version differs')).toBeInTheDocument();
    expect(screen.getByText(/The install is 9\.9\.8\.0; this build is 9\.9\.9\.1/)).toBeInTheDocument();
  });
});

describe('map settings', () => {
  test('saves the default view and picks an install', async () => {
    vi.mocked(mapApi.mapInstalls).mockResolvedValue({
      buildVersion: '9.9.9.1',
      current: { install, choice: 'matched', versionMatch: true },
      detected: [install, { ...install, path: 'X:\\Games\\Test PTR', version: '9.9.9.0' }],
    });
    vi.mocked(mapApi.mapSetInstall).mockResolvedValue({
      buildVersion: '9.9.9.1',
      current: { install: { ...install, path: 'X:\\Games\\Test PTR', version: '9.9.9.0' }, choice: 'chosen', versionMatch: false },
      detected: [],
    });
    renderAt('/settings');
    expect(await screen.findByText('Matches this build')).toBeInTheDocument();
    expect(screen.getByText('X:\\Games\\Test Install')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: '3D' }));
    expect(JSON.parse(localStorage.getItem('hc.map') ?? '{}').defaultView).toBe('3d');

    fireEvent.click(screen.getByRole('button', { name: 'Use this one' }));
    await waitFor(() => expect(mapApi.mapSetInstall).toHaveBeenCalledWith('test-build', 'X:\\Games\\Test PTR'));
    expect(await screen.findByText('Different version')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Detect automatically' }));
    await waitFor(() => expect(mapApi.mapSetInstall).toHaveBeenCalledWith('test-build', null));
  });
});
