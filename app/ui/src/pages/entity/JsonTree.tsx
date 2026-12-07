// The "Fields" view: a virtualized tree over one export file. Children are fetched a page at a time from
// Rust (which parses only the levels it needs), so even the 79 MB files open instantly.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent } from 'react';
import { Button, Caption1, makeStyles, mergeClasses, Spinner, tokens } from '@fluentui/react-components';
import { ChevronDownRegular, ChevronRightRegular, EyeRegular } from '@fluentui/react-icons';
import { useVirtualizer } from '@tanstack/react-virtual';
import { jsonChildren, type JsonNode } from '../../api';
import { useBusyTask } from '../../busy/Busy';
import { formatCount } from '../../format';
import { openAtOf, RefChip, type OpenAt } from './RefChip';

const PAGE = 500;
const ROW_HEIGHT = 26;
const INDENT = 18;
/** "Expand all" fetches the whole tree in one call; only offered for files up to this size. */
export const EXPAND_ALL_MAX_BYTES = 2 * 1024 * 1024;

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 },
  list: {
    flex: '1 1 auto',
    minHeight: 0,
    overflow: 'auto',
    outline: 'none',
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
  },
  row: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: `${ROW_HEIGHT}px`,
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    paddingRight: '12px',
    cursor: 'default',
    whiteSpace: 'nowrap',
    borderRadius: tokens.borderRadiusMedium,
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  active: { backgroundColor: tokens.colorSubtleBackgroundSelected },
  focus: {
    backgroundColor: tokens.colorBrandBackground2,
    boxShadow: `inset 3px 0 0 ${tokens.colorBrandStroke1}`,
    ':hover': { backgroundColor: tokens.colorBrandBackground2Hover },
  },
  focusInside: { boxShadow: `inset 3px 0 0 ${tokens.colorBrandStroke2}` },
  twisty: {
    width: '16px',
    height: '16px',
    flexShrink: 0,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: tokens.colorNeutralForeground3,
    cursor: 'pointer',
  },
  key: { color: tokens.colorNeutralForeground1, flexShrink: 0 },
  index: { color: tokens.colorNeutralForeground3, flexShrink: 0 },
  muted: { color: tokens.colorNeutralForeground3, flexShrink: 0 },
  summary: {
    color: tokens.colorNeutralForeground2,
    fontFamily: tokens.fontFamilyBase,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  type: { color: tokens.colorNeutralForeground4, fontFamily: tokens.fontFamilyBase, flexShrink: 0 },
  string: { color: tokens.colorPaletteGreenForeground1, overflow: 'hidden', textOverflow: 'ellipsis' },
  number: { color: tokens.colorPaletteBlueForeground2, flexShrink: 0 },
  literal: { color: tokens.colorPaletteBerryForeground1, flexShrink: 0 },
  more: { fontFamily: tokens.fontFamilyBase },
  error: { color: tokens.colorPaletteRedForeground1, fontFamily: tokens.fontFamilyBase },
  chip: { minWidth: 0, overflow: 'hidden', display: 'flex' },
});

interface Entry {
  total: number;
  hidden: number;
  nodes: JsonNode[];
  loading: boolean;
  error?: string;
}

type Row =
  | { type: 'node'; key: string; pointer: string[]; node: JsonNode; depth: number }
  | { type: 'more'; key: string; parent: string[]; depth: number; loaded: number; total: number }
  | { type: 'loading'; key: string; depth: number }
  | { type: 'error'; key: string; depth: number; message: string };

const keyOf = (pointer: string[]) => pointer.join('\u0001');

function isContainer(node: JsonNode) {
  return (node.kind === 'object' || node.kind === 'array') && (node.count ?? 0) > 0;
}

export interface JsonTreeHandle {
  expandAll: () => void;
  collapseAll: () => void;
}

