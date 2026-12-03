// Reference graph around one file: a slice from Rust (breadth-first, capped), drawn with sigma (WebGL) and
// laid out with ForceAtlas2 a few iterations per frame so the window stays responsive. Dragging a node pins it;
// the side panel finds nodes in the graph; "Find a path" adds the shortest reference chain to another file;
// layouts can be saved per starting file (in the app data folder) and the view exported as PNG or SVG.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Checkbox,
  Combobox,
  Dropdown,
  Input,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Option,
  Spinner,
  Subtitle2,
  Switch,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import {
  ArrowExpandRegular,
  ArrowMaximizeRegular,
  ArrowMinimizeRegular,
  ArrowRepeatAllRegular,
  ArrowRoutingRegular,
  BookmarkOffRegular,
  BookmarkRegular,
  CopyRegular,
  DismissRegular,
  OpenRegular,
  PinOffRegular,
  PinRegular,
  SaveRegular,
  SearchRegular,
  ShapesRegular,
} from '@fluentui/react-icons';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import Graph from 'graphology';
import type { SerializedGraph } from 'graphology-types';
import forceAtlas2 from 'graphology-layout-forceatlas2';
import Sigma from 'sigma';
import type { Settings } from 'sigma/settings';
import type { NodeDisplayData, PartialButFor } from 'sigma/types';
import { toBlob } from '@sigma/export-image';
import {
  graphLayoutDelete,
  graphLayoutLoad,
  graphLayoutSave,
  graphPath,
  graphSlice,
  groupCounts,
  resolveEntity,
  saveFile,
  savePng,
  type GraphDirection,
  type GraphNode,
  type GraphRequest,
  type GraphSlice,
  type PathResult,
  type RefKind,
} from '../api';
import { formatCount } from '../format';
import { GHOST_COLOR, groupColor, STATUS_TEXT } from '../groups';
import { useThemeMode } from '../theme';
import { useBusyTask } from '../busy/Busy';
import {
  buildSvg,
  matchNodes,
  pathText,
  placeChain,
  readLayout,
  sameRequest,
  type LayoutRequest,
  type SavedLayout,
} from './graphTools';
import { AddToNotebook } from '../notebooks/AddToNotebook';
import { plainText } from '../markup';
import { imageBlock } from '../notebooks/blocks';
import type { NewBlock } from '../notebooks/model';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '8px', flex: '1 1 auto', minHeight: 0 },
  toolbar: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px' },
  small: { minWidth: '96px' },
  groups: { minWidth: '220px' },
  body: { display: 'flex', gap: '12px', flex: '1 1 auto', minHeight: 0 },
  stage: {
    position: 'relative',
    flex: '1 1 auto',
    minWidth: 0,
    minHeight: '320px',
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorSubtleBackground,
    overflow: 'hidden',
  },
  canvas: { position: 'absolute', inset: 0 },
  overlay: { position: 'absolute', top: '8px', left: '8px', display: 'flex', gap: '8px', alignItems: 'center' },
  notice: {
    position: 'absolute',
    left: '8px',
    bottom: '8px',
    maxWidth: 'calc(100% - 16px)',
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
    padding: '2px 4px 2px 10px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow4,
    zIndex: 2,
  },
  tip: {
    position: 'absolute',
    pointerEvents: 'none',
    maxWidth: '420px',
    padding: '6px 8px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow8,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    whiteSpace: 'pre',
    zIndex: 2,
  },
  side: {
    width: '300px',
    flexShrink: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    overflow: 'auto',
    padding: '4px',
    '& > *': { flexShrink: 0 },
  },
  muted: { color: tokens.colorNeutralForeground3 },
  mono: { fontFamily: tokens.fontFamilyMonospace, wordBreak: 'break-all' },
  actions: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
  legend: { display: 'flex', flexWrap: 'wrap', gap: '4px 12px' },
  legendItem: { display: 'inline-flex', alignItems: 'center', gap: '4px' },
  dot: { width: '9px', height: '9px', borderRadius: '50%' },
  edgeList: { display: 'flex', flexDirection: 'column', gap: '4px' },
  edge: { fontSize: tokens.fontSizeBase200 },
  pathRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' },
  pathInput: { minWidth: '280px', flex: '0 1 380px' },
  chain: { display: 'flex', flexDirection: 'column', gap: '2px' },
  chainStep: { fontSize: tokens.fontSizeBase200, paddingLeft: '12px' },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    paddingBottom: '8px',
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  link: {
    background: 'none',
    border: 'none',
    padding: 0,
    color: tokens.colorBrandForegroundLink,
    cursor: 'pointer',
    font: 'inherit',
    textAlign: 'left',
  },
});

const DEFAULTS = { depth: 2, direction: 'out' as GraphDirection, hideArt: true, maxNodes: 2000 };
const GBID_COLOR = '#d6814f';
/** Links and nodes of a found chain (opaque: see the canvas note below). */
const PATH_COLOR = '#e0a526';
const PIN_RING = '#4f8fd6';
const LABEL_MAX = 42;

