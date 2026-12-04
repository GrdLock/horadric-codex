import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { App } from '../App';
import { createAppRouter } from '../router';
import * as api from '../api';
import * as mapApi from '../map/api';
import * as texApi from '../textures/api';
import { readyBuild, useFakeLayout } from '../test/fixtures';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, listBuilds: vi.fn(), groupCounts: vi.fn() };
});
vi.mock('../map/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../map/api')>();
  return { ...actual, mapInstalls: vi.fn() };
});
vi.mock('../textures/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../textures/api')>();
  return {
    ...actual,
    textureList: vi.fn(),
    textureInfo: vi.fn(),
    textureImage: vi.fn(),
    texcapList: vi.fn(),
    texcapCompare: vi.fn(),
    texcapImage: vi.fn(),
    texcapRegions: vi.fn(),
  };
});

useFakeLayout();

// Invented names and numbers (no game content).
const INSTALL: mapApi.MapInstalls = {
  buildVersion: '9.9.9.1',
  current: {
    install: { path: 'X:\\Games\\Test', version: '9.9.9.1', buildKey: 'abc', product: 'test', branch: null, error: null },
    choice: 'matched',
    versionMatch: true,
  },
  detected: [],
};

const ATLAS: texApi.TextureInfo = {
  sno: 9005,
  name: 'Test_Icons',
  format: 46,
  codec: 'Bc1',
  width: 64,
  height: 32,
  depth: 1,
  faces: 1,
  mips: [
    { level: 0, width: 64, height: 32, offset: 0, size: 1024, low: false },
    { level: 1, width: 32, height: 16, offset: 0, size: 512, low: true },
  ],
  frames: [
    { index: 0, handle: 0, uv: [0, 0, 0.5, 1], trim: [0, 0, 1, 1], usedBy: 0 },
    { index: 1, handle: 7777, uv: [0.5, 0, 1, 1], trim: [0, 0, 1, 1], usedBy: 3 },
  ],
  avg: [0.5, 0.25, 0.1, 1],
  payloadSno: 9005,
  stored: { payload: true, paylow: false },
};

