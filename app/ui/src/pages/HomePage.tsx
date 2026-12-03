import { useEffect, useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Card,
  CardHeader,
  makeStyles,
  Subtitle2,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import { DatabaseRegular, FolderAddRegular, ShieldCheckmarkRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { groupCounts } from '../api';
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

const useStyles = makeStyles({
  toolbar: { display: 'flex', gap: '8px', marginBottom: '16px' },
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
        <Button appearance={appearance} icon={<FolderAddRegular />} disabledFocusable>
          Add build…
        </Button>
      </Tooltip>
    );
  }
  return (
    <Button appearance={appearance} icon={<FolderAddRegular />} onClick={onClick}>
      Add build…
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
  const [appDataDir, setAppDataDir] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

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
        description="Your indexed builds, the files in each group, and the files you pinned or opened recently. Pick a build in the switcher at the top to search it."
      />
      {builds.length > 0 && (
        <div className={styles.toolbar}>
          <AddButton appearance="secondary" onClick={() => setAdding(true)} />
        </div>
      )}
      <div className={styles.grid}>
        {builds.map((build) => (
          <BuildCard key={build.id} build={build} />
        ))}
        {builds.length === 0 && (
          <Card className={styles.card}>
            <CardHeader
              image={<DatabaseRegular className={styles.icon} />}
              header={<Subtitle2>No builds indexed yet</Subtitle2>}
            />
            <Body1 className={styles.body}>
              Pick a d4data JSON folder (the one that contains base, enUS_Text and enUS_Speech) and give it a name.
              The first index of a full export reads about 900,000 files and takes several minutes.
            </Body1>
            <div>
              <AddButton appearance="primary" onClick={() => setAdding(true)} />
            </div>
          </Card>
        )}
      </div>
      <div className={styles.readOnly}>
        <ShieldCheckmarkRegular className={styles.readOnlyIcon} aria-hidden />
        <Caption1>
          Read-only: your JSON folders and game install are never changed, and the app makes no network calls. Indexes
          and caches are stored in <span className={styles.path}>{appDataDir ?? '%LOCALAPPDATA%\\HoradricCodex'}</span>.
        </Caption1>
      </div>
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
      <AddBuildDialog open={adding} onOpenChange={setAdding} />
    </>
  );
}
