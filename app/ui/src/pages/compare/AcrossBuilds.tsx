// Several builds side by side: each one compared with the same older build, group by group. A cell opens that pair's
// changes for the group.
import { useEffect, useMemo, useRef } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Caption1,
  Checkbox,
  makeStyles,
  mergeClasses,
  Spinner,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import {
  compareSummary,
  onCompareEvent,
  startCompareFields,
  type BuildRow,
  type CompareSummary,
  type GroupDelta,
} from '../../api';
import { formatCount } from '../../format';
import { groupColor } from '../../groups';
import { refreshCompare } from './useCompareJob';

/** Builds compared with the base at once (the base makes the fifth column's worth of reading). */
export const MAX_COLUMNS = 4;

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '10px', minHeight: 0, flex: '1 1 auto', padding: '12px' },
  pick: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 12px' },
  scroll: { overflow: 'auto', minHeight: 0, flex: '1 1 auto' },
  table: { borderCollapse: 'collapse', width: '100%', fontSize: tokens.fontSizeBase200 },
  th: {
    position: 'sticky',
    top: 0,
    zIndex: 1,
    textAlign: 'left',
    verticalAlign: 'bottom',
    padding: '6px 10px',
    backgroundColor: tokens.colorNeutralBackground1,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    fontWeight: tokens.fontWeightSemibold,
  },
  groupCell: { padding: '3px 10px', whiteSpace: 'nowrap' },
  dot: { display: 'inline-block', width: '8px', height: '8px', borderRadius: '50%', marginRight: '6px' },
  cell: { padding: 0, borderLeft: `1px solid ${tokens.colorNeutralStroke3}` },
  cellButton: {
    display: 'flex',
    gap: '8px',
    width: '100%',
    padding: '3px 10px',
    border: 'none',
    background: 'none',
    font: 'inherit',
    color: tokens.colorNeutralForeground1,
    textAlign: 'left',
    cursor: 'pointer',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  zero: { color: tokens.colorNeutralForeground4 },
  real: { minWidth: '4ch' },
  added: { color: tokens.colorPaletteGreenForeground1 },
  removed: { color: tokens.colorPaletteRedForeground1 },
  muted: { color: tokens.colorNeutralForeground3 },
  totalRow: { fontWeight: tokens.fontWeightSemibold },
  head: { display: 'flex', flexDirection: 'column', gap: '2px' },
});

/** Modified files that may hold real changes: the real ones plus those not diffed yet (or that failed). */
function changed(g: GroupDelta | undefined): number {
  return g ? g.real + g.pending + g.errors : 0;
}

function weight(g: GroupDelta | undefined): number {
  return g ? changed(g) + g.added + g.removed + g.renamed : 0;
}

function Cell({ g, onOpen }: { g: GroupDelta | undefined; onOpen: () => void }) {
  const styles = useStyles();
  if (!g || weight(g) === 0) {
    return (
      <td className={styles.cell}>
        <span className={mergeClasses(styles.cellButton, styles.zero)}>—</span>
      </td>
    );
  }
  const unsure = g.pending + g.errors > 0;
  const hint = [
    `${formatCount(g.real)} with real changes`,
    unsure ? `${formatCount(g.pending + g.errors)} not diffed yet` : null,
    `${formatCount(g.added)} added`,
    `${formatCount(g.removed)} removed`,
    g.renamed ? `${formatCount(g.renamed)} renamed` : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <td className={styles.cell}>
      <Tooltip content={hint} relationship="description">
        <button type="button" className={styles.cellButton} onClick={onOpen}>
          <span className={mergeClasses(styles.real, changed(g) === 0 && styles.zero)}>
            {unsure ? '≤' : ''}
            {formatCount(changed(g))}
          </span>
          <span className={g.added ? styles.added : styles.zero}>+{formatCount(g.added)}</span>
          <span className={g.removed ? styles.removed : styles.zero}>−{formatCount(g.removed)}</span>
        </button>
      </Tooltip>
    </td>
  );
}