export function JsonTree({
  buildId,
  sno,
  clean,
  onOpen,
  onReady,
  name,
  focus,
  onWatch,
}: {
  /** "Watch this" on the selected value: called with its pointer. */
  onWatch?: (pointer: string[]) => void;
  buildId: string;
  sno: number;
  clean: boolean;
  onOpen: (sno: number, at?: OpenAt) => void;
  /** A node to open the tree at: its parents are expanded, it is scrolled to and highlighted. */
  focus?: string[] | null;
  /** The file's name, for the busy overlay while a big file is read. */
  name?: string;
  /** Receives the expand/collapse controls once the tree exists. */
  onReady?: (handle: JsonTreeHandle) => void;
}) {
  const styles = useStyles();
  const store = useRef(new Map<string, Entry>());
  const generation = useRef(0);
  const [version, bump] = useReducer((x: number) => x + 1, 0);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [active, setActive] = useState(0);
  const [rootHidden, setRootHidden] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const scrollTo = useRef<string | null>(null);

  const load = useCallback(
    async (pointer: string[], offset = 0, depth = 1): Promise<string[]> => {
      const gen = generation.current;
      const k = keyOf(pointer);
      const prev = store.current.get(k);
      if (prev?.loading) return [];
      store.current.set(k, { total: prev?.total ?? 0, hidden: prev?.hidden ?? 0, nodes: prev?.nodes ?? [], loading: true });
      bump();
      try {
        const res = await jsonChildren(buildId, sno, pointer, { offset, limit: PAGE, clean, depth });
        if (gen !== generation.current) return [];
        const before = offset === 0 ? [] : (store.current.get(k)?.nodes ?? []);
        store.current.set(k, { total: res.total, hidden: res.hidden, nodes: [...before, ...res.nodes], loading: false });
        if (pointer.length === 0) setRootHidden(res.hidden);
        // Nested children (when depth > 1) go straight into the store.
        const opened: string[] = [];
        const ingest = (parent: string[], nodes: JsonNode[]) => {
          for (const node of nodes) {
            if (!node.children) continue;
            const p = [...parent, node.key];
            store.current.set(keyOf(p), { total: node.count ?? node.children.length, hidden: 0, nodes: node.children, loading: false });
            opened.push(keyOf(p));
            ingest(p, node.children);
          }
        };
        ingest(pointer, res.nodes);
        bump();
        return opened;
      } catch (e) {
        if (gen === generation.current) {
          store.current.set(k, { total: 0, hidden: 0, nodes: [], loading: false, error: String(e) });
          bump();
        }
        return [];
      }
    },
    [buildId, sno, clean],
  );

  // A new file or mode starts from the top.
  useEffect(() => {
    generation.current += 1;
    store.current = new Map();
    setExpanded(new Set());
    setActive(0);
    void load([]);
  }, [load]);

  // Open the tree at `focus`: fetch each level until it holds the next key, then expand and scroll.
  const focusPath = focus ? keyOf(focus) : null;
  useEffect(() => {
    setFocusKey(null);
    if (!focus || focus.length === 0) return;
    const gen = generation.current;
    const ensure = async (parent: string[], want: string): Promise<boolean> => {
      const k = keyOf(parent);
      for (;;) {
        const e = store.current.get(k);
        const ready = e && !e.loading && !e.error;
        if (ready && e.nodes.some((n) => n.key === want)) return true;
        const loaded = ready ? e.nodes.length : 0;
        if (ready && loaded >= e.total) return false;
        const index = /^\d+$/.test(want) ? Number(want) : 0;
        const limit = Math.min(5000, Math.max(PAGE, index + 21 - loaded));
        const res = await jsonChildren(buildId, sno, parent, { offset: loaded, limit, clean });
        if (gen !== generation.current) return false;
        const before = loaded ? (e?.nodes ?? []) : [];
        store.current.set(k, { total: res.total, hidden: res.hidden, nodes: [...before, ...res.nodes], loading: false });
        if (parent.length === 0) setRootHidden(res.hidden);
        if (res.nodes.length === 0) return false;
      }
    };
    void (async () => {
      try {
        for (let i = 0; i < focus.length; i++) {
          if (!(await ensure(focus.slice(0, i), focus[i]))) return;
        }
      } catch {
        return;
      }
      if (gen !== generation.current) return;
      const keys = focus.map((_, i) => keyOf(focus.slice(0, i + 1)));
      const target = keyOf(focus);
      // the node itself opens too, so its fields show
      if (!store.current.has(target)) await load(focus);
      if (gen !== generation.current) return;
      setExpanded((prev) => new Set([...prev, ...keys]));
      setFocusKey(target);
      scrollTo.current = target;
      bump();
    })();
    // focusPath stands for focus
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusPath, load, buildId, sno, clean]);

  const expandAll = useCallback(() => {
    void load([], 0, 64).then((opened) => setExpanded(new Set(opened)));
  }, [load]);
  const collapseAll = useCallback(() => setExpanded(new Set()), []);
  useEffect(() => onReady?.({ expandAll, collapseAll }), [onReady, expandAll, collapseAll]);

  // Reading the top level of a big file (or expanding all of it) can take a moment.
  const rootLoading = Boolean(store.current.get(keyOf([]))?.loading);
  useBusyTask(rootLoading ? { title: name ? `Reading ${name}` : 'Reading the file' } : null);

  const rows = useMemo(() => {
    void version;
    const out: Row[] = [];
    const walk = (pointer: string[], depth: number) => {
      const entry = store.current.get(keyOf(pointer));
      if (!entry) return;
      if (entry.error) {
        out.push({ type: 'error', key: `${keyOf(pointer)}\u0004`, depth, message: entry.error });
        return;
      }
      if (entry.loading && entry.nodes.length === 0) {
        out.push({ type: 'loading', key: `${keyOf(pointer)}\u0002`, depth });
        return;
      }
      for (const node of entry.nodes) {
        const p = [...pointer, node.key];
        const k = keyOf(p);
        out.push({ type: 'node', key: k, pointer: p, node, depth });
        if (expanded.has(k) && isContainer(node)) walk(p, depth + 1);
      }
      if (entry.nodes.length < entry.total) {
        out.push({ type: 'more', key: `${keyOf(pointer)}\u0003`, parent: pointer, depth, loaded: entry.nodes.length, total: entry.total });
      }
    };
    walk([], 0);
    return out;
  }, [version, expanded]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
    initialRect: { width: 800, height: 600 },
  });

  useEffect(() => {
    const k = scrollTo.current;
    if (!k) return;
    const i = rows.findIndex((r) => r.key === k);
    if (i < 0) return;
    scrollTo.current = null;
    setActive(i);
    virtualizer.scrollToIndex(i, { align: 'start' });
  }, [rows, virtualizer]);

  const toggle = (row: Extract<Row, { type: 'node' }>, open?: boolean) => {
    if (!isContainer(row.node)) return;
    const isOpen = expanded.has(row.key);
    const next = open ?? !isOpen;
    if (next === isOpen) return;
    setExpanded((prev) => {
      const s = new Set(prev);
      if (next) s.add(row.key);
      else s.delete(row.key);
      return s;
    });
    if (next && !store.current.has(row.key)) void load(row.pointer);
  };

  const activate = (row: Row | undefined) => {
    if (!row) return;
    if (row.type === 'more') void load(row.parent, row.loaded);
    else if (row.type === 'node') {
      const link = row.node.link;
      if (link?.sno != null) {
        const at = openAtOf(link);
        if (at) onOpen(link.sno, at);
        else onOpen(link.sno);
      } else toggle(row);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const row = rows[active];
    const move = (to: number) => {
      event.preventDefault();
      const next = Math.max(0, Math.min(rows.length - 1, to));
      setActive(next);
      virtualizer.scrollToIndex(next, { align: 'auto' });
    };
    if (event.key === 'ArrowDown' || event.key === 'j') move(active + 1);
    else if (event.key === 'ArrowUp' || event.key === 'k') move(active - 1);
    else if (event.key === 'PageDown') move(active + 20);
    else if (event.key === 'PageUp') move(active - 20);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(rows.length - 1);
    else if (event.key === 'ArrowRight' && row?.type === 'node') {
      event.preventDefault();
      if (isContainer(row.node) && !expanded.has(row.key)) toggle(row, true);
      else move(active + 1);
    } else if (event.key === 'ArrowLeft' && row?.type === 'node') {
      event.preventDefault();
      if (expanded.has(row.key)) toggle(row, false);
      else {
        // Jump to the parent row.
        const parent = keyOf(row.pointer.slice(0, -1));
        const at = rows.findIndex((r) => r.key === parent);
        if (at >= 0) move(at);
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      activate(row);
    } else if (event.key === ' ' && row?.type === 'node') {
      event.preventDefault();
      toggle(row);
    }
  };

  return (
    <div className={mergeClasses('hc-data', styles.wrap)}>
      {rootHidden > 0 && clean && (
        <Caption1 className={styles.muted}>{formatCount(rootHidden)} header fields (__…) hidden. Turn off “Hide technical fields” to see them.</Caption1>
      )}
      <div
        ref={listRef}
        className={styles.list}
        tabIndex={0}
        role="tree"
        aria-label="Fields"
        aria-activedescendant={rows[active] ? `jt-${active}` : undefined}
        onKeyDown={onKeyDown}
      >
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            const style = {
              transform: `translateY(${item.start}px)`,
              paddingLeft: `${8 + row.depth * INDENT}px`,
            };
            const common = {
              id: `jt-${item.index}`,
              className: mergeClasses(
                styles.row,
                item.index === active && styles.active,
                focusKey !== null && row.key === focusKey && styles.focus,
                focusKey !== null && row.key !== focusKey && row.key.startsWith(`${focusKey}\u0001`) && styles.focusInside,
              ),
              style,
              onMouseDown: () => setActive(item.index),
            };
            if (row.type === 'loading') {
              return (
                <div key={row.key} {...common} role="treeitem">
                  <Spinner size="extra-tiny" label="Loading…" labelPosition="after" />
                </div>
              );
            }
            if (row.type === 'error') {
              return (
                <div key={row.key} {...common} role="treeitem">
                  <span className={styles.error}>{row.message}</span>
                </div>
              );
            }
            if (row.type === 'more') {
              return (
                <div key={row.key} {...common} role="treeitem">
                  <Button size="small" appearance="subtle" className={styles.more} onClick={() => void load(row.parent, row.loaded)}>
                    Show more ({formatCount(row.loaded)} of {formatCount(row.total)})
                  </Button>
                </div>
              );
            }
            const { node } = row;
            const open = expanded.has(row.key);
            const container = isContainer(node);
            return (
              <div
                key={row.key}
                {...common}
                role="treeitem"
                aria-expanded={container ? open : undefined}
                aria-level={row.depth + 1}
                onDoubleClick={() => activate(row)}
              >
                <span className={styles.twisty} onClick={() => toggle(row)}>
                  {container && (open ? <ChevronDownRegular /> : <ChevronRightRegular />)}
                </span>
                {/^\d+$/.test(node.key) && row.pointer.length > 0 ? (
                  <span className={styles.index}>[{node.key}]</span>
                ) : (
                  <span className={styles.key}>{node.key}</span>
                )}
                <Value node={node} onOpen={onOpen} />
                {onWatch && !container && item.index === active && (
                  <Button
                    size="small"
                    appearance="subtle"
                    icon={<EyeRegular />}
                    title="Watch this: set a tripwire on this field"
                    aria-label="Watch this field"
                    onClick={(e) => {
                      e.stopPropagation();
                      onWatch(row.pointer);
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Value({ node, onOpen }: { node: JsonNode; onOpen: (sno: number, at?: OpenAt) => void }) {
  const styles = useStyles();
  if (node.link) {
    const l = node.link;
    return (
      <span className={styles.chip}>
        <RefChip
          kind={l.kind}
          sno={l.sno}
          group={l.group}
          name={l.name}
          display={l.display}
          status={l.status}
          detail={l.detail}
          value={l.value}
          marker={l.marker}
          onOpen={onOpen}
        />
        {node.kind === 'number' && <span className={styles.muted}>&nbsp;{node.text}</span>}
      </span>
    );
  }
  switch (node.kind) {
    case 'object':
      return (
        <>
          <span className={styles.muted}>{node.count ? `{${node.count}}` : '{}'}</span>
          {node.summary && <span className={styles.summary}>{node.summary}</span>}
          {node.typeName && <span className={styles.type}>{node.typeName}</span>}
        </>
      );
    case 'array':
      return <span className={styles.muted}>{node.count ? `[${formatCount(node.count)}]` : '[]'}</span>;
    case 'string':
      return (
        <span className={styles.string} title={node.cut ? 'Cut to 1,000 characters; the raw view shows all of it' : undefined}>
          "{node.text}
          {node.cut ? '…' : ''}"
        </span>
      );
    case 'number':
      return <span className={styles.number}>{node.text}</span>;
    case 'bool':
      return <span className={styles.literal}>{node.text}</span>;
    default:
      return <span className={styles.literal}>null</span>;
  }
}
