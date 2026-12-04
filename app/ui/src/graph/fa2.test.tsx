// ForceAtlas2 in a worker for large graphs: packing, the sliced job the worker runs, and the view handing big graphs
// to it (small ones keep the frame-by-frame layout). sigma needs WebGL, so a stand-in renderer is used.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { FluentProvider, webDarkTheme } from '@fluentui/react-components';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Graph from 'graphology';
import type { GraphSlice } from '../api';
import { applyPositions, packGraph, runLayoutJob, WORKER_MIN_NODES, type LayoutUpdate } from './fa2';

const sigma = vi.hoisted(() => ({ refreshed: 0 }));
const data = vi.hoisted(() => ({ slice: null as unknown }));

vi.mock('sigma', () => ({
  default: class {
    on() {}
    refresh() {
      sigma.refreshed += 1;
    }
    setSetting() {}
    kill() {}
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
vi.mock('../theme', () => ({ useThemeMode: () => ({ dark: true }) }));
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  graphLayoutLoad: vi.fn(() => Promise.resolve(null)),
  graphSlice: vi.fn(() => Promise.resolve(data.slice)),
  groupCounts: vi.fn(() => Promise.resolve([])),
}));

import { GraphView, layoutWorker } from './GraphView';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function star(leaves: number): GraphSlice {
  const node = (sno: number, depth: number) => ({
    sno,
    group: 'World',
    name: `Test_${sno}`,
    display: null,
    status: 'ok',
    depth,
    inDeg: depth,
    outDeg: depth === 0 ? leaves : 0,
    capped: false,
  });
  return {
    root: 9001,
    nodes: [node(9001, 0), ...Array.from({ length: leaves }, (_, i) => node(10_000 + i, 1))],
    edges: Array.from({ length: leaves }, (_, i) => ({ src: 9001, dst: 10_000 + i, kind: 'sno', paths: ['.snoWorld'], count: 1 })),
    truncated: false,
    elapsedMs: 1,
  } as GraphSlice;
}

class FakeWorker {
  onmessage: ((e: MessageEvent<LayoutUpdate>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  posted: { nodes: Float32Array; edges: Float32Array; iterations: number }[] = [];
  terminated = false;
  postMessage(message: { nodes: Float32Array; edges: Float32Array; iterations: number }) {
    this.posted.push(message);
  }
  terminate() {
    this.terminated = true;
  }
}

function view() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  return (
    <QueryClientProvider client={client}>
      <FluentProvider theme={webDarkTheme}>
        <GraphView buildId="test-build" rootSno={9001} onOpen={() => undefined} />
      </FluentProvider>
    </QueryClientProvider>
  );
}

describe('ForceAtlas2 worker', () => {
  test('packs positions, sizes, pins and degrees the way FA2 expects', () => {
    const g = new Graph<{ x: number; y: number; size?: number; fixed?: boolean }>({ multi: true });
    g.addNode('a', { x: 1, y: 2, size: 5 });
    g.addNode('b', { x: 3, y: 4, fixed: true });
    g.addEdge('a', 'b');
    g.addEdge('a', 'b');
    const { nodes, edges, keys } = packGraph(g);
    expect(keys).toEqual(['a', 'b']);
    expect(Array.from(nodes.slice(0, 10))).toEqual([1, 2, 0, 0, 0, 0, 3, 1, 5, 0]);
    expect(Array.from(nodes.slice(10, 20))).toEqual([3, 4, 0, 0, 0, 0, 3, 1, 1, 1]);
    expect(Array.from(edges)).toEqual([0, 10, 1, 0, 10, 1]);

    g.dropNode('b');
    applyPositions(g, keys, new Float32Array([7, 8, 9, 9]));
    expect(g.getNodeAttributes('a')).toMatchObject({ x: 7, y: 8 });
  });

  test('the job runs in slices, posts positions after each and can be stopped', () => {
    const g = new Graph<{ x: number; y: number }>();
    for (let i = 0; i < 20; i++) g.addNode(`n${i}`, { x: Math.cos(i), y: Math.sin(i) });
    for (let i = 1; i < 20; i++) g.addEdge('n0', `n${i}`);
    const { nodes, edges } = packGraph(g);
    const before = Array.from(nodes.filter((_, i) => i % 10 < 2));
    let clock = 0;
    const queued: (() => void)[] = [];
    const updates: LayoutUpdate[] = [];
    // each iteration "takes" 10 ms, slices are 30 ms: 3 iterations per slice
    runLayoutJob({ nodes, edges, settings: { gravity: 1 }, iterations: 7 }, (u) => updates.push(u), {
      sliceMs: 30,
      schedule: (f) => queued.push(f),
      now: () => (clock += 10),
    });
    while (queued.length) queued.shift()!();
    expect(updates.map((u) => u.done)).toEqual([false, false, true]);
    expect(updates[2].xy).toHaveLength(40);
    expect(Array.from(updates[2].xy)).not.toEqual(before);

    const more: LayoutUpdate[] = [];
    const stop = runLayoutJob({ nodes, edges, settings: {}, iterations: 100 }, (u) => more.push(u), {
      sliceMs: 30,
      schedule: (f) => queued.push(f),
      now: () => (clock += 10),
    });
    stop();
    while (queued.length) queued.shift()!();
    expect(more).toHaveLength(1);
  });

  test('a large graph is laid out in the worker; leaving the page stops it', async () => {
    vi.stubGlobal('Worker', class {});
    const workers: FakeWorker[] = [];
    vi.spyOn(layoutWorker, 'create').mockImplementation(() => {
      const w = new FakeWorker();
      workers.push(w);
      return w as unknown as Worker;
    });
    data.slice = star(WORKER_MIN_NODES + 99);
    const order = WORKER_MIN_NODES + 100;
    const { unmount } = render(view());
    await waitFor(() => expect(workers).toHaveLength(1));
    const [w] = workers;
    expect(w.posted[0].nodes).toHaveLength(order * 10);
    expect(w.posted[0].iterations).toBe(120 * 3);

    const refreshed = sigma.refreshed;
    w.onmessage!({ data: { xy: new Float32Array(order * 2).fill(1), done: false } } as MessageEvent<LayoutUpdate>);
    expect(sigma.refreshed).toBe(refreshed + 1);
    expect(w.terminated).toBe(false);
    unmount();
    expect(w.terminated).toBe(true);
  });

  test('the worker hands over to the page when it finishes; small graphs never start one', async () => {
    vi.stubGlobal('Worker', class {});
    const workers: FakeWorker[] = [];
    vi.spyOn(layoutWorker, 'create').mockImplementation(() => {
      const w = new FakeWorker();
      workers.push(w);
      return w as unknown as Worker;
    });
    data.slice = star(WORKER_MIN_NODES);
    render(view());
    await waitFor(() => expect(workers).toHaveLength(1));
    const [w] = workers;
    w.onmessage!({ data: { xy: new Float32Array((WORKER_MIN_NODES + 1) * 2), done: true } } as MessageEvent<LayoutUpdate>);
    expect(w.terminated).toBe(true);
    cleanup();

    data.slice = star(3);
    const before = sigma.refreshed;
    render(view());
    await waitFor(() => expect(sigma.refreshed).toBeGreaterThan(before));
    expect(workers).toHaveLength(1);
  });
});
