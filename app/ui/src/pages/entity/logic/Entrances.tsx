// "How do I get in?" for a world: portals in global_markers that lead into it (with the conditions that gate
// them), arrival points inside it, markers in MarkerSets that name it, and quests and conditions that
// mention it. Shown as evidence with its source, since no single file lists a world's entrances.
import { Fragment } from 'react';
import { Badge, Body1, Button, Caption1, makeStyles, Subtitle2, tokens, Tooltip } from '@fluentui/react-components';
import { MapRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { Entrances, RefTarget, Vec3 } from '../../../api';
import { formatCount } from '../../../format';
import { mapWorlds } from '../../../map/api';
import { markerPortalOnMap, portalOnMap, worldOnMap } from '../../../map/links';
import type { MapSearch } from '../../MapPage';
import { ConditionChip } from './ConditionTree';
import { DungeonCard } from './DungeonCard';
import { MarkerGatesView } from '../MarkerGates';
import { RefChip } from '../RefChip';
import { LinkChip, TargetChip, useLogic } from './Sentence';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '22px' },
  head: { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '10px', marginBottom: '6px' },
  muted: { color: tokens.colorNeutralForeground3 },
  gates: { gridColumn: '1 / -1', paddingLeft: '16px', paddingBottom: '6px' },
  portal: {
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    columnGap: '14px',
    rowGap: '4px',
    padding: '10px 14px',
    marginBottom: '8px',
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorSubtleBackground,
  },
  label: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, lineHeight: '24px' },
  cell: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', minWidth: 0 },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr) auto auto',
    alignItems: 'center',
    gap: '4px 14px',
  },
  th: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  pos: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, whiteSpace: 'nowrap' },
  list: { display: 'flex', flexDirection: 'column', gap: '4px' },
  ref: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' },
  path: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
  top: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '10px' },
  portalHead: { gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' },
});

/** "Open this world": its own map when it has baked tiles, its Dungeon view when the server builds it. */
export function OpenWorldButton({ buildId, world }: { buildId: string; world: number }) {
  const navigate = useNavigate();
  const { data: worlds, isLoading, error } = useQuery({
    queryKey: ['map-worlds', buildId],
    queryFn: () => mapWorlds(buildId),
    staleTime: Infinity,
  });
  const info = worlds?.find((w) => w.sno === world);
  const what = !info ? null : info.scenes > 0 ? `its map (${formatCount(info.scenes)} scenes)` : 'its Dungeon view (generated)';
  const reason = isLoading ? 'Reading the worlds…' : error ? String(error) : !info ? 'The map has no World file with this SNO.' : null;
  return (
    <Tooltip content={reason ?? `Opens ${what}`} relationship="description">
      <Button
        icon={<MapRegular />}
        disabled={reason !== null}
        data-help="entity-world-open"
        onClick={() => void navigate({ to: '/map', search: worldOnMap(buildId, world) })}
      >
        Open this world
      </Button>
    </Tooltip>
  );
}

function ShowPortal({ search }: { search: MapSearch | null }) {
  const navigate = useNavigate();
  if (!search) return null;
  return (
    <Button size="small" icon={<MapRegular />} data-tour="show-portal" onClick={() => void navigate({ to: '/map', search })}>
      Show where the portal stands
    </Button>
  );
}

function pos(p: Vec3 | null): string {
  if (!p) return '—';
  return `${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}`;
}

function Opt({ target }: { target: RefTarget | null }) {
  const styles = useStyles();
  return target ? <TargetChip target={target} /> : <Caption1 className={styles.muted}>—</Caption1>;
}

const ROLE_TEXT: Record<string, string> = {
  enable: 'enabled by',
  visibility: 'visible when',
  gizmo: 'usable when',
};

