// Change patterns: the files with real changes grouped by what changed in them (their first five real rows), so a
// change made to many files at once shows up as one entry. Clicking a file opens its diff next to the list.
import { useState } from 'react';
import { Badge, Body1, Button, Caption1, makeStyles, mergeClasses, Spinner, tokens } from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { MapRegular } from '@fluentui/react-icons';
import { useNavigate } from '@tanstack/react-router';
import {
  compareGmPatterns,
  compareNoisePatterns,
  comparePatterns,
  type DiffKind,
  type GmBrief,
  type NoisePattern,
  type OddOne,
  type Pattern,
  type PatternQuery,
} from '../../api';
import { zoneKeyOf } from '../../map/globals';
import { placeOnMap } from '../../map/links';
import { GM_FIELD } from './MarkerChanges';
import { formatCount } from '../../format';
import { groupColor } from '../../groups';

const useStyles = makeStyles({
  scroll: { overflow: 'auto', flex: '1 1 auto', minHeight: 0, padding: '4px 8px 8px' },
  muted: { color: tokens.colorNeutralForeground3 },
  groupHead: { display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 2px 4px' },
  dot: { width: '9px', height: '9px', borderRadius: '50%', flexShrink: 0 },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: '8px 10px',
    marginBottom: '6px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  cardHead: { display: 'flex', alignItems: 'center', gap: '8px' },
  part: { display: 'flex', alignItems: 'baseline', gap: '6px', minWidth: 0 },
  mono: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  path: { flexShrink: 0, maxWidth: '45%' },
  values: { flex: '1 1 auto' },
  files: { display: 'flex', flexWrap: 'wrap', gap: '2px 4px', marginTop: '2px' },
  file: {
    padding: '1px 6px',
    border: 'none',
    borderRadius: tokens.borderRadiusSmall,
    background: 'none',
    color: tokens.colorBrandForegroundLink,
    font: 'inherit',
    fontSize: tokens.fontSizeBase200,
    cursor: 'pointer',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundPressed, textDecorationLine: 'underline' },
  },
  fileSelected: { backgroundColor: tokens.colorSubtleBackgroundSelected, color: tokens.colorNeutralForeground1 },
  noiseHead: { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 2px 4px' },
  odd: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: '8px 10px',
    marginBottom: '6px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    borderLeft: `3px solid ${tokens.colorPaletteMarigoldBorderActive}`,
  },
  entries: { display: 'flex', flexWrap: 'wrap', gap: '2px 10px' },
});

const SIBLING_LABEL: Record<OddOne['siblingKey'], string> = {
  actor: 'same actor',
  markerSetFamily: 'same marker-set family',
  dungeonType: 'same dungeon type',
  sameChange: 'same change',
};

function gmName(e: GmBrief): string {
  return `#${e.index} ${e.markerSet ?? 'no marker set'}${e.dest ? ` → ${e.dest}` : ''}`;
}

function fieldChange(field: string, old: string | null, next: string | null): string {
  return `${GM_FIELD[field] ?? field}: ${old || '∅'} → ${next || '∅'}`;
}

function MapButton({ build, entry }: { build: string; entry: GmBrief }) {
  const navigate = useNavigate();
  if (!entry.pos || entry.worldSno === null) return null;
  const [x, y, z] = entry.pos;
  return (
    <Button
      size="small"
      appearance="transparent"
      icon={<MapRegular />}
      aria-label={`Show #${entry.index} on map`}
      onClick={() =>
        void navigate({ to: '/map', search: placeOnMap(build, entry.worldSno!, { x, y, z }, zoneKeyOf(entry.markerSet)) })
      }
    />
  );
}

/** Global marker changes grouped by field, with the odd ones out first: a marker that didn't get a change most
 * of its siblings (same actor, marker-set family, dungeon type or change) got. */
