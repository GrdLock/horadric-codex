// Reference graph around one file: a slice from Rust (breadth-first, capped), drawn with sigma (WebGL) and
// laid out with ForceAtlas2 a few iterations per frame so the window stays responsive.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Checkbox,
  Combobox,
  Dropdown,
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
  CopyRegular,
  DismissRegular,
  OpenRegular,
  SaveRegular,
} from '@fluentui/react-icons';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Graph from 'graphology';
import forceAtlas2 from 'graphology-layout-forceatlas2';
import Sigma from 'sigma';
import type { Settings } from 'sigma/settings';
import type { NodeDisplayData, PartialButFor } from 'sigma/types';
import { toBlob } from '@sigma/export-image';
import {
  graphSlice,
  groupCounts,
  savePng,
  type GraphDirection,
  type GraphNode,
  type GraphRequest,
  type GraphSlice,
  type RefKind,
} from '../api';
import { formatCount } from '../format';
import { GHOST_COLOR, groupColor, STATUS_TEXT } from '../groups';
import { useThemeMode } from '../theme';
import { useBusyTask } from '../busy/Busy';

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
  },
  muted: { color: tokens.colorNeutralForeground3 },
  mono: { fontFamily: tokens.fontFamilyMonospace, wordBreak: 'break-all' },
  actions: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
  legend: { display: 'flex', flexWrap: 'wrap', gap: '4px 12px' },
  legendItem: { display: 'inline-flex', alignItems: 'center', gap: '4px' },
  dot: { width: '9px', height: '9px', borderRadius: '50%' },
  edgeList: { display: 'flex', flexDirection: 'column', gap: '4px' },
  edge: { fontSize: tokens.fontSizeBase200 },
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
}

interface EdgeAttrs {
  size: number;
  color: string;
  kind: RefKind;
  paths: string[];
  count: number;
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
      const ok = n.status === 'ok';
      graph.addNode(String(n.sno), {
        label: nodeLabel(n),
        size: nodeSize(n, !center && n.depth === 0),
        color: ok ? groupColor(n.group) : GHOST_COLOR,
        x: (center?.x ?? 0) + r * Math.cos(angle),
        y: (center?.y ?? 0) + r * Math.sin(angle),
        sno: n.sno,
        info: n,
        forceLabel: !center && n.depth === 0,
      });
      added.push(String(n.sno));
    });
  }
  for (const e of slice.edges) {
    const key = `${e.kind}:${e.src}>${e.dst}`;
    const [s, d] = [String(e.src), String(e.dst)];
    if (graph.hasEdge(key) || !graph.hasNode(s) || !graph.hasNode(d)) continue;
    graph.addDirectedEdgeWithKey(key, s, d, {
      size: e.count > 1 ? 1.6 : 1,
      color: e.kind === 'gbid' ? GBID_COLOR : '',
      kind: e.kind,
      paths: e.paths,
      count: e.count,
    });
  }
  return added;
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
  const [, setRevision] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<Graph<NodeAttrs, EdgeAttrs> | null>(null);
  const rendererRef = useRef<Sigma<NodeAttrs, EdgeAttrs> | null>(null);
  const hoveredRef = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const stopLayoutRef = useRef<(() => void) | null>(null);
  const expansions = useRef(new Map<string, string[]>());

  const request: GraphRequest = useMemo(
    () => ({ root: rootSno, depth, direction, maxNodes, groups, hideArt, hubLimit: 300, kinds }),
    [rootSno, depth, direction, maxNodes, groups, hideArt, kinds],
  );
  const { data, isFetching, error } = useQuery({
    queryKey: ['graph', buildId, request],
    queryFn: () => graphSlice(buildId, request),
    placeholderData: keepPreviousData,
  });
  const { data: allGroups } = useQuery({ queryKey: ['groups', buildId], queryFn: () => groupCounts(buildId) });
  useBusyTask(isFetching ? { title: 'Walking references', detail: `${depth} level${depth === 1 ? '' : 's'} deep` } : null);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  const relayout = useCallback((frames = 90) => {
    const graph = graphRef.current;
    const renderer = rendererRef.current;
    if (!graph || !renderer) return;
    stopLayoutRef.current?.();
    stopLayoutRef.current = animateLayout(graph, renderer, frames);
  }, []);

  // (Re)build the renderer whenever a new slice arrives or the theme changes.
  useEffect(() => {
    const container = containerRef.current;
    if (!data || !container) return;
    const graph = new Graph<NodeAttrs, EdgeAttrs>({ type: 'directed', multi: true });
    addSlice(graph, data);
    expansions.current = new Map();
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

    stopLayoutRef.current = animateLayout(graph, renderer, graph.order > 3000 ? 60 : 120);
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
        <Tooltip content="Lay out again" relationship="label">
          <Button icon={<ArrowMaximizeRegular />} onClick={() => relayout(120)} />
        </Tooltip>
        <Tooltip content="Save as PNG…" relationship="label">
          <Button icon={<SaveRegular />} onClick={() => void savePicture()} />
        </Tooltip>
        <Tooltip content="Copy image" relationship="label">
          <Button icon={<CopyRegular />} onClick={() => void copyPicture()} />
        </Tooltip>
      </div>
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
                {graph && graph.order !== data.nodes.length && ` · showing ${formatCount(graph.order)} after expanding`}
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
          {selInfo && selected ? (
            <>
              <Subtitle2>{selInfo.display ?? selInfo.name ?? `SNO ${selInfo.sno}`}</Subtitle2>
              <Caption1 className={styles.mono}>
                {selInfo.group ?? '?'}/{selInfo.name ?? '?'} · SNO {selInfo.sno}
              </Caption1>
              <Caption1 className={styles.muted}>
                {STATUS_TEXT[selInfo.status] ?? selInfo.status} ·{' '}
                {selInfo.depth === 0 ? 'the starting file' : `${selInfo.depth} ${selInfo.depth === 1 ? 'step' : 'steps'} from the start`}{' '}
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
                Click a file to see its links and field paths. Double-click to expand or collapse it. Scroll to zoom, drag
                to pan.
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
