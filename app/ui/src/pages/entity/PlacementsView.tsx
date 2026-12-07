// "Placements": where a file is put into the world. Global markers carry world positions; MarkerSets are
// read on demand, a page at a time, and list the markers that name the file.
import { Fragment, useState } from 'react';
import { Badge, Body1, Button, Caption1, Link, makeStyles, Spinner, Subtitle2, tokens, Tooltip } from '@fluentui/react-components';
import { MapRegular } from '@fluentui/react-icons';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { zoneKeyOf } from '../../map/globals';
import { placeOnMap } from '../../map/links';
import { NearButton, NearSpotDialog } from '../../map/NearSpot';
import { entityPlacements, type NearQuery, type RefTarget, type Vec3 } from '../../api';
import { formatCount } from '../../format';
import { ConditionChip } from './logic/ConditionTree';
import { LogicContext } from './logic/Sentence';
import { MarkerGatesView } from './MarkerGates';
import { RefChip, type OpenAt } from './RefChip';

const PAGE = 50;

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '20px', overflow: 'auto', flex: '1 1 auto', minHeight: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  head: { display: 'flex', alignItems: 'baseline', gap: '10px', marginBottom: '6px' },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr) minmax(0, 1.4fr) auto minmax(0, 1fr)',
    alignItems: 'center',
    gap: '4px 14px',
  },
  th: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  cell: { display: 'flex', flexWrap: 'wrap', gap: '4px', minWidth: 0 },
  pos: {
    display: 'flex',
    alignItems: 'center',
    gap: '2px',
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    whiteSpace: 'nowrap',
  },
  set: { display: 'flex', flexDirection: 'column', gap: '2px', padding: '6px 0' },
  setHead: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  markers: { display: 'flex', flexDirection: 'column', paddingLeft: '20px' },
  marker: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '2px',
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
  },
  error: { color: tokens.colorPaletteRedForeground1 },
  gates: { flexBasis: '100%', paddingLeft: '16px', paddingBottom: '4px', fontFamily: tokens.fontFamilyBase },
});

export function formatPos(p: Vec3 | null): string {
  if (!p) return '—';
  return `${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}`;
}

