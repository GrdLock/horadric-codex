// The Compare section: two builds side by side. Files are paired by path (renames by SNO), then the modified
// ones are diffed field by field in the background and judged real change / format only / same content.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Dropdown,
  Input,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Option,
  ProgressBar,
  Spinner,
  Switch,
  Tab,
  TabList,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import { ArrowRightRegular, ArrowSwapRegular, SearchRegular } from '@fluentui/react-icons';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  compareChanges,
  compareSummary,
  type BuildRow,
  type Change,
  type ChangeQuery,
  type CompareCounts,
  type CompareSummary,
  type GroupDelta,
} from '../api';
import { isSearchable, useBuilds } from '../builds';
import { useBusyTask } from '../busy/Busy';
import { formatCount, formatDuration } from '../format';
import { groupColor } from '../groups';
import { PageHeader } from './PageHeader';
import { ChangeDetail } from './compare/ChangeDetail';
import { PatternList } from './compare/PatternList';
import { MarkersView } from './compare/MarkerChanges';
import { AcrossBuilds } from './compare/AcrossBuilds';
import { ReportsView } from './compare/ReportsView';
import { StatusBadge, VerdictBadge } from './compare/badges';
import { useCompareJob } from './compare/useCompareJob';

export const COMPARE_VIEWS = [
  'real',
  'patterns',
  'markers',
  'reports',
  'builds',
  'added',
  'removed',
  'renamed',
  'noise',
  'pending',
  'all',
] as const;
export type CompareView = (typeof COMPARE_VIEWS)[number];

export interface CompareSearch {
  a?: string;
  b?: string;
  view?: CompareView;
  group?: string;
  q?: string;
  art?: boolean;
  change?: number;
  /** Patterns grouped by the changed fields only, without the values. */
  fields?: boolean;
  /** Patterns: also list what the noise rules folded away. */
  noiseRules?: boolean;
  /** Markers view: every marker change, not only gameplay ones. */
  allMarkers?: boolean;
  /** Reports view: a reference report kind, or `watch:<list name>`. */
  report?: string;
  /** Across-builds view: the builds compared with the older one, comma-separated. */
  cols?: string;
}

export function validateCompareSearch(search: Record<string, unknown>): CompareSearch {
  const out: CompareSearch = {};
  if (typeof search.a === 'string' && search.a) out.a = search.a;
  if (typeof search.b === 'string' && search.b) out.b = search.b;
  if (COMPARE_VIEWS.includes(search.view as CompareView)) out.view = search.view as CompareView;
  if (typeof search.group === 'string' && search.group) out.group = search.group;
  if (typeof search.q === 'string' && search.q) out.q = search.q;
  if (search.art === true || search.art === 'true') out.art = true;
  if (search.fields === true || search.fields === 'true') out.fields = true;
  if (search.noiseRules === true || search.noiseRules === 'true') out.noiseRules = true;
  if (search.allMarkers === true || search.allMarkers === 'true') out.allMarkers = true;
  if (typeof search.report === 'string' && search.report) out.report = search.report;
  if (typeof search.cols === 'string' && search.cols) out.cols = search.cols;
  const change = Number(search.change);
  if (search.change !== undefined && search.change !== '' && Number.isInteger(change)) out.change = change;
  return out;
}

/** The build last used as the older side, offered again on Home and here. */
export const COMPARE_BASE_KEY = 'hc.compareBase';

export function readCompareBase(): string | null {
  try {
    return localStorage.getItem(COMPARE_BASE_KEY);
  } catch {
    return null;
  }
}