export function EntrancesView({ data, world }: { data: Entrances; world?: number }) {
  const styles = useStyles();
  const { onOpen, buildId } = useLogic();
  const navigate = useNavigate();
  const nothing =
    data.portals.length === 0 &&
    data.arrivals.length === 0 &&
    data.markerPortals.length === 0 &&
    data.referencedBy.length === 0 &&
    !data.dungeon;
  return (
    <div className={styles.wrap}>
      {world !== undefined && (
        <div className={styles.top}>
          <OpenWorldButton buildId={buildId} world={world} />
        </div>
      )}
      {nothing && (
        <Body1 className={styles.muted}>
          No portal, arrival point or marker names this world, and no quest or condition mentions it. It may be reached
          through a server script or a dungeon entrance that isn&apos;t in global_markers.
        </Body1>
      )}
      {data.dungeon && <DungeonCard dungeon={data.dungeon} />}
      {data.portals.length > 0 && (
        <section data-tour="entrances-portals">
          <div className={styles.head}>
            <Subtitle2>Portals into this world</Subtitle2>
            <Caption1 className={styles.muted}>{formatCount(data.portals.length)} in global_markers, world coordinates</Caption1>
          </div>
          {data.portals.map((p) => (
            <div
              key={p.index}
              className={styles.portal}
              data-tour-row={p.actor?.group && p.actor.name ? `${p.actor.group}/${p.actor.name}` : undefined}
            >
              <span className={styles.portalHead}>
                <ShowPortal search={portalOnMap(buildId, p)} />
              </span>
              <span className={styles.label}>Portal</span>
              <span className={styles.cell}>
                <Opt target={p.actor} />
                <Caption1 className={styles.muted}>global marker #{p.index}</Caption1>
              </span>
              <span className={styles.label}>Stands in</span>
              <span className={styles.cell}>
                <Opt target={p.fromWorld} />
                {p.levelArea && <TargetChip target={p.levelArea} />}
                <span className={styles.pos}>at {pos(p.pos)}</span>
              </span>
              {p.markerSet && (
                <>
                  <span className={styles.label}>Placed by</span>
                  <span className={styles.cell}>
                    <TargetChip target={p.markerSet} />
                  </span>
                </>
              )}
              <span className={styles.label}>Conditions</span>
              <span className={styles.cell} data-tour="portal-conditions">
                {p.conditions.length === 0 ? (
                  <Caption1 className={styles.muted}>none (always open)</Caption1>
                ) : (
                  p.conditions.map(([role, t]) => <ConditionChip key={`${role}-${t.sno}`} target={t} role={ROLE_TEXT[role] ?? role} />)
                )}
              </span>
              {(p.archetype || p.destLevelArea || p.destSubzone) && (
                <>
                  <span className={styles.label}>Leads to</span>
                  <span className={styles.cell}>
                    {p.destLevelArea && <TargetChip target={p.destLevelArea} />}
                    {p.destSubzone && <TargetChip target={p.destSubzone} />}
                    {p.archetype && <LinkChip link={p.archetype} />}
                  </span>
                </>
              )}
              {p.objectiveQuest && (
                <>
                  <span className={styles.label}>Objective quest</span>
                  <span className={styles.cell}>
                    <TargetChip target={p.objectiveQuest} />
                  </span>
                </>
              )}
              <span className={styles.label}>Arrives at</span>
              <span className={styles.cell}>
                {p.entrance === null ? (
                  <Caption1 className={styles.muted}>the world&apos;s default start</Caption1>
                ) : (
                  <Caption1>
                    entrance {p.entrance}
                    {p.arrivals.length > 0
                      ? ` (arrival point ${p.arrivals.map((a) => `#${data.arrivals[a]?.index ?? '?'}`).join(', ')})`
                      : ' (no arrival point with that name)'}
                  </Caption1>
                )}
              </span>
            </div>
          ))}
        </section>
      )}
      {data.arrivals.length > 0 && (
        <section>
          <div className={styles.head}>
            <Subtitle2>Arrival points inside</Subtitle2>
            <Caption1 className={styles.muted}>
              {formatCount(data.arrivals.length)} PortalDest markers; portals look one up by its entrance name
            </Caption1>
          </div>
          <div className={styles.grid}>
            <span className={styles.th}>Actor</span>
            <span className={styles.th}>Level area</span>
            <span className={styles.th}>Entrance</span>
            <span className={styles.th}>Position</span>
            {data.arrivals.map((a) => (
              <Fragment key={a.index}>
                <span className={styles.cell}>
                  <Opt target={a.actor} />
                </span>
                <span className={styles.cell}>
                  <Opt target={a.levelArea} />
                </span>
                <Caption1>{a.entrance ?? '—'}</Caption1>
                <span className={styles.pos}>{pos(a.pos)}</span>
              </Fragment>
            ))}
          </div>
        </section>
      )}
      {data.markerPortals.length > 0 && (
        <section>
          <div className={styles.head}>
            <Subtitle2>Markers that name this world</Subtitle2>
            <Caption1 className={styles.muted}>
              usually portal gizmos; positions are local to the set unless a Subzone lists it
            </Caption1>
          </div>
          <div className={styles.grid}>
            <span className={styles.th}>Marker set</span>
            <span className={styles.th}>Actor</span>
            <span className={styles.th}>Data</span>
            <span className={styles.th}>Position</span>
            {data.markerPortals.map((m) => (
              <Fragment key={`${m.markerSet.id}-${m.nid}`}>
                <span className={styles.cell}>
                  <RefChip
                    kind="sno"
                    sno={m.markerSet.sno}
                    group={m.markerSet.group}
                    name={m.markerSet.name}
                    display={m.markerSet.display}
                    status="ok"
                    detail={`#${m.nid}`}
                    at={{ marker: m.nid }}
                    onOpen={onOpen}
                  />
                </span>
                <span className={styles.cell}>
                  <Opt target={m.actor} />
                </span>
                <Caption1>{m.kind ?? '—'}</Caption1>
                <span className={styles.pos}>
                  {pos(m.pos)} <Badge size="small" appearance="outline">{m.worldCoords ? 'world' : 'local'}</Badge>
                  {markerPortalOnMap(buildId, m) && (
                    <Tooltip content="Show where the portal stands" relationship="label">
                      <Button
                        size="small"
                        appearance="transparent"
                        icon={<MapRegular />}
                        onClick={() => void navigate({ to: '/map', search: markerPortalOnMap(buildId, m)! })}
                      />
                    </Tooltip>
                  )}
                </span>
                {m.gates && (
                  <span className={styles.gates}>
                    <MarkerGatesView gates={m.gates} setSno={m.markerSet.sno} setName={m.markerSet.name} onOpen={onOpen} />
                  </span>
                )}
              </Fragment>
            ))}
          </div>
        </section>
      )}
      {data.referencedBy.length > 0 && (
        <section>
          <div className={styles.head}>
            <Subtitle2>Quests and conditions that name it</Subtitle2>
          </div>
          <div className={styles.list}>
            {data.referencedBy.map((r) => (
              <div key={r.source.id} className={styles.ref}>
                <RefChip
                  kind="sno"
                  sno={r.source.sno}
                  group={r.source.group}
                  name={r.source.name}
                  display={r.source.display}
                  status="ok"
                  onOpen={onOpen}
                />
                <span className={styles.path}>{r.paths.join(', ')}</span>
              </div>
            ))}
          </div>
        </section>
      )}
      {data.notes.map((n) => (
        <Caption1 key={n} className={styles.muted}>
          {n}
        </Caption1>
      ))}
    </div>
  );
}
