import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Dropdown,
  Link,
  makeStyles,
  Menu,
  MenuButton,
  MenuItem,
  MenuItemCheckbox,
  MenuList,
  MenuPopover,
  MenuTrigger,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  Option,
  SearchBox,
  Spinner,
  Text,
  ToggleButton,
  Tooltip,
  tokens,
} from '@fluentui/react-components';
import {
  ArrowDownloadRegular,
  FilterRegular,
  DismissRegular,
  MapRegular,
  StarFilled,
  StarRegular,
} from '@fluentui/react-icons';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import { TOUR_REVEAL } from '../tour/tour';
import {
  cancelFieldQuery,
  fieldQuery,
  groupCounts,
  onFieldQueryEvent,
  saveFile,
  search,
  type FieldHits,
  type SearchResults,
  type SearchScope,
} from '../api';
import { isSearchable, useBuilds } from '../builds';
import { useBusyTask } from '../busy/Busy';
import { formatCount, splitHighlights } from '../format';
import { placeLink, sceneOnMap, worldOnMap } from '../map/links';
import { nameOf } from '../names';
import { FieldBuilder } from '../search/FieldBuilder';
import {
  applyFilters,
  CATEGORIES,
  CATEGORY_LABEL,
  countBy,
  fieldRow,
  forgetRecent,
  hitRow,
  looksLikeFieldQuery,
  recentSearches,
  rememberSearch,
  savedSearches,
  SCOPES,
  SORT_LABEL,
  sortRows,
  toCsv,
  toggleSaved,
  toMarkdown,
  type Category,
  type Row,
  type SavedSearch,
  type SortKey,
} from '../search/model';
import { PageHeader } from './PageHeader';

