// The Map section: pick a world (or a scene), see the whole world in 2D, pick an area, then look at everything
// placed in it in 2D or 3D. Reads the JSON folder, and the game install for minimaps, scenery and models.
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Checkbox,
  Combobox,
  Input,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  MessageBarTitle,
  Option,
  Select,
  Spinner,
  Subtitle2,
  Tab,
  TabList,
  tokens,
} from '@fluentui/react-components';
import { ArrowLeftRegular, DocumentRegular, HistoryRegular, LocationRippleRegular, SearchRegular } from '@fluentui/react-icons';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { resolveEntity, type NearQuery } from '../api';
import { useBuilds } from '../builds';
import { useBusyTask } from '../busy/Busy';
import { PageHeader } from './PageHeader';
import { HelpButton } from '../help/HelpButton';
import {
  mapArea,
  mapAreaInstances,
  mapCoverage,
  mapDungeon,
  mapFindPlaces,
  mapInstalls,
  mapLocatePlace,
  mapWorldOverview,
  mapWorlds,
  areaStep,
  onMapAreaEvent,
  type Area,
  type AreaEvent,
  type AreaSpec,
  type Entrance,
  type InteriorTile,
  type MapInstalls,
  type OverviewMarker,
  type PlaceHit,
  type PlaceLocation,
  type Tag,
  type WorldInfo,
} from '../map/api';
import { AreaMap2D, WorldMap2D, type PlaceMark } from '../map/Map2D';
import { DungeonView } from '../map/DungeonView';
import { markersIn, stackAt, zoneKeyOf } from '../map/globals';
import { MarkerCard } from '../map/MarkerCard';
import { coverageLine } from '../map/CoverageReport';
import { placeOnMap } from '../map/links';
import { PinCard, PinsSection, usePinLayers } from '../map/PinLayers';
import { pinDrawing, type PinMark } from '../map/pins';
import type { PinsOnMap } from '../map/Map2D';
import { useMinimaps } from '../map/useMinimaps';
import { pickedFromLabel, type Picked } from '../map/pick';
import { NearSpotDialog } from '../map/NearSpot';
import { AreaHistoryDialog } from './entity/AreaHistoryView';
import { startView, useMapPrefs, type MapView } from '../map/prefs';
import { areaAround, labelSearchText, MARKER_COLOURS, MAX_TILES, tagColour, TILE } from '../map/view2d';
import { AddToNotebook } from '../notebooks/AddToNotebook';
import { canvasPng, imageBlock } from '../notebooks/blocks';
import { nameOf } from '../names';

// three.js is large and needs WebGL, so the 3D view loads only when it's first shown.
const Map3D = lazy(() => import('../map/Map3D'));

export interface MapSearch {
  build?: string;
  world?: number;
  scene?: number;
  x0?: number;
  y0?: number;
  n?: number;
  view?: MapView;
  /** A pinned place (from a "Show on map" link), in world coordinates. */
  px?: number;
  py?: number;
  pz?: number;
  /** A found place (world, zone, level area or scene SNO). Alone it opens the map on the place; with a world
   *  its tiles are outlined. */
  place?: number;
  /** Tag keys to turn on, comma-separated (e.g. "layer:SMR_Ritual" when a dungeon tile opens). */
  on?: string;
  /** The generated world a scene was opened from (the toolbar goes back to it). */
  from?: number;
  /** A global marker (its #N) to select, e.g. the portal a "Show where the portal stands" link came from. */
  gm?: number;
}

const SIZES = [1, 3, 5, 7];
const GOLD = '#d9b26a';

function int(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : undefined;
}

export function validateMapSearch(search: Record<string, unknown>): MapSearch {
  const out: MapSearch = {};
  if (typeof search.build === 'string' && search.build) out.build = search.build;
  for (const key of ['world', 'scene', 'x0', 'y0', 'place', 'from', 'gm'] as const) {
    const v = int(search[key]);
    if (v !== undefined) out[key] = v;
  }
  const n = int(search.n);
  if (n !== undefined) out.n = Math.min(Math.max(n, 1), MAX_TILES);
  if (search.view === '2d' || search.view === '3d') out.view = search.view;
  if (typeof search.on === 'string' && search.on) out.on = search.on;
  for (const key of ['px', 'py', 'pz'] as const) {
    const v = search[key];
    const f = v === undefined || v === null || v === '' ? NaN : Number(v);
    if (Number.isFinite(f)) out[key] = Math.round(f * 10) / 10;
  }
  return out;
}

/** The area a search names: a scene, or a block of world tiles. */
export function specOf(s: MapSearch): AreaSpec | null {
  if (s.scene !== undefined) return { kind: 'scene', scene: s.scene };
  if (s.world !== undefined && s.x0 !== undefined && s.y0 !== undefined) {
    const n = s.n ?? 3;
    return { kind: 'world', world: s.world, x0: s.x0, y0: s.y0, nx: n, ny: n };
  }
  return null;
}

/** What players call each kind of place. */
export const PLACE_KIND: Record<string, string> = { World: 'World', Subzone: 'Zone', LevelArea: 'Area', Scene: 'Scene' };

/** The in-game name when there is one, else the internal name. */
export function placeTitle(p: PlaceHit): string {
  return nameOf(p.display, p.name);
}

/**
 * Where the map opens for a located place: a world opens whole, a scene no world uses opens on its own, and
 * anything else opens on the tiles around its `index`-th spot (or on the whole world, outlined, when it is
 * wider than the largest area). Null when the place isn't on any map.
 */
export function placeTarget(loc: PlaceLocation, index = 0): Partial<MapSearch> | null {
  const sno = loc.place.sno;
  const clear = { scene: undefined, x0: undefined, y0: undefined, px: undefined, py: undefined, pz: undefined };
  if (loc.place.group === 'World') return { ...clear, world: sno, place: undefined };
  if (loc.standaloneScene) return { ...clear, world: undefined, scene: sno, place: undefined };
  const spot = loc.spots[index];
  if (!spot || (spot.tiles.length === 0 && spot.points.length === 0)) {
    // a place only a generated world (or a zone's primary world) holds opens that world, never a dead end
    const other = index === 0 ? loc.otherWorlds?.[0] : undefined;
    return other ? { ...clear, world: other.sno, place: undefined } : null;
  }
  const [x0, y0, x1, y1] = spot.bounds;
  const across = Math.ceil(Math.max(x1 - x0, y1 - y0) / TILE - 1e-9);
  if (across > MAX_TILES) return { ...clear, world: spot.world, place: sno };
  // odd sizes keep a tile-aligned place centred
  const n = SIZES.find((s) => s >= Math.max(3, across)) ?? MAX_TILES;
  const a = areaAround((x0 + x1) / 2, (y0 + y1) / 2, n);
  return { ...clear, world: spot.world, x0: a.x0, y0: a.y0, n: a.n, place: sno };
}

/** The outline for the world being shown: every spot of the place in that world. */
export function placeMark(loc: PlaceLocation | undefined, world: number | undefined): PlaceMark | null {
  if (!loc || world === undefined) return null;
  const spots = loc.spots.filter((s) => s.world === world);
  if (spots.length === 0) return null;
  return { tiles: spots.flatMap((s) => s.tiles), points: spots.flatMap((s) => s.points) };
}

