// File page → Summary, the tab a file opens on: what it is and what it says, its logic in short, where it's placed
// and what gates it, and what links to it and from it. Each part reads what the other tabs read (a few rows of it)
// and has a button to the tab with the whole list.
import { Fragment, type ReactNode } from 'react';
import { Button, Caption1, makeStyles, mergeClasses, Spinner, Subtitle2, tokens } from '@fluentui/react-components';
import { ChevronRightRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import {
  entityImplied,
  entityIncomingGroups,
  entityLogic,
  entityOutgoing,
  entityPlacements,
  entityStrings,
  type EntityHeader,
  type LogicView,
  type Placements,
  type RefTarget,
  type StringTable,
  type Vec3,
} from '../../api';
import { formatCount } from '../../format';
import { plainText } from '../../markup';
import { RefChip, type OpenAt } from './RefChip';
import { LogicContext } from './logic/Sentence';
import { ConditionTree } from './logic/ConditionTree';
import { groupAbout } from './groupAbout';
import type { EntityTab } from '../EntityPage';

type Open = (sno: number, at?: OpenAt) => void;

/** How many placements, strings, groups and links each part shows before "see all". */
const SHOW = 5;
/** String labels that usually say what a thing is, best first. */
const TELLING = /desc|flavor|tooltip|lore|title|header|summary|text|body/i;
/** Art and audio groups: listed after the rest among what a file links to. */
const ART = new Set([
  'Anim',
  'Anim2D',
  'AnimSet',
  'AnimTree',
  'Appearance',
  'AppearanceSet',
  'Cloth',
  'EffectGroup',
  'Explosion',
  'Material',
  'Particle',
  'Physics',
  'Rope',
  'Shader',
  'ShaderMap',
  'Sound',
  'SoundTable',
  'Surface',
  'Texture',
  'TextureSet',
  'Light',
  'FogVolume',
  'wWiseSoundBank',
]);

const useStyles = makeStyles({
  wrap: { overflow: 'auto', flex: '1 1 auto', minHeight: 0, paddingBottom: '12px' },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
    gap: '12px',
    alignItems: 'start',
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    padding: '12px 14px',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    minWidth: 0,
  },
  head: { display: 'flex', alignItems: 'center', gap: '8px' },
  more: { marginLeft: 'auto' },
  muted: { color: tokens.colorNeutralForeground3 },
  line: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 6px', minWidth: 0 },
  text: { overflowWrap: 'break-word' },
  label: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  counts: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 12px', alignItems: 'baseline' },
  num: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
  tree: { maxHeight: '260px', overflow: 'auto' },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
});

function Card({
  title,
  more,
  onMore,
  tour,
  children,
}: {
  title: string;
  more?: string;
  onMore?: () => void;
  /** The card's `data-tour` value. */
  tour: string;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <section className={styles.card} aria-label={title} data-tour={tour}>
      <div className={styles.head}>
        <Subtitle2 as="h2">{title}</Subtitle2>
        {more && onMore && (
          <Button className={styles.more} size="small" appearance="subtle" icon={<ChevronRightRegular />} iconPosition="after" onClick={onMore}>
            {more}
          </Button>
        )}
      </div>
      {children}
    </section>
  );
}

function Chip({ target, onOpen }: { target: RefTarget; onOpen: Open }) {
  return (
    <RefChip
      kind="sno"
      sno={target.sno}
      group={target.group}
      name={target.name}
      display={target.display}
      status={target.status}
      onOpen={onOpen}
    />
  );
}

function at(p: Vec3 | null): string {
  return p ? `x ${p.x.toFixed(0)}, y ${p.y.toFixed(0)}, z ${p.z.toFixed(0)}` : '';
}

