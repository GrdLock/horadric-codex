// The Get / Update d4data dialog with invented folders and versions (no game content, no git, no network).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as appApi from '../api';
import { readyBuild } from '../test/fixtures';
import type { BuildRow } from '../api';
import * as api from './api';
import { D4dataDialog, type D4dataMode } from './D4dataDialog';

let builds: BuildRow[] = [];

vi.mock('../builds', () => ({
  useBuilds: () => ({ builds, refresh: vi.fn() }),
}));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  pickFolder: vi.fn(),
  startSnapshot: vi.fn(),
  reindexBuild: vi.fn(),
}));

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ...actual,
    d4dataGit: vi.fn(),
    d4dataStatus: vi.fn(),
    d4dataTarget: vi.fn(),
    d4dataJob: vi.fn(),
    d4dataClone: vi.fn(),
    d4dataUpdate: vi.fn(),
    d4dataCancel: vi.fn(),
    onD4dataEvent: vi.fn(),
  };
});

const GIB = 1024 ** 3;
let emit: (e: api.D4dataEvent) => void = () => undefined;

function status(over: Partial<api.CloneStatus> = {}): api.CloneStatus {
  return {
    folder: 'X:\\data\\d4data',
    exists: true,
    isRepo: true,
    isD4data: true,
    madeByApp: true,
    remote: 'https://example.invalid/d4data.git',
    head: { hash: 'abc1234', date: '2026-01-02T03:04:05Z', subject: 'Rebuilt JSON 9.9.9.1' },
    version: '9.9.9.1',
    localEdits: 0,
    jsonFolder: 'X:\\data\\d4data\\json',
    ...over,
  };
}

function renderDialog(mode: D4dataMode, onAddBuild = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <FluentProvider theme={webLightTheme}>
      <QueryClientProvider client={client}>
        <D4dataDialog open mode={mode} onOpenChange={vi.fn()} onAddBuild={onAddBuild} />
      </QueryClientProvider>
    </FluentProvider>,
  );
  return onAddBuild;
}

