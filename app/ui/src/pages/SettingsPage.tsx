import { useEffect, useState } from 'react';
import { Body1, Caption1, Field, makeStyles, Radio, RadioGroup, Subtitle2, tokens } from '@fluentui/react-components';
import { PageHeader } from './PageHeader';
import { useThemeMode, type ThemeMode } from '../theme';
import { getAppInfo, inTauri, type AppInfo } from '../tauri';

const useStyles = makeStyles({
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    marginBottom: '32px',
    maxWidth: '760px',
  },
  table: {
    borderCollapse: 'collapse',
  },
  label: {
    color: tokens.colorNeutralForeground2,
    paddingRight: '24px',
    paddingTop: '4px',
    paddingBottom: '4px',
    verticalAlign: 'top',
    whiteSpace: 'nowrap',
  },
  value: {
    fontFamily: tokens.fontFamilyMonospace,
    wordBreak: 'break-all',
  },
  muted: {
    color: tokens.colorNeutralForeground2,
  },
});

export function SettingsPage() {
  const styles = useStyles();
  const { mode, setMode } = useThemeMode();
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    let cancelled = false;
    getAppInfo()
      .then((result) => {
        if (!cancelled) setInfo(result);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <PageHeader title="Settings" />

      <section className={styles.section}>
        <Subtitle2 as="h2">Appearance</Subtitle2>
        <Field label="Theme">
          <RadioGroup value={mode} onChange={(_, data) => setMode(data.value as ThemeMode)}>
            <Radio value="system" label="Use Windows setting" />
            <Radio value="light" label="Light" />
            <Radio value="dark" label="Dark" />
          </RadioGroup>
        </Field>
      </section>

      <section className={styles.section}>
        <Subtitle2 as="h2">About</Subtitle2>
        <table className={styles.table}>
          <tbody>
            <tr>
              <td className={styles.label}>App version</td>
              <td className={styles.value}>{info?.appVersion ?? (inTauri() ? '…' : 'browser preview')}</td>
            </tr>
            <tr>
              <td className={styles.label}>Core version</td>
              <td className={styles.value}>{info?.coreVersion ?? '—'}</td>
            </tr>
            <tr>
              <td className={styles.label}>App data folder</td>
              <td className={styles.value}>{info?.appDataDir ?? '%LOCALAPPDATA%\\HoradricCodex'}</td>
            </tr>
          </tbody>
        </table>
        <Body1 className={styles.muted}>
          Horadric Codex only reads your JSON folders and game install; everything it writes goes to the app data
          folder.
        </Body1>
        <Caption1 className={styles.muted}>
          Fan-made tool. Not affiliated with, endorsed or sponsored by Blizzard Entertainment. Diablo is a trademark of
          Blizzard Entertainment, Inc. Game data is read from your own files and is never bundled with the app.
        </Caption1>
      </section>
    </>
  );
}
