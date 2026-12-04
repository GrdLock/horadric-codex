// The Reports view of the Compare page: watch lists (named patterns over file names, sorted by what happened to the
// matching files) and the reference reports (new files nothing references, files something newly references,
// files whose references changed, references that newly point at nothing).
import { useState, type ReactNode } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Dropdown,
  Field,
  Input,
  makeStyles,
  mergeClasses,
  Option,
  OptionGroup,
  Spinner,
  Subtitle2,
  Switch,
  tokens,
} from '@fluentui/react-components';
import { AddRegular, DeleteRegular, EditRegular } from '@fluentui/react-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  compareRefReport,
  compareWatch,
  setWatchList,
  watchLists,
  type DanglingTarget,
  type RefFile,
  type RefReport,
  type RefReportKind,
  type ReportTarget,
  type ReportFile,
  type WatchList,
} from '../../api';
import { formatCount } from '../../format';
import { groupColor, STATUS_TEXT } from '../../groups';
import { GroupChips } from '../GroupChips';
import { useUndoToast } from '../../shell/undo';

const REF_KINDS: { kind: RefReportKind; label: string; about: string }[] = [
  {
    kind: 'unreferenced',
    label: 'New files nothing references',
    about: 'Added files with no incoming reference in the newer build: unused, placed by the server, or not wired up yet.',
  },
  {
    kind: 'newlyReferenced',
    label: 'Old files newly referenced',
    about: 'Files in both builds that nothing referenced before and something references now.',
  },
  {
    kind: 'refsChanged',
    label: 'References changed',
    about: 'Files in both builds whose outgoing references changed: targets added and removed.',
  },
  {
    kind: 'newDangling',
    label: 'New dangling references',
    about: 'References that newly point at no exported file: missing, not exported, encrypted or replaced targets.',
  },
  {
    kind: 'unlocked',
    label: 'Unlocked',
    about: 'Files encrypted in the older build that the newer build exports: content that became readable.',
  },
  {
    kind: 'newlyEncrypted',
    label: 'Newly encrypted',
    about: 'Files the older build exports that are encrypted in the newer one (listed from the older build).',
  },
];

const WATCH_PREFIX = 'watch:';
const NEW_LIST = '\u0000new';
const PAGE = 200;

/** The report picked in the address: a reference report kind, or `watch:<list name>`. */
export function reportLabel(report: string): string {
  if (report.startsWith(WATCH_PREFIX)) return report.slice(WATCH_PREFIX.length);
  return REF_KINDS.find((k) => k.kind === report)?.label ?? report;
}

const useStyles = makeStyles({
  scroll: { overflow: 'auto', flex: '1 1 auto', minHeight: 0, padding: '4px 8px 8px' },
  muted: { color: tokens.colorNeutralForeground3 },
  tools: { display: 'flex', flexDirection: 'column', gap: '6px', padding: '0 8px 8px' },
  pickRow: { display: 'flex', alignItems: 'center', gap: '4px' },
  picker: { flex: '1 1 auto', minWidth: 0 },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, wordBreak: 'break-all' },
  editor: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '8px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  editorActions: { display: 'flex', gap: '6px' },
  summary: { display: 'flex', flexDirection: 'column', gap: '2px', paddingBottom: '4px' },

  pattern: {
    display: '-webkit-box',
    WebkitLineClamp: 2,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
    padding: 0,
    border: 'none',
    background: 'none',
    color: tokens.colorNeutralForeground3,
    textAlign: 'left',
    cursor: 'pointer',
  },
  patternOpen: { display: 'block' },
  dot: { width: '8px', height: '8px', borderRadius: '50%', flexShrink: 0 },
  section: { display: 'flex', flexDirection: 'column', gap: '2px', paddingTop: '10px' },
  sectionHead: { display: 'flex', alignItems: 'baseline', gap: '8px', padding: '0 2px 4px' },
  row: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    padding: '5px 8px',
    borderRadius: tokens.borderRadiusMedium,
    cursor: 'pointer',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  selected: { backgroundColor: tokens.colorSubtleBackgroundSelected, ':hover': { backgroundColor: tokens.colorSubtleBackgroundSelected } },
  line: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 },
  name: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  targets: { paddingLeft: '14px', display: 'flex', flexDirection: 'column', gap: '1px' },
  add: { color: tokens.colorPaletteGreenForeground2 },
  del: { color: tokens.colorPaletteRedForeground2 },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    padding: '8px',
    marginTop: '6px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
});

