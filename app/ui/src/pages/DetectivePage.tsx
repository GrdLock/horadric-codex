// Detective tools over the selected build: SNO ids next to one (the export has no timestamps, so neighbouring ids
// are the best "created around the same time" proxy), every file holding a raw number with the fields holding it,
// references that point at no exported file, and files nothing references.
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Dropdown,
  Input,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  Option,
  Spinner,
  Switch,
  tokens,
} from '@fluentui/react-components';
import { SearchRegular } from '@fluentui/react-icons';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  detectiveDangling,
  detectiveNeighbours,
  detectiveTriggers,
  detectiveOrphans,
  detectiveValues,
  groupCounts,
  type BuildRow,
  type FileBrief,
  type NeighbourRow,
} from '../api';
import { isSearchable, useBuilds } from '../builds';
import { formatCount } from '../format';
import { groupColor, STATUS_TEXT } from '../groups';
import { plainText } from '../markup';
import { GroupChips } from './GroupChips';
import { PageHeader } from './PageHeader';
import { readCompareBase } from './ComparePage';
import { hasRealName, nameOf } from '../names';
import { COVERAGE_STATUS, CoverageReport, type CoverageStatus } from '../map/CoverageReport';
import { LogicContext, Sentence } from './entity/logic/Sentence';
import { ConditionChip } from './entity/logic/ConditionTree';
import { Markup } from '../markup';
import { DETECTIVE_TOOLS, type DetectiveTool } from './detective/tools';
import { ToolPicker } from './detective/ToolPicker';
import { Variables } from './detective/Variables';
import { ServerText } from './detective/ServerText';
import { Calendar } from './detective/Calendar';
import { Emotes } from './detective/Emotes';
import { Dormant } from './detective/Dormant';
import { Tripwires } from './detective/Tripwires';
import { CipherBench } from './detective/cipher/CipherBench';

export { DETECTIVE_TOOLS, type DetectiveTool };

export interface DetectiveSearch {
  tool?: DetectiveTool;
  /** The build to look in (default: the selected one). */
  build?: string;
  /** Nearby IDs: an SNO id, Group/Name or a name. */
  key?: string;
  /** Nearby IDs: the older build whose unknown ids are marked new ("none" for no marks). */
  vs?: string;
  /** Values: the number searched for. */
  value?: string;
  group?: string;
  /** Dangling: one status. */
  status?: string;
  /** Dangling: an SNO id or part of a name or group. */
  text?: string;
  /** Orphans: include the groups the game loads by type. */
  all?: boolean;
  /** Triggers: event type numbers, comma-separated. */
  events?: string;
  /** Triggers: part of the parameter or the condition's name. */
  param?: string;
  /** Triggers: part of the quest name or its SNO. */
  quest?: string;
  /** Triggers: only callbacks new or changed since this build. */
  since?: string;
  /** Dormant: one verdict. */
  verdict?: string;
  /** Dormant: a watch list's name. */
  watch?: string;
  /** Dormant: only rows new since vs. */
  fresh?: boolean;
}

export function validateDetectiveSearch(search: Record<string, unknown>): DetectiveSearch {
  const out: DetectiveSearch = {};
  if (DETECTIVE_TOOLS.includes(search.tool as DetectiveTool)) out.tool = search.tool as DetectiveTool;
  for (const k of ['build', 'key', 'vs', 'value', 'group', 'status', 'text', 'events', 'param', 'quest', 'since', 'verdict', 'watch'] as const) {
    const v = search[k];
    if (typeof v === 'string' && v) out[k] = v;
    else if (typeof v === 'number') out[k] = String(v);
  }
  if (search.all === true || search.all === 'true') out.all = true;
  if (search.fresh === true || search.fresh === 'true') out.fresh = true;
  return out;
}

const PAGE = 100;

