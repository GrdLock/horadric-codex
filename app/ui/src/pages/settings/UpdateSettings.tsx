import { useState } from 'react';
import { Body1, Button, Caption1, Link, makeStyles, Switch, tokens } from '@fluentui/react-components';
import { inTauri } from '../../tauri';
import {
  checkForUpdate,
  openRelease,
  openUpdateDialog,
  setUpdateCheck,
  useSetUpdateStatus,
  useUpdateStatus,
} from '../../update/update';

const useStyles = makeStyles({
  row: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' },
  muted: { color: tokens.colorNeutralForeground2 },
});

function when(secs: number): string {
  return new Date(secs * 1000).toLocaleString();
}

/** Settings → Updates: the daily check of GitHub's release list, on by default. */
export function UpdateSettings() {
  const styles = useStyles();
  const { data, isFetching } = useUpdateStatus();
  const store = useSetUpdateStatus();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!inTauri()) return <Body1 className={styles.muted}>Update checks run in the desktop app.</Body1>;

  const checkNow = () => {
    setChecking(true);
    setError(null);
    checkForUpdate(true)
      .then(store)
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setChecking(false));
  };
  const busy = checking || isFetching;
  const latest = data?.latest;

  return (
    <>
      <Switch
        label="Check GitHub for new versions once a day"
        checked={data?.enabled ?? true}
        disabled={!data}
        onChange={(_, d) => void setUpdateCheck(d.checked).then(store)}
      />
      <Caption1 className={styles.muted}>
        One request to GitHub's list of Horadric Codex releases, sent when the app starts if a day has passed. Nothing
        about you or your data is sent. When a newer version is out, Update available appears next to Settings. Click it to
        download the new version (its signature is checked first) and install it; nothing is downloaded or installed
        until you do. The portable copy opens the release page instead.
      </Caption1>
      <div className={styles.row}>
        <Button size="small" onClick={checkNow} disabled={busy}>
          {busy ? 'Checking…' : 'Check now'}
        </Button>
        {data && (
          <Body1 aria-live="polite">
            {data.newer && latest ? (
              <>
                Version {latest.version} is out (you have {data.current}).{' '}
                {data.installable ? (
                  <Link onClick={openUpdateDialog}>Download and install</Link>
                ) : (
                  <Link onClick={() => void openRelease(latest.tag)}>Open the release page</Link>
                )}
              </>
            ) : data.checkedAt ? (
              `You have the latest version (${data.current}).`
            ) : (
              `Version ${data.current}; not checked yet.`
            )}
          </Body1>
        )}
      </div>
      {data?.checkedAt && <Caption1 className={styles.muted}>Last checked {when(data.checkedAt)}.</Caption1>}
      {(error ?? data?.error) && (
        <Caption1 className={styles.muted}>The last check didn't get through: {error ?? data?.error}</Caption1>
      )}
    </>
  );
}
