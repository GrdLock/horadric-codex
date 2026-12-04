// A theme change recolours the graph in place: the renderer (with its pins, expansions and layout) is not rebuilt.
// sigma needs WebGL, which jsdom lacks, so a stand-in records what the view asks of it.
import { describe, expect, test, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { FluentProvider, webDarkTheme } from '@fluentui/react-components';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { GraphSlice } from '../api';

const sigma = vi.hoisted(() => ({ made: 0, killed: 0, refreshed: 0, settings: [] as [string, unknown][] }));
const theme = vi.hoisted(() => ({ dark: true }));

vi.mock('sigma', () => ({
  default: class {
    constructor() {
      sigma.made += 1;
    }
    on() {}
    refresh() {
      sigma.refreshed += 1;
    }
    setSetting(key: string, value: unknown) {
      sigma.settings.push([key, value]);
    }
    kill() {
      sigma.killed += 1;
    }
    getCamera() {
      return { setState() {}, animatedReset() {}, animate() {}, getState: () => ({ x: 0.5, y: 0.5, ratio: 1, angle: 0 }) };
    }
    getDimensions() {
      return { width: 400, height: 300 };
    }
    getBBox() {
      return { x: [0, 1], y: [0, 1] };
    }
    getCustomBBox() {
      return null;
    }
    setCustomBBox() {}
    viewportToGraph() {
      return { x: 0, y: 0 };
    }
    getGraph() {
      return null;
    }
  },
}));
vi.mock('@sigma/export-image', () => ({ toBlob: vi.fn() }));
vi.mock('./programs', () => ({ DEFAULT_CURVE: 0.16, EdgeCurveProgram: class {}, NodeOrbProgram: class {} }));
vi.mock('../theme', () => ({ useThemeMode: () => ({ dark: theme.dark }) }));

const slice: GraphSlice = {
  root: 9001,
  nodes: [
    { sno: 9001, group: 'Quest', name: 'Test_Quest', display: null, status: 'ok', depth: 0, inDeg: 0, outDeg: 1, capped: false },
    { sno: 9002, group: 'World', name: 'Test_World', display: null, status: 'ok', depth: 1, inDeg: 1, outDeg: 0, capped: false },
  ],
  edges: [{ src: 9001, dst: 9002, kind: 'sno', paths: ['.snoWorld'], count: 1 }],
  truncated: false,
  elapsedMs: 1,
};

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  graphLayoutLoad: vi.fn(() => Promise.resolve(null)),
  graphSlice: vi.fn(() => Promise.resolve(slice)),
  groupCounts: vi.fn(() => Promise.resolve([])),
}));

import { GraphView } from './GraphView';

describe('graph theme', () => {
  test('switching light/dark recolours the graph without rebuilding it', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const view = () => (
      <QueryClientProvider client={client}>
        <FluentProvider theme={webDarkTheme}>
          <GraphView buildId="test-build" rootSno={9001} onOpen={() => undefined} />
        </FluentProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(view());
    await waitFor(() => expect(sigma.made).toBe(1));
    const refreshed = sigma.refreshed;

    theme.dark = false;
    rerender(view());
    await waitFor(() => expect(sigma.settings).toContainEqual(['labelColor', { color: '#1c1d22' }]));
    expect(sigma.made).toBe(1);
    expect(sigma.killed).toBe(0);
    expect(sigma.refreshed).toBeGreaterThan(refreshed);
  });
});
