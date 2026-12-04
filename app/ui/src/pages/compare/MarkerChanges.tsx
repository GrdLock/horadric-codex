// Marker-level changes: what was placed, removed, moved or changed inside modified marker sets, and every global
// marker (entrance, waypoint, cache) added, removed or changed. The gameplay view hides lights, decals, effects,
// fog, plain spawn locations, prefab fade/look overrides, baked mesh data and scale tweaks.
import { useState, type ReactNode } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  makeStyles,
  mergeClasses,
  Spinner,
  Subtitle2,
  Switch,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import { MapRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  compareGlobalMarkers,
  compareMarkerFile,
  compareMarkers,
  type FieldChange,
  type GmChange,
  type GmKind,
  type MarkerDiff,
  type V3,
} from '../../api';
import { formatCount } from '../../format';
import { zoneKeyOf } from '../../map/globals';
import { placeOnMap } from '../../map/links';

const useStyles = makeStyles({
  scroll: { overflow: 'auto', flex: '1 1 auto', minHeight: 0, padding: '4px 8px 8px' },
  muted: { color: tokens.colorNeutralForeground3 },
  section: { display: 'flex', flexDirection: 'column', gap: '6px' },
  sectionHead: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', padding: '10px 2px 2px' },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '3px',
    padding: '8px 10px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  setCard: { cursor: 'pointer', ':hover': { backgroundColor: tokens.colorSubtleBackgroundPressed } },
  selected: { outline: `2px solid ${tokens.colorBrandStroke1}`, outlineOffset: '-2px' },
  line: { display: 'flex', alignItems: 'baseline', gap: '6px', minWidth: 0, flexWrap: 'wrap' },
  name: { fontWeight: tokens.fontWeightSemibold, wordBreak: 'break-word' },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, wordBreak: 'break-word' },
  entry: { display: 'flex', alignItems: 'baseline', gap: '6px', minWidth: 0 },
  entryText: { minWidth: 0, flex: '1 1 auto' },
  sign: { fontFamily: tokens.fontFamilyMonospace, width: '14px', flexShrink: 0, textAlign: 'center' },
  add: { color: tokens.colorPaletteGreenForeground2 },
  del: { color: tokens.colorPaletteRedForeground2 },
  chg: { color: tokens.colorPaletteBlueForeground2 },
  rows: { display: 'flex', flexDirection: 'column', gap: '1px', paddingLeft: '20px' },
});

export function formatPos(p: V3): string {
  return p.map((v) => (Math.round(v * 10) / 10).toString()).join(', ');
}

function positions(at: V3[], max = 4): string {
  const shown = at.slice(0, max).map((p) => `(${formatPos(p)})`);
  return shown.join(' ') + (at.length > max ? ` and ${formatCount(at.length - max)} more` : '');
}

function rowText(r: FieldChange): string {
  if (!r.old) return `${r.path}: added ${r.new}`;
  if (!r.new) return `${r.path}: removed ${r.old}`;
  return `${r.path}: ${r.old} → ${r.new}`;
}

/** The changes of one marker set: layer settings, objects added and removed, markers changed. */
export function MarkerDiffView({ diff, limit }: { diff: MarkerDiff; limit?: number }) {
  const styles = useStyles();
  const entries: ReactNode[] = [];
  diff.top.forEach((r, i) =>
    entries.push(
      <div key={`t${i}`} className={styles.entry}>
        <span className={mergeClasses(styles.sign, styles.chg)}>≈</span>
        <span className={mergeClasses(styles.mono, styles.entryText)}>
          <Caption1 className={styles.muted}>set </Caption1>
          {rowText(r)}
        </span>
      </div>,
    ),
  );
  diff.added.forEach((p, i) =>
    entries.push(
      <div key={`a${i}`} className={styles.entry}>
        <span className={mergeClasses(styles.sign, styles.add)}>+</span>
        <span className={mergeClasses(styles.mono, styles.entryText)}>
          {p.name} ×{p.at.length} <span className={styles.muted}>at {positions(p.at)}</span>
        </span>
      </div>,
    ),
  );
  diff.removed.forEach((p, i) =>
    entries.push(
      <div key={`r${i}`} className={styles.entry}>
        <span className={mergeClasses(styles.sign, styles.del)}>−</span>
        <span className={mergeClasses(styles.mono, styles.entryText)}>
          {p.name} ×{p.at.length} <span className={styles.muted}>at {positions(p.at)}</span>
        </span>
      </div>,
    ),
  );
  diff.changed.forEach((c, i) =>
    entries.push(
      <div key={`c${i}`}>
        <div className={styles.entry}>
          <span className={mergeClasses(styles.sign, styles.chg)}>~</span>
          <span className={mergeClasses(styles.mono, styles.entryText)}>
            {c.name}{' '}
            <span className={styles.muted}>
              at ({formatPos(c.at)}){c.to ? ` → (${formatPos(c.to)})` : ''}
            </span>
          </span>
        </div>
        <div className={styles.rows}>
          {c.rows.map((r, j) => (
            <span key={j} className={styles.mono}>
              {rowText(r)}
            </span>
          ))}
        </div>
      </div>,
    ),
  );
  const shown = limit !== undefined ? entries.slice(0, limit) : entries;
  return (
    <>
      {shown}
      {shown.length < entries.length && (
        <Caption1 className={styles.muted}>and {formatCount(entries.length - shown.length)} more</Caption1>
      )}
    </>
  );
}