/** Numeric order of dotted versions ("3.2.4.74043" before "3.3.0.74415"); 0 when either is missing or odd. */
export function compareVersions(x?: string | null, y?: string | null): number {
  if (!x || !y) return 0;
  const p = x.split('.').map(Number);
  const q = y.split('.').map(Number);
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    const d = (p[i] ?? 0) - (q[i] ?? 0);
    if (Number.isNaN(d)) return 0;
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

const VERSION_TOKEN = /\d+\.\d+(?:\.\d+){0,2}/g;

/**
 * The version used to order builds: the export's own buildVersion.txt, else a version number in the label or the
 * folder path ("3.2.4 live", "json_3.2.4"). Only used for ordering, never shown as the build's version.
 */
function orderingVersion(build: BuildRow | undefined): string | null {
  if (!build) return null;
  if (build.version) return build.version;
  for (const text of [build.label, build.root, build.folder]) {
    const found = text?.match(VERSION_TOKEN);
    if (found) return found[found.length - 1];
  }
  return null;
}

/** Order of two builds by version: below 0 when `x` is older, 0 when unknown. */
export function compareBuilds(x: BuildRow | undefined, y: BuildRow | undefined): number {
  return compareVersions(orderingVersion(x), orderingVersion(y));
}

/**
 * The pair to show when the address names none: the current build and the remembered base (or any other build),
 * older version first. When the order can't be told, the current build is the newer side.
 */
export function defaultPair(ready: BuildRow[], current: string | undefined): [string | undefined, string | undefined] {
  const cur = ready.find((x) => x.id === current) ?? ready[0];
  if (!cur) return [undefined, undefined];
  const stored = readCompareBase();
  const other = ready.find((x) => x.id === stored && x.id !== cur.id) ?? ready.find((x) => x.id !== cur.id);
  if (!other) return [undefined, cur.id];
  return compareBuilds(other, cur) > 0 ? [cur.id, other.id] : [other.id, cur.id];
}

function saveCompareBase(id: string) {
  try {
    localStorage.setItem(COMPARE_BASE_KEY, id);
  } catch {
    // Storage can be unavailable; the choice just isn't remembered.
  }
}

const VIEW_LABEL: Record<CompareView, string> = {
  real: 'Real changes',
  patterns: 'Patterns',
  markers: 'Markers',
  reports: 'Reports',
  builds: 'Across builds',
  added: 'Added',
  removed: 'Removed',
  renamed: 'Renamed',
  noise: 'Format only',
  pending: 'Not diffed yet',
  all: 'All',
};

const VIEW_QUERY: Record<CompareView, ChangeQuery> = {
  real: { verdict: 'real' },
  patterns: { verdict: 'real' },
  markers: { verdict: 'real' },
  reports: {},
  builds: {},
  added: { status: 'added' },
  removed: { status: 'removed' },
  renamed: { status: 'renamed' },
  noise: { verdict: 'noise' },
  pending: { verdict: 'pending' },
  all: {},
};

export function viewCount(c: CompareCounts, view: CompareView): number {
  switch (view) {
    case 'real':
    case 'patterns':
      return c.real;
    case 'added':
      return c.added;
    case 'removed':
      return c.removed;
    case 'renamed':
      return c.renamed;
    case 'noise':
      return c.noise + c.same;
    case 'pending':
      return c.pending;
    case 'all':
      return c.added + c.removed + c.renamed + c.modified;
    case 'markers':
    case 'reports':
    case 'builds':
      return 0;
  }
}

const PAGE = 200;
const ROW_HEIGHT = 52;

const useStyles = makeStyles({
  page: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: '12px' },
  pickers: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  picker: { minWidth: '200px' },
  muted: { color: tokens.colorNeutralForeground3 },
  stats: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
  stat: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    minWidth: '108px',
    padding: '8px 12px',
    border: 'none',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    color: tokens.colorNeutralForeground1,
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundPressed },
  },
  statActive: { outline: `2px solid ${tokens.colorBrandStroke1}`, outlineOffset: '-2px' },
  statValue: { fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold, lineHeight: tokens.lineHeightBase500 },
  statStatic: { cursor: 'default', ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover } },
  body: {
    display: 'grid',
    gridTemplateColumns: '220px minmax(280px, 380px) minmax(0, 1fr)',
    gap: '12px',
    flex: '1 1 auto',
    minHeight: 0,
  },
  // pattern cards need room for their field rows
  bodyWide: { gridTemplateColumns: '220px minmax(360px, 1fr) minmax(0, 1fr)' },
  // markers and reports aren't listed per group
  bodyMarkers: { gridTemplateColumns: 'minmax(380px, 1fr) minmax(0, 1fr)' },
  bodyFull: { gridTemplateColumns: 'minmax(0, 1fr)' },
  column: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    minWidth: 0,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  scroll: { overflow: 'auto', flex: '1 1 auto', minHeight: 0, padding: '4px' },
  detail: { overflow: 'auto', flex: '1 1 auto', minHeight: 0, padding: '16px' },
  groupRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    width: '100%',
    padding: '5px 8px',
    border: 'none',
    background: 'none',
    color: tokens.colorNeutralForeground1,
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    borderRadius: tokens.borderRadiusMedium,
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  selected: { backgroundColor: tokens.colorSubtleBackgroundSelected, ':hover': { backgroundColor: tokens.colorSubtleBackgroundSelected } },
  dot: { width: '9px', height: '9px', borderRadius: '50%', flexShrink: 0 },
  grow: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  artName: { color: tokens.colorNeutralForeground3 },
  listTools: { display: 'flex', flexDirection: 'column', gap: '6px', padding: '8px' },
  // seven tabs don't fit the list column on smaller windows
  tabs: { flexWrap: 'wrap', rowGap: '2px' },
  list: { overflow: 'auto', flex: '1 1 auto', minHeight: 0, outline: 'none' },
  row: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: `${ROW_HEIGHT}px`,
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    gap: '2px',
    padding: '0 10px',
    cursor: 'pointer',
    borderRadius: tokens.borderRadiusMedium,
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  line: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 },
  progress: { display: 'flex', flexDirection: 'column', gap: '4px', maxWidth: '760px' },
});

