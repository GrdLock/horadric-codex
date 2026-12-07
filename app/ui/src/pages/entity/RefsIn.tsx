// "Referenced by": who points at this file, counted per kind and source group; each group loads its files
// a page at a time (hubs have ~100,000 references).
import { useState } from 'react';
import { Body1, Button, Caption1, makeStyles, Spinner, Tab, TabList, tokens } from '@fluentui/react-components';
import { ChevronDownRegular, ChevronRightRegular } from '@fluentui/react-icons';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { entityImplied, entityIncoming, entityIncomingGroups, type InGroup } from '../../api';
import { formatCount } from '../../format';
import { groupColor } from '../../groups';
import { RefChip, type OpenAt } from './RefChip';
import { RowsIn } from './RowPanel';
import { KIND_SECTION, Paths } from './RefsOut';
import { RefLink } from '../detective/common';

const PAGE = 200;

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '4px', overflow: 'auto', flex: '1 1 auto', minHeight: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  section: { display: 'flex', flexDirection: 'column' },
  head: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '6px 8px',
    border: 'none',
    background: 'none',
    color: tokens.colorNeutralForeground1,
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    borderRadius: tokens.borderRadiusMedium,
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  dot: { width: '10px', height: '10px', borderRadius: '50%' },
  group: { fontWeight: tokens.fontWeightSemibold },
  rows: { display: 'flex', flexDirection: 'column', paddingLeft: '30px', paddingBottom: '8px' },
  row: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    padding: '4px 8px',
    borderRadius: tokens.borderRadiusMedium,
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  line: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 },
});

export function RefsIn({
  buildId,
  sno,
  onOpen,
  table = false,
  row,
}: {
  buildId: string;
  sno: number;
  onOpen: (sno: number, at?: OpenAt) => void;
  /** A GameBalance table: offer the references grouped by row (the default). */
  table?: boolean;
  /** The row picked on the page, to start the row filter with. */
  row?: string;
}) {
  const [byRow, setByRow] = useState(table);
  if (!table) return <BySource buildId={buildId} sno={sno} onOpen={onOpen} />;
  return (
    <>
      <TabList size="small" selectedValue={byRow ? 'row' : 'group'} onTabSelect={(_, d) => setByRow(d.value === 'row')}>
        <Tab value="row">By row</Tab>
        <Tab value="group">By source group</Tab>
      </TabList>
      {byRow ? (
        <RowsIn buildId={buildId} sno={sno} initialFilter={row} onOpen={onOpen} />
      ) : (
        <BySource buildId={buildId} sno={sno} onOpen={onOpen} />
      )}
    </>
  );
}

function BySource({ buildId, sno, onOpen }: { buildId: string; sno: number; onOpen: (sno: number) => void }) {
  const styles = useStyles();
  const { data, isLoading, error } = useQuery({
    queryKey: ['incomingGroups', buildId, sno],
    queryFn: () => entityIncomingGroups(buildId, sno),
  });
  if (isLoading) return <Spinner size="small" label="Counting references…" />;
  if (error) return <Body1>{String(error)}</Body1>;
  if (!data || data.length === 0)
    return (
      <div className={styles.wrap}>
        <Body1 className={styles.muted}>Nothing in this build references this file.</Body1>
        <ByName buildId={buildId} sno={sno} onOpen={onOpen} />
      </div>
    );
  const files = data.reduce((n, g) => n + g.files, 0);
  // Small result sets open fully; big ones start collapsed.
  const openAll = data.length <= 4 && files <= PAGE;
  return (
    <div className={styles.wrap} data-help="entity-in-groups" data-tour="refs-in">
      <Caption1 className={styles.muted}>
        {formatCount(files)} files in {formatCount(data.length)} groups · {formatCount(data.reduce((n, g) => n + g.refs, 0))}{' '}
        references
      </Caption1>
      {data.map((g) => (
        <Section key={`${g.kind}:${g.group}`} buildId={buildId} sno={sno} group={g} initiallyOpen={openAll} onOpen={onOpen} />
      ))}
      <ByName buildId={buildId} sno={sno} onOpen={onOpen} />
    </div>
  );
}

