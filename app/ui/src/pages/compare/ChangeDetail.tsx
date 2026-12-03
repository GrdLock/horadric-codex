// One changed file: what kind of change, its field diff (old | new per path) and, for StringLists, the text
// label by label with the changed words highlighted.
import { useState } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  Spinner,
  Subtitle1,
  Subtitle2,
  Switch,
  tokens,
} from '@fluentui/react-components';
import { OpenRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { compareFile, type Change, type CompareSide, type DiffRow, type LabelChange } from '../../api';
import { formatBytes, formatCount } from '../../format';
import { groupColor } from '../../groups';
import { wordDiff } from './wordDiff';
import { StatusBadge, VerdictBadge } from './badges';
import { MarkerSection } from './MarkerChanges';
import { plainText } from '../../markup';
import { AddToNotebook } from '../../notebooks/AddToNotebook';
import { fieldDiffBlock, textDiffBlock } from '../../notebooks/blocks';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 },
  head: { display: 'flex', flexDirection: 'column', gap: '6px' },
  titleRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  title: { wordBreak: 'break-word' },
  dot: { width: '10px', height: '10px', borderRadius: '50%', flexShrink: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, wordBreak: 'break-all' },
  actions: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  sectionHead: { display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '6px', flexWrap: 'wrap' },
  table: { width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' },
  th: {
    textAlign: 'left',
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground2,
    padding: '4px 8px',
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  td: {
    verticalAlign: 'top',
    padding: '5px 8px',
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
    wordBreak: 'break-word',
  },
  labelCell: { width: '22%' },
  noiseRow: { opacity: 0.55 },
  fieldRows: { display: 'flex', flexDirection: 'column' },
  fieldRow: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: '6px 0',
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
  },
  fieldHead: { display: 'flex', alignItems: 'baseline', gap: '6px', flexWrap: 'wrap' },
  values: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '6px' },
  value: {
    padding: '3px 6px',
    borderRadius: tokens.borderRadiusSmall,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    borderLeft: `3px solid ${tokens.colorNeutralStroke2}`,
  },
  valueAdd: { borderLeftColor: tokens.colorPaletteGreenBorder2 },
  valueDel: { borderLeftColor: tokens.colorPaletteRedBorder2 },
  del: {
    backgroundColor: tokens.colorPaletteRedBackground2,
    color: tokens.colorPaletteRedForeground2,
    textDecorationLine: 'line-through',
    borderRadius: '2px',
  },
  add: {
    backgroundColor: tokens.colorPaletteGreenBackground2,
    color: tokens.colorPaletteGreenForeground2,
    borderRadius: '2px',
  },
  empty: { color: tokens.colorNeutralForeground3, fontStyle: 'italic' },
});

const KIND_LABEL: Record<DiffRow['kind'], string> = { add: 'added', del: 'removed', chg: 'changed', type: 'type' };

function Highlighted({ oldText, newText, side }: { oldText: string; newText: string; side: 'old' | 'new' }) {
  const styles = useStyles();
  return (
    <>
      {wordDiff(oldText, newText)
        .filter((p) => p.op === 'same' || (side === 'old' ? p.op === 'del' : p.op === 'add'))
        .map((p, i) => (
          <span key={i} className={p.op === 'del' ? styles.del : p.op === 'add' ? styles.add : undefined}>
            {p.text}
          </span>
        ))}
    </>
  );
}