const useStyles = makeStyles({
  page: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: '12px' },
  split: { display: 'flex', flex: '1 1 auto', minHeight: 0, gap: '12px' },
  main: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0, minHeight: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    flex: '1 1 auto',
    minHeight: 0,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  tools: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px 12px 8px' },
  form: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  input: { minWidth: '280px' },
  picker: { minWidth: '180px' },
  scroll: { overflow: 'auto', flex: '1 1 auto', minHeight: 0, padding: '0 12px 12px' },
  about: { maxWidth: '820px' },
  row: {
    display: 'grid',
    gridTemplateColumns: '96px 170px minmax(0, 1fr) auto',
    alignItems: 'center',
    gap: '10px',
    padding: '5px 8px',
    borderRadius: tokens.borderRadiusMedium,
  },
  link: { cursor: 'pointer', ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover } },
  center: { outline: `2px solid ${tokens.colorBrandStroke1}`, outlineOffset: '-2px' },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  ellipsis: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  group: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 },
  dot: { width: '8px', height: '8px', borderRadius: '50%', flexShrink: 0 },
  badges: { display: 'flex', gap: '4px' },
  gap: {
    padding: '4px 8px',
    color: tokens.colorNeutralForeground3,
    borderTop: `1px dashed ${tokens.colorNeutralStroke2}`,
    borderBottom: `1px dashed ${tokens.colorNeutralStroke2}`,
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    padding: '8px 10px',
    marginTop: '6px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  cardHead: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 },
  name: { fontWeight: tokens.fontWeightSemibold },
  nameLink: {
    border: 'none',
    background: 'none',
    padding: 0,
    font: 'inherit',
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorBrandForegroundLink,
    textAlign: 'left',
    cursor: 'pointer',
    ':hover': { textDecorationLine: 'underline' },
  },
  paths: { display: 'flex', flexDirection: 'column', paddingLeft: '14px' },
  file: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '3px 6px',
    borderRadius: tokens.borderRadiusMedium,
    cursor: 'pointer',
    minWidth: 0,
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  more: { alignSelf: 'flex-start', marginTop: '8px' },
});

type Open = (sno: number) => void;

function FileLine({ file, onOpen, extra }: { file: FileBrief; onOpen: Open; extra?: ReactNode }) {
  const styles = useStyles();
  return (
    <div
      role="button"
      tabIndex={0}
      className={styles.file}
      onClick={() => onOpen(file.sno)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(file.sno);
        }
      }}
    >
      <span className={styles.dot} style={{ backgroundColor: groupColor(file.group) }} />
      <span className={styles.ellipsis}>{nameOf(file.display, file.name)}</span>
      {hasRealName(file.display) && <Caption1 className={mergeClasses(styles.muted, styles.mono, styles.ellipsis)}>{file.name}</Caption1>}
      <Caption1 className={styles.muted}>
        {file.group} · {file.sno}
      </Caption1>
      {extra}
    </div>
  );
}

function ErrorBar({ error }: { error: unknown }) {
  return (
    <MessageBar intent="error">
      <MessageBarBody>{String(error)}</MessageBarBody>
    </MessageBar>
  );
}

// ---- Nearby IDs ----

/** The ids missing between two neighbouring known ids, as a line ("2618187: no file with this id"). */
export function idGap(prev: number, next: number, center: number): string | null {
  const n = next - prev - 1;
  if (n <= 0) return null;
  const first = prev + 1;
  const last = next - 1;
  const what = n === 1 ? `${first}: no file with this id` : `${first}–${last}: ${n.toLocaleString('en-US')} ids with no file`;
  const mark = center > prev && center < next ? ` (including ${center}, the id you asked for)` : '';
  return `${what}${mark}, not in the table of contents`;
}

function NeighbourLine({ row, center, onOpen }: { row: NeighbourRow; center: boolean; onOpen: Open }) {
  const styles = useStyles();
  const open = row.file ? () => onOpen(row.sno) : undefined;
  return (
    <div
      role={open ? 'button' : undefined}
      tabIndex={open ? 0 : undefined}
      aria-current={center || undefined}
      data-center={center || undefined}
      className={mergeClasses(styles.row, open && styles.link, center && styles.center)}
      onClick={open}
      onKeyDown={(e) => open && (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open())}
    >
      <span className={styles.mono}>{row.sno}</span>
      <span className={styles.group}>
        <span className={styles.dot} style={{ backgroundColor: groupColor(row.group ?? undefined) }} />
        <span className={styles.ellipsis}>{row.group ?? 'unknown group'}</span>
      </span>
      <span className={mergeClasses(styles.ellipsis, !row.name && styles.muted)}>
        {hasRealName(row.file?.display) ? `${plainText(row.file!.display!)} · ` : ''}
        {row.name ?? (row.encrypted ? `encrypted${row.keyId ? ` (key ${row.keyId})` : ''}` : 'no name')}
      </span>
      <span className={styles.badges}>
        {row.new && (
          <Badge size="small" appearance="tint" color="success">
            New
          </Badge>
        )}
        {row.encrypted ? (
          <Badge size="small" appearance="tint" color="warning">
            Encrypted
          </Badge>
        ) : (
          !row.file && (
            <Badge size="small" appearance="tint" color="subtle">
              Not exported
            </Badge>
          )
        )}
      </span>
    </div>
  );
}

