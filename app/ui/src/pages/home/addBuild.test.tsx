// Add a build: a name another build uses is shown inline, Start stays off, and the suggested free name fixes it.
// The backend is mocked; paths and names are invented.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { BuildsProvider } from '../../builds';
import { AddBuildDialog } from './AddBuildDialog';
import type { TargetCheck } from '../../api';

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: vi.fn(),
  isTauri: () => true,
}));

const FOLDER = 'X:\\synthetic\\json';

function mockBackend() {
  vi.mocked(invoke).mockImplementation((cmd: string, args?: unknown) => {
    const a = (args ?? {}) as { label?: string; repoint?: boolean };
    switch (cmd) {
      case 'list_builds':
        return Promise.resolve([]);
      case 'inspect_folder':
        return Promise.resolve({
          layout: { root: FOLDER, version: '9.9.9', sections: ['base'], groupFolders: 1, helpers: [] },
          suggestedLabel: '9.9.9',
          existing: null,
        });
      case 'index_target': {
        let check: TargetCheck;
        if (a.label === '9.9.9' && !a.repoint) {
          check = {
            target: null,
            taken: { label: '9.9.9', folder: 'X:\\other\\json', folderMissing: true, suggestion: '9.9.9 (2)' },
            error: "A build named '9.9.9' already exists for X:\\other\\json. Pick another name (e.g. '9.9.9 (2)').",
          };
        } else if (a.label === '9.9.9') {
          check = { target: { kind: 'repoint', id: '9-9-9', label: '9.9.9', oldFolder: 'X:\\other\\json' }, taken: null, error: null };
        } else {
          check = { target: { kind: 'new', id: '9-9-9-2' }, taken: null, error: null };
        }
        return Promise.resolve(check);
      }
      case 'start_index':
        return Promise.resolve('9-9-9-2');
      default:
        return Promise.reject(new Error(`not mocked: ${cmd}`));
    }
  });
}

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <FluentProvider theme={webLightTheme}>
      <QueryClientProvider client={client}>
        <BuildsProvider>
          <AddBuildDialog open onOpenChange={() => undefined} initialFolder={FOLDER} />
        </BuildsProvider>
      </QueryClientProvider>
    </FluentProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Add a build', () => {
  test('a name in use blocks Start until a free one is picked', async () => {
    mockBackend();
    renderDialog();
    expect(await screen.findByText(/A build named '9.9.9' already exists/)).toBeInTheDocument();
    const start = screen.getByRole('button', { name: 'Start indexing' });
    expect(start).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Use “9.9.9 (2)”' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start indexing' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Start indexing' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('start_index', { folder: FOLDER, label: '9.9.9 (2)', floats: true, repoint: false }),
    );
  });

  test('a build whose folder is gone can be pointed at the new folder', async () => {
    mockBackend();
    renderDialog();
    fireEvent.click(await screen.findByRole('checkbox', { name: /has no folder any more/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start indexing' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Start indexing' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('start_index', { folder: FOLDER, label: '9.9.9', floats: true, repoint: true }),
    );
  });
});