function GlobalMarkerPatterns({ a, b, text }: { a: string; b: string; text: string | undefined }) {
  const styles = useStyles();
  const { data, isLoading, error } = useQuery({
    queryKey: ['compareGmPatterns', a, b, text ?? ''],
    queryFn: () => compareGmPatterns(a, b, text),
  });
  if (isLoading) return <Spinner size="tiny" label="Reading global_markers in both builds…" />;
  if (error) return <Caption1>{String(error)}</Caption1>;
  if (!data || (data.patterns.length === 0 && data.odd.length === 0)) return null;
  return (
    <section aria-label="Global marker patterns">
      <div className={styles.groupHead}>
        <span className={styles.dot} style={{ backgroundColor: groupColor('Global') }} />
        <Body1>Global markers</Body1>
        <Caption1 className={styles.muted}>
          {formatCount(data.changed)} changed · {formatCount(data.patterns.length)} patterns
          {data.odd.length > 0 ? ` · ${formatCount(data.odd.length)} odd ones out` : ''}
        </Caption1>
      </div>
      {data.odd.map((o) => (
        <div
          key={`${o.entry.index}-${o.field}`}
          className={styles.odd}
          aria-label={`Odd one out: #${o.entry.index} ${o.field}`}
        >
          <div className={styles.cardHead}>
            <Badge appearance="tint" color="warning" size="small">
              Odd one out
            </Badge>
            <Body1>{gmName(o.entry)}</Body1>
            <MapButton build={b} entry={o.entry} />
          </div>
          <Caption1>
            {formatCount(o.changed)} of {formatCount(o.siblings)} siblings ({SIBLING_LABEL[o.siblingKey]}{' '}
            {o.siblingValue}) changed {fieldChange(o.field, o.old, o.new)}; this one didn't
            {o.own.length > 0 ? ` (it changed ${o.own.map((f) => GM_FIELD[f.field] ?? f.field).join(', ')})` : ''}.
          </Caption1>
          <div className={styles.entries}>
            {o.others.map((e) => (
              <Caption1 key={e.index} className={styles.muted}>
                {gmName(e)}
              </Caption1>
            ))}
            {o.changed > o.others.length && (
              <Caption1 className={styles.muted}>and {formatCount(o.changed - o.others.length)} more</Caption1>
            )}
          </div>
        </div>
      ))}
      {data.patterns.map((p) => (
        <div key={p.signature} className={styles.card} title={p.signature}>
          <div className={styles.cardHead}>
            <Badge appearance="tint" color="brand" size="small">
              {formatCount(p.entries.length)} {p.entries.length === 1 ? 'marker' : 'markers'}
            </Badge>
          </div>
          {p.fields.map((f) => (
            <div key={f.field} className={styles.part}>
              <Badge appearance="outline" size="small" color="informative">
                changed
              </Badge>
              <span className={mergeClasses(styles.mono, styles.values)}>{fieldChange(f.field, f.old, f.new)}</span>
            </div>
          ))}
          <div className={styles.entries}>
            {p.entries.map((e) => (
              <span key={e.index} className={styles.part}>
                <Caption1 className={styles.muted}>{gmName(e)}</Caption1>
                <MapButton build={b} entry={e} />
              </span>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

const KIND_LABEL: Record<DiffKind, string> = { add: 'added', del: 'removed', chg: 'changed', type: 'type' };
const KIND_COLOR: Record<DiffKind, 'success' | 'danger' | 'warning' | 'informative'> = {
  add: 'success',
  del: 'danger',
  chg: 'informative',
  type: 'warning',
};
const FILES_SHOWN = 8;
const PATTERNS_PAGE = 60;

function PatternCard({
  pattern,
  selected,
  onSelect,
}: {
  pattern: Pattern;
  selected: number | undefined;
  onSelect: (id: number) => void;
}) {
  const styles = useStyles();
  const [all, setAll] = useState(false);
  const files = all ? pattern.files : pattern.files.slice(0, FILES_SHOWN);
  return (
    <div className={styles.card} title={pattern.signature}>
      <div className={styles.cardHead}>
        <Badge appearance="tint" color="brand" size="small">
          {formatCount(pattern.files.length)} {pattern.files.length === 1 ? 'file' : 'files'}
        </Badge>
        {pattern.more > 0 && (
          <Caption1 className={styles.muted}>
            and {formatCount(pattern.more)} more {pattern.more === 1 ? 'change' : 'changes'} each
          </Caption1>
        )}
      </div>
      {pattern.parts.map((p, i) => (
        <div key={i} className={styles.part}>
          <Badge appearance="outline" size="small" color={KIND_COLOR[p.kind]}>
            {KIND_LABEL[p.kind]}
          </Badge>
          <span className={mergeClasses(styles.mono, styles.path)}>{p.path}</span>
          {(p.old || p.new) && (
            <span className={mergeClasses(styles.mono, styles.values, styles.muted)}>
              {p.kind === 'add' ? p.new : p.kind === 'del' ? p.old : `${p.old} → ${p.new}`}
            </span>
          )}
        </div>
      ))}
      <div className={styles.files}>
        {files.map((f) => (
          <button
            key={f.id}
            type="button"
            className={mergeClasses(styles.file, f.id === selected && styles.fileSelected)}
            aria-pressed={f.id === selected}
            onClick={() => onSelect(f.id)}
          >
            {f.name}
          </button>
        ))}
        {pattern.files.length > FILES_SHOWN && (
          <Button size="small" appearance="transparent" onClick={() => setAll(!all)}>
            {all ? 'Fewer' : `All ${formatCount(pattern.files.length)}`}
          </Button>
        )}
      </div>
    </div>
  );
}

function NoiseCard({
  pattern,
  selected,
  onSelect,
}: {
  pattern: NoisePattern;
  selected: number | undefined;
  onSelect: (id: number) => void;
}) {
  const styles = useStyles();
  return (
    <div className={styles.card} title={pattern.why} aria-label={`Noise rule ${pattern.rule} on ${pattern.field}`}>
      <div className={styles.cardHead}>
        <Badge appearance="tint" color="warning" size="small">
          {formatCount(pattern.files)} {pattern.files === 1 ? 'file' : 'files'}
        </Badge>
        <Body1>{pattern.rule}</Body1>
        <Caption1 className={styles.muted}>
          {formatCount(pattern.noiseOnly)} only noise · {formatCount(pattern.rows)} rows
          {pattern.paths > 1 ? ` · ${formatCount(pattern.paths)} paths` : ''}
        </Caption1>
      </div>
      <div className={styles.part}>
        <span className={mergeClasses(styles.mono, styles.path)} title={pattern.path}>
          {pattern.field}
        </span>
        <span className={mergeClasses(styles.mono, styles.values, styles.muted)}>
          {pattern.values.map((v) => `${v.old || '∅'} → ${v.new || '∅'}${pattern.values.length > 1 ? ` (${formatCount(v.rows)})` : ''}`).join(' · ')}
          {pattern.distinctValues > pattern.values.length
            ? ` · ${formatCount(pattern.distinctValues - pattern.values.length)} other values`
            : ''}
        </span>
      </div>
      {pattern.why && <Caption1 className={styles.muted}>{pattern.why}</Caption1>}
      <Caption1 className={styles.muted}>
        {pattern.groups
          .slice(0, 6)
          .map(([g, n]) => `${g} ${formatCount(n)}`)
          .join(' · ')}
        {pattern.groups.length > 6 ? ` · ${pattern.groups.length - 6} more groups` : ''}
      </Caption1>
      <div className={styles.files}>
        {pattern.samples.map((f) => (
          <button
            key={f.id}
            type="button"
            className={mergeClasses(styles.file, f.id === selected && styles.fileSelected)}
            aria-pressed={f.id === selected}
            onClick={() => onSelect(f.id)}
          >
            {f.group}/{f.name}
          </button>
        ))}
      </div>
    </div>
  );
}

/** What the noise rules folded away, by rule and field: a game-wide change hidden as format-only noise shows here. */
function NoiseRules({
  a,
  b,
  query,
  selected,
  onSelect,
}: {
  a: string;
  b: string;
  query: PatternQuery;
  selected: number | undefined;
  onSelect: (id: number) => void;
}) {
  const styles = useStyles();
  const { data, isLoading, error } = useQuery({
    queryKey: ['compareNoisePatterns', a, b, query.group, query.text, query.art],
    queryFn: () => compareNoisePatterns(a, b, { group: query.group, text: query.text, art: query.art }),
  });
  if (isLoading) return <Spinner size="tiny" label="Grouping noise rows…" />;
  if (error) return <Body1>{String(error)}</Body1>;
  if (!data) return null;
  return (
    <section aria-label="Noise rules">
      <div className={styles.noiseHead}>
        <Body1>Noise rules</Body1>
        <Caption1 className={styles.muted}>
          {formatCount(data.rows)} rows the classifier folded away, in {formatCount(data.files)} files
          {data.truncatedFiles > 0 ? ` (${formatCount(data.truncatedFiles)} files cut at 1,000 rows count low)` : ''}
        </Caption1>
      </div>
      {data.patterns.length === 0 && <Caption1 className={styles.muted}>No noise rows.</Caption1>}
      {data.patterns.map((p) => (
        <NoiseCard key={`${p.rule}|${p.field}`} pattern={p} selected={selected} onSelect={onSelect} />
      ))}
    </section>
  );
}

export function PatternList({
  a,
  b,
  query,
  noiseRules = false,
  selected,
  onSelect,
}: {
  a: string;
  b: string;
  query: PatternQuery;
  /** Also list what the noise rules folded away. */
  noiseRules?: boolean;
  selected: number | undefined;
  onSelect: (id: number) => void;
}) {
  const styles = useStyles();
  const [shown, setShown] = useState(PATTERNS_PAGE);
  const { data, isLoading, error } = useQuery({
    queryKey: ['comparePatterns', a, b, query],
    queryFn: () => comparePatterns(a, b, query),
  });
  const markers = (!query.group || query.group.toLowerCase() === 'global') && (
    <GlobalMarkerPatterns a={a} b={b} text={query.text} />
  );
  const noise = noiseRules && (
    <div className={styles.scroll} style={{ flex: '0 1 auto', maxHeight: '45%' }}>
      <NoiseRules a={a} b={b} query={query} selected={selected} onSelect={onSelect} />
    </div>
  );
  if (isLoading) return <Spinner size="small" label="Grouping changes…" />;
  if (error) return <Body1>{String(error)}</Body1>;
  if (!data || data.files === 0) {
    return (
      <>
        {noise}
        <div className={styles.scroll} style={{ flex: '0 1 auto' }}>
          {markers}
        </div>
        <Body1 className={styles.muted} style={{ padding: '0 10px' }}>
          No real changes to group{query.group ? ` in ${query.group}` : ''}. Patterns need the field diff.
        </Body1>
      </>
    );
  }
  // patterns are shown in group order, cut after `shown` of them
  let left = shown;
  const groups = data.groups.map((g) => {
    const take = Math.max(0, Math.min(left, g.patterns.length));
    left -= take;
    return { ...g, visible: g.patterns.slice(0, take) };
  });
  return (
    <>
      {noise}
      <Caption1 className={styles.muted} style={{ padding: '0 10px 4px' }}>
        {formatCount(data.files)} files in {formatCount(data.patterns)}{' '}
        {data.patterns === 1 ? 'pattern' : 'patterns'}
      </Caption1>
      <div className={styles.scroll} aria-label="Change patterns" data-help="compare-patterns">
        {markers}
        {groups
          .filter((g) => g.visible.length > 0)
          .map((g) => (
            <section key={g.group} aria-label={g.group}>
              {!query.group && (
                <div className={styles.groupHead}>
                  <span className={styles.dot} style={{ backgroundColor: groupColor(g.group) }} />
                  <Body1>{g.group}</Body1>
                  <Caption1 className={styles.muted}>
                    {formatCount(g.files)} files · {formatCount(g.patterns.length)} patterns
                  </Caption1>
                </div>
              )}
              {g.visible.map((p) => (
                <PatternCard key={p.signature} pattern={p} selected={selected} onSelect={onSelect} />
              ))}
            </section>
          ))}
        {shown < data.patterns && (
          <Button size="small" onClick={() => setShown(shown + PATTERNS_PAGE * 2)}>
            Show more patterns ({formatCount(data.patterns - shown)} left)
          </Button>
        )}
      </div>
    </>
  );
}
