// Detective → Cipher bench, built for the Chat Gem's codes: test any way of reading a set of codes against any text.
// A bar at the top holds the recipe as one sentence, the size of the run, presets, saved recipes and Run; below it
// the four steps (the codes, the method, the text, how to judge) fold away with a one-line summary each. Every
// finished run is kept as "ruled out" or "worth a look".
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Badge,
  Body1,
  Button,
  Caption1,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Input,
  makeStyles,
  Menu,
  MenuDivider,
  MenuGroupHeader,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  mergeClasses,
  ProgressBar,
  Select,
  Spinner,
  SpinButton,
  Subtitle2,
  Textarea,
  tokens,
} from '@fluentui/react-components';
import {
  ChatRegular,
  ChevronDownRegular,
  ChevronRightRegular,
  DeleteRegular,
  DocumentRegular,
  PauseRegular,
  PinRegular,
  PlayRegular,
  SaveRegular,
  StopRegular,
} from '@fluentui/react-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { groupCounts, openUserFile, pinsList, pinsSave, saveFile, type BuildRow, type PinLayer } from '../../../api';
import { formatCount } from '../../../format';
import { Term } from '../../../help/Term';
import { ErrorNote } from '../common';
import {
  cipherCancel,
  cipherEstimate,
  cipherExport,
  cipherImport,
  cipherPause,
  cipherRecipes,
  cipherRemoveRecipe,
  cipherRemoveRun,
  cipherRun,
  cipherRuns,
  cipherSaveRecipe,
  cipherSetVerdict,
  onCipherProgress,
} from './api';
import {
  METHOD_CARDS,
  SPLITS,
  CHAT_DEFAULTS,
  chatCodes,
  chatSummary,
  type ChatImport,
  type ChatOptions,
  TEXT_KINDS,
  defaultMethod,
  formatDuration,
  newRecipe,
  parseCodes,
  sentence,
  singleChoices,
  splitCode,
  tryAllOnEverything,
  usesText,
  type CipherProgress,
  type Code,
  type Method,
  type MethodKind,
  type Recipe,
  type ResultRow,
  type RunOutcome,
  type RunRecord,
  type WalkPlot,
} from './model';
import { Choice, MethodFields, StepsEditor } from './Settings';

