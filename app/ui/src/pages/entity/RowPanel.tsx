// GameBalance rows as their own things: a compact panel for one row (its fields and the files that read
// it) above the Fields tree, and the Referenced by tab of a table grouped by row.
import { useMemo, useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Input,
  makeStyles,
  Spinner,
  Switch,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import { ChevronDownRegular, ChevronRightRegular, DismissRegular, SearchRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { entityRows, jsonChildren, rowReaders, type JsonNode, type RowIn } from '../../api';
import { formatCount } from '../../format';
import { RefChip, type OpenAt } from './RefChip';
import { Paths } from './RefsOut';
import { WatchThis } from '../detective/TripwireDialog';

const useStyles = makeStyles({
  panel: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '8px 12px',
    marginBottom: '8px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    boxShadow: `inset 3px 0 0 ${tokens.colorBrandStroke1}`,
    maxHeight: '40vh',
    overflow: 'auto',
    flexShrink: 0,
  },
  head: { display: 'flex', alignItems: 'center', gap: '8px' },
  title: { fontWeight: tokens.fontWeightSemibold, fontFamily: tokens.fontFamilyMonospace },
  muted: { color: tokens.colorNeutralForeground3 },
  grow: { flex: '1 1 auto' },
  fields: {
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    columnGap: '12px',
    rowGap: '2px',
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    alignItems: 'center',
  },
  key: { color: tokens.colorNeutralForeground2 },
  value: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'flex', gap: '6px' },
  number: { color: tokens.colorPaletteBlueForeground2 },
  string: { color: tokens.colorPaletteGreenForeground1 },
  readers: { display: 'flex', flexDirection: 'column', gap: '2px' },
  reader: { display: 'flex', flexDirection: 'column', padding: '2px 0' },
  line: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 },
  wrap: { display: 'flex', flexDirection: 'column', gap: '4px', overflow: 'auto', flex: '1 1 auto', minHeight: 0 },
  bar: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' },
  rowHead: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '4px 8px',
    border: 'none',
    background: 'none',
    color: tokens.colorNeutralForeground1,
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    borderRadius: tokens.borderRadiusMedium,
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  rowName: { fontFamily: tokens.fontFamilyMonospace },
  rowBody: { paddingLeft: '30px', paddingBottom: '6px' },
});

type Open = (sno: number, at?: OpenAt) => void;

/** One field of the row, compact: scalars inline, references as chips, containers as their size. */
function FieldValue({ node, onOpen }: { node: JsonNode; onOpen: Open }) {
  const styles = useStyles();
  if (node.link) {
    const l = node.link;
    return (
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
    );
  }
  if (node.kind === 'number') return <span className={styles.number}>{node.text}</span>;
  if (node.kind === 'string') return <span className={styles.string}>{node.text}</span>;
  if (node.kind === 'object')
    return (
      <span className={styles.muted}>
        {node.count ? `{${node.count}}` : '{}'} {node.summary ?? node.typeName ?? ''}
      </span>
    );
  if (node.kind === 'array') return <span className={styles.muted}>{node.count ? `[${formatCount(node.count)}]` : '[]'}</span>;
  return <span className={styles.muted}>{node.text ?? node.kind}</span>;
}

/** The files reading one row, with the fields that do. */
export function RowReaders({ buildId, sno, row, onOpen }: { buildId: string; sno: number; row: string; onOpen: Open }) {
  const styles = useStyles();
  const { data, isLoading, error } = useQuery({
    queryKey: ['rowReaders', buildId, sno, row],
    queryFn: () => rowReaders(buildId, sno, row),
  });
  if (isLoading) return <Spinner size="extra-tiny" label="Finding readers…" labelPosition="after" />;
  if (error) return <Caption1>{String(error)}</Caption1>;
  if (!data || data.length === 0) return <Caption1 className={styles.muted}>No file reads this row by GBID.</Caption1>;
  return (
    <div className={styles.readers}>
      {data.map((r) => (
        <div key={r.source.id} className={styles.reader}>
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
            {r.count > 1 && <Caption1 className={styles.muted}>×{formatCount(r.count)}</Caption1>}
          </div>
          <Paths paths={r.paths} />
        </div>
      ))}
      {data.length >= 500 && <Caption1 className={styles.muted}>First 500 files.</Caption1>}
    </div>
  );
}