function NearbyIds({
  build,
  builds,
  search,
  go,
  onOpen,
}: {
  build: string;
  builds: BuildRow[];
  search: DetectiveSearch;
  go: (patch: Partial<DetectiveSearch>) => void;
  onOpen: Open;
}) {
  const styles = useStyles();
  const [key, setKey] = useState(search.key ?? '');
  const [count, setCount] = useState(25);
  useEffect(() => setKey(search.key ?? ''), [search.key]);
  const others = builds.filter((b) => b.id !== build);
  const base = readCompareBase();
  const vs = search.vs === 'none' ? undefined : (search.vs ?? others.find((b) => b.id === base)?.id);
  const { data: groups } = useQuery({ queryKey: ['groupCounts', build], queryFn: () => groupCounts(build) });
  const { data, isFetching, error } = useQuery({
    queryKey: ['detectiveNeighbours', build, search.key, count, search.group, vs],
    queryFn: () => detectiveNeighbours(build, search.key!, count, search.group, vs),
    enabled: Boolean(search.key),
    placeholderData: (prev) => prev,
  });
  const centerKnown = data?.rows[data.before]?.sno === data?.center;
  // bring the looked-up id into view (once per lookup, not when more rows load around it)
  const scrollRef = useRef<HTMLDivElement>(null);
  const center = data?.center;
  useEffect(() => {
    if (center === undefined) return;
    scrollRef.current?.querySelector('[data-center]')?.scrollIntoView?.({ block: 'center' });
  }, [center, search.group, vs]);
  return (
    <>
      <div className={styles.tools}>
        <Caption1 className={mergeClasses(styles.muted, styles.about)}>
          The export has no dates, so ids are the best clue to what was made together: files added in the same
          batch get neighbouring SNO ids. Lists every id the build knows, exported or not.
        </Caption1>
        <div className={styles.form}>
          <Input
            className={styles.input}
            contentBefore={<SearchRegular />}
            placeholder="SNO id or file name"
            aria-label="SNO id or file name"
            data-help="detective-near-key"
            value={key}
            onChange={(_, d) => setKey(d.value)}
            onKeyDown={(e) => e.key === 'Enter' && key.trim() && go({ key: key.trim() })}
          />
          <Button appearance="primary" disabled={!key.trim()} onClick={() => go({ key: key.trim() })}>
            Look
          </Button>
          <Dropdown
            className={styles.picker}
            aria-label="Group"
            value={search.group ?? 'All groups'}
            selectedOptions={[search.group ?? '']}
            onOptionSelect={(_, d) => go({ group: d.optionValue || undefined })}
          >
            <Option value="" text="All groups">
              All groups
            </Option>
            {(groups ?? [])
              .map((g) => g.group)
              .sort((x, y) => x.localeCompare(y))
              .map((g) => (
                <Option key={g} value={g}>
                  {g}
                </Option>
              ))}
          </Dropdown>
          {others.length > 0 && (
            <Dropdown
              className={styles.picker}
              aria-label="Mark new since"
              value={vs ? `New since ${others.find((b) => b.id === vs)?.label ?? vs}` : 'No new marks'}
              selectedOptions={[vs ?? 'none']}
              onOptionSelect={(_, d) => go({ vs: d.optionValue })}
            >
              <Option value="none" text="No new marks">
                No new marks
              </Option>
              {others.map((b) => (
                <Option key={b.id} value={b.id} text={`New since ${b.label}`}>
                  New since {b.label}
                </Option>
              ))}
            </Dropdown>
          )}
        </div>
      </div>
      <div className={styles.scroll} ref={scrollRef}>
        {error && <ErrorBar error={error} />}
        {!search.key && <Body1 className={styles.muted}>Type an SNO id or a file name and press Enter.</Body1>}
        {isFetching && !data && <Spinner size="tiny" label="Reading the table of contents…" />}
        {data && (
          <>
            {data.rows.map((r, i) => {
              const prev = i > 0 ? data.rows[i - 1] : null;
              // a gap in the id run is a clue too (only meaningful over every group)
              const gap = !search.group && prev ? idGap(prev.sno, r.sno, data.center) : null;
              const centerHere = !centerKnown && i === data.before;
              return (
                <Fragment key={r.sno}>
                  {gap && (
                    <div className={styles.gap}>
                      <Caption1>{gap}</Caption1>
                    </div>
                  )}
                  {centerHere && !gap && (
                    <div className={styles.gap} data-center>
                      <Caption1>{data.center} isn't an id this build knows{search.group ? ` in ${search.group}` : ''}</Caption1>
                    </div>
                  )}
                  <NeighbourLine row={r} center={r.sno === data.center} onOpen={onOpen} />
                </Fragment>
              );
            })}
            {!centerKnown && data.before === data.rows.length && (
              <div className={styles.gap} data-center>
                <Caption1>{data.center} isn't an id this build knows{search.group ? ` in ${search.group}` : ''}</Caption1>
              </div>
            )}
            {count < 500 && (
              <Button className={styles.more} size="small" disabled={isFetching} onClick={() => setCount(Math.min(500, count + 25))}>
                Show 25 more on each side
              </Button>
            )}
          </>
        )}
      </div>
    </>
  );
}

