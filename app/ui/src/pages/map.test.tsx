// The Map page and Settings → Map, with the map commands mocked and invented worlds (no game content).
// The canvases are replaced by stubs: jsdom has no 2D canvas, and the drawing maths is tested in view2d.test.ts.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { App } from '../App';
import { createAppRouter } from '../router';
import * as api from '../api';
import * as mapApi from '../map/api';
import type { AreaMap2DProps, WorldMap2DProps } from '../map/Map2D';
import type { Map3DProps } from '../map/Map3D';
import { readyBuild, useFakeLayout } from '../test/fixtures';
import { defaultOn, placeMark, placeTarget, problemText, specOf, validateMapSearch } from './MapPage';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  listBuilds: vi.fn(),
  resolveEntity: vi.fn(),
  pinsList: vi.fn(),
  pinsMatch: vi.fn(),
  pinsSave: vi.fn(),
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
  mapFindPlaces: vi.fn(),
  mapLocatePlace: vi.fn(),
  mapDungeon: vi.fn(),
  mapCoverage: vi.fn(),
}));

vi.mock('../map/Map2D', () => ({
  WorldMap2D: ({ overview, areaSize, onPickArea, place, onPickGlobal, pins }: WorldMap2DProps) => (
    <div data-testid="world-map">
      {overview.name} · {areaSize}
      <span data-testid="pins">{pins ? pins.drawing.marks.map((m) => m.label).join(',') : 'none'}</span>
      <button onClick={() => pins?.onPick(pins.drawing.marks[0])}>pick pin</button>
      <span data-testid="world-place">{place ? `${place.tiles.length} tiles` : 'none'}</span>
      <button onClick={() => onPickArea(-288, -96, areaSize)}>pick area</button>
      <button onClick={() => onPickGlobal?.(overview.markers[0])}>pick global</button>
    </div>
  ),
  AreaMap2D: ({ on, query, onSelect, place, globals, onPickGlobal }: AreaMap2DProps) => (
    <div data-testid="area-map">
      <span data-testid="globals">{globals?.length ?? 'none'}</span>
      <button onClick={() => globals && onPickGlobal?.(globals[0])}>pick global</button>
      <span data-testid="area-place">{place ? `${place.tiles.length} tiles, ${place.points.length} points` : 'none'}</span>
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
  { sno: 9200, name: 'Test_Cellar_World', scenes: 0 },
];

const dungeon: mapApi.DungeonView = {
  world: { sno: 9200, name: 'Test_Cellar_World' },
  layoutType: 2,
  chunkScenes: 0,
  subzone: null,
  interior: [
    {
      scene: { sno: 9201, name: 'Test_Cellar_N_Entrance_01' },
      layerSet: { sno: 9210, name: 'Test_Cellar_N_Entrance_01 (Test_Cellar_World)' },
      layer: 'Test_Cellar_World',
      confidence: 'exact',
      rule: 'layerName',
      evidence: 'The marker set is named after this world.',
      exits: 'N',
    },
    {
      scene: { sno: 9202, name: 'Test_Cellar_S_Arena_01' },
      layerSet: { sno: 9211, name: 'Test_Cellar_S_Arena_01 (Test_Cellar_World)' },
      layer: 'Test_Cellar_World',
      confidence: 'exact',
      rule: 'layerName',
      evidence: 'The marker set is named after this world.',
      exits: 'S',
    },
  ],
  content: [{ set: { sno: 9220, name: 'Test_Cellar_World' }, confidence: 'exact', evidence: 'Named after this world.' }],
  entrances: [
    {
      kind: 'globalMarker',
      index: 42,
      fromWorld: { sno: 9001, name: 'Test_World' },
      set: { sno: 9230, name: 'Test_Zone (Game)' },
      actor: { sno: 9231, name: 'Test_Cellar_Portal' },
      pos: [-150.31, -50.5, 3],
      enable: null,
      visibility: { sno: 9232, name: 'Test_Cellar_Unlocked' },
      gizmo: null,
      evidence: 'Global marker #42 is a portal to this world.',
    },
  ],
};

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
    {
      index: 7,
      p: [-270, -80, 0],
      actor: 9050,
      name: 'Test_Portal',
      data: 'Portal',
      markerSet: 9010,
      setName: 'Test_Zone (Hidden)',
      destWorld: 9002,
      destName: 'Test_World_Cave',
      condition: null,
      conditions: [{ role: 'visible', sno: 9070, name: 'Test_Condition' }],
    },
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

const isle: mapApi.PlaceLocation = {
  place: { sno: 9060, group: 'LevelArea', name: 'Test_Isle_Area', display: '{c_gold}Test Isle{/c}' },
  spots: [
    {
      world: 9001,
      worldName: 'Test_World',
      tiles: [
        [-192, -96],
        [-96, -96],
      ],
      points: [[-150, -50, 0]],
      bounds: [-192, -96, 0, 0],
    },
    { world: 9002, worldName: 'Test_Small_World', tiles: [[0, 0]], points: [], bounds: [0, 0, 96, 96] },
  ],
  standaloneScene: false,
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
  vi.mocked(api.pinsList).mockResolvedValue([]);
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

  test('opens a found place on the tiles around it', () => {
    expect(validateMapSearch({ place: '9060' })).toEqual({ place: 9060 });
    expect(placeTarget(isle)).toMatchObject({ world: 9001, x0: -288, y0: -192, n: 3, place: 9060, scene: undefined });
    expect(placeTarget(isle, 1)).toMatchObject({ world: 9002, x0: -96, y0: -96, n: 3, place: 9060 });
    // wider than the largest area: the whole world, outlined
    const wide = { ...isle, spots: [{ ...isle.spots[0], tiles: [], bounds: [0, 0, 960, 96] as [number, number, number, number] }] };
    expect(placeTarget(wide)).toMatchObject({ world: 9001, x0: undefined, place: 9060 });
    // a world opens whole; a scene no world uses opens on its own
    const world = { place: { sno: 9001, group: 'World', name: 'Test_World', display: null }, spots: [], standaloneScene: false };
    expect(placeTarget({ ...world, spots: [{ ...isle.spots[0], tiles: [], points: [], bounds: [0, 0, 0, 0] }] })).toMatchObject({
      world: 9001,
      place: undefined,
    });
    const room = { place: { sno: 9100, group: 'Scene', name: 'Test_Room', display: null }, spots: [], standaloneScene: true };
    expect(placeTarget(room)).toMatchObject({ scene: 9100, world: undefined, place: undefined });
    expect(placeTarget({ ...isle, spots: [] })).toBeNull();

    expect(placeMark(isle, 9001)).toEqual({ tiles: isle.spots[0].tiles, points: isle.spots[0].points });
    expect(placeMark(isle, 9999)).toBeNull();
    expect(placeMark(undefined, 9001)).toBeNull();
  });

  test('a place only a generated world holds opens that world', () => {
    const lair = { place: { sno: 9240, group: 'Subzone', name: 'Test_Lair', display: null }, spots: [], standaloneScene: false };
    expect(placeTarget({ ...lair, otherWorlds: [{ sno: 9200, name: 'Test_Cellar_World' }] })).toMatchObject({ world: 9200, place: undefined });
    expect(placeTarget(lair)).toBeNull();
    expect(validateMapSearch({ scene: '9201', on: 'layer:Test_Cellar_World', from: '9200' })).toEqual({
      scene: 9201,
      on: 'layer:Test_Cellar_World',
      from: 9200,
    });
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

  test('a global marker shows its details; its link turns its zone set on', async () => {
    const router = renderAt('/map?world=9001');
    fireEvent.click(await screen.findByRole('button', { name: 'pick global' }));
    const card = await screen.findByRole('region', { name: 'Selected global marker' });
    expect(within(card).getByText('Global marker #7')).toBeInTheDocument();
    expect(within(card).getByText('Test_World_Cave')).toBeInTheDocument();
    expect(within(card).getByText('Visible when')).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: 'Open Test_Condition' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/entity/test-build/9070'));

    await router.navigate({ to: '/map', search: { world: 9001 } });
    fireEvent.click(await screen.findByRole('button', { name: 'pick global' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open the tiles around it' }));
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ world: 9001, px: -270, py: -80, on: 'zone:Test_Zone (Hidden)' }),
    );
    // the area opens with the hidden zone set on, and draws the world's global markers in it
    expect(await screen.findByTestId('shown')).toHaveTextContent('zone:Test_Zone (Hidden)');
    expect(await screen.findByTestId('globals')).toHaveTextContent('1');
    fireEvent.click(screen.getByRole('button', { name: 'pick global' }));
    const toggle = await screen.findByRole('switch', { name: 'Its zone set is shown' });
    fireEvent.click(toggle);
    expect(screen.getByTestId('shown')).not.toHaveTextContent('zone:Test_Zone (Hidden)');
  });

  test('your pins: a layer draws in its world; a picked pin shows your columns and the spot', async () => {
    const spot: api.PinSpot = {
      kind: 'stronghold',
      label: 'Stronghold Test Keep',
      world: 9001,
      worldName: 'Test_World',
      p: [-200, -50, 2],
      target: { sno: 9300, group: 'Quest', name: 'CMP_Test_Keep', display: 'Test Keep' },
      links: [{ sno: 9301, group: 'Subzone', name: 'Test_Zone' }],
    };
    vi.mocked(api.pinsList).mockResolvedValue([
      {
        id: 'route-1',
        name: 'Route',
        on: true,
        columns: ['Place', 'Step'],
        keyColumn: 0,
        labelBy: 0,
        pins: [
          { values: ['Test Keep', '1'], spot },
          { values: ['Other World Spot', '2'], spot: { ...spot, world: 9002, worldName: 'Test_Small_World' } },
          { values: ['Nowhere', '3'], spot: null },
        ],
      },
    ]);
    const router = renderAt('/map?world=9001');
    expect(await screen.findByTestId('pins')).toHaveTextContent('Test Keep');
    expect(screen.getByTestId('pins')).not.toHaveTextContent('Other World Spot');
    const section = screen.getByRole('region', { name: 'Your pins' });
    expect(within(section).getByText('Route (1 here)')).toBeInTheDocument();
    expect(within(section).getByText(/Also in Test_Small_World \(1\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'pick pin' }));
    const card = await screen.findByRole('region', { name: 'Your pin' });
    expect(within(card).getByText('Step')).toBeInTheDocument();
    expect(within(card).getByText(/Stronghold Test Keep · Test_World/)).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: 'Show the area' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ world: 9001, px: -200, py: -50 }));
  });

  test('a new pin layer: paste rows, pick a spot for an ambiguous one, save', async () => {
    const at = (x: number): api.PinSpot => ({
      kind: 'place',
      label: 'Level area Test Field',
      world: 9001,
      worldName: 'Test_World',
      p: [x, 0, 0],
      links: [],
    });
    vi.mocked(api.pinsMatch).mockResolvedValue([
      { row: 0, query: 'Test Keep', status: 'matched', candidates: [at(10)] },
      { row: 1, query: 'Test Field', status: 'ambiguous', candidates: [at(20), at(30)] },
      { row: 2, query: 'Nowhere', status: 'unmatched', candidates: [] },
    ]);
    vi.mocked(api.pinsSave).mockImplementation(async (l) => ({ ...l, id: 'new-1' }));
    renderAt('/map?world=9001');
    const section = await screen.findByRole('region', { name: 'Your pins' });
    fireEvent.click(within(section).getByRole('button', { name: 'New' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Rows to pin', hidden: true }), {
      target: { value: 'Place,Note\nTest Keep,start\nTest Field,"two, maybe"\nNowhere,lost' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Next', hidden: true }));
    await waitFor(() => expect(api.pinsMatch).toHaveBeenCalledWith('test-build', ['Test Keep', 'Test Field', 'Nowhere'], 9001));
    expect(await within(dialog).findByText(/1 matched · 1 to pick · 1 without a match · 2 of 3/)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Spot for row 2', hidden: true }), { target: { value: '1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save layer', hidden: true }));
    await waitFor(() => expect(api.pinsSave).toHaveBeenCalled());
    const saved = vi.mocked(api.pinsSave).mock.calls[0][0];
    expect(saved.columns).toEqual(['Place', 'Note']);
    expect(saved.keyColumn).toBe(0);
    expect(saved.pins.map((p) => p.spot?.p[0] ?? null)).toEqual([10, 30, null]);
    expect(saved.pins[1].values).toEqual(['Test Field', 'two, maybe']);
  });

  test('a link can select a global marker in the area', async () => {
    renderAt('/map?world=9001&x0=-288&y0=-96&n=3&gm=7&on=zone:Test_Zone%20(Hidden)');
    const card = await screen.findByRole('region', { name: 'Selected global marker' });
    expect(within(card).getByText('Global marker #7')).toBeInTheDocument();
    expect(within(card).getByRole('switch', { name: 'Its zone set is shown' })).toBeChecked();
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
    vi.mocked(mapApi.mapLocatePlace).mockResolvedValue({
      place: { sno: 9100, group: 'Scene', name: 'Test_Room', display: null },
      spots: [],
      standaloneScene: true,
    });
    const router = renderAt('/map');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Scene' }), { target: { value: 'Test_Room' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open scene' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ scene: 9100 }));
    expect(api.resolveEntity).toHaveBeenCalledWith('test-build', 'Scene/Test_Room');
    await waitFor(() => expect(mapApi.mapArea).toHaveBeenCalledWith('test-build', { kind: 'scene', scene: 9100 }));
  });

  test('the scene box takes a level area SNO and opens it as a place', async () => {
    vi.mocked(api.resolveEntity).mockResolvedValueOnce(null).mockResolvedValueOnce(9060);
    vi.mocked(mapApi.mapLocatePlace).mockResolvedValue(isle);
    const router = renderAt('/map');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Scene' }), { target: { value: '9060' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open scene' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ world: 9001, x0: -288, place: 9060 }));
  });

  test('finds a place by name and opens it with its tiles outlined', async () => {
    vi.mocked(mapApi.mapFindPlaces).mockResolvedValue([isle.place]);
    vi.mocked(mapApi.mapLocatePlace).mockResolvedValue(isle);
    const router = renderAt('/map');
    const box = await screen.findByRole('combobox', { name: 'Find a place' });
    fireEvent.click(box);
    fireEvent.change(box, { target: { value: 'isle' } });
    fireEvent.click(await screen.findByRole('option', { name: /Test Isle/ }));
    expect(mapApi.mapFindPlaces).toHaveBeenCalledWith('test-build', 'isle');
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ world: 9001, x0: -288, y0: -192, n: 3, place: 9060 }),
    );
    expect(await screen.findByTestId('area-place')).toHaveTextContent('2 tiles, 1 points');
    const panel = screen.getByRole('region', { name: 'Found place' });
    expect(panel).toHaveTextContent('Test Isle');
    expect(panel).toHaveTextContent('Area · Test_Isle_Area');
    expect(panel).toHaveTextContent('2 tiles and 1 marker outlined in gold.');

    // the place's other world
    fireEvent.click(screen.getByRole('button', { name: 'Test_Small_World' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ world: 9002, x0: -96, place: 9060 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(router.state.location.search.place).toBeUndefined());
    expect(screen.queryByRole('region', { name: 'Found place' })).not.toBeInTheDocument();
  });

  test('a world view outlines the place too', async () => {
    vi.mocked(mapApi.mapLocatePlace).mockResolvedValue(isle);
    renderAt('/map?world=9001&place=9060');
    expect(await screen.findByTestId('world-place')).toHaveTextContent('2 tiles');
    expect(await screen.findByRole('region', { name: 'Found place' })).toHaveTextContent('2 tiles and 1 marker');
  });

  test('says when a place is on no map', async () => {
    vi.mocked(mapApi.mapLocatePlace).mockResolvedValue({ ...isle, spots: [] });
    const router = renderAt('/map?place=9060');
    expect(await screen.findByText(/“Test Isle” isn’t on any world map in this build/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open file' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/entity/test-build/9060'));
  });

  test('a generated world shows its dungeon: tiles open with their layer on, entrances show the portal', async () => {
    vi.mocked(mapApi.mapDungeon).mockResolvedValue(dungeon);
    const sceneArea = {
      ...area,
      spec: { kind: 'scene' as const, scene: 9201 },
      interior: true,
      tags: [...area.tags, { key: 'layer:Test_Cellar_World', label: 'Tile layer: Test_Cellar_World', on: false, instances: 1, labels: 1 }],
    };
    vi.mocked(mapApi.mapArea).mockResolvedValue(sceneArea);
    const router = renderAt('/map?world=9200');
    expect(await screen.findByText('Interior tiles (2)')).toBeInTheDocument();
    expect(mapApi.mapWorldOverview).not.toHaveBeenCalled();
    expect(screen.getByRole('img', { name: 'Guessed layout' })).toBeInTheDocument();
    expect(screen.getByText('Global marker #42')).toBeInTheDocument();
    expect(screen.getByText(/visible with Test_Cellar_Unlocked/)).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]);
    await waitFor(() => expect(router.state.location.search).toMatchObject({ scene: 9201, from: 9200, on: 'layer:Test_Cellar_World' }));
    expect(await screen.findByTestId('shown')).toHaveTextContent('layer:Test_Cellar_World');
    fireEvent.click(screen.getByRole('button', { name: 'Test_Cellar_World' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ world: 9200 }));

    fireEvent.click(await screen.findByRole('button', { name: 'Show where the portal stands' }));
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ world: 9001, px: -150.3, py: -50.5, pz: 3, n: 3 }),
    );
  });

  test('the landing page counts what the map covers', async () => {
    vi.mocked(mapApi.mapCoverage).mockResolvedValue({
      worlds: [
        { world: { sno: 9001, name: 'Test_World' }, layoutType: 0, chunkScenes: 40, status: 'drawable', interior: 0, best: null, rules: [], content: 0, entrances: 0 },
        { world: { sno: 9200, name: 'Test_Cellar_World' }, layoutType: 2, chunkScenes: 0, status: 'linked', interior: 2, best: 'exact', rules: ['layerName'], content: 1, entrances: 1 },
      ],
      unreachedLayers: [],
      unreachedScenes: 0,
      counts: {},
    });
    renderAt('/map');
    expect(await screen.findByText(/2 worlds: 1 drawn from fixed tiles, 1 linked to dungeon tiles/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Map coverage report' })).toBeInTheDocument();
  });

  test('warns when the install is another version', async () => {
    vi.mocked(mapApi.mapInstalls).mockResolvedValue({
      buildVersion: '9.9.9.1',
      current: { install: { ...install, version: '9.9.8.0' }, choice: 'other', versionMatch: false },
      detected: [install],
    });
    renderAt('/map?world=9001');
    expect(await screen.findByText('Install version differs')).toBeInTheDocument();
    expect(screen.getByText(/The install is 9\.9\.8\.0 and this build is 9\.9\.9\.1\./)).toBeInTheDocument();
  });

  test('says the install can’t be checked when the build has no version', async () => {
    vi.mocked(mapApi.mapInstalls).mockResolvedValue({
      buildVersion: null,
      current: { install: { ...install, version: '9.9.8.0' }, choice: 'other', versionMatch: false },
      detected: [install],
    });
    renderAt('/map?world=9001');
    expect(await screen.findByText('Install version can’t be checked')).toBeInTheDocument();
    expect(screen.getByText(/This build has no version file \(buildVersion\.txt\), so the app can’t tell whether the install \(9\.9\.8\.0\) is the same patch\./)).toBeInTheDocument();
    expect(screen.queryByText('Install version differs')).not.toBeInTheDocument();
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

  test('says the version can’t be checked when the build has none', async () => {
    vi.mocked(mapApi.mapInstalls).mockResolvedValue({
      buildVersion: null,
      current: { install: { ...install, version: '9.9.8.0' }, choice: 'other', versionMatch: false },
      detected: [install],
    });
    renderAt('/settings');
    expect(await screen.findByText("Can't check version")).toBeInTheDocument();
    expect(screen.queryByText('Different version')).not.toBeInTheDocument();
    expect(screen.getByText(/This build has no version file \(buildVersion\.txt\), so the install can’t be checked against it\./)).toBeInTheDocument();
  });
});