const useStyles = makeStyles({
  page: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 },
  meta: { color: tokens.colorNeutralForeground3, margin: '4px 0 8px' },
  list: {
    flex: '1 1 auto',
    minHeight: 0,
    overflow: 'auto',
    outline: 'none',
    marginTop: '4px',
    borderRadius: tokens.borderRadiusMedium,
  },
  row: {
    position: 'absolute',
    left: 0,
    right: 0,
    display: 'flex',
    gap: '12px',
    padding: '8px 12px',
    cursor: 'pointer',
    borderRadius: tokens.borderRadiusMedium,
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  active: { backgroundColor: tokens.colorSubtleBackgroundSelected },
  kind: { flexShrink: 0, width: '128px', paddingTop: '2px', display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-start' },
  main: { display: 'flex', flexDirection: 'column', minWidth: 0, gap: '1px', flex: '1 1 auto' },
  actions: { flexShrink: 0, display: 'flex', alignItems: 'flex-start', gap: '4px' },
  title: { fontWeight: tokens.fontWeightSemibold, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  sub: { color: tokens.colorNeutralForeground2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  mono: { fontFamily: tokens.fontFamilyMonospace },
  detail: { color: tokens.colorNeutralForeground2, overflowWrap: 'anywhere' },
  mark: {
    backgroundColor: tokens.colorPaletteYellowBackground2,
    color: tokens.colorNeutralForeground1,
    borderRadius: '2px',
  },
  empty: { color: tokens.colorNeutralForeground2, marginTop: '12px' },
  noCow: { display: 'block', marginTop: '2px', fontStyle: 'italic', color: tokens.colorNeutralForeground3 },
  queryRow: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap' },
  queryBox: { flex: '1 1 320px', maxWidth: '720px' },
  options: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '8px' },
  chips: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' },
  lists: { display: 'flex', gap: '32px', flexWrap: 'wrap', marginTop: '16px' },
  listCol: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '240px' },
  listItem: { display: 'flex', alignItems: 'center', gap: '4px' },
});

/** Search route parameters: the query, and whether to open the file it names exactly (set by the top box). */
export interface SearchSearch {
  q?: string;
  open?: boolean;
}

const MAP_GROUPS = new Set(['World', 'Scene', 'LevelArea', 'Subzone']);

function Highlighted({ text }: { text: string }) {
  const styles = useStyles();
  return (
    <>
      {splitHighlights(text).map((part, i) =>
        part.hit ? (
          <mark key={i} className={styles.mark}>
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  );
}

function ResultRow({
  row,
  exact,
  showBuild,
  onMap,
  onOpenReferrer,
}: {
  row: Row;
  exact: boolean;
  showBuild: boolean;
  onMap: (() => void) | null;
  onOpenReferrer: (() => void) | null;
}) {
  const styles = useStyles();
  const t = row.target;
  const missing = row.category === 'missing';
  return (
    <>
      <div className={styles.kind}>
        <Badge
          appearance="tint"
          color={missing ? 'danger' : row.category === 'text' ? 'informative' : row.category === 'fields' ? 'success' : 'brand'}
          size="small"
        >
          {row.label}
        </Badge>
        {showBuild && (
          <Badge appearance="outline" size="small">
            {row.buildLabel}
          </Badge>
        )}
        {exact && (
          <Badge appearance="filled" color="success" size="small">
            Exact
          </Badge>
        )}
      </div>
      <div className={styles.main}>
        <Text className={styles.title}>{missing ? `SNO ${t.sno}${t.name ? ` · ${t.name}` : ''}` : nameOf(t.display, t.name, t.sno)}</Text>
        <Caption1 className={styles.sub}>
          {missing ? (
            <>{t.group} · not in this build</>
          ) : (
            <>
              {t.group} · <span className={styles.mono}>{t.name}</span> · SNO {t.sno}
            </>
          )}
          {row.via && (
            <>
              {' '}
              · in <span className={styles.mono}>{row.via.name}</span>
            </>
          )}
        </Caption1>
        {row.detail && (
          <Caption1 className={styles.detail}>
            <Highlighted text={row.detail} />
          </Caption1>
        )}
      </div>
      <div className={styles.actions}>
        {onOpenReferrer && (
          <Button
            size="small"
            appearance="subtle"
            onClick={(e) => {
              e.stopPropagation();
              onOpenReferrer();
            }}
          >
            Open the referencing file
          </Button>
        )}
        {onMap && (
          <Tooltip content="Show on the map" relationship="label">
            <Button
              size="small"
              appearance="subtle"
              icon={<MapRegular />}
              onClick={(e) => {
                e.stopPropagation();
                onMap();
              }}
            />
          </Tooltip>
        )}
      </div>
    </>
  );
}

function SearchList({
  title,
  items,
  onPick,
  onRemove,
  removeLabel,
}: {
  title: string;
  items: SavedSearch[];
  onPick: (q: string) => void;
  onRemove: (q: string) => void;
  removeLabel: string;
}) {
  const styles = useStyles();
  if (items.length === 0) return null;
  return (
    <div className={styles.listCol} role="group" aria-label={title}>
      <Text weight="semibold">{title}</Text>
      {items.map((s) => (
        <div key={s.q} className={styles.listItem}>
          <Link onClick={() => onPick(s.q)} className={styles.mono}>
            {s.q}
          </Link>
          <Tooltip content={removeLabel} relationship="label">
            <Button size="small" appearance="subtle" icon={<DismissRegular />} onClick={() => onRemove(s.q)} />
          </Tooltip>
        </div>
      ))}
    </div>
  );
}

const ALL_SCOPES = new Set<SearchScope>(SCOPES);

/** A field query the user stopped before it read every file. */
function isStopped(data: SearchResults | FieldHits | undefined): boolean {
  return Boolean(data && 'files' in data && data.cancelled);
}

export function SearchPage() {
  const styles = useStyles();
  const navigate = useNavigate();
  const params = useSearch({ strict: false }) as SearchSearch;
  const q = params.q === undefined ? undefined : String(params.q);
  const openExact = params.open;
  const { selected, builds } = useBuilds();
  const searchable = useMemo(() => builds.filter(isSearchable), [builds]);

  // What to search (kept across queries).
  const [scopes, setScopes] = useState<Set<SearchScope>>(() => new Set(ALL_SCOPES));
  const [fieldsOn, setFieldsOn] = useState(true);
  const [buildPick, setBuildPick] = useState<string[] | null>(null);
  const [since, setSince] = useState<string | null>(null);
  const [serverGroups, setServerGroups] = useState<string[] | null>(null);
  // How to show the results (kept while the query is refined).
  const [cats, setCats] = useState<Set<Category>>(() => new Set());
  const [groupPick, setGroupPick] = useState<Set<string>>(() => new Set());
  const [sort, setSort] = useState<SortKey>('relevance');
  const [builder, setBuilder] = useState(false);
  const [recent, setRecent] = useState<SavedSearch[]>(() => recentSearches());
  const [saved, setSaved] = useState<SavedSearch[]>(() => savedSearches());
  const [active, setActive] = useState(0);
  const [draft, setDraft] = useState(q ?? '');
  const [note, setNote] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLInputElement>(null);

  const query = q?.trim() ?? '';
  useEffect(() => setDraft(q ?? ''), [q]);
  useEffect(() => boxRef.current?.focus(), []);
  useEffect(() => {
    if (query) setRecent(rememberSearch(query));
  }, [query]);

  // the builds searched: the picked ones still searchable, else the selected build
  const buildIds = useMemo(() => {
    const ok = (buildPick ?? []).filter((id) => searchable.some((b) => b.id === id));
    return ok.length > 0 ? ok : selected ? [selected.id] : [];
  }, [buildPick, searchable, selected]);
  const labelOf = (id: string) => searchable.find((b) => b.id === id)?.label ?? id;
  const stampOf = (id: string) => searchable.find((b) => b.id === id)?.indexedAt ?? null;

  const groupsQuery = useQuery({
    queryKey: ['groupCounts', buildIds[0]],
    queryFn: () => groupCounts(buildIds[0]),
    enabled: buildIds.length > 0,
  });
  const groupNames = useMemo(() => (groupsQuery.data ?? []).map((g) => g.group), [groupsQuery.data]);
  const isField = fieldsOn && looksLikeFieldQuery(query, groupNames);
  const scopeList = scopes.size === SCOPES.length ? [] : [...scopes];
  const sinceOk = isField && since && since !== buildIds[0] ? since : null;

  const results = useQueries({
    queries: buildIds.map((id) => ({
      queryKey: isField
        ? ['fieldQuery', id, stampOf(id), query, sinceOk]
        : ['search', id, stampOf(id), query, scopeList.join(','), (serverGroups ?? []).join(',')],
      queryFn: ({ signal }: { signal: AbortSignal }): Promise<SearchResults | FieldHits> =>
        isField
          ? fieldQuery(id, query, sinceOk ?? undefined, undefined, signal)
          : search(id, query, { scopes: scopeList, groups: serverGroups ?? undefined }),
      enabled: Boolean(query),
      // a field query that was stopped holds only part of the answer: never serve it as the answer again
      staleTime: (q: { state: { data?: SearchResults | FieldHits } }) => (isStopped(q.state.data) ? 0 : 60_000),
    })),
  });
  const isFetching = results.some((r) => r.isFetching);
  const error = results.find((r) => r.error)?.error;
  const loaded = results.every((r) => r.data || r.error || !query);

  // field queries read files: show progress (summed over the builds being read) and let the user stop
  const [progressBy, setProgressBy] = useState<Record<string, { done: number; total: number }>>({});
  const fieldRunning = isField && isFetching;
  useEffect(() => {
    if (!fieldRunning) {
      setProgressBy({});
      return;
    }
    let off: (() => void) | undefined;
    let alive = true;
    void onFieldQueryEvent((e) => setProgressBy((p) => ({ ...p, [e.requestId]: { done: e.done, total: e.total } }))).then(
      (u) => (alive ? (off = u) : u()),
    );
    return () => {
      alive = false;
      off?.();
    };
  }, [fieldRunning]);
  const progressList = Object.values(progressBy);
  const fieldProgress =
    progressList.length > 0
      ? progressList.reduce((a, p) => ({ done: a.done + p.done, total: a.total + p.total }), { done: 0, total: 0 })
      : null;
  useBusyTask(
    fieldRunning && !sinceOk
      ? {
          title: 'Running the field query',
          detail: fieldProgress ? `Read ${formatCount(fieldProgress.done)} of ${formatCount(fieldProgress.total)} files` : query,
          progress: fieldProgress && fieldProgress.total > 0 ? fieldProgress.done / fieldProgress.total : null,
          onCancel: () => void cancelFieldQuery(),
        }
      : null,
  );

  const first = results[0]?.data;
  const firstSearch = first && 'hits' in first ? first : null;

  // From the top box, a query that names exactly one file opens it; this page stays out of the history.
  useEffect(() => {
    if (!openExact || buildIds.length !== 1 || !firstSearch?.exact || firstSearch.query !== query) return;
    void navigate({
      to: '/entity/$build/$sno',
      params: { build: buildIds[0], sno: String(firstSearch.exact.sno) },
      search: { found: query },
      replace: true,
    });
  }, [openExact, buildIds, firstSearch, query, navigate]);

  const all = useMemo(() => {
    const rows: Row[] = [];
    results.forEach((r, bi) => {
      const id = buildIds[bi];
      const data = r.data;
      if (!data || !id) return;
      const label = labelOf(id);
      // interleave builds: rank = position × builds + build index
      if ('hits' in data) data.hits.forEach((h, i) => rows.push(hitRow(h, id, label, i * buildIds.length + bi)));
      else data.files.forEach((f, i) => rows.push(fieldRow(f, id, label, i * buildIds.length + bi)));
    });
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results.map((r) => r.dataUpdatedAt).join(','), buildIds.join(',')]);

  const counts = useMemo(() => countBy(all), [all]);
  const rows = useMemo(() => sortRows(applyFilters(all, { categories: cats, groups: groupPick }), sort), [all, cats, groupPick, sort]);
  const hidden = all.length - rows.length;
  const filtered = cats.size > 0 || groupPick.size > 0;
  const exactSno = buildIds.length === 1 ? firstSearch?.exact?.sno : undefined;
  const exactIndex = exactSno === undefined ? -1 : rows.findIndex((r) => r.target.sno === exactSno && r.category !== 'missing');
  const truncated = results.some((r) => r.data && 'truncated' in r.data && r.data.truncated.length > 0);
  const fieldData = results.map((r) => r.data).filter((d): d is FieldHits => Boolean(d && 'files' in d));
  const elapsed = Math.max(0, ...results.map((r) => (r.data ? r.data.elapsedMs : 0)));

  useEffect(() => setActive(0), [all, cats, groupPick, sort]);

  const run = (text: string) => {
    const next = text.trim();
    // the same query again after it was stopped: read it in full this time
    if (next === query) results.forEach((r) => isStopped(r.data) && void r.refetch());
    setDraft(next);
    void navigate({ to: '/search', search: next ? { q: next } : {} });
  };
  const submit = () => run(draft);
  const toggleCat = (c: Category) =>
    setCats((prev) => {
      const next = new Set(prev);
      if (next.has(c)) next.delete(c);
      else next.add(c);
      return next;
    });
  const clearFilters = () => {
    setCats(new Set());
    setGroupPick(new Set());
    setServerGroups(null);
  };

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 64,
    overscan: 12,
    // Before the first layout (and in tests) assume a typical viewport so rows render immediately.
    initialRect: { width: 800, height: 600 },
  });

  // a guided tour asks for a row this long list hasn't drawn yet: scroll to it
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const onReveal = (e: Event) => {
      const key = (e as CustomEvent<string>).detail;
      const i = rows.findIndex((r) => r.category !== 'missing' && `${r.target.group}/${r.target.name}` === key);
      if (i >= 0) virtualizer.scrollToIndex(i, { align: 'center' });
    };
    list.addEventListener(TOUR_REVEAL, onReveal);
    return () => list.removeEventListener(TOUR_REVEAL, onReveal);
  }, [rows, virtualizer]);

  const openFile = (build: string, sno: number) =>
    void navigate({ to: '/entity/$build/$sno', params: { build, sno: String(sno) } });
  const open = (row: Row) => {
    if (row.category === 'missing') {
      if (row.hit?.entity) openFile(row.build, row.hit.entity.sno);
      return;
    }
    openFile(row.build, row.target.sno);
  };
  const mapAction = (row: Row) => {
    if (row.category === 'missing' || !MAP_GROUPS.has(row.target.group)) return null;
    const sno = row.target.sno;
    const s =
      row.target.group === 'World'
        ? worldOnMap(row.build, sno)
        : row.target.group === 'Scene'
          ? sceneOnMap(row.build, sno)
          : placeLink(row.build, sno);
    return () => void navigate({ to: '/map', search: s });
  };

  const exportTitle = `Search: ${query}${buildIds.length > 1 ? '' : ` (${labelOf(buildIds[0] ?? '')})`}`;
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNote(`Copied ${formatCount(rows.length)} results as ${what}.`);
    } catch {
      setNote(`Couldn't copy to the clipboard.`);
    }
  };
  const save = async (kind: 'csv' | 'md') => {
    const text = kind === 'csv' ? toCsv(rows) : toMarkdown(rows, exportTitle);
    const name = `search-${query.replace(/[^\w.-]+/g, '_').slice(0, 40) || 'results'}.${kind}`;
    try {
      const where = await saveFile(new TextEncoder().encode(text), name, kind);
      if (where) setNote(`Saved ${formatCount(rows.length)} results to ${where}.`);
    } catch (e) {
      setNote(String(e));
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const move = (delta: number) => {
      event.preventDefault();
      const next = Math.max(0, Math.min(rows.length - 1, active + delta));
      setActive(next);
      virtualizer.scrollToIndex(next, { align: 'auto' });
    };
    if (event.key === 'ArrowDown' || event.key === 'j') move(1);
    else if (event.key === 'ArrowUp' || event.key === 'k') move(-1);
    else if (event.key === 'PageDown') move(10);
    else if (event.key === 'PageUp') move(-10);
    else if (event.key === 'Enter' && rows[active]) {
      event.preventDefault();
      open(rows[active]);
    }
  };

  const isSaved = saved.some((s) => s.q === query);
  const groupEntries = [...counts.groups.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  const options = (
    <div className={styles.options}>
      <Menu
        checkedValues={{ scopes: [...scopes, ...(fieldsOn ? ['fields'] : [])] }}
        onCheckedValueChange={(_, d) => {
          const picked = new Set(d.checkedItems);
          setFieldsOn(picked.has('fields'));
          const next = new Set(SCOPES.filter((s) => picked.has(s)));
          setScopes(next.size > 0 ? next : new Set(ALL_SCOPES));
        }}
      >
        <MenuTrigger disableButtonEnhancement>
          <MenuButton size="small">
            Look in: {scopes.size === SCOPES.length && fieldsOn ? 'everything' : `${scopes.size + (fieldsOn ? 1 : 0)} kinds`}
          </MenuButton>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {SCOPES.map((s) => (
              <MenuItemCheckbox key={s} name="scopes" value={s}>
                {CATEGORY_LABEL[s]}
              </MenuItemCheckbox>
            ))}
            <MenuItemCheckbox name="scopes" value="fields">
              Field queries (Group.field = value)
            </MenuItemCheckbox>
          </MenuList>
        </MenuPopover>
      </Menu>
      {searchable.length > 1 && (
        <Menu
          checkedValues={{ builds: buildIds }}
          onCheckedValueChange={(_, d) => setBuildPick(d.checkedItems.length > 0 ? d.checkedItems : null)}
        >
          <MenuTrigger disableButtonEnhancement>
            <MenuButton size="small">
              Builds: {buildIds.length === 1 ? labelOf(buildIds[0]) : buildIds.length === searchable.length ? 'all' : `${buildIds.length}`}
            </MenuButton>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              {searchable.map((b) => (
                <MenuItemCheckbox key={b.id} name="builds" value={b.id}>
                  {b.label}
                  {b.version ? ` (${b.version})` : ''}
                </MenuItemCheckbox>
              ))}
              <MenuItem onClick={() => setBuildPick(searchable.map((b) => b.id))}>Search all builds</MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      )}
      {isField && searchable.length > 1 && (
        <Dropdown
          size="small"
          aria-label="Changed since"
          value={sinceOk ? `Changed since ${labelOf(sinceOk)}` : 'Any value (not only changes)'}
          selectedOptions={[sinceOk ?? '']}
          onOptionSelect={(_, d) => setSince(d.optionValue || null)}
        >
          <Option value="">Any value (not only changes)</Option>
          {searchable
            .filter((b) => b.id !== buildIds[0])
            .map((b) => (
              <Option key={b.id} value={b.id} text={`Changed since ${b.label}`}>
                Changed since {b.label}
              </Option>
            ))}
        </Dropdown>
      )}
      <Dropdown
        size="small"
        aria-label="Sort by"
        value={`Sort: ${SORT_LABEL[sort]}`}
        selectedOptions={[sort]}
        onOptionSelect={(_, d) => setSort((d.optionValue as SortKey) ?? 'relevance')}
      >
        {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => (
          <Option key={k} value={k} text={`Sort: ${SORT_LABEL[k]}`}>
            {SORT_LABEL[k]}
          </Option>
        ))}
      </Dropdown>
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <MenuButton size="small" icon={<ArrowDownloadRegular />} disabled={rows.length === 0}>
            Export
          </MenuButton>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            <MenuItem onClick={() => void copy(toCsv(rows), 'CSV')}>Copy as CSV</MenuItem>
            <MenuItem onClick={() => void copy(toMarkdown(rows, exportTitle), 'Markdown')}>Copy as Markdown</MenuItem>
            <MenuItem onClick={() => void save('csv')}>Save as CSV…</MenuItem>
            <MenuItem onClick={() => void save('md')}>Save as Markdown…</MenuItem>
          </MenuList>
        </MenuPopover>
      </Menu>
    </div>
  );

  let body;
  if (!selected) {
    body = (
      <Body1 className={styles.empty}>
        {builds.length === 0
          ? 'Index a build on the Home page first; then search it from the box at the top.'
          : 'No build is ready to search yet. Wait for indexing to finish, or resume it on the Home page.'}
      </Body1>
    );
  } else if (!query) {
    body = (
      <>
        <Body1 className={styles.empty}>
          Try an internal name, a Group/Name such as Quest/QST_Example, an in-game name or a phrase from its text, an SNO id
          (also of files the build doesn't have), a GBID or GameBalance row name, a server message, or a raw number. A
          field query such as <span className={styles.mono}>Recipe.bRecipeIsHidden = 1</span> reads a group's files; use
          the builder to pick a field. Press Enter to search.
        </Body1>
        <div className={styles.lists}>
          <SearchList title="Saved searches" items={saved} onPick={run} onRemove={(s) => setSaved(toggleSaved(s))} removeLabel="Remove from saved" />
          <SearchList title="Recent searches" items={recent} onPick={run} onRemove={(s) => setRecent(forgetRecent(s))} removeLabel="Forget" />
        </div>
      </>
    );
  } else if (error && all.length === 0) {
    body = (
      <MessageBar intent="error">
        <MessageBarBody>{String(error)}</MessageBarBody>
      </MessageBar>
    );
  } else if (isFetching && !loaded && all.length === 0) {
    body = <Spinner size="small" label={isField ? 'Running the field query…' : 'Searching…'} />;
  } else {
    body = (
      <>
        <div className={styles.chips} role="group" aria-label="Show only" data-tour="search-kinds">
          {CATEGORIES.filter((c) => counts.categories[c] > 0 || cats.has(c) || (c !== 'fields' && !isField)).map((c) => (
            <ToggleButton
              key={c}
              size="small"
              shape="circular"
              appearance={cats.has(c) ? 'primary' : 'outline'}
              checked={cats.has(c)}
              disabled={counts.categories[c] === 0 && !cats.has(c)}
              onClick={() => toggleCat(c)}
            >
              {CATEGORY_LABEL[c]} ({formatCount(counts.categories[c])})
            </ToggleButton>
          ))}
          <Menu
            checkedValues={{ groups: [...groupPick] }}
            onCheckedValueChange={(_, d) => setGroupPick(new Set(d.checkedItems))}
          >
            <MenuTrigger disableButtonEnhancement>
              <MenuButton size="small" shape="circular" appearance={groupPick.size > 0 ? 'primary' : 'outline'}>
                {groupPick.size === 0 ? 'Groups' : `Groups: ${[...groupPick].slice(0, 2).join(', ')}${groupPick.size > 2 ? '…' : ''}`}
              </MenuButton>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                {groupEntries.map(([g, n]) => (
                  <MenuItemCheckbox key={g} name="groups" value={g}>
                    {g} ({formatCount(n)})
                  </MenuItemCheckbox>
                ))}
              </MenuList>
            </MenuPopover>
          </Menu>
          {(filtered || serverGroups) && (
            <Button size="small" appearance="subtle" onClick={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>
        <Caption1 className={styles.meta}>
          {formatCount(all.length)} results in {elapsed.toFixed(0)} ms
          {buildIds.length > 1 && ` across ${buildIds.length} builds`}
          {hidden > 0 && rows.length > 0 && ` · ${formatCount(hidden)} hidden by filters`}
          {fieldData.map((d, i) => (
            <span key={i}>
              {' · '}
              {d.changed
                ? `${d.group}: changed fields from ${d.changed[0]} to ${d.changed[1]}`
                : `${d.group}: read ${formatCount(d.scanned)} of ${formatCount(d.groupFiles)} files${d.narrowedBy ? ` (${d.narrowedBy})` : ''}`}
              {d.total > d.files.length && `, showing ${formatCount(d.files.length)} of ${formatCount(d.total)}`}
              {d.skipped > 0 && `, ${formatCount(d.skipped)} too large or unreadable`}
              {d.cancelled && ' (stopped early; search again to read every file)'}
            </span>
          ))}
          {truncated && (
            <>
              {' · some kinds have more results than shown'}
              {groupPick.size > 0 && !serverGroups ? (
                <>
                  {' · '}
                  <Link onClick={() => setServerGroups([...groupPick])}>Search only the picked groups</Link>
                </>
              ) : (
                '; refine the search or pick groups'
              )}
            </>
          )}
          {serverGroups && ` · searching only ${serverGroups.join(', ')}`}
          {isFetching && ' · updating…'}
        </Caption1>
        {error && (
          <MessageBar intent="warning">
            <MessageBarBody>{String(error)}</MessageBarBody>
          </MessageBar>
        )}
        {note && (
          <MessageBar intent="info">
            <MessageBarBody>{note}</MessageBarBody>
          </MessageBar>
        )}
        {rows.length === 0 ? (
          <Body1 className={styles.empty}>
            {all.length > 0 ? (
              <>
                {formatCount(hidden)} {hidden === 1 ? 'result' : 'results'} hidden by filters ·{' '}
                <Link onClick={clearFilters}>Clear filters</Link>
              </>
            ) : (
              <>
                No matches in {buildIds.map(labelOf).join(', ')}.
                {/* the community's long-running joke, only when nothing matched at all */}
                <span className={styles.noCow}>There is no cow level.</span>
              </>
            )}
          </Body1>
        ) : (
          <div
            ref={listRef}
            className={styles.list}
            tabIndex={0}
            role="listbox"
            aria-label="Search results"
            data-tour="search-results"
            aria-activedescendant={`hit-${active}`}
            onKeyDown={onKeyDown}
          >
            <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
              {virtualizer.getVirtualItems().map((item) => {
                const row = rows[item.index];
                const referrer = row.category === 'missing' && row.hit?.entity ? row.hit.entity : null;
                return (
                  <div
                    key={item.key}
                    id={`hit-${item.index}`}
                    role="option"
                    aria-selected={item.index === active}
                    data-index={item.index}
                    data-tour-row={row.category === 'missing' ? undefined : `${row.target.group}/${row.target.name}`}
                    ref={virtualizer.measureElement}
                    className={mergeClasses(styles.row, item.index === active && styles.active)}
                    style={{ transform: `translateY(${item.start}px)` }}
                    onClick={() => {
                      setActive(item.index);
                      open(row);
                    }}
                  >
                    <ResultRow
                      row={row}
                      exact={item.index === exactIndex}
                      showBuild={buildIds.length > 1}
                      onMap={mapAction(row)}
                      onOpenReferrer={referrer ? () => openFile(row.build, referrer.sno) : null}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <div className={styles.page}>
      <PageHeader
        title="Search"
        help="page.search"
        description={
          selected
            ? `Searching ${buildIds.map(labelOf).join(', ')}: names, in-game names and text (colour markup ignored), SNO ids, GBIDs and row names, server messages, missing SNOs, hashes, numbers and field queries.`
            : 'One box for names, in-game names, text, SNO ids, GBIDs, server messages, numbers and field queries.'
        }
      />
      <div className={styles.queryRow}>
        <SearchBox
          ref={boxRef}
          className={styles.queryBox}
          aria-label="Search query"
          data-help="search-box"
          placeholder="Names, Group/Name, text, SNO ids, messages, numbers, or Group.field = value"
          value={draft}
          onChange={(_, d) => setDraft(d.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') submit();
          }}
        />
        <Button appearance="primary" onClick={submit} disabled={!draft.trim()}>
          Search
        </Button>
        <Tooltip content={isSaved ? 'Remove from saved searches' : 'Save this search'} relationship="label">
          <ToggleButton
            appearance="subtle"
            checked={isSaved}
            disabled={!query}
            icon={isSaved ? <StarFilled /> : <StarRegular />}
            onClick={() => setSaved(toggleSaved(query))}
          />
        </Tooltip>
        <ToggleButton appearance="subtle" icon={<FilterRegular />} checked={builder} onClick={() => setBuilder((b) => !b)}>
          Field query builder
        </ToggleButton>
      </div>
      {builder && buildIds[0] && (
        <FieldBuilder
          buildId={buildIds[0]}
          onRun={(text) => {
            setFieldsOn(true);
            run(text);
          }}
        />
      )}
      {selected && options}
      {body}
    </div>
  );
}
