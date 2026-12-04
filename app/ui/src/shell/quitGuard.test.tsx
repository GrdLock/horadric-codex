// Closing while a job runs: the dialog lists the jobs by build name and Stop and quit asks the backend to quit.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { invoke } from '@tauri-apps/api/core';
import { App } from '../App';
import { createAppRouter } from '../router';

type Handler = (e: { payload: unknown }) => void;
const handlers = new Map<string, Handler>();

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((name: string, handler: Handler) => {
    handlers.set(name, handler);
    return Promise.resolve(() => undefined);
  }),
}));

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: vi.fn(),
  isTauri: () => true,
}));

const BUILD = {
  id: 'syn-1',
  label: 'Synthetic one',
  folder: 'X:\syn',
  root: 'X:\syn\json',
  version: null,
  state: 'ready',
  files: 1,
  bytes: 1,
  indexBytes: 1,
  indexedAt: 1,
  indexMs: 1,
  partial: false,
  encrypted: 0,
  folderMissing: false,
  snapshot: null,
  running: true,
  progress: null,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  handlers.clear();
  localStorage.clear();
});

describe('quit guard', () => {
  test('lists the running jobs and quits on request', async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      switch (cmd) {
        case 'list_builds':
          return Promise.resolve([BUILD]);
        case 'update_check':
          return Promise.resolve({ enabled: false, current: '0.0.1', latest: null, newer: false, checkedAt: null, error: null });
        case 'quit_app':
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
    render(<App router={createAppRouter(createMemoryHistory({ initialEntries: ['/settings'] }))} />);
    await waitFor(() => expect(handlers.has('close-requested')).toBe(true));
    handlers.get('close-requested')!({ payload: [{ kind: 'index', what: 'syn-1' }] });
    const dialog = await screen.findByRole('dialog', { name: 'Stop it and quit?' });
    expect(dialog).toHaveTextContent('Indexing Synthetic one');
    // `hidden`: when focus hasn't reached the dialog yet, tabster's timer can mark it aria-hidden in jsdom (seen when
    // every test file runs at once); a browser moves focus in first
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop and quit', hidden: true }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('quit_app'));
  });
});