function useDebounced<T>(value: T, ms: number): T {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setOut(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return out;
}

/** Whether a toggle starts on. 2D shows only the Game tile layer, like the in-game map; 3D shows the base layers
 * (quest, theme, event and variant layers start off; the area decides which are which). */
export function defaultOn(tag: Tag, view: MapView): boolean {
  if (view === '2d' && tag.key.startsWith('layer:')) return tag.key === 'layer:Game';
  return tag.on;
}

export function problemText(p: Area['problems']): string | null {
  const parts: string[] = [];
  const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  for (const [group, n] of Object.entries(p.missingFiles)) parts.push(`${plural(n, `${group} file`)} missing`);
  if (p.unreadable > 0) parts.push(`${plural(p.unreadable, 'file')} unreadable`);
  for (const [kind, n] of Object.entries(p.chunkPayloads)) {
    if (kind === 'noInstall') parts.push(`scenery in ${plural(n, 'chunk')} needs the game install`);
    else if (kind === 'encrypted') parts.push(`${plural(n, 'scenery chunk')} encrypted`);
    else parts.push(`${plural(n, 'scenery chunk')}: ${kind}`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

const useStyles = makeStyles({
  page: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: '10px' },
  toolbar: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  world: { minWidth: '320px' },
  finder: { minWidth: '280px' },
  finderWide: { width: '100%', maxWidth: '640px' },
  hitName: { display: 'flex', flexDirection: 'column', minWidth: 0 },
  title: { fontWeight: tokens.fontWeightSemibold, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  spacer: { flex: '1 1 auto' },
  body: { display: 'flex', gap: '12px', flex: '1 1 auto', minHeight: 0 },
  panel: {
    width: '300px',
    flexShrink: 0,
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
    padding: '12px',
    // a full panel scrolls; without this its rows would shrink into each other instead
    '& > *': { flexShrink: 0 },
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackgroundAlpha,
  },
  group: { display: 'flex', flexDirection: 'column', gap: '2px' },
  groupHead: { display: 'flex', alignItems: 'center', gap: '4px' },
  toggle: { display: 'flex', alignItems: 'center', gap: '2px', minWidth: 0 },
  dot: { width: '10px', height: '10px', borderRadius: '50%', flexShrink: 0, marginLeft: '6px' },
  toggleBox: { display: 'flex', flex: '1 1 auto', minWidth: 0 },
  toggleLabel: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  count: { color: tokens.colorNeutralForeground3, fontVariantNumeric: 'tabular-nums', flexShrink: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  sectionHint: { marginTop: '2px', marginBottom: '8px' },
  mono: { fontFamily: tokens.fontFamilyMonospace, wordBreak: 'break-word' },
  picks: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '8px', maxWidth: '1100px' },
  pick: { justifyContent: 'space-between' },
  scene: { display: 'flex', gap: '8px', alignItems: 'center', maxWidth: '640px' },
  grow: { flex: '1 1 auto' },
  identify: { display: 'flex', flexDirection: 'column', gap: '6px' },
  buttons: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
  legend: { display: 'flex', alignItems: 'center', gap: '8px' },
  placeholder: {
    flex: '1 1 auto',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    textAlign: 'center',
    padding: '24px',
    borderRadius: tokens.borderRadiusLarge,
    border: `1px dashed ${tokens.colorNeutralStroke2}`,
  },
});

// ---- small pieces ----------------------------------------------------------------------------------------

function WorldPicker({ worlds, value, onPick }: { worlds: WorldInfo[]; value: number | undefined; onPick: (sno: number) => void }) {
  const styles = useStyles();
  const [text, setText] = useState('');
  const [typing, setTyping] = useState(false);
  const current = worlds.find((w) => w.sno === value);
  const matches = useMemo(() => {
    const q = typing ? text.trim().toLowerCase() : '';
    return (q ? worlds.filter((w) => w.name.toLowerCase().includes(q)) : worlds).slice(0, 200);
  }, [worlds, text, typing]);
  return (
    <Combobox
      className={styles.world}
      aria-label="World"
      freeform
      placeholder={worlds.length ? `Find a world (${worlds.length.toLocaleString()})` : 'No worlds in this build'}
      value={typing ? text : (current?.name ?? '')}
      onChange={(e) => {
        setText(e.target.value);
        setTyping(true);
      }}
      onBlur={() => setTyping(false)}
      onOptionSelect={(_, d) => {
        setTyping(false);
        if (d.optionValue) onPick(Number(d.optionValue));
      }}
    >
      {matches.map((w) => (
        <Option key={w.sno} value={String(w.sno)} text={w.name}>
          {w.name} · {w.scenes === 0 ? 'generated' : `${w.scenes.toLocaleString()} ${w.scenes === 1 ? 'scene' : 'scenes'}`}
        </Option>
      ))}
    </Combobox>
  );
}

/** Search box for worlds, zones, level areas and scenes by in-game name, internal name or SNO id. */
function PlaceFinder({ buildId, onPick, wide }: { buildId: string; onPick: (hit: PlaceHit) => void; wide?: boolean }) {
  const styles = useStyles();
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 200);
  const ready = q.length >= 2 || /^\d+$/.test(q);
  const { data: hits = [], isFetching, isSuccess } = useQuery({
    queryKey: ['map-places', buildId, q],
    queryFn: () => mapFindPlaces(buildId, q),
    enabled: ready,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });
  const shown = ready ? hits : [];
  return (
    <Combobox
      className={wide ? styles.finderWide : styles.finder}
      aria-label="Find a place"
      data-help="map-find-place"
      freeform
      placeholder="Find a place: town, zone, dungeon, area or SNO id"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onOptionSelect={(_, d) => {
        const hit = shown.find((h) => String(h.sno) === d.optionValue);
        if (!hit) return;
        setText('');
        onPick(hit);
      }}
    >
      {shown.map((h) => (
        <Option key={h.sno} value={String(h.sno)} text={placeTitle(h)}>
          <span className={styles.hitName}>
            <span>{placeTitle(h)}</span>
            <Caption1 className={mergeClasses(styles.muted, styles.mono)}>
              {PLACE_KIND[h.group] ?? h.group} · {h.name}
            </Caption1>
          </span>
        </Option>
      ))}
      {ready && isSuccess && !isFetching && shown.length === 0 && (
        <Option value="" disabled text="">
          No world, zone, area or scene matches “{q}”.
        </Option>
      )}
    </Combobox>
  );
}

/** The found place: its name, where it is outlined, the other worlds it's in, and buttons. */
function PlaceInfo({
  location,
  world,
  onGo,
  onOpen,
  onClear,
}: {
  location: PlaceLocation;
  world: number | undefined;
  onGo: (index: number) => void;
  onOpen: (sno: number) => void;
  onClear: () => void;
}) {
  const styles = useStyles();
  const { place } = location;
  const here = location.spots.filter((s) => s.world === world);
  const others = location.spots.map((s, i) => ({ s, i })).filter(({ s }) => s.world !== world);
  const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const tiles = here.reduce((n, s) => n + s.tiles.length, 0);
  const points = here.reduce((n, s) => n + s.points.length, 0);
  const parts = [tiles > 0 && count(tiles, 'tile'), points > 0 && count(points, 'marker')].filter(Boolean);
  return (
    <section className={styles.identify} aria-label="Found place">
      <div className={styles.legend}>
        <span className={styles.dot} style={{ backgroundColor: GOLD }} />
        <Subtitle2 as="h2" className={styles.grow}>
          {placeTitle(place)}
        </Subtitle2>
      </div>
      <Caption1 className={mergeClasses(styles.muted, styles.mono)}>
        {PLACE_KIND[place.group] ?? place.group} · {place.name}
      </Caption1>
      <Caption1>{parts.length > 0 ? `${parts.join(' and ')} outlined in gold.` : 'Not in this world.'}</Caption1>
      {others.length > 0 && (
        <>
          <Caption1 className={styles.muted}>Also in</Caption1>
          <div className={styles.buttons}>
            {others.slice(0, 8).map(({ s, i }) => (
              <Button key={s.world} size="small" onClick={() => onGo(i)}>
                {s.worldName}
              </Button>
            ))}
          </div>
          {others.length > 8 && <Caption1 className={styles.muted}>and {others.length - 8} more worlds</Caption1>}
        </>
      )}
      <div className={styles.buttons}>
        <Button size="small" icon={<DocumentRegular />} onClick={() => onOpen(place.sno)}>
          Open file
        </Button>
        <Button size="small" appearance="subtle" onClick={onClear}>
          Clear
        </Button>
      </div>
    </section>
  );
}

/** Opens a scene on its own by name or SNO id; any other place (a zone, an area, a world) opens as found. */
function SceneOpener({
  buildId,
  onScene,
  onPlace,
}: {
  buildId: string;
  onScene: (sno: number) => void;
  onPlace: (sno: number) => void;
}) {
  const styles = useStyles();
  const [text, setText] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const go = async () => {
    const key = text.trim();
    if (!key) return;
    try {
      const sno = (await resolveEntity(buildId, key.includes('/') ? key : `Scene/${key}`)) ?? (await resolveEntity(buildId, key));
      if (sno === null) return setMessage(`No scene called “${key}” in this build.`);
      const loc = await mapLocatePlace(buildId, sno);
      if (loc.place.group === 'Scene') onScene(sno);
      else onPlace(sno);
    } catch (e) {
      setMessage(String(e));
    }
  };
  return (
    <>
      <div className={styles.scene}>
        <Input
          className={styles.grow}
          aria-label="Scene"
          placeholder="Scene name or SNO id (dungeon rooms, boss arenas…)"
          value={text}
          onChange={(_, d) => {
            setText(d.value);
            setMessage(null);
          }}
          onKeyDown={(e) => e.key === 'Enter' && void go()}
        />
        <Button onClick={() => void go()}>Open scene</Button>
      </div>
      {message && (
        <MessageBar intent="warning">
          <MessageBarBody>{message}</MessageBarBody>
        </MessageBar>
      )}
    </>
  );
}

function InstallBanner({ installs, onSettings }: { installs: MapInstalls | undefined; onSettings: () => void }) {
  if (!installs) return null;
  const action = (
    <MessageBarActions>
      <Button size="small" onClick={onSettings}>
        Map settings
      </Button>
    </MessageBarActions>
  );
  const current = installs.current;
  if (!current) {
    return (
      <MessageBar intent="info">
        <MessageBarBody>
          <MessageBarTitle>No Diablo IV install found</MessageBarTitle>
          Tiles and markers still show. Minimap backdrops, static scenery and the 3D view need a Diablo IV install (live or
          PTR) that matches this build; it is only read, never changed.
        </MessageBarBody>
        {action}
      </MessageBar>
    );
  }
  if (current.install.error) {
    return (
      <MessageBar intent="warning">
        <MessageBarBody>
          <MessageBarTitle>The install can't be read</MessageBarTitle>
          {current.install.path}: {current.install.error}
        </MessageBarBody>
        {action}
      </MessageBar>
    );
  }
  if (!current.versionMatch) {
    const installVersion = current.install.version;
    const buildVersion = installs.buildVersion;
    const known = installVersion && buildVersion;
    return (
      <MessageBar intent="warning">
        <MessageBarBody>
          <MessageBarTitle>{known ? 'Install version differs' : 'Install version can’t be checked'}</MessageBarTitle>
          {known
            ? `The install is ${installVersion} and this build is ${buildVersion}.`
            : `${buildVersion ? 'The install’s version can’t be read' : 'This build has no version file (buildVersion.txt)'}, so the app can’t tell whether the install${installVersion ? ` (${installVersion})` : ''} is the same patch.`}{' '}
          Minimaps, models and terrain are read from the install anyway and may not match this build’s data.
        </MessageBarBody>
        {action}
      </MessageBar>
    );
  }
  return null;
}

function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const styles = useStyles();
  return (
    <section className={styles.group}>
      <div className={styles.groupHead}>
        <Subtitle2 as="h2" className={styles.grow}>
          {title}
        </Subtitle2>
        {actions}
      </div>
      {children}
    </section>
  );
}

function Toggle({
  label,
  checked,
  onChange,
  colour,
  count,
  disabled,
  title,
}: {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  colour?: string;
  count?: number;
  disabled?: boolean;
  title?: string;
}) {
  const styles = useStyles();
  return (
    <div className={styles.toggle} title={title ?? label}>
      {colour && <span className={styles.dot} style={{ backgroundColor: colour }} />}
      <Checkbox
        className={styles.toggleBox}
        size="medium"
        checked={checked}
        disabled={disabled}
        onChange={(_, d) => onChange(Boolean(d.checked))}
        label={{ children: label, className: styles.toggleLabel }}
      />
      {count !== undefined && <Caption1 className={styles.count}>{count.toLocaleString()}</Caption1>}
    </div>
  );
}

// ---- the area side panel ---------------------------------------------------------------------------------

interface Layers2D {
  minimap: boolean;
  outlines: boolean;
  scenery: boolean;
}

interface Extras3D {
  labels: boolean;
  helpers: boolean;
  greybox: boolean;
}

function AreaPanel({
  area,
  view,
  on,
  setOn,
  layers,
  setLayers,
  extras,
  setExtras,
  canTexture,
  picked,
  onOpen,
  onNear,
  pin,
  onClearPin,
  top,
  bottom,
  rot,
  setRot,
}: {
  area: Area;
  view: MapView;
  on: Record<string, boolean>;
  setOn: (keys: string[], value: boolean) => void;
  layers: Layers2D;
  setLayers: (l: Layers2D) => void;
  extras: Extras3D;
  setExtras: (e: Extras3D) => void;
  canTexture: boolean;
  picked: Picked | null;
  onOpen: (sno: number) => void;
  /** Opens "What's near this?" for the picked thing. */
  onNear?: () => void;
  pin: [number, number, number | undefined] | null;
  onClearPin: () => void;
  /** Shown first (the found place). */
  top?: ReactNode;
  /** Shown after the toggles (your pins). */
  bottom?: ReactNode;
  rot: boolean;
  setRot: (v: boolean) => void;
}) {
  const styles = useStyles();
  const [zoneFilter, setZoneFilter] = useState('');
  // 2D draws markers, so only tags with markers matter there; 3D also draws the models.
  const visible = area.tags.filter((t) => (view === '2d' ? t.labels > 0 : true));
  const layerTags = visible.filter((t) => t.key.startsWith('layer:'));
  const zf = zoneFilter.trim().toLowerCase();
  const zoneTags = visible.filter((t) => t.key.startsWith('zone:'));
  const shownZones = zf ? zoneTags.filter((t) => t.label.toLowerCase().includes(zf)) : zoneTags;
  const count = (t: Tag) => (view === '2d' ? t.labels : t.instances);
  const staticTag = area.tags.find((t) => t.key === 'static');
  const problems = problemText(area.problems);
  const allNone = (keys: string[]) => (
    <>
      <Button size="small" appearance="subtle" onClick={() => setOn(keys, true)}>
        All
      </Button>
      <Button size="small" appearance="subtle" onClick={() => setOn(keys, false)}>
        None
      </Button>
    </>
  );
  return (
    <aside className={styles.panel} aria-label="Map layers">
      {top}
      {pin && (
        <div className={styles.legend}>
          <span className={styles.dot} style={{ backgroundColor: '#d9b26a' }} />
          <Caption1 className={styles.grow}>
            Pinned at x {pin[0].toFixed(1)}, y {pin[1].toFixed(1)}
            {pin[2] !== undefined && `, z ${pin[2].toFixed(1)}`}
          </Caption1>
          <Button size="small" appearance="subtle" onClick={onClearPin}>
            Remove
          </Button>
        </div>
      )}
      {picked && (
        <section className={styles.identify} aria-label="Selected">
          <Subtitle2 as="h2" className={styles.mono}>
            {picked.title}
          </Subtitle2>
          {picked.subtitle && <Caption1>{picked.subtitle}</Caption1>}
          {picked.model && <Caption1 className={styles.mono}>Model: {picked.model}</Caption1>}
          {picked.chain && <Caption1 className={styles.mono}>{picked.chain}</Caption1>}
          <Caption1 className={styles.muted}>
            x {picked.p[0].toFixed(1)}, y {picked.p[1].toFixed(1)}, z {picked.p[2].toFixed(1)}
          </Caption1>
          <div className={styles.buttons}>
            {picked.actor !== 0 && (
              <Button size="small" icon={<DocumentRegular />} onClick={() => onOpen(picked.actor)}>
                Open actor
              </Button>
            )}
            {picked.set !== 0 && (
              <Button size="small" icon={<DocumentRegular />} onClick={() => onOpen(picked.set)}>
                Open marker set
              </Button>
            )}
            {onNear && (
              <Button size="small" icon={<LocationRippleRegular />} onClick={onNear} data-help="near-spot-button">
                What's near this?
              </Button>
            )}
          </div>
        </section>
      )}

      {view === '2d' && (
        <Section title="Show">
          <Toggle
            label="Minimap backdrop"
            checked={layers.minimap && canTexture}
            disabled={!canTexture}
            title={canTexture ? undefined : 'Needs a Diablo IV install (Settings → Map)'}
            onChange={(v) => setLayers({ ...layers, minimap: v })}
          />
          <Toggle label="Tile outlines" checked={layers.outlines} onChange={(v) => setLayers({ ...layers, outlines: v })} />
          <Toggle label="Game orientation (45°)" checked={rot} onChange={setRot} />
          <Toggle
            label="Static scenery"
            checked={layers.scenery}
            disabled={!staticTag}
            count={staticTag?.instances}
            title={
              staticTag
                ? 'Base scenery and that of the tile layers turned on, as faint dots'
                : 'No scenery read (it needs the game install)'
            }
            onChange={(v) => setLayers({ ...layers, scenery: v })}
          />
        </Section>
      )}

      {view === '3d' && (
        <Section title="Show">
          {area.tags
            .filter((t) => t.key === 'terrain' || t.key === 'static')
            .map((t) => (
              <Toggle
                key={t.key}
                label={t.key === 'terrain' ? 'Ground and tile meshes' : t.label}
                count={t.instances}
                checked={Boolean(on[t.key])}
                onChange={(v) => setOn([t.key], v)}
              />
            ))}
          <Toggle label="Labels" checked={extras.labels} onChange={(v) => setExtras({ ...extras, labels: v })} />
          <Toggle
            label="Editor helpers"
            title="Spawn markers, nav blockers and trigger shapes: placed by designers, not drawn in game"
            checked={extras.helpers}
            onChange={(v) => setExtras({ ...extras, helpers: v })}
          />
          <Toggle
            label="Greybox blockout"
            title="Level-design blockout shapes left in the data"
            checked={extras.greybox}
            onChange={(v) => setExtras({ ...extras, greybox: v })}
          />
        </Section>
      )}

      {layerTags.length > 0 && (
        <Section title="Tile layers" actions={layerTags.length > 2 ? allNone(layerTags.map((t) => t.key)) : undefined}>
          {layerTags.map((t) => (
            <Toggle
              key={t.key}
              label={t.label.replace(/^Tile layer: /, '')}
              colour={tagColour(t.key)}
              count={count(t)}
              checked={Boolean(on[t.key])}
              onChange={(v) => setOn([t.key], v)}
            />
          ))}
        </Section>
      )}

      {zoneTags.length > 0 && (
        <Section title={`Zone sets (${zoneTags.length})`} actions={allNone(shownZones.map((t) => t.key))}>
          {zoneTags.length > 10 && (
            <Input
              size="small"
              aria-label="Filter zone sets"
              placeholder="Filter"
              value={zoneFilter}
              onChange={(_, d) => setZoneFilter(d.value)}
            />
          )}
          {shownZones.map((t) => (
            <Toggle
              key={t.key}
              label={t.label.replace(/^Zone set: /, '')}
              colour={tagColour(t.key)}
              count={count(t)}
              checked={Boolean(on[t.key])}
              onChange={(v) => setOn([t.key], v)}
            />
          ))}
        </Section>
      )}

      {bottom}
      <Caption1 className={styles.muted}>
        {area.instanceCount.toLocaleString()} placed instances · {area.labels.length.toLocaleString()} markers ·{' '}
        {area.tiles.length} {area.tiles.length === 1 ? 'tile' : 'tiles'} · built in {(area.buildMs / 1000).toFixed(1)} s
      </Caption1>
      {problems && (
        <Caption1 className={styles.muted} title={area.problems.examples.join('\n')}>
          Not shown: {problems}
        </Caption1>
      )}
    </aside>
  );
}

// ---- the page --------------------------------------------------------------------------------------------

export function MapPage() {
  const styles = useStyles();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as MapSearch;
  const { selected: selectedBuild, builds } = useBuilds();
  const buildId = search.build ?? selectedBuild?.id ?? null;
  const [prefs, setPrefs] = useMapPrefs();
  const view: MapView = search.view ?? startView(prefs);
  const size = search.n ?? 3;
  const spec = specOf(search);

  // `build` stays in the address only when a link put it there (entry points open a given build); otherwise
  // the map follows the build picked in the title bar.
  const go = (change: Partial<MapSearch>, replace = false) =>
    void navigate({ to: '/map', search: { ...search, ...change }, replace });
  const followed = useRef(selectedBuild?.id);
  const mapBody = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = selectedBuild?.id;
    const before = followed.current;
    if (id === before) return;
    followed.current = id;
    // Picking another build in the title bar drops a build pinned by a link (the build list arriving at
    // start-up isn't a pick). SNOs of worlds and scenes are usually stable across builds, so the place is kept.
    if (before !== undefined && search.build && search.build !== id) go({ build: undefined }, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBuild?.id]);
  const openEntity = (sno: number) =>
    void navigate({ to: '/entity/$build/$sno', params: { build: buildId!, sno: String(sno) } });

  const worldsQuery = useQuery({
    queryKey: ['map-worlds', buildId],
    queryFn: () => mapWorlds(buildId!),
    enabled: Boolean(buildId),
    staleTime: Infinity,
  });
  const worlds = useMemo(() => worldsQuery.data ?? [], [worldsQuery.data]);
  const { data: installs } = useQuery({
    queryKey: ['map-installs', buildId],
    queryFn: () => mapInstalls(buildId!),
    enabled: Boolean(buildId),
  });
  const canTexture = Boolean(installs?.current && !installs.current.install.error);

  const worldMode = search.world !== undefined && spec === null;
  // a world without scene-chunk tiles is built by the server: show its dungeon view instead of a map
  const pickedWorld = worlds.find((w) => w.sno === search.world);
  const generated = worldMode && pickedWorld?.scenes === 0;
  const overviewQuery = useQuery({
    queryKey: ['map-world', buildId, search.world],
    queryFn: () => mapWorldOverview(buildId!, search.world!),
    // also behind a world area: its global markers are drawn over the area's own
    enabled:
      Boolean(buildId) &&
      (worldMode ? !generated : spec?.kind === 'world') &&
      (pickedWorld !== undefined || worldsQuery.isFetched),
    staleTime: Infinity,
    retry: false,
  });
  const areaQuery = useQuery({
    queryKey: ['map-area', buildId, spec],
    queryFn: () => mapArea(buildId!, spec!),
    enabled: Boolean(buildId) && spec !== null,
    staleTime: Infinity,
    retry: false,
  });
  const area = areaQuery.data;
  // build progress from the backend while the area is being built
  const [areaEvent, setAreaEvent] = useState<AreaEvent | null>(null);
  const building = areaQuery.isFetching && !area;
  useEffect(() => {
    if (!building) return;
    setAreaEvent(null);
    const want = JSON.stringify(spec);
    let off: (() => void) | undefined;
    let alive = true;
    void onMapAreaEvent((e) => {
      if (e.buildId === buildId && JSON.stringify(e.spec) === want) setAreaEvent(e);
    }).then((u) => (alive ? (off = u) : u()));
    return () => {
      alive = false;
      off?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [building, buildId, JSON.stringify(spec)]);
  const dungeonQuery = useQuery({
    queryKey: ['map-dungeon', buildId, search.world],
    queryFn: () => mapDungeon(buildId!, search.world!),
    enabled: Boolean(buildId) && generated,
    staleTime: Infinity,
    retry: false,
  });
  const fromName = worlds.find((w) => w.sno === search.from)?.name;
  const landing = search.world === undefined && spec === null && search.place === undefined;
  const coverageQuery = useQuery({
    queryKey: ['map-coverage', buildId],
    queryFn: () => mapCoverage(buildId!),
    enabled: Boolean(buildId) && landing,
    staleTime: Infinity,
    retry: false,
  });

  // A found place: alone in the address it is located and the map moves there (replacing the entry, so Back
  // skips it); next to a world its tiles are outlined.
  const placeQuery = useQuery({
    queryKey: ['map-place', buildId, search.place],
    queryFn: () => mapLocatePlace(buildId!, search.place!),
    enabled: Boolean(buildId) && search.place !== undefined,
    staleTime: Infinity,
    retry: false,
  });
  const location = search.place !== undefined ? placeQuery.data : undefined;
  const locating = search.place !== undefined && search.world === undefined && search.scene === undefined;
  useEffect(() => {
    if (!locating || !location) return;
    const target = placeTarget(location);
    if (target) go(target, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locating, location]);
  const mark = useMemo(() => placeMark(location, search.world), [location, search.world]);

  const worldName = worlds.find((w) => w.sno === search.world)?.name;
  useBusyTask(
    locating && placeQuery.isFetching
      ? { title: 'Finding the place' }
      : worldMode && overviewQuery.isFetching && !overviewQuery.data
      ? { title: 'Reading the world', detail: worldName }
      : dungeonQuery.isFetching && !dungeonQuery.data
      ? { title: 'Finding the dungeon’s tiles', detail: worldName }
      : building
        ? {
            title: areaEvent?.stage === 'cached' ? 'Reading the saved map area' : 'Building the map area',
            detail: [
              spec?.kind === 'world'
                ? `${worldName ?? 'World'} · ${spec.nx} × ${spec.ny} tiles`
                : 'One scene, with everything placed in it',
              areaEvent ? areaStep(areaEvent).detail : null,
            ]
              .filter(Boolean)
              .join(' · '),
            progress: areaEvent ? areaStep(areaEvent).progress : null,
          }
        : null,
  );

  const installPath = installs?.current?.install.path ?? null;
  const worldMinimaps = useMinimaps(canTexture ? buildId : null, 64, false, installPath);
  const areaMinimaps = useMinimaps(canTexture ? buildId : null, 128, area?.interior ?? false, installPath);

  // Toggles: what the user changed, on top of each view's defaults.
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const on = useMemo(() => {
    const out: Record<string, boolean> = {};
    const forced = new Set((search.on ?? '').split(',').filter(Boolean));
    for (const t of area?.tags ?? []) out[t.key] = overrides[t.key] ?? (forced.has(t.key) || defaultOn(t, view));
    return out;
  }, [area, overrides, view, search.on]);
  const setOn = (keys: string[], value: boolean) =>
    setOverrides((old) => ({ ...old, ...Object.fromEntries(keys.map((k) => [k, value])) }));
  const [layers, setLayers] = useState<Layers2D>({ minimap: true, outlines: true, scenery: false });
  const [query, setQuery] = useState('');
  const [selectedLabel, setSelectedLabel] = useState<{ key: string; index: number } | null>(null);
  const [near, setNear] = useState<{ query: NearQuery; title: string } | null>(null);
  const [areaHistoryOpen, setAreaHistoryOpen] = useState(false);
  const [extras, setExtras] = useState<Extras3D>({ labels: true, helpers: false, greybox: false });
  const [picked3d, setPicked3d] = useState<{ key: string; picked: Picked | null } | null>(null);
  const areaKey = JSON.stringify(spec);
  const selected = selectedLabel && selectedLabel.key === areaKey ? selectedLabel.index : null;
  const picked =
    view === '3d'
      ? picked3d && picked3d.key === areaKey
        ? picked3d.picked
        : null
      : area && selected !== null
        ? pickedFromLabel(area, selected)
        : null;
  // a global marker picked on a 2D map, for the side panel
  const [pickedGlobal, setPickedGlobal] = useState<{ key: string; m: OverviewMarker } | null>(null);
  const globalKey = spec ? areaKey : `world:${search.world}`;
  const linked = search.gm !== undefined ? (overviewQuery.data?.markers.find((m) => m.index === search.gm) ?? null) : null;
  const global = pickedGlobal && pickedGlobal.key === globalKey ? pickedGlobal.m : linked;
  const pickGlobal = (m: OverviewMarker | null) => {
    setPickedGlobal(m ? { key: globalKey, m } : null);
    if (!m && search.gm !== undefined) go({ gm: undefined }, true);
  };
  const areaGlobals = useMemo(() => {
    const overview = overviewQuery.data;
    if (spec?.kind !== 'world' || !overview || overview.world !== spec.world) return undefined;
    return markersIn(overview.markers, [spec.x0, spec.y0, spec.x0 + spec.nx * TILE, spec.y0 + spec.ny * TILE]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [areaKey, overviewQuery.data]);

  // your pins in the world that is open (world map or world tiles)
  const { layers: pinLayers } = usePinLayers();
  const pinWorld = spec ? (spec.kind === 'world' ? spec.world : undefined) : worldMode ? search.world : undefined;
  const [pickedPin, setPickedPin] = useState<string | null>(null);
  const drawing = useMemo(() => pinDrawing(pinLayers, pinWorld), [pinLayers, pinWorld]);
  const pinsOnMap = useMemo<PinsOnMap | null>(
    () =>
      drawing.marks.length || drawing.lines.length
        ? { drawing, selected: pickedPin, onPick: (m: PinMark | null) => setPickedPin(m?.key ?? null) }
        : null,
    [drawing, pickedPin],
  );
  const pickedMark = pickedPin ? drawing.marks.find((m) => m.key === pickedPin) : undefined;
  const pickedLayer = pickedMark ? pinLayers.find((l) => l.id === pickedMark.layer) : undefined;

  const sceneryQuery = useQuery({
    queryKey: ['map-instances', buildId, spec],
    queryFn: () => mapAreaInstances(buildId!, spec!),
    enabled: Boolean(buildId) && spec !== null && Boolean(area) && view === '2d' && layers.scenery,
    staleTime: Infinity,
    gcTime: 30_000,
    retry: false,
  });
  const staticXY = useMemo(() => {
    const inst = sceneryQuery.data;
    if (!inst || !area || !layers.scenery) return null;
    // base scenery, plus the scenery of tile layers that are turned on
    const shown = new Set(
      area.tags.flatMap((t, i) => (t.key === 'static' || (t.key.startsWith('layer:') && on[t.key]) ? [i] : [])),
    );
    const xy: number[] = [];
    for (let i = 0; i < inst.count; i++) {
      const src = area.sources[inst.sources[i * 11 + 10]];
      if (src && src.actor === 0 && shown.has(src.tag)) xy.push(inst.floats[i * 11], inst.floats[i * 11 + 1]);
    }
    return new Float32Array(xy);
  }, [sceneryQuery.data, area, layers.scenery, on]);

  const q = query.trim().toLowerCase();
  const searchText = useMemo(() => (area ? labelSearchText(area) : []), [area]);
  const matches = useMemo(() => (q ? searchText.filter((t) => t.includes(q)).length : 0), [searchText, q]);

  // kept stable between renders: the 2D view redraws when its pin changes
  const pin = useMemo<[number, number, number | undefined] | null>(
    () => (search.px !== undefined && search.py !== undefined ? [search.px, search.py, search.pz] : null),
    [search.px, search.py, search.pz],
  );
  const pin2 = useMemo<[number, number] | null>(() => pin && [pin[0], pin[1]], [pin]);
  const noPin = { px: undefined, py: undefined, pz: undefined, gm: undefined };
  const setView = (v: MapView) => {
    setPrefs({ lastView: v });
    go({ view: v }, true);
  };
  const pickArea = (x0: number, y0: number, n: number) => go({ x0, y0, n, scene: undefined, ...noPin });
  const pickPlace = (hit: PlaceHit) =>
    go({ place: hit.sno, world: undefined, scene: undefined, x0: undefined, y0: undefined, ...noPin });
  const goSpot = (index: number) => {
    const target = location && placeTarget(location, index);
    if (target) go(target);
  };
  const placeInfo =
    location && search.world !== undefined ? (
      <PlaceInfo
        location={location}
        world={search.world}
        onGo={goSpot}
        onOpen={openEntity}
        onClear={() => go({ place: undefined }, true)}
      />
    ) : null;
  const changeSize = (n: number) => {
    if (spec?.kind === 'world') {
      const a = areaAround(spec.x0 + (spec.nx * TILE) / 2, spec.y0 + (spec.ny * TILE) / 2, n);
      go({ x0: a.x0, y0: a.y0, n: a.n }, true);
    } else go({ n }, true);
  };

  if (!buildId) {
    return (
      <>
        <PageHeader title="Map" description="Every tile, marker and placement of a world, in 2D or 3D." help="page.map" />
        <Body1>
          {builds.length === 0 ? 'Index a build on the Home page first.' : 'No build is ready yet; wait for indexing to finish.'}
        </Body1>
      </>
    );
  }

  const globalZone = global ? zoneKeyOf(global.setName) : undefined;
  const markerCard = global ? (
    <MarkerCard
      marker={global}
      onOpen={openEntity}
      onClose={() => pickGlobal(null)}
      stack={overviewQuery.data ? stackAt(overviewQuery.data.markers, global) : undefined}
      onPick={pickGlobal}
      onNear={
        pinWorld !== undefined
          ? () =>
              setNear({
                query: { world: pinWorld, at: [global.p[0], global.p[1], global.p[2]] },
                title: `global marker #${global.index ?? '?'}`,
              })
          : undefined
      }
      zone={
        spec && globalZone && on[globalZone] !== undefined
          ? { on: on[globalZone], set: (v) => setOn([globalZone], v) }
          : null
      }
      onShowArea={
        !spec && search.world !== undefined
          ? () => {
              const at = placeOnMap(buildId, search.world!, { x: global.p[0], y: global.p[1], z: global.p[2] }, globalZone);
              go({ ...at, build: search.build });
            }
          : undefined
      }
    />
  ) : null;

  const pinSpot = pickedLayer && pickedMark ? pickedLayer.pins[pickedMark.row]?.spot : undefined;
  const pinCard =
    pickedLayer && pickedMark ? (
      <PinCard
        layer={pickedLayer}
        row={pickedMark.row}
        onClose={() => setPickedPin(null)}
        onOpen={openEntity}
        onShowArea={
          pinSpot
            ? () => go({ ...placeOnMap(buildId, pinSpot.world, { x: pinSpot.p[0], y: pinSpot.p[1], z: pinSpot.p[2] }), build: search.build })
            : undefined
        }
        on3d={
          pinSpot
            ? () =>
                go({
                  ...placeOnMap(buildId, pinSpot.world, { x: pinSpot.p[0], y: pinSpot.p[1], z: pinSpot.p[2] }),
                  build: search.build,
                  view: '3d',
                })
            : undefined
        }
        onNear={
          pinSpot
            ? () =>
                setNear({
                  query: { world: pinSpot.world, at: [pinSpot.p[0], pinSpot.p[1], pinSpot.p[2]] },
                  title: pickedMark.label || pinSpot.label,
                })
            : undefined
        }
      />
    ) : null;
  const pinsSection = <PinsSection buildId={buildId} world={pinWorld} />;

  /** The 2D canvas as shown, as a notebook picture. */
  const mapPicture = (caption: string) => async () => {
    const canvas = mapBody.current?.querySelector('canvas');
    const png = canvas ? await canvasPng(canvas) : null;
    if (!png) throw new Error('The map isn’t drawn yet.');
    return [await imageBlock(png, caption)];
  };

  const viewSwitch = (
    <TabList size="small" selectedValue={view} onTabSelect={(_, d) => setView(d.value as MapView)} aria-label="View">
      <Tab value="2d">2D</Tab>
      <Tab value="3d">3D</Tab>
    </TabList>
  );
  const sizePicker = (
    <Select
      aria-label="Area size"
      value={String(size)}
      onChange={(_, d) => changeSize(Number(d.value))}
      style={{ width: '120px' }}
    >
      {SIZES.map((n) => (
        <option key={n} value={n}>
          {n} × {n} tiles
        </option>
      ))}
    </Select>
  );
  const banner = <InstallBanner installs={installs} onSettings={() => void navigate({ to: '/settings' })} />;
  // A link can open the map for another build than the one in the title bar; say which.
  const pinned =
    search.build && search.build !== selectedBuild?.id ? (builds.find((b) => b.id === search.build)?.label ?? search.build) : null;
  const pinnedBadge = pinned && (
    <Badge appearance="outline" title="Opened for this build; pick a build in the title bar to switch">
      {pinned}
    </Badge>
  );

  // ---- an area (world tiles or a scene) ----
  if (spec) {
    return (
      <div className={styles.page}>
        <div className={styles.toolbar}>
          {spec.kind === 'world' ? (
            <Button icon={<ArrowLeftRegular />} onClick={() => go({ x0: undefined, y0: undefined, ...noPin })}>
              {worldName ?? 'World'}
            </Button>
          ) : search.from !== undefined ? (
            <Button
              icon={<ArrowLeftRegular />}
              onClick={() => go({ scene: undefined, on: undefined, world: search.from, from: undefined, ...noPin })}
            >
              {fromName ?? 'Dungeon'}
            </Button>
          ) : (
            <Button
              icon={<ArrowLeftRegular />}
              onClick={() =>
                go({ scene: undefined, world: undefined, x0: undefined, y0: undefined, place: undefined, on: undefined, ...noPin })
              }
            >
              Worlds
            </Button>
          )}
          <Body1 className={styles.title}>{area?.title ?? ''}</Body1>
          {pinnedBadge}
          <div className={styles.spacer} />
          <PlaceFinder buildId={buildId} onPick={pickPlace} />
          {(view === '2d' || canTexture) && (
            <Input
              size="small"
              contentBefore={<SearchRegular />}
              aria-label="Highlight markers"
              placeholder="Highlight markers"
              value={query}
              onChange={(_, d) => setQuery(d.value)}
              contentAfter={q ? <Caption1 className={styles.muted}>{matches.toLocaleString()}</Caption1> : undefined}
            />
          )}
          {spec.kind === 'world' && sizePicker}
          {view === '2d' && area && (
            <AddToNotebook compact newTitle={`Notes on ${area.title}`} make={mapPicture(`${area.title} (2D map)`)} />
          )}
          {viewSwitch}
          <HelpButton topic="map.area" size="small" />
        </div>
        {banner}
        {areaQuery.error && (
          <MessageBar intent="error">
            <MessageBarBody>
              <MessageBarTitle>Couldn't build this area</MessageBarTitle>
              {String(areaQuery.error)}
            </MessageBarBody>
          </MessageBar>
        )}
        {area && (
          <div className={styles.body} ref={mapBody}>
            {view === '2d' ? (
              <AreaMap2D
                rot={!prefs.rawAxes}
                area={area}
                minimaps={areaMinimaps}
                on={on}
                showMinimap={layers.minimap && canTexture}
                showOutlines={layers.outlines}
                staticXY={staticXY}
                query={q}
                selected={selected}
                onSelect={(i) => setSelectedLabel(i === null ? null : { key: areaKey, index: i })}
                worldName={worldName}
                pin={pin2}
                place={spec.kind === 'world' ? mark : null}
                globals={areaGlobals}
                selectedGlobal={global?.index ?? null}
                onPickGlobal={pickGlobal}
                pins={spec.kind === 'world' ? pinsOnMap : null}
              />
            ) : canTexture ? (
              <Suspense
                fallback={
                  <div className={styles.placeholder}>
                    <Spinner label="Starting the 3D view" />
                  </div>
                }
              >
                <Map3D
                  buildId={buildId}
                  area={area}
                  on={on}
                  labels={extras.labels}
                  helpers={extras.helpers}
                  greybox={extras.greybox}
                  query={q}
                  quality={prefs.quality}
                  drawDistance={prefs.drawDistance}
                  onPick={(p) => setPicked3d({ key: areaKey, picked: p })}
                  pin={pin && [pin[0], pin[1], pin[2] ?? 0]}
                />
              </Suspense>
            ) : (
              <div className={styles.placeholder}>
                <div className={styles.identify}>
                  <Body1>
                    The 3D view needs a Diablo IV install (live or PTR) matching this build: models, textures and ground
                    heights are read from it. The install is only read, never changed.
                  </Body1>
                  <div>
                    <Button onClick={() => void navigate({ to: '/settings' })}>Map settings</Button>{' '}
                    <Button appearance="subtle" onClick={() => setView('2d')}>
                      Show in 2D
                    </Button>
                  </div>
                </div>
              </div>
            )}
            <AreaPanel
              area={area}
              view={view}
              on={on}
              setOn={setOn}
              layers={layers}
              setLayers={setLayers}
              extras={extras}
              setExtras={setExtras}
              canTexture={canTexture}
              picked={picked}
              onOpen={openEntity}
              onNear={
                picked
                  ? () =>
                      setNear({
                        query: {
                          ...(spec.kind === 'world' ? { world: spec.world } : { scene: spec.scene }),
                          at: [picked.p[0], picked.p[1], picked.p[2]],
                          ...(picked.set !== 0 && picked.actor !== 0 && picked.nid !== undefined
                            ? { anchorSet: picked.set, anchorNid: picked.nid }
                            : {}),
                        },
                        title: picked.title,
                      })
                  : undefined
              }
              pin={pin}
              onClearPin={() => go(noPin, true)}
              rot={!prefs.rawAxes}
              setRot={(v) => setPrefs({ rawAxes: !v })}
              bottom={spec.kind === 'world' ? pinsSection : null}
              top={
                <>
                  {spec.kind === 'world' ? placeInfo : null}
                  {markerCard}
                  {pinCard}
                  {spec.kind === 'world' && (
                    <Button size="small" icon={<HistoryRegular />} onClick={() => setAreaHistoryOpen(true)} data-help="map-area-history">
                      History of this area
                    </Button>
                  )}
                </>
              }
            />
          </div>
        )}
        {areaHistoryOpen && area && spec.kind === 'world' && (
          <AreaHistoryDialog
            buildId={buildId}
            place={{ world: spec.world, bounds: [area.bounds[0], area.bounds[1], area.bounds[2], area.bounds[3]] }}
            onClose={() => setAreaHistoryOpen(false)}
          />
        )}
        {near && buildId && (
          <NearSpotDialog buildId={buildId} query={near.query} title={near.title} onClose={() => setNear(null)} onOpen={openEntity} />
        )}
      </div>
    );
  }

  // ---- a world the server builds from tiles ----
  if (generated) {
    const dungeon = dungeonQuery.data;
    const openTile = (t: InteriorTile) =>
      go({
        scene: t.scene.sno,
        from: search.world,
        world: undefined,
        on: t.layer ? `layer:${t.layer}` : undefined,
        place: undefined,
        ...noPin,
      });
    const showEntrance = (e: Entrance) => {
      if (!e.fromWorld || !e.pos) return;
      const at = placeOnMap(buildId, e.fromWorld.sno, { x: e.pos[0], y: e.pos[1], z: e.pos[2] }, zoneKeyOf(e.set?.name));
      const gm = e.kind === 'globalMarker' && e.index != null ? e.index : undefined;
      void navigate({ to: '/map', search: { ...at, gm, build: search.build, view: search.view } });
    };
    return (
      <div className={styles.page}>
        <div className={styles.toolbar}>
          <WorldPicker worlds={worlds} value={search.world} onPick={(world) => go({ world, place: undefined })} />
          <Button appearance="subtle" icon={<DocumentRegular />} onClick={() => openEntity(search.world!)}>
            Open file
          </Button>
          {pinnedBadge}
          <div className={styles.spacer} />
          <PlaceFinder buildId={buildId} onPick={pickPlace} />
          <HelpButton topic="map.dungeon" size="small" />
        </div>
        {dungeon && (
          <Caption1 className={styles.muted}>
            Generated world{dungeon.layoutType !== null ? ` (layout type ${dungeon.layoutType})` : ''}: no fixed tiles
            {dungeon.subzone ? ` · zone ${dungeon.subzone.name}` : ''}
          </Caption1>
        )}
        {dungeonQuery.error && (
          <MessageBar intent="error">
            <MessageBarBody>
              <MessageBarTitle>Couldn't read this world</MessageBarTitle>
              {String(dungeonQuery.error)}
            </MessageBarBody>
          </MessageBar>
        )}
        {dungeon && (
          <DungeonView dungeon={dungeon} onOpenTile={openTile} onOpenEntity={openEntity} onShowEntrance={showEntrance} />
        )}
      </div>
    );
  }

  // ---- a whole world ----
  if (worldMode) {
    const overview = overviewQuery.data;
    return (
      <div className={styles.page}>
        <div className={styles.toolbar}>
          <WorldPicker worlds={worlds} value={search.world} onPick={(world) => go({ world, place: undefined })} />
          {worldName && (
            <Button appearance="subtle" icon={<DocumentRegular />} onClick={() => openEntity(search.world!)}>
              Open file
            </Button>
          )}
          {pinnedBadge}
          <div className={styles.spacer} />
          <PlaceFinder buildId={buildId} onPick={pickPlace} />
          {sizePicker}
          {overviewQuery.data && (
            <AddToNotebook
              compact
              newTitle={`Notes on ${overviewQuery.data.name}`}
              make={mapPicture(`${overviewQuery.data.name} (world map)`)}
            />
          )}
          {viewSwitch}
          <HelpButton topic="map.world" size="small" />
        </div>
        {banner}
        {overviewQuery.error && (
          <MessageBar intent="error">
            <MessageBarBody>
              <MessageBarTitle>Couldn't read this world</MessageBarTitle>
              {String(overviewQuery.error)}
            </MessageBarBody>
          </MessageBar>
        )}
        {overview && (
          <div className={styles.body} ref={mapBody}>
            <WorldMap2D
              rot={!prefs.rawAxes}
              showRegions={prefs.regions}
              overview={overview}
              minimaps={worldMinimaps}
              areaSize={size}
              onPickArea={pickArea}
              place={mark}
              placeKey={String(search.place)}
              selectedGlobal={global?.index ?? null}
              onPickGlobal={pickGlobal}
              pins={pinsOnMap}
            />
            <aside className={styles.panel} aria-label="World">
              {placeInfo}
              {markerCard}
              {pinCard}
              <Section title={overview.name}>
                <Caption1 className={styles.muted}>
                  {overview.tiles.length.toLocaleString()} tiles · {overview.markers.length.toLocaleString()} global markers
                </Caption1>
              </Section>
              <Section title="Show">
                <Toggle
                  label="Game orientation (45°)"
                  title="Turn the map like the in-game map; off shows raw world axes (x right, y up)"
                  checked={!prefs.rawAxes}
                  onChange={(v) => setPrefs({ rawAxes: !v })}
                />
                <Toggle
                  label="Territory outlines"
                  count={overview.regions?.length ?? 0}
                  disabled={!overview.regions?.length}
                  title="The world's region boundaries (arRegionBoundaries)"
                  checked={prefs.regions}
                  onChange={(v) => setPrefs({ regions: v })}
                />
              </Section>
              <Body1>
                Click a global marker for its details, or anywhere else to open the {size} × {size} tiles around that
                point{view === '3d' ? ' in 3D (one area at a time).' : '.'}
              </Body1>
              <Section title="Global markers">
                {Object.entries(MARKER_COLOURS).map(([kind, colour]) => (
                  <div key={kind} className={styles.legend}>
                    <span className={styles.dot} style={{ backgroundColor: colour }} />
                    <Caption1>
                      {kind} · {overview.markers.filter((m) => m.data === kind).length.toLocaleString()}
                    </Caption1>
                  </div>
                ))}
              </Section>
              {pinsSection}
              {worldMinimaps.unavailable && (
                <Caption1 className={styles.muted}>Minimaps not shown: {worldMinimaps.unavailable}</Caption1>
              )}
            </aside>
          </div>
        )}
        {near && buildId && (
          <NearSpotDialog buildId={buildId} query={near.query} title={near.title} onClose={() => setNear(null)} onOpen={openEntity} />
        )}
      </div>
    );
  }

  // ---- nothing picked yet (or a place being located) ----
  const biggest = [...worlds].sort((a, b) => b.scenes - a.scenes).slice(0, 12);
  const placeProblem = !locating
    ? null
    : placeQuery.error
      ? String(placeQuery.error)
      : location && !placeTarget(location)
        ? `“${placeTitle(location.place)}” isn’t on any world map in this build: no world tile or global marker uses it.`
        : null;
  return (
    <div className={styles.page}>
      <PageHeader
        title="Map"
        help="page.map"
        description="Every tile, marker and placement of a world, including places players can't reach. Find a place by name, or pick a world to see it whole, then click to open an area in 2D or 3D."
      />
      <section>
        <div className={styles.toolbar}>
          <PlaceFinder buildId={buildId} onPick={pickPlace} wide />
          <div className={styles.spacer} />
          {viewSwitch}
        </div>
        <Caption1 as="p" block className={mergeClasses(styles.muted, styles.sectionHint)}>
          Type a town, zone, dungeon or area name as it shows in game, its internal name, or an SNO id. The map opens
          on it with its tiles outlined in gold.
        </Caption1>
        {placeProblem && (
          <MessageBar intent="warning">
            <MessageBarBody>{placeProblem}</MessageBarBody>
            {location && (
              <MessageBarActions>
                <Button size="small" onClick={() => openEntity(location.place.sno)}>
                  Open file
                </Button>
              </MessageBarActions>
            )}
          </MessageBar>
        )}
      </section>
      {banner}
      <section>
        <Subtitle2 as="h2" block>
          Worlds
        </Subtitle2>
        <Caption1 as="p" block className={mergeClasses(styles.muted, styles.sectionHint)}>
          Open a whole world, then click where you want to look.
        </Caption1>
        <WorldPicker worlds={worlds} value={undefined} onPick={(world) => go({ world, place: undefined })} />
        <Caption1 as="p" block className={mergeClasses(styles.muted, styles.sectionHint)}>
          {coverageQuery.data ? coverageLine(coverageQuery.data) : coverageQuery.isFetching ? 'Counting what the map covers…' : ''}{' '}
          {coverageQuery.data && (
            <Button
              size="small"
              appearance="transparent"
              onClick={() => void navigate({ to: '/detective', search: { tool: 'coverage', build: buildId } })}
            >
              Map coverage report
            </Button>
          )}
        </Caption1>
      </section>
      {biggest.length > 0 && (
        <section>
          <Subtitle2 as="h2" block className={styles.sectionHint}>
            Largest worlds
          </Subtitle2>
          <div className={styles.picks}>
            {biggest.map((w) => (
              <Button key={w.sno} className={mergeClasses('hc-name', styles.pick)} onClick={() => go({ world: w.sno })}>
                <span>{w.name}</span>
                <Caption1 className={styles.muted}>{w.scenes.toLocaleString()}</Caption1>
              </Button>
            ))}
          </div>
        </section>
      )}
      {worldsQuery.isSuccess && worlds.length === 0 && <Body1>This build has no worlds with tiles.</Body1>}
      <section>
        <Subtitle2 as="h2" block>
          Scenes
        </Subtitle2>
        <Caption1 as="p" block className={mergeClasses(styles.muted, styles.sectionHint)}>
          Dungeon rooms and arenas that aren't part of an open world open on their own.
        </Caption1>
        <SceneOpener
          buildId={buildId}
          onScene={(scene) => go({ scene, world: undefined, x0: undefined, y0: undefined, place: undefined })}
          onPlace={(place) => go({ place, scene: undefined, world: undefined, x0: undefined, y0: undefined, ...noPin })}
        />
      </section>
    </div>
  );
}
