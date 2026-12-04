// ForceAtlas2 off the UI thread for large graphs. The graph is packed into the matrices graphology's FA2 iterates
// over (same layout as its own helpers: 10 floats per node, 3 per edge); a module worker (fa2.worker.ts) runs the
// iterations in time slices and sends the positions back. Same-origin module workers are allowed by the app's CSP
// (`script-src 'self'`), unlike the blob: worker the library's own supervisor creates.
import iterate from 'graphology-layout-forceatlas2/iterate.js';
import type Graph from 'graphology';

/** Floats per node and per edge in the FA2 matrices. */
const PPN = 10;
const PPE = 3;

/** Graphs with at least this many nodes are laid out in the worker. */
export const WORKER_MIN_NODES = 1500;

/** graphology-layout-forceatlas2's defaults (the matrix iteration needs every setting). */
const DEFAULTS = {
  linLogMode: false,
  outboundAttractionDistribution: false,
  adjustSizes: false,
  edgeWeightInfluence: 1,
  scalingRatio: 1,
  strongGravityMode: false,
  gravity: 1,
  slowDown: 1,
  barnesHutOptimize: false,
  barnesHutTheta: 0.5,
};

export type Fa2Settings = Partial<typeof DEFAULTS>;

export interface LayoutJob {
  nodes: Float32Array;
  edges: Float32Array;
  settings: Fa2Settings;
  iterations: number;
}

/** Positions so far (x, y per node, in packing order); `done` on the last one. */
export interface LayoutUpdate {
  xy: Float32Array;
  done: boolean;
}

interface Positioned {
  x: number;
  y: number;
  size?: number;
  fixed?: boolean;
}

/** Packs a graph's positions and links; `keys` gives the node of each row. Every link weighs 1. */
export function packGraph<N extends Positioned>(graph: Graph<N>): { nodes: Float32Array; edges: Float32Array; keys: string[] } {
  const nodes = new Float32Array(graph.order * PPN);
  const edges = new Float32Array(graph.size * PPE);
  const index = new Map<string, number>();
  const keys: string[] = [];
  let j = 0;
  graph.forEachNode((key, a) => {
    index.set(key, j);
    keys.push(key);
    nodes[j] = a.x;
    nodes[j + 1] = a.y;
    nodes[j + 6] = 1; // mass: 1 + degree, added below
    nodes[j + 7] = 1; // convergence
    nodes[j + 8] = a.size || 1;
    nodes[j + 9] = a.fixed ? 1 : 0;
    j += PPN;
  });
  j = 0;
  graph.forEachEdge((_edge, _attrs, source, target) => {
    const s = index.get(source)!;
    const t = index.get(target)!;
    nodes[s + 6] += 1;
    nodes[t + 6] += 1;
    edges[j] = s;
    edges[j + 1] = t;
    edges[j + 2] = 1;
    j += PPE;
  });
  return { nodes, edges, keys };
}

/** Writes positions from the worker back into the graph (nodes removed since are skipped). */
export function applyPositions<N extends Positioned>(graph: Graph<N>, keys: string[], xy: Float32Array): void {
  keys.forEach((key, i) => {
    if (graph.hasNode(key)) graph.mergeNodeAttributes(key, { x: xy[i * 2], y: xy[i * 2 + 1] } as Partial<N>);
  });
}

function positions(nodes: Float32Array): Float32Array {
  const xy = new Float32Array((nodes.length / PPN) * 2);
  for (let i = 0, j = 0; j < nodes.length; i += 2, j += PPN) {
    xy[i] = nodes[j];
    xy[i + 1] = nodes[j + 1];
  }
  return xy;
}

/** Runs a job in slices of about `sliceMs`, posting the positions after each; returns a function that stops it. */
export function runLayoutJob(
  job: LayoutJob,
  post: (update: LayoutUpdate) => void,
  { sliceMs = 30, schedule = (f: () => void) => setTimeout(f, 0), now = () => performance.now() } = {},
): () => void {
  const settings = { ...DEFAULTS, ...job.settings };
  let left = Math.max(0, Math.floor(job.iterations));
  let stopped = false;
  const slice = () => {
    if (stopped) return;
    const start = now();
    do {
      if (left === 0) break;
      iterate(settings, job.nodes, job.edges);
      left -= 1;
    } while (now() - start < sliceMs);
    post({ xy: positions(job.nodes), done: left === 0 });
    if (left > 0) schedule(slice);
  };
  slice();
  return () => {
    stopped = true;
  };
}
