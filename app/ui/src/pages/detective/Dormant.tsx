// Detective → Dormant interactables: placed gizmos, portals and global markers that wait on a condition, each with a
// verdict and the evidence for it.
import { useEffect, useRef, useState } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Dropdown,
  Input,
  mergeClasses,
  Option,
  Spinner,
  Switch,
  Tab,
  TabList,
  Tooltip,
} from '@fluentui/react-components';
import { MapRegular, SearchRegular } from '@fluentui/react-icons';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  detectiveDormant,
  watchLists,
  type BuildRow,
  type DormantRow,
  type DormantVerdict,
} from '../../api';
import { formatCount } from '../../format';
import { Term } from '../../help/Term';
import { placeOnMap } from '../../map/links';
import { zoneKeyOf } from '../../map/globals';
import { plainText } from '../../markup';
import { ErrorNote, pickVs, RefLink, useToolStyles, VsPicker, StackTable } from './common';
import type { DetectiveSearch } from '../DetectivePage';

const PAGE = 200;

/** The verdicts in tab order, with the agreed wording. */
export const VERDICTS: { id: DormantVerdict; label: string; color: 'success' | 'danger' | 'warning' | 'informative'; about: string }[] = [
  {
    id: 'blocked',
    label: "Can't be met yet",
    color: 'danger',
    about: 'The client data rules it out, for example a keyed dungeon test for a world that is in no key list. This is an inference; the evidence says why.',
  },
  {
    id: 'season',
    label: 'Depends on the season or date',
    color: 'warning',
    about: 'A season test, or a state named after a day or an event (by name only).',
  },
  {
    id: 'server',
    label: 'The server decides',
    color: 'informative',
    about: "A variable, quest state or world state the client doesn't set. The files can't tell whether it is ever met.",
  },
  {
    id: 'open',
    label: 'Nothing in the client rules it out',
    color: 'success',
    about: 'Every test is about the player or the game (world tier, level, public game…). The client can rule things out, but it cannot prove a thing can be met.',
  },
];

const verdictInfo = (v: DormantVerdict) => VERDICTS.find((x) => x.id === v)!;

function isVerdict(v: string | undefined): v is DormantVerdict {
  return VERDICTS.some((x) => x.id === v);
}

function MapButton({ build, row }: { build: string; row: DormantRow }) {
  const navigate = useNavigate();
  const world = row.world?.sno;
  const pos = row.pos;
  if (world == null || !pos) return null;
  return (
    <Tooltip content={`Open the map at ${pos.map((v) => v.toFixed(1)).join(', ')}`} relationship="label">
      <Button
        size="small"
        appearance="subtle"
        icon={<MapRegular />}
        onClick={() => {
          const at = placeOnMap(build, world, { x: pos[0], y: pos[1], z: pos[2] }, zoneKeyOf(row.markerSet?.name ?? undefined));
          void navigate({ to: '/map', search: row.source === 'global' && row.index != null ? { ...at, gm: row.index } : at });
        }}
      />
    </Tooltip>
  );
}

function What({ row, onOpen }: { row: DormantRow; onOpen: (sno: number) => void }) {
  const styles = useToolStyles();
  return (
    <>
      {row.actor ? <RefLink target={row.actor} onOpen={onOpen} /> : <Caption1 className={styles.muted}>No actor</Caption1>}
      <div className={styles.badges}>
        {row.actorType && <Caption1 className={styles.muted}>{row.actorType}</Caption1>}
        {row.data && <Caption1 className={styles.muted}>{row.data}</Caption1>}
        {row.new && (
          <Badge appearance="tint" color="brand" size="small">
            new
          </Badge>
        )}
      </div>
    </>
  );
}

function Where({ build, row, onOpen }: { build: string; row: DormantRow; onOpen: (sno: number) => void }) {
  const styles = useToolStyles();
  return (
    <>
      <div className={styles.badges}>
        {row.source === 'global' ? (
          <span className={styles.mono}>global marker #{row.index}</span>
        ) : (
          <span className={styles.mono}>marker #{row.nid}</span>
        )}
        <MapButton build={build} row={row} />
      </div>
      {row.markerSet && (
        <Caption1 className={styles.muted}>
          in <RefLink target={row.markerSet} onOpen={onOpen} />
        </Caption1>
      )}
      {(row.levelArea || row.world) && (
        <div>
          <Caption1 className={styles.muted}>
            {row.levelArea
              ? row.levelArea.display
                ? plainText(row.levelArea.display)
                : row.levelArea.name
              : row.world?.name}
          </Caption1>
        </div>
      )}
    </>
  );
}