function targetText(t: ReportTarget): string {
  if (t.name) return t.group ? `${t.group}/${t.name}` : t.name;
  return t.group ? `${t.group} #${t.sno}` : `SNO ${t.sno}`;
}

function matches(text: string | undefined, ...names: (string | null | undefined)[]): boolean {
  if (!text) return true;
  const q = text.toLowerCase();
  return names.some((n) => n?.toLowerCase().includes(q));
}

/** One file of a report; opens its change, or the file itself when it didn't change. */
function FileRow({
  file,
  selected,
  onPick,
  children,
}: {
  file: ReportFile;
  selected: boolean;
  onPick: (file: ReportFile) => void;
  children?: ReactNode;
}) {
  const styles = useStyles();
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      className={mergeClasses(styles.row, selected && styles.selected)}
      onClick={() => onPick(file)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPick(file);
        }
      }}
    >
      <div className={styles.line}>
        <span className={styles.dot} style={{ backgroundColor: groupColor(file.group) }} />
        <span className={styles.name}>{file.name}</span>
        <Caption1 className={styles.muted}>{file.group}</Caption1>
      </div>
      {children}
    </div>
  );
}

function Section<T>({
  title,
  items,
  about,
  render,
}: {
  title: string;
  items: T[];
  about?: string;
  render: (item: T) => ReactNode;
}) {
  const styles = useStyles();
  const [shown, setShown] = useState(PAGE);
  if (items.length === 0) return null;
  return (
    <section className={styles.section} aria-label={title}>
      <div className={styles.sectionHead}>
        <Subtitle2>{title}</Subtitle2>
        <Caption1 className={styles.muted}>{formatCount(items.length)}</Caption1>
        {about && <Caption1 className={styles.muted}>{about}</Caption1>}
      </div>
      {items.slice(0, shown).map(render)}
      {shown < items.length && (
        <Button size="small" onClick={() => setShown(shown + PAGE)}>
          Show more ({formatCount(items.length - shown)} left)
        </Button>
      )}
    </section>
  );
}

