// Texture captures: record every texture's content key from an install (plus small copies of the watched ones),
// then compare two captures to see which textures changed and where.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Field,
  Input,
  Link,
  makeStyles,
  mergeClasses,
  ProgressBar,
  Select,
  Slider,
  Spinner,
  Subtitle2,
  Switch,
  Tab,
  TabList,
  Toast,
  ToastBody,
  ToastTitle,
  tokens,
  useToastController,
} from '@fluentui/react-components';
import { DeleteRegular } from '@fluentui/react-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { onIndexEvent } from '../api';
import { useBuilds } from '../builds';
import { formatBytes, formatCount } from '../format';
import { mapInstalls, type LoadedTexture } from '../map/api';
import { APP_TOASTER } from '../shell/toast';
import {
  onCaptureEvent,
  texcapCompare,
  texcapImage,
  texcapList,
  texcapRegions,
  texcapRemove,
  texcapSetWatch,
  texcapTake,
  texcapCancel,
  texcapWatch,
  type CaptureEvent,
  type CaptureInfo,
  type CaptureStatus,
  type Regions,
} from './api';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '14px', minHeight: 0, overflow: 'auto', paddingRight: '4px' },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    padding: '10px 12px',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: '8px' },
  muted: { color: tokens.colorNeutralForeground3 },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: tokens.fontSizeBase200 },
  cell: { padding: '3px 6px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, textAlign: 'left', verticalAlign: 'middle' },
  pick: { cursor: 'pointer', ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover } },
  on: { backgroundColor: tokens.colorSubtleBackgroundSelected },
  mono: { fontFamily: tokens.fontFamilyMonospace },
  stage: { position: 'relative', alignSelf: 'flex-start', lineHeight: 0, backgroundColor: '#222' },
  layer: { position: 'absolute', inset: 0 },
  canvas: { display: 'block', imageRendering: 'pixelated' },
  pair: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
});

const STATUS_TEXT: Record<CaptureStatus, string> = {
  changed: 'Changed',
  recoded: 'Maybe re-compressed',
  added: 'Added',
  removed: 'Removed',
  same: 'Same',
};
const STATUS_COLOUR: Record<CaptureStatus, 'warning' | 'informative' | 'success' | 'danger' | 'subtle'> = {
  changed: 'warning',
  recoded: 'subtle',
  added: 'success',
  removed: 'danger',
  same: 'subtle',
};

const OFFER_KEY = 'hc.offerTextureCapture';
export const offerCaptures = () => localStorage.getItem(OFFER_KEY) !== 'off';

function when(unix: number): string {
  return new Date(unix * 1000).toLocaleString();
}

/** Draws RGBA pixels at `scale`. */
function Pixels({ texture, scale, label }: { texture: LoadedTexture; scale: number; label: string }) {
  const styles = useStyles();
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !texture.rgba) return;
    c.width = texture.width;
    c.height = texture.height;
    const data = new Uint8ClampedArray(texture.rgba.length);
    data.set(texture.rgba);
    c.getContext('2d')?.putImageData(new ImageData(data, texture.width, texture.height), 0, 0);
  }, [texture]);
  return (
    <canvas
      ref={ref}
      className={styles.canvas}
      style={{ width: texture.width * scale, height: texture.height * scale }}
      aria-label={label}
    />
  );
}

function Outlines({ regions, scale }: { regions: Regions; scale: number }) {
  return (
    <svg
      width={regions.width * scale}
      height={regions.height * scale}
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
      aria-label="Changed regions"
    >
      {regions.boxes.map((b, i) => (
        <rect
          key={i}
          x={b[0] * scale}
          y={b[1] * scale}
          width={(b[2] - b[0]) * scale}
          height={(b[3] - b[1]) * scale}
          fill="rgba(255, 80, 80, 0.12)"
          stroke="#ff5050"
          strokeWidth={2}
        />
      ))}
    </svg>
  );
}

type DiffMode = 'swipe' | 'blink' | 'side';

