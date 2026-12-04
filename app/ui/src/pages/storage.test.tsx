// Settings → Storage lists data left by removed builds and removes one item at a time (invented ids and paths).
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as api from '../api';
import { StorageSettings } from './settings/StorageSettings';

vi.mock('../tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../tauri')>()),
  inTauri: () => true,
}));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  storageLeftovers: vi.fn(),
  removeLeftover: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('storage settings', () => {
  test('lists leftovers and removes the one clicked', async () => {
    const compare: api.StoredItem = { kind: 'compare', builds: ['old-build', 'live-build'], path: 'X:/hc/compare/old-build__live-build.sqlite', bytes: 3_000_000, files: 0 };
    const layouts: api.StoredItem = { kind: 'layouts', builds: ['old-build'], path: 'X:/hc/layouts/old-build', bytes: 4_000, files: 2 };
    vi.mocked(api.storageLeftovers).mockResolvedValueOnce([compare, layouts]).mockResolvedValue([layouts]);
    vi.mocked(api.removeLeftover).mockResolvedValue(3_000_000);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <FluentProvider theme={webLightTheme}>
        <QueryClientProvider client={client}>
          <StorageSettings />
        </QueryClientProvider>
      </FluentProvider>,
    );
    const list = await screen.findByRole('list', { name: 'Left over from removed builds' });
    expect(within(list).getByText('Compare of old-build and live-build')).toBeInTheDocument();
    expect(within(list).getByText('2 saved graph layouts of old-build')).toBeInTheDocument();
    fireEvent.click(within(list).getByRole('button', { name: 'Remove: Compare of old-build and live-build' }));
    expect(api.removeLeftover).toHaveBeenCalledWith(compare);
    await waitFor(() => expect(screen.queryByText('Compare of old-build and live-build')).not.toBeInTheDocument());
    expect(screen.getByText('2 saved graph layouts of old-build')).toBeInTheDocument();
  });

  test('says when nothing is left over', async () => {
    vi.mocked(api.storageLeftovers).mockResolvedValue([]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <FluentProvider theme={webLightTheme}>
        <QueryClientProvider client={client}>
          <StorageSettings />
        </QueryClientProvider>
      </FluentProvider>,
    );
    expect(await screen.findByText('Nothing left over from removed builds.')).toBeInTheDocument();
  });
});
