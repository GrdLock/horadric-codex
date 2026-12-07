// Home's layout: two columns when its content area is wide enough and both sides have something to show, otherwise
// today's single column. The backend is mocked; builds, files and groups are invented, not game data.
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { invoke } from '@tauri-apps/api/core';
import { App } from '../../App';
import { createAppRouter } from '../../router';
import { readyBuild } from '../../test/fixtures';
import { homeColumns, TWO_COLUMNS_FROM } from '../HomePage';

vi.mock('../../tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../tauri')>()),
  inTauri: () => true,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: vi.fn(),
}));

const older = { ...readyBuild, id: 'older-build', label: 'Older build', version: '9.9.8.1' };

function mockBackend(builds: unknown[] = [readyBuild, older]) {
  vi.mocked(invoke).mockImplementation((cmd: string) => {
    switch (cmd) {
      case 'update_check':
        return Promise.resolve({ enabled: false, current: '0.1.0', latest: null, newer: false, checkedAt: null, error: null, installable: false, portable: false });
      case 'open_community':
      case 'show_window':
      case 'set_window_theme':
        return Promise.resolve(undefined);
      case 'app_info':
        return Promise.resolve({ appVersion: '0.1.0', coreVersion: '0.1.0', appDataDir: 'C:\\data' });
      case 'list_builds':
        return Promise.resolve(builds);
      case 'group_counts':
        return Promise.resolve([{ group: 'Alpha', files: 3 }]);
      case 'tripwires_check':
        return Promise.resolve({ build: 'Test build', before: null, changed: 0, results: [] });
      case 'jobs_running':
      case 'd4data_clones':
        return Promise.resolve([]);
      case 'd4data_job':
      case 'fromgame_job':
        return Promise.resolve(null);
      default:
        // compare summaries and lead counts stay pending/failed: their sections still show
        return Promise.reject(new Error(`not mocked: ${cmd}`));
    }
  });
}

/** The width Home measures for its content area; every other element reports the usual fake size. */
let homeWidth = 1900;
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute('data-home-columns') ? homeWidth : 800;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 });
});
afterAll(() => {
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
  homeWidth = 1900;
});

const ref = (sno: number, name: string) => ({ build: readyBuild.id, sno, group: 'Item', name, display: null });

function seedLists() {
  localStorage.setItem('hc.pinned', JSON.stringify([ref(1, 'Test_Pinned_01')]));
  localStorage.setItem('hc.recent', JSON.stringify([ref(2, 'Test_Recent_01')]));
}

function renderHome() {
  const router = createAppRouter(createMemoryHistory({ initialEntries: ['/'] }));
  render(<App router={router} />);
}

/** The sections Home shows, in document (focus and reading) order. */
const SECTION_NAMES = {
  leads: () => screen.getByRole('region', { name: 'Leads to follow' }),
  groups: () => screen.getByText(/^Files per group in/),
  pinned: () => screen.getByText('Pinned'),
  changes: () => screen.getByText(/^Changes (in|from)/),
  community: () => screen.getByRole('region', { name: 'Community' }),
};

function startHere() {
  return document.querySelector<HTMLElement>('[data-tour="start-here"]')!;
}