function WatchEditor({
  initial,
  onDone,
}: {
  initial: WatchList | null;
  onDone: (saved: WatchList | null) => void;
}) {
  const styles = useStyles();
  const client = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [pattern, setPattern] = useState(initial?.pattern ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      let lists = await setWatchList(name.trim(), pattern.trim());
      if (initial && initial.name !== name.trim()) lists = await setWatchList(initial.name, null);
      client.setQueryData(['watchLists'], lists);
      onDone({ name: name.trim(), pattern: pattern.trim() });
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className={styles.editor}>
      <Field label="Name" size="small">
        <Input size="small" value={name} onChange={(_, d) => setName(d.value)} />
      </Field>
      <Field
        label="Pattern"
        size="small"
        hint="A regular expression matched against file names, ignoring case. Example: ^S1[0-9]_|secret|hidden"
        validationMessage={error ?? undefined}
      >
        <Input
          size="small"
          className={styles.mono}
          value={pattern}
          onChange={(_, d) => setPattern(d.value)}
          onKeyDown={(e) => e.key === 'Enter' && name.trim() && pattern.trim() && void save()}
        />
      </Field>
      <div className={styles.editorActions}>
        <Button size="small" appearance="primary" disabled={saving || !name.trim() || !pattern.trim()} onClick={() => void save()}>
          Save
        </Button>
        <Button size="small" onClick={() => onDone(null)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function WatchResults({
  a,
  b,
  list,
  art,
  text,
  selected,
  onPick,
}: {
  a: string;
  b: string;
  list: WatchList;
  art: boolean;
  text: string | undefined;
  selected: number | undefined;
  onPick: (file: ReportFile) => void;
}) {
  const styles = useStyles();
  const [group, setGroup] = useState<string | undefined>();
  const { data, isLoading, error } = useQuery({
    queryKey: ['compareWatch', a, b, list.pattern, art],
    queryFn: () => compareWatch(a, b, list.pattern, art),
  });
  if (isLoading) return <Spinner size="tiny" label="Matching file names in both builds…" />;
  if (error) return <Body1>{String(error)}</Body1>;
  if (!data) return null;
  const keep = (f: ReportFile) => (!group || f.group === group) && matches(text, f.name);
  const row = (f: ReportFile) => (
    <FileRow key={`${f.group}/${f.sno}`} file={f} selected={f.change !== null && f.change === selected} onPick={onPick} />
  );
  return (
    <>
      <Caption1 className={styles.muted}>
        {formatCount(data.matched)} matching files in the newer build · {formatCount(data.format)} format only ·{' '}
        {formatCount(data.identical)} identical
      </Caption1>
      <GroupChips groups={data.groups} selected={group} onSelect={setGroup} />
      {data.matched === 0 && data.removed.length === 0 && (
        <Body1 className={styles.muted}>No file name matches this pattern.</Body1>
      )}
      <Section title="New" items={data.added.filter(keep)} render={row} />
      <Section title="Real changes" items={data.real.filter(keep)} render={row} />
      <Section title="Renamed" items={data.renamed.filter(keep)} render={row} />
      <Section title="Not diffed yet" items={data.pending.filter(keep)} render={row} about="run the field diff to sort these" />
      <Section title="Removed" items={data.removed.filter(keep)} render={row} />
    </>
  );
}

function TargetLines({ file }: { file: RefFile }) {
  const styles = useStyles();
  const more = (shown: number, total: number) =>
    total > shown ? <Caption1 className={styles.muted}>and {formatCount(total - shown)} more</Caption1> : null;
  return (
    <div className={styles.targets}>
      {file.added.slice(0, 6).map((t) => (
        <span key={`a${t.sno}`} className={mergeClasses(styles.mono, styles.add)}>
          + {targetText(t)}
        </span>
      ))}
      {more(Math.min(6, file.added.length), file.addedTotal)}
      {file.removed.slice(0, 6).map((t) => (
        <span key={`r${t.sno}`} className={mergeClasses(styles.mono, styles.del)}>
          − {targetText(t)}
        </span>
      ))}
      {more(Math.min(6, file.removed.length), file.removedTotal)}
    </div>
  );
}

function DanglingCard({
  d,
  selected,
  onPick,
}: {
  d: DanglingTarget;
  selected: number | undefined;
  onPick: (file: ReportFile) => void;
}) {
  const styles = useStyles();
  return (
    <div className={styles.card}>
      <div className={styles.line}>
        <span className={mergeClasses(styles.mono, styles.name)}>{targetText(d.target)}</span>
        <Badge appearance="tint" color={d.status === 'encrypted' ? 'warning' : 'danger'} size="small">
          {STATUS_TEXT[d.status] ?? d.status}
        </Badge>
      </div>
      <Caption1 className={styles.muted}>
        newly referenced by {formatCount(d.sourcesTotal)} {d.sourcesTotal === 1 ? 'file' : 'files'}
      </Caption1>
      {d.sources.map((f) => (
        <FileRow key={f.sno} file={f} selected={f.change !== null && f.change === selected} onPick={onPick} />
      ))}
      {d.sourcesTotal > d.sources.length && (
        <Caption1 className={styles.muted}>and {formatCount(d.sourcesTotal - d.sources.length)} more</Caption1>
      )}
    </div>
  );
}

const FOLD_KEY = 'hc.foldStringLists';

function readFold(): boolean {
  try {
    return localStorage.getItem(FOLD_KEY) !== '0';
  } catch {
    return true;
  }
}

/** String lists whose owner is in the same list are folded under it; the rest keep their row. */
export function foldStringLists(files: RefFile[]): { rows: RefFile[]; folded: Map<number, RefFile[]> } {
  const listed = new Set(files.map((f) => f.file.sno));
  const folded = new Map<number, RefFile[]>();
  const rows: RefFile[] = [];
  for (const f of files) {
    const owner = f.owner?.sno;
    if (owner !== undefined && owner !== f.file.sno && listed.has(owner)) {
      folded.set(owner, [...(folded.get(owner) ?? []), f]);
    } else rows.push(f);
  }
  return { rows, folded };
}

function RefResults({
  a,
  b,
  kind,
  art,
  text,
  selected,
  onPick,
}: {
  a: string;
  b: string;
  kind: RefReportKind;
  art: boolean;
  text: string | undefined;
  selected: number | undefined;
  onPick: (file: ReportFile) => void;
}) {
  const styles = useStyles();
  const [group, setGroup] = useState<string | undefined>();
  const [fold, setFold] = useState(readFold);
  const full = useQuery({
    queryKey: ['compareRefReport', a, b, kind, art],
    queryFn: () => compareRefReport(a, b, kind, art),
  });
  const listedIn = (r: RefReport) => (kind === 'newDangling' ? r.dangling.length : r.files.length);
  // a capped list can't be filtered here: ask for the group's own list
  const capped = full.data !== undefined && full.data.total > listedIn(full.data);
  const byGroup = useQuery({
    queryKey: ['compareRefReport', a, b, kind, art, group],
    queryFn: () => compareRefReport(a, b, kind, art, group),
    enabled: capped && group !== undefined,
  });
  const about = REF_KINDS.find((k) => k.kind === kind)?.about;
  const { data, isLoading, error } = capped && group !== undefined ? byGroup : full;
  if (isLoading) return <Spinner size="tiny" label="Reading the references of both builds…" />;
  if (error) return <Body1>{String(error)}</Body1>;
  if (!data || !full.data) return null;
  const listed = listedIn(data);
  const filtered = data.files.filter((f) => (!group || f.file.group === group) && matches(text, f.file.name));
  const canFold = kind !== 'newDangling' && filtered.some((f) => f.owner);
  const { rows: files, folded } = fold && canFold ? foldStringLists(filtered) : { rows: filtered, folded: new Map<number, RefFile[]>() };
  const foldedCount = [...folded.values()].reduce((n, l) => n + l.length, 0);
  const dangling = data.dangling
    .map((d) => (group ? { ...d, sources: d.sources.filter((s) => s.group === group) } : d))
    .filter((d) => d.sources.length > 0 || !group)
    .filter((d) => matches(text, d.target.name, ...d.sources.map((s) => s.name)));
  return (
    <>
      <div className={styles.summary}>
        <Caption1 className={styles.muted}>{about}</Caption1>
        <Caption1 className={styles.muted}>
          {formatCount(data.total)} {kind === 'newDangling' ? 'targets' : 'files'}
          {data.total > listed ? ` (first ${formatCount(listed)} listed)` : ''}
        </Caption1>
      </div>
      <GroupChips groups={full.data.groups} selected={group} onSelect={setGroup} />
      {canFold && (
        <Switch
          checked={fold}
          onChange={(_, d) => {
            setFold(d.checked);
            try {
              localStorage.setItem(FOLD_KEY, d.checked ? '1' : '0');
            } catch {
              // a per-viewer convenience only
            }
          }}
          label={`Fold string lists under their owner${fold && foldedCount > 0 ? ` (${formatCount(foldedCount)} folded)` : ''}`}
        />
      )}
      {data.total === 0 && <Body1 className={styles.muted}>Nothing to report.</Body1>}
      {kind === 'newDangling' ? (
        <Section title="Targets" items={dangling} render={(d) => <DanglingCard key={d.target.sno} d={d} selected={selected} onPick={onPick} />} />
      ) : (
        <Section
          title="Files"
          items={files}
          render={(f) => (
            <FileRow key={f.file.sno} file={f.file} selected={f.file.change !== null && f.file.change === selected} onPick={onPick}>
              {kind === 'newlyReferenced' && (
                <Caption1 className={styles.muted}>
                  {formatCount(f.referrers)} incoming {f.referrers === 1 ? 'reference' : 'references'} now
                </Caption1>
              )}
              {kind === 'refsChanged' && <TargetLines file={f} />}
              {(kind === 'unlocked' || kind === 'newlyEncrypted') && (
                <Caption1 className={styles.muted}>
                  {kind === 'unlocked' ? 'was encrypted' : 'now encrypted'}
                  {f.key ? ` with key ${f.key}` : ' (key not named)'}
                </Caption1>
              )}
              {folded.get(f.file.sno)?.map((l) => (
                <Caption1 key={l.file.sno} className={styles.muted}>
                  + its string list <span className={styles.mono}>{l.file.name}</span>
                </Caption1>
              ))}
              {f.owner && !folded.has(f.owner.sno) && fold && (
                <Caption1 className={styles.muted}>
                  string list of <span className={styles.mono}>{targetText(f.owner)}</span>
                </Caption1>
              )}
            </FileRow>
          )}
        />
      )}
    </>
  );
}

/** The Reports view of the Compare page. */
export function ReportsView({
  a,
  b,
  report,
  onReport,
  art,
  text,
  selected,
  onSelect,
  onOpen,
}: {
  a: string;
  b: string;
  report: string | undefined;
  onReport: (report: string) => void;
  art: boolean;
  text: string | undefined;
  selected: number | undefined;
  onSelect: (change: number) => void;
  onOpen: (build: string, sno: number) => void;
}) {
  const styles = useStyles();
  const client = useQueryClient();
  const { data: lists } = useQuery({ queryKey: ['watchLists'], queryFn: watchLists });
  const [editing, setEditing] = useState<WatchList | 'new' | null>(null);
  const [patternOpen, setPatternOpen] = useState(false);

  const current = report ?? (lists && lists.length > 0 ? `${WATCH_PREFIX}${lists[0].name}` : 'unreferenced');
  const list = current.startsWith(WATCH_PREFIX)
    ? lists?.find((l) => l.name === current.slice(WATCH_PREFIX.length))
    : undefined;
  const kind = REF_KINDS.find((k) => k.kind === current)?.kind;

  const pick = (f: ReportFile) => {
    if (f.change !== null) onSelect(f.change);
    else onOpen(b, f.sno);
  };
  const undoable = useUndoToast();
  const remove = async (l: WatchList) => {
    const left = await setWatchList(l.name, null);
    client.setQueryData(['watchLists'], left);
    onReport(left.length > 0 ? `${WATCH_PREFIX}${left[0].name}` : 'unreferenced');
    undoable(`Deleted the watch list “${l.name}”`, async () => {
      client.setQueryData(['watchLists'], await setWatchList(l.name, l.pattern));
      onReport(`${WATCH_PREFIX}${l.name}`);
    });
  };

  return (
    <>
      <div className={styles.tools}>
        <div className={styles.pickRow}>
          <Dropdown
            size="small"
            className={styles.picker}
            aria-label="Report"
            data-help="compare-report-picker"
            value={reportLabel(current)}
            selectedOptions={[current]}
            onOptionSelect={(_, d) => {
              if (d.optionValue === NEW_LIST) setEditing('new');
              else if (d.optionValue) {
                setEditing(null);
                onReport(d.optionValue);
              }
            }}
          >
            <OptionGroup label="Watch lists">
              {(lists ?? []).map((l) => (
                <Option key={l.name} value={`${WATCH_PREFIX}${l.name}`} text={l.name}>
                  {l.name}
                </Option>
              ))}
              <Option value={NEW_LIST} text="New watch list…">
                <AddRegular /> New watch list…
              </Option>
            </OptionGroup>
            <OptionGroup label="References">
              {REF_KINDS.map((k) => (
                <Option key={k.kind} value={k.kind} text={k.label}>
                  {k.label}
                </Option>
              ))}
            </OptionGroup>
          </Dropdown>
          {list && (
            <>
              <Button size="small" appearance="subtle" icon={<EditRegular />} aria-label="Edit watch list" onClick={() => setEditing(list)} />
              <Button size="small" appearance="subtle" icon={<DeleteRegular />} aria-label="Delete watch list" onClick={() => void remove(list)} />
            </>
          )}
        </div>
        {editing ? (
          <WatchEditor
            key={editing === 'new' ? NEW_LIST : editing.name}
            initial={editing === 'new' ? null : editing}
            onDone={(saved) => {
              setEditing(null);
              if (saved) onReport(`${WATCH_PREFIX}${saved.name}`);
            }}
          />
        ) : (
          list && (
            <button
              type="button"
              className={mergeClasses(styles.mono, styles.pattern, patternOpen && styles.patternOpen)}
              title={patternOpen ? undefined : 'Show the whole pattern'}
              aria-expanded={patternOpen}
              onClick={() => setPatternOpen(!patternOpen)}
            >
              {list.pattern}
            </button>
          )
        )}
      </div>
      <div className={styles.scroll}>
        {list ? (
          <WatchResults key={list.pattern} a={a} b={b} list={list} art={art} text={text} selected={selected} onPick={pick} />
        ) : kind ? (
          <RefResults key={kind} a={a} b={b} kind={kind} art={art} text={text} selected={selected} onPick={pick} />
        ) : current.startsWith(WATCH_PREFIX) && lists ? (
          <Body1 className={styles.muted}>There's no watch list called “{reportLabel(current)}” any more.</Body1>
        ) : (
          lists === undefined && <Spinner size="tiny" />
        )}
      </div>
    </>
  );
}