// ---- Values ----

function Values({
  build,
  search,
  go,
  onOpen,
}: {
  build: string;
  search: DetectiveSearch;
  go: (patch: Partial<DetectiveSearch>) => void;
  onOpen: Open;
}) {
  const styles = useStyles();
  const [value, setValue] = useState(search.value ?? '');
  useEffect(() => setValue(search.value ?? ''), [search.value]);
  const q = useInfiniteQuery({
    queryKey: ['detectiveValues', build, search.value, search.group],
    queryFn: ({ pageParam }) => detectiveValues(build, search.value!, search.group, pageParam, PAGE),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.offset + last.files.length < last.total ? last.offset + last.files.length : undefined),
    enabled: Boolean(search.value),
  });
  const first = q.data?.pages[0];
  const files = q.data?.pages.flatMap((p) => p.files) ?? [];
  return (
    <>
      <div className={styles.tools}>
        <Caption1 className={mergeClasses(styles.muted, styles.about)}>
          Every file holding a number, with the fields that hold it. Integers match exactly; decimals match at six
          significant digits, so 0.333333 finds 0.33333334. Reference ids and type hashes aren't indexed as numbers.
        </Caption1>
        <div className={styles.form}>
          <Input
            className={styles.input}
            contentBefore={<SearchRegular />}
            placeholder="A number, e.g. 1250 or 0.15 or 0x4C2"
            aria-label="Number"
            data-help="detective-values-number"
            value={value}
            onChange={(_, d) => setValue(d.value)}
            onKeyDown={(e) => e.key === 'Enter' && value.trim() && go({ value: value.trim(), group: undefined })}
          />
          <Button appearance="primary" disabled={!value.trim()} onClick={() => go({ value: value.trim(), group: undefined })}>
            Find
          </Button>
        </div>
        {first && (
          <>
            <Caption1 className={styles.muted}>
              {formatCount(first.total)} {first.total === 1 ? 'file holds' : 'files hold'} the {first.kind} {first.value}
              {search.group ? ` in ${search.group}` : ''}
            </Caption1>
            <GroupChips groups={first.groups} selected={search.group} onSelect={(group) => go({ group })} />
          </>
        )}
      </div>
      <div className={styles.scroll}>
        {q.error && <ErrorBar error={q.error} />}
        {!search.value && <Body1 className={styles.muted}>Type a number and press Enter.</Body1>}
        {q.isLoading && <Spinner size="tiny" label="Finding files and reading their fields…" />}
        {first && first.total === 0 && <Body1 className={styles.muted}>No file holds this number.</Body1>}
        {files.map((f) => (
          <div key={f.file.id} className={styles.card}>
            <FileLine file={f.file} onOpen={onOpen} />
            <div className={styles.paths}>
              {f.paths.map((p) => (
                <span key={p} className={styles.mono}>
                  {p}
                </span>
              ))}
              {f.more > 0 && <Caption1 className={styles.muted}>and {formatCount(f.more)} more fields</Caption1>}
              {f.note && <Caption1 className={styles.muted}>{f.note}</Caption1>}
            </div>
          </div>
        ))}
        {q.hasNextPage && (
          <Button className={styles.more} size="small" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? 'Loading…' : `Show more (${formatCount((first?.total ?? 0) - files.length)} left)`}
          </Button>
        )}
      </div>
    </>
  );
}

// ---- Trigger census ----

