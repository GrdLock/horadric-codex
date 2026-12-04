// "Raw": the file's text with line numbers, fetched in pages of lines as you scroll.
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { Body1, Button, Caption1, Input, makeStyles, Spinner, tokens } from '@fluentui/react-components';
import { useVirtualizer } from '@tanstack/react-virtual';
import { jsonLines } from '../../api';
import { useBusyTask } from '../../busy/Busy';
import { formatCount } from '../../format';
import { AddToNotebook } from '../../notebooks/AddToNotebook';
import type { NewBlock } from '../../notebooks/model';

const PAGE = 500;
const LINE_HEIGHT = 18;
/** Browsers cap element heights at ~33M px, so very long files are shown in windows of this many lines. */
const WINDOW = 1_500_000;

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '8px', flex: '1 1 auto', minHeight: 0 },
  toolbar: { display: 'flex', alignItems: 'center', gap: '8px' },
  muted: { color: tokens.colorNeutralForeground3 },
  list: {
    flex: '1 1 auto',
    minHeight: 0,
    overflow: 'auto',
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: `${LINE_HEIGHT}px`,
  },
  line: { position: 'absolute', left: 0, height: `${LINE_HEIGHT}px`, whiteSpace: 'pre', display: 'flex', minWidth: '100%' },
  num: {
    display: 'inline-block',
    width: '72px',
    flexShrink: 0,
    paddingRight: '12px',
    textAlign: 'right',
    color: tokens.colorNeutralForeground4,
    userSelect: 'none',
  },
  key: { color: tokens.colorNeutralForeground1 },
  str: { color: tokens.colorPaletteGreenForeground1 },
  num2: { color: tokens.colorPaletteBlueForeground2 },
  lit: { color: tokens.colorPaletteBerryForeground1 },
  goto: { width: '140px' },
});

const VALUE = /("(?:[^"\\]|\\.)*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;
const KEY = /^(\s*)("(?:[^"\\]|\\.)*")(\s*:)(.*)$/;

function Highlight({ line, styles }: { line: string; styles: ReturnType<typeof useStyles> }) {
  const parts: ReactNode[] = [];
  let rest = line;
  const key = KEY.exec(line);
  if (key) {
    parts.push(key[1], <span key="k" className={styles.key}>{key[2]}</span>, key[3]);
    rest = key[4];
  }
  let last = 0;
  let i = 0;
  for (const m of rest.matchAll(VALUE)) {
    const at = m.index ?? 0;
    if (at > last) parts.push(rest.slice(last, at));
    const cls = m[1] ? styles.str : m[2] ? styles.num2 : styles.lit;
    parts.push(
      <span key={i++} className={cls}>
        {m[0]}
      </span>,
    );
    last = at + m[0].length;
  }
  if (last < rest.length) parts.push(rest.slice(last));
  return <>{parts}</>;
}

function ReadingFile() {
  useBusyTask({ title: 'Reading the file' });
  return <Spinner size="small" label="Reading the file…" />;
}

/** The line number a node of the list belongs to, from its row's `data-line`. */
function lineOf(node: Node | null): number | null {
  const el = node instanceof Element ? node : (node?.parentElement ?? null);
  const row = el?.closest('[data-line]');
  return row ? Number(row.getAttribute('data-line')) : null;
}