function counts(d: MarkerDiff): string {
  const parts = [];
  const added = d.added.reduce((n, p) => n + p.at.length, 0);
  const removed = d.removed.reduce((n, p) => n + p.at.length, 0);
  if (added) parts.push(`${formatCount(added)} added`);
  if (removed) parts.push(`${formatCount(removed)} removed`);
  if (d.changed.length) parts.push(`${formatCount(d.changed.length)} changed`);
  if (d.top.length) parts.push(`${formatCount(d.top.length)} set ${d.top.length === 1 ? 'setting' : 'settings'}`);
  return parts.join(' · ');
}

/** The markers section of a MarkerSet's diff. */
export function MarkerSection({ a, b, changeId }: { a: string; b: string; changeId: number }) {
  const styles = useStyles();
  const [all, setAll] = useState(false);
  const { data } = useQuery({
    queryKey: ['compareMarkerFile', a, b, changeId],
    queryFn: () => compareMarkerFile(a, b, changeId),
  });
  if (!data) return null;
  if (data.pending) {
    return (
      <section className={styles.section}>
        <Subtitle2>Markers</Subtitle2>
        <Body1 className={styles.muted}>
          The markers of this set haven't been compared yet. They are compared after the field diff (Diff fields).
        </Body1>
      </section>
    );
  }
  const d = data.diff;
  const shown = all ? d : gameplayView(d, data.hidden);
  const empty = shown.top.length + shown.added.length + shown.removed.length + shown.changed.length === 0;
  return (
    <section className={styles.section}>
      <div className={styles.sectionHead} style={{ padding: 0 }}>
        <Subtitle2>Markers</Subtitle2>
        <Caption1 className={styles.muted}>
          {formatCount(d.markersA)} → {formatCount(d.markersB)} markers
          {d.moved ? ` · ${formatCount(d.moved)} moved` : ''}
        </Caption1>
        {data.hidden > 0 && (
          <Switch
            checked={all}
            onChange={(_, s) => setAll(s.checked)}
            label={`Show lights, decals, effects and baked data (${formatCount(data.hidden)})`}
          />
        )}
      </div>
      {data.error && <Body1>Couldn't compare the markers: {data.error}</Body1>}
      {empty ? (
        <Body1 className={styles.muted}>
          {data.hidden > 0
            ? 'No gameplay change: only lights, decals, effects, spawn locations or baked data changed.'
            : 'No marker was added, removed or changed (IDs, hashes and positions within 0.5 aside).'}
        </Body1>
      ) : (
        <MarkerDiffView diff={shown} />
      )}
    </section>
  );
}

// The page asks the backend for the gameplay view of a whole report; for one file the full diff comes back with the
// count of hidden entries, and the same rules run here.
const TOP_HIDDEN = ['.arPrefabDataInfo', '.__payloadOverride__', '.dwMarkerSetFlags', '.ptMergedMsgTriggeredEvents'];
const VISUAL_GROUPS = new Set(['Light', 'FogVolume', 'Particle', 'EffectGroup']);
const ROW_HIDDEN = [
  '.vecScale.',
  'flAngleThreshold',
  'tInstanceData',
  'arIndices',
  'arAtlasTextures',
  '.dataOffset',
  '.dataSize',
  'unk_615a884',
  'ptRunTimeMaterialValues',
];

function topHidden(path: string): boolean {
  return TOP_HIDDEN.some((p) => {
    if (!path.startsWith(p)) return false;
    const rest = path.slice(p.length);
    return rest === '' || rest.startsWith('.') || rest.startsWith('[');
  });
}

function rowHidden(path: string): boolean {
  return path.startsWith('.tPrefabData.') || ROW_HIDDEN.some((p) => path.includes(p));
}

/** Mirrors `markerdiff::gameplay_only`. */
export function gameplayView(d: MarkerDiff, hidden = 1): MarkerDiff {
  if (hidden === 0) return d;
  const placed = (name: string) => name.startsWith('Actor:') || name.startsWith('MarkerSet:');
  return {
    ...d,
    top: d.top.filter((r) => !topHidden(r.path)),
    added: d.added.filter((p) => placed(p.name)),
    removed: d.removed.filter((p) => placed(p.name)),
    changed: d.changed
      .filter((c) => !VISUAL_GROUPS.has(c.name.split(':')[0]))
      .map((c) => ({ ...c, rows: c.rows.filter((r) => !rowHidden(r.path)) }))
      .filter((c) => c.rows.length > 0),
  };
}

const GM_KIND: Record<GmKind, { label: string; color: 'success' | 'danger' | 'informative' | 'subtle' }> = {
  added: { label: 'added', color: 'success' },
  removed: { label: 'removed', color: 'danger' },
  changed: { label: 'changed', color: 'informative' },
  other: { label: 'other fields', color: 'subtle' },
};

export const GM_FIELD: Record<string, string> = {
  actor: 'actor',
  world: 'world',
  enable: 'enabled by',
  dest: 'leads to',
  archetype: 'dungeon type',
  visibility: 'visible when',
  gizmo: 'usable when',
  objective: 'objective quest',
  flags: 'feature flags',
  hiddenIcon: 'hidden map icon',
  pos: 'position',
};

/** Whether a global marker change matches the filter text: its number (#N or N), marker set, actor, world,
 * destination, dungeon type or condition names. */
export function gmMatches(change: GmChange, text: string | undefined): boolean {
  const q = (text ?? '').trim().toLowerCase();
  if (!q) return true;
  const e = change.entry;
  const num = q.replace(/^#/, '');
  if (/^\d+$/.test(num) && String(e.index) === num) return true;
  const values = [e.markerSet, e.actor, e.world, e.dest, e.archetype, e.enable, e.visibility, e.gizmo, e.objective];
  for (const f of change.fields) values.push(f.old, f.new);
  return values.some((v) => v?.toLowerCase().includes(q));
}

function GlobalMarkerRow({ change, build }: { change: GmChange; build: string }) {
  const styles = useStyles();
  const navigate = useNavigate();
  const e = change.entry;
  const kind = GM_KIND[change.kind];
  const facts = [
    e.actor && `actor ${e.actor}`,
    e.dest && `leads to ${e.dest}`,
    change.kind !== 'changed' && e.enable && `enabled by ${e.enable}`,
    change.kind !== 'changed' && e.visibility && `visible when ${e.visibility}`,
  ].filter(Boolean);
  return (
    <div className={styles.card}>
      <div className={styles.line}>
        <Badge size="small" appearance="tint" color={kind.color}>
          {kind.label}
        </Badge>
        <Caption1 className={styles.mono}>#{e.index}</Caption1>
        <span className={styles.name}>{e.markerSet ?? 'No marker set'}</span>
        {e.pos && <Caption1 className={styles.muted}>({formatPos(e.pos)})</Caption1>}
        {e.pos && e.worldSno !== null && change.kind !== 'removed' && (
          <Tooltip content="Show on map" relationship="label">
            <Button
              size="small"
              appearance="transparent"
              icon={<MapRegular />}
              onClick={() =>
                void navigate({
                  to: '/map',
                  search: placeOnMap(
                    build,
                    e.worldSno!,
                    { x: e.pos![0], y: e.pos![1], z: e.pos![2] },
                    zoneKeyOf(e.markerSet),
                  ),
                })
              }
            />
          </Tooltip>
        )}
      </div>
      <Caption1 className={styles.muted}>{facts.join(' · ')}</Caption1>
      {change.fields.map((f) => (
        <span key={f.field} className={styles.mono}>
          {GM_FIELD[f.field] ?? f.field}: {f.old ?? '—'} → {f.new ?? '—'}
        </span>
      ))}
    </div>
  );
}

function GlobalMarkers({ a, b, text }: { a: string; b: string; text: string | undefined }) {
  const styles = useStyles();
  const [open, setOpen] = useState(true);
  const { data, isLoading, error } = useQuery({
    queryKey: ['compareGlobalMarkers', a, b],
    queryFn: () => compareGlobalMarkers(a, b),
  });
  const shown = data?.changes.filter((c) => gmMatches(c, text)) ?? [];
  const filtered = Boolean(text?.trim());
  return (
    <section className={styles.section} aria-label="Global markers">
      <div className={styles.sectionHead}>
        <Subtitle2>Global markers</Subtitle2>
        {data && (
          <Caption1 className={styles.muted}>
            {formatCount(data.entriesA)} → {formatCount(data.entriesB)} entries · {formatCount(data.changes.length)}{' '}
            changed{filtered ? ` · ${formatCount(shown.length)} match the filter` : ''}
          </Caption1>
        )}
        {data && data.changes.length > 0 && (
          <Button size="small" appearance="subtle" onClick={() => setOpen(!open)}>
            {open ? 'Hide' : 'Show'}
          </Button>
        )}
      </div>
      {isLoading && <Spinner size="tiny" label="Reading global_markers in both builds…" />}
      {error && <Body1>{String(error)}</Body1>}
      {data && data.changes.length === 0 && (
        <Body1 className={styles.muted}>No entrance, waypoint or cache changed.</Body1>
      )}
      {data && data.changes.length > 0 && filtered && shown.length === 0 && (
        <Body1 className={styles.muted}>No global marker change matches “{text?.trim()}”.</Body1>
      )}
      {open && shown.map((c) => <GlobalMarkerRow key={`${c.kind}-${c.entry.index}`} change={c} build={b} />)}
    </section>
  );
}

const SETS_PAGE = 80;

/** The Markers view of the Compare page. */
export function MarkersView({
  a,
  b,
  text,
  all,
  onAll,
  selected,
  onSelect,
}: {
  a: string;
  b: string;
  text: string | undefined;
  all: boolean;
  onAll: (all: boolean) => void;
  selected: number | undefined;
  onSelect: (id: number) => void;
}) {
  const styles = useStyles();
  const [shown, setShown] = useState(SETS_PAGE);
  const { data, isLoading, error } = useQuery({
    queryKey: ['compareMarkers', a, b, all, text ?? ''],
    queryFn: () => compareMarkers(a, b, all, text),
  });
  return (
    <div className={styles.scroll}>
      <GlobalMarkers a={a} b={b} text={text} />
      <section className={styles.section} aria-label="Marker sets" data-help="compare-marker-sets">
        <div className={styles.sectionHead}>
          <Subtitle2>Marker sets</Subtitle2>
          {data && (
            <Caption1 className={styles.muted}>
              {formatCount(data.sets.length)} of {formatCount(data.compared)} modified sets
              {data.pending > 0 ? ` · ${formatCount(data.pending)} not compared yet` : ''}
            </Caption1>
          )}
        </div>
        <Switch
          checked={all}
          onChange={(_, d) => onAll(d.checked)}
          label="Show lights, decals, effects and baked data"
        />
        {isLoading && <Spinner size="tiny" label="Loading marker changes…" />}
        {error && <Body1>{String(error)}</Body1>}
        {data && data.compared === 0 && (
          <Body1 className={styles.muted}>
            Markers are compared after the field diff. Run it (Diff fields) to see what was placed or removed.
          </Body1>
        )}
        {data && data.compared > 0 && data.sets.length === 0 && (
          <Body1 className={styles.muted}>No marker set has {all ? 'marker' : 'gameplay'} changes.</Body1>
        )}
        {data?.sets.slice(0, shown).map((s) => (
          <div
            key={s.id}
            role="button"
            tabIndex={0}
            aria-pressed={s.id === selected}
            className={mergeClasses(styles.card, styles.setCard, s.id === selected && styles.selected)}
            onClick={() => onSelect(s.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelect(s.id);
              }
            }}
          >
            <div className={styles.line}>
              <span className={styles.name}>{s.name}</span>
              <Caption1 className={styles.muted}>{counts(s.diff)}</Caption1>
            </div>
            <MarkerDiffView diff={s.diff} limit={4} />
          </div>
        ))}
        {data && shown < data.sets.length && (
          <Button size="small" onClick={() => setShown(shown + SETS_PAGE)}>
            Show more ({formatCount(data.sets.length - shown)} left)
          </Button>
        )}
      </section>
    </div>
  );
}
