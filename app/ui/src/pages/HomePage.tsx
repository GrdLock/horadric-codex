import { useEffect, useState } from 'react';
import {
  Body1,
  Button,
  Card,
  CardHeader,
  Caption1,
  makeStyles,
  Subtitle2,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import { DatabaseRegular, FolderAddRegular, ShieldCheckmarkRegular } from '@fluentui/react-icons';
import { PageHeader } from './PageHeader';
import { getAppInfo } from '../tauri';

const useStyles = makeStyles({
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
    gap: '16px',
    maxWidth: '1100px',
  },
  card: {
    padding: '20px',
  },
  icon: {
    fontSize: '28px',
    color: tokens.colorBrandForeground1,
  },
  body: {
    color: tokens.colorNeutralForeground2,
  },
  path: {
    fontFamily: tokens.fontFamilyMonospace,
    wordBreak: 'break-all',
  },
});

export function HomePage() {
  const styles = useStyles();
  const [appDataDir, setAppDataDir] = useState<string | null>(null);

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
        description="Your indexed builds, counts per group, what changed between builds, and your recent and pinned items will appear here."
      />
      <div className={styles.grid}>
        <Card className={styles.card}>
          <CardHeader
            image={<DatabaseRegular className={styles.icon} />}
            header={<Subtitle2>No builds indexed yet</Subtitle2>}
          />
          <Body1 className={styles.body}>
            Pick a d4data JSON folder (the one that contains base, enUS_Text and enUS_Speech) and give it a label.
            Indexing arrives in milestone M1.
          </Body1>
          <div>
            <Tooltip content="Coming in M1" relationship="description">
              <Button appearance="primary" icon={<FolderAddRegular />} disabledFocusable>
                Add build…
              </Button>
            </Tooltip>
          </div>
        </Card>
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
    </>
  );
}