/** The older and newer kept copies with the changed regions outlined: swipe, blink or side by side. */
export function DiffViewer({ a, b, sno, name }: { a: CaptureInfo; b: CaptureInfo; sno: number; name: string }) {
  const styles = useStyles();
  const [mode, setMode] = useState<DiffMode>('swipe');
  const [split, setSplit] = useState(50);
  const [blinkB, setBlinkB] = useState(true);
  const [outlines, setOutlines] = useState(true);
  const q = useQuery({
    queryKey: ['texcapDiff', a.id, b.id, sno],
    queryFn: async () => {
      const [ia, ib, r] = await Promise.all([texcapImage(a.id, sno), texcapImage(b.id, sno), texcapRegions(a.id, b.id, sno)]);
      return { ia, ib, r };
    },
  });
  useEffect(() => {
    if (mode !== 'blink') return;
    const t = setInterval(() => setBlinkB((v) => !v), 700);
    return () => clearInterval(t);
  }, [mode]);
  if (q.isLoading) return <Spinner size="small" label="Reading the kept copies…" />;
  if (q.error) return <Body1>{String(q.error)}</Body1>;
  const d = q.data;
  if (!d || !d.ia.rgba || !d.ib.rgba) return <Body1 className={styles.muted}>One of the captures kept no copy of this texture.</Body1>;
  const scale = Math.max(1, Math.floor(512 / Math.max(d.ib.width, d.ib.height)));
  const r = d.r;
  return (
    <section className={styles.section} aria-label="Texture changes">
      <Subtitle2>{name}</Subtitle2>
      <Caption1>
        {r
          ? r.note ??
            (r.boxes.length === 0
              ? 'The kept copies look the same (the change is too small to see at this size, or in a mip that wasn’t kept).'
              : `${(r.changed * 100).toFixed(1)} % of pixels changed, in ${r.boxes.length} ${r.boxes.length === 1 ? 'region' : 'regions'}.`)
          : 'No regions to show.'}
      </Caption1>
      <div className={styles.row}>
        <TabList size="small" selectedValue={mode} onTabSelect={(_, v) => setMode(v.value as DiffMode)} aria-label="How to compare">
          <Tab value="swipe">Swipe</Tab>
          <Tab value="blink">Blink</Tab>
          <Tab value="side">Side by side</Tab>
        </TabList>
        <Switch label="Outline changes" checked={outlines} onChange={(_, v) => setOutlines(v.checked)} />
      </div>
      {mode === 'side' ? (
        <div className={styles.pair}>
          <div>
            <Caption1 block>{a.label}</Caption1>
            <div className={styles.stage}>
              <Pixels texture={d.ia} scale={scale} label={`${name} in ${a.label}`} />
            </div>
          </div>
          <div>
            <Caption1 block>{b.label}</Caption1>
            <div className={styles.stage}>
              <Pixels texture={d.ib} scale={scale} label={`${name} in ${b.label}`} />
              {outlines && r && <Outlines regions={r} scale={scale} />}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className={styles.stage}>
            <Pixels texture={d.ib} scale={scale} label={`${name} in ${b.label}`} />
            <div
              className={styles.layer}
              style={
                mode === 'swipe'
                  ? { clipPath: `inset(0 ${100 - split}% 0 0)` }
                  : { visibility: blinkB ? 'hidden' : 'visible' }
              }
            >
              <Pixels texture={d.ia} scale={scale} label={`${name} in ${a.label}`} />
            </div>
            {outlines && r && <Outlines regions={r} scale={scale} />}
          </div>
          {mode === 'swipe' ? (
            <Field label={`Left: ${a.label} · right: ${b.label}`} size="small">
              <Slider min={0} max={100} value={split} onChange={(_, v) => setSplit(v.value)} aria-label="Swipe" />
            </Field>
          ) : (
            <Caption1>Showing {blinkB ? b.label : a.label}</Caption1>
          )}
        </>
      )}
    </section>
  );
}