function Chip({ target, onOpen }: { target: RefTarget | null; onOpen: (sno: number) => void }) {
  if (!target) return <Caption1>—</Caption1>;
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

/** A small map button that opens the 3 × 3 tiles around a world position, with a pin on it. */
function ShowOnMap({ buildId, world, pos, zone }: { buildId: string; world: number; pos: Vec3; zone?: string | null }) {
  const navigate = useNavigate();
  return (
    <Tooltip content="Show on map" relationship="label">
      <Button
        size="small"
        appearance="transparent"
        icon={<MapRegular />}
        data-help="entity-places-map"
        onClick={() => void navigate({ to: '/map', search: placeOnMap(buildId, world, pos, zoneKeyOf(zone)) })}
      />
    </Tooltip>
  );
}

const ROLE_TEXT: Record<string, string> = {
  actor: 'as the actor',
  markerSet: 'as the marker set',
  world: 'as the world',
  levelArea: 'as the level area',
  condition: 'as a condition',
  destWorld: 'as the world a portal leads to',
};

const CONDITION_ROLE: Record<string, string> = {
  visibility: 'visible when',
  gizmo: 'usable when',
};

export function PlacementsView({
  buildId,
  sno,
  onOpen,
}: {
  buildId: string;
  sno: number;
  onOpen: (sno: number, at?: OpenAt) => void;
}) {
  const styles = useStyles();
  const { data, isLoading, error, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['placements', buildId, sno],
    queryFn: ({ pageParam }) => entityPlacements(buildId, sno, pageParam, PAGE),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.setsOffset + last.sets.length < last.setsTotal ? last.setsOffset + PAGE : undefined),
  });
  const [near, setNear] = useState<{ query: NearQuery; title: string } | null>(null);
  const nearDialog = near && (
    <NearSpotDialog buildId={buildId} query={near.query} title={near.title} onClose={() => setNear(null)} onOpen={(s) => onOpen(s)} />
  );
  if (isLoading) return <Spinner size="small" label="Reading placements…" />;
  if (error) return <Body1>{String(error)}</Body1>;
  const first = data?.pages[0];
  if (!first) return null;
  const sets = data.pages.flatMap((p) => p.sets);
  if (first.setsTotal === 0 && first.globalTotal === 0) {
    return (
      <Body1 className={styles.muted}>
        Nothing places this file: no marker set names it and no global marker involves it.
        {first.globalNote && ` ${first.globalNote}`}
      </Body1>
    );
  }
  return (
    <LogicContext.Provider value={{ buildId, onOpen, showFields: false }}>
    <div className={styles.wrap}>
      {first.globalTotal > 0 && (
        <section data-tour="placements-global">
          <div className={styles.head}>
            <Subtitle2>Global markers</Subtitle2>
            <Caption1 className={styles.muted}>
              {formatCount(first.globalTotal)} in global_markers, world coordinates
              {first.globalTotal > first.global.length && ` · first ${formatCount(first.global.length)} shown`}
            </Caption1>
          </div>
          <div className={styles.grid}>
            <span className={styles.th}>Type</span>
            <span className={styles.th}>Actor</span>
            <span className={styles.th}>World · level area</span>
            <span className={styles.th}>Position</span>
            <span className={styles.th}>Conditions</span>
            {first.global.map((g) => (
              <Fragment key={g.index}>
                <span title={g.roles.map((r) => ROLE_TEXT[r] ?? r).join(', ')}>
                  <Badge appearance="tint" size="small" color={g.data === 'Portal' ? 'brand' : 'informative'}>
                    {g.data ?? 'Marker'}
                  </Badge>
                </span>
                <span className={styles.cell}>
                  <Chip target={g.actor} onOpen={onOpen} />
                </span>
                <span className={styles.cell}>
                  <Chip target={g.world} onOpen={onOpen} />
                  {g.levelArea && <Chip target={g.levelArea} onOpen={onOpen} />}
                  {g.destWorld && (
                    <>
                      <Caption1 className={styles.muted}>leads to</Caption1>
                      <Chip target={g.destWorld} onOpen={onOpen} />
                    </>
                  )}
                </span>
                <span className={styles.pos}>
                  {formatPos(g.pos)}
                  {g.pos && g.world && g.world.sno !== null && (
                    <>
                      <ShowOnMap buildId={buildId} world={g.world.sno} pos={g.pos} zone={g.markerSet?.name} />
                      <NearButton
                        onClick={() =>
                          setNear({
                            query: { world: g.world!.sno!, at: [g.pos!.x, g.pos!.y, g.pos!.z] },
                            title: `global marker #${g.index}`,
                          })
                        }
                      />
                    </>
                  )}
                </span>
                <span className={styles.cell}>
                  {g.condition && <ConditionChip target={g.condition} role="enabled by" />}
                  {g.conditions.map(([role, t]) => (
                    <ConditionChip key={`${role}-${t.sno}`} target={t} role={CONDITION_ROLE[role] ?? role} />
                  ))}
                  {!g.condition && g.conditions.length === 0 && <Caption1 className={styles.muted}>always</Caption1>}
                </span>
              </Fragment>
            ))}
          </div>
        </section>
      )}
      {first.globalNote && <Caption1 className={styles.muted}>{first.globalNote}</Caption1>}
      {first.setsTotal > 0 && (
        <section>
          <div className={styles.head}>
            <Subtitle2>Marker sets</Subtitle2>
            <Caption1 className={styles.muted}>
              {formatCount(first.setsTotal)} place this file. Sets a Subzone lists use world coordinates; the others are
              tiles or prefabs placed by scenes, so their positions are local.
            </Caption1>
          </div>
          {sets.map((s) => (
            <div key={s.markerSet.id} className={styles.set}>
              <div className={styles.setHead}>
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
                  {s.worldCoords ? 'world coordinates' : 'local coordinates'} · {formatCount(s.markers.length)}{' '}
                  {s.markers.length === 1 ? 'marker' : 'markers'}
                </Caption1>
              </div>
              {s.error && <Caption1 className={styles.error}>{s.error}</Caption1>}
              <div className={styles.markers}>
                {s.markers.slice(0, 20).map((m) => (
                  <span key={m.nid} className={styles.marker}>
                    <Link
                      as="button"
                      title={`Open ${s.markerSet.name} at marker #${m.nid}`}
                      onClick={() => onOpen(s.markerSet.sno, { marker: m.nid })}
                    >
                      #{m.nid}
                    </Link>{' '}
                    at {formatPos(m.pos)}
                    {m.kind ? ` · ${m.kind}` : ''}
                    {s.worldCoords && s.world !== null && (
                      <>
                        <ShowOnMap buildId={buildId} world={s.world} pos={m.pos} zone={s.markerSet.name} />
                        <NearButton
                          onClick={() =>
                            setNear({
                              query: {
                                world: s.world!,
                                at: [m.pos.x, m.pos.y, m.pos.z],
                                anchorSet: s.markerSet.sno,
                                anchorNid: m.nid,
                              },
                              title: `marker #${m.nid} in ${s.markerSet.name}`,
                            })
                          }
                        />
                      </>
                    )}
                    {m.gates && (
                      <span className={styles.gates}>
                        <MarkerGatesView gates={m.gates} setSno={s.markerSet.sno} setName={s.markerSet.name} onOpen={onOpen} />
                      </span>
                    )}
                  </span>
                ))}
                {s.markers.length > 20 && <Caption1 className={styles.muted}>+{formatCount(s.markers.length - 20)} more</Caption1>}
              </div>
            </div>
          ))}
          {hasNextPage && (
            <Button size="small" appearance="subtle" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
              {isFetchingNextPage ? 'Reading…' : `Show more (${formatCount(sets.length)} of ${formatCount(first.setsTotal)})`}
            </Button>
          )}
        </section>
      )}
    </div>
    {nearDialog}
    </LogicContext.Provider>
  );
}
