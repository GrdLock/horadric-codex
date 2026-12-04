// "What's new": the version order, which entries show after an update, the show-once rule and the Settings button.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { invoke } from '@tauri-apps/api/core';
import { App } from '../App';
import { createAppRouter } from '../router';
import { compareVersions, notesSince, notesUpTo, RELEASE_NOTES } from './notes';
import { SEEN_KEY } from './WhatsNew';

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
  isTauri: () => true,
}));

const LATEST = RELEASE_NOTES[0].version;

function mockBackend(appVersion: string) {
  vi.mocked(invoke).mockImplementation((cmd: string) => {
    switch (cmd) {
      case 'app_info':
        return Promise.resolve({ appVersion, coreVersion: appVersion, appDataDir: null });
      case 'update_check':
        return Promise.resolve({ enabled: false, current: appVersion, latest: null, newer: false, checkedAt: null, error: null });
      case 'list_builds':
      case 'enum_table':
        return Promise.resolve([]);
      case 'show_window':
      case 'set_window_theme':
        return Promise.resolve(undefined);
      case 'd4data_job':
      case 'fromgame_job':
        return Promise.resolve(null);
      default:
        return Promise.reject(new Error(`not mocked: ${cmd}`));
    }
  });
}

function renderAt(path: string) {
  return render(<App router={createAppRouter(createMemoryHistory({ initialEntries: [path] }))} />);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

describe('release notes data', () => {
  test('versions sort like semver', () => {
    expect(compareVersions('0.1.0-beta.2', '0.1.0-beta.10')).toBe(-1);
    expect(compareVersions('0.1.0-beta.3', '0.1.0')).toBe(-1);
    expect(compareVersions('0.2.0', '0.1.9')).toBe(1);
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.0.0-alpha', '1.0.0-beta')).toBe(-1);
  });

  test('entries are newest first and unique', () => {
    const versions = RELEASE_NOTES.map((n) => n.version);
    expect(new Set(versions).size).toBe(versions.length);
    for (let i = 1; i < versions.length; i++) expect(compareVersions(versions[i - 1], versions[i])).toBe(1);
  });

  test('after an update only the newer entries show', () => {
    expect(notesSince('0.1.0-beta.2', '0.1.0-beta.3').map((n) => n.version)).toEqual(['0.1.0-beta.3']);
    expect(notesSince('0.0.1', '0.1.0-beta.3').map((n) => n.version)).toEqual(['0.1.0-beta.3', '0.1.0-beta.1']);
    // nothing seen yet: just the running version's entry
    expect(notesSince(null, '0.1.0-beta.3').map((n) => n.version)).toEqual(['0.1.0-beta.3']);
    expect(notesSince(null, '0.1.0-beta.2')).toEqual([]);
    // entries for versions not yet installed stay hidden
    expect(notesUpTo('0.1.0-beta.2').map((n) => n.version)).toEqual(['0.1.0-beta.1']);
  });
});

describe("What's new dialog", () => {
  test('opens once after an update, then not again', async () => {
    mockBackend(LATEST);
    localStorage.setItem(SEEN_KEY, '0.0.1');
    renderAt('/');
    expect(await screen.findByRole('dialog', { name: "What's new" })).toBeInTheDocument();
    expect(screen.getByText(`Version ${LATEST}`)).toBeInTheDocument();
    expect(localStorage.getItem(SEEN_KEY)).toBe(LATEST);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: "What's new" })).not.toBeInTheDocument());

    cleanup();
    renderAt('/');
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('app_info'));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('dialog', { name: "What's new" })).not.toBeInTheDocument();
  });

  test('stays closed when the version has no entry, and remembers it', async () => {
    mockBackend('0.1.0-beta.2');
    renderAt('/');
    await waitFor(() => expect(localStorage.getItem(SEEN_KEY)).toBe('0.1.0-beta.2'));
    expect(screen.queryByRole('dialog', { name: "What's new" })).not.toBeInTheDocument();
  });

  test('Settings → About opens it again', async () => {
    mockBackend(LATEST);
    localStorage.setItem(SEEN_KEY, LATEST);
    renderAt('/settings');
    fireEvent.click(await screen.findByRole('button', { name: "What's new" }));
    const dialog = await screen.findByRole('dialog', { name: "What's new" });
    expect(dialog).toHaveTextContent(`Version ${LATEST}`);
    expect(dialog).toHaveTextContent('this version');
  });
});
