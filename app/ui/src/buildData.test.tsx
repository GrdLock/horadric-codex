// After an index run, every query that reads build data is fetched again; notebooks are left alone, and a removed
// build's cached answers are dropped.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { BuildsProvider, refreshBuildData } from './builds';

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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  handlers.clear();
});

function Probe({ keyName, fn }: { keyName: unknown[]; fn: () => Promise<number> }) {
  useQuery({ queryKey: keyName, queryFn: fn });
  return null;
}

describe('build data refresh', () => {
  test('an index event refetches mounted build queries but not notebooks', async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      cmd === 'list_builds' ? Promise.resolve([]) : Promise.reject(new Error(`not mocked: ${cmd}`)),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const header = vi.fn(() => Promise.resolve(1));
    const notebook = vi.fn(() => Promise.resolve(2));
    render(
      <QueryClientProvider client={client}>
        <BuildsProvider>
          <Probe keyName={['header', 'b-1', 42]} fn={header} />
          <Probe keyName={['notebook', 'nb-1']} fn={notebook} />
        </BuildsProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(header).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(handlers.has('index-event')).toBe(true));
    handlers.get('index-event')!({ payload: { kind: 'finished', buildId: 'b-1', summary: {} } });
    await waitFor(() => expect(header).toHaveBeenCalledTimes(2));
    expect(notebook).toHaveBeenCalledTimes(1);
  });

  test('a build being indexed that the list misses is read again, also later in the session', async () => {
    let listed = [{ id: 'first' }];
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      cmd === 'list_builds' ? Promise.resolve(listed) : Promise.reject(new Error(`not mocked: ${cmd}`)),
    );
    const listCalls = () => vi.mocked(invoke).mock.calls.filter(([c]) => c === 'list_builds').length;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    render(
      <QueryClientProvider client={client}>
        <BuildsProvider>{null}</BuildsProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(listCalls()).toBe(1));
    await waitFor(() => expect(handlers.has('index-event')).toBe(true));
    const progress = (buildId: string) =>
      handlers.get('index-event')!({ payload: { kind: 'progress', buildId, progress: { phase: 'scanning' } } });

    // A listed build's progress doesn't re-read the list.
    progress('first');
    now += 5000;
    progress('first');
    await new Promise((r) => setTimeout(r, 20));
    expect(listCalls()).toBe(1);

    // A second build whose index file was just deleted (re-index after an app update) isn't listed: read again.
    listed = [{ id: 'first' }, { id: 'second' }];
    progress('second');
    await waitFor(() => expect(listCalls()).toBe(2));
    await waitFor(() => expect(client.getQueryData<{ id: string }[]>(['builds'])?.length).toBe(2));
    now += 5000;
    progress('second');
    await new Promise((r) => setTimeout(r, 20));
    expect(listCalls()).toBe(2);
    clock.mockRestore();
  });

  test('a removed build loses its cached answers', () => {
    const client = new QueryClient();
    client.setQueryData(['header', 'gone', 1], 'old');
    client.setQueryData(['compareSummary', 'gone', 'other'], 'old');
    client.setQueryData(['header', 'kept', 1], 'kept');
    refreshBuildData(client, 'gone');
    expect(client.getQueryData(['header', 'gone', 1])).toBeUndefined();
    expect(client.getQueryData(['compareSummary', 'gone', 'other'])).toBeUndefined();
    expect(client.getQueryData(['header', 'kept', 1])).toBe('kept');
    expect(client.getQueryState(['header', 'kept', 1])?.isInvalidated).toBe(true);
  });
});