function BuildPicker({
  label,
  builds,
  value,
  onChange,
}: {
  label: string;
  builds: BuildRow[];
  value: string | undefined;
  onChange: (id: string) => void;
}) {
  const styles = useStyles();
  const current = builds.find((b) => b.id === value);
  return (
    <Dropdown
      className={styles.picker}
      aria-label={label}
      placeholder={label}
      value={current ? current.label : ''}
      selectedOptions={value ? [value] : []}
      onOptionSelect={(_, d) => d.optionValue && onChange(d.optionValue)}
    >
      {builds.map((b) => (
        <Option key={b.id} value={b.id} text={b.label}>
          {b.label}
          {b.version ? ` (${b.version})` : ''}
        </Option>
      ))}
    </Dropdown>
  );
}

function Stats({
  summary,
  counts,
  view,
  onView,
}: {
  summary: CompareSummary;
  counts: CompareCounts;
  view: CompareView;
  onView: (v: CompareView) => void;
}) {
  const styles = useStyles();
  const items: { view: CompareView; value: number; hint: string }[] = [
    { view: 'real', value: counts.real, hint: 'Modified files with at least one change no noise rule explains' },
    { view: 'noise', value: counts.noise + counts.same, hint: 'Modified files whose changes are all format noise' },
    { view: 'added', value: counts.added, hint: `Only in ${summary.b.label}` },
    { view: 'removed', value: counts.removed, hint: `Only in ${summary.a.label}` },
    { view: 'renamed', value: counts.renamed, hint: 'Same SNO under a different path' },
  ];
  if (counts.pending > 0) items.push({ view: 'pending', value: counts.pending, hint: 'Modified, not diffed field by field yet' });
  return (
    <div className={styles.stats} data-help="compare-stats">
      {items.map((item) => (
        <Tooltip key={item.view} content={item.hint} relationship="description">
          <button
            type="button"
            className={mergeClasses(
              styles.stat,
              (view === item.view || (view === 'patterns' && item.view === 'real')) && styles.statActive,
            )}
            onClick={() => onView(item.view)}
          >
            <span className={styles.statValue}>{formatCount(item.value)}</span>
            <Caption1>{VIEW_LABEL[item.view]}</Caption1>
          </button>
        </Tooltip>
      ))}
      <div className={mergeClasses(styles.stat, styles.statStatic)}>
        <span className={styles.statValue}>{formatCount(summary.totals.identical)}</span>
        <Caption1>Identical</Caption1>
      </div>
    </div>
  );
}

