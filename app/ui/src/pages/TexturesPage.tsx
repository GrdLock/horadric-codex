// Textures decoded from the game install: a searchable list of the build's Texture files, then one texture at a
// chosen mip with channel views, zoom and its atlas frames (the icons other files point at through image
// handles). Encrypted payloads are shown as such and never decrypted.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
  MessageBarTitle,
  Option,
  Slider,
  Spinner,
  Switch,
  Tab,
  TabList,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import {
  ArrowResetRegular,
  ArrowRotateClockwiseRegular,
  DarkThemeRegular,
  FlipHorizontalRegular,
  FlipVerticalRegular,
  OpenRegular,
  SearchRegular,
  TextEffectsRegular,
  ZoomInRegular,
  ZoomOutRegular,
} from '@fluentui/react-icons';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { isSearchable, useBuilds } from '../builds';
import { formatBytes, formatCount } from '../format';
import { mapInstalls } from '../map/api';
import {
  defaultLevel,
  frameRect,
  MAX_PIXELS,
  mipStored,
  textureImage,
  textureInfo,
  textureList,
  viewChannels,
  type ChannelView,
  type TextureInfo,
} from '../textures/api';
import { adjustPixels, isPlain, NO_ADJUST, type Adjust } from '../textures/glyphs';
import { useGlyphTools } from '../textures/GlyphTools';
import { FrameCrop, TextureView, type Zoom } from '../textures/TextureView';
import { AddToNotebook } from '../notebooks/AddToNotebook';
import { canvasPng, imageBlock } from '../notebooks/blocks';
import type { NewBlock } from '../notebooks/model';
import { PageHeader } from './PageHeader';
import { CapturesView, KeepInCaptures } from '../textures/Captures';

export interface TexturesSearch {
  build?: string;
  sno?: number;
  level?: number;
  frame?: number;
  q?: string;
  /** Only textures with atlas frames. */
  atlases?: boolean;
  /** The captures view instead of the viewer. */
  mode?: 'captures';
}