/** The lines that say most about a file: its lists' telling labels first, then the rest (not the name itself). */
export function tellingLines(tables: StringTable[], max = 4): { label: string; text: string }[] {
  const rows = tables.flatMap((t) => t.rows).filter((r) => r.text.trim() && r.label !== 'Name');
  const ranked = [...rows.filter((r) => TELLING.test(r.label)), ...rows.filter((r) => !TELLING.test(r.label))];
  return ranked.slice(0, max).map((r) => {
    const text = plainText(r.text).replace(/\s+/g, ' ').trim();
    return { label: r.label, text: text.length > 300 ? `${text.slice(0, 299)}…` : text };
  });
}

/** Every condition (and lock) seen on the placements shown, once each, with the role it plays. */
export function placementGates(p: Placements): { role: string; target: RefTarget }[] {
  const out: { role: string; target: RefTarget }[] = [];
  const seen = new Set<string>();
  const add = (role: string, target: RefTarget | null | undefined) => {
    if (!target) return;
    const key = `${role}|${target.sno ?? target.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ role, target });
  };
  for (const g of p.global) {
    add('enabled when', g.condition);
    for (const [role, c] of g.conditions) add(`${role} when`, c);
  }
  for (const s of p.sets)
    for (const m of s.markers) {
      for (const [role, c] of m.gates?.conditions ?? []) add(`${role} when`, c);
      add('its layer shows when', m.gates?.setCondition);
      if (m.gates?.lock?.item) add('locked, needs', m.gates.lock.item);
    }
  return out;
}

function WhatItIs({ buildId, header, onOpen }: { buildId: string; header: EntityHeader; onOpen: Open }) {
  const styles = useStyles();
  const file = header.file;
  const group = file?.group ?? header.toc?.group ?? null;
  const { data: tables } = useQuery({
    queryKey: ['strings', buildId, header.sno],
    queryFn: () => entityStrings(buildId, header.sno),
    enabled: Boolean(file),
  });
  const lines = tables ? tellingLines(tables) : [];
  return (
    <Card title="What it is" tour="summary-what">
      <span className={styles.text}>{groupAbout(group)}</span>
      {file?.display && (
        <span className={styles.text}>
          <span className={styles.label}>In game: </span>
          {plainText(file.display)}
        </span>
      )}
      {file?.typeName && (
        <Caption1 className={styles.muted}>
          Stored as <span className={styles.mono}>{file.typeName}</span>
        </Caption1>
      )}
      {header.entity && (
        <span className={styles.line}>
          <span className={styles.label}>The text of</span>
          <RefChip
            kind="sno"
            sno={header.entity.sno}
            group={header.entity.group}
            name={header.entity.name}
            display={header.entity.display}
            status="ok"
            onOpen={onOpen}
          />
        </span>
      )}
      {lines.map((l, i) => (
        <span key={i} className={styles.text}>
          <span className={styles.label}>{l.label}: </span>
          {l.text}
        </span>
      ))}
      {!file && <Caption1 className={styles.muted}>Its contents aren’t in this export; what links to it still is.</Caption1>}
    </Card>
  );
}

function LogicCard({ buildId, header, onOpen, onTab }: { buildId: string; header: EntityHeader; onOpen: Open; onTab: (t: EntityTab) => void }) {
  const styles = useStyles();
  const kind = header.logic;
  const { data, isLoading } = useQuery({
    queryKey: ['logic', buildId, header.sno],
    queryFn: () => entityLogic(buildId, header.sno),
    enabled: kind !== null,
  });
  if (kind === null) return null;
  const title = kind === 'condition' ? 'What it tests' : kind === 'quest' ? 'How the quest runs' : kind === 'world' ? 'How to get in' : 'Its conditions';
  return (
    <Card title={title} more="Logic" onMore={() => onTab('logic')} tour="summary-logic">
      {isLoading && <Spinner size="tiny" label="Reading its logic…" />}
      {data && (
        <LogicContext.Provider value={{ buildId, onOpen, showFields: false }}>
          <LogicBody data={data} onOpen={onOpen} />
        </LogicContext.Provider>
      )}
      {!isLoading && !data && <Caption1 className={styles.muted}>Its logic couldn’t be read.</Caption1>}
    </Card>
  );
}

function LogicBody({ data, onOpen }: { data: LogicView; onOpen: Open }) {
  const styles = useStyles();
  if (data.kind === 'condition')
    return (
      <div className={styles.tree}>
        <ConditionTree nodes={data.roots} />
      </div>
    );
  if (data.kind === 'inline') {
    const first = data.inline[0];
    return (
      <>
        <span>
          {formatCount(data.inline.length)} condition{data.inline.length === 1 ? '' : 's'} written into its fields
          {data.referenced.length > 0 ? `, ${formatCount(data.referenced.length)} condition files named` : ''}.
        </span>
        {first && (
          <div className={styles.tree}>
            <Caption1 className={mergeClasses(styles.mono, styles.muted)}>{first.path}</Caption1>
            <ConditionTree nodes={first.nodes} />
          </div>
        )}
      </>
    );
  }
  if (data.kind === 'quest') {
    const told = data.phases.filter((p) => p.text).slice(0, 3);
    return (
      <>
        <span>
          {formatCount(data.phases.length)} phase{data.phases.length === 1 ? '' : 's'},{' '}
          {formatCount(data.phases.reduce((n, p) => n + p.sets.reduce((m, s) => m + s.callbacks.length, 0), 0))} steps.
        </span>
        {data.startCondition?.sno != null && (
          <span className={styles.line}>
            <span className={styles.label}>Starts when</span>
            <RefChip
              kind="sno"
              sno={data.startCondition.sno}
              group={data.startCondition.group}
              name={data.startCondition.name}
              display={data.startCondition.display}
              status={data.startCondition.status}
              onOpen={onOpen}
            />
          </span>
        )}
        {data.requiredQuests.length > 0 && (
          <span className={styles.line}>
            <span className={styles.label}>Needs</span>
            {data.requiredQuests.map((q, i) => (
              <RefChip key={i} kind="sno" sno={q.sno} group={q.group} name={q.name} display={q.display} status={q.status} onOpen={onOpen} />
            ))}
          </span>
        )}
        {told.map((p) => (
          <span key={p.uid} className={styles.text}>
            <span className={styles.label}>Journal: </span>
            {plainText(p.text ?? '')}
          </span>
        ))}
      </>
    );
  }
  return (
    <>
      <span>
        {data.portals.length === 0 && data.markerPortals.length === 0
          ? 'No portal found that leads in.'
          : `${formatCount(data.portals.length)} global portal${data.portals.length === 1 ? '' : 's'} and ${formatCount(
              data.markerPortals.length,
            )} placed portal${data.markerPortals.length === 1 ? '' : 's'} lead in; ${formatCount(data.arrivals.length)} arrival point${
              data.arrivals.length === 1 ? '' : 's'
            }.`}
      </span>
      {data.portals.slice(0, 3).map((p) => (
        <span key={p.index} className={styles.line}>
          <span className={styles.label}>From</span>
          {p.fromWorld ? <Chip target={p.fromWorld} onOpen={onOpen} /> : <span>an unknown world</span>}
          {p.conditions.length > 0 && <span className={styles.label}>with {p.conditions.length} condition{p.conditions.length === 1 ? '' : 's'}</span>}
        </span>
      ))}
    </>
  );
}

function WherePlaced({ buildId, sno, onOpen, onTab }: { buildId: string; sno: number; onOpen: Open; onTab: (t: EntityTab) => void }) {
  const styles = useStyles();
  const { data, isLoading, error } = useQuery({
    queryKey: ['summaryPlacements', buildId, sno],
    queryFn: () => entityPlacements(buildId, sno, 0, SHOW),
  });
  const total = data ? data.setsTotal + data.globalTotal : 0;
  const gates = data ? placementGates(data) : [];
  return (
    <Card title="Where it’s placed" more={total > 0 ? 'Placements' : undefined} onMore={() => onTab('places')} tour="summary-placed">
      {isLoading && <Spinner size="tiny" label="Looking for placements…" />}
      {error && <Caption1 className={styles.muted}>Placements couldn’t be read: {String(error)}</Caption1>}
      {data && total === 0 && <span>No marker set or global marker places it.</span>}
      {data && total > 0 && (
        <>
          <span>
            {data.setsTotal > 0 && `In ${formatCount(data.setsTotal)} marker set${data.setsTotal === 1 ? '' : 's'}`}
            {data.setsTotal > 0 && data.globalTotal > 0 && ' and '}
            {data.globalTotal > 0 && `${data.setsTotal > 0 ? '' : 'In '}${formatCount(data.globalTotal)} global marker${data.globalTotal === 1 ? '' : 's'}`}.
          </span>
          {data.global.slice(0, SHOW).map((g) => (
            <span key={`g${g.index}`} className={styles.line}>
              {g.world ? <Chip target={g.world} onOpen={onOpen} /> : <span className={styles.label}>no world</span>}
              <Caption1 className={styles.muted}>
                global marker #{g.index} {at(g.pos)}
              </Caption1>
            </span>
          ))}
          {data.sets.slice(0, Math.max(0, SHOW - data.global.length)).map((s) => (
            <span key={`s${s.markerSet.sno}`} className={styles.line}>
              <RefChip
                kind="sno"
                sno={s.markerSet.sno}
                group={s.markerSet.group}
                name={s.markerSet.name}
                display={s.markerSet.display}
                status="ok"
                onOpen={onOpen}
              />
              <Caption1 className={styles.muted}>
                {formatCount(s.markers.length)} marker{s.markers.length === 1 ? '' : 's'}
                {s.markers[0] && s.worldCoords ? ` · ${at(s.markers[0].pos)}` : ''}
              </Caption1>
            </span>
          ))}
          {gates.length > 0 && (
            <>
              <Caption1 className={styles.muted}>Gated by (on the placements shown)</Caption1>
              {gates.slice(0, 6).map((g, i) => (
                <span key={i} className={styles.line}>
                  <span className={styles.label}>{g.role}</span>
                  <Chip target={g.target} onOpen={onOpen} />
                </span>
              ))}
            </>
          )}
        </>
      )}
    </Card>
  );
}

/** Counts per group, largest first, the rest folded into one line. */
function Counts({ rows }: { rows: [string, number][] }) {
  const styles = useStyles();
  const shown = rows.slice(0, SHOW + 1);
  const rest = rows.slice(SHOW + 1).reduce((n, [, c]) => n + c, 0);
  return (
    <div className={styles.counts}>
      {shown.map(([g, n]) => (
        <Fragment key={g}>
          <span className={styles.num}>{formatCount(n)}</span>
          <span>{g}</span>
        </Fragment>
      ))}
      {rest > 0 && (
        <>
          <span className={styles.num}>{formatCount(rest)}</span>
          <span className={styles.muted}>in {rows.length - shown.length} other groups</span>
        </>
      )}
    </div>
  );
}

function LinksIn({ buildId, header, onOpen, onTab }: { buildId: string; header: EntityHeader; onOpen: Open; onTab: (t: EntityTab) => void }) {
  const styles = useStyles();
  const sno = header.sno;
  const { data: groups, isLoading } = useQuery({
    queryKey: ['incomingGroups', buildId, sno],
    queryFn: () => entityIncomingGroups(buildId, sno),
  });
  const { data: implied } = useQuery({
    queryKey: ['entityImplied', buildId, sno],
    queryFn: () => entityImplied(buildId, sno),
  });
  const byGroup = new Map<string, number>();
  for (const g of groups ?? []) byGroup.set(g.group, (byGroup.get(g.group) ?? 0) + g.files);
  const rows = [...byGroup].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return (
    <Card title="What links to it" more={header.referencedBy > 0 ? 'Referenced by' : undefined} onMore={() => onTab('in')} tour="summary-in">
      {isLoading && <Spinner size="tiny" label="Counting…" />}
      {groups && header.referencedBy === 0 && (
        <span>Nothing references it. Some groups are loaded by the game by type, so that alone doesn’t mean it’s unused.</span>
      )}
      {groups && header.referencedBy > 0 && (
        <>
          <span>
            {formatCount(header.referencedBy)} file{header.referencedBy === 1 ? '' : 's'} reference{header.referencedBy === 1 ? 's' : ''} it:
          </span>
          <Counts rows={rows} />
        </>
      )}
      {implied && implied.length > 0 && (
        <>
          <Caption1 className={styles.muted}>Also tied to it by name only</Caption1>
          <span className={styles.line}>
            {implied.slice(0, SHOW).map((r, i) => (
              <Chip key={i} target={r.other} onOpen={onOpen} />
            ))}
            {implied.length > SHOW && <Caption1 className={styles.muted}>and {formatCount(implied.length - SHOW)} more</Caption1>}
          </span>
        </>
      )}
    </Card>
  );
}

function LinksOut({ buildId, sno, onOpen, onTab }: { buildId: string; sno: number; onOpen: Open; onTab: (t: EntityTab) => void }) {
  const styles = useStyles();
  const { data, isLoading } = useQuery({
    queryKey: ['outgoing', buildId, sno],
    queryFn: () => entityOutgoing(buildId, sno),
  });
  const files = new Map<string, RefTarget>();
  for (const r of data ?? []) if (r.kind === 'sno' && r.target.sno !== null) files.set(String(r.target.sno), r.target);
  const byGroup = new Map<string, number>();
  for (const t of files.values()) byGroup.set(t.group ?? '?', (byGroup.get(t.group ?? '?') ?? 0) + 1);
  const rows = [...byGroup].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const picks = [...files.values()]
    .filter((t) => t.status === 'ok')
    .sort((a, b) => Number(ART.has(a.group ?? '')) - Number(ART.has(b.group ?? '')))
    .slice(0, SHOW);
  const other = (data ?? []).filter((r) => r.kind !== 'sno').length;
  return (
    <Card title="What it links to" more={data && data.length > 0 ? 'References' : undefined} onMore={() => onTab('refs')} tour="summary-out">
      {isLoading && <Spinner size="tiny" label="Counting…" />}
      {data && data.length === 0 && <span>It names no other file.</span>}
      {data && files.size > 0 && (
        <>
          <span>
            {formatCount(files.size)} file{files.size === 1 ? '' : 's'}
            {other > 0 ? `, plus ${formatCount(other)} table rows, images or text labels` : ''}:
          </span>
          <Counts rows={rows} />
          <span className={styles.line}>
            {picks.map((t) => (
              <Chip key={t.sno} target={t} onOpen={onOpen} />
            ))}
          </span>
        </>
      )}
      {data && files.size === 0 && other > 0 && <span>{formatCount(other)} table rows, images or text labels.</span>}
    </Card>
  );
}

export function SummaryView({
  buildId,
  header,
  onOpen,
  onTab,
}: {
  buildId: string;
  header: EntityHeader;
  onOpen: Open;
  onTab: (t: EntityTab) => void;
}) {
  const styles = useStyles();
  return (
    <div className={styles.wrap}>
      <div className={styles.grid} data-help="entity-summary-cards" data-tour="summary-cards">
        <WhatItIs buildId={buildId} header={header} onOpen={onOpen} />
        <LogicCard buildId={buildId} header={header} onOpen={onOpen} onTab={onTab} />
        <WherePlaced buildId={buildId} sno={header.sno} onOpen={onOpen} onTab={onTab} />
        <LinksIn buildId={buildId} header={header} onOpen={onOpen} onTab={onTab} />
        {header.file && <LinksOut buildId={buildId} sno={header.sno} onOpen={onOpen} onTab={onTab} />}
      </div>
    </div>
  );
}