function GroupList({
  groups,
  view,
  art,
  selected,
  onSelect,
}: {
  groups: GroupDelta[];
  view: CompareView;
  art: boolean;
  selected: string | undefined;
  onSelect: (group: string | undefined) => void;
}) {
  const styles = useStyles();
  const shown = groups
    .filter((g) => g.group === selected || ((art || !g.art) && viewCount(g, view) > 0))
    .sort((x, y) => viewCount(y, view) - viewCount(x, view) || x.group.localeCompare(y.group));
  const total = groups.filter((g) => art || !g.art).reduce((n, g) => n + viewCount(g, view), 0);
  return (
    <div className={styles.scroll} role="listbox" aria-label="Groups" data-help="compare-groups">
      <button
        type="button"
        role="option"
        aria-selected={!selected}
        className={mergeClasses(styles.groupRow, !selected && styles.selected)}
        onClick={() => onSelect(undefined)}
      >
        <span className={styles.grow}>All groups</span>
        <Caption1 className={styles.muted}>{formatCount(total)}</Caption1>
      </button>
      {shown.map((g) => (
        <button
          key={g.grp}
          type="button"
          role="option"
          aria-selected={selected === g.group}
          className={mergeClasses(styles.groupRow, selected === g.group && styles.selected)}
          onClick={() => onSelect(g.group)}
          title={g.art ? `${g.group} (art and audio are diffed but not judged)` : g.group}
        >
          <span className={styles.dot} style={{ backgroundColor: groupColor(g.group) }} />
          <span className={mergeClasses(styles.grow, g.art && styles.artName)}>{g.group}</span>
          <Caption1 className={styles.muted}>{formatCount(viewCount(g, view))}</Caption1>
        </button>
      ))}
      {shown.length === 0 && <Caption1 className={styles.muted}>No group has files in this list.</Caption1>}
    </div>
  );
}

function rowDetail(c: Change): string {
  if (c.status === 'renamed') {
    const from = c.relpathA?.split('/').pop()?.replace(/\.[^.]+\.json$/, '') ?? '';
    return `${c.group} · was ${from}`;
  }
  if (c.diffState === 'done' && c.nTotal !== null) {
    const real = c.nTotal - (c.nNoise ?? 0);
    return `${c.group} · ${formatCount(real)} real, ${formatCount(c.nNoise ?? 0)} noise`;
  }
  if (c.diffState === 'pending') return `${c.group} · not diffed yet`;
  return c.group;
}