const STORE = 'hc.cipherRecipe';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '12px', overflow: 'auto', flex: '1 1 auto', minHeight: 0, padding: '12px' },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    padding: '10px 12px',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' },
  muted: { color: tokens.colorNeutralForeground3 },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, wordBreak: 'break-all' },
  cards: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '8px' },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    padding: '8px 10px',
    textAlign: 'left',
    font: 'inherit',
    color: tokens.colorNeutralForeground1,
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorSubtleBackground,
    cursor: 'pointer',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  cardOn: { border: `1px solid ${tokens.colorBrandStroke1}`, backgroundColor: tokens.colorSubtleBackgroundSelected },
  recipe: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    padding: '10px 12px',
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorBrandStroke2}`,
    position: 'sticky',
    top: 0,
    backgroundColor: tokens.colorNeutralBackground1,
    zIndex: 1,
  },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: tokens.fontSizeBase200 },
  td: { padding: '4px 6px', verticalAlign: 'top', borderTop: `1px solid ${tokens.colorNeutralStroke3}` },
  th: { padding: '4px 6px', textAlign: 'left', fontWeight: tokens.fontWeightSemibold, whiteSpace: 'nowrap' },
  swatch: { display: 'inline-block', width: '14px', height: '14px', borderRadius: '3px', marginRight: '3px', verticalAlign: 'middle' },
  detail: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 10px', padding: '4px 0 8px 18px' },
  textArea: { minHeight: '64px' },
  bigText: { minHeight: '160px' },
  grow: { flex: '1 1 auto' },
  stepHead: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', padding: '2px 0' },
  panel: { margin: 0 },
  panelBody: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '0 4px 10px' },
  more: { display: 'flex', flexDirection: 'column', gap: '6px', '& > summary': { cursor: 'pointer', color: tokens.colorBrandForegroundLink } },
});

function load(): Recipe {
  try {
    const s = localStorage.getItem(STORE);
    if (s) return { ...newRecipe(), ...(JSON.parse(s) as Recipe) };
  } catch {
    // a broken saved recipe: start over
  }
  return newRecipe();
}

type Card = MethodKind | 'reorder' | 'custom';

function cardOf(r: Recipe): Card {
  if (r.steps.length === 1 && r.steps[0].kind === 'reorder') return 'reorder';
  if (r.steps.length > 0) return 'custom';
  return r.method.kind;
}

function Plot({ plot }: { plot: WalkPlot }) {
  const pts = [...plot.starts, ...plot.ends, ...plot.crossings];
  if (pts.length === 0) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const span = Math.max(x1 - x0, y1 - y0, 1);
  const pad = span * 0.08;
  const vb = `${x0 - pad} ${-(y1 + pad)} ${span + 2 * pad} ${span + 2 * pad}`;
  const r = span / 80;
  return (
    <svg viewBox={vb} width={220} height={220} role="img" aria-label="Where the walks go" style={{ background: tokens.colorSubtleBackground, borderRadius: 6 }}>
      {plot.starts.map((s, i) => plot.ends[i] && <line key={`l${i}`} x1={s[0]} y1={-s[1]} x2={plot.ends[i][0]} y2={-plot.ends[i][1]} stroke="#8a8a8a" strokeWidth={r / 2} />)}
      {plot.starts.map((s, i) => <circle key={`s${i}`} cx={s[0]} cy={-s[1]} r={r} fill="#8a8a8a" />)}
      {plot.ends.map((s, i) => <circle key={`e${i}`} cx={s[0]} cy={-s[1]} r={r * 1.4} fill="#60cdff" />)}
      {plot.crossings.map((s, i) => <circle key={`c${i}`} cx={s[0]} cy={-s[1]} r={r * 1.6} fill="none" stroke="#ff6b6b" strokeWidth={r / 2} />)}
    </svg>
  );
}

function walkLayer(row: ResultRow): PinLayer | null {
  const p = row.plot;
  if (!p || p.world === null) return null;
  const spot = (x: number, y: number, label: string) => ({
    kind: 'coordinates' as const,
    label,
    world: p.world!,
    worldName: p.worldName ?? '',
    p: [x, y, 0] as [number, number, number],
    links: [],
  });
  return {
    id: '',
    name: `Cipher walk: ${row.text.slice(0, 40)}`,
    on: true,
    columns: ['Point', 'Kind'],
    keyColumn: 0,
    pins: [
      ...p.ends.map((e, i) => ({ values: [`End ${i + 1}`, 'end'], spot: spot(e[0], e[1], `End ${i + 1}`) })),
      ...p.crossings.map((c, i) => ({ values: [`Crossing ${i + 1}`, 'crossing'], spot: spot(c[0], c[1], `Crossing ${i + 1}`) })),
    ],
    colorBy: 1,
  };
}

function ResultLine({ row, rank }: { row: ResultRow; rank: number }) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const colours = row.pieces.filter((p) => /^#[0-9a-f]{6}$/i.test(p));
  const layer = walkLayer(row);
  return (
    <>
      <tr>
        <td className={styles.td}>
          <Button
            size="small"
            appearance="transparent"
            icon={open ? <ChevronDownRegular /> : <ChevronRightRegular />}
            aria-label={open ? 'Hide where it came from' : 'Show where it came from'}
            onClick={() => setOpen(!open)}
          />
          {rank}
        </td>
        <td className={styles.td}>{row.score.toFixed(0)}</td>
        <td className={styles.td}>
          {row.beatsControl === true && <Badge appearance="tint" color="success">beats control</Badge>}
          {row.beatsControl === false && <Badge appearance="tint" color="subtle">no better than shuffled</Badge>}
        </td>
        <td className={mergeClasses(styles.td, styles.mono)}>
          {colours.map((c, i) => (
            <span key={i} className={styles.swatch} style={{ background: c }} />
          ))}
          {row.text}
          {row.names.length > 0 && <Caption1 className={styles.muted}> · names: {row.names.join(', ')}</Caption1>}
        </td>
        <td className={styles.td}>{row.item ?? ''}</td>
      </tr>
      {open && (
        <tr>
          <td className={styles.td} colSpan={5}>
            <div className={styles.row} style={{ alignItems: 'flex-start' }}>
              <div className={styles.detail}>
                {row.readable !== null && (
                  <>
                    <Caption1 className={styles.muted}>Reads like English</Caption1>
                    <Caption1>{row.readable.toFixed(0)} / 100</Caption1>
                  </>
                )}
                {row.fit !== null && (
                  <>
                    <Caption1 className={styles.muted}>Fits</Caption1>
                    <Caption1>{row.fit.toFixed(0)} / 100</Caption1>
                  </>
                )}
                {row.consistent !== null && (
                  <>
                    <Caption1 className={styles.muted}>Same code, same piece</Caption1>
                    <Caption1>{(row.consistent * 100).toFixed(0)} %</Caption1>
                  </>
                )}
                {row.settings.map((s, i) => (
                  <span key={i} style={{ display: 'contents' }}>
                    <Caption1 className={styles.muted}>{s.label}</Caption1>
                    <Caption1>{s.value}</Caption1>
                  </span>
                ))}
              </div>
              {row.plot && (
                <div>
                  <Plot plot={row.plot} />
                  {layer && (
                    <div>
                      <Button
                        size="small"
                        onClick={() =>
                          void pinsSave(layer)
                            .then((l) => setSaved(`Saved as the pin layer “${l.name}” (Map → Your pins).`))
                            .catch((e) => setSaved(String(e)))
                        }
                      >
                        Save as a pin layer
                      </Button>
                      {saved && <Caption1 className={styles.muted}> {saved}</Caption1>}
                    </div>
                  )}
                </div>
              )}
            </div>
            {row.trace.length > 0 ? (
              <table className={styles.table} aria-label="Where every piece came from">
                <thead>
                  <tr>
                    <th className={styles.th}>Code</th>
                    <th className={styles.th}>Gives</th>
                    <th className={styles.th}>From</th>
                  </tr>
                </thead>
                <tbody>
                  {row.trace.map((t, i) => (
                    <tr key={i}>
                      <td className={mergeClasses(styles.td, styles.mono)}>{t.code}</td>
                      <td className={mergeClasses(styles.td, styles.mono)}>{t.piece}</td>
                      <td className={styles.td}>{t.from}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <Caption1 className={styles.muted}>Where each piece came from is kept for the top 60 readings.</Caption1>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

function Results({ outcome }: { outcome: RunOutcome }) {
  const styles = useStyles();
  const best = outcome.rows[0];
  return (
    <section className={styles.section} aria-label="Results">
      <Subtitle2>Results</Subtitle2>
      <Body1>
        {formatCount(outcome.done)} of {formatCount(outcome.versions)} versions read in {formatDuration(outcome.elapsedMs)}
        {!outcome.finished && ' (stopped early)'}.{' '}
        {outcome.control.shuffles > 0 &&
          `The best of ${outcome.control.shuffles} shuffled copies scored ${outcome.control.max.toFixed(0)}; ${
            best?.beatsControl ? 'the top reading beats it.' : 'nothing here beats it, so this way of reading is probably not it.'
          }`}
      </Body1>
      {outcome.rows.length === 0 ? (
        <Caption1 className={styles.muted}>Nothing could be read with these settings.</Caption1>
      ) : (
        <table className={styles.table}>
          <thead>
            <tr>
              <th className={styles.th}>#</th>
              <th className={styles.th}>Score</th>
              <th className={styles.th}>Control</th>
              <th className={styles.th}>Reading</th>
              <th className={styles.th}>Text</th>
            </tr>
          </thead>
          <tbody>
            {outcome.rows.map((r, i) => (
              <ResultLine key={i} row={r} rank={i + 1} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function PastRuns({ onLoad }: { onLoad: (r: Recipe) => void }) {
  const styles = useStyles();
  const client = useQueryClient();
  const runs = useQuery({ queryKey: ['cipherRuns'], queryFn: cipherRuns });
  const [note, setNote] = useState<string | null>(null);
  const refresh = () => client.invalidateQueries({ queryKey: ['cipherRuns'] });
  const exportAll = async () => {
    try {
      const text = await cipherExport();
      const where = await saveFile(new TextEncoder().encode(text), 'cipher-bench.json', 'json');
      if (where) setNote(`Saved to ${where}.`);
    } catch (e) {
      setNote(String(e));
    }
  };
  const importAll = async () => {
    try {
      const f = await openUserFile('json');
      if (!f) return;
      const got = await cipherImport(f.text);
      await Promise.all([refresh(), client.invalidateQueries({ queryKey: ['cipherRecipes'] })]);
      setNote(`Added ${got.recipes} recipes and ${got.runs} runs.`);
    } catch (e) {
      setNote(String(e));
    }
  };
  const list = runs.data ?? [];
  return (
    <section className={styles.section} aria-label="Runs so far" data-help="cipher-runs">
      <div className={styles.row}>
        <Subtitle2>Runs so far</Subtitle2>
        <Caption1 className={styles.muted}>Kept so nobody repeats a run that was ruled out.</Caption1>
        <Button size="small" onClick={() => void exportAll()}>
          Export recipes and runs…
        </Button>
        <Button size="small" onClick={() => void importAll()}>
          Import…
        </Button>
      </div>
      {note && <Caption1 className={styles.muted}>{note}</Caption1>}
      {list.length === 0 ? (
        <Caption1 className={styles.muted}>No runs yet.</Caption1>
      ) : (
        <table className={styles.table}>
          <tbody>
            {list.map((r: RunRecord) => (
              <tr key={r.id}>
                <td className={styles.td}>
                  <Select
                    size="small"
                    aria-label="Verdict"
                    value={r.verdict}
                    onChange={(_, d) => void cipherSetVerdict(r.id, d.value as RunRecord['verdict']).then(refresh)}
                  >
                    <option value="ruledOut">Ruled out</option>
                    <option value="worthALook">Worth a look</option>
                  </Select>
                </td>
                <td className={styles.td}>
                  {r.sentence}
                  <Caption1 className={styles.muted} block>
                    {new Date(r.created * 1000).toLocaleString()} · {formatCount(r.versions)} versions · best {r.best.toFixed(0)}, shuffled {r.controlMax.toFixed(0)}
                    {r.rows[0] ? ` · “${r.rows[0].text.slice(0, 40)}”` : ''}
                  </Caption1>
                </td>
                <td className={styles.td}>
                  <Button size="small" appearance="subtle" onClick={() => onLoad(r.recipe)}>
                    Load
                  </Button>
                  <Button size="small" appearance="subtle" icon={<DeleteRegular />} aria-label="Delete this run" onClick={() => void cipherRemoveRun(r.id).then(refresh)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function CipherBench({ build, builds }: { build: string; builds: BuildRow[] }) {
  const styles = useStyles();
  const client = useQueryClient();
  const [recipe, setRecipe] = useState<Recipe>(load);
  const [card, setCard] = useState<Card>(() => cardOf(recipe));
  const [codesText, setCodesText] = useState(() => recipe.codes.map((c) => c.text).join(' '));
  const [pinLayer, setPinLayer] = useState('');
  const [pinColumn, setPinColumn] = useState(0);
  const [pasteName, setPasteName] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [recipeName, setRecipeName] = useState('');
  const [progress, setProgress] = useState<CipherProgress | null>(null);
  const [paused, setPaused] = useState(false);
  const [outcome, setOutcome] = useState<RunOutcome | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // the steps open: the codes first while there are none, then the method
  const [open, setOpen] = useState<string[]>(() => (recipe.codes.length ? ['method'] : ['codes']));
  const [chatOpen, setChatOpen] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const [textOpen, setTextOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);

  useEffect(() => {
    localStorage.setItem(STORE, JSON.stringify(recipe));
  }, [recipe]);
  const update = (patch: Partial<Recipe>) => setRecipe((r) => ({ ...r, ...patch }));

  const pins = useQuery({ queryKey: ['pinLayers'], queryFn: () => pinsList().catch(() => [] as PinLayer[]) });
  const groups = useQuery({ queryKey: ['groupCounts', build], queryFn: () => groupCounts(build) });
  const saved = useQuery({ queryKey: ['cipherRecipes'], queryFn: cipherRecipes });
  const myMethods = (saved.data ?? []).filter((s) => s.custom);
  const myRecipes = (saved.data ?? []).filter((s) => !s.custom);

  // the size of the run, re-counted shortly after the recipe changes
  const key = JSON.stringify(recipe);
  const [debounced, setDebounced] = useState(key);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(key), 600);
    return () => clearTimeout(t);
  }, [key]);
  const estimate = useQuery({
    queryKey: ['cipherEstimate', build, debounced],
    queryFn: () => cipherEstimate(build, JSON.parse(debounced) as Recipe),
    enabled: recipe.codes.length > 0,
    retry: false,
    staleTime: Infinity,
  });

  const unlisten = useRef<(() => void) | null>(null);
  const run = useMutation({
    mutationFn: async () => {
      setProgress(null);
      setPaused(false);
      unlisten.current = await onCipherProgress(setProgress);
      try {
        return await cipherRun(build, recipe, sentence(recipe));
      } finally {
        unlisten.current?.();
        unlisten.current = null;
      }
    },
    onSuccess: (r) => {
      setOutcome(r.outcome);
      void client.invalidateQueries({ queryKey: ['cipherRuns'] });
    },
  });
  useEffect(() => () => unlisten.current?.(), []);

  const parts = useMemo(() => {
    const counts = recipe.codes.map((c) => splitCode(c.text, recipe.split[0] ?? { kind: 'asWritten' }).length);
    return counts.length ? Math.max(...counts) : 0;
  }, [recipe.codes, recipe.split]);

  const setCodes = (text: string) => {
    setCodesText(text);
    update({ codes: parseCodes(text) });
  };
  const layer = pins.data?.find((l) => l.id === pinLayer);
  const takePins = () => {
    if (!layer) return;
    const codes: Code[] = layer.pins
      .map((p) => ({
        text: p.values[pinColumn] ?? '',
        place: p.spot ? { world: p.spot.world, worldName: p.spot.worldName, x: p.spot.p[0], y: p.spot.p[1] } : null,
      }))
      .filter((c) => /\d/.test(c.text));
    setCodesText(codes.map((c) => c.text).join(' '));
    update({ codes });
  };

  const pickCard = (c: Card) => {
    setCard(c);
    if (c === 'reorder') {
      const keep = recipe.steps.find((s) => s.kind === 'reorder');
      update({ steps: [keep ?? { kind: 'reorder', how: [{ kind: 'ascending' }] }] });
    } else if (c === 'custom') {
      // keep any steps already made
    } else {
      update({ steps: [], method: recipe.method.kind === c ? recipe.method : defaultMethod(c) });
    }
  };
  const thenMethod = (
    <div className={styles.row}>
      <span>Then read them</span>
      <Select
        size="small"
        aria-label="Then read them"
        value={recipe.method.kind}
        onChange={(_, d) => update({ method: defaultMethod(d.value as MethodKind) })}
      >
        {METHOD_CARDS.filter((m) => m.id !== 'reorder' && m.id !== 'custom').map((m) => (
          <option key={m.id} value={m.id}>
            as a {m.title.toLowerCase()}
          </option>
        ))}
      </Select>
    </div>
  );

  const g = recipe.text.game;
  const setGame = (patch: Partial<NonNullable<Recipe['text']['game']>>) =>
    update({ text: { ...recipe.text, game: { kinds: [], newSince: null, name: null, file: null, ...g, ...patch } } });
  const others = builds.filter((b) => b.id !== build);
  const running = run.isPending;
  const est = estimate.data;

  const codesSummary =
    recipe.codes.length === 0
      ? 'none yet'
      : `${formatCount(recipe.codes.length)} code${recipe.codes.length === 1 ? '' : 's'}, up to ${parts} part${parts === 1 ? '' : 's'} each`;
  const methodSummary =
    card === 'custom'
      ? `your own steps, then ${METHOD_CARDS.find((m) => m.id === recipe.method.kind)?.title.toLowerCase() ?? recipe.method.kind}`
      : (METHOD_CARDS.find((m) => m.id === card)?.title ?? card);
  const textSummary = [
    g ? (g.kinds.length ? `game text (${g.kinds.length} kind${g.kinds.length === 1 ? '' : 's'})` : 'all game text') : null,
    recipe.text.pasted.length ? `${recipe.text.pasted.length} of your own` : null,
  ]
    .filter(Boolean)
    .join(' + ') || 'no text';
  const judgeSummary = [
    recipe.judge.english && 'reads like English',
    recipe.judge.names && 'names',
    recipe.judge.consistent && 'consistent',
    recipe.judge.controls > 0 ? `${recipe.judge.controls} shuffled copies` : 'no control',
  ]
    .filter(Boolean)
    .join(', ');
  const header = (n: number, title: string, summary: string) => (
    <span className={styles.stepHead}>
      <b>
        {n}. {title}
      </b>
      <Caption1 className={styles.muted}>{summary}</Caption1>
    </span>
  );
  const saveRecipe = (custom: boolean) => {
    const name = recipeName.trim();
    if (!name) return;
    void cipherSaveRecipe({ id: '', name, custom, recipe })
      .then(() => client.invalidateQueries({ queryKey: ['cipherRecipes'] }))
      .then(() => {
        setNote(custom ? `Saved the method “${name}”.` : `Saved the recipe “${name}”.`);
        setRecipeName('');
        setSaveOpen(false);
      })
      .catch((e) => setNote(String(e)));
  };
  const loadRecipe = (r: Recipe) => {
    setRecipe(r);
    setCard(cardOf(r));
    setCodesText(r.codes.map((c) => c.text).join(' '));
  };

  return (
    <div className={styles.wrap}>
      <Body1 className={styles.muted}>
        Built for the <b>Chat Gem</b>: paste what it said (or any set of numbers), pick a way of reading them and the
        text to read them against, then Run. Any setting can <b>Try all</b> its choices, and every reading is compared
        with the same search on shuffled codes (the <Term id="control">control</Term>).
      </Body1>

      <section className={styles.recipe} aria-label="The recipe" data-help="cipher-recipe">
        <Body1>{sentence(recipe)}</Body1>
        <div className={styles.row}>
          {recipe.codes.length === 0 ? (
            <Caption1 className={styles.muted}>Add some codes to size the run.</Caption1>
          ) : estimate.isFetching ? (
            <Spinner size="tiny" label="Counting the versions…" />
          ) : est ? (
            <Body1 aria-label="Run size">
              <b>{formatCount(est.versions)}</b> version{est.versions === 1 ? '' : 's'}
              {usesText(recipe.method) && ` over ${formatCount(est.texts)} texts`} · {formatDuration(est.ms)}
              {est.tooBig && ' · too many: narrow a setting'}
            </Body1>
          ) : estimate.error ? (
            <ErrorNote error={estimate.error} />
          ) : null}
          <span className={styles.grow} />
          <Menu>
            <MenuTrigger disableButtonEnhancement>
              <Button size="small" appearance="subtle">
                Presets
              </Button>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem onClick={() => setRecipe(singleChoices(recipe))}>Single choices (one of each)</MenuItem>
                <MenuItem onClick={() => setRecipe(tryAllOnEverything(recipe))}>Try all on everything</MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
          <Menu>
            <MenuTrigger disableButtonEnhancement>
              <Button size="small" appearance="subtle">
                Recipes
              </Button>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem icon={<SaveRegular />} onClick={() => setSaveOpen(true)}>
                  Save this recipe…
                </MenuItem>
                {myRecipes.length > 0 && (
                  <>
                    <MenuDivider />
                    <MenuGroupHeader>Load</MenuGroupHeader>
                    {myRecipes.map((s) => (
                      <MenuItem key={s.id} onClick={() => loadRecipe(s.recipe)}>
                        {s.name}
                      </MenuItem>
                    ))}
                    <MenuDivider />
                    <Menu>
                      <MenuTrigger disableButtonEnhancement>
                        <MenuItem icon={<DeleteRegular />}>Delete</MenuItem>
                      </MenuTrigger>
                      <MenuPopover>
                        <MenuList>
                          {myRecipes.map((s) => (
                            <MenuItem
                              key={s.id}
                              onClick={() => void cipherRemoveRecipe(s.id).then(() => client.invalidateQueries({ queryKey: ['cipherRecipes'] }))}
                            >
                              {s.name}
                            </MenuItem>
                          ))}
                        </MenuList>
                      </MenuPopover>
                    </Menu>
                  </>
                )}
              </MenuList>
            </MenuPopover>
          </Menu>
          {!running ? (
            <Button appearance="primary" icon={<PlayRegular />} disabled={recipe.codes.length === 0 || est?.tooBig} onClick={() => run.mutate()}>
              Run
            </Button>
          ) : (
            <>
              <Button
                icon={paused ? <PlayRegular /> : <PauseRegular />}
                onClick={() => {
                  void cipherPause(!paused);
                  setPaused(!paused);
                }}
              >
                {paused ? 'Resume' : 'Pause'}
              </Button>
              <Button icon={<StopRegular />} onClick={() => void cipherCancel()}>
                Cancel
              </Button>
            </>
          )}
        </div>
        {running && (
          <>
            <ProgressBar value={progress && progress.total ? progress.done / progress.total : undefined} />
            <Caption1 className={styles.muted}>
              {progress ? `${formatCount(progress.done)} of ${formatCount(progress.total)} versions` : 'Reading the texts…'}
              {paused && ' · paused'}
            </Caption1>
          </>
        )}
        {run.error && <ErrorNote error={run.error} />}
        {note && <Caption1 className={styles.muted}>{note}</Caption1>}
      </section>

      <Accordion multiple collapsible openItems={open} onToggle={(_, d) => setOpen(d.openItems as string[])}>
        <AccordionItem value="codes" className={styles.section}>
          <AccordionHeader expandIconPosition="end">{header(1, 'The codes', codesSummary)}</AccordionHeader>
          <AccordionPanel className={styles.panel}>
            <div data-help="cipher-codes" className={styles.panelBody}>
              <Textarea
                className={styles.textArea}
                aria-label="Codes"
                placeholder="Numbers like 12-3-4 7-1-2 … or 1203 0704 …"
                value={codesText}
                resize="vertical"
                onChange={(_, d) => setCodes(d.value)}
              />
              <div className={styles.row}>
                <Button size="small" icon={<ChatRegular />} onClick={() => setChatOpen(true)}>
                  Import Chat Gem lines…
                </Button>
                <Button size="small" icon={<PinRegular />} disabled={!pins.data?.length} onClick={() => setPinOpen(true)}>
                  From a pin layer…
                </Button>
              </div>
              <Choice sentence="Split each code" options={SPLITS} value={recipe.split} onChange={(split) => update({ split })} />
              <div className={styles.row}>
                <span>or in fixed widths</span>
                <Input
                  size="small"
                  aria-label="Widths"
                  placeholder="2,1,2"
                  value={recipe.split[0]?.kind === 'widths' ? recipe.split[0].widths.join(',') : ''}
                  onChange={(_, d) => {
                    const widths = d.value.split(/[,\s]+/).map(Number).filter((n) => n > 0);
                    update({ split: widths.length ? [{ kind: 'widths', widths }] : [{ kind: 'asWritten' }] });
                  }}
                />
              </div>
              <Caption1 className={styles.muted}>
                {recipe.codes.length === 0
                  ? 'No codes yet.'
                  : `${recipe.codes.length} codes, up to ${parts} part${parts === 1 ? '' : 's'} each: ${recipe.codes
                      .slice(0, 4)
                      .map((c) => splitCode(c.text, recipe.split[0] ?? { kind: 'asWritten' }).join(' · '))
                      .join('  |  ')}${recipe.codes.length > 4 ? ' …' : ''}`}
                {recipe.codes.some((c) => c.place) && ` · ${recipe.codes.filter((c) => c.place).length} with a place`}
              </Caption1>
              {recipe.codes.length > 0 && recipe.codes.length < 8 && (
                <Caption1 className={styles.muted}>
                  Few codes: short readings often look like words by chance, so trust only readings that beat the control.
                </Caption1>
              )}
            </div>
          </AccordionPanel>
        </AccordionItem>

        <AccordionItem value="method" className={styles.section}>
          <AccordionHeader expandIconPosition="end">{header(2, 'How to read them', methodSummary)}</AccordionHeader>
          <AccordionPanel className={styles.panel}>
            <div data-help="cipher-method" className={styles.panelBody}>
              <div className={styles.cards}>
                {METHOD_CARDS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={mergeClasses(styles.card, card === m.id && styles.cardOn)}
                    aria-pressed={card === m.id}
                    onClick={() => pickCard(m.id)}
                  >
                    <b>{m.title}</b>
                    <Caption1 className={styles.muted}>{m.hint}</Caption1>
                  </button>
                ))}
                {myMethods.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={styles.card}
                    onClick={() => {
                      setCard('custom');
                      update({ steps: m.recipe.steps, method: m.recipe.method });
                    }}
                  >
                    <b>{m.name}</b>
                    <Caption1 className={styles.muted}>Your method: {m.recipe.steps.length} steps, then {m.recipe.method.kind}</Caption1>
                  </button>
                ))}
              </div>
              {card === 'reorder' && recipe.steps[0] && (
                <>
                  <StepsEditor steps={recipe.steps.slice(0, 1)} onChange={(steps) => update({ steps: steps.length ? steps : recipe.steps })} />
                  {thenMethod}
                </>
              )}
              {card === 'custom' && (
                <>
                  <StepsEditor steps={recipe.steps} onChange={(steps) => update({ steps })} />
                  {thenMethod}
                  <div className={styles.row}>
                    <Input size="small" aria-label="Method name" placeholder="Name for this method" value={recipeName} onChange={(_, d) => setRecipeName(d.value)} />
                    <Button size="small" disabled={!recipeName.trim()} onClick={() => saveRecipe(true)}>
                      Save as a method
                    </Button>
                  </div>
                </>
              )}
              <MethodFields
                method={recipe.method}
                onChange={(method: Method) => update({ method })}
                parts={parts}
                groups={(groups.data ?? []).map((x) => x.group).sort()}
              />
            </div>
          </AccordionPanel>
        </AccordionItem>

        <AccordionItem value="text" className={styles.section}>
          <AccordionHeader expandIconPosition="end">{header(3, 'The text to read', textSummary)}</AccordionHeader>
          <AccordionPanel className={styles.panel}>
            <div data-help="cipher-text" className={styles.panelBody}>
              {!usesText(recipe.method) && (
                <Caption1 className={styles.muted}>This method doesn't read a text; the words of the text below help judge "reads like English".</Caption1>
              )}
              <Checkbox
                label="Game text from this build"
                checked={g !== null}
                onChange={(_, d) => update({ text: { ...recipe.text, game: d.checked ? { kinds: [], newSince: null, name: null, file: null } : null } })}
              />
              {g && (
                <>
                  <div className={styles.row}>
                    {TEXT_KINDS.map((k) => (
                      <Checkbox
                        key={k.value}
                        label={k.label}
                        checked={g.kinds.includes(k.value)}
                        onChange={(_, d) => setGame({ kinds: d.checked ? [...g.kinds, k.value] : g.kinds.filter((x) => x !== k.value) })}
                      />
                    ))}
                    <Caption1 className={styles.muted}>{g.kinds.length === 0 ? '(none ticked = all of them)' : ''}</Caption1>
                  </div>
                  <details className={styles.more}>
                    <summary>Narrow the game text{g.newSince || g.name || g.file ? ' (narrowed)' : ''}</summary>
                    <div className={styles.row}>
                      <span>Only text new since</span>
                      <Select size="small" aria-label="New since" value={g.newSince ?? ''} onChange={(_, d) => setGame({ newSince: d.value || null })}>
                        <option value="">any build (all text)</option>
                        {others.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.label}
                          </option>
                        ))}
                      </Select>
                      <span>names containing</span>
                      <Input size="small" aria-label="Names containing" placeholder="e.g. S07 or Lore" value={g.name ?? ''} onChange={(_, d) => setGame({ name: d.value || null })} />
                      <span>or only the list or file</span>
                      <Input size="small" aria-label="Only the list or file" placeholder="List or file name" value={g.file ?? ''} onChange={(_, d) => setGame({ file: d.value || null })} />
                    </div>
                    <Caption1 className={styles.muted}>English only: the exports hold one language.</Caption1>
                  </details>
                </>
              )}
              {recipe.text.pasted.map((p, i) => (
                <div key={i} className={styles.row}>
                  <DocumentRegular />
                  <span>{p.name}</span>
                  <Caption1 className={styles.muted}>{formatCount(p.text.length)} characters</Caption1>
                  <Button size="small" appearance="subtle" onClick={() => update({ text: { ...recipe.text, pasted: recipe.text.pasted.filter((_, j) => j !== i) } })}>
                    Remove
                  </Button>
                </div>
              ))}
              <div className={styles.row}>
                <Button size="small" onClick={() => setTextOpen(true)}>
                  Add your own text…
                </Button>
              </div>
            </div>
          </AccordionPanel>
        </AccordionItem>

        <AccordionItem value="judge" className={styles.section}>
          <AccordionHeader expandIconPosition="end">{header(4, 'How to judge a reading', judgeSummary)}</AccordionHeader>
          <AccordionPanel className={styles.panel}>
            <div data-help="cipher-judge" className={styles.panelBody}>
              <Checkbox label="Reads like English" checked={recipe.judge.english} onChange={(_, d) => update({ judge: { ...recipe.judge, english: d.checked === true } })} />
              <Checkbox
                label="Contains names from this build (places, people, items)"
                checked={recipe.judge.names}
                onChange={(_, d) => update({ judge: { ...recipe.judge, names: d.checked === true } })}
              />
              <Checkbox
                label="The same code gives the same piece every time"
                checked={recipe.judge.consistent}
                onChange={(_, d) => update({ judge: { ...recipe.judge, consistent: d.checked === true } })}
              />
              <div className={styles.row}>
                <span>Beats the same search on</span>
                <SpinButton
                  size="small"
                  aria-label="Shuffled copies"
                  min={0}
                  max={10}
                  value={recipe.judge.controls}
                  onChange={(_, d) => update({ judge: { ...recipe.judge, controls: Math.max(0, Math.min(10, Number(d.value ?? d.displayValue) || 0)) } })}
                />
                <span>shuffled copies of the codes (0 = no control)</span>
              </div>
            </div>
          </AccordionPanel>
        </AccordionItem>
      </Accordion>

      {outcome && <Results outcome={outcome} />}
      <PastRuns onLoad={loadRecipe} />

      <ChatGemDialog
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        onUse={(found, add) => {
          const next = add ? [...recipe.codes, ...found.codes] : found.codes;
          setCodesText(next.map((c) => c.text).join(' '));
          // the gem's codes are one run of digits (BBCCDD), so the default split at marks would keep each whole
          const atMarks = recipe.split.length === 1 && recipe.split[0].kind === 'asWritten';
          update({ codes: next, ...(found.codeLines && atMarks ? { split: [{ kind: 'pairs' as const }] } : {}) });
          setChatOpen(false);
        }}
        onError={(e) => setNote(e)}
      />
      <Dialog open={pinOpen} onOpenChange={(_, d) => setPinOpen(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Codes from a pin layer</DialogTitle>
            <DialogContent className={styles.panelBody}>
              <Body1>Each pin's value in the column you pick becomes a code, and keeps the pin's place on the map.</Body1>
              <div className={styles.row}>
                <Select aria-label="Pin layer" value={pinLayer} onChange={(_, d) => setPinLayer(d.value)}>
                  <option value="">Pick a layer…</option>
                  {pins.data?.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.pins.length})
                    </option>
                  ))}
                </Select>
                {layer && (
                  <Select aria-label="Column" value={String(pinColumn)} onChange={(_, d) => setPinColumn(Number(d.value))}>
                    {layer.columns.map((c, i) => (
                      <option key={i} value={i}>
                        {c}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setPinOpen(false)}>Cancel</Button>
              <Button
                appearance="primary"
                disabled={!layer}
                onClick={() => {
                  takePins();
                  setPinOpen(false);
                }}
              >
                Use this column
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
      <Dialog open={textOpen} onOpenChange={(_, d) => setTextOpen(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Add your own text</DialogTitle>
            <DialogContent className={styles.panelBody}>
              <Body1>Paste a text or pick a file. A line of --- starts a new page.</Body1>
              <Input aria-label="Pasted text name" placeholder="Name (optional)" value={pasteName} onChange={(_, d) => setPasteName(d.value)} />
              <Textarea aria-label="Paste a text" className={styles.bigText} value={pasteText} resize="vertical" onChange={(_, d) => setPasteText(d.value)} />
            </DialogContent>
            <DialogActions>
              <Button
                onClick={() =>
                  void openUserFile('text')
                    .then((f) => {
                      if (!f) return;
                      update({ text: { ...recipe.text, pasted: [...recipe.text.pasted, { name: f.name, text: f.text }] } });
                      setTextOpen(false);
                    })
                    .catch((e) => setNote(String(e)))
                }
              >
                Pick a file…
              </Button>
              <Button onClick={() => setTextOpen(false)}>Cancel</Button>
              <Button
                appearance="primary"
                disabled={!pasteText.trim()}
                onClick={() => {
                  update({
                    text: { ...recipe.text, pasted: [...recipe.text.pasted, { name: pasteName.trim() || `Pasted text ${recipe.text.pasted.length + 1}`, text: pasteText }] },
                  });
                  setPasteText('');
                  setPasteName('');
                  setTextOpen(false);
                }}
              >
                Add
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
      <Dialog open={saveOpen} onOpenChange={(_, d) => setSaveOpen(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Save this recipe</DialogTitle>
            <DialogContent className={styles.panelBody}>
              <Body1>Keeps the codes and every setting under a name, in the app data folder.</Body1>
              <Input aria-label="Recipe name" placeholder="Recipe name" value={recipeName} onChange={(_, d) => setRecipeName(d.value)} />
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setSaveOpen(false)}>Cancel</Button>
              <Button appearance="primary" disabled={!recipeName.trim()} onClick={() => saveRecipe(false)}>
                Save recipe
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}

/** Paste what the Chat Gem said (or open a saved chat log): the codes are taken out of the lines and shown first. */
function ChatGemDialog({
  open,
  onClose,
  onUse,
  onError,
}: {
  open: boolean;
  onClose: () => void;
  onUse: (found: ChatImport, add: boolean) => void;
  onError: (e: string) => void;
}) {
  const styles = useStyles();
  const [text, setText] = useState('');
  const [options, setOptions] = useState<ChatOptions>(CHAT_DEFAULTS);
  const found = useMemo(() => chatCodes(text, options), [text, options]);
  const set = (patch: Partial<ChatOptions>) => setOptions((o) => ({ ...o, ...patch }));
  const label = found.labels.length ? found.labels.join(', ') : 'the number before the colon';
  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Import Chat Gem lines</DialogTitle>
          <DialogContent className={styles.panelBody}>
            <Body1>
              Paste the chat lines as they are, or open a saved text file. The gem prints its codes as a number, a colon and
              a run of digits; those are taken, each once. The time, tags in brackets and speaker names are dropped, and the
              gem&apos;s Activated, Deactivated and Moo lines are skipped.
            </Body1>
            <Textarea
              aria-label="Chat lines"
              className={styles.bigText}
              placeholder={'1:26 PM Chat Gem Activated\n1:26 PM 99: 123456\n1:27 PM 512384096'}
              value={text}
              resize="vertical"
              onChange={(_, d) => setText(d.value)}
            />
            <div className={styles.row}>
              <Checkbox label="Each code once" checked={options.once} onChange={(_, d) => set({ once: !!d.checked })} />
              <Checkbox label={`Keep ${label} as the first part`} checked={options.label} onChange={(_, d) => set({ label: !!d.checked })} />
            </div>
            <div className={styles.row}>
              <Checkbox label="Also take the nine-digit numbers" checked={options.numbers} onChange={(_, d) => set({ numbers: !!d.checked })} />
              <Checkbox label="Also take numbers from other lines" checked={options.other} onChange={(_, d) => set({ other: !!d.checked })} />
            </div>
            <Caption1 className={styles.muted} aria-label="Codes found">
              {chatSummary(found, options)}
            </Caption1>
            {found.codeLines > 0 && (
              <Caption1 className={styles.muted}>
                Codes like these are one run of digits, so the bench splits them into pairs (12 34 56) unless you chose another
                split.
              </Caption1>
            )}
          </DialogContent>
          <DialogActions>
            <Button
              onClick={() =>
                void openUserFile('text')
                  .then((f) => f && setText(f.text))
                  .catch((e) => onError(String(e)))
              }
            >
              Open a file…
            </Button>
            <Button disabled={!found.codes.length} onClick={() => onUse(found, true)}>
              Add to the codes
            </Button>
            <Button appearance="primary" disabled={!found.codes.length} onClick={() => onUse(found, false)}>
              Use these codes
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
