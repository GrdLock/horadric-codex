// "References": everything this file points at, grouped by kind, one row per target with its field paths.
import { useMemo, useRef, useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  makeStyles,
  SearchBox,
  Spinner,
  Subtitle2,
  tokens,
} from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { entityOutgoing, filesWithString, type OutRef, type RefKind } from '../../api';
import { formatCount } from '../../format';
import { RefChip, type OpenAt } from './RefChip';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, gap: '8px' },
  toolbar: { display: 'flex', gap: '12px', alignItems: 'center' },
  filter: { width: '320px' },
  muted: { color: tokens.colorNeutralForeground3 },
  list: { flex: '1 1 auto', minHeight: 0, overflow: 'auto' },
  header: { position: 'absolute', left: 0, right: 0, padding: '12px 8px 4px' },
  row: {
    position: 'absolute',
    left: 0,
    right: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    padding: '6px 8px',
    borderRadius: tokens.borderRadiusMedium,
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  line: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 },
  paths: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  text: { fontFamily: tokens.fontFamilyMonospace, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  dialogList: { display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '420px', overflow: 'auto' },
});

export const KIND_SECTION: Record<RefKind, string> = {
  sno: 'Files',
  marker: 'Markers',
  gbid: 'GameBalance rows',
  image: 'Images',
  label: 'String labels',
  handle: 'Handles',
  text: 'Shared strings',
};

type Row = { type: 'header'; kind: RefKind; count: number } | { type: 'ref'; ref: OutRef };

function matches(ref: OutRef, q: string): boolean {
  if (!q) return true;
  const hay = [ref.target.name, ref.target.display, ref.target.group, ref.detail, ...ref.paths, ref.target.sno?.toString()]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((w) => hay.includes(w));
}

/** Where a reference opens its target: the GameBalance row (detail "Row (type 45)") or the marker. */
export function outAt(ref: OutRef): OpenAt | null {
  if (ref.kind === 'marker' && ref.value !== null) return { marker: ref.value };
  if (ref.kind === 'gbid' && ref.detail && !ref.detail.startsWith('GBID ')) {
    const m = /^(.*) \(type -?\d+\)$/.exec(ref.detail);
    return { row: m ? m[1] : ref.detail };
  }
  return null;
}

export function Paths({ paths }: { paths: string[] }) {
  const styles = useStyles();
  const shown = paths.slice(0, 3).join('   ');
  return (
    <span className={styles.paths} title={paths.join('\n')}>
      {shown}
      {paths.length > 3 && `   +${paths.length - 3} more`}
    </span>
  );
}

export function RefsOut({ buildId, sno, onOpen }: { buildId: string; sno: number; onOpen: (sno: number) => void }) {
  const styles = useStyles();
  const [filter, setFilter] = useState('');
  const [shared, setShared] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ['outgoing', buildId, sno],
    queryFn: () => entityOutgoing(buildId, sno),
  });

  const rows = useMemo(() => {
    const out: Row[] = [];
    const refs = (data ?? []).filter((r) => matches(r, filter.trim()));
    let current: RefKind | null = null;
    for (const ref of refs) {
      if (ref.kind !== current) {
        current = ref.kind;
        out.push({ type: 'header', kind: ref.kind, count: refs.filter((r) => r.kind === ref.kind).length });
      }
      out.push({ type: 'ref', ref });
    }
    return out;
  }, [data, filter]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => listRef.current,
    estimateSize: (i) => (rows[i]?.type === 'header' ? 40 : 52),
    overscan: 12,
    initialRect: { width: 800, height: 600 },
  });

  if (isLoading) return <Spinner size="small" label="Loading references…" />;
  if (error) return <Body1>{String(error)}</Body1>;
  if (!data || data.length === 0) return <Body1 className={styles.muted}>This file doesn't reference anything.</Body1>;

  return (
    <div className={styles.wrap}>
      <div className={styles.toolbar}>
        <SearchBox
          className={styles.filter}
          size="small"
          placeholder="Filter by name, group or field"
          data-help="entity-refs-filter"
          value={filter}
          onChange={(_, d) => setFilter(d.value)}
        />
        <Caption1 className={styles.muted}>
          {formatCount(data.length)} targets · {formatCount(data.reduce((n, r) => n + r.count, 0))} references
        </Caption1>
      </div>
      <div ref={listRef} className={styles.list}>
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            const style = { transform: `translateY(${item.start}px)` };
            if (row.type === 'header') {
              return (
                <div key={`h-${row.kind}`} data-index={item.index} ref={virtualizer.measureElement} className={styles.header} style={style}>
                  <Subtitle2>
                    {KIND_SECTION[row.kind]} <span className={styles.muted}>({formatCount(row.count)})</span>
                  </Subtitle2>
                </div>
              );
            }
            const { ref } = row;
            return (
              <div key={`r-${item.index}`} data-index={item.index} ref={virtualizer.measureElement} className={styles.row} style={style}>
                <div className={styles.line}>
                  {ref.kind === 'text' ? (
                    <>
                      <span className={styles.text}>“{ref.detail}”</span>
                      <Button size="small" appearance="subtle" onClick={() => setShared(ref.detail)}>
                        {ref.value ? `Used by ${formatCount(ref.value)} other files` : 'Not used elsewhere'}
                      </Button>
                    </>
                  ) : (
                    <RefChip
                      kind={ref.kind}
                      sno={ref.target.sno}
                      group={ref.target.group}
                      name={ref.target.name}
                      display={ref.target.display}
                      status={ref.target.status}
                      detail={ref.detail}
                      value={ref.kind === 'marker' ? ref.value : null}
                      marker={ref.marker}
                      at={outAt(ref)}
                      onOpen={onOpen}
                    />
                  )}
                  {ref.count > 1 && <Caption1 className={styles.muted}>×{formatCount(ref.count)}</Caption1>}
                </div>
                <Paths paths={ref.paths} />
              </div>
            );
          })}
        </div>
      </div>
      <SharedStringDialog buildId={buildId} value={shared} onClose={() => setShared(null)} onOpen={onOpen} />
    </div>
  );
}

function SharedStringDialog({
  buildId,
  value,
  onClose,
  onOpen,
}: {
  buildId: string;
  value: string | null;
  onClose: () => void;
  onOpen: (sno: number) => void;
}) {
  const styles = useStyles();
  const { data, isLoading } = useQuery({
    queryKey: ['sharedString', buildId, value],
    queryFn: () => filesWithString(buildId, value ?? ''),
    enabled: value !== null,
  });
  return (
    <Dialog open={value !== null} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Files using “{value}”</DialogTitle>
          <DialogContent>
            {isLoading ? (
              <Spinner size="small" />
            ) : (
              <div className={styles.dialogList}>
                {(data ?? []).map((r) => (
                  <div key={r.source.id} className={styles.line}>
                    <RefChip
                      kind="sno"
                      sno={r.source.sno}
                      group={r.source.group}
                      name={r.source.name}
                      display={r.source.display}
                      status="ok"
                      onOpen={(s) => {
                        onClose();
                        onOpen(s);
                      }}
                    />
                    <Paths paths={r.paths} />
                  </div>
                ))}
              </div>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