export function RawView({ buildId, sno, name }: { buildId: string; sno: number; name?: string }) {
  const styles = useStyles();
  const pages = useRef(new Map<number, string[] | 'loading'>());
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [windowStart, setWindowStart] = useState(0);
  const [gotoText, setGotoText] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  const fetchPage = useCallback(
    (page: number) => {
      if (pages.current.has(page)) return;
      pages.current.set(page, 'loading');
      jsonLines(buildId, sno, page * PAGE, PAGE)
        .then((res) => {
          pages.current.set(page, res.lines);
          setTotal(res.total);
          bump();
        })
        .catch((e: unknown) => {
          pages.current.delete(page);
          setError(String(e));
        });
    },
    [buildId, sno],
  );

  useEffect(() => {
    pages.current = new Map();
    setTotal(null);
    setError(null);
    setWindowStart(0);
    fetchPage(0);
  }, [fetchPage]);

  const count = total === null ? 0 : Math.min(WINDOW, total - windowStart);
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => listRef.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 40,
    initialRect: { width: 800, height: 600 },
  });
  const items = virtualizer.getVirtualItems();

  useEffect(() => {
    if (items.length === 0) return;
    const first = Math.floor((windowStart + items[0].index) / PAGE);
    const last = Math.floor((windowStart + items[items.length - 1].index) / PAGE);
    for (let p = first; p <= last; p++) fetchPage(p);
  });

  // The lines last selected in the list (kept while the notebook menu takes the focus).
  const selected = useRef<{ from: number; to: number } | null>(null);
  useEffect(() => {
    const onChange = () => {
      const sel = document.getSelection();
      const list = listRef.current;
      if (!sel || !list || !sel.anchorNode || !list.contains(sel.anchorNode)) return;
      const a = lineOf(sel.anchorNode);
      const b = lineOf(sel.focusNode);
      selected.current = sel.isCollapsed || a === null || b === null ? null : { from: Math.min(a, b), to: Math.max(a, b) };
    };
    document.addEventListener('selectionchange', onChange);
    return () => document.removeEventListener('selectionchange', onChange);
  }, []);

  const snippet = (): NewBlock[] => {
    const range = selected.current;
    if (!range) throw new Error('Select some lines of the text first.');
    const lines: string[] = [];
    for (let n = range.from; n <= range.to; n++) {
      const page = pages.current.get(Math.floor(n / PAGE));
      if (!Array.isArray(page)) throw new Error('Some of the selected lines are still loading.');
      lines.push(page[n % PAGE] ?? '');
    }
    const where = range.from === range.to ? `line ${range.from + 1}` : `lines ${range.from + 1}–${range.to + 1}`;
    return [{ type: 'code', language: 'json', code: lines.join('\n'), caption: `${name ?? `SNO ${sno}`}, ${where}` }];
  };

  const goTo = () => {
    const n = Number.parseInt(gotoText, 10);
    if (!Number.isFinite(n) || total === null) return;
    const line = Math.max(1, Math.min(total, n)) - 1;
    const start = line < WINDOW ? 0 : Math.max(0, line - Math.floor(WINDOW / 2));
    setWindowStart(start);
    requestAnimationFrame(() => virtualizer.scrollToIndex(line - start, { align: 'center' }));
  };

  if (error) return <Body1>{error}</Body1>;
  if (total === null) return <ReadingFile />;
  return (
    <div className={styles.wrap}>
      <div className={styles.toolbar}>
        <Caption1 className={styles.muted}>{formatCount(total)} lines</Caption1>
        <Input
          className={styles.goto}
          size="small"
          placeholder="Go to line"
          data-help="entity-raw-goto"
          value={gotoText}
          onChange={(_, d) => setGotoText(d.value)}
          onKeyDown={(e) => e.key === 'Enter' && goTo()}
        />
        <Button size="small" onClick={goTo}>
          Go
        </Button>
        <AddToNotebook size="small" label="Add selected lines to notebook" newTitle={name} make={snippet} />
        {total > WINDOW && (
          <Caption1 className={styles.muted}>
            Showing lines {formatCount(windowStart + 1)}–{formatCount(windowStart + count)}; use Go to line to move.
          </Caption1>
        )}
      </div>
      <div ref={listRef} className={styles.list} tabIndex={0} aria-label="Raw JSON">
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
          {items.map((item) => {
            const n = windowStart + item.index;
            const page = pages.current.get(Math.floor(n / PAGE));
            const text = Array.isArray(page) ? (page[n % PAGE] ?? '') : '';
            return (
              <div
                key={item.key}
                data-line={n}
                className={styles.line}
                style={{ transform: `translateY(${item.start}px)` }}
              >
                <span className={styles.num}>{n + 1}</span>
                <span>{Array.isArray(page) ? <Highlight line={text} styles={styles} /> : '…'}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