export function Dormant({
  build,
  search,
  go,
  onOpen,
  builds,
}: {
  build: string;
  search: DetectiveSearch;
  go: (patch: Partial<DetectiveSearch>) => void;
  onOpen: (sno: number) => void;
  builds: BuildRow[];
}) {
  const styles = useToolStyles();
  const [limit, setLimit] = useState(PAGE);
  const vs = pickVs(builds, build, search.vs);
  const verdict = isVerdict(search.verdict) ? search.verdict : 'blocked';
  const text = search.text?.trim() || undefined;
  const lists = useQuery({ queryKey: ['watchLists'], queryFn: watchLists });
  const q = useQuery({
    queryKey: ['detectiveDormant', build, vs, verdict, search.fresh === true, search.watch, text, limit],
    queryFn: () => detectiveDormant(build, { vs, verdict, newOnly: search.fresh === true, watch: search.watch, text, limit }),
    placeholderData: keepPreviousData,
  });
  const data = q.data;
  const info = verdictInfo(verdict);

  // A new search with nothing on the open tab moves to the first tab that has matches (once per search, so
  // picking an empty tab by hand afterwards stays put).
  const jumpedFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!text || !data || q.isPlaceholderData || jumpedFor.current === text) return;
    jumpedFor.current = text;
    if ((data.counts[verdict] ?? 0) > 0) return;
    const first = VERDICTS.find((v) => (data.counts[v.id] ?? 0) > 0);
    if (first) {
      setLimit(PAGE);
      go({ verdict: first.id });
    }
  }, [text, data, q.isPlaceholderData, verdict, go]);

  return (
    <>
      <div className={styles.tools}>
        <Body1 className={styles.about}>
          Clickable things already placed in the world that wait on a <Term id="condition">condition</Term>: gizmos,
          portals and <Term id="globalmarker">global markers</Term> with a gizmo, visibility or enable condition. Each gets
          a verdict with its evidence. When the files can't tell, it says so.
        </Body1>
        <div className={styles.form}>
          <Input
            className={styles.input}
            contentBefore={<SearchRegular />}
            placeholder="Any part of a name, place, condition or SNO id"
            aria-label="Filter"
            value={search.text ?? ''}
            onChange={(_, d) => {
              setLimit(PAGE);
              go({ text: d.value || undefined });
            }}
          />
          <VsPicker ready={builds} build={build} vs={vs} onPick={(v) => go({ vs: v })} prefix="New since" />
          <div data-help="dormant-new">
            <Switch
              label="Only new"
              disabled={!vs}
              checked={search.fresh === true && !!vs}
              onChange={(_, d) => go({ fresh: d.checked || undefined })}
            />
          </div>
          <Dropdown
            className={styles.picker}
            aria-label="Watch list"
            value={search.watch ?? 'Any name'}
            selectedOptions={[search.watch ?? '']}
            onOptionSelect={(_, d) => go({ watch: d.optionValue || undefined })}
          >
            <Option value="" text="Any name">
              Any name
            </Option>
            {(lists.data ?? []).map((l) => (
              <Option key={l.name} value={l.name} text={`Watch list: ${l.name}`}>
                {`Watch list: ${l.name}`}
              </Option>
            ))}
          </Dropdown>
        </div>
        <TabList
          data-help="dormant-verdicts"
          selectedValue={verdict}
          onTabSelect={(_, d) => {
            setLimit(PAGE);
            go({ verdict: d.value as string });
          }}
        >
          {VERDICTS.map((v) => (
            <Tab key={v.id} value={v.id}>
              {v.label} {data ? `(${formatCount(data.counts[v.id] ?? 0)})` : ''}
            </Tab>
          ))}
        </TabList>
        <Caption1 className={styles.muted}>{info.about}</Caption1>
      </div>
      <div className={styles.scroll}>
        <ErrorNote error={q.error} />
        {q.isLoading && <Spinner size="small" label="Reading every gated marker set…" />}
        {data && (
          <>
            {data.rows.length === 0 ? (
              <Caption1 className={styles.muted}>
                {text && VERDICTS.some((v) => (data.counts[v.id] ?? 0) > 0)
                  ? `Nothing on this tab matches "${text}"; the other tabs show how many do.`
                  : 'Nothing here.'}
              </Caption1>
            ) : (
              <StackTable className={mergeClasses(styles.table, styles.fixed)}>
                <thead>
                  <tr>
                    <th className={styles.th} style={{ width: '24%' }}>What</th>
                    <th className={styles.th} style={{ width: '22%' }}>Where</th>
                    <th className={styles.th} style={{ width: '32%' }}>Waits on</th>
                    <th className={styles.th} style={{ width: '22%' }}>Why this verdict</th>
                  </tr>
                </thead>
                <tbody data-tour="dormant-rows">
                  {data.rows.map((r, i) => (
                    <tr
                      key={`${r.source}-${r.markerSet?.sno}-${r.nid ?? r.index}-${i}`}
                      data-tour-row={r.actor?.group && r.actor.name ? `${r.actor.group}/${r.actor.name}` : undefined}
                    >
                      <td className={styles.td}>
                        <What row={r} onOpen={onOpen} />
                      </td>
                      <td className={styles.td}>
                        <Where build={build} row={r} onOpen={onOpen} />
                      </td>
                      <td className={styles.td}>
                        {r.gates.map((g, j) => (
                          <div key={j}>
                            <Caption1 className={styles.muted}>{g.role}: </Caption1>
                            <RefLink target={g.condition} onOpen={onOpen} />
                            <pre className={styles.mono} style={{ whiteSpace: 'pre-wrap', margin: '2px 0 4px' }}>
                              {g.text}
                            </pre>
                          </div>
                        ))}
                      </td>
                      <td className={styles.td}>
                        <Badge appearance="tint" color={info.color}>
                          {verdictInfo(r.verdict).label}
                        </Badge>
                        {r.evidence.map((e, j) => (
                          <div key={j}>
                            <Caption1>{e}</Caption1>
                          </div>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </StackTable>
            )}
            <Caption1 className={styles.muted}>
              {formatCount(data.rows.length)} of {formatCount(data.total)} shown · {formatCount(data.setsRead)} marker sets read
              {data.setsSkipped > 0 ? ` (${formatCount(data.setsSkipped)} too large, skipped)` : ''}
            </Caption1>
            {data.rows.length < data.total && (
              <Button className={styles.more} onClick={() => setLimit((l) => l + PAGE)}>
                Show more
              </Button>
            )}
          </>
        )}
      </div>
    </>
  );
}