/** The event types asked about most: server message, power/emote, interact, equip, pickup, phase started. */
const COMMON_EVENTS = [36, 57, 32, 22, 18, 74];

export function parseEvents(v: string | undefined): number[] {
  return (v ?? '')
    .split(',')
    .filter((s) => s.trim() !== '')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n >= 0);
}

/** A text box that updates the URL after a short pause. */
function useDebounced(value: string | undefined, apply: (v: string | undefined) => void) {
  const [text, setText] = useState(value ?? '');
  useEffect(() => setText(value ?? ''), [value]);
  useEffect(() => {
    const t = setTimeout(() => {
      if ((value ?? '') !== text.trim()) apply(text.trim() || undefined);
    }, 300);
    return () => clearTimeout(t);
  }, [text, value, apply]);
  return [text, setText] as const;
}

function Triggers({
  build,
  builds,
  search,
  go,
  onOpen,
}: {
  build: string;
  builds: BuildRow[];
  search: DetectiveSearch;
  go: (patch: Partial<DetectiveSearch>) => void;
  onOpen: Open;
}) {
  const styles = useStyles();
  const events = parseEvents(search.events);
  const [param, setParam] = useDebounced(search.param, (v) => go({ param: v }));
  const [quest, setQuest] = useDebounced(search.quest, (v) => go({ quest: v }));
  const others = builds.filter((b) => b.id !== build);
  const since = others.some((b) => b.id === search.since) ? search.since : undefined;
  const q = useInfiniteQuery({
    queryKey: ['detectiveTriggers', build, search.events, search.param, search.quest, since],
    queryFn: ({ pageParam }) => detectiveTriggers(build, events, search.param, search.quest, since, pageParam, PAGE),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const n = pages.reduce((a, p) => a + p.rows.length, 0);
      return n < last.total ? n : undefined;
    },
  });
  const first = q.data?.pages[0];
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  const counts = new Map((first?.events ?? []).map((e) => [e.value, e]));
  const toggle = (v: number) => {
    const next = events.includes(v) ? events.filter((e) => e !== v) : [...events, v];
    go({ events: next.length ? next.join(',') : undefined });
  };
  const chips = [...new Set([...COMMON_EVENTS, ...events])];
  const eventLabel = (v: number) => {
    const e = counts.get(v);
    return `${e?.name ?? `Event ${v}`} (${v})${e ? ` · ${formatCount(e.count)}` : ''}`;
  };
  const sinceLabel = since ? (others.find((b) => b.id === since)?.label ?? since) : undefined;
  return (
    <>
      <div className={styles.tools}>
        <Caption1 className={mergeClasses(styles.muted, styles.about)}>
          Every quest callback by the event it waits for, with its parameter (the message, actor, item or marker it
          filters on), its quest, phase and condition. Event names are inferred, so check the number when it matters.
        </Caption1>
        <div className={styles.form}>
          <Input
            className={styles.input}
            contentBefore={<SearchRegular />}
            placeholder="Parameter or condition, e.g. EVENT_TEST_SIGNAL"
            aria-label="Filter by parameter"
            value={param}
            onChange={(_, d) => setParam(d.value)}
          />
          <Input
            className={styles.picker}
            placeholder="Quest name or SNO"
            aria-label="Filter by quest"
            value={quest}
            onChange={(_, d) => setQuest(d.value)}
          />
          {others.length > 0 && (
            <Dropdown
              className={styles.picker}
              aria-label="New or changed since"
              value={sinceLabel ? `New or changed since ${sinceLabel}` : 'All callbacks'}
              selectedOptions={[since ?? '']}
              onOptionSelect={(_, d) => go({ since: d.optionValue || undefined })}
            >
              <Option value="" text="All callbacks">
                All callbacks
              </Option>
              {others.map((b) => (
                <Option key={b.id} value={b.id} text={`New or changed since ${b.label}`}>
                  New or changed since {b.label}
                </Option>
              ))}
            </Dropdown>
          )}
          {first && first.events.length > 0 && (
            <Dropdown
              className={styles.picker}
              aria-label="Event types"
              multiselect
              placeholder="More event types"
              value={events.length ? `${events.length} event type${events.length === 1 ? '' : 's'}` : ''}
              selectedOptions={events.map(String)}
              onOptionSelect={(_, d) => go({ events: d.selectedOptions.length ? d.selectedOptions.join(',') : undefined })}
            >
              {first.events.map((e) => (
                <Option key={e.value} value={String(e.value)} text={eventLabel(e.value)}>
                  {eventLabel(e.value)}
                </Option>
              ))}
            </Dropdown>
          )}
        </div>
        <div className={styles.form} role="group" aria-label="Common event types" data-help="detective-triggers-events">
          {chips.map((v) => (
            <Button
              key={v}
              size="small"
              appearance={events.includes(v) ? 'primary' : 'secondary'}
              aria-pressed={events.includes(v)}
              onClick={() => toggle(v)}
            >
              {eventLabel(v)}
            </Button>
          ))}
        </div>
        {first && (
          <Caption1 className={styles.muted}>
            {formatCount(first.total)} {first.total === 1 ? 'callback' : 'callbacks'}
            {since ? ` new or changed since ${sinceLabel}` : ''} (of {formatCount(first.callbacks)} in{' '}
            {formatCount(first.quests)} quests)
            {first.removed !== undefined && first.removed > 0
              ? ` · ${formatCount(first.removed)} gone since ${sinceLabel}`
              : ''}
          </Caption1>
        )}
      </div>
      <div className={styles.scroll} data-tour={rows.length > 0 ? 'triggers-rows' : undefined}>
        {q.error && <ErrorBar error={q.error} />}
        {q.isLoading && <Spinner size="tiny" label="Reading every quest's callbacks…" />}
        {first && first.total === 0 && <Body1 className={styles.muted}>No callback matches.</Body1>}
        <LogicContext.Provider value={{ buildId: build, onOpen, showFields: false }}>
          {rows.map((r) => (
            <section
              key={`${r.quest.sno}-${r.phase}-${r.set}-${r.callback}`}
              className={styles.card}
              aria-label={`${r.quest.name ?? r.quest.sno} phase ${r.phase} callback ${r.callback}`}
            >
              <div className={styles.cardHead}>
                <button
                  type="button"
                  className={styles.nameLink}
                  onClick={() => r.quest.sno !== null && onOpen(r.quest.sno)}
                >
                  {nameOf(r.quest.display, r.quest.name, r.quest.sno ?? undefined)}
                </button>
                <Caption1 className={styles.muted}>
                  phase {r.phase} · callback {r.callback}
                </Caption1>
                {r.change && (
                  <Badge size="small" appearance="tint" color={r.change === 'new' ? 'success' : 'warning'}>
                    {r.change}
                  </Badge>
                )}
              </div>
              <span>
                <Sentence parts={[r.event]} />
                {r.needed > 1 && ` ×${r.needed}`}
                {r.filters.map((f, i) => (
                  <Fragment key={i}>
                    <span className={styles.muted}> · </span>
                    <Sentence parts={f} />
                  </Fragment>
                ))}
                {r.condition && (
                  <>
                    <span className={styles.muted}> · if </span>
                    <ConditionChip link={r.condition} />
                  </>
                )}
              </span>
              {(r.phaseText || r.objective) && (
                <Caption1 className={styles.muted}>
                  {r.phaseText && <Markup text={r.phaseText} />}
                  {r.phaseText && r.objective && ' — '}
                  {r.objective && <Markup text={r.objective} />}
                </Caption1>
              )}
            </section>
          ))}
        </LogicContext.Provider>
        {q.hasNextPage && (
          <Button className={styles.more} size="small" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? 'Loading…' : `Show more (${formatCount((first?.total ?? 0) - rows.length)} left)`}
          </Button>
        )}
      </div>
    </>
  );
}