beforeEach(() => {
  builds = [];
  vi.mocked(api.d4dataGit).mockResolvedValue({ path: 'C:\\Git\\cmd\\git.exe', version: 'git version 2.99.0' });
  vi.mocked(api.d4dataJob).mockResolvedValue(null);
  vi.mocked(api.onD4dataEvent).mockImplementation(async (handler) => {
    emit = handler;
    return () => undefined;
  });
  vi.mocked(api.d4dataClone).mockResolvedValue('X:\\data\\d4data');
  vi.mocked(api.d4dataUpdate).mockResolvedValue();
  vi.mocked(appApi.startSnapshot).mockResolvedValue();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('get d4data', () => {
  test('asks for a folder, confirms the target, follows progress and offers to add the build', async () => {
    vi.mocked(appApi.pickFolder).mockResolvedValue('X:\\data');
    vi.mocked(api.d4dataTarget).mockResolvedValue({ folder: 'X:\\data\\d4data', freeBytes: 100 * GIB, neededBytes: 24 * GIB });
    const onAddBuild = renderDialog({ kind: 'get' });

    expect(await screen.findByText('Found git version 2.99.0.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Choose a folder…' }));
    expect(await screen.findByText('X:\\data\\d4data')).toBeInTheDocument();
    expect(api.d4dataTarget).toHaveBeenCalledWith('X:\\data');
    expect(api.d4dataClone).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Download d4data' }));
    await waitFor(() => expect(api.d4dataClone).toHaveBeenCalledWith('X:\\data\\d4data'));
    expect(await screen.findByText('Getting d4data')).toBeInTheDocument();

    emit({
      type: 'progress',
      kind: 'clone',
      folder: 'X:\\data\\d4data',
      progress: { phase: 'Receiving objects', percent: 45, done: 45, total: 100, received: '1.20 GiB', rate: '10.00 MiB/s' },
    });
    expect(await screen.findByText('Receiving objects 45% · 1.20 GiB · 10.00 MiB/s')).toBeInTheDocument();

    emit({ type: 'done', kind: 'clone', folder: 'X:\\data\\d4data', outcome: { status: status(), upToDate: false, before: null } });
    expect(await screen.findByText('d4data is ready')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add as a build…' }));
    expect(onAddBuild).toHaveBeenCalledWith('X:\\data\\d4data\\json');
  });

  test('explains a missing Git and a drive that is too full', async () => {
    vi.mocked(api.d4dataGit).mockResolvedValue(null);
    renderDialog({ kind: 'get' });
    expect(await screen.findByText(/Git for Windows isn’t installed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose a folder…' })).toBeDisabled();
    cleanup();

    vi.mocked(api.d4dataGit).mockResolvedValue({ path: 'git.exe', version: 'git version 2.99.0' });
    vi.mocked(appApi.pickFolder).mockResolvedValue('Y:\\small');
    vi.mocked(api.d4dataTarget).mockResolvedValue({ folder: 'Y:\\small', freeBytes: 2 * GIB, neededBytes: 24 * GIB });
    renderDialog({ kind: 'get' });
    await screen.findByText('Found git version 2.99.0.');
    fireEvent.click(screen.getByRole('button', { name: 'Choose a folder…' }));
    expect(await screen.findByText(/Not enough free space/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download d4data' })).toBeDisabled();
  });

  test('a stopped download says the partial copy was removed', async () => {
    renderDialog({ kind: 'get' });
    await screen.findByText('Found git version 2.99.0.');
    emit({ type: 'failed', kind: 'clone', folder: 'X:\\data\\d4data', message: 'cancelled', cancelled: true });
    expect(await screen.findByText('Stopped. The partial download was removed.')).toBeInTheDocument();
  });
});

describe('update d4data', () => {
  test('offers a snapshot for builds read from the clone, then updates', async () => {
    builds = [{ ...readyBuild, root: 'X:\\data\\d4data\\json' }];
    vi.mocked(api.d4dataStatus).mockResolvedValue(status());
    renderDialog({ kind: 'update', folder: 'X:\\data\\d4data' });

    expect(await screen.findByText(/holds 9\.9\.9\.1, commit abc1234 from 2026-01-02/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep a snapshot' }));
    await waitFor(() => expect(appApi.startSnapshot).toHaveBeenCalledWith('test-build'));

    fireEvent.click(screen.getByRole('button', { name: 'Update d4data' }));
    await waitFor(() => expect(api.d4dataUpdate).toHaveBeenCalledWith('X:\\data\\d4data'));
    emit({
      type: 'done',
      kind: 'update',
      folder: 'X:\\data\\d4data',
      outcome: { status: status({ version: '9.9.9.2' }), upToDate: false, before: 'abc1234' },
    });
    expect(await screen.findByText('d4data updated')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update its index' })).toBeInTheDocument();
  });

  test("never changes a clone the app didn't make or one with local edits", async () => {
    vi.mocked(api.d4dataStatus).mockResolvedValue(status({ madeByApp: false }));
    renderDialog({ kind: 'update', folder: 'X:\\data\\d4data' });
    expect(await screen.findByText(/wasn’t made by Horadric Codex/)).toBeInTheDocument();
    expect(screen.getByText(/git fetch --depth 1 origin master/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update d4data' })).toBeNull();
    cleanup();

    vi.mocked(api.d4dataStatus).mockResolvedValue(status({ localEdits: 3 }));
    renderDialog({ kind: 'update', folder: 'X:\\data\\d4data' });
    expect(await screen.findByText(/3 files have local edits/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update d4data' })).toBeNull();
    expect(api.d4dataUpdate).not.toHaveBeenCalled();
  });
});

describe('helpers', () => {
  test('insideClone matches the folder and anything under it, ignoring case and slashes', () => {
    expect(api.insideClone('X:\\Data\\D4data\\json', 'x:/data/d4data/')).toBe(true);
    expect(api.insideClone('X:\\data\\d4data', 'X:\\data\\d4data')).toBe(true);
    expect(api.insideClone('X:\\data\\d4data2\\json', 'X:\\data\\d4data')).toBe(false);
  });

  test('progressText joins what git reported', () => {
    expect(
      api.progressText({ phase: 'Updating files', percent: null, done: null, total: null, received: null, rate: null }),
    ).toBe('Updating files');
  });
});
