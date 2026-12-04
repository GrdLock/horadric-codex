// The new-version check: the nav entry above Settings and Settings → Updates, with a mocked backend.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { invoke } from '@tauri-apps/api/core';
import { App } from '../App';
import { createAppRouter } from '../router';
import type { UpdateStatus } from './update';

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

const newer: UpdateStatus = {
  enabled: true,
  current: '0.1.0',
  latest: { tag: 'v0.2.0', version: '0.2.0', name: 'v0.2.0', prerelease: false, publishedAt: null },
  newer: true,
  checkedAt: 1_800_000_000,
  error: null,
  installable: false,
  portable: false,
};

const installable: UpdateStatus = {
  ...newer,
  latest: {
    ...newer.latest!,
    installer: { name: 'Horadric Codex_0.2.0_x64-setup.exe', size: 12_000_000 },
    signature: { name: 'Horadric Codex_0.2.0_x64-setup.exe.sig', size: 400 },
  },
  installable: true,
};

function mockBackend(status: UpdateStatus) {
  vi.mocked(invoke).mockImplementation((cmd: string, args?: unknown) => {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case 'update_check':
        return Promise.resolve(status);
      case 'update_set_enabled':
        return Promise.resolve({ ...status, enabled: a.enabled as boolean });
      case 'update_open_release':
      case 'open_community':
      case 'show_window':
      case 'set_window_theme':
        return Promise.resolve(undefined);
      case 'list_builds':
      case 'jobs_running':
        return Promise.resolve([]);
      case 'update_download':
        return Promise.resolve('X:/app/updates/0.2.0/setup.exe');
      case 'update_install':
        return Promise.resolve(undefined);
      default:
        return Promise.reject(new Error(`not mocked: ${cmd}`));
    }
  });
}

function renderAt(path: string) {
  render(<App router={createAppRouter(createMemoryHistory({ initialEntries: [path] }))} />);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

describe('update check', () => {
  test('a newer release shows Update available above Settings, which opens its page', async () => {
    mockBackend(newer);
    renderAt('/settings');
    const entry = await screen.findByText('Update available');
    fireEvent.click(entry);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('update_open_release', { tag: 'v0.2.0' }));
    expect(invoke).toHaveBeenCalledWith('update_check', { force: false });
    // Settings says the same and can turn the check off
    expect(screen.getByText('Open the release page')).toBeInTheDocument();
    const toggle = screen.getByRole('switch', { name: 'Check GitHub for new versions once a day' });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('update_set_enabled', { enabled: false }));
    await waitFor(() => expect(toggle).not.toBeChecked());
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('update_check', { force: true }));
  });

  test('an installable update downloads, then installs, only when asked', async () => {
    mockBackend(installable);
    renderAt('/settings');
    fireEvent.click(await screen.findByText('Update available'));
    const dialog = await screen.findByRole('dialog', { name: 'Update to 0.2.0' });
    expect(dialog).toHaveTextContent('12.0 MB');
    expect(invoke).not.toHaveBeenCalledWith('update_download');
    // `hidden` inside the dialog: tabster can mark a dialog aria-hidden in jsdom before focus reaches it (see quitGuard.test)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Download', hidden: true }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('update_download'));
    const install = await within(dialog).findByRole('button', { name: 'Install and restart', hidden: true });
    expect(invoke).not.toHaveBeenCalledWith('update_install');
    fireEvent.click(install);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('update_install'));
    expect(invoke).not.toHaveBeenCalledWith('update_open_release', expect.anything());
    // Settings offers the same
    expect(screen.getByText('Download and install')).toBeInTheDocument();
  });

  test('no entry when the app is up to date', async () => {
    mockBackend({ ...newer, newer: false, current: '0.2.0' });
    renderAt('/settings');
    expect(await screen.findByText('You have the latest version (0.2.0).')).toBeInTheDocument();
    expect(screen.queryByText('Update available')).not.toBeInTheDocument();
  });

  test('About thanks the community and opens its invite', async () => {
    mockBackend({ ...newer, newer: false, current: '0.2.0' });
    renderAt('/settings');
    fireEvent.click(await screen.findByText('Join on Discord'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('open_community'));
  });
});
