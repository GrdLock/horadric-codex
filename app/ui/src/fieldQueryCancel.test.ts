// Each field query has its own request id, so stopping one (or a query React Query drops) leaves the others running.
import { describe, expect, test, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args), isTauri: () => true }));

import { cancelFieldQuery, fieldQuery } from './api';

describe('field query cancel', () => {
  test('aborting one query stops only that query', async () => {
    const pending = new Map<string, () => void>();
    invoke.mockImplementation((cmd: string, args: { requestId?: string | null }) => {
      if (cmd === 'field_query') return new Promise((resolve) => pending.set(args.requestId ?? '', () => resolve({ cancelled: true })));
      return Promise.resolve(undefined);
    });
    const a = new AbortController();
    const b = new AbortController();
    const first = fieldQuery('build-a', 'Quest.nID = 2', undefined, 100, a.signal);
    const second = fieldQuery('build-b', 'Quest.nID = 2', undefined, 100, b.signal);
    const [idA, idB] = [...pending.keys()];
    expect(idA).toBeTruthy();
    expect(idA).not.toBe(idB);

    a.abort();
    expect(invoke).toHaveBeenCalledWith('field_query_cancel', { requestId: idA });
    expect(invoke).not.toHaveBeenCalledWith('field_query_cancel', { requestId: idB });
    pending.get(idA)?.();
    await expect(first).resolves.toEqual({ cancelled: true });

    // the busy overlay's Stop ends every running query
    await cancelFieldQuery();
    expect(invoke).toHaveBeenLastCalledWith('field_query_cancel', { requestId: null });
    pending.get(idB)?.();
    await second;
  });
});
