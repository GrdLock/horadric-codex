// The daily d4data new-commit check: Home's notice, the Shell's toast and Settings → Updates, with a mocked backend
// and invented folders and versions (no git, no network).
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { invoke } from '@tauri-apps/api/core';
import { App } from '../App';
import { createAppRouter } from '../router';
import type { CloneStatus } from './api';
import type { D4dataCheck } from './check';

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

const copy: CloneStatus = {
  folder: 'X:\\data\\d4data',
  exists: true,
  isRepo: true,
  isD4data: true,
  madeByApp: true,
  remote: 'https://example.invalid/d4data.git',
  head: null,
  version: '9.9.9.1',
  localEdits: null,
  jsonFolder: 'X:\\data\\d4data\\json',
};

const behind: D4dataCheck = {
  enabled: true,
  checkedAt: 1_800_000_000,
  latest: 'abc1234',
  clones: 1,
  behind: [copy],
  fresh: true,
  error: null,
};

function mockBackend(check: D4dataCheck) {
  vi.mocked(invoke).mockImplementation((cmd: string, args?: unknown) => {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case 'd4data_check':
        return Promise.resolve(a.force ? { ...check, fresh: true } : check);
      case 'd4data_check_set_enabled':
        check = { ...check, enabled: a.enabled as boolean, fresh: false };
        return Promise.resolve(undefined);
      case 'd4data_git':
        return Promise.resolve({ path: 'X:\\git\\git.exe', version: '2.0' });
      case 'd4data_status':
        return Promise.resolve({ ...copy, localEdits: 0 });
      case 'd4data_job':
      case 'fromgame_job':
      case 'show_window':
      case 'set_window_theme':
        return Promise.resolve(null);
      case 'list_builds':
      case 'jobs_running':
      case 'd4data_clones':
        return Promise.resolve([]);
      case 'update_check':
        return Promise.resolve({
          enabled: true,
          current: '0.1.0',
          latest: null,
          newer: false,
          checkedAt: null,
          error: null,
          installable: false,
          portable: false,
        });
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

describe('d4data new-commit check', () => {
  test('a copy behind gets a toast and a Home notice whose Update… opens the confirming dialog', async () => {
    mockBackend(behind);
    renderAt('/');
    expect(await screen.findByText('d4data has a new commit')).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith('d4data_check', { force: false });
    expect(await screen.findByText(/d4data has a new commit: d4data 9\.9\.9\.1 in X:\\data\\d4data is behind/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Update…' }));
    expect(await screen.findByRole('dialog', { name: 'Update d4data' })).toBeInTheDocument();
    // nothing is updated until the dialog's own button is pressed
    expect(invoke).not.toHaveBeenCalledWith('d4data_update', expect.anything());
  });

  test('an answer from the last check shows the notice but no toast; up to date shows neither', async () => {
    mockBackend({ ...behind, fresh: false });
    renderAt('/');
    expect(await screen.findByText(/is behind/)).toBeInTheDocument();
    expect(screen.queryByText('d4data has a new commit')).not.toBeInTheDocument();
    cleanup();

    mockBackend({ ...behind, behind: [] });
    renderAt('/');
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('d4data_check', { force: false }));
    expect(screen.queryByText(/has a new commit/)).not.toBeInTheDocument();
  });

  test('Settings → Updates turns the check off and checks on demand', async () => {
    mockBackend({ ...behind, behind: [], fresh: false });
    renderAt('/settings');
    expect(await screen.findByText('Your d4data copy is on the latest commit (abc1234).')).toBeInTheDocument();
    const toggle = screen.getByRole('switch', { name: 'Check d4data for a new commit once a day' });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('d4data_check_set_enabled', { enabled: false }));
    await waitFor(() => expect(toggle).not.toBeChecked());
    fireEvent.click(screen.getByRole('button', { name: 'Check d4data now' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('d4data_check', { force: true }));
  });

  test('says when there is no copy made by the app to check', async () => {
    mockBackend({ ...behind, clones: 0, behind: [], latest: null, checkedAt: null, fresh: false });
    renderAt('/settings');
    expect(await screen.findByText('No d4data copy made by the app yet.')).toBeInTheDocument();
  });
});
