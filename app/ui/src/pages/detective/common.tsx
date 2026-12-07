// Pieces shared by the Detective tools: the build-before pick, the "compare with" dropdown, file links, uncertain
// numbers and the panel layout.
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Caption1, Dropdown, makeStyles, MessageBar, MessageBarBody, Option, tokens, Tooltip } from '@fluentui/react-components';
import type { BuildRow, FileBrief, RefTarget } from '../../api';
import { compareBuilds } from '../ComparePage';
import { groupColor } from '../../groups';
import { plainText } from '../../markup';

export const useToolStyles = makeStyles({
  tools: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px 12px 8px' },
  form: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  input: { minWidth: '240px' },
  picker: { minWidth: '200px' },
  // no top padding: a sticky header stops below it, and rows would show through the gap
  scroll: { overflow: 'auto', flex: '1 1 auto', minHeight: 0, padding: '0 12px 12px' },
  muted: { color: tokens.colorNeutralForeground3 },
  about: { maxWidth: '820px' },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  table: { width: '100%', borderCollapse: 'collapse' },
  // columns keep the widths their headers set, so one long name wraps in its cell instead of widening the table
  fixed: { tableLayout: 'fixed' },
  th: {
    textAlign: 'left',
    fontWeight: tokens.fontWeightSemibold,
    padding: '6px 8px',
    position: 'sticky',
    top: 0,
    // above badges and links in the rows, which are positioned and would otherwise paint over it
    zIndex: 2,
    backgroundColor: tokens.colorNeutralBackground1,
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    userSelect: 'none',
  },
  td: {
    padding: '5px 8px',
    verticalAlign: 'top',
    borderTop: `1px solid ${tokens.colorNeutralStroke3}`,
    // a long name breaks only when it can't fit on its own line (not letter by letter in a squeezed column)
    overflowWrap: 'break-word',
  },
  row: { cursor: 'pointer', ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover } },
  badges: { display: 'flex', gap: '4px', flexWrap: 'wrap' },
  more: { alignSelf: 'flex-start', marginTop: '8px' },
});

const useStackStyles = makeStyles({
  wrap: { containerType: 'inline-size' },
  // In a narrow panel each row becomes a block: the cells stack, each under its column's name.
  table: {
    '@container (max-width: 620px)': {
      display: 'block',
      '& thead': { display: 'none' },
      '& tbody': { display: 'block' },
      '& tr': { display: 'block', padding: '6px 0', borderTop: `1px solid ${tokens.colorNeutralStroke3}` },
      '& td': { display: 'block', borderTop: 'none', padding: '2px 8px' },
      '& td[data-label]::before': {
        content: 'attr(data-label)',
        display: 'block',
        color: tokens.colorNeutralForeground3,
        fontSize: tokens.fontSizeBase100,
        fontWeight: tokens.fontWeightSemibold,
      },
      '& td[data-label=""]::before': { display: 'none' },
    },
  },
});

/**
 * A Detective table that stacks its cells in a narrow panel. Each body cell is labelled with its column's header
 * text (kept in step as rows change), which the narrow layout shows above the cell.
 */