function nodeLabel(n: Pick<GraphNode, 'display' | 'name' | 'sno'>): string {
  const text = n.display ?? n.name ?? `SNO ${n.sno}`;
  return text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1)}…` : text;
}

function nodeSize(n: GraphNode, root: boolean): number {
  if (root) return 14;
  return Math.min(13, 3 + 1.6 * Math.log2(1 + n.inDeg + n.outDeg));
}

/** Hover box that follows the theme (sigma's default is always white). */
function hoverDrawer(dark: boolean) {
  return (
    ctx: CanvasRenderingContext2D,
    data: PartialButFor<NodeDisplayData, 'x' | 'y' | 'size' | 'label' | 'color'>,
    settings: Settings<NodeAttrs, EdgeAttrs>,
  ) => {
    const size = settings.labelSize;
    ctx.font = `${settings.labelWeight} ${size}px ${settings.labelFont}`;
    const label = data.label ?? '';
    const width = ctx.measureText(label).width + 10;
    const h = size + 8;
    ctx.fillStyle = dark ? '#2b2b2b' : '#ffffff';
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.roundRect(data.x + data.size + 2, data.y - h / 2, width, h, 4);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(data.x, data.y, data.size + 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = dark ? '#f0f0f0' : '#1a1a1a';
    ctx.fillText(label, data.x + data.size + 7, data.y + size / 3);
  };
}

interface NodeAttrs {
  label: string;
  size: number;
  color: string;
  x: number;
  y: number;
  sno: number;
  info: GraphNode;
  forceLabel?: boolean;
  /** Pinned by dragging: the layout leaves it where it is. */
  fixed?: boolean;
}

interface EdgeAttrs {
  size: number;
  color: string;
  kind: RefKind;
  paths: string[];
  count: number;
}

function nodeAttrs(n: GraphNode, root: boolean, x: number, y: number): NodeAttrs {
  return {
    label: nodeLabel(n),
    size: nodeSize(n, root),
    color: n.status === 'ok' ? groupColor(n.group) : GHOST_COLOR,
    x,
    y,
    sno: n.sno,
    info: n,
    forceLabel: root,
  };
}

function edgeKey(e: { kind: RefKind; src: number; dst: number }): string {
  return `${e.kind}:${e.src}>${e.dst}`;
}

function addSlice(graph: Graph<NodeAttrs, EdgeAttrs>, slice: GraphSlice, center?: { x: number; y: number }): string[] {
  const added: string[] = [];
  const rings = new Map<number, GraphNode[]>();
  for (const n of slice.nodes) {
    if (graph.hasNode(String(n.sno))) continue;
    const ring = rings.get(n.depth) ?? [];
    ring.push(n);
    rings.set(n.depth, ring);
  }
  for (const [depth, nodes] of rings) {
    nodes.forEach((n, i) => {
      const angle = (2 * Math.PI * i) / nodes.length + depth * 0.7;
      const r = center ? 2 + Math.random() * 3 : depth * 10 + Math.random();
      graph.addNode(
        String(n.sno),
        nodeAttrs(n, !center && n.depth === 0, (center?.x ?? 0) + r * Math.cos(angle), (center?.y ?? 0) + r * Math.sin(angle)),
      );
      added.push(String(n.sno));
    });
  }
  addEdges(graph, slice);
  return added;
}

/** Adds the slice's links between nodes already drawn; returns the keys of the new ones. */
function addEdges(graph: Graph<NodeAttrs, EdgeAttrs>, slice: GraphSlice): string[] {
  const added: string[] = [];
  for (const e of slice.edges) {
    const key = edgeKey(e);
    const [s, d] = [String(e.src), String(e.dst)];
    if (graph.hasEdge(key) || !graph.hasNode(s) || !graph.hasNode(d)) continue;
    graph.addDirectedEdgeWithKey(key, s, d, {
      size: e.count > 1 ? 1.6 : 1,
      color: e.kind === 'gbid' ? GBID_COLOR : '',
      kind: e.kind,
      paths: e.paths,
      count: e.count,
    });
    added.push(key);
  }
  return added;
}

function pinnedCount(graph: Graph<NodeAttrs, EdgeAttrs>): number {
  let n = 0;
  graph.forEachNode((_, a) => {
    if (a.fixed) n += 1;
  });
  return n;
}

/** A found (or not found) chain and what showing it added to the graph. */
interface PathView {
  result: PathResult;
  /** The text the target was asked for with. */
  target: string;
  avoid: number[];
  addedNodes: string[];
  addedEdges: string[];
}

/** Runs ForceAtlas2 for a number of frames. Returns a function that stops it. */
function animateLayout(graph: Graph, renderer: { refresh: () => void }, frames: number): () => void {
  const settings = forceAtlas2.inferSettings(graph);
  settings.barnesHutOptimize = graph.order > 400;
  settings.adjustSizes = false;
  settings.slowDown = 4;
  const perFrame = graph.order > 4000 ? 1 : graph.order > 1000 ? 3 : 8;
  let frame = 0;
  let raf = 0;
  const step = () => {
    forceAtlas2.assign(graph, { iterations: perFrame, settings });
    renderer.refresh();
    frame += 1;
    if (frame < frames) raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  return () => cancelAnimationFrame(raf);
}

function selInfoLabel(graph: Graph<NodeAttrs, EdgeAttrs> | null, key: string): string | null {
  return graph?.hasNode(key) ? graph.getNodeAttribute(key, 'label') : null;
}

export function GraphView({
  buildId,
  rootSno,
  rootName,
  onOpen,
}: {
  buildId: string;
  rootSno: number;
  rootName?: string;
  onOpen: (sno: number) => void;
}) {
  const styles = useStyles();
  const { dark } = useThemeMode();
  const [depth, setDepth] = useState(DEFAULTS.depth);
  const [direction, setDirection] = useState<GraphDirection>(DEFAULTS.direction);
  const [hideArt, setHideArt] = useState(DEFAULTS.hideArt);
  const [maxNodes, setMaxNodes] = useState(DEFAULTS.maxNodes);
  const [kinds, setKinds] = useState<RefKind[]>(['sno', 'gbid']);
  const [groups, setGroups] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [find, setFind] = useState('');
  const [pinned, setPinned] = useState(0);
  const [pathOpen, setPathOpen] = useState(false);
  const [pathTarget, setPathTarget] = useState('');
  const [pathBusy, setPathBusy] = useState(false);
  const [path, setPath] = useState<PathView | null>(null);
  const [restored, setRestored] = useState(false);
  const queryClient = useQueryClient();

  const containerRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<Graph<NodeAttrs, EdgeAttrs> | null>(null);
  const rendererRef = useRef<Sigma<NodeAttrs, EdgeAttrs> | null>(null);
  const hoveredRef = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const stopLayoutRef = useRef<(() => void) | null>(null);
  const expansions = useRef(new Map<string, string[]>());
  /** Nodes and links of the chain on show (drawn in PATH_COLOR). */
  const pathRef = useRef<{ nodes: Set<string>; edges: Set<string> } | null>(null);

  const request: GraphRequest = useMemo(
    () => ({ root: rootSno, depth, direction, maxNodes, groups, hideArt, hubLimit: 300, kinds }),
    [rootSno, depth, direction, maxNodes, groups, hideArt, kinds],
  );
  // A layout saved for this file brings its settings back before the first slice is asked for.
  const layoutKey = `${buildId}:${rootSno}`;
  const layoutQuery = useQuery({
    queryKey: ['graphLayout', buildId, rootSno],
    queryFn: async () => readLayout(await graphLayoutLoad(buildId, rootSno)),
  });
  const saved = layoutQuery.data ?? null;
  const savedRef = useRef<SavedLayout | null>(null);
  savedRef.current = saved;
  const [appliedFor, setAppliedFor] = useState<string | null>(null);
  useEffect(() => {
    if (layoutQuery.isPending || appliedFor === layoutKey) return;
    if (saved) {
      const r = saved.request;
      setDepth(r.depth);
      setDirection(r.direction);
      setMaxNodes(r.maxNodes);
      setGroups(r.groups);
      setHideArt(r.hideArt);
      setKinds(r.kinds);
    }
    setAppliedFor(layoutKey);
  }, [layoutQuery.isPending, saved, appliedFor, layoutKey]);
  const settings: LayoutRequest = useMemo(
    () => ({ depth, direction, maxNodes, groups, hideArt, kinds }),
    [depth, direction, maxNodes, groups, hideArt, kinds],
  );
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const { data, isFetching, error } = useQuery({
    queryKey: ['graph', buildId, request],
    queryFn: () => graphSlice(buildId, request),
    placeholderData: keepPreviousData,
    enabled: appliedFor === layoutKey,
  });
  const { data: allGroups } = useQuery({ queryKey: ['groups', buildId], queryFn: () => groupCounts(buildId) });
  useBusyTask(isFetching ? { title: 'Walking references', detail: `${depth} level${depth === 1 ? '' : 's'} deep` } : null);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  const relayout = useCallback((frames = 90, reframe = false) => {
    const graph = graphRef.current;
    const renderer = rendererRef.current;
    if (!graph || !renderer) return;
    stopLayoutRef.current?.();
    // Dragging fixes the frame so the graph doesn't jump; laying out again lets it fit the nodes again.
    if (reframe) renderer.setCustomBBox(null);
    stopLayoutRef.current = animateLayout(graph, renderer, frames);
  }, []);

  // (Re)build the renderer whenever a new slice arrives or the theme changes.
  useEffect(() => {
    const container = containerRef.current;
    if (!data || !container) return;
    const graph = new Graph<NodeAttrs, EdgeAttrs>({ type: 'directed', multi: true });
    const layout = savedRef.current;
    const useSaved = !!layout && sameRequest(layout.request, settingsRef.current);
    if (layout && useSaved) {
      graph.import(layout.graph as unknown as SerializedGraph<NodeAttrs, EdgeAttrs>);
      expansions.current = new Map(layout.expansions.filter(([k]) => graph.hasNode(k)));
    } else {
      addSlice(graph, data);
      expansions.current = new Map();
    }
    pathRef.current = null;
    setPath(null);
    setPinned(pinnedCount(graph));
    setRestored(useSaved);
    graphRef.current = graph;
    // Opaque colours only: the WebGL canvas is transparent with premultiplied alpha, so translucent
    // colours would come out brighter than asked for.
    const edgeColor = dark ? '#5c5c5c' : '#b8b8b8';
    const faded = dark ? '#3c3c3c' : '#dedede';
    const strong = dark ? '#d8d8d8' : '#3a3a3a';
    const renderer = new Sigma<NodeAttrs, EdgeAttrs>(graph, container, {
      defaultEdgeType: 'arrow',
      renderEdgeLabels: false,
      enableEdgeEvents: true,
      zIndex: true,
      labelFont: "'Segoe UI Variable Text', 'Segoe UI', sans-serif",
      labelSize: 12,
      labelWeight: '500',
      labelColor: { color: dark ? '#e8e8e8' : '#1f1f1f' },
      labelRenderedSizeThreshold: 6,
      labelDensity: 0.6,
      minCameraRatio: 0.02,
      maxCameraRatio: 8,
      defaultDrawNodeHover: hoverDrawer(dark),
      nodeReducer: (node, attrs) => {
        const focus = hoveredRef.current ?? selectedRef.current;
        const out: Partial<NodeDisplayData> & NodeAttrs = { ...attrs };
        if (node === selectedRef.current) out.highlighted = true;
        if (pathRef.current?.nodes.has(node)) {
          // The chain stays on show whatever is selected.
          out.forceLabel = true;
          out.zIndex = 1;
          return out;
        }
        if (!focus) return out;
        if (node === focus || graph.areNeighbors(node, focus)) {
          out.zIndex = 1;
          return out;
        }
        out.color = faded;
        out.label = '';
        out.zIndex = 0;
        return out;
      },
      edgeReducer: (edge, attrs) => {
        const focus = hoveredRef.current ?? selectedRef.current;
        const out = { ...attrs, color: attrs.color || edgeColor } as EdgeAttrs & { hidden?: boolean; zIndex?: number };
        if (pathRef.current?.edges.has(edge)) {
          // The chain stays on show whatever is selected.
          out.color = PATH_COLOR;
          out.size = attrs.size * 2.6;
          out.zIndex = 2;
          return out;
        }
        if (!focus) return out;
        if (graph.hasExtremity(edge, focus)) {
          out.size = attrs.size * 1.8;
          out.zIndex = 1;
          if (!attrs.color) out.color = strong;
        } else out.hidden = true;
        return out;
      },
    });
    rendererRef.current = renderer;

    renderer.on('enterNode', ({ node }) => {
      hoveredRef.current = node;
      container.style.cursor = 'pointer';
      renderer.refresh({ skipIndexation: true });
    });
    renderer.on('leaveNode', () => {
      hoveredRef.current = null;
      container.style.cursor = '';
      renderer.refresh({ skipIndexation: true });
    });
    renderer.on('clickNode', ({ node }) => {
      selectedRef.current = node;
      setSelected(node);
      renderer.refresh({ skipIndexation: true });
    });
    renderer.on('clickStage', () => {
      selectedRef.current = null;
      setSelected(null);
      renderer.refresh({ skipIndexation: true });
    });
    renderer.on('doubleClickNode', ({ node, preventSigmaDefault }) => {
      preventSigmaDefault();
      void toggleExpand(node);
    });
    renderer.on('enterEdge', ({ edge, event }) => {
      const a = graph.getEdgeAttributes(edge);
      const [s, d] = graph.extremities(edge);
      const text = `${graph.getNodeAttribute(s, 'label')} → ${graph.getNodeAttribute(d, 'label')}${
        a.kind === 'gbid' ? ' (GBID)' : ''
      }\n${a.paths.slice(0, 8).join('\n')}${a.paths.length > 8 ? `\n+${a.paths.length - 8} more` : ''}`;
      setTip({ x: event.x + 12, y: event.y + 12, text });
    });
    renderer.on('leaveEdge', () => setTip(null));

    // Dragging a node moves it and pins it there (the layout then leaves it alone).
    let dragged: string | null = null;
    let moved = false;
    renderer.on('downNode', ({ node }) => {
      dragged = node;
      moved = false;
    });
    renderer.on('moveBody', ({ event }) => {
      if (!dragged) return;
      if (!moved) {
        moved = true;
        stopLayoutRef.current?.();
        if (!renderer.getCustomBBox()) renderer.setCustomBBox(renderer.getBBox());
      }
      const pos = renderer.viewportToGraph(event);
      graph.mergeNodeAttributes(dragged, { x: pos.x, y: pos.y });
      event.preventSigmaDefault();
      event.original.preventDefault();
      event.original.stopPropagation();
    });
    const drop = () => {
      if (dragged && moved && graph.hasNode(dragged)) {
        graph.mergeNodeAttributes(dragged, { fixed: true, forceLabel: true });
        setPinned(pinnedCount(graph));
        setRevision((r) => r + 1);
      }
      dragged = null;
    };
    renderer.on('upNode', drop);
    renderer.on('upStage', drop);

    if (layout && useSaved) {
      renderer.getCamera().setState(layout.camera);
    } else {
      stopLayoutRef.current = animateLayout(graph, renderer, graph.order > 3000 ? 60 : 120);
    }
    if (selectedRef.current && !graph.hasNode(selectedRef.current)) {
      selectedRef.current = null;
      setSelected(null);
    }
    setRevision((r) => r + 1);
    return () => {
      stopLayoutRef.current?.();
      renderer.kill();
      rendererRef.current = null;
      graphRef.current = null;
    };
    // toggleExpand reads refs only; leaving it out avoids rebuilding the renderer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, dark]);

  /** Double-click: add the node's neighbours (one level); again: remove what that added. */
  const toggleExpand = useCallback(
    async (node: string) => {
      const graph = graphRef.current;
      if (!graph || !graph.hasNode(node)) return;
      const added = expansions.current.get(node);
      if (added) {
        const remove = (keys: string[]) => {
          for (const k of keys) {
            const nested = expansions.current.get(k);
            if (nested) {
              expansions.current.delete(k);
              remove(nested);
            }
            if (graph.hasNode(k) && graph.getNodeAttribute(k, 'info').depth !== 0) graph.dropNode(k);
          }
        };
        expansions.current.delete(node);
        remove(added);
        rendererRef.current?.refresh();
        setRevision((r) => r + 1);
        return;
      }
      const sno = graph.getNodeAttribute(node, 'sno');
      try {
        const slice = await graphSlice(buildId, { ...request, root: sno, depth: 1, maxNodes: 500, hubLimit: 0 });
        if (graphRef.current !== graph) return;
        const center = { x: graph.getNodeAttribute(node, 'x'), y: graph.getNodeAttribute(node, 'y') };
        const keys = addSlice(graph, slice, center);
        if (keys.length > 0) expansions.current.set(node, keys);
        setNotice(keys.length === 0 ? 'Nothing new to add from this node.' : slice.truncated ? 'Added the first 500 neighbours.' : null);
        relayout(40);
        setRevision((r) => r + 1);
      } catch (e) {
        setNotice(String(e));
      }
    },
    [buildId, request, relayout],
  );

  /** Selects a node and moves the camera to it. */
  const focusNode = useCallback((key: string) => {
    const renderer = rendererRef.current;
    const graph = graphRef.current;
    if (!renderer || !graph?.hasNode(key)) return;
    selectedRef.current = key;
    setSelected(key);
    const d = renderer.getNodeDisplayData(key);
    const camera = renderer.getCamera();
    if (d) void camera.animate({ x: d.x, y: d.y, ratio: Math.min(camera.ratio, 0.4) }, { duration: 450 });
    renderer.refresh({ skipIndexation: true });
  }, []);

  const searchItems = useMemo(() => {
    const graph = graphRef.current;
    if (!graph) return [];
    return graph.mapNodes((key, a) => ({ key, label: a.label, name: a.info.name, sno: a.sno, group: a.info.group }));
    // The graph is mutable; `revision` bumps whenever its nodes change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, data]);
  const found = useMemo(() => matchNodes(searchItems, find), [searchItems, find]);

  /** Takes the chain on show off the graph, with the nodes and links only it brought in. */
  const clearPath = useCallback((view: PathView | null) => {
    const graph = graphRef.current;
    pathRef.current = null;
    setPath(null);
    if (!graph || !view) return;
    for (const e of view.addedEdges) if (graph.hasEdge(e)) graph.dropEdge(e);
    for (const n of view.addedNodes) {
      const expanded = [...expansions.current.values()].some((keys) => keys.includes(n));
      if (graph.hasNode(n) && !expanded && !expansions.current.has(n) && !graph.getNodeAttribute(n, 'fixed')) graph.dropNode(n);
    }
    rendererRef.current?.refresh();
    setRevision((r) => r + 1);
  }, []);

  /** Draws a found chain: nodes not on the graph yet go on from their neighbours, links get PATH_COLOR. */
  const showPath = useCallback(
    (result: PathResult, target: string, avoid: number[], previous: PathView | null) => {
      clearPath(previous);
      const graph = graphRef.current;
      if (!graph) return;
      const view: PathView = { result, target, avoid, addedNodes: [], addedEdges: [] };
      if (result.outcome === 'found') {
        const chain = result.path.map(String);
        const known = new Map<string, { x: number; y: number }>();
        graph.forEachNode((k, a) => known.set(k, { x: a.x, y: a.y }));
        const placed = placeChain(chain, known);
        for (const n of result.slice.nodes) {
          const key = String(n.sno);
          if (graph.hasNode(key)) continue;
          const p = placed.get(key) ?? { x: 0, y: 0 };
          graph.addNode(key, nodeAttrs({ ...n, depth: -1 }, false, p.x, p.y));
          view.addedNodes.push(key);
        }
        view.addedEdges = addEdges(graph, result.slice);
        const steps = new Set<string>();
        for (let i = 1; i < chain.length; i++) {
          for (const e of result.slice.edges) {
            const [s, d] = [String(e.src), String(e.dst)];
            if ((s === chain[i - 1] && d === chain[i]) || (s === chain[i] && d === chain[i - 1])) steps.add(edgeKey(e));
          }
        }
        pathRef.current = { nodes: new Set(chain), edges: steps };
        rendererRef.current?.refresh();
        // Let new chain nodes settle in among the others.
        if (view.addedNodes.length > 0) relayout(45);
      }
      setPath(view);
      setRevision((r) => r + 1);
    },
    [clearPath, relayout],
  );

  const findPath = async (target: string, avoid: number[] = []) => {
    const text = target.trim();
    if (!text) return;
    setPathBusy(true);
    try {
      const resolved = await resolveEntity(buildId, text);
      const to = resolved ?? (/^\d+$/.test(text) ? Number(text) : null);
      if (to === null) {
        setNotice(`Nothing called "${text}" in this build.`);
        return;
      }
      const from = path?.result.from ?? (selectedRef.current ? Number(selectedRef.current) : rootSno);
      const result = await graphPath(buildId, { from, to, direction, hideArt, hubLimit: 1000, kinds, avoid, maxLinks: 8 });
      showPath(result, text, avoid, path);
    } catch (e) {
      setNotice(String(e));
    } finally {
      setPathBusy(false);
    }
  };

  const unpinAll = () => {
    const graph = graphRef.current;
    if (!graph) return;
    graph.forEachNode((k, a) => {
      if (a.fixed) graph.mergeNodeAttributes(k, { fixed: false, forceLabel: a.info.depth === 0 && a.sno === rootSno });
    });
    setPinned(0);
    relayout(60, true);
  };

  const setPin = (key: string, on: boolean) => {
    const graph = graphRef.current;
    if (!graph?.hasNode(key)) return;
    const a = graph.getNodeAttributes(key);
    graph.mergeNodeAttributes(key, { fixed: on, forceLabel: on || (a.info.depth === 0 && a.sno === rootSno) });
    setPinned(pinnedCount(graph));
    rendererRef.current?.refresh({ skipIndexation: true });
    setRevision((r) => r + 1);
  };

  const saveLayout = async () => {
    const graph = graphRef.current;
    const renderer = rendererRef.current;
    if (!graph || !renderer) return;
    const layout: SavedLayout = {
      version: 1,
      savedAt: Date.now(),
      request: settings,
      graph: graph.export() as SavedLayout['graph'],
      expansions: [...expansions.current.entries()],
      camera: renderer.getCamera().getState(),
    };
    try {
      await graphLayoutSave(buildId, rootSno, layout);
      queryClient.setQueryData(['graphLayout', buildId, rootSno], layout);
      setRestored(true);
      setNotice('Saved this layout. It comes back whenever this file\'s graph opens with the same settings.');
    } catch (e) {
      setNotice(String(e));
    }
  };

  const forgetLayout = async () => {
    try {
      await graphLayoutDelete(buildId, rootSno);
      queryClient.setQueryData(['graphLayout', buildId, rootSno], null);
      setRestored(false);
      setNotice('Forgot the saved layout.');
    } catch (e) {
      setNotice(String(e));
    }
  };

  /** The view as SVG: what's on screen, at screen size. */
  const svgText = (): string | null => {
    const renderer = rendererRef.current;
    const graph = graphRef.current;
    if (!renderer || !graph) return null;
    const { width, height } = renderer.getDimensions();
    const edgeColor = dark ? '#5c5c5c' : '#b8b8b8';
    const chain = pathRef.current;
    const at = (key: string) => {
      const d = renderer.getNodeDisplayData(key);
      if (!d) return null;
      const p = renderer.framedGraphToViewport({ x: d.x, y: d.y });
      return { x: p.x, y: p.y, r: renderer.scaleSize(d.size) };
    };
    const nodes = graph.mapNodes((key, a) => {
      const v = at(key) ?? { x: -1e6, y: -1e6, r: 0 };
      const onChain = chain?.nodes.has(key);
      return {
        x: v.x,
        y: v.y,
        r: v.r,
        color: a.color,
        label: a.forceLabel || onChain || v.r >= 6 ? a.label : undefined,
        ring: onChain ? PATH_COLOR : a.fixed ? PIN_RING : undefined,
      };
    });
    const edges = graph.mapEdges((key, a, s, t) => {
      const vs = at(s);
      const vt = at(t);
      const onChain = chain?.edges.has(key);
      return {
        x1: vs?.x ?? -1e6,
        y1: vs?.y ?? -1e6,
        x2: vt?.x ?? -1e6,
        y2: vt?.y ?? -1e6,
        color: onChain ? PATH_COLOR : a.color || edgeColor,
        width: Math.max(0.6, renderer.scaleSize(a.size) * (onChain ? 2.6 : 1)),
        targetR: vt?.r ?? 0,
      };
    });
    return buildSvg({
      width,
      height,
      background: dark ? '#1f1f1f' : '#ffffff',
      labelColor: dark ? '#e8e8e8' : '#1f1f1f',
      font: "'Segoe UI', sans-serif",
      title: `${rootName ?? `SNO ${rootSno}`} graph`,
      nodes,
      edges,
    });
  };

  const saveSvg = async () => {
    try {
      const svg = svgText();
      if (!svg) return;
      const saved = await saveFile(new TextEncoder().encode(svg), `${rootName ?? `sno-${rootSno}`} graph.svg`, 'svg');
      if (saved) setNotice(`Saved ${saved}`);
    } catch (e) {
      setNotice(String(e));
    }
  };

  const exportBlob = async () => {
    const renderer = rendererRef.current;
    if (!renderer) return null;
    const { width, height } = renderer.getDimensions();
    return toBlob(renderer as unknown as Sigma, {
      format: 'png',
      backgroundColor: dark ? '#1f1f1f' : '#ffffff',
      width: width * 2,
      height: height * 2,
      sigmaSettings: { labelSize: 24, labelRenderedSizeThreshold: 10 },
    });
  };

  const savePicture = async () => {
    try {
      const blob = await exportBlob();
      if (!blob) return;
      const path = await savePng(new Uint8Array(await blob.arrayBuffer()), `${rootName ?? `sno-${rootSno}`} graph.png`);
      if (path) setNotice(`Saved ${path}`);
    } catch (e) {
      setNotice(String(e));
    }
  };

  const copyPicture = async () => {
    try {
      const blob = await exportBlob();
      if (!blob) return;
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      setNotice('Copied the graph image.');
    } catch (e) {
      setNotice(String(e));
    }
  };

  const notebookBlocks = async (): Promise<NewBlock[]> => {
    const blob = await exportBlob();
    if (!blob) throw new Error('The graph isn’t drawn yet.');
    const title = `${rootName ?? `SNO ${rootSno}`} graph`;
    const blocks: NewBlock[] = [await imageBlock(blob, title)];
    if (path && path.result.outcome === 'found') {
      const ends = (sno: number) => {
        const n = path.result.slice.nodes.find((x) => x.sno === sno);
        return n?.name ?? `SNO ${sno}`;
      };
      blocks.push({
        type: 'code',
        language: 'text',
        caption: `Reference chain from ${ends(path.result.from)} to ${ends(path.result.to)}`,
        code: pathText(path.result, plainText),
      });
    }
    return blocks;
  };

  const graph = graphRef.current;
  const selInfo = selected && graph?.hasNode(selected) ? graph.getNodeAttribute(selected, 'info') : null;
  const legend = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of data?.nodes ?? []) counts.set(n.group ?? '?', (counts.get(n.group ?? '?') ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  }, [data]);

  const edgesOf = (node: string) => {
    if (!graph) return [];
    return graph.edges(node).slice(0, 60).map((e) => {
      const [s, d] = graph.extremities(e);
      const a = graph.getEdgeAttributes(e);
      const other = s === node ? d : s;
      return { key: e, out: s === node, other, label: graph.getNodeAttribute(other, 'label'), ...a };
    });
  };

  return (
    <div className={styles.wrap}>
      <div className={styles.toolbar}>
        <Dropdown
          className={styles.small}
          aria-label="Depth"
          value={`Depth ${depth}`}
          selectedOptions={[String(depth)]}
          onOptionSelect={(_, d) => setDepth(Number(d.optionValue))}
        >
          {[1, 2, 3].map((d) => (
            <Option key={d} value={String(d)} text={`Depth ${d}`}>
              Depth {d}
            </Option>
          ))}
        </Dropdown>
        <Dropdown
          className={styles.small}
          aria-label="Direction"
          value={{ out: 'References', in: 'Referenced by', both: 'Both ways' }[direction]}
          selectedOptions={[direction]}
          onOptionSelect={(_, d) => setDirection(d.optionValue as GraphDirection)}
        >
          <Option value="out">References</Option>
          <Option value="in">Referenced by</Option>
          <Option value="both">Both ways</Option>
        </Dropdown>
        <Combobox
          className={styles.groups}
          aria-label="Groups"
          multiselect
          placeholder="All groups"
          value={groups.join(', ')}
          selectedOptions={groups}
          onOptionSelect={(_, d) => setGroups(d.selectedOptions)}
        >
          {(allGroups ?? []).map((g) => (
            <Option key={g.group} value={g.group} text={g.group}>
              {g.group} ({formatCount(g.files)})
            </Option>
          ))}
        </Combobox>
        <Checkbox
          label="SNO"
          checked={kinds.includes('sno')}
          onChange={(_, d) => setKinds(d.checked ? [...new Set<RefKind>([...kinds, 'sno'])] : kinds.filter((k) => k !== 'sno'))}
        />
        <Checkbox
          label="GBID"
          checked={kinds.includes('gbid')}
          onChange={(_, d) => setKinds(d.checked ? [...new Set<RefKind>([...kinds, 'gbid'])] : kinds.filter((k) => k !== 'gbid'))}
        />
        <Switch label="Hide art" checked={hideArt} onChange={(_, d) => setHideArt(d.checked)} />
        <Dropdown
          className={styles.small}
          aria-label="Node limit"
          value={`${formatCount(maxNodes)} nodes`}
          selectedOptions={[String(maxNodes)]}
          onOptionSelect={(_, d) => setMaxNodes(Number(d.optionValue))}
        >
          {[500, 2000, 5000, 20000].map((n) => (
            <Option key={n} value={String(n)} text={`${formatCount(n)} nodes`}>
              {formatCount(n)} nodes
            </Option>
          ))}
        </Dropdown>
        <Tooltip content="Lay out again (pinned files stay put)" relationship="label">
          <Button icon={<ArrowMaximizeRegular />} onClick={() => relayout(120, true)} />
        </Tooltip>
        <Tooltip content={pinned ? `Unpin all (${pinned})` : 'Drag a file to pin it'} relationship="label">
          <Button icon={<PinOffRegular />} disabled={pinned === 0} onClick={unpinAll} />
        </Tooltip>
        <Button
          icon={<ArrowRoutingRegular />}
          appearance={pathOpen ? 'primary' : 'secondary'}
          onClick={() => setPathOpen((o) => !o)}
        >
          Find a path
        </Button>
        <Tooltip content="Save as PNG…" relationship="label">
          <Button icon={<SaveRegular />} onClick={() => void savePicture()} />
        </Tooltip>
        <Tooltip content="Save as SVG…" relationship="label">
          <Button icon={<ShapesRegular />} onClick={() => void saveSvg()} />
        </Tooltip>
        <Tooltip content="Copy image" relationship="label">
          <Button icon={<CopyRegular />} onClick={() => void copyPicture()} />
        </Tooltip>
        <AddToNotebook compact appearance="secondary" newTitle={`Notes on ${rootName ?? `SNO ${rootSno}`}`} make={notebookBlocks} />
        <Tooltip content="Save this layout for this file" relationship="label">
          <Button icon={<BookmarkRegular />} aria-label="Save layout" onClick={() => void saveLayout()} />
        </Tooltip>
        {saved && (
          <Tooltip content="Forget the saved layout" relationship="label">
            <Button icon={<BookmarkOffRegular />} aria-label="Forget saved layout" onClick={() => void forgetLayout()} />
          </Tooltip>
        )}
      </div>
      {pathOpen && (
        <form
          className={styles.pathRow}
          onSubmit={(e) => {
            e.preventDefault();
            void findPath(pathTarget);
          }}
        >
          <Caption1>
            From{' '}
            <strong>
              {selInfoLabel(graphRef.current, path ? String(path.result.from) : (selected ?? String(rootSno))) ?? rootName ?? `SNO ${rootSno}`}
            </strong>{' '}
            ({{ out: 'following references', in: 'following what references it', both: 'links either way' }[direction]}) to
          </Caption1>
          <Input
            className={styles.pathInput}
            aria-label="Path target"
            placeholder="Group/Name, name or SNO id"
            value={pathTarget}
            onChange={(_, d) => setPathTarget(d.value)}
          />
          <Button type="submit" appearance="primary" disabled={pathBusy || !pathTarget.trim()}>
            {pathBusy ? 'Searching…' : 'Find'}
          </Button>
          {path && (
            <Button type="button" onClick={() => clearPath(path)}>
              Clear path
            </Button>
          )}
        </form>
      )}
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{String(error)}</MessageBarBody>
        </MessageBar>
      )}
      <div className={styles.body}>
        <div className={styles.stage}>
          <div ref={containerRef} className={styles.canvas} />
          <div className={styles.overlay}>
            {isFetching && <Spinner size="extra-tiny" />}
            {data && (
              <Caption1 className={styles.muted}>
                {formatCount(data.nodes.length)} files · {formatCount(data.edges.length)} links · {data.elapsedMs.toFixed(0)} ms
                {data.truncated && ` · limited to ${formatCount(maxNodes)} files`}
                {graph && graph.order !== data.nodes.length && ` · showing ${formatCount(graph.order)}`}
                {restored && ' · saved layout'}
              </Caption1>
            )}
          </div>
          {notice && (
            <div className={styles.notice} role="status">
              <Caption1>{notice}</Caption1>
              <Button size="small" appearance="transparent" aria-label="Dismiss" icon={<DismissRegular />} onClick={() => setNotice(null)} />
            </div>
          )}
          {tip && (
            <div className={styles.tip} style={{ left: tip.x, top: tip.y }}>
              {tip.text}
            </div>
          )}
        </div>
        <div className={styles.side}>
          <Combobox
            aria-label="Find in graph"
            placeholder="Find in this graph"
            freeform
            expandIcon={<SearchRegular />}
            value={find}
            onChange={(e) => setFind(e.target.value)}
            onOptionSelect={(_, d) => {
              if (d.optionValue) focusNode(d.optionValue);
              setFind(d.optionText ?? '');
            }}
          >
            {found.map((n) => (
              <Option key={n.key} value={n.key} text={n.label}>
                {n.label} <span className={styles.muted}>· {n.group ?? '?'}</span>
              </Option>
            ))}
          </Combobox>
          {path && (
            <div className={styles.section}>
              <Subtitle2>Path</Subtitle2>
              {path.result.outcome === 'found' ? (
                <>
                  <Caption1 className={styles.muted}>
                    {path.result.path.length - 1} {path.result.path.length === 2 ? 'link' : 'links'} · reached{' '}
                    {formatCount(path.result.visited)} files in {path.result.elapsedMs.toFixed(0)} ms
                  </Caption1>
                  <div className={styles.chain}>
                    {path.result.path.map((sno, i) => {
                      const key = String(sno);
                      const n = path.result.slice.nodes.find((x) => x.sno === sno);
                      const next = path.result.path[i + 1];
                      const link =
                        next === undefined
                          ? null
                          : path.result.slice.edges.find((e) => e.src === sno && e.dst === next) ??
                            path.result.slice.edges.find((e) => e.src === next && e.dst === sno);
                      return (
                        <div key={key}>
                          <button type="button" className={styles.link} onClick={() => focusNode(key)}>
                            {n ? nodeLabel(n) : `SNO ${sno}`}
                          </button>
                          <span className={styles.muted}> · {n?.group ?? '?'}</span>
                          {link && (
                            <div className={`${styles.chainStep} ${styles.mono}`}>
                              <span className={styles.muted}>
                                {link.src === sno ? '↓ ' : '↑ '}
                                {link.paths[0]}
                                {link.kind === 'gbid' ? ' (GBID)' : ''}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : (
                <Caption1>
                  {path.result.outcome === 'noPath'
                    ? `No chain to "${path.target}"${path.avoid.length ? ' that avoids the earlier ones' : ''}. Try Both ways, turning Hide art off, or the other direction.`
                    : `No chain of 8 links or fewer to "${path.target}" (reached ${formatCount(path.result.visited)} files).`}
                  {path.result.hubsSkipped > 0 && ` ${formatCount(path.result.hubsSkipped)} heavily linked files weren't walked through.`}
                </Caption1>
              )}
              <div className={styles.actions}>
                {path.result.outcome === 'found' && path.result.path.length > 2 && (
                  <Button
                    size="small"
                    icon={<ArrowRepeatAllRegular />}
                    disabled={pathBusy}
                    onClick={() => void findPath(path.target, [...path.avoid, ...path.result.path.slice(1, -1)])}
                  >
                    Another path
                  </Button>
                )}
                <Button size="small" icon={<DismissRegular />} onClick={() => clearPath(path)}>
                  Clear
                </Button>
              </div>
            </div>
          )}
          {selInfo && selected ? (
            <>
              <Subtitle2>{selInfo.display ?? selInfo.name ?? `SNO ${selInfo.sno}`}</Subtitle2>
              <Caption1 className={styles.mono}>
                {selInfo.group ?? '?'}/{selInfo.name ?? '?'} · SNO {selInfo.sno}
              </Caption1>
              <Caption1 className={styles.muted}>
                {STATUS_TEXT[selInfo.status] ?? selInfo.status} ·{' '}
                {selInfo.depth === 0
                  ? 'the starting file'
                  : selInfo.depth < 0
                    ? 'added by a path'
                    : `${selInfo.depth} ${selInfo.depth === 1 ? 'step' : 'steps'} from the start`}{' '}
                · referenced by{' '}
                {formatCount(selInfo.inDeg)} · references {formatCount(selInfo.outDeg)}
                {selInfo.capped && ' · not fully expanded'}
              </Caption1>
              <div className={styles.actions}>
                <Button size="small" icon={<OpenRegular />} disabled={selInfo.status !== 'ok'} onClick={() => onOpen(selInfo.sno)}>
                  Open
                </Button>
                <Button
                  size="small"
                  icon={expansions.current.has(selected) ? <ArrowMinimizeRegular /> : <ArrowExpandRegular />}
                  disabled={selInfo.status !== 'ok'}
                  onClick={() => void toggleExpand(selected)}
                >
                  {expansions.current.has(selected) ? 'Collapse' : 'Expand'}
                </Button>
                <Button
                  size="small"
                  icon={graph?.getNodeAttribute(selected, 'fixed') ? <PinOffRegular /> : <PinRegular />}
                  onClick={() => setPin(selected, !graph?.getNodeAttribute(selected, 'fixed'))}
                >
                  {graph?.getNodeAttribute(selected, 'fixed') ? 'Unpin' : 'Pin'}
                </Button>
              </div>
              <div className={styles.edgeList}>
                {edgesOf(selected).map((e) => (
                  <div key={e.key} className={styles.edge}>
                    <span className={styles.muted}>{e.out ? '→ ' : '← '}</span>
                    <button
                      type="button"
                      className={styles.link}
                      onClick={() => {
                        selectedRef.current = e.other;
                        setSelected(e.other);
                        rendererRef.current?.refresh({ skipIndexation: true });
                      }}
                    >
                      {e.label}
                    </button>
                    {e.kind === 'gbid' && <span className={styles.muted}> (GBID)</span>}
                    <div className={styles.mono}>
                      <span className={styles.muted}>{e.paths.slice(0, 3).join('  ')}</span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <Body1 className={styles.muted}>
                Click a file to see its links and field paths. Double-click to expand or collapse it. Drag a file to pin it
                in place. Scroll to zoom, drag the background to pan.
              </Body1>
              <div className={styles.legend}>
                {legend.map(([g, n]) => (
                  <span key={g} className={styles.legendItem}>
                    <span className={styles.dot} style={{ backgroundColor: groupColor(g === '?' ? null : g) }} />
                    <Caption1>
                      {g} ({formatCount(n)})
                    </Caption1>
                  </span>
                ))}
                <span className={styles.legendItem}>
                  <span className={styles.dot} style={{ backgroundColor: GBID_COLOR }} />
                  <Caption1>GBID link</Caption1>
                </span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default GraphView;