function inOrder(nodes: Node[]) {
  for (let i = 1; i < nodes.length; i++) {
    expect(nodes[i - 1].compareDocumentPosition(nodes[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
}

async function ready() {
  await screen.findByRole('region', { name: 'Community' });
  await screen.findByText(/^Files per group in/);
  await screen.findByRole('region', { name: 'Leads to follow' });
}

describe('when Home uses two columns', () => {
  test('from the threshold, with builds and a right column to fill', () => {
    expect(homeColumns(TWO_COLUMNS_FROM, { builds: 1, rightSections: 1 })).toBe(2);
    expect(homeColumns(TWO_COLUMNS_FROM - 1, { builds: 1, rightSections: 4 })).toBe(1);
    expect(homeColumns(3000, { builds: 0, rightSections: 1 })).toBe(1);
    expect(homeColumns(3000, { builds: 2, rightSections: 0 })).toBe(1);
  });
});

describe('a wide content area', () => {
  test('puts Start here across the top, builds, leads, groups and community on the left, pinned and recent and changes on the right', async () => {
    seedLists();
    mockBackend();
    renderHome();
    await ready();
    const main = document.querySelector<HTMLElement>('[data-home-column="main"]')!;
    const side = document.querySelector<HTMLElement>('[data-home-column="side"]')!;
    expect(main).not.toBeNull();
    expect(side).not.toBeNull();
    for (const el of [SECTION_NAMES.leads(), SECTION_NAMES.groups(), SECTION_NAMES.community()]) {
      expect(main.contains(el)).toBe(true);
    }
    expect(within(main).getAllByText('Test build').length).toBeGreaterThan(0);
    for (const el of [SECTION_NAMES.pinned(), SECTION_NAMES.changes()]) expect(side.contains(el)).toBe(true);
    expect(main.contains(startHere()) || side.contains(startHere())).toBe(false);
    // Start here above both, then the left column, then the right one, each top to bottom
    inOrder([
      screen.getByRole('heading', { name: 'Home' }),
      startHere(),
      within(main).getAllByText('Test build')[0],
      SECTION_NAMES.leads(),
      SECTION_NAMES.groups(),
      SECTION_NAMES.community(),
      SECTION_NAMES.pinned(),
      screen.getByText('Recent'),
      SECTION_NAMES.changes(),
    ]);
  });

  test('keeps the Home tour and help targets', async () => {
    seedLists();
    mockBackend();
    renderHome();
    await ready();
    for (const target of ['start-here', 'leads', 'page-help']) {
      expect(document.querySelector(`[data-tour="${target}"]`), target).not.toBeNull();
    }
    expect(document.querySelector('[data-help="home-add-build"]')).not.toBeNull();
  });

  test('hides and brings back a section in place', async () => {
    seedLists();
    mockBackend();
    renderHome();
    await ready();
    fireEvent.click(within(SECTION_NAMES.community()).getByRole('button', { name: /Hide the community card/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Community' })).toBeNull());
    expect(document.querySelector('[data-home-columns="2"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start here' }));
    const back = await screen.findByRole('region', { name: 'Community' });
    expect(document.querySelector('[data-home-column="main"]')!.contains(back)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Hide Start here' }));
    await waitFor(() => expect(startHere()).toBeNull());
    expect(document.querySelector('[data-home-columns="2"]')).not.toBeNull();
  });

  test('falls back to one column when nothing on the right shows (one build, nothing pinned or recent)', async () => {
    mockBackend([readyBuild]);
    renderHome();
    await ready();
    expect(document.querySelector('[data-home-columns="1"]')).not.toBeNull();
    expect(document.querySelector('[data-home-column]')).toBeNull();
  });

  test('uses two columns for recent files alone', async () => {
    seedLists();
    mockBackend([readyBuild]);
    renderHome();
    await ready();
    expect(document.querySelector('[data-home-columns="2"]')).not.toBeNull();
    expect(document.querySelector('[data-home-column="side"]')!.contains(screen.getByText('Recent'))).toBe(true);
  });

  test('falls back to one column with no builds yet', async () => {
    mockBackend([]);
    renderHome();
    await screen.findAllByText(/No builds indexed yet/);
    expect(document.querySelector('[data-home-columns="1"]')).not.toBeNull();
  });
});

describe('a narrow content area', () => {
  test("keeps today's order in one column", async () => {
    homeWidth = TWO_COLUMNS_FROM - 1;
    seedLists();
    mockBackend();
    renderHome();
    await ready();
    expect(document.querySelector('[data-home-columns="1"]')).not.toBeNull();
    expect(document.querySelector('[data-home-column]')).toBeNull();
    inOrder([
      screen.getByRole('heading', { name: 'Home' }),
      startHere(),
      within(screen.getByRole('main')).getAllByText('Test build')[0],
      SECTION_NAMES.community(),
      SECTION_NAMES.leads(),
      SECTION_NAMES.changes(),
      SECTION_NAMES.pinned(),
      SECTION_NAMES.groups(),
    ]);
    for (const target of ['start-here', 'leads', 'page-help']) {
      expect(document.querySelector(`[data-tour="${target}"]`), target).not.toBeNull();
    }
  });

  test('hides and brings back a section', async () => {
    homeWidth = 1200;
    seedLists();
    mockBackend();
    renderHome();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Hide Start here' }));
    await waitFor(() => expect(startHere()).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Start here' }));
    await waitFor(() => expect(startHere()).not.toBeNull());
  });
});

test('Start here points at the leads on this page', async () => {
  mockBackend([readyBuild]);
  renderHome();
  await ready();
  expect(within(startHere()).getByText(/The leads on this page are a start\./)).toBeInTheDocument();
});
