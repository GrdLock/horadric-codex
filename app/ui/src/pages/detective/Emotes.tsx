// Detective → Emotes: quest steps that wait for a player's emote, where to stand and what happens next.
import { useMemo } from 'react';
import { Badge, Body1, Button, Caption1, Input, MessageBar, MessageBarBody, Spinner, Subtitle2, Switch, Tooltip } from '@fluentui/react-components';
import { MapRegular, SearchRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { detectiveEmotes, type EmoteInfo, type EmoteResponder, type EmoteStand } from '../../api';
import { formatCount } from '../../format';
import { Term } from '../../help/Term';
import { placeOnMap } from '../../map/links';
import { zoneKeyOf } from '../../map/globals';
import { plainText } from '../../markup';
import { Sentence } from '../entity/logic/Sentence';
import { ErrorNote, RefLink, useToolStyles, StackTable } from './common';
import type { DetectiveSearch } from '../DetectivePage';

function matches(text: string, ...names: (string | null | undefined)[]) {
  return !text || names.some((n) => n?.toLowerCase().includes(text));
}

function StandCell({ build, stand, onOpen }: { build: string; stand: EmoteStand[]; onOpen: (sno: number) => void }) {
  const styles = useToolStyles();
  const navigate = useNavigate();
  if (stand.length === 0)
    return <Caption1 className={styles.muted}>Anywhere: no marker step in this phase</Caption1>;
  return (
    <>
      {stand.map((s, i) => {
        const what = s.marker.marker;
        const pos = s.pos;
        return (
          <div key={`${s.marker.sno}-${s.marker.value}-${i}`} className={styles.badges}>
            {what ? <RefLink target={what} onOpen={onOpen} /> : <span className={styles.mono}>#{s.marker.value}</span>}
            {s.place && (
              <Caption1 className={styles.muted}>
                in {s.place.display ? plainText(s.place.display) : s.place.name}
              </Caption1>
            )}
            {s.world !== null && pos && (
              <Tooltip content={`Open the map at ${pos.map((v) => v.toFixed(1)).join(', ')}`} relationship="label">
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<MapRegular />}
                  onClick={(e) => {
                    e.stopPropagation();
                    void navigate({
                      to: '/map',
                      search: placeOnMap(build, s.world!, { x: pos[0], y: pos[1], z: pos[2] }, zoneKeyOf(s.marker.name ?? undefined)),
                    });
                  }}
                />
              </Tooltip>
            )}
          </div>
        );
      })}
    </>
  );
}

function EmoteBadge({ e, selected, onPick }: { e: EmoteInfo; selected: boolean; onPick: () => void }) {
  const others = e.otherFiles.map((o) => `${o.count} ${o.group}`).join(', ');
  const tip = [
    e.power ? `Power ${e.power.name}` : 'No power',
    `${e.responders} quest steps wait for it`,
    others && `also named by ${others}`,
    e.hashRefs > 0 && `${e.hashRefs} hash fields hold its name's hash`,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Tooltip content={tip} relationship="description">
      <Button size="small" appearance={selected ? 'primary' : 'secondary'} onClick={onPick}>
        {e.file.name} ({e.responders})
      </Button>
    </Tooltip>
  );
}

export function Emotes({
  build,
  search,
  go,
  onOpen,
}: {
  build: string;
  search: DetectiveSearch;
  go: (patch: Partial<DetectiveSearch>) => void;
  onOpen: (sno: number) => void;
}) {
  const styles = useToolStyles();
  const q = useQuery({ queryKey: ['detectiveEmotes', build], queryFn: () => detectiveEmotes(build) });
  const text = (search.text ?? '').trim().toLowerCase();
  const every = search.all === true;
  const data = q.data;
  const emotes = useMemo(
    () => (data?.emotes ?? []).filter((e) => (every || e.responders > 0) && matches(text, e.file.name, e.power?.name)),
    [data, every, text],
  );
  const responders = useMemo(
    () => (data?.responders ?? []).filter((r) => matches(text, r.emote, r.power.name, r.row.quest.name, r.row.quest.display)),
    [data, text],
  );
  const gated = useMemo(
    () => (data?.gated ?? []).filter((g) => matches(text, g.row.quest.name, g.row.quest.display, g.row.condition?.name)),
    [data, text],
  );
  const silent = (data?.emotes ?? []).filter((e) => e.responders === 0 && e.hashRefs === 0).length;

  const responderRow = (r: EmoteResponder, i: number) => (
    <tr key={`${r.row.quest.sno}-${r.row.callback}-${r.power.sno}-${i}`}>
      <td className={styles.td}>
        <b>{r.emote}</b>
        <br />
        <Caption1 className={styles.muted}>{r.power.name}</Caption1>
      </td>
      <td className={styles.td}>
        <RefLink target={r.row.quest} onOpen={onOpen} />
        {r.row.objective && <div>{plainText(r.row.objective)}</div>}
        {r.row.condition && (
          <Caption1 className={styles.muted}>
            only while <RefLink target={r.row.condition} onOpen={onOpen} />
          </Caption1>
        )}
      </td>
      <td className={styles.td}>
        <StandCell build={build} stand={r.stand} onOpen={onOpen} />
      </td>
      <td className={styles.td}>
        {r.next.length === 0 ? (
          <Caption1 className={styles.muted}>Left to the server: the quest names no next step</Caption1>
        ) : (
          r.next.map((n) => (
            <div key={n.phase}>
              {n.text ? plainText(n.text) : <Caption1 className={styles.muted}>Phase {n.phase} (no journal text)</Caption1>}
              {n.objectives.map((o) => (
                <div key={o}>
                  <Caption1 className={styles.muted}>→ {plainText(o)}</Caption1>
                </div>
              ))}
            </div>
          ))
        )}
      </td>
    </tr>
  );

  return (
    <>
      <div className={styles.tools}>
        <Body1 className={styles.about}>
          Quest steps that wait for a player to use an <Term id="emote">emote</Term>: where to stand and what happens next.
          Each emote plays a power; a step listens for that power. Steps unlocked by a{' '}
          <Term id="condition">condition</Term> about emotes are listed below them.
        </Body1>
        <div className={styles.form}>
          <Input
            className={styles.input}
            contentBefore={<SearchRegular />}
            placeholder="Part of an emote or quest name"
            aria-label="Filter"
            value={search.text ?? ''}
            onChange={(_, d) => go({ text: d.value || undefined })}
          />
          <Switch label="Show every emote" checked={every} onChange={(_, d) => go({ all: d.checked || undefined })} />
        </div>
        {data && (
          <div className={styles.badges} data-help="emotes-list">
            {emotes.map((e) => (
              <EmoteBadge
                key={e.file.sno}
                e={e}
                selected={text !== '' && e.file.name?.toLowerCase() === text}
                onPick={() => go({ text: e.file.name?.toLowerCase() === text ? undefined : (e.file.name ?? undefined) })}
              />
            ))}
          </div>
        )}
      </div>
      <div className={styles.scroll}>
        <ErrorNote error={q.error} />
        {q.isLoading && <Spinner size="small" label="Reading every quest…" />}
        {data && (
          <>
            {silent > 0 && (
              <MessageBar intent="info">
                <MessageBarBody>
                  {formatCount(silent)} of {formatCount(data.emotes.length)} emotes have no listener in the game files: no
                  quest step waits for them and no file holds their name's hash. If an animal or a townsperson reacts to one
                  in the game, the server decides it.
                </MessageBarBody>
              </MessageBar>
            )}
            <Subtitle2 as="h3">
              Steps that wait for an emote ({formatCount(responders.length)})
            </Subtitle2>
            <StackTable className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.th}>Emote</th>
                  <th className={styles.th}>Quest step</th>
                  <th className={styles.th}>Where to stand</th>
                  <th className={styles.th}>What happens next</th>
                </tr>
              </thead>
              <tbody>{responders.map(responderRow)}</tbody>
            </StackTable>
            <Subtitle2 as="h3" data-help="emotes-gated">
              Steps unlocked by an emote condition ({formatCount(gated.length)})
            </Subtitle2>
            {gated.length === 0 ? (
              <Caption1 className={styles.muted}>None.</Caption1>
            ) : (
              <StackTable className={styles.table}>
                <thead>
                  <tr>
                    <th className={styles.th}>Quest step</th>
                    <th className={styles.th}>Waits for</th>
                    <th className={styles.th}>Only once this holds</th>
                  </tr>
                </thead>
                <tbody>
                  {gated.map((g, i) => (
                    <tr key={`${g.row.quest.sno}-${g.row.callback}-${i}`}>
                      <td className={styles.td}>
                        <RefLink target={g.row.quest} onOpen={onOpen} />
                        {g.row.objective && <div>{plainText(g.row.objective)}</div>}
                      </td>
                      <td className={styles.td}>
                        <Sentence parts={[g.row.event]} />
                        {g.row.filters.map((f, j) => (
                          <div key={j}>
                            <Sentence parts={f} />
                          </div>
                        ))}
                      </td>
                      <td className={styles.td}>
                        {g.row.condition && <RefLink target={g.row.condition} onOpen={onOpen} />}
                        <pre className={styles.mono} style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>
                          {g.conditionText}
                        </pre>
                        {g.conditionText.includes('variable') && (
                          <Badge appearance="tint" color="informative">
                            Counted in variables: the server sets them
                          </Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </StackTable>
            )}
          </>
        )}
      </div>
    </>
  );
}