export function TextChanges({ changes, unchanged, title }: { changes: LabelChange[]; unchanged: number; title: string }) {
  const styles = useStyles();
  return (
    <section>
      <div className={styles.sectionHead}>
        <Subtitle2>Text</Subtitle2>
        <Caption1 className={styles.muted}>
          {formatCount(changes.length)} labels differ · {formatCount(unchanged)} unchanged
        </Caption1>
        <AddToNotebook
          size="small"
          newTitle={title}
          make={() => [textDiffBlock(`${title} (text)`, changes, plainText)]}
        />
      </div>
      <table className={styles.table}>
        <thead>
          <tr>
            <th className={mergeClasses(styles.th, styles.labelCell)}>Label</th>
            <th className={styles.th}>Before</th>
            <th className={styles.th}>After</th>
          </tr>
        </thead>
        <tbody>
          {changes.map((c) => (
            <tr key={c.label}>
              <td className={mergeClasses(styles.td, styles.mono)}>{c.label}</td>
              <td className={styles.td}>
                {c.old === null ? (
                  <span className={styles.empty}>new label</span>
                ) : c.new === null ? (
                  <span className={styles.del}>{c.old}</span>
                ) : (
                  <Highlighted oldText={c.old} newText={c.new} side="old" />
                )}
              </td>
              <td className={styles.td}>
                {c.new === null ? (
                  <span className={styles.empty}>removed</span>
                ) : c.old === null ? (
                  <span className={styles.add}>{c.new}</span>
                ) : (
                  <Highlighted oldText={c.old} newText={c.new} side="new" />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Field diff rows, old | new per path with the changed words highlighted. */
export function DiffRowList({ rows }: { rows: DiffRow[] }) {
  const styles = useStyles();
  return (
    <div className={styles.fieldRows}>
      {rows.map((r, i) => (
        <div key={i} className={mergeClasses(styles.fieldRow, r.noise ? styles.noiseRow : undefined)}>
          <div className={styles.fieldHead}>
            <Badge
              size="small"
              appearance="tint"
              color={r.kind === 'add' ? 'success' : r.kind === 'del' ? 'danger' : r.kind === 'type' ? 'warning' : 'informative'}
            >
              {KIND_LABEL[r.kind]}
            </Badge>
            <span className={styles.mono}>{r.path || '(root)'}</span>
            {r.noise && <Caption1 className={styles.muted}>noise: {r.noise}</Caption1>}
          </div>
          {r.kind === 'add' || r.kind === 'del' ? (
            <div className={mergeClasses(styles.value, styles.mono, r.kind === 'add' ? styles.valueAdd : styles.valueDel)}>
              {r.kind === 'add' ? r.new : r.old}
            </div>
          ) : (
            <div className={styles.values}>
              <div className={mergeClasses(styles.value, styles.mono)} title="Before">
                {r.kind === 'chg' ? <Highlighted oldText={r.old} newText={r.new} side="old" /> : r.old}
              </div>
              <div className={mergeClasses(styles.value, styles.mono)} title="After">
                {r.kind === 'chg' ? <Highlighted oldText={r.old} newText={r.new} side="new" /> : r.new}
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function FieldChanges({ change, rows, title }: { change: Change; rows: DiffRow[]; title: string }) {
  const styles = useStyles();
  const noiseCount = rows.filter((r) => r.noise).length;
  const [showNoise, setShowNoise] = useState(change.verdict !== 'real');
  const shown = showNoise ? rows : rows.filter((r) => !r.noise);
  return (
    <section>
      <div className={styles.sectionHead}>
        <Subtitle2>Fields</Subtitle2>
        <Caption1 className={styles.muted}>
          {formatCount(change.nTotal ?? rows.length)} changes
          {change.nNoise ? ` · ${formatCount(change.nNoise)} of them noise` : ''}
        </Caption1>
        {noiseCount > 0 && (
          <Switch
            checked={showNoise}
            onChange={(_, d) => setShowNoise(d.checked)}
            label={`Show noise (${formatCount(noiseCount)})`}
          />
        )}
        {shown.length > 0 && (
          <AddToNotebook
            size="small"
            newTitle={title}
            make={() => [
              fieldDiffBlock(title, shown, change.truncated ? (change.nTotal ?? rows.length) - rows.length : 0),
            ]}
          />
        )}
      </div>
      {change.truncated && (
        <Caption1 className={styles.muted}>
          Showing the first {formatCount(rows.length)} of {formatCount(change.nTotal ?? 0)} changes.
        </Caption1>
      )}
      {shown.length === 0 ? (
        <Body1 className={styles.muted}>
          {rows.length === 0
            ? 'No field differs once ignored keys (type hashes and similar) are left out.'
            : 'Every change in this file matches a noise rule. Turn on "Show noise" to see them.'}
        </Body1>
      ) : (
        <DiffRowList rows={shown} />
      )}
    </section>
  );
}

export function ChangeDetail({
  a,
  b,
  changeId,
  onOpen,
}: {
  a: CompareSide;
  b: CompareSide;
  changeId: number;
  onOpen: (build: string, sno: number) => void;
}) {
  const styles = useStyles();
  const { data, isLoading, error } = useQuery({
    queryKey: ['compareFile', a.id, b.id, changeId],
    queryFn: () => compareFile(a.id, b.id, changeId),
  });
  if (isLoading) return <Spinner size="small" label="Comparing the two files…" />;
  if (error)
    return (
      <MessageBar intent="error">
        <MessageBarBody>{String(error)}</MessageBarBody>
      </MessageBar>
    );
  if (!data) return <Body1 className={styles.muted}>This change is no longer in the list. Refresh the compare.</Body1>;
  const c = data.change;
  const title = `${c.group}/${c.name}: ${a.label} → ${b.label}`;
  return (
    <div className={styles.wrap}>
      <div className={styles.head}>
        <div className={styles.titleRow}>
          <span className={styles.dot} style={{ backgroundColor: groupColor(c.group) }} />
          <Subtitle1 className={styles.title}>{c.name}</Subtitle1>
          <StatusBadge status={c.status} />
          <VerdictBadge verdict={c.verdict} />
        </div>
        <Caption1 className={styles.muted}>
          {c.group}
          {c.snoB !== null ? ` · SNO ${c.snoB}` : c.snoA !== null ? ` · SNO ${c.snoA}` : ''}
          {c.snoChanged && c.snoA !== null ? ` (was ${c.snoA})` : ''}
          {c.sizeA !== null && c.sizeB !== null
            ? ` · ${formatBytes(c.sizeA)} → ${formatBytes(c.sizeB)}`
            : c.sizeA !== null
              ? ` · ${formatBytes(c.sizeA)}`
              : c.sizeB !== null
                ? ` · ${formatBytes(c.sizeB)}`
                : ''}
        </Caption1>
        {c.status === 'renamed' && (
          <Caption1 className={styles.mono}>
            {c.relpathA} → {c.relpathB}
            {c.caseOnly ? ' (only the letter case changed)' : ''}
          </Caption1>
        )}
        <div className={styles.actions}>
          {c.snoA !== null && (
            <Button size="small" icon={<OpenRegular />} onClick={() => onOpen(a.id, c.snoA!)}>
              Open in {a.label}
            </Button>
          )}
          {c.snoB !== null && (
            <Button size="small" icon={<OpenRegular />} onClick={() => onOpen(b.id, c.snoB!)}>
              Open in {b.label}
            </Button>
          )}
        </div>
      </div>
      {c.status === 'added' && <Body1>New in {b.label}; {a.label} has no file at this path or with this SNO.</Body1>}
      {c.status === 'removed' && <Body1>Gone in {b.label}; it has no file at this path or with this SNO.</Body1>}
      {c.contentSame && <Body1>Only the file name changed; the content is byte for byte the same.</Body1>}
      {c.diffState === 'error' && (
        <MessageBar intent="error">
          <MessageBarBody>Couldn't diff this file: {c.error}</MessageBarBody>
        </MessageBar>
      )}
      {data.strings && data.strings.changes.length > 0 && (
        <TextChanges changes={data.strings.changes} unchanged={data.strings.unchanged} title={title} />
      )}
      {c.group.toLowerCase() === 'markerset' && (c.status === 'modified' || c.status === 'renamed') && !c.contentSame && (
        <MarkerSection a={a.id} b={b.id} changeId={c.id} />
      )}
      {c.diffState === 'done' && <FieldChanges key={c.id} change={c} rows={data.rows} title={title} />}
    </div>
  );
}