// ---- Dangling references ----

function Dangling({
  build,
  search,
  go,
  onOpen,
}: {
  build: string;
  search: DetectiveSearch;
  go: (patch: Partial<DetectiveSearch>) => void;
  onOpen: Open;
}) {
  const styles = useStyles();
  const [text, setText] = useState(search.text ?? '');
  useEffect(() => setText(search.text ?? ''), [search.text]);
  // typing filters after a short pause
  useEffect(() => {
    const t = setTimeout(() => {
      if ((search.text ?? '') !== text.trim()) go({ text: text.trim() || undefined });
    }, 300);
    return () => clearTimeout(t);
  }, [text, search.text, go]);
  const q = useInfiniteQuery({
    queryKey: ['detectiveDangling', build, search.status, search.group, search.text],
    queryFn: ({ pageParam }) => detectiveDangling(build, search.status, search.group, search.text, pageParam, PAGE),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.offset + last.rows.length < last.total ? last.offset + last.rows.length : undefined),
  });
  const first = q.data?.pages[0];
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  return (
    <>
      <div className={styles.tools}>
        <Caption1 className={mergeClasses(styles.muted, styles.about)}>
          Files this build references but doesn't export, most referenced first. Missing ones aren't in the table of
          contents at all (often server-side data); encrypted ones can't be read yet; replaced ones were swapped for
          another file.
        </Caption1>
        {first && (
          <>
            <div className={styles.form} role="group" aria-label="Status" data-help="detective-dangling-status">
              {first.statuses.map((s) => (
                <Button
                  key={s.status}
                  size="small"
                  appearance={search.status === s.status ? 'primary' : 'secondary'}
                  aria-pressed={search.status === s.status}
                  onClick={() => go({ status: search.status === s.status ? undefined : s.status })}
                >
                  {STATUS_TEXT[s.status] ?? s.status}: {formatCount(s.targets)} targets, {formatCount(s.references)}{' '}
                  references
                </Button>
              ))}
            </div>
            <div className={styles.form}>
              <Input
                className={styles.input}
                contentBefore={<SearchRegular />}
                placeholder="Filter by SNO id, name or group"
                aria-label="Filter dangling references"
                value={text}
                onChange={(_, d) => setText(d.value)}
              />
              <Dropdown
                className={styles.picker}
                aria-label="Target group"
                value={search.group ? `${search.group}` : `All groups (${formatCount(first.groups.length)})`}
                selectedOptions={[search.group ?? '']}
                onOptionSelect={(_, d) => go({ group: d.optionValue || undefined })}
              >
                <Option value="" text="All groups">
                  All groups
                </Option>
                {first.groups.map((g) => (
                  <Option key={g.group} value={g.group} text={g.group}>
                    {g.group} · {formatCount(g.files)}
                  </Option>
                ))}
              </Dropdown>
            </div>
          </>
        )}
      </div>
      <div className={styles.scroll}>
        {q.error && <ErrorBar error={q.error} />}
        {q.isLoading && <Spinner size="tiny" label="Reading every reference…" />}
        {first && first.total === 0 && <Body1 className={styles.muted}>Every reference points at an exported file.</Body1>}
        {rows.map((d) => (
          <div key={d.sno} className={styles.card}>
            <div className={styles.cardHead}>
              <span className={styles.dot} style={{ backgroundColor: groupColor(d.group ?? undefined) }} />
              <button
                type="button"
                className={mergeClasses(styles.name, styles.ellipsis, styles.nameLink)}
                title="Open what this build knows about the target"
                onClick={() => onOpen(d.sno)}
              >
                {d.name ?? `${d.group ?? 'SNO'} #${d.sno}`}
              </button>
              <Caption1 className={styles.muted}>
                {d.group ?? 'unknown group'} · {d.sno}
                {d.keyId ? ` · key ${d.keyId}` : ''}
              </Caption1>
              <Badge size="small" appearance="tint" color={d.status === 'encrypted' ? 'warning' : 'danger'}>
                {STATUS_TEXT[d.status] ?? d.status}
              </Badge>
            </div>
            <Caption1 className={styles.muted}>
              referenced by {formatCount(d.sources)} {d.sources === 1 ? 'file' : 'files'}
            </Caption1>
            {d.sample.map((f) => (
              <FileLine key={f.id} file={f} onOpen={onOpen} />
            ))}
            {d.sources > d.sample.length && (
              <Caption1 className={styles.muted}>and {formatCount(d.sources - d.sample.length)} more</Caption1>
            )}
          </div>
        ))}
        {q.hasNextPage && (
          <Button className={styles.more} size="small" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? 'Loading…' : `Show more (${formatCount((first?.total ?? 0) - rows.length)} left)`}
          </Button>
        )}
      </div>
    </>
  );
}