/** Takes captures and edits which textures keep a copy. */
function TakePanel({ buildId }: { buildId: string }) {
  const styles = useStyles();
  const client = useQueryClient();
  const { builds } = useBuilds();
  const buildLabel = builds.find((b) => b.id === buildId)?.label ?? buildId;
  const installs = useQuery({ queryKey: ['mapInstalls', buildId], queryFn: () => mapInstalls(buildId) });
  const install = installs.data?.current && !installs.data.current.install.error ? installs.data.current.install : null;
  const watch = useQuery({ queryKey: ['texcapWatch'], queryFn: texcapWatch });
  const [label, setLabel] = useState('');
  const [event, setEvent] = useState<CaptureEvent | null>(null);
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [patterns, setPatterns] = useState<string | null>(null);
  const [offer, setOffer] = useState(offerCaptures);
  useEffect(() => {
    let off: (() => void) | undefined;
    let alive = true;
    void onCaptureEvent((e) => setEvent(e)).then((u) => (alive ? (off = u) : u()));
    return () => {
      alive = false;
      off?.();
    };
  }, []);
  const take = async () => {
    setRunning(true);
    setNote(null);
    setEvent(null);
    try {
      const info = await texcapTake(buildId, label.trim() || undefined);
      setNote(`Saved “${info.label}”: ${formatCount(info.textures)} textures, ${formatCount(info.kept)} copies kept.`);
      await client.invalidateQueries({ queryKey: ['texcapList'] });
    } catch (e) {
      setNote(String(e));
    } finally {
      setRunning(false);
    }
  };
  const w = watch.data;
  const savePatterns = async () => {
    if (!w || patterns === null) return;
    try {
      await texcapSetWatch({ ...w, patterns: patterns.split(',').map((p) => p.trim()).filter(Boolean) });
      setPatterns(null);
      await client.invalidateQueries({ queryKey: ['texcapWatch'] });
    } catch (e) {
      setNote(String(e));
    }
  };
  const stage =
    event?.stage === 'copies'
      ? `Keeping copies ${formatCount(event.done)} of ${formatCount(event.total)}`
      : event?.stage === 'keys'
        ? 'Reading every texture’s content key'
        : 'Opening the install';
  return (
    <section className={styles.section} aria-label="Take a capture" data-help="texture-capture-take">
      <Subtitle2>Take a capture</Subtitle2>
      <Body1>
        Records the content key of every texture in the install set for <b>{buildLabel}</b>
        {install ? ` (${install.version ?? 'unknown version'}, ${install.path})` : ''}, with a small copy of the watched
        ones. Nothing is decoded except those copies.
      </Body1>
      {!install && !installs.isLoading && (
        <Caption1 className={styles.muted}>This build has no Diablo IV install set: choose one in Settings → Map.</Caption1>
      )}
      <div className={styles.row}>
        <Field label="Label" size="small">
          <Input size="small" value={label} placeholder={buildLabel} onChange={(_, d) => setLabel(d.value)} />
        </Field>
        <Button appearance="primary" disabled={!install || running} onClick={() => void take()}>
          Take a capture
        </Button>
        {running && (
          <Button onClick={() => void texcapCancel()}>
            Cancel
          </Button>
        )}
      </div>
      {running && (
        <Field validationMessage={stage} validationState="none">
          <ProgressBar value={event && event.total > 0 ? event.done / event.total : undefined} />
        </Field>
      )}
      {note && <Caption1>{note}</Caption1>}
      {w && (
        <div className={styles.row}>
          <Field label="Keep copies of textures named (comma-separated, * for any text)" size="small" style={{ minWidth: '320px' }}>
            <Input
              size="small"
              value={patterns ?? w.patterns.join(', ')}
              onChange={(_, d) => setPatterns(d.value)}
              onBlur={() => void savePatterns()}
            />
          </Field>
          <Field label="Copy size" size="small">
            <Select
              size="small"
              value={String(w.maxSide)}
              onChange={(_, d) =>
                void texcapSetWatch({ ...w, maxSide: Number(d.value) }).then(() =>
                  client.invalidateQueries({ queryKey: ['texcapWatch'] }),
                )
              }
            >
              {[128, 256, 512].map((n) => (
                <option key={n} value={n}>
                  {n} px
                </option>
              ))}
            </Select>
          </Field>
          <Switch
            label="Offer a capture after a build is indexed"
            checked={offer}
            onChange={(_, d) => {
              localStorage.setItem(OFFER_KEY, d.checked ? 'on' : 'off');
              setOffer(d.checked);
            }}
          />
        </div>
      )}
      {w && w.extra.length > 0 && (
        <Caption1>
          Plus {w.extra.length} textures you added from the viewer.{' '}
          <Link onClick={() => void texcapSetWatch({ ...w, extra: [] }).then(() => client.invalidateQueries({ queryKey: ['texcapWatch'] }))}>
            Clear them
          </Link>
        </Caption1>
      )}
    </section>
  );
}

const PAGE = 200;