function ChangeList({
  a,
  b,
  view,
  group,
  text,
  art,
  selected,
  onSelect,
}: {
  a: string;
  b: string;
  view: CompareView;
  group: string | undefined;
  text: string | undefined;
  art: boolean;
  selected: number | undefined;
  onSelect: (id: number) => void;
}) {
  const styles = useStyles();
  const listRef = useRef<HTMLDivElement>(null);
  const query: ChangeQuery = { ...VIEW_QUERY[view], group, text, art };
  const { data, isLoading, error, hasNextPage, isFetchingNextPage, fetchNextPage } = useInfiniteQuery({
    queryKey: ['compareChanges', a, b, query],
    queryFn: ({ pageParam }) => compareChanges(a, b, query, pageParam, PAGE),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.rows.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
  });
  const rows = useMemo(() => data?.pages.flatMap((p) => p.rows) ?? [], [data]);
  const total = data?.pages[0]?.total ?? 0;
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
    initialRect: { width: 380, height: 600 },
  });
  const items = virtualizer.getVirtualItems();
  const lastIndex = items.length > 0 ? items[items.length - 1].index : -1;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && lastIndex >= rows.length - 20) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, lastIndex, rows.length, fetchNextPage]);

  const active = rows.findIndex((r) => r.id === selected);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const move = (delta: number) => {
      event.preventDefault();
      if (rows.length === 0) return;
      const next = Math.max(0, Math.min(rows.length - 1, (active < 0 ? -1 : active) + delta));
      onSelect(rows[next].id);
      virtualizer.scrollToIndex(next, { align: 'auto' });
    };
    if (event.key === 'ArrowDown' || event.key === 'j') move(1);
    else if (event.key === 'ArrowUp' || event.key === 'k') move(-1);
    else if (event.key === 'PageDown') move(10);
    else if (event.key === 'PageUp') move(-10);
  };

  if (isLoading) return <Spinner size="small" label="Loading files…" />;
  if (error) return <Body1>{String(error)}</Body1>;
  return (
    <>
      <Caption1 className={styles.muted} style={{ padding: '0 10px 4px' }}>
        {formatCount(total)} {total === 1 ? 'file' : 'files'}
      </Caption1>
      {rows.length === 0 ? (
        <Body1 className={styles.muted} style={{ padding: '0 10px' }}>
          Nothing in this list{group ? ` for ${group}` : ''}.
        </Body1>
      ) : (
        <div
          ref={listRef}
          className={styles.list}
          tabIndex={0}
          role="listbox"
          aria-label="Changed files"
          data-help="compare-change-list"
          aria-activedescendant={active >= 0 ? `change-${rows[active].id}` : undefined}
          onKeyDown={onKeyDown}
        >
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {items.map((item) => {
              const c = rows[item.index];
              return (
                <div
                  key={c.id}
                  id={`change-${c.id}`}
                  role="option"
                  aria-selected={c.id === selected}
                  className={mergeClasses(styles.row, c.id === selected && styles.selected)}
                  style={{ transform: `translateY(${item.start}px)` }}
                  onClick={() => onSelect(c.id)}
                >
                  <div className={styles.line}>
                    <StatusBadge status={c.status} />
                    <Body1 className={styles.grow}>{c.name}</Body1>
                    {c.verdict && c.verdict !== 'real' && view !== 'noise' && <VerdictBadge verdict={c.verdict} />}
                  </div>
                  <Caption1 className={mergeClasses(styles.grow, styles.muted)}>{rowDetail(c)}</Caption1>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}

function FieldPass({ summary, a, b }: { summary: CompareSummary; a: string; b: string }) {
  const styles = useStyles();
  const job = useCompareJob(a, b);
  const p = job.progress;
  if (job.running) {
    return (
      <div className={styles.progress}>
        <ProgressBar value={p && p.bytesTotal > 0 ? p.bytesDone / p.bytesTotal : undefined} />
        <div className={styles.pickers}>
          <Caption1>
            {p
              ? p.phase === 'markers'
                ? `Comparing markers: ${formatCount(p.filesDone)} of ${formatCount(p.filesTotal)} marker sets · ${formatDuration(p.elapsedMs)}`
                : `Diffing fields: ${formatCount(p.filesDone)} of ${formatCount(p.filesTotal)} files · ${formatDuration(p.elapsedMs)}`
              : 'Starting the field diff…'}
          </Caption1>
          <Button size="small" onClick={job.cancel}>
            Stop
          </Button>
        </div>
      </div>
    );
  }
  const pending = summary.totals.pending;
  return (
    <>
      {job.error && (
        <MessageBar intent="error">
          <MessageBarBody>The field diff stopped: {job.error}</MessageBarBody>
        </MessageBar>
      )}
      {pending === 0 && !summary.rulesOutdated && summary.markersPending > 0 && (
        <MessageBar intent="info">
          <MessageBarBody>
            {formatCount(summary.markersPending)} modified marker sets haven't had their markers compared yet (what was
            placed, removed or moved). It takes well under a minute.
          </MessageBarBody>
          <MessageBarActions>
            <Button size="small" appearance="primary" onClick={job.start}>
              Compare markers
            </Button>
          </MessageBarActions>
        </MessageBar>
      )}
      {(pending > 0 || summary.rulesOutdated) && (
        <MessageBar intent="info">
          <MessageBarBody>
            {summary.rulesOutdated
              ? 'The noise rules changed since these files were diffed. Diff them again to update the verdicts.'
              : `${formatCount(pending)} modified files (art and audio included) haven't been diffed field by field yet, so they aren't sorted into real changes and format-only changes. It takes about a minute per 40,000 files and keeps running if you leave this page.`}
          </MessageBarBody>
          <MessageBarActions>
            <Button size="small" appearance="primary" onClick={job.start} data-help="compare-diff-fields">
              Diff fields
            </Button>
          </MessageBarActions>
        </MessageBar>
      )}
    </>
  );
}

export function ComparePage() {
  const styles = useStyles();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as CompareSearch;
  const { builds, selected } = useBuilds();
  const ready = builds.filter(isSearchable);

  const [defA, defB] = defaultPair(ready, selected && isSearchable(selected) ? selected.id : undefined);
  const other = (id: string | undefined) => ready.find((x) => x.id !== id)?.id;
  const b = search.b ?? (search.a !== undefined && search.a === defB ? other(search.a) : defB);
  const a = search.a ?? (b === defA ? other(b) : defA);
  const view: CompareView = search.view ?? 'real';
  const art = search.art ?? false;
  const [text, setText] = useState(search.q ?? '');

  const go = (patch: Partial<CompareSearch>) =>
    void navigate({ to: '/compare', search: { ...search, a, b, ...patch }, replace: true });

  // Typing filters after a short pause.
  useEffect(() => {
    const t = setTimeout(() => {
      const q = text.trim() || undefined;
      if (q !== search.q) go({ q, change: undefined });
    }, 300);
    return () => clearTimeout(t);
    // Only typing should trigger this; `go` changes on every render.
  }, [text]);

  const pairOk = Boolean(a && b && a !== b);
  const grouped = view !== 'markers' && view !== 'reports' && view !== 'builds';
  const { data: summary, isLoading, error } = useQuery({
    queryKey: ['compareSummary', a, b],
    queryFn: () => compareSummary(a!, b!),
    enabled: pairOk,
  });
  const labelOf = (id: string | undefined) => ready.find((x) => x.id === id)?.label ?? id ?? '';
  useBusyTask(
    pairOk && isLoading ? { title: 'Pairing the files of both builds', detail: `${labelOf(a)} → ${labelOf(b)}` } : null,
  );

  const counts = useMemo(() => {
    const c: CompareCounts = { identical: 0, modified: 0, added: 0, removed: 0, renamed: 0, real: 0, noise: 0, same: 0, pending: 0, errors: 0 };
    for (const g of summary?.groups ?? []) {
      if (search.group ? g.group !== search.group : !art && g.art) continue;
      for (const k of Object.keys(c) as (keyof CompareCounts)[]) c[k] += g[k];
    }
    return c;
  }, [summary, art, search.group]);

  const openEntity = (build: string, sno: number) =>
    void navigate({ to: '/entity/$build/$sno', params: { build, sno: String(sno) } });

  let body;
  if (ready.length < 2) {
    body = (
      <Body1 className={styles.muted}>
        Compare needs two indexed builds. Add another export on the Home page (for example the previous patch) and come
        back once it's indexed.
      </Body1>
    );
  } else if (!pairOk) {
    body = <Body1 className={styles.muted}>Pick two different builds.</Body1>;
  } else if (error) {
    body = (
      <MessageBar intent="error">
        <MessageBarBody>{String(error)}</MessageBarBody>
      </MessageBar>
    );
  } else if (isLoading || !summary) {
    body = <Spinner size="small" label="Pairing the files of both builds…" />;
  } else {
    body = (
      <>
        <Stats summary={summary} counts={counts} view={view} onView={(v) => go({ view: v, change: undefined })} />
        <FieldPass summary={summary} a={a!} b={b!} />
        <div
          className={mergeClasses(
            styles.body,
            view === 'patterns' && styles.bodyWide,
            !grouped && styles.bodyMarkers,
            view === 'builds' && styles.bodyFull,
          )}
        >
          {grouped && (
            <div className={styles.column}>
              <GroupList
                groups={summary.groups}
                view={view}
                art={art}
                selected={search.group}
                onSelect={(group) => go({ group, change: undefined })}
              />
            </div>
          )}
          <div className={styles.column}>
            <div className={styles.listTools}>
              <TabList
                size="small"
                className={styles.tabs}
                selectedValue={view}
                onTabSelect={(_, d) => go({ view: d.value as CompareView, change: undefined })}
                aria-label="Kind of change"
              >
                {(['real', 'patterns', 'markers', 'reports', 'builds', 'added', 'removed', 'noise', 'all'] as CompareView[]).map((v) => (
                  <Tab key={v} value={v}>
                    {VIEW_LABEL[v]}
                  </Tab>
                ))}
              </TabList>
              {view !== 'builds' && (
                <Input
                  size="small"
                  contentBefore={<SearchRegular />}
                  placeholder="Filter by file name"
                  value={text}
                  onChange={(_, d) => setText(d.value)}
                  aria-label="Filter by file name"
                  data-help="compare-filter"
                />
              )}
              {view !== 'markers' && (
                <Switch
                  checked={art}
                  onChange={(_, d) => go({ art: d.checked || undefined, change: undefined })}
                  label="Include art and audio groups"
                />
              )}
              {view === 'patterns' && (
                <Switch
                  checked={search.fields ?? false}
                  onChange={(_, d) => go({ fields: d.checked || undefined })}
                  label="Group by changed fields only (ignore values)"
                />
              )}
              {view === 'patterns' && (
                <Switch
                  checked={search.noiseRules ?? false}
                  onChange={(_, d) => go({ noiseRules: d.checked || undefined })}
                  label="Show noise rules"
                />
              )}
            </div>
            {view === 'builds' ? (
              <AcrossBuilds
                base={a!}
                builds={ready}
                columns={
                  search.cols
                    ? search.cols.split(',')
                    : [b!, ...ready.map((x) => x.id).filter((id) => id !== a && id !== b)]
                }
                onColumns={(ids) => go({ cols: ids.join(',') || undefined })}
                art={art}
                group={search.group}
                onOpen={(build, group) => go({ b: build, group, view: 'real', change: undefined, cols: undefined })}
              />
            ) : view === 'reports' ? (
              <ReportsView
                a={a!}
                b={b!}
                report={search.report}
                onReport={(report) => go({ report, change: undefined })}
                art={art}
                text={search.q}
                selected={search.change}
                onSelect={(id) => go({ change: id })}
                onOpen={openEntity}
              />
            ) : view === 'markers' ? (
              <MarkersView
                a={a!}
                b={b!}
                text={search.q}
                all={search.allMarkers ?? false}
                onAll={(on) => go({ allMarkers: on || undefined })}
                selected={search.change}
                onSelect={(id) => go({ change: id })}
              />
            ) : view === 'patterns' ? (
              <PatternList
                key={`${search.group ?? ''}|${search.q ?? ''}|${art}|${search.fields ?? false}`}
                noiseRules={search.noiseRules ?? false}
                a={a!}
                b={b!}
                query={{ group: search.group, text: search.q, art, fieldsOnly: search.fields }}
                selected={search.change}
                onSelect={(id) => go({ change: id })}
              />
            ) : (
              <ChangeList
                a={a!}
                b={b!}
                view={view}
                group={search.group}
                text={search.q}
                art={art}
                selected={search.change}
                onSelect={(id) => go({ change: id })}
              />
            )}
          </div>
          {view !== 'builds' && (
          <div className={styles.column}>
            <div className={styles.detail}>
              {search.change !== undefined ? (
                <ChangeDetail a={summary.a} b={summary.b} changeId={search.change} onOpen={openEntity} />
              ) : (
                <Body1 className={styles.muted}>
                  {view === 'markers'
                    ? 'Pick a marker set to see all its marker changes and its field diff.'
                    : view === 'reports'
                      ? 'Pick a file to see what changed. Files that are the same in both builds open on their own page.'
                    : view === 'patterns'
                      ? 'Pick a file in a pattern to see what changed.'
                      : 'Pick a file to see what changed. J and K move through the list.'}
                  {summary.filePassMs !== null && (
                    <>
                      <br />
                      <Caption1>Files paired in {formatDuration(summary.filePassMs)}.</Caption1>
                    </>
                  )}
                </Body1>
              )}
            </div>
          </div>
          )}
        </div>
      </>
    );
  }

  return (
    <div className={styles.page}>
      <PageHeader
        title="Compare"
        help={`compare.${view}`}
        description="What changed between two builds: files added, removed and renamed, and, for modified files, whether anything changed beyond format noise."
      />
      {ready.length >= 2 && (
        <div className={styles.pickers} data-help="compare-pick-builds">
          <BuildPicker
            label="Older build"
            builds={ready}
            value={a}
            onChange={(id) => {
              saveCompareBase(id);
              go({ a: id, change: undefined });
            }}
          />
          <ArrowRightRegular aria-hidden />
          <BuildPicker label="Newer build" builds={ready} value={b} onChange={(id) => go({ b: id, change: undefined })} />
          <Tooltip content="Swap older and newer" relationship="label">
            <Button
              appearance="subtle"
              icon={<ArrowSwapRegular />}
              onClick={() => {
                if (b) saveCompareBase(b);
                go({ a: b, b: a, change: undefined });
              }}
            />
          </Tooltip>
        </div>
      )}
      {body}
    </div>
  );
}