// ---- Unreferenced files ----

function Orphans({
  build,
  search,
  go,
  onOpen,
}: {
  build: string;
  search: DetectiveSearch;
  go: (patch: Partial<DetectiveSearch>) => void;
  onOpen: Open;
}) {
  const styles = useStyles();
  const all = search.all ?? false;
  const q = useInfiniteQuery({
    queryKey: ['detectiveOrphans', build, search.group, all],
    queryFn: ({ pageParam }) => detectiveOrphans(build, search.group, all, pageParam, PAGE * 2),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.offset + last.rows.length < last.total ? last.offset + last.rows.length : undefined),
  });
  const first = q.data?.pages[0];
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  const byType = first?.groups.filter((g) => g.byType) ?? [];
  const chips = (first?.groups ?? [])
    .filter((g) => all || !g.byType || g.group === search.group)
    .map((g) => ({ group: g.group, files: g.orphans }));
  return (
    <>
      <div className={styles.tools}>
        <Caption1 className={mergeClasses(styles.muted, styles.about)}>
          Files no SNO reference points at. A StringList that belongs to an entity and a GameBalance table whose rows
          are used through a GBID don't count, nor do the "Axe Bad Data" placeholders. Some files are loaded by the game
          on its own, so an unreferenced file isn't necessarily unused.
        </Caption1>
        <Switch
          checked={all}
          onChange={(_, d) => go({ all: d.checked || undefined, group: undefined })}
          label={`Include groups the game seems to load by type (90%+ unreferenced${
            byType.length ? `: ${byType.map((g) => g.group).join(', ')}` : ''
          })`}
        />
        {first && (
          <>
            <Caption1 className={styles.muted}>
              {formatCount(first.total)} unreferenced files{search.group ? ` in ${search.group}` : ''}
            </Caption1>
            <GroupChips groups={chips} selected={search.group} onSelect={(group) => go({ group })} />
          </>
        )}
      </div>
      <div className={styles.scroll} data-help="detective-orphans-list">
        {q.error && <ErrorBar error={q.error} />}
        {q.isLoading && <Spinner size="tiny" label="Counting files nothing references…" />}
        {rows.map((f) => (
          <FileLine key={f.id} file={f} onOpen={onOpen} />
        ))}
        {q.hasNextPage && (
          <Button className={styles.more} size="small" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? 'Loading…' : `Show more (${formatCount((first?.total ?? 0) - rows.length)} left)`}
          </Button>
        )}
      </div>
    </>
  );
}