/** Captures and comparing two of them. */
export function CapturesView({ buildId }: { buildId: string }) {
  const styles = useStyles();
  const client = useQueryClient();
  const list = useQuery({ queryKey: ['texcapList'], queryFn: texcapList });
  const caps = useMemo(() => list.data ?? [], [list.data]);
  const [a, setA] = useState<string>('');
  const [b, setB] = useState<string>('');
  const older = a || caps[caps.length - 2]?.id || '';
  const newer = b || caps[caps.length - 1]?.id || '';
  const [status, setStatus] = useState<CaptureStatus | ''>('');
  const [name, setName] = useState('');
  const [keptOnly, setKeptOnly] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [picked, setPicked] = useState<number | null>(null);
  const ready = older !== '' && newer !== '' && older !== newer;
  const diff = useQuery({
    queryKey: ['texcapCompare', older, newer, status, name, keptOnly, limit],
    queryFn: () => texcapCompare(older, newer, { status: status || null, name, keptOnly }, 0, limit),
    enabled: ready,
    placeholderData: (prev) => prev,
  });
  const d = diff.data;
  const pickedRow = d?.rows.find((r) => r.sno === picked);
  const remove = async (id: string) => {
    await texcapRemove(id);
    await client.invalidateQueries({ queryKey: ['texcapList'] });
  };
  const capOptions = caps.map((c) => (
    <option key={c.id} value={c.id}>
      {c.label} · {c.version} · {when(c.created)}
    </option>
  ));
  return (
    <div className={styles.wrap}>
      <TakePanel buildId={buildId} />
      <section className={styles.section} aria-label="Your captures">
        <Subtitle2>Your captures</Subtitle2>
        {caps.length === 0 ? (
          <Caption1 className={styles.muted}>None yet. Take one now and another after the next patch to see what changed.</Caption1>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th className={styles.cell}>Label</th>
                <th className={styles.cell}>Install</th>
                <th className={styles.cell}>Names from</th>
                <th className={styles.cell}>Taken</th>
                <th className={styles.cell}>Textures</th>
                <th className={styles.cell}>Copies</th>
                <th className={styles.cell} />
              </tr>
            </thead>
            <tbody>
              {caps.map((c) => (
                <tr key={c.id}>
                  <td className={styles.cell}>{c.label}</td>
                  <td className={styles.cell}>{c.version}</td>
                  <td className={styles.cell}>{c.buildLabel}</td>
                  <td className={styles.cell}>{when(c.created)}</td>
                  <td className={styles.cell}>
                    {formatCount(c.textures)}
                    {c.contentKeyed < c.textures && ` (${formatCount(c.textures - c.contentKeyed)} by encoding key)`}
                  </td>
                  <td className={styles.cell}>
                    {formatCount(c.kept)} · {formatBytes(c.keptBytes)}
                    {c.keptFailed > 0 && ` · ${formatCount(c.keptFailed)} failed`}
                  </td>
                  <td className={styles.cell}>
                    <Button size="small" appearance="subtle" icon={<DeleteRegular />} aria-label={`Delete ${c.label}`} onClick={() => void remove(c.id)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {caps.length >= 2 && (
        <section className={styles.section} aria-label="Compare captures" data-help="texture-capture-compare">
          <Subtitle2>Compare two captures</Subtitle2>
          <div className={styles.row}>
            <Field label="Older" size="small">
              <Select size="small" value={older} onChange={(_, v) => (setA(v.value), setPicked(null))}>
                {capOptions}
              </Select>
            </Field>
            <Field label="Newer" size="small">
              <Select size="small" value={newer} onChange={(_, v) => (setB(v.value), setPicked(null))}>
                {capOptions}
              </Select>
            </Field>
          </div>
          {!ready && <Caption1 className={styles.muted}>Pick two different captures.</Caption1>}
          {d && (
            <>
              <Body1>
                {d.counts.changed + d.counts.recoded + d.counts.added + d.counts.removed === 0
                  ? `No change: all ${formatCount(d.counts.same)} textures have the same content.`
                  : `${formatCount(d.counts.changed)} changed · ${formatCount(d.counts.added)} added · ${formatCount(d.counts.removed)} removed · ${formatCount(d.counts.same)} the same`}
                {d.counts.recoded > 0 && ` · ${formatCount(d.counts.recoded)} maybe re-compressed (no content key to tell)`}
                {d.keptChanged > 0 && ` · ${formatCount(d.keptChanged)} changed with copies to compare`}
              </Body1>
              <div className={styles.row}>
                <Field label="Show" size="small">
                  <Select size="small" value={status} onChange={(_, v) => setStatus(v.value as CaptureStatus | '')}>
                    <option value="">Every difference</option>
                    <option value="changed">Changed</option>
                    <option value="added">Added</option>
                    <option value="removed">Removed</option>
                    <option value="recoded">Maybe re-compressed</option>
                    <option value="same">The same</option>
                  </Select>
                </Field>
                <Field label="Name contains" size="small">
                  <Input size="small" value={name} onChange={(_, v) => setName(v.value)} />
                </Field>
                <Switch label="Only with kept copies" checked={keptOnly} onChange={(_, v) => setKeptOnly(v.checked)} />
              </div>
              {pickedRow && (
                <DiffViewer a={d.a} b={d.b} sno={pickedRow.sno} name={pickedRow.name} />
              )}
              {d.total > 0 && (
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th className={styles.cell}>Texture</th>
                      <th className={styles.cell}>What</th>
                      <th className={styles.cell}>Mips</th>
                      <th className={styles.cell}>Copies</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.rows.map((r) => (
                      <tr
                        key={r.sno}
                        className={mergeClasses(r.kept && styles.pick, r.sno === picked && styles.on)}
                        onClick={() => r.kept && setPicked(r.sno === picked ? null : r.sno)}
                      >
                        <td className={mergeClasses(styles.cell, styles.mono)}>{r.name || r.sno}</td>
                        <td className={styles.cell}>
                          <Badge appearance="tint" color={STATUS_COLOUR[r.status]}>
                            {STATUS_TEXT[r.status]}
                          </Badge>
                        </td>
                        <td className={styles.cell}>
                          {r.parts === 'both' ? 'all' : r.parts === 'payload' ? 'large' : r.parts === 'paylow' ? 'small' : ''}
                        </td>
                        <td className={styles.cell}>{r.kept ? 'click to compare' : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {d.rows.length < d.total && (
                <Button size="small" onClick={() => setLimit((n) => n + PAGE)}>
                  Show more ({formatCount(d.total - d.rows.length)} left)
                </Button>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

/** Mounted once in the Shell: after a build finishes indexing, offers a texture capture of its install. */
export function CaptureOffer() {
  const { dispatchToast } = useToastController(APP_TOASTER);
  const navigate = useNavigate();
  const client = useQueryClient();
  useEffect(() => {
    let off: (() => void) | undefined;
    let alive = true;
    void onIndexEvent(async (e) => {
      if (e.kind !== 'finished' || !offerCaptures()) return;
      try {
        const inst = await mapInstalls(e.buildId);
        const install = inst.current && !inst.current.install.error ? inst.current.install : null;
        if (!install) return;
        const caps = await texcapList();
        if (caps.some((c) => c.buildId === e.buildId && c.version === install.version)) return;
        const take = () =>
          void texcapTake(e.buildId)
            .then((info) => {
              void client.invalidateQueries({ queryKey: ['texcapList'] });
              dispatchToast(
                <Toast>
                  <ToastTitle>Texture capture saved</ToastTitle>
                  <ToastBody>
                    {info.label}: {formatCount(info.textures)} textures
                  </ToastBody>
                </Toast>,
                { intent: 'success', timeout: 8_000 },
              );
            })
            .catch((err) =>
              dispatchToast(
                <Toast>
                  <ToastTitle>Texture capture failed</ToastTitle>
                  <ToastBody>{String(err)}</ToastBody>
                </Toast>,
                { intent: 'error', timeout: 12_000 },
              ),
            );
        dispatchToast(
          <Toast>
            <ToastTitle action={<Link onClick={take}>Capture</Link>}>Keep a texture capture?</ToastTitle>
            <ToastBody>
              Record this install’s textures ({install.version}) to compare with a later patch.{' '}
              <Link onClick={() => void navigate({ to: '/textures', search: { mode: 'captures' } })}>Captures</Link>
            </ToastBody>
          </Toast>,
          { intent: 'info', timeout: 20_000 },
        );
      } catch {
        // no offer when the install or captures can't be read
      }
    }).then((u) => (alive ? (off = u) : u()));
    return () => {
      alive = false;
      off?.();
    };
  }, [dispatchToast, navigate, client]);
  return null;
}

/** "Keep copies in captures" for one texture: adds it to (or takes it off) the watch list's extra textures. */
export function KeepInCaptures({ sno }: { sno: number }) {
  const client = useQueryClient();
  const watch = useQuery({ queryKey: ['texcapWatch'], queryFn: texcapWatch });
  const w = watch.data;
  if (!w) return null;
  const on = w.extra.includes(sno);
  return (
    <Switch
      label="Keep copies in captures"
      checked={on}
      data-help="texture-keep"
      onChange={(_, d) =>
        void texcapSetWatch({ ...w, extra: d.checked ? [...w.extra, sno] : w.extra.filter((x) => x !== sno) }).then(() =>
          client.invalidateQueries({ queryKey: ['texcapWatch'] }),
        )
      }
    />
  );
}