function image(problem: mapApi.LoadedTexture['problem']): mapApi.LoadedTexture {
  return {
    sno: 9005,
    name: 'Test_Icons',
    format: 46,
    width: problem ? 0 : 64,
    height: problem ? 0 : 32,
    level: 0,
    avg: [0.5, 0.25, 0.1],
    avgError: problem ? null : 0.004,
    rgba: problem ? null : new Uint8Array(64 * 32 * 4),
    problem,
  };
}

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} />);
  return router;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listBuilds).mockResolvedValue([readyBuild]);
  vi.mocked(api.groupCounts).mockResolvedValue([]);
  vi.mocked(mapApi.mapInstalls).mockResolvedValue(INSTALL);
  vi.mocked(texApi.textureList).mockResolvedValue({
    total: 2,
    offset: 0,
    rows: [
      { sno: 9005, name: 'Test_Icons', frames: 2 },
      { sno: 9010, name: 'Test_Ground', frames: 0 },
    ],
  });
  vi.mocked(texApi.textureInfo).mockResolvedValue(ATLAS);
  vi.mocked(texApi.textureImage).mockResolvedValue(image(null));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('textures page', () => {
  test('lists textures, opens one at its first stored mip and shows its frames', async () => {
    const router = renderAt('/textures');
    fireEvent.click(await screen.findByText('Test_Icons'));
    expect(router.state.location.search).toMatchObject({ build: 'test-build', sno: 9005 });
    expect(await screen.findByLabelText('Test_Icons, 64 by 32 pixels')).toBeInTheDocument();
    // mip 1 is in paylow, which the install doesn't have; mip 0 is shown
    expect(texApi.textureImage).toHaveBeenCalledWith('test-build', 9005, 0);
    expect(screen.getByText('46 · Bc1')).toBeInTheDocument();
    expect(screen.getByText(/decoded image matches/)).toBeInTheDocument();
    expect(screen.getByText('Frames (2)')).toBeInTheDocument();
    expect(screen.getByText(/paylow/)).toBeInTheDocument();

    // picking a frame from the list keeps it in the URL and shows what names it
    fireEvent.click(screen.getByText('#1'));
    expect(router.state.location.search).toMatchObject({ frame: 1 });
    expect(await screen.findByText('named by 3 files')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Find files using it'));
    expect(router.state.location.pathname).toBe('/search');
    expect(router.state.location.search).toEqual({ q: '7777' });
  });

  test('says when the pixels are encrypted, and never shows them', async () => {
    vi.mocked(texApi.textureImage).mockResolvedValue(image({ kind: 'encrypted', detail: 'encrypted with key 0011AABB' }));
    renderAt('/textures?sno=9005');
    expect(await screen.findByText('Encrypted')).toBeInTheDocument();
    expect(screen.getByText(/encrypted with key 0011AABB/)).toBeInTheDocument();
    expect(screen.getByText(/never decrypts/)).toBeInTheDocument();
  });

  test('explains that pixels need an install, and still lists the mips and frames', async () => {
    vi.mocked(mapApi.mapInstalls).mockResolvedValue({ ...INSTALL, current: null });
    vi.mocked(texApi.textureInfo).mockResolvedValue({ ...ATLAS, stored: null });
    const router = renderAt('/textures?sno=9005');
    expect(await screen.findByText(/Pixels are read from a Diablo IV install/)).toBeInTheDocument();
    expect(texApi.textureImage).not.toHaveBeenCalled();
    expect(screen.getByText('Frames (2)')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Choose an install'));
    expect(router.state.location.pathname).toBe('/settings');
  });

  test('names a format that has no decoder yet', async () => {
    vi.mocked(texApi.textureInfo).mockResolvedValue({ ...ATLAS, format: 45, codec: null, frames: [] });
    renderAt('/textures?sno=9005');
    expect(await screen.findByText("Format 45 isn't identified yet")).toBeInTheDocument();
    expect(texApi.textureImage).not.toHaveBeenCalled();
  });
});

function capture(id: string, version: string, created: number): texApi.CaptureInfo {
  return {
    id,
    label: `Test ${version}`,
    buildId: 'test-build',
    buildLabel: 'Test build',
    version,
    buildKey: 'abc',
    install: 'X:\\Games\\Test',
    created,
    textures: 120,
    contentKeyed: 120,
    kept: 4,
    keptBytes: 4096,
    keptFailed: 0,
    maxSide: 256,
    patterns: ['test_*'],
    elapsedMs: 10,
    format: 1,
  };
}

describe('texture symbol tools and captures', () => {
  test('turning the view swaps its sides and hides frames; Symbols opens the glyph map panel', async () => {
    renderAt('/textures?sno=9005');
    expect(await screen.findByLabelText('Test_Icons, 64 by 32 pixels')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Frames' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Turn a quarter clockwise' }));
    expect(await screen.findByLabelText('Test_Icons, 32 by 64 pixels')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Frames' })).not.toBeInTheDocument();
    expect(screen.getByText('90°')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(await screen.findByLabelText('Test_Icons, 64 by 32 pixels')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Symbols' }));
    const panel = await screen.findByRole('region', { name: 'Glyph map' });
    expect(panel).toHaveTextContent('Drag over one symbol');
    expect(screen.getByRole('button', { name: 'Read this texture' })).toBeDisabled();
  });

  test('compares two captures and lists what changed', async () => {
    const a = capture('cap-a', '9.9.9.1', 1_700_000_000);
    const b = capture('cap-b', '9.9.9.2', 1_700_100_000);
    vi.mocked(texApi.texcapList).mockResolvedValue([a, b]);
    vi.mocked(texApi.texcapCompare).mockResolvedValue({
      a,
      b,
      counts: { same: 110, changed: 2, recoded: 0, added: 1, removed: 0 },
      keptChanged: 1,
      rows: [
        { sno: 9101, name: 'test_map_a', status: 'changed', parts: 'both', kept: true },
        { sno: 9102, name: 'test_map_b', status: 'changed', parts: 'paylow', kept: false },
        { sno: 9103, name: 'test_new', status: 'added', parts: '', kept: false },
      ],
      total: 3,
      elapsedMs: 5,
    });
    renderAt('/textures?mode=captures');
    expect(await screen.findByText(/2 changed · 1 added · 0 removed · 110 the same/)).toBeInTheDocument();
    expect(texApi.texcapCompare).toHaveBeenCalledWith('cap-a', 'cap-b', { status: null, name: '', keptOnly: false }, 0, 200);
    expect(screen.getByText('test_map_a')).toBeInTheDocument();
    expect(screen.getByText('test_new')).toBeInTheDocument();
    expect(screen.getAllByText('click to compare')).toHaveLength(1);
  });
});

describe('texture helpers', () => {
  test('pick a stored mip, cut frames and split channels', () => {
    expect(texApi.defaultLevel(ATLAS)).toBe(0);
    expect(texApi.defaultLevel({ ...ATLAS, width: 4096, height: 4096, mips: [
      { level: 0, width: 4096, height: 4096, offset: 0, size: 1, low: false },
      { level: 1, width: 2048, height: 2048, offset: 0, size: 1, low: true },
      { level: 2, width: 1024, height: 1024, offset: 1, size: 1, low: true },
    ], stored: { payload: true, paylow: true } })).toBe(1);
    expect(texApi.frameRect([0.5, 0, 1, 1], 64, 32)).toEqual([32, 0, 32, 32]);
    expect(texApi.frameRect([1, 1, 1, 1], 64, 32)).toEqual([63, 31, 1, 1]);
    const px = new Uint8Array([10, 20, 30, 40]);
    expect([...texApi.viewChannels(px, 'rgba')]).toEqual([10, 20, 30, 40]);
    expect([...texApi.viewChannels(px, 'rgb')]).toEqual([10, 20, 30, 255]);
    expect([...texApi.viewChannels(px, 'g')]).toEqual([20, 20, 20, 255]);
    expect([...texApi.viewChannels(px, 'a')]).toEqual([40, 40, 40, 255]);
  });
});
