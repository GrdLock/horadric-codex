// The community touches: the About block, Home's community card, the plain mark beside the menu and the credit
// switch. The backend is mocked; nothing here is game data.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { invoke } from '@tauri-apps/api/core';
import { App } from '../App';
import { createAppRouter } from '../router';
import { useFakeLayout } from '../test/fixtures';
import { COMMUNITY_HEADLINE } from './community';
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

function mockBackend() {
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