export function DetectivePage() {
  const styles = useStyles();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as DetectiveSearch;
  const { builds, selected } = useBuilds();
  const ready = builds.filter(isSearchable);
  const build = ready.some((b) => b.id === search.build)
    ? search.build
    : selected && isSearchable(selected)
      ? selected.id
      : undefined;
  const tool: DetectiveTool = search.tool ?? 'near';
  const go = (patch: Partial<DetectiveSearch>) =>
    void navigate({ to: '/detective', search: { ...search, ...patch }, replace: true });
  const onOpen = (sno: number) =>
    build && void navigate({ to: '/entity/$build/$sno', params: { build, sno: String(sno) } });

  let body: ReactNode;
  if (!build) {
    body = <Body1 className={styles.muted}>Pick an indexed build first (top left).</Body1>;
  } else {
    const props = { build, search, go, onOpen };
    body = (
      <div className={styles.panel}>
        {tool === 'near' && <NearbyIds {...props} builds={ready} />}
        {tool === 'values' && <Values {...props} />}
        {tool === 'triggers' && <Triggers {...props} builds={ready} />}
        {tool === 'variables' && <Variables {...props} builds={ready} />}
        {tool === 'servertext' && <ServerText {...props} builds={ready} />}
        {tool === 'calendar' && <Calendar {...props} />}
        {tool === 'emotes' && <Emotes {...props} />}
        {tool === 'dormant' && <Dormant {...props} builds={ready} />}
        {tool === 'tripwires' && <Tripwires build={props.build} />}
        {tool === 'cipher' && <CipherBench build={props.build} builds={ready} />}
        {tool === 'dangling' && <Dangling {...props} />}
        {tool === 'orphans' && <Orphans {...props} />}
        {tool === 'coverage' && (
          <CoverageReport
            build={build}
            status={COVERAGE_STATUS.includes(search.status as CoverageStatus) ? (search.status as CoverageStatus) : undefined}
            filter={search.key ?? ''}
            onStatus={(status) => go({ status })}
            onFilter={(key) => go({ key: key || undefined })}
            onOpen={onOpen}
          />
        )}
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <PageHeader
        title="Detective"
        help={`detective.${tool}`}
        description="Clues across the whole build: ids made around the same time, where a number is used, what quests listen for, references that lead nowhere, files nothing uses and worlds the map can't draw."
      />
      <div className={styles.split}>
        <ToolPicker
          tool={tool}
          onPick={(t) =>
            go({
              tool: t,
              group: undefined,
              status: undefined,
              events: undefined,
              param: undefined,
              quest: undefined,
              since: undefined,
            })
          }
        />
        <div className={styles.main}>{body}</div>
      </div>
    </div>
  );
}