export function AcrossBuilds({
  base,
  builds,
  columns,
  onColumns,
  art,
  group,
  onOpen,
}: {
  base: string;
  /** Every build that can be compared (the base included). */
  builds: BuildRow[];
  /** Builds shown, in order. */
  columns: string[];
  onColumns: (ids: string[]) => void;
  art: boolean;
  group: string | undefined;
  onOpen: (build: string, group: string | undefined) => void;
}) {
  const styles = useStyles();
  const others = builds.filter((b) => b.id !== base);
  const shown = columns.filter((id) => id !== base && others.some((b) => b.id === id)).slice(0, MAX_COLUMNS);
  const results = useQueries({
    queries: shown.map((id) => ({
      queryKey: ['compareSummary', base, id],
      queryFn: () => compareSummary(base, id),
    })),
  });
  const summaries = results.map((r) => r.data);

  // Field diffs started here (or anywhere) fill the counts in as they run.
  const queryClient = useQueryClient();
  const lastRefresh = useRef(0);
  const shownKey = shown.join(',');
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onCompareEvent((event) => {
      if (event.a !== base || !shownKey.split(',').includes(event.b)) return;
      if (event.kind === 'progress' && Date.now() - lastRefresh.current < 4000) return;
      lastRefresh.current = Date.now();
      refreshCompare(queryClient, base, event.b, new Set(['compareSummary']));
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [base, shownKey, queryClient]);
  const loading = results.some((r) => r.isLoading);
  const failed = results.find((r) => r.error)?.error;

  const rows = useMemo(() => {
    const byGroup = new Map<string, { group: string; art: boolean; cells: (GroupDelta | undefined)[] }>();
    summaries.forEach((s, i) => {
      for (const g of s?.groups ?? []) {
        let row = byGroup.get(g.group);
        if (!row) {
          row = { group: g.group, art: g.art, cells: shown.map(() => undefined) };
          byGroup.set(g.group, row);
        }
        row.cells[i] = g;
      }
    });
    return [...byGroup.values()]
      .filter((r) => r.group === group || ((art || !r.art) && r.cells.some((c) => weight(c) > 0)))
      .sort(
        (x, y) =>
          y.cells.reduce((n, c) => n + weight(c), 0) - x.cells.reduce((n, c) => n + weight(c), 0) ||
          x.group.localeCompare(y.group),
      );
    // `summaries` is a fresh array every render; the query data inside it is what matters.
  }, [results.map((r) => r.dataUpdatedAt).join(','), shown.join(','), art, group]);

  const totals = (s: CompareSummary | undefined): GroupDelta | undefined => {
    if (!s) return undefined;
    const t: GroupDelta = { ...s.totals, grp: 0, group: '', art: false };
    for (const k of ['identical', 'modified', 'added', 'removed', 'renamed', 'real', 'noise', 'same', 'pending', 'errors'] as const) {
      t[k] = s.groups.filter((g) => art || !g.art).reduce((n, g) => n + g[k], 0);
    }
    return t;
  };

  const toggle = (id: string, on: boolean) => {
    const next = on ? [...shown, id] : shown.filter((x) => x !== id);
    // keep the builds' own order (oldest first, as the pickers list them)
    onColumns(others.map((b) => b.id).filter((x) => next.includes(x)));
  };

  return (
    <div className={styles.wrap}>
      <div className={styles.pick} role="group" aria-label="Builds to compare" data-help="compare-across-builds">
        <Caption1 className={styles.muted}>
          Compared with {builds.find((b) => b.id === base)?.label ?? base}:
        </Caption1>
        {others.map((b) => {
          const on = shown.includes(b.id);
          return (
            <Checkbox
              key={b.id}
              label={b.label}
              checked={on}
              disabled={!on && shown.length >= MAX_COLUMNS}
              onChange={(_, d) => toggle(b.id, d.checked === true)}
            />
          );
        })}
      </div>
      {failed ? (
        <Caption1 className={styles.removed}>{String(failed)}</Caption1>
      ) : shown.length === 0 ? (
        <Caption1 className={styles.muted}>Pick at least one build to compare with.</Caption1>
      ) : (
        <div className={styles.scroll}>
          {loading && <Spinner size="tiny" label="Pairing files…" labelPosition="after" />}
          <table className={styles.table}>
            <thead>
              <tr>
                <th className={styles.th}>Group</th>
                {shown.map((id, i) => {
                  const s = summaries[i];
                  const b = others.find((x) => x.id === id);
                  const pending = s ? totals(s)?.pending ?? 0 : 0;
                  return (
                    <th key={id} className={styles.th}>
                      <div className={styles.head}>
                        <span>{b?.label ?? id}</span>
                        {b?.version && <Caption1 className={styles.muted}>{b.version}</Caption1>}
                        {pending > 0 && (
                          <Button size="small" appearance="subtle" onClick={() => void startCompareFields(base, id)}>
                            Diff {formatCount(pending)} files
                          </Button>
                        )}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              <tr className={styles.totalRow}>
                <td className={styles.groupCell}>All groups</td>
                {shown.map((id, i) => (
                  <Cell key={id} g={totals(summaries[i])} onOpen={() => onOpen(id, undefined)} />
                ))}
              </tr>
              {rows.map((r) => (
                <tr key={r.group}>
                  <td className={styles.groupCell}>
                    <span className={styles.dot} style={{ backgroundColor: groupColor(r.group) }} />
                    {r.group}
                  </td>
                  {shown.map((id, i) => (
                    <Cell key={id} g={r.cells[i]} onOpen={() => onOpen(id, r.group)} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <Caption1 className={styles.muted}>
            Each cell: modified files with real changes (≤ while some aren't diffed yet), then files added and removed.
          </Caption1>
        </div>
      )}
    </div>
  );
}
