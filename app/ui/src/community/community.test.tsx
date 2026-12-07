// The community touches: the About block, Home's community card, the plain mark beside the menu and the credit
// switch. The backend is mocked; nothing here is game data.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { invoke } from '@tauri-apps/api/core';
import { App } from '../App';
import { createAppRouter } from '../router';
import { readyBuild, useFakeLayout } from '../test/fixtures';
import { COMMUNITY_HEADLINE, COMMUNITY_NAME, COMMUNITY_SHORT, COMMUNITY_SUBLINE } from './community';
import { parseArt, MARK } from './mark';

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

function mockBackend(builds: unknown[] = []) {
  vi.mocked(invoke).mockImplementation((cmd: string) => {
    switch (cmd) {
      case 'update_check':
        return Promise.resolve({
          enabled: true,
          current: '0.1.0',
          latest: null,
          newer: false,
          checkedAt: 1_800_000_000,
          error: null,
          installable: false,
          portable: false,
        });
      case 'open_community':
      case 'show_window':
      case 'set_window_theme':
        return Promise.resolve(undefined);
      case 'app_info':
        return Promise.resolve({ appVersion: '0.1.0', coreVersion: '0.1.0', appDataDir: 'C:\\data' });
      case 'list_builds':
        return Promise.resolve(builds);
      case 'jobs_running':
      case 'd4data_clones':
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

useFakeLayout();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('the mark', () => {
  test('is read from its file: a view box and filled paths, the comment and metadata skipped', () => {
    expect(MARK.viewBox).toHaveLength(4);
    expect(MARK.paths.length).toBeGreaterThan(0);
    const art = parseArt(
      '<!-- note --><svg xmlns="http://www.w3.org/2000/svg" viewBox="1 2 30 40"><path d="M0 0H1"/><path fill-rule="evenodd" d="M2 2H3"/><metadata>x</metadata></svg>',
    );
    expect(art).toEqual({ viewBox: [1, 2, 30, 40], paths: [{ d: 'M0 0H1' }, { d: 'M2 2H3', fillRule: 'evenodd' }] });
  });
});

describe('Settings → About', () => {
  test('shows the mark, the headline and the Discord link', async () => {
    mockBackend();
    renderAt('/settings');
    const block = await screen.findByLabelText('Community');
    expect(within(block).getByText(COMMUNITY_HEADLINE)).toBeInTheDocument();
    expect(block.querySelector('[data-community-mark]')).not.toBeNull();
    fireEvent.click(within(block).getByText('Join on Discord'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('open_community'));
  });
});

describe('Home: the community card', () => {
  test('shows between the builds and the leads, hides with × and comes back with Start here', async () => {
    mockBackend([readyBuild]);
    renderAt('/');
    const card = await screen.findByRole('region', { name: 'Community' });
    expect(within(card).getByText(COMMUNITY_HEADLINE)).toBeInTheDocument();
    expect(within(card).getByText(COMMUNITY_SUBLINE)).toBeInTheDocument();
    const readOnly = screen.getByText(/Read-only: your JSON folders/);
    expect(readOnly.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { name: /Hide the community card/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Community' })).toBeNull());
    expect(localStorage.getItem('hc.community')).toBe('hidden');

    fireEvent.click(screen.getByRole('button', { name: 'Start here' }));
    expect(await screen.findByRole('region', { name: 'Community' })).toBeInTheDocument();
    expect(localStorage.getItem('hc.community')).toBeNull();
  });

  test('Join the Discord opens the invite; Share a finding goes to Notebooks', async () => {
    mockBackend([readyBuild]);
    const router = renderAt('/');
    const card = await screen.findByRole('region', { name: 'Community' });
    fireEvent.click(within(card).getByRole('button', { name: 'Join the Discord' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('open_community'));
    fireEvent.click(within(card).getByRole('button', { name: 'Share a finding' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/notebooks'));
  });

  test('is not shown before any build is indexed (like Start here)', async () => {
    mockBackend([]);
    renderAt('/');
    await screen.findAllByText(/No builds indexed yet/);
    expect(screen.queryByRole('region', { name: 'Community' })).toBeNull();
  });
});

describe('Settings → Sharing', () => {
  test('the credit switch is on by default and turns the credit off', async () => {
    mockBackend();
    renderAt('/settings');
    const toggle = await screen.findByRole('switch', { name: 'Add a credit line to posts and exported images' });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(localStorage.getItem('hc.shareCredit')).toBe('off');
  });
});

describe('the plain mark beside the menu', () => {
  const drawerMark = () => document.querySelector('.hc-nav [data-community-mark]');
  const rowMark = () => screen.queryByRole('img', { name: COMMUNITY_NAME });

  test.each(['light', 'dark', 'system'])('heads the side menu in %s, with the short name', async (theme) => {
    localStorage.setItem('hc.themeMode', theme);
    mockBackend();
    renderAt('/settings');
    await screen.findByRole('radio', { name: 'Top' });
    expect(drawerMark()).not.toBeNull();
    expect(within(document.querySelector<HTMLElement>('.hc-nav')!).getByText(COMMUNITY_SHORT)).toBeInTheDocument();
  });

  test('sits at the left end of the top row in Dark, named by its tooltip', async () => {
    localStorage.setItem('hc.themeMode', 'dark');
    localStorage.setItem('hc.navPosition', 'top');
    mockBackend();
    renderAt('/');
    await screen.findByRole('navigation', { name: 'Main menu' });
    expect(rowMark()).not.toBeNull();
  });

  test('is not shown in Grimoire, in either position', async () => {
    localStorage.setItem('hc.themeMode', 'grimoire');
    mockBackend();
    renderAt('/settings');
    await screen.findByRole('radio', { name: 'Top' });
    expect(drawerMark()).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Top' }));
    await screen.findByRole('navigation', { name: 'Main menu' });
    expect(rowMark()).toBeNull();
    expect(document.querySelector('[data-measure="mark"]')).toBeNull();
  });
});
