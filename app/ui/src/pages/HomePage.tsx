import { useEffect, useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Card,
  CardHeader,
  makeStyles,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Subtitle2,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import {
  ArrowDownloadRegular,
  DatabaseRegular,
  FolderAddRegular,
  GamesRegular,
  ShieldCheckmarkRegular,
  SparkleRegular,
} from '@fluentui/react-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { groupCounts, onTripwiresEvent, tripwiresCheck } from '../api';
import { formatCount } from '../format';
import { groupColor } from '../groups';
import { clearRecent, usePinned, useRecent, type EntityRef } from '../recent';
import { EntityList } from './home/EntityList';
import { PageHeader } from './PageHeader';
import { getAppInfo, inTauri } from '../tauri';
import { useBuilds } from '../builds';
import { BuildCard } from './home/BuildCard';
import { AddBuildDialog } from './home/AddBuildDialog';
import { ChangesSince } from './home/ChangesSince';
import { Leads } from './home/Leads';
import { setHomeHidden, StartHere, useHomeHidden } from './home/StartHere';
import { Community } from './home/Community';
import { d4dataClones, insideClone, progressText } from '../d4data/api';
import { D4dataDialog, type D4dataMode } from '../d4data/D4dataDialog';
import { useD4dataJob } from '../d4data/watch';
import { copyName, useD4dataCheck } from '../d4data/check';
import { FromGameDialog } from '../fromgame/FromGameDialog';
import { progressText as fromGameProgress } from '../fromgame/api';
import { useFromGameJob } from '../fromgame/watch';

const useStyles = makeStyles({
  toolbar: { display: 'flex', gap: '8px', marginBottom: '16px', alignItems: 'center', flexWrap: 'wrap' },
  notices: { display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '16px', maxWidth: '1200px' },
  cardActions: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  // a one-line note under the builds, not a card of its own the size of a build
  readOnly: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    marginTop: '12px',
    maxWidth: '1200px',
    color: tokens.colorNeutralForeground3,
  },
  readOnlyIcon: { fontSize: '16px', flexShrink: 0, color: tokens.colorBrandForeground1 },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
    gap: '16px',
    maxWidth: '1200px',
  },
  card: { padding: '20px' },
  icon: { fontSize: '28px', color: tokens.colorBrandForeground1 },
  body: { color: tokens.colorNeutralForeground2 },
  path: { fontFamily: tokens.fontFamilyMonospace, wordBreak: 'break-all' },
  section: { marginTop: '32px', maxWidth: '1200px' },
  sectionHead: { display: 'flex', alignItems: 'baseline', gap: '12px', marginBottom: '8px' },
  muted: { color: tokens.colorNeutralForeground3 },
  groups: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: '2px 16px' },
  group: { display: 'flex', alignItems: 'center', gap: '8px', padding: '3px 0', minWidth: 0 },
  groupName: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  dot: { width: '9px', height: '9px', borderRadius: '50%', flexShrink: 0 },
  lists: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))', gap: '24px' },
});

const GROUPS_SHOWN = 36;

