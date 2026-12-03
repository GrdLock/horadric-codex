import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Link,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  SearchBox,
  Spinner,
  Text,
  ToggleButton,
  tokens,
} from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import { search, type Hit, type HitKind } from '../api';
import { useBuilds } from '../builds';
import { formatCount, splitHighlights } from '../format';
import { plainText } from '../markup';
import { PageHeader } from './PageHeader';

const useStyles = makeStyles({
  page: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 },
  meta: { color: tokens.colorNeutralForeground3, margin: '4px 0 8px' },
  list: {
    flex: '1 1 auto',
    minHeight: 0,
    overflow: 'auto',
    outline: 'none',
    marginTop: '8px',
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
  kind: { flexShrink: 0, width: '104px', paddingTop: '2px' },
  main: { display: 'flex', flexDirection: 'column', minWidth: 0, gap: '1px' },
  title: { fontWeight: tokens.fontWeightSemibold, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  sub: { color: tokens.colorNeutralForeground2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  mono: { fontFamily: tokens.fontFamilyMonospace },
  detail: { color: tokens.colorNeutralForeground2 },
  mark: {
    backgroundColor: tokens.colorPaletteYellowBackground2,
    color: tokens.colorNeutralForeground1,
    borderRadius: '2px',
  },
  empty: { color: tokens.colorNeutralForeground2, marginTop: '12px' },
  queryRow: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px' },
  queryBox: { flex: '1 1 auto', maxWidth: '720px' },
  chips: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' },
});

/** Search route parameters: the query, and whether to open the file it names exactly (set by the top box). */
export interface SearchSearch {
  q?: string;
  open?: boolean;
}

type Category = 'names' | 'display' | 'text' | 'hashes' | 'numbers';

const CATEGORY_KINDS: Record<Category, HitKind[]> = {
  names: ['sno', 'name', 'nameContains'],
  display: ['display'],
  text: ['text'],
  hashes: ['gbid', 'labelHash', 'handle'],
  numbers: ['number', 'float'],
};

const CATEGORY_LABEL: Record<Category, string> = {
  names: 'Files',
  display: 'Display names',
  text: 'Text',
  hashes: 'GBIDs & hashes',
  numbers: 'Numbers',
};

const KIND_LABEL: Record<HitKind, string> = {
  sno: 'SNO id',
  name: 'Name',
  nameContains: 'Name',
  display: 'Display name',
  text: 'Text',
  gbid: 'GBID',
  labelHash: 'Label hash',
  handle: 'Handle',
  number: 'Number',
  float: 'Decimal',
};

const CATEGORIES = Object.keys(CATEGORY_LABEL) as Category[];

function categoryOf(kind: HitKind): Category {
  for (const [cat, kinds] of Object.entries(CATEGORY_KINDS)) {
    if (kinds.includes(kind)) return cat as Category;
  }
  return 'names';
}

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

function HitRow({ hit, exact }: { hit: Hit; exact: boolean }) {
  const styles = useStyles();
  const target = hit.entity ?? hit.file;
  return (
    <>
      <div className={styles.kind}>
        <Badge appearance="tint" color={hit.kind === 'text' ? 'informative' : 'brand'} size="small">
          {KIND_LABEL[hit.kind]}
        </Badge>
        {exact && (
          <Badge appearance="filled" color="success" size="small">
            Exact
          </Badge>
        )}
      </div>
      <div className={styles.main}>
        <Text className={styles.title}>{(target.display && plainText(target.display)) || target.name}</Text>
        <Caption1 className={styles.sub}>
          {target.group} · <span className={styles.mono}>{target.name}</span> · SNO {target.sno}
          {hit.entity && (
            <>
              {' '}
              · in <span className={styles.mono}>{hit.file.name}</span>
            </>
          )}
        </Caption1>
        {hit.detail && (
          <Caption1 className={styles.detail}>
            <Highlighted text={hit.detail} />
          </Caption1>
        )}
      </div>
    </>
  );
}

export function SearchPage() {
  const styles = useStyles();
  const navigate = useNavigate();
  const { q, open: openExact } = useSearch({ strict: false }) as SearchSearch;
  const { selected, builds } = useBuilds();
  // Kinds of result to show; none picked shows them all. Kept while the query is refined.
  const [picked, setPicked] = useState<Set<Category>>(() => new Set());
  const [active, setActive] = useState(0);
  const [draft, setDraft] = useState(q ?? '');
  const listRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLInputElement>(null);

  const query = q?.trim() ?? '';
  useEffect(() => setDraft(q ?? ''), [q]);
  useEffect(() => boxRef.current?.focus(), []);

  const { data, isFetching, error } = useQuery({
    queryKey: ['search', selected?.id, selected?.indexedAt, query],
    queryFn: () => search(selected!.id, query),
    enabled: Boolean(selected && query),
  });

  // From the top box, a query that names exactly one file opens it; this page stays out of the history.
  useEffect(() => {
    if (!openExact || !selected || !data?.exact || data.query !== query) return;
    void navigate({
      to: '/entity/$build/$sno',
      params: { build: selected.id, sno: String(data.exact.sno) },
      search: { found: query },
      replace: true,
    });
  }, [openExact, selected, data, query, navigate]);

  const counts = useMemo(() => {
    const c: Record<Category, number> = { names: 0, display: 0, text: 0, hashes: 0, numbers: 0 };
    for (const hit of data?.hits ?? []) c[categoryOf(hit.kind)] += 1;
    return c;
  }, [data]);

  const all = useMemo(() => data?.hits ?? [], [data]);
  const hits = useMemo(
    () => (picked.size === 0 ? all : all.filter((h) => picked.has(categoryOf(h.kind)))),
    [all, picked],
  );
  const hidden = all.length - hits.length;
  const exactSno = data?.exact?.sno;
  const exactIndex = exactSno === undefined ? -1 : hits.findIndex((h) => (h.entity ?? h.file).sno === exactSno);

  useEffect(() => setActive(0), [data, picked]);

  const submit = () => {
    const next = draft.trim();
    void navigate({ to: '/search', search: next ? { q: next } : {} });
  };
  const toggle = (cat: Category) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  const clearFilters = () => setPicked(new Set());

  const virtualizer = useVirtualizer({
    count: hits.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 64,
    overscan: 12,
    // Before the first layout (and in tests) assume a typical viewport so rows render immediately.
    initialRect: { width: 800, height: 600 },
  });

  const open = (hit: Hit) => {
    if (!selected) return;
    const target = hit.entity ?? hit.file;
    void navigate({ to: '/entity/$build/$sno', params: { build: selected.id, sno: String(target.sno) } });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const move = (delta: number) => {
      event.preventDefault();
      const next = Math.max(0, Math.min(hits.length - 1, active + delta));
      setActive(next);
      virtualizer.scrollToIndex(next, { align: 'auto' });
    };
    if (event.key === 'ArrowDown' || event.key === 'j') move(1);
    else if (event.key === 'ArrowUp' || event.key === 'k') move(-1);
    else if (event.key === 'PageDown') move(10);
    else if (event.key === 'PageUp') move(-10);
    else if (event.key === 'Enter' && hits[active]) {
      event.preventDefault();
      open(hits[active]);
    }
  };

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
      <Body1 className={styles.empty}>
        Try an internal name, a Group/Name such as Quest/QST_Example, a phrase from in-game text, an SNO id, a GBID or
        label name, or a raw number. Press Enter to search.
      </Body1>
    );
  } else if (error) {
    body = (
      <MessageBar intent="error">
        <MessageBarBody>{String(error)}</MessageBarBody>
      </MessageBar>
    );
  } else if (isFetching && !data) {
    body = <Spinner size="small" label="Searching…" />;
  } else {
    body = (
      <>
        <div className={styles.chips} role="group" aria-label="Show only">
          {CATEGORIES.map((cat) => (
            <ToggleButton
              key={cat}
              size="small"
              shape="circular"
              appearance={picked.has(cat) ? 'primary' : 'outline'}
              checked={picked.has(cat)}
              disabled={counts[cat] === 0 && !picked.has(cat)}
              onClick={() => toggle(cat)}
            >
              {CATEGORY_LABEL[cat]} ({formatCount(counts[cat])})
            </ToggleButton>
          ))}
          {picked.size > 0 && (
            <Button size="small" appearance="subtle" onClick={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>
        {data && (
          <Caption1 className={styles.meta}>
            {formatCount(all.length)} results in {data.elapsedMs.toFixed(0)} ms
            {hidden > 0 && hits.length > 0 && ` · ${formatCount(hidden)} hidden by filters`}
            {data.truncated.length > 0 && ' · some kinds have more results; refine the search to see them'}
          </Caption1>
        )}
        {hits.length === 0 ? (
          <Body1 className={styles.empty}>
            {all.length > 0 ? (
              <>
                {formatCount(hidden)} {hidden === 1 ? 'result' : 'results'} hidden by filters ·{' '}
                <Link onClick={clearFilters}>Clear filters</Link>
              </>
            ) : (
              <>No matches in {selected.label}.</>
            )}
          </Body1>
        ) : (
          <div
            ref={listRef}
            className={styles.list}
            tabIndex={0}
            role="listbox"
            aria-label="Search results"
            aria-activedescendant={`hit-${active}`}
            onKeyDown={onKeyDown}
          >
            <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
              {virtualizer.getVirtualItems().map((item) => {
                const hit = hits[item.index];
                return (
                  <div
                    key={item.key}
                    id={`hit-${item.index}`}
                    role="option"
                    aria-selected={item.index === active}
                    data-index={item.index}
                    ref={virtualizer.measureElement}
                    className={mergeClasses(styles.row, item.index === active && styles.active)}
                    style={{ transform: `translateY(${item.start}px)` }}
                    onClick={() => {
                      setActive(item.index);
                      open(hit);
                    }}
                  >
                    <HitRow hit={hit} exact={item.index === exactIndex} />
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
        description={
          selected
            ? `Searching ${selected.label}${selected.version ? ` (${selected.version})` : ''}: names, display names, string text, SNO ids, GBID and label hashes, and raw numbers.`
            : 'One box for internal names, display names, string text, SNO ids, GBID and label hashes, and raw numbers.'
        }
      />
      <div className={styles.queryRow}>
        <SearchBox
          ref={boxRef}
          className={styles.queryBox}
          aria-label="Search query"
          placeholder="Names, Group/Name, text, SNO ids, GBIDs and numbers"
          value={draft}
          onChange={(_, d) => setDraft(d.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') submit();
          }}
        />
        <Button appearance="primary" onClick={submit} disabled={!draft.trim()}>
          Search
        </Button>
      </div>
      {body}
    </div>
  );
}
