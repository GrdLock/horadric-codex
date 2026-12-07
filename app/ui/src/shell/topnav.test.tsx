// Menu position (Settings → Appearance): the side drawer by default, or a row across the top. The backend is mocked.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { invoke } from '@tauri-apps/api/core';
import { App } from '../App';
import { createAppRouter } from '../router';
import { MAIN_NAV } from '../nav';
import { tourTarget } from '../tour/tour';
import { useFakeLayout } from '../test/fixtures';
import type { UpdateStatus } from '../update/update';
import { NAV_POSITION_KEY } from './navPosition';

vi.mock('../tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../tauri')>()),
  inTauri: () => true,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: vi.fn(),
}));

const upToDate: UpdateStatus = {
  enabled: true,
  current: '0.1.0',
  latest: null,
  newer: false,
  checkedAt: 1_800_000_000,
  error: null,
  installable: false,
  portable: false,
};

const newer: UpdateStatus = {
  ...upToDate,
  latest: { tag: 'v0.2.0', version: '0.2.0', name: 'v0.2.0', prerelease: false, publishedAt: null },
  newer: true,
};

function mockBackend(status: UpdateStatus = upToDate) {
  vi.mocked(invoke).mockImplementation((cmd: string) => {
    switch (cmd) {
      case 'update_check':
        return Promise.resolve(status);
      case 'update_open_release':
      case 'show_window':
      case 'set_window_theme':
        return Promise.resolve(undefined);
      case 'list_builds':
      case 'jobs_running':
        return Promise.resolve([]);
      case 'd4data_job':
      case 'fromgame_job':
        return Promise.resolve(null);
      default:
        return Promise.reject(new Error(`not mocked: ${cmd}`));
    }
  });
}

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} />);
  return router;
}

const topRow = () => screen.queryByRole('navigation', { name: 'Main menu' });
const findRow = () => screen.findByRole('navigation', { name: 'Main menu' });
/** Text shown in the row (not in its hidden measuring copy). */
const shown = (row: HTMLElement, text: string) =>
  within(row)
    .queryAllByText(text)
    .filter((el) => !el.closest('[aria-hidden="true"]'));

useFakeLayout();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('menu position', () => {
  test('the left side is the default', async () => {
    mockBackend();
    renderAt('/settings');
    expect(await screen.findByRole('radio', { name: 'Left side' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Top' })).not.toBeChecked();
    expect(topRow()).toBeNull();
    const drawer = document.querySelector<HTMLElement>('.hc-nav');
    expect(drawer).not.toBeNull();
    // the app's name is in the title bar, not repeated at the top of the drawer
    expect(within(drawer!).queryByText('Horadric Codex')).toBeNull();
  });

  test('a stored value it does not know means the left side', async () => {
    localStorage.setItem(NAV_POSITION_KEY, 'bottom');
    mockBackend();
    renderAt('/settings');
    expect(await screen.findByRole('radio', { name: 'Left side' })).toBeChecked();
    expect(topRow()).toBeNull();
  });

  test('choosing Top stores it and shows the row with every section and Settings, without the drawer', async () => {
    mockBackend();
    renderAt('/settings');
    fireEvent.click(await screen.findByRole('radio', { name: 'Top' }));
    expect(localStorage.getItem(NAV_POSITION_KEY)).toBe('top');
    const row = await findRow();
    for (const { label } of MAIN_NAV) expect(within(row).getByRole('link', { name: label })).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
    // the app's name is in the title bar, not repeated in the row
    expect(shown(row, 'Horadric Codex')).toHaveLength(0);
    expect(document.querySelector('.hc-nav')).toBeNull();

    // and back, at once
    fireEvent.click(screen.getByRole('radio', { name: 'Left side' }));
    await waitFor(() => expect(topRow()).toBeNull());
    expect(document.querySelector('.hc-nav')).not.toBeNull();
  });

  test('a section in the row navigates and is marked current', async () => {
    localStorage.setItem(NAV_POSITION_KEY, 'top');
    mockBackend();
    const router = renderAt('/');
    const row = await findRow();
    expect(within(row).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(within(row).getByRole('link', { name: 'Compare' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/compare'));
    await waitFor(() => expect(within(row).getByRole('link', { name: 'Compare' })).toHaveAttribute('aria-current', 'page'));
    expect(within(row).getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current');
  });

  test('Update available shows in the row when there is one, and opens the release', async () => {
    localStorage.setItem(NAV_POSITION_KEY, 'top');
    mockBackend(newer);
    renderAt('/');
    const row = await findRow();
    const update = await within(row).findByRole('button', { name: /Update available/ });
    fireEvent.click(update);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('update_open_release', expect.anything()));
  });

  test('every section is a tour target in both positions', async () => {
    mockBackend();
    renderAt('/');
    for (const position of ['left', 'top'] as const) {
      if (position === 'top') {
        cleanup();
        localStorage.setItem(NAV_POSITION_KEY, 'top');
        renderAt('/');
        await waitFor(() => expect(topRow()).not.toBeNull());
      }
      await waitFor(() => {
        for (const { path } of MAIN_NAV) {
          expect(document.querySelectorAll(`[data-tour="nav-${path}"]`), `${position} nav-${path}`).toHaveLength(1);
        }
      });
    }
  });

  test('a narrow row shows Settings as an icon, then moves the last sections into More', async () => {
    // the row is 800 px wide (useFakeLayout); give every measured part a width
    const widths: [string, number][] = [
      ['[data-measure="sections"] > *', 100],
      ['[data-measure="more"]', 70],
      ['[data-measure="end-full"]', 110],
      ['[data-measure="end-icons"]', 40],
      ['.hc-topnav-more', 70],
    ];
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const w = widths.find(([sel]) => this.matches(sel))?.[1] ?? (this.closest('.hc-topnav') ? 50 : 0);
      return { x: 0, y: 0, top: 0, left: 0, right: w, bottom: 20, width: w, height: w ? 20 : 0, toJSON: () => ({}) };
    });
    localStorage.setItem(NAV_POSITION_KEY, 'top');
    mockBackend();
    renderAt('/notebooks');
    const row = await findRow();
    // 6 sections × 100 + More 70 + Settings icon 40, with the gaps, fits in 800; 7 sections don't
    const more = await within(row).findByRole('button', { name: /More/ });
    expect(within(row).getByRole('link', { name: 'Settings' })).toBeInTheDocument();
    expect(shown(row, 'Settings')).toHaveLength(0);
    expect(within(row).queryByRole('link', { name: 'Textures' })).toBeNull();
    expect(within(row).queryByRole('link', { name: 'Notebooks' })).toBeNull();
    expect(within(row).getByRole('link', { name: 'Map' })).toBeInTheDocument();
    // the current section is in More, so More is marked; a tour step for it rings More
    expect(more).toHaveAttribute('data-current');
    expect(tourTarget({ target: 'nav-/notebooks' })).toBe(more);
    expect(tourTarget({ target: 'nav-/map' })).toBe(within(row).getByRole('link', { name: 'Map' }));

    fireEvent.click(more);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Textures' }));
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Textures' })).toBeNull());
  });
});