function GroupCounts({ buildId, label }: { buildId: string; label: string }) {
  const styles = useStyles();
  const [all, setAll] = useState(false);
  const { data } = useQuery({ queryKey: ['groups', buildId], queryFn: () => groupCounts(buildId) });
  if (!data || data.length === 0) return null;
  const sorted = [...data].sort((a, b) => b.files - a.files);
  const shown = all ? sorted : sorted.slice(0, GROUPS_SHOWN);
  return (
    <section className={styles.section}>
      <div className={styles.sectionHead}>
        <Subtitle2>Files per group in {label}</Subtitle2>
        <Caption1 className={styles.muted}>
          {formatCount(data.length)} groups · {formatCount(data.reduce((n, g) => n + g.files, 0))} files
        </Caption1>
      </div>
      <div className={styles.groups}>
        {shown.map((g) => (
          <div key={g.group} className={styles.group}>
            <span className={styles.dot} style={{ backgroundColor: groupColor(g.group) }} />
            <Body1 className={styles.groupName}>{g.group}</Body1>
            <Caption1 className={styles.muted}>{formatCount(g.files)}</Caption1>
          </div>
        ))}
      </div>
      {sorted.length > GROUPS_SHOWN && (
        <Button size="small" appearance="subtle" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${formatCount(sorted.length)}`}
        </Button>
      )}
    </section>
  );
}

function AddButton({ onClick, appearance }: { onClick: () => void; appearance: 'primary' | 'secondary' }) {
  if (!inTauri()) {
    return (
      <Tooltip content="Available in the desktop app" relationship="description">
        <Button appearance={appearance} icon={<FolderAddRegular />} disabledFocusable data-help="home-add-build">
          Add build…
        </Button>
      </Tooltip>
    );
  }
  return (
    <Button appearance={appearance} icon={<FolderAddRegular />} onClick={onClick} data-help="home-add-build">
      Add build…
    </Button>
  );
}

function GetD4dataButton({ onClick, appearance }: { onClick: () => void; appearance: 'primary' | 'secondary' }) {
  if (!inTauri()) return null;
  return (
    <Button appearance={appearance} icon={<ArrowDownloadRegular />} onClick={onClick}>
      Get d4data…
    </Button>
  );
}

function FromGameButton({ onClick }: { onClick: () => void }) {
  if (!inTauri()) return null;
  return (
    <Button appearance="secondary" icon={<GamesRegular />} onClick={onClick}>
      Build from your install…
    </Button>
  );
}

export function HomePage() {
  const styles = useStyles();
  const { builds, selected } = useBuilds();
  const navigate = useNavigate();
  const recent = useRecent();
  const pinned = usePinned();
  const known = new Set(builds.map((b) => b.id));
  const labelOf = (id: string) => builds.find((b) => b.id === id)?.label;
  const mixed = new Set([...recent, ...pinned].map((e) => e.build)).size > 1;
  const openRef = (e: EntityRef) =>
    void navigate({ to: '/entity/$build/$sno', params: { build: e.build, sno: String(e.sno) } });
  const startHereHidden = useHomeHidden('startHere');
  const leadsHidden = useHomeHidden('leads');
  const communityHidden = useHomeHidden('community');
  const [appDataDir, setAppDataDir] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addFolder, setAddFolder] = useState<string | null>(null);
  const [d4data, setD4data] = useState<D4dataMode | null>(null);
  const job = useD4dataJob();
  const d4dataCheck = useD4dataCheck();
  // copies behind the latest d4data commit, except the one updating now
  const behind = (d4dataCheck.data?.behind ?? []).filter((c) => !job || !insideClone(c.folder, job.folder));
  const [fromGame, setFromGame] = useState(false);
  const extractJob = useFromGameJob();
  const { data: clones = [] } = useQuery({ queryKey: ['d4dataClones'], queryFn: d4dataClones, enabled: inTauri() });
  const queryClient = useQueryClient();
  const { data: trips } = useQuery({ queryKey: ['tripwires'], queryFn: () => tripwiresCheck(), enabled: inTauri() && builds.length > 0 });
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void onTripwiresEvent(() => void queryClient.invalidateQueries({ queryKey: ['tripwires'] })).then((fn) => {
      if (gone) fn();
      else off = fn;
    });
    return () => {
      gone = true;
      off?.();
    };
  }, [queryClient]);
  const tripped = trips?.changed ?? 0;
  const cloneOf = (root: string) => clones.find((c) => insideClone(root, c.folder))?.folder ?? null;
  // clones the app made that no build reads from yet (e.g. the download finished while Home wasn't open)
  const unindexed = clones.filter(
    (c) => c.jsonFolder && !builds.some((b) => insideClone(b.root, c.folder)) && job?.folder !== c.folder,
  );
  const addBuild = (folder: string | null) => {
    setAddFolder(folder);
    setAdding(true);
  };

  useEffect(() => {
    let cancelled = false;
    getAppInfo()
      .then((info) => {
        if (!cancelled) setAppDataDir(info?.appDataDir ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <PageHeader
        title="Home"
        help="page.home"
        description="Your indexed builds, the files in each group, and the files you pinned or opened recently. Pick a build in the switcher at the top to search it."
      />
      {builds.length > 0 && (
        <div className={styles.toolbar}>
          <AddButton appearance="secondary" onClick={() => addBuild(null)} />
          <GetD4dataButton appearance="secondary" onClick={() => setD4data({ kind: 'get' })} />
          <FromGameButton onClick={() => setFromGame(true)} />
          {(startHereHidden || leadsHidden || communityHidden) && (
            <Button
              appearance="subtle"
              icon={<SparkleRegular />}
              onClick={() => {
                setHomeHidden('startHere', false);
                setHomeHidden('leads', false);
                setHomeHidden('community', false);
              }}
            >
              Start here
            </Button>
          )}
        </div>
      )}
      {(job || extractJob || unindexed.length > 0 || behind.length > 0 || tripped > 0) && (
        <div className={styles.notices}>
          {tripped > 0 && trips && (
            <MessageBar intent="warning">
              <MessageBarBody>
                {tripped === 1 ? '1 tripwire changed' : `${tripped} tripwires changed`} in {trips.build}
                {trips.before ? ` since ${trips.before}` : ''}.
              </MessageBarBody>
              <MessageBarActions>
                <Button size="small" onClick={() => void navigate({ to: '/detective', search: { tool: 'tripwires' } })}>
                  Show
                </Button>
              </MessageBarActions>
            </MessageBar>
          )}
          {job && (
            <MessageBar intent="info">
              <MessageBarBody>
                {job.kind === 'clone' ? 'Getting d4data' : 'Updating d4data'}:{' '}
                {job.progress ? progressText(job.progress) : 'starting git…'}
              </MessageBarBody>
              <MessageBarActions>
                <Button
                  size="small"
                  onClick={() => setD4data(job.kind === 'clone' ? { kind: 'get' } : { kind: 'update', folder: job.folder })}
                >
                  Show
                </Button>
              </MessageBarActions>
            </MessageBar>
          )}
          {extractJob && (
            <MessageBar intent="info">
              <MessageBarBody>
                Building JSON from your install (keep Diablo IV closed):{' '}
                {extractJob.progress ? fromGameProgress(extractJob.progress) : 'opening the install…'}
              </MessageBarBody>
              <MessageBarActions>
                <Button size="small" onClick={() => setFromGame(true)}>
                  Show
                </Button>
              </MessageBarActions>
            </MessageBar>
          )}
          {behind.map((c) => (
            <MessageBar key={`behind-${c.folder}`} intent="info">
              <MessageBarBody>
                d4data has a new commit: {copyName(c)} is behind.
              </MessageBarBody>
              <MessageBarActions>
                <Button size="small" onClick={() => setD4data({ kind: 'update', folder: c.folder })}>
                  Update…
                </Button>
              </MessageBarActions>
            </MessageBar>
          ))}
          {unindexed.map((c) => (
            <MessageBar key={c.folder} intent="success">
              <MessageBarBody>
                d4data {c.version ?? ''} in <span className={styles.path}>{c.folder}</span> isn’t indexed yet.
              </MessageBarBody>
              <MessageBarActions>
                <Button size="small" onClick={() => addBuild(c.jsonFolder)}>
                  Add as a build…
                </Button>
              </MessageBarActions>
            </MessageBar>
          ))}
        </div>
      )}
      {builds.length > 0 && !startHereHidden && <StartHere />}
      <div className={styles.grid}>
        {builds.map((build) => (
          <BuildCard
            key={build.id}
            build={build}
            d4dataClone={cloneOf(build.root)}
            onUpdateD4data={(folder) => setD4data({ kind: 'update', folder })}
          />
        ))}
        {builds.length === 0 && (
          <Card className={styles.card}>
            <CardHeader
              image={<DatabaseRegular className={styles.icon} />}
              header={<Subtitle2>No builds indexed yet</Subtitle2>}
            />
            <Body1 className={styles.body}>
              Pick a Diablo IV data JSON export folder (the one that contains base, enUS_Text and enUS_Speech) and give it
              a name. The first index of a full export reads about 900,000 files and takes several minutes.
              {inTauri() && ' No export yet? Get d4data downloads the community export for you (about 21 GB).'}
            </Body1>
            <div className={styles.cardActions}>
              <AddButton appearance="primary" onClick={() => addBuild(null)} />
              <GetD4dataButton appearance="secondary" onClick={() => setD4data({ kind: 'get' })} />
              <FromGameButton onClick={() => setFromGame(true)} />
            </div>
          </Card>
        )}
      </div>
      <div className={styles.readOnly}>
        <ShieldCheckmarkRegular className={styles.readOnlyIcon} aria-hidden />
        <Caption1>
          Read-only: your JSON folders and game install are never changed. The app's only network requests are daily
          checks for a new version and a new d4data commit (Settings → Updates, each can be turned off) and getting or
          updating either when you ask.
          Indexes and caches are stored in <span className={styles.path}>{appDataDir ?? '%LOCALAPPDATA%\\HoradricCodex'}</span>.
        </Caption1>
      </div>
      {builds.length > 0 && !communityHidden && <Community />}
      {selected?.state === 'ready' && inTauri() && !leadsHidden && <Leads build={selected} />}
      {selected && <ChangesSince build={selected} />}
      {(pinned.some((e) => known.has(e.build)) || recent.some((e) => known.has(e.build))) && (
        <section className={styles.section}>
          <div className={styles.lists}>
            {pinned.some((e) => known.has(e.build)) && (
              <div>
                <div className={styles.sectionHead}>
                  <Subtitle2>Pinned</Subtitle2>
                </div>
                <EntityList
                  items={pinned.filter((e) => known.has(e.build))}
                  onPick={openRef}
                  buildLabel={mixed ? labelOf : undefined}
                />
              </div>
            )}
            {recent.some((e) => known.has(e.build)) && (
              <div>
                <div className={styles.sectionHead}>
                  <Subtitle2>Recent</Subtitle2>
                  <Button size="small" appearance="subtle" onClick={clearRecent}>
                    Clear
                  </Button>
                </div>
                <EntityList
                  items={recent.filter((e) => known.has(e.build)).slice(0, 15)}
                  onPick={openRef}
                  buildLabel={mixed ? labelOf : undefined}
                />
              </div>
            )}
          </div>
        </section>
      )}
      {selected && <GroupCounts buildId={selected.id} label={selected.label} />}
      <AddBuildDialog
        open={adding}
        initialFolder={addFolder}
        onOpenChange={(open) => {
          setAdding(open);
          if (!open) setAddFolder(null);
        }}
      />
      <D4dataDialog
        open={d4data !== null}
        mode={d4data ?? { kind: 'get' }}
        onOpenChange={(open) => {
          if (!open) setD4data(null);
        }}
        onAddBuild={(folder) => addBuild(folder)}
      />
      <FromGameDialog
        open={fromGame}
        onOpenChange={setFromGame}
        onGetD4data={() => {
          setFromGame(false);
          setD4data({ kind: 'get' });
        }}
        onAddBuild={(folder) => addBuild(folder)}
      />
    </>
  );
}
