// The "Build JSON from your install" dialog with invented folders and versions (no game files, no install, no network).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as appApi from '../api';
import * as api from './api';
import { DISCLAIMER, DISCLAIMER_VERSION, disclaimerFingerprint } from './disclaimer';
import { FromGameDialog } from './FromGameDialog';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  pickFolder: vi.fn(),
}));

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ...actual,
    fromgameDisclaimer: vi.fn(),
    fromgameAccept: vi.fn(),
    fromgameOpenEula: vi.fn(),
    fromgameInstalls: vi.fn(),
    fromgameDefsCandidates: vi.fn(),
    fromgameCheck: vi.fn(),
    fromgameTarget: vi.fn(),
    fromgameJob: vi.fn(),
    fromgameStart: vi.fn(),
    fromgameCancel: vi.fn(),
    onFromGameEvent: vi.fn(),
  };
});

/** disclaimerFingerprint() of the approved text (version 1). */
const FINGERPRINT = 'a7b72332';

const GIB = 1024 ** 3;
let emit: (e: api.FromGameEvent) => void = () => undefined;
let accepted: number | null = null;

function check(over: Partial<api.Check> = {}): api.Check {
  return {
    installVersion: '9.9.9.1',
    installError: null,
    defsFolder: 'X:\\data\\d4data',
    defsVersion: '9.9.9.1',
    defsError: null,
    gameRunning: false,
    ...over,
  };
}

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onGetD4data = vi.fn();
  const onAddBuild = vi.fn();
  render(
    <FluentProvider theme={webLightTheme}>
      <QueryClientProvider client={client}>
        <FromGameDialog open onOpenChange={vi.fn()} onGetD4data={onGetD4data} onAddBuild={onAddBuild} />
      </QueryClientProvider>
    </FluentProvider>,
  );
  return { onGetD4data, onAddBuild };
}