export function StackTable({ className, children }: { className?: string; children: ReactNode }) {
  const styles = useStackStyles();
  const ref = useRef<HTMLTableElement>(null);
  useLayoutEffect(() => {
    const table = ref.current;
    if (!table) return;
    const label = () => {
      const heads = [...table.querySelectorAll('thead th')].map((th) => (th.textContent ?? '').replace(/\s*[↑↓]$/, '').trim());
      for (const tr of table.querySelectorAll('tbody tr')) {
        let col = 0;
        for (const cell of tr.children) {
          const td = cell as HTMLTableCellElement;
          const text = td.colSpan > 1 ? '' : (heads[col] ?? '');
          if (td.dataset.label !== text) td.dataset.label = text;
          col += td.colSpan || 1;
        }
      }
    };
    label();
    const watch = new MutationObserver(label);
    watch.observe(table, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, []);
  return (
    <div className={styles.wrap}>
      <table ref={ref} className={[className, styles.table].filter(Boolean).join(' ')}>
        {children}
      </table>
    </div>
  );
}

/** The build indexed just before `id` (by version, then index time), or undefined. */
export function buildBefore(ready: BuildRow[], id: string | undefined): BuildRow | undefined {
  const sorted = [...ready].sort((a, b) => compareBuilds(a, b) || (a.indexedAt ?? 0) - (b.indexedAt ?? 0));
  const i = sorted.findIndex((b) => b.id === id);
  return i > 0 ? sorted[i - 1] : undefined;
}

/**
 * Which older build to compare with: `value` from the address ("none" = no comparison), else the build before.
 * Returns the build id or undefined.
 */
export function pickVs(ready: BuildRow[], build: string, value: string | undefined): string | undefined {
  if (value === 'none') return undefined;
  if (value && value !== build && ready.some((b) => b.id === value)) return value;
  return buildBefore(ready, build)?.id;
}

export function VsPicker({
  ready,
  build,
  vs,
  onPick,
  prefix = 'Compare with',
}: {
  ready: BuildRow[];
  build: string;
  vs: string | undefined;
  onPick: (v: string) => void;
  prefix?: string;
}) {
  const styles = useToolStyles();
  const others = ready.filter((b) => b.id !== build);
  const label = (id: string | undefined) => (id ? `${prefix} ${ready.find((b) => b.id === id)?.label ?? id}` : 'No comparison');
  return (
    <Dropdown
      className={styles.picker}
      aria-label={prefix}
      value={label(vs)}
      selectedOptions={[vs ?? 'none']}
      onOptionSelect={(_, d) => d.optionValue && onPick(d.optionValue)}
    >
      <Option value="none" text="No comparison">
        No comparison
      </Option>
      {others.map((b) => (
        <Option key={b.id} value={b.id} text={label(b.id)}>
          {label(b.id)}
        </Option>
      ))}
    </Dropdown>
  );
}

const useLinkStyles = makeStyles({
  link: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    border: 'none',
    background: 'none',
    padding: 0,
    font: 'inherit',
    color: tokens.colorBrandForegroundLink,
    textAlign: 'left',
    cursor: 'pointer',
    minWidth: 0,
    maxWidth: '100%',
    ':hover': { textDecorationLine: 'underline' },
  },
  // a long name with no spaces wraps inside its cell instead of running under the next column
  name: { minWidth: 0, overflowWrap: 'anywhere' },
  dot: { width: '8px', height: '8px', borderRadius: '50%', flexShrink: 0 },
});

/** A file as a link: group dot, display name (or name), opens the file. */
export function FileLink({ file, onOpen, showGroup }: { file: FileBrief; onOpen: (sno: number) => void; showGroup?: boolean }) {
  const styles = useLinkStyles();
  const shown = file.display ? plainText(file.display) : file.name;
  return (
    <Tooltip content={`${file.group}/${file.name} · SNO ${file.sno}`} relationship="description">
      <button
        type="button"
        className={styles.link}
        onClick={(e) => {
          e.stopPropagation();
          onOpen(file.sno);
        }}
      >
        <span className={styles.dot} style={{ backgroundColor: groupColor(file.group) }} />
        <span className={styles.name}>{showGroup ? `${file.group}/${shown}` : shown}</span>
      </button>
    </Tooltip>
  );
}

/** A reference target as a file link (plain text when it has no SNO). */
export function RefLink({ target, onOpen, showGroup }: { target: Pick<RefTarget, 'sno' | 'group' | 'name' | 'display'>; onOpen: (sno: number) => void; showGroup?: boolean }) {
  if (target.sno === null) return <>{target.name ?? '?'}</>;
  const file: FileBrief = { id: target.sno, sno: target.sno, group: target.group ?? '?', name: target.name ?? String(target.sno), display: target.display };
  return <FileLink file={file} onOpen={onOpen} showGroup={showGroup} />;
}

/** A raw enum number with its name when the app has one; a "?" when the meaning is a guess or unknown. */
export function EnumNumber({ value, name, uncertain }: { value: number; name: string | null; uncertain: boolean }) {
  const styles = useToolStyles();
  const tip = name
    ? uncertain
      ? `${name}? — the app's guess; the export only keeps the number ${value}.`
      : `${name} (${value})`
    : `The export only keeps the number ${value}; what it means isn't known.`;
  return (
    <Tooltip content={tip} relationship="description">
      <span>
        {name ?? value}
        {uncertain && <Caption1 className={styles.muted}>?</Caption1>}
      </span>
    </Tooltip>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <MessageBar intent="error">
      <MessageBarBody>{error instanceof Error ? error.message : String(error)}</MessageBarBody>
    </MessageBar>
  );
}

/** Sorting state for a table: the column key and direction. */
export type Sort<K extends string> = { key: K; desc: boolean };

export function SortHeader<K extends string>({
  label,
  k,
  sort,
  onSort,
  className,
}: {
  label: ReactNode;
  k: K;
  sort: Sort<K>;
  onSort: (s: Sort<K>) => void;
  className?: string;
}) {
  const active = sort.key === k;
  return (
    <th
      className={className}
      aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : 'none'}
      onClick={() => onSort({ key: k, desc: active ? !sort.desc : false })}
    >
      {label}
      {active ? (sort.desc ? ' ↓' : ' ↑') : ''}
    </th>
  );
}
