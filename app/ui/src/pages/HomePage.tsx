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
import { PageHeader } from './PageHeader';
import { getAppInfo, inTauri } from '../tauri';
import { useBuilds } from '../builds';
import { BuildCard } from './home/BuildCard';
import { AddBuildDialog } from './home/AddBuildDialog';

const useStyles = makeStyles({
  toolbar: { display: 'flex', gap: '8px', marginBottom: '16px' },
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
});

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
  const { builds } = useBuilds();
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
        description="Your indexed builds. Pick one in the switcher at the top to search it; counts per group, changes between builds and pinned items arrive in later milestones."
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
        <Card className={styles.card}>
          <CardHeader
            image={<ShieldCheckmarkRegular className={styles.icon} />}
            header={<Subtitle2>Read-only by design</Subtitle2>}
          />
          <Body1 className={styles.body}>
            Horadric Codex only reads your JSON folders and game install. It never changes them and makes no network
            calls.
          </Body1>
          <Caption1 className={styles.body}>
            Indexes and caches are stored in{' '}
            <span className={styles.path}>{appDataDir ?? '%LOCALAPPDATA%\\HoradricCodex'}</span>
          </Caption1>
        </Card>
      </div>
      <AddBuildDialog open={adding} onOpenChange={setAdding} />
    </>
  );
}