const CONFIDENCE: Record<string, string> = { exact: 'exact name', prefix: 'name prefix', inferred: 'inferred' };

/** Files tied to this one only by matching names (no reference field): a world's layer sets, a file's string list. */
function ByName({ buildId, sno, onOpen }: { buildId: string; sno: number; onOpen: (sno: number) => void }) {
  const styles = useStyles();
  const { data } = useQuery({ queryKey: ['entityImplied', buildId, sno], queryFn: () => entityImplied(buildId, sno) });
  if (!data || data.length === 0) return null;
  return (
    <div className={styles.section} data-help="entity-in-byname">
      <Caption1 className={styles.group} style={{ padding: '10px 8px 2px' }}>
        Also linked by name ({formatCount(data.length)})
      </Caption1>
      <Caption1 className={styles.muted} style={{ padding: '0 8px 4px' }}>
        No reference field ties these files to this one; their names do. Each says why.
      </Caption1>
      <div className={styles.rows}>
        {data.map((r, i) => (
          <div key={`${r.other.sno}-${i}`} className={styles.row}>
            <div className={styles.line}>
              <Caption1 className={styles.muted}>{r.direction === 'out' ? 'part:' : 'belongs to:'}</Caption1>
              <RefLink target={r.other} onOpen={onOpen} showGroup />
              <Caption1 className={styles.muted}>{CONFIDENCE[r.confidence] ?? r.confidence}</Caption1>
            </div>
            <Caption1 className={styles.muted}>{r.why}</Caption1>
          </div>
        ))}
      </div>
    </div>
  );
}

function Section({
  buildId,
  sno,
  group,
  initiallyOpen,
  onOpen,
}: {
  buildId: string;
  sno: number;
  group: InGroup;
  initiallyOpen: boolean;
  onOpen: (sno: number) => void;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <div className={styles.section}>
      <button type="button" className={styles.head} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDownRegular /> : <ChevronRightRegular />}
        <span className={styles.dot} style={{ backgroundColor: groupColor(group.group) }} />
        <span className={styles.group}>{group.group}</span>
        <Caption1 className={styles.muted}>
          {KIND_SECTION[group.kind]} · {formatCount(group.files)} {group.files === 1 ? 'file' : 'files'}
          {group.refs !== group.files && ` · ${formatCount(group.refs)} references`}
        </Caption1>
      </button>
      {open && <Rows buildId={buildId} sno={sno} group={group} onOpen={onOpen} />}
    </div>
  );
}

function Rows({ buildId, sno, group, onOpen }: { buildId: string; sno: number; group: InGroup; onOpen: (sno: number) => void }) {
  const styles = useStyles();
  const { data, isLoading, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['incoming', buildId, sno, group.kind, group.group],
    queryFn: ({ pageParam }) => entityIncoming(buildId, sno, group.kind, group.group, pageParam, PAGE),
    initialPageParam: 0,
    getNextPageParam: (last, all) => (last.length === PAGE ? all.length * PAGE : undefined),
  });
  if (isLoading) return <Spinner size="extra-small" />;
  const rows = data?.pages.flat() ?? [];
  return (
    <div className={styles.rows}>
      {rows.map((r) => (
        <div key={r.source.id} className={styles.row}>
          <div className={styles.line}>
            <RefChip
              kind="sno"
              sno={r.source.sno}
              group={r.source.group}
              name={r.source.name}
              display={r.source.display}
              status="ok"
              onOpen={onOpen}
            />
            {r.detail && <Caption1 className={styles.muted}>{r.detail}</Caption1>}
            {r.count > 1 && <Caption1 className={styles.muted}>×{formatCount(r.count)}</Caption1>}
          </div>
          <Paths paths={r.paths} />
        </div>
      ))}
      {hasNextPage && (
        <div>
          <Button size="small" appearance="subtle" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
            {isFetchingNextPage ? 'Loading…' : `Show more (${formatCount(rows.length)} of ${formatCount(group.files)})`}
          </Button>
        </div>
      )}
    </div>
  );
}
