import { useState } from 'react';
import { Body1, Button, Caption1, makeStyles, Switch, tokens } from '@fluentui/react-components';
import { inTauri } from '../../tauri';
import { checkD4data, copyName, setD4dataCheck, useD4dataCheck, useSetD4dataCheck } from '../../d4data/check';

const useStyles = makeStyles({
  row: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' },
  muted: { color: tokens.colorNeutralForeground2 },
});

function when(secs: number): string {
  return new Date(secs * 1000).toLocaleString();
}

/** Settings → Updates: the daily check for a new d4data commit, on by default. */
export function D4dataCheckSettings() {
  const styles = useStyles();
  const { data, isFetching } = useD4dataCheck();
  const store = useSetD4dataCheck();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!inTauri()) return null;

  const checkNow = () => {
    setChecking(true);
    setError(null);
    checkD4data(true)
      .then(store)
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setChecking(false));
  };
  const toggle = (enabled: boolean) => {
    void setD4dataCheck(enabled)
      .then(() => checkD4data(false))
      .then(store)
      .catch((e: unknown) => setError(String(e)));
  };
  const busy = checking || isFetching;

  return (
    <>
      <Switch
        label="Check d4data for a new commit once a day"
        checked={data?.enabled ?? true}
        disabled={!data}
        onChange={(_, d) => toggle(d.checked)}
      />
      <Caption1 className={styles.muted}>
        Only while you have a d4data copy that Horadric Codex made (Get d4data). When the app starts, if a day has passed,
        Git asks github.com/DiabloTools/d4data for its latest commit; nothing is downloaded and nothing about you is
        sent. A copy that's behind gets an Update button on Home, which asks before it downloads. Copies you made
        yourself, and JSON you built from your install, are never checked or changed.
      </Caption1>
      <div className={styles.row}>
        <Button size="small" onClick={checkNow} disabled={busy}>
          {busy ? 'Checking…' : 'Check d4data now'}
        </Button>
        {data && (
          <Body1 aria-live="polite">
            {data.clones === 0
              ? 'No d4data copy made by the app yet.'
              : data.behind.length > 0
                ? `New commit ${data.latest ?? ''}: ${data.behind.map(copyName).join(', ')} ${data.behind.length === 1 ? 'is' : 'are'} behind (Home has Update).`
                : data.checkedAt
                  ? `Your d4data ${data.clones === 1 ? 'copy is' : 'copies are'} on the latest commit${data.latest ? ` (${data.latest})` : ''}.`
                  : 'Not checked yet.'}
          </Body1>
        )}
      </div>
      {data?.checkedAt && <Caption1 className={styles.muted}>Last checked {when(data.checkedAt)}.</Caption1>}
      {(error ?? data?.error) && (
        <Caption1 className={styles.muted}>The last d4data check didn't get through: {error ?? data?.error}</Caption1>
      )}
    </>
  );
}