/** A row's fields, compact (its header left out). */
export function RowFields({ buildId, sno, pointer, onOpen }: { buildId: string; sno: number; pointer: string[]; onOpen: Open }) {
  const styles = useStyles();
  const fields = useQuery({
    queryKey: ['rowFields', buildId, sno, pointer],
    queryFn: () => jsonChildren(buildId, sno, pointer, { limit: 200, clean: true }),
  });
  if (fields.isLoading) return <Spinner size="extra-tiny" />;
  if (fields.error) return <Caption1>{String(fields.error)}</Caption1>;
  const shown = (fields.data?.nodes ?? []).filter((n) => n.key !== 'tHeader');
  if (shown.length === 0) return null;
  return (
    <div className={styles.fields}>
      {shown.map((n) => (
        <div key={n.key} style={{ display: 'contents' }}>
          <span className={styles.key}>{n.key}</span>
          <span className={styles.value}>
            <FieldValue node={n} onOpen={onOpen} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** The panel above the Fields tree when a row is picked (`#row=Name`). */
export function RowPanel({
  buildId,
  sno,
  row,
  pointer,
  finding,
  onOpen,
  onClear,
}: {
  buildId: string;
  sno: number;
  row: string;
  /** Where the row sits in the file, or null when it isn't there. */
  pointer: string[] | null;
  finding: boolean;
  onOpen: Open;
  onClear: () => void;
}) {
  const styles = useStyles();
  // the row's first list (KeyedDungeonTypes: its dungeons), so Watch this opens ready to save; same query as RowFields
  const fields = useQuery({
    queryKey: ['rowFields', buildId, sno, pointer],
    queryFn: () => jsonChildren(buildId, sno, pointer ?? [], { limit: 200, clean: true }),
    enabled: pointer !== null,
  });
  const list = fields.data?.nodes.find((n) => n.kind === 'array' && n.key !== 'tHeader')?.key;
  return (
    <section className={styles.panel} aria-label={`Row ${row}`}>
      <div className={styles.head}>
        <Caption1 className={styles.muted}>Row</Caption1>
        <span className={styles.title}>{row}</span>
        <span className={styles.grow} />
        <WatchThis buildId={buildId} size="small" tour="row-watch" seed={{ kind: 'rowList', file: String(sno), row, ...(list ? { field: list } : {}) }} />
        <Tooltip content="Close the row" relationship="label">
          <Button size="small" appearance="subtle" icon={<DismissRegular />} onClick={onClear} />
        </Tooltip>
      </div>
      {finding ? (
        <Spinner size="extra-tiny" label="Finding the row…" labelPosition="after" />
      ) : pointer === null ? (
        <Body1 className={styles.muted}>This file has no row named “{row}”.</Body1>
      ) : (
        <>
          <RowFields buildId={buildId} sno={sno} pointer={pointer} onOpen={onOpen} />
          <Caption1 className={styles.muted}>Read by</Caption1>
          <RowReaders buildId={buildId} sno={sno} row={row} onOpen={onOpen} />
        </>
      )}
    </section>
  );
}

/** Referenced by, grouped by row: every row of the table with its readers, filterable by name. */
export function RowsIn({
  buildId,
  sno,
  initialFilter,
  onOpen,
}: {
  buildId: string;
  sno: number;
  initialFilter?: string;
  onOpen: Open;
}) {
  const styles = useStyles();
  const [filter, setFilter] = useState(initialFilter ?? '');
  const [unread, setUnread] = useState(false);
  const [open, setOpen] = useState<Set<string>>(() => new Set(initialFilter ? [initialFilter] : []));
  const { data, isLoading, error } = useQuery({ queryKey: ['entityRows', buildId, sno], queryFn: () => entityRows(buildId, sno) });
  const rows = useMemo(() => {
    const t = filter.trim().toLowerCase();
    return (data ?? []).filter((r) => (unread || r.files > 0) && (!t || r.name.toLowerCase().includes(t)));
  }, [data, filter, unread]);
  if (isLoading) return <Spinner size="small" label="Reading the rows…" />;
  if (error) return <Body1>{String(error)}</Body1>;
  if (!data || data.length === 0) return null;
  const read = data.filter((r) => r.files > 0).length;
  const toggle = (r: RowIn) =>
    setOpen((prev) => {
      const s = new Set(prev);
      if (s.has(r.name)) s.delete(r.name);
      else s.add(r.name);
      return s;
    });
  return (
    <div className={styles.wrap}>
      <div className={styles.bar}>
        <Input
          size="small"
          aria-label="Filter rows"
          placeholder="Filter rows"
          contentBefore={<SearchRegular />}
          value={filter}
          onChange={(_, d) => setFilter(d.value)}
        />
        <Switch label="Show rows nobody reads" checked={unread} onChange={(_, d) => setUnread(d.checked)} />
        <Caption1 className={styles.muted}>
          {formatCount(read)} of {formatCount(data.length)} rows are read by GBID
          {rows.length !== (unread ? data.length : read) && ` · ${formatCount(rows.length)} shown`}
        </Caption1>
      </div>
      {rows.slice(0, 1000).map((r) => {
        const isOpen = open.has(r.name);
        return (
          <div key={`${r.name}:${r.gbid}`}>
            <button type="button" className={styles.rowHead} aria-expanded={isOpen} onClick={() => toggle(r)}>
              {isOpen ? <ChevronDownRegular /> : <ChevronRightRegular />}
              <span className={styles.rowName}>{r.name}</span>
              <Caption1 className={styles.muted}>
                {r.files === 0 ? 'not read' : `${formatCount(r.files)} ${r.files === 1 ? 'file' : 'files'}`}
                {r.refs > r.files && ` · ${formatCount(r.refs)} references`}
              </Caption1>
            </button>
            {isOpen && (
              <div className={styles.rowBody}>
                <RowReaders buildId={buildId} sno={sno} row={r.name} onOpen={onOpen} />
              </div>
            )}
          </div>
        );
      })}
      {rows.length > 1000 && <Caption1 className={styles.muted}>First 1,000 rows; filter to see the rest.</Caption1>}
    </div>
  );
}