function int(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v !== '' ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

export function validateTexturesSearch(search: Record<string, unknown>): TexturesSearch {
  const out: TexturesSearch = {};
  if (typeof search.build === 'string' && search.build) out.build = search.build;
  if (typeof search.q === 'string' && search.q) out.q = search.q;
  for (const k of ['sno', 'level', 'frame'] as const) {
    const n = int(search[k]);
    if (n !== undefined) out[k] = n;
  }
  if (search.atlases === true || search.atlases === 'true') out.atlases = true;
  if (search.mode === 'captures') out.mode = 'captures';
  return out;
}

const PAGE = 200;
const CHANNELS: { value: ChannelView; label: string }[] = [
  { value: 'rgba', label: 'RGBA' },
  { value: 'rgb', label: 'RGB' },
  { value: 'r', label: 'R' },
  { value: 'g', label: 'G' },
  { value: 'b', label: 'B' },
  { value: 'a', label: 'A' },
];
const ZOOMS = [0.25, 0.5, 1, 2, 4, 8];

const useStyles = makeStyles({
  page: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: '12px' },
  muted: { color: tokens.colorNeutralForeground3 },
  layout: {
    display: 'grid',
    gridTemplateColumns: 'minmax(220px, 300px) minmax(0, 1fr) minmax(240px, 320px)',
    gap: '12px',
    flex: '1 1 auto',
    minHeight: 0,
  },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  listTools: { display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px 10px 6px' },
  list: { overflow: 'auto', flex: '1 1 auto', minHeight: 0, padding: '0 6px 8px' },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    width: '100%',
    padding: '4px 6px',
    border: 'none',
    borderRadius: tokens.borderRadiusMedium,
    background: 'none',
    font: 'inherit',
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground1,
    textAlign: 'left',
    cursor: 'pointer',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  rowOn: { backgroundColor: tokens.colorSubtleBackgroundSelected },
  ellipsis: { minWidth: 0, flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  viewer: { display: 'flex', flexDirection: 'column', gap: '8px', minHeight: 0, padding: '10px' },
  toolbar: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  mipPicker: { minWidth: '230px' },
  center: { display: 'flex', alignItems: 'center', justifyContent: 'center', flex: '1 1 auto', padding: '24px' },
  info: {
    overflow: 'auto',
    flex: '1 1 auto',
    minHeight: 0,
    padding: '10px 12px',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: '10px',
    '& > *': { flexShrink: 0, alignSelf: 'stretch' },
    '& > button': { alignSelf: 'flex-start' },
  },
  facts: { display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', gap: '2px 10px', alignItems: 'baseline' },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, wordBreak: 'break-all' },
  swatch: {
    display: 'inline-block',
    width: '14px',
    height: '14px',
    borderRadius: '3px',
    verticalAlign: 'middle',
    marginRight: '6px',
    border: `1px solid ${tokens.colorNeutralStroke1}`,
  },
  table: { borderCollapse: 'collapse', width: '100%', fontSize: tokens.fontSizeBase200 },
  td: { padding: '2px 4px', borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, whiteSpace: 'nowrap' },
  mipRow: { cursor: 'pointer', ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover } },
  mipOn: { fontWeight: tokens.fontWeightSemibold, color: tokens.colorBrandForeground1 },
  frames: { display: 'flex', flexDirection: 'column', gap: '2px' },
  frameRow: {
    display: 'grid',
    gridTemplateColumns: '40px minmax(0, 1fr) auto',
    gap: '6px',
    alignItems: 'center',
    padding: '2px 4px',
    border: 'none',
    borderRadius: tokens.borderRadiusMedium,
    background: 'none',
    font: 'inherit',
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground1,
    textAlign: 'left',
    cursor: 'pointer',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  crop: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '6px',
    padding: '10px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackground,
  },
  section: { fontWeight: tokens.fontWeightSemibold },
});

function rgbCss(c: [number, number, number, number] | [number, number, number]): string {
  const ch = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
  return `rgb(${ch(c[0])}, ${ch(c[1])}, ${ch(c[2])})`;
}

function TextureListPanel({
  build,
  query,
  atlases,
  selected,
  onQuery,
  onAtlases,
  onPick,
}: {
  build: string;
  query: string;
  atlases: boolean;
  selected: number | undefined;
  onQuery: (q: string) => void;
  onAtlases: (on: boolean) => void;
  onPick: (sno: number) => void;
}) {
  const styles = useStyles();
  const [text, setText] = useState(query);
  const onQueryRef = useRef(onQuery);
  onQueryRef.current = onQuery;
  useEffect(() => setText(query), [query]);
  useEffect(() => {
    if (text === query) return;
    const t = setTimeout(() => onQueryRef.current(text), 250);
    return () => clearTimeout(t);
  }, [text, query]);
  const list = useInfiniteQuery({
    queryKey: ['textureList', build, query, atlases],
    queryFn: ({ pageParam }) => textureList(build, query, atlases, pageParam, PAGE),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.offset + last.rows.length < last.total ? last.offset + last.rows.length : undefined),
  });
  const rows = list.data?.pages.flatMap((p) => p.rows) ?? [];
  const total = list.data?.pages[0]?.total ?? 0;
  return (
    <div className={styles.panel}>
      <div className={styles.listTools}>
        <Input
          contentBefore={<SearchRegular />}
          placeholder="Texture name or SNO"
          value={text}
          onChange={(_, d) => setText(d.value)}
          aria-label="Find a texture"
          data-help="textures-find"
        />
        <Switch label="Only atlases (icons, UI art)" checked={atlases} onChange={(_, d) => onAtlases(d.checked)} />
        <Caption1 className={styles.muted}>
          {list.isLoading ? 'Listing…' : `${formatCount(total)} texture${total === 1 ? '' : 's'}`}
        </Caption1>
      </div>
      <div className={styles.list} role="list" aria-label="Textures">
        {rows.map((r) => (
          <button
            key={r.sno}
            type="button"
            role="listitem"
            className={mergeClasses(styles.row, r.sno === selected && styles.rowOn)}
            onClick={() => onPick(r.sno)}
            title={`${r.name} (SNO ${r.sno})`}
          >
            <span className={styles.ellipsis}>{r.name}</span>
            {r.frames > 0 && (
              <Badge size="small" appearance="tint" color="informative">
                {formatCount(r.frames)}
              </Badge>
            )}
          </button>
        ))}
        {list.hasNextPage && (
          <Button size="small" appearance="subtle" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
            Show more
          </Button>
        )}
      </div>
    </div>
  );
}

function ProblemNotice({ kind, detail, info }: { kind: string; detail: string; info: TextureInfo }): ReactNode {
  if (kind === 'encrypted')
    return (
      <MessageBar intent="warning">
        <MessageBarBody>
          <MessageBarTitle>Encrypted</MessageBarTitle>
          This texture's pixels are encrypted in your install ({detail}). Horadric Codex never decrypts game data, so
          only the stored average colour is shown.
        </MessageBarBody>
      </MessageBar>
    );
  if (kind === 'unsupported')
    return (
      <MessageBar intent="info">
        <MessageBarBody>
          <MessageBarTitle>Format {info.format} isn't identified yet</MessageBarTitle>
          Only the stored average colour is shown.
        </MessageBarBody>
      </MessageBar>
    );
  if (kind === 'missing' || kind === 'notLocal')
    return (
      <MessageBar intent="info">
        <MessageBarBody>
          <MessageBarTitle>Not in your install</MessageBarTitle>
          {detail}. Pick another mip, or check that the install matches this build.
        </MessageBarBody>
      </MessageBar>
    );
  return (
    <MessageBar intent="error">
      <MessageBarBody>{detail}</MessageBarBody>
    </MessageBar>
  );
}

function Viewer({
  build,
  info,
  level,
  frame,
  hasInstall,
  onLevel,
  onFrame,
  onCanvas,
  onDecoded,
}: {
  build: string;
  info: TextureInfo;
  level: number;
  frame: number | null;
  hasInstall: boolean;
  onLevel: (level: number) => void;
  onFrame: (index: number | null) => void;
  onCanvas: (c: HTMLCanvasElement | null) => void;
  /** Called with a key that changes whenever the canvas is redrawn, and the decoded image's colour check. */
  onDecoded: (version: string, avgError: number | null) => void;
}) {
  const styles = useStyles();
  const navigate = useNavigate();
  const [channels, setChannels] = useState<ChannelView>('rgba');
  const [zoom, setZoom] = useState<Zoom>('fit');
  const [showFrames, setShowFrames] = useState(true);
  const [adjust, setAdjust] = useState<Adjust>(NO_ADJUST);
  const [symbols, setSymbols] = useState(false);
  const mip = info.mips.find((m) => m.level === level) ?? info.mips[0];
  const tooBig = mip ? mip.width * mip.height > MAX_PIXELS : false;
  const image = useQuery({
    queryKey: ['textureImage', build, info.sno, mip?.level ?? 0],
    queryFn: () => textureImage(build, info.sno, mip?.level ?? 0),
    enabled: hasInstall && Boolean(mip) && !tooBig && info.codec !== null,
    staleTime: Infinity,
    gcTime: 30_000,
  });
  const t = image.data;
  const plain = isPlain(adjust);
  // the texture as shown: channel view, then turned / flipped / inverted / contrast (the symbol tools read this)
  const shown = useMemo(() => {
    if (!t?.rgba || (plain && channels === 'rgba')) return t ?? null;
    const view = viewChannels(t.rgba, channels);
    const a = adjustPixels(view, t.width, t.height, adjust);
    return { ...t, rgba: new Uint8Array(a.data.buffer), width: a.width, height: a.height };
  }, [t, channels, adjust, plain]);
  const glyph = useGlyphTools({ texture: shown, sno: info.sno, name: info.name });
  const onDecodedRef = useRef(onDecoded);
  onDecodedRef.current = onDecoded;
  const adjustKey = plain ? '' : JSON.stringify(adjust);
  useEffect(() => {
    onDecodedRef.current(t ? `${t.sno}:${t.level ?? ''}:${channels}:${adjustKey}` : '', t?.avgError ?? null);
  }, [t, channels, adjustKey]);

  const step = (dir: 1 | -1) => {
    const cur = zoom === 'fit' ? 1 : zoom;
    const next = dir > 0 ? ZOOMS.find((z) => z > cur) : [...ZOOMS].reverse().find((z) => z < cur);
    if (next) setZoom(next);
  };

  let body: ReactNode;
  if (!hasInstall) {
    body = (
      <div className={styles.center}>
        <div>
          <Body1 as="p" block>
            Pixels are read from a Diablo IV install (live or PTR) matching this build. The install is only read, never
            changed.
          </Body1>
          <Button onClick={() => void navigate({ to: '/settings' })}>Choose an install</Button>
        </div>
      </div>
    );
  } else if (info.codec === null) {
    body = <ProblemNotice kind="unsupported" detail="" info={info} />;
  } else if (tooBig) {
    body = (
      <Body1 className={styles.muted}>
        This mip is {mip.width} × {mip.height}, too large to show. Pick a smaller one.
      </Body1>
    );
  } else if (image.isLoading) {
    body = (
      <div className={styles.center}>
        <Spinner size="small" label="Decoding…" />
      </div>
    );
  } else if (image.error) {
    body = (
      <MessageBar intent="error">
        <MessageBarBody>{String(image.error)}</MessageBarBody>
      </MessageBar>
    );
  } else if (t?.problem || !t?.rgba) {
    body = <ProblemNotice kind={t?.problem?.kind ?? 'empty'} detail={t?.problem?.detail ?? 'Nothing decoded'} info={info} />;
  } else {
    body = (
      <TextureView
        texture={shown ?? t}
        channels="rgba"
        zoom={zoom}
        frames={showFrames && plain && !symbols ? info.frames : []}
        selectedFrame={frame}
        onFrame={(i) => onFrame(i === frame ? null : i)}
        canvasRef={onCanvas}
        overlay={symbols ? glyph.overlay : undefined}
        onPixel={symbols ? glyph.onPixel : undefined}
      />
    );
  }
  const turn = (patch: Partial<Adjust>) => setAdjust((a) => ({ ...a, ...patch }));

  return (
    <div className={mergeClasses(styles.panel, styles.viewer)}>
      <div className={styles.toolbar}>
        <Dropdown
          className={styles.mipPicker}
          aria-label="Mip level"
          value={mip ? `Mip ${mip.level} · ${mip.width} × ${mip.height}` : ''}
          selectedOptions={[String(level)]}
          onOptionSelect={(_, d) => d.optionValue !== undefined && onLevel(Number(d.optionValue))}
        >
          {info.mips.map((m) => {
            const stored = mipStored(info, m);
            return (
              <Option key={m.level} value={String(m.level)} text={`Mip ${m.level} · ${m.width} × ${m.height}`}>
                Mip {m.level} · {m.width} × {m.height}
                {stored === false ? ' (not in the install)' : ''}
              </Option>
            );
          })}
        </Dropdown>
        <TabList
          size="small"
          selectedValue={channels}
          onTabSelect={(_, d) => setChannels(d.value as ChannelView)}
          aria-label="Channels"
        >
          {CHANNELS.map((c) => (
            <Tab key={c.value} value={c.value}>
              {c.label}
            </Tab>
          ))}
        </TabList>
        <Button size="small" appearance={zoom === 'fit' ? 'primary' : 'subtle'} onClick={() => setZoom('fit')}>
          Fit
        </Button>
        <Button size="small" appearance={zoom === 1 ? 'primary' : 'subtle'} onClick={() => setZoom(1)}>
          100%
        </Button>
        <Tooltip content="Zoom out" relationship="label">
          <Button size="small" appearance="subtle" icon={<ZoomOutRegular />} onClick={() => step(-1)} />
        </Tooltip>
        <Tooltip content="Zoom in" relationship="label">
          <Button size="small" appearance="subtle" icon={<ZoomInRegular />} onClick={() => step(1)} />
        </Tooltip>
        {typeof zoom === 'number' && <Caption1 className={styles.muted}>{zoom * 100}%</Caption1>}
        {info.frames.length > 0 && plain && !symbols && (
          <Switch label="Frames" checked={showFrames} onChange={(_, d) => setShowFrames(d.checked)} />
        )}
      </div>
      <div className={styles.toolbar} role="toolbar" aria-label="Turn the view" data-help="texture-adjust">
        <Tooltip content="Flip left to right" relationship="label">
          <Button
            size="small"
            appearance={adjust.flipX ? 'primary' : 'subtle'}
            icon={<FlipHorizontalRegular />}
            aria-pressed={adjust.flipX}
            onClick={() => turn({ flipX: !adjust.flipX })}
          />
        </Tooltip>
        <Tooltip content="Flip upside down" relationship="label">
          <Button
            size="small"
            appearance={adjust.flipY ? 'primary' : 'subtle'}
            icon={<FlipVerticalRegular />}
            aria-pressed={adjust.flipY}
            onClick={() => turn({ flipY: !adjust.flipY })}
          />
        </Tooltip>
        <Tooltip content="Turn a quarter clockwise" relationship="label">
          <Button
            size="small"
            appearance={adjust.turns ? 'primary' : 'subtle'}
            icon={<ArrowRotateClockwiseRegular />}
            onClick={() => turn({ turns: ((adjust.turns + 1) % 4) as Adjust['turns'] })}
          />
        </Tooltip>
        {adjust.turns > 0 && <Caption1 className={styles.muted}>{adjust.turns * 90}°</Caption1>}
        <Tooltip content="Invert colours" relationship="label">
          <Button
            size="small"
            appearance={adjust.invert ? 'primary' : 'subtle'}
            icon={<DarkThemeRegular />}
            aria-pressed={adjust.invert}
            onClick={() => turn({ invert: !adjust.invert })}
          />
        </Tooltip>
        <Caption1 className={styles.muted}>Contrast</Caption1>
        <Slider
          size="small"
          min={0.25}
          max={4}
          step={0.25}
          value={adjust.contrast}
          aria-label="Contrast"
          onChange={(_, d) => turn({ contrast: d.value })}
        />
        {!plain && (
          <Button size="small" appearance="subtle" icon={<ArrowResetRegular />} onClick={() => setAdjust(NO_ADJUST)}>
            Reset
          </Button>
        )}
        <Button
          size="small"
          appearance={symbols ? 'primary' : 'subtle'}
          icon={<TextEffectsRegular />}
          aria-pressed={symbols}
          disabled={!shown?.rgba}
          onClick={() => setSymbols(!symbols)}
          data-help="texture-symbols"
        >
          Symbols
        </Button>
      </div>
      {body}
      {symbols && shown?.rgba && glyph.panel}
    </div>
  );
}

function InfoPanel({
  build,
  info,
  level,
  frame,
  canvas,
  version,
  decodedError,
  onLevel,
  onFrame,
}: {
  build: string;
  info: TextureInfo;
  level: number;
  frame: number | null;
  canvas: HTMLCanvasElement | null;
  version: string;
  decodedError: number | null;
  onLevel: (level: number) => void;
  onFrame: (index: number | null) => void;
}) {
  const styles = useStyles();
  const navigate = useNavigate();
  const selected = frame !== null ? info.frames[frame] : undefined;
  const mip = info.mips.find((m) => m.level === level);
  const [showAll, setShowAll] = useState(false);
  const frames = showAll ? info.frames : info.frames.slice(0, 200);
  /** The decoded view as shown (or only the selected frame) as a notebook picture. */
  const picture = async (): Promise<NewBlock[]> => {
    if (!canvas || canvas.width === 0) throw new Error('Nothing is decoded to add.');
    let source = canvas;
    let caption = `${info.name}${mip ? `, mip ${mip.level} (${canvas.width} × ${canvas.height})` : ''}`;
    if (selected) {
      const [x, y, w, h] = frameRect(selected.uv, canvas.width, canvas.height);
      source = document.createElement('canvas');
      source.width = w;
      source.height = h;
      source.getContext('2d')?.drawImage(canvas, x, y, w, h, 0, 0, w, h);
      caption = `${info.name}, frame ${selected.index} (handle ${selected.handle})`;
    }
    const png = await canvasPng(source);
    if (!png) throw new Error('Couldn’t read the picture.');
    return [await imageBlock(png, caption)];
  };
  return (
    <div className={styles.panel}>
      <div className={styles.info}>
        <div className={styles.facts}>
          <Caption1 className={styles.muted}>Name</Caption1>
          <span className={styles.mono}>{info.name}</span>
          <Caption1 className={styles.muted}>SNO</Caption1>
          <Caption1>
            {info.sno}
            {info.payloadSno !== info.sno && ` (pixels shared with ${info.payloadSno})`}
          </Caption1>
          <Caption1 className={styles.muted}>Format</Caption1>
          <Caption1>
            {info.format} · {info.codec ?? 'not identified'}
          </Caption1>
          <Caption1 className={styles.muted}>Size</Caption1>
          <Caption1>
            {info.width} × {info.height}
            {info.depth > 1 && ` × ${info.depth} slices`}
            {info.faces > 1 && ` · ${info.faces} faces`}
          </Caption1>
          {info.avg && (
            <>
              <Caption1 className={styles.muted}>Average</Caption1>
              <Caption1>
                <span className={styles.swatch} style={{ backgroundColor: rgbCss(info.avg) }} />
                {decodedError !== null
                  ? decodedError < 0.03
                    ? `decoded image matches (off by ${(decodedError * 100).toFixed(1)} %)`
                    : `decoded image is off by ${(decodedError * 100).toFixed(1)} %`
                  : 'stored average colour'}
              </Caption1>
            </>
          )}
        </div>
        <Button
          size="small"
          appearance="subtle"
          icon={<OpenRegular />}
          onClick={() => void navigate({ to: '/entity/$build/$sno', params: { build, sno: String(info.sno) } })}
        >
          Open the file
        </Button>
        <AddToNotebook
          size="small"
          label={selected ? 'Add this frame to notebook' : 'Add picture to notebook'}
          newTitle={`Notes on ${info.name}`}
          disabled={!canvas}
          make={picture}
        />
        <KeepInCaptures sno={info.sno} />

        {selected && (
          <div className={styles.crop}>
            {canvas && mip && (
              <FrameCrop source={canvas} rect={frameRect(selected.uv, canvas.width, canvas.height)} size={160} version={version} />
            )}
            <Caption1>
              Frame {selected.index} · handle <span className={styles.mono}>{selected.handle}</span>
            </Caption1>
            <Caption1 className={styles.muted}>
              {selected.usedBy > 0
                ? `named by ${formatCount(selected.usedBy)} file${selected.usedBy === 1 ? '' : 's'}`
                : 'no file names this handle'}
            </Caption1>
            <div>
              {selected.handle !== 0 && (
                <Button size="small" onClick={() => void navigate({ to: '/search', search: { q: String(selected.handle) } })}>
                  Find files using it
                </Button>
              )}{' '}
              <Button size="small" appearance="subtle" onClick={() => onFrame(null)}>
                Close
              </Button>
            </div>
          </div>
        )}

        <div>
          <Body1 className={styles.section}>Mips</Body1>
          <table className={styles.table}>
            <tbody>
              {info.mips.map((m) => {
                const stored = mipStored(info, m);
                return (
                  <tr
                    key={m.level}
                    className={mergeClasses(styles.mipRow, m.level === level && styles.mipOn)}
                    onClick={() => onLevel(m.level)}
                  >
                    <td className={styles.td}>{m.level}</td>
                    <td className={styles.td}>
                      {m.width} × {m.height}
                    </td>
                    <td className={styles.td}>{formatBytes(m.size)}</td>
                    <td className={styles.td}>
                      {m.low ? 'paylow' : 'payload'}
                      {stored === false && <span className={styles.muted}> · missing</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {info.frames.length > 0 && (
          <div>
            <Body1 className={styles.section}>Frames ({formatCount(info.frames.length)})</Body1>
            <div className={styles.frames}>
              {frames.map((f) => (
                <button
                  key={f.index}
                  type="button"
                  className={mergeClasses(styles.frameRow, f.index === frame && styles.rowOn)}
                  onClick={() => onFrame(f.index === frame ? null : f.index)}
                >
                  <span>#{f.index}</span>
                  <span className={mergeClasses(styles.mono, styles.ellipsis)}>{f.handle}</span>
                  <Caption1 className={styles.muted}>{f.usedBy > 0 ? `×${formatCount(f.usedBy)}` : ''}</Caption1>
                </button>
              ))}
              {!showAll && info.frames.length > frames.length && (
                <Button size="small" appearance="subtle" onClick={() => setShowAll(true)}>
                  Show all {formatCount(info.frames.length)}
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function TexturesPage() {
  const styles = useStyles();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as TexturesSearch;
  const { builds, selected } = useBuilds();
  const ready = builds.filter(isSearchable);
  const build = ready.some((b) => b.id === search.build)
    ? search.build
    : selected && isSearchable(selected)
      ? selected.id
      : undefined;
  const go = useMemo(
    () => (patch: Partial<TexturesSearch>) =>
      void navigate({ to: '/textures', search: (prev: TexturesSearch) => ({ ...prev, ...patch }), replace: true }),
    [navigate],
  );
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const [decoded, setDecoded] = useState<{ version: string; avgError: number | null }>({ version: '', avgError: null });

  const installs = useQuery({
    queryKey: ['mapInstalls', build],
    queryFn: () => mapInstalls(build!),
    enabled: Boolean(build),
  });
  const hasInstall = Boolean(installs.data?.current && !installs.data.current.install.error);
  const info = useQuery({
    queryKey: ['textureInfo', build, search.sno, hasInstall],
    queryFn: () => textureInfo(build!, search.sno!),
    enabled: Boolean(build) && search.sno !== undefined && !installs.isLoading,
  });
  const level = info.data
    ? info.data.mips.some((m) => m.level === search.level)
      ? search.level!
      : defaultLevel(info.data)
    : 0;
  const frame = info.data && search.frame !== undefined && search.frame < info.data.frames.length ? search.frame : null;

  let body: ReactNode;
  if (!build) {
    body = <Body1 className={styles.muted}>Pick an indexed build first (top left).</Body1>;
  } else if (search.mode === 'captures') {
    body = <CapturesView buildId={build} />;
  } else {
    let viewer: ReactNode;
    let side: ReactNode = <div className={styles.panel} />;
    if (search.sno === undefined) {
      viewer = (
        <div className={mergeClasses(styles.panel, styles.center)}>
          <Body1 className={styles.muted}>Pick a texture on the left.</Body1>
        </div>
      );
    } else if (info.isLoading || installs.isLoading) {
      viewer = (
        <div className={mergeClasses(styles.panel, styles.center)}>
          <Spinner size="small" />
        </div>
      );
    } else if (info.error) {
      viewer = (
        <MessageBar intent="error">
          <MessageBarBody>{String(info.error)}</MessageBarBody>
        </MessageBar>
      );
    } else if (!info.data) {
      viewer = (
        <div className={mergeClasses(styles.panel, styles.center)}>
          <Body1 className={styles.muted}>SNO {search.sno} isn't a texture in this build.</Body1>
        </div>
      );
    } else {
      viewer = (
        <Viewer
          build={build}
          info={info.data}
          level={level}
          frame={frame}
          hasInstall={hasInstall}
          onLevel={(l) => go({ level: l })}
          onFrame={(f) => go({ frame: f ?? undefined })}
          onCanvas={setCanvas}
          onDecoded={(version, avgError) => setDecoded({ version, avgError })}
        />
      );
      side = (
        <InfoPanel
          build={build}
          info={info.data}
          level={level}
          frame={frame}
          canvas={canvas}
          version={decoded.version}
          decodedError={decoded.avgError}
          onLevel={(l) => go({ level: l })}
          onFrame={(f) => go({ frame: f ?? undefined })}
        />
      );
    }
    body = (
      <div className={styles.layout}>
        <TextureListPanel
          build={build}
          query={search.q ?? ''}
          atlases={search.atlases ?? false}
          selected={search.sno}
          onQuery={(q) => go({ q: q || undefined })}
          onAtlases={(on) => go({ atlases: on || undefined })}
          onPick={(sno) => go({ build, sno, level: undefined, frame: undefined })}
        />
        {viewer}
        {side}
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <PageHeader
        title="Textures"
        help={search.mode === 'captures' ? 'textures.captures' : 'page.textures'}
        description="Textures decoded from your game install: every mip, single channels and the atlas frames items and UI point at."
      />
      <TabList
        size="small"
        selectedValue={search.mode ?? 'view'}
        onTabSelect={(_, d) => go({ mode: d.value === 'captures' ? 'captures' : undefined })}
        aria-label="Textures view"
      >
        <Tab value="view">Viewer</Tab>
        <Tab value="captures" data-help="texture-captures-tab">
          Captures
        </Tab>
      </TabList>
      {body}
    </div>
  );
}
