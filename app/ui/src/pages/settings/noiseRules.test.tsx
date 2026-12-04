// Settings → Compare noise rules, with a mocked backend. The rule names are the app's own built-in ones; no game
// data is involved.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { invoke } from '@tauri-apps/api/core';
import { App } from '../../App';
import { createAppRouter } from '../../router';
import type { NoiseSettings, NoiseView } from '../../api';

vi.mock('../../tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../tauri')>()),
  inTauri: () => true,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: vi.fn(),
}));

const none: NoiseSettings = { keysOff: [], pathsOff: [], valuesOff: [], keys: [], paths: [] };

function view(settings: NoiseSettings): NoiseView {
  return {
    keys: [{ name: 'dwType', id: 'dwType', description: '' }],
    paths: [{ name: 'compiled formula', id: '.compiled$', description: 'the field path matches .compiled$' }],
    values: [{ name: 'attribute renumbered', id: 'attribute renumbered', description: 'eAttribute grew by exactly 1' }],
    settings,
    key: '2',
  };
}

function mockBackend() {
  vi.mocked(invoke).mockImplementation((cmd: string, args?: unknown) => {
    const a = (args ?? {}) as { settings?: NoiseSettings };
    switch (cmd) {
      case 'noise_rules':
        return Promise.resolve(view(none));
      case 'noise_rules_save':
        return Promise.resolve(view(a.settings ?? none));
      case 'update_check':
        return Promise.resolve({ enabled: false, current: '0.2.0', latest: null, newer: false, checkedAt: null, error: null });
      case 'list_builds':
      case 'enum_table':
        return Promise.resolve([]);
      case 'show_window':
      case 'set_window_theme':
        return Promise.resolve(undefined);
      default:
        return Promise.reject(new Error(`not mocked: ${cmd}`));
    }
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

describe('noise rules editor', () => {
  test('turns a built-in rule off, adds a key and resets', async () => {
    mockBackend();
    render(<App router={createAppRouter(createMemoryHistory({ initialEntries: ['/settings'] }))} />);
    const rule = await screen.findByRole('switch', { name: /compiled formula/ });
    expect(rule).toBeChecked();
    fireEvent.click(rule);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('noise_rules_save', { settings: { ...none, pathsOff: ['.compiled$'] } }),
    );
    await waitFor(() => expect(screen.getByRole('switch', { name: /compiled formula/ })).not.toBeChecked());

    fireEvent.change(screen.getByLabelText('Add a key'), { target: { value: ' unk_synthetic ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add key' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('noise_rules_save', {
        settings: { ...none, pathsOff: ['.compiled$'], keys: ['unk_synthetic'] },
      }),
    );
    expect(await screen.findByText('unk_synthetic')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reset to the built-in rules' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('noise_rules_save', { settings: none }));
  });
});