beforeEach(() => {
  accepted = null;
  vi.mocked(api.fromgameDisclaimer).mockImplementation(async () => accepted);
  vi.mocked(api.fromgameAccept).mockImplementation(async (v) => {
    accepted = v;
  });
  vi.mocked(api.fromgameInstalls).mockResolvedValue([
    { path: 'X:\\Games\\Invented', version: '9.9.9.1', buildKey: null, product: null, branch: null, error: null },
  ]);
  vi.mocked(api.fromgameDefsCandidates).mockResolvedValue(['X:\\data\\d4data']);
  vi.mocked(api.fromgameCheck).mockResolvedValue(check());
  vi.mocked(api.fromgameJob).mockResolvedValue(null);
  vi.mocked(api.onFromGameEvent).mockImplementation(async (handler) => {
    emit = handler;
    return () => undefined;
  });
  vi.mocked(api.fromgameTarget).mockResolvedValue({
    folder: 'X:\\out\\export-9.9.9.1',
    freeBytes: 100 * GIB,
    neededBytes: 24 * GIB,
  });
  vi.mocked(api.fromgameStart).mockResolvedValue('X:\\out\\export-9.9.9.1');
  vi.mocked(appApi.pickFolder).mockResolvedValue('X:\\out');
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('disclaimer text', () => {
  test('changing the wording needs a version bump', () => {
    // If this fails you changed DISCLAIMER: bump DISCLAIMER_VERSION (so everyone sees the new text once), then update
    // both values here.
    expect([DISCLAIMER_VERSION, disclaimerFingerprint()]).toEqual([1, FINGERPRINT]);
  });

  test('holds the approved points', () => {
    const text = JSON.stringify(DISCLAIMER);
    expect(text).toContain('legal gray area');
    expect(text).toContain('Keep Diablo IV closed');
    expect(text).toContain('Get d4data');
    expect(text).toContain('property of Blizzard Entertainment');
    expect(text).toContain('End User License Agreement');
  });
});

describe('FromGameDialog', () => {
  test('Continue stays disabled until the risk is accepted', async () => {
    renderDialog();
    await screen.findByText(DISCLAIMER.title);
    const go = screen.getByRole('button', { name: 'Continue' });
    expect(go).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: DISCLAIMER.accept }));
    expect(go).toBeEnabled();
    fireEvent.click(go);
    await waitFor(() => expect(api.fromgameAccept).toHaveBeenCalledWith(DISCLAIMER_VERSION));
    await screen.findByText('Build JSON from your install');
    expect(screen.getByText(DISCLAIMER.keepClosed)).toBeInTheDocument();
  });

  test('Get d4data leaves for the download instead', async () => {
    const { onGetD4data } = renderDialog();
    await screen.findByText(DISCLAIMER.title);
    fireEvent.click(screen.getByRole('button', { name: 'Get d4data instead' }));
    expect(onGetD4data).toHaveBeenCalled();
    expect(api.fromgameAccept).not.toHaveBeenCalled();
  });

  test('an older acceptance shows the disclaimer again', async () => {
    accepted = DISCLAIMER_VERSION - 1;
    renderDialog();
    await screen.findByText(DISCLAIMER.title);
  });

  test('a running game blocks the run', async () => {
    accepted = DISCLAIMER_VERSION;
    vi.mocked(api.fromgameCheck).mockResolvedValue(check({ gameRunning: true }));
    renderDialog();
    await screen.findByText(/Diablo IV is running/);
    expect(screen.getByRole('button', { name: 'Choose an output folder…' })).toBeDisabled();
  });

  test('warns when the definitions are for another patch', async () => {
    accepted = DISCLAIMER_VERSION;
    vi.mocked(api.fromgameCheck).mockResolvedValue(check({ defsVersion: '9.9.8.0' }));
    renderDialog();
    await screen.findByText(/definitions are for 9\.9\.8\.0/);
  });

  test('runs into the picked folder and offers to add the build', async () => {
    accepted = DISCLAIMER_VERSION;
    const { onAddBuild } = renderDialog();
    const choose = await screen.findByRole('button', { name: 'Choose an output folder…' });
    await waitFor(() => expect(choose).toBeEnabled());
    fireEvent.click(choose);
    await screen.findByText('X:\\out\\export-9.9.9.1');
    expect(api.fromgameTarget).toHaveBeenCalledWith('X:\\out', 'X:\\Games\\Invented');
    fireEvent.click(screen.getByRole('button', { name: 'Build JSON' }));
    await waitFor(() =>
      expect(api.fromgameStart).toHaveBeenCalledWith({
        install: 'X:\\Games\\Invented',
        defs: 'X:\\data\\d4data',
        folder: 'X:\\out\\export-9.9.9.1',
        disclaimer: DISCLAIMER_VERSION,
      }),
    );
    await screen.findByText('Building JSON');
    expect(screen.getByText(DISCLAIMER.keepClosed)).toBeInTheDocument();
    emit({
      type: 'done',
      folder: 'X:\\out\\export-9.9.9.1',
      summary: {
        out: 'X:\\out\\export-9.9.9.1',
        version: '9.9.9.1',
        definitionsVersion: '9.9.9.1',
        files: 12,
        parseErrors: 0,
        encrypted: 3,
        unavailable: 0,
        packs: 1,
        warnings: [],
        seconds: 4,
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Add as a build…' }));
    expect(onAddBuild).toHaveBeenCalledWith('X:\\out\\export-9.9.9.1\\json');
  });

  test('not enough free space keeps Build disabled', async () => {
    accepted = DISCLAIMER_VERSION;
    vi.mocked(api.fromgameTarget).mockResolvedValue({ folder: 'X:\\out', freeBytes: 2 * GIB, neededBytes: 24 * GIB });
    renderDialog();
    const choose = await screen.findByRole('button', { name: 'Choose an output folder…' });
    await waitFor(() => expect(choose).toBeEnabled());
    fireEvent.click(choose);
    await screen.findByText(/Not enough free space/);
    expect(screen.getByRole('button', { name: 'Build JSON' })).toBeDisabled();
  });
});

describe('helpers', () => {
  test('progressText', () => {
    expect(api.progressText({ phase: 'Files', done: 1234, total: 5000 })).toBe('Files: 1,234 of 5,000');
    expect(api.progressText({ phase: 'Writing helper files', done: 0, total: 0 })).toBe('Writing helper files');
  });

  test('jsonFolderOf', () => {
    expect(api.jsonFolderOf('X:\\out\\export-9.9.9.1')).toBe('X:\\out\\export-9.9.9.1\\json');
    expect(api.jsonFolderOf('X:\\out\\')).toBe('X:\\out\\json');
  });
});
