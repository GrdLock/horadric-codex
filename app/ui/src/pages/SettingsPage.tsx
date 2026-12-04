import { useEffect, useState } from 'react';
import { Body1, Button, Caption1, Field, Link, makeStyles, Radio, RadioGroup, Subtitle2, Switch, tokens } from '@fluentui/react-components';
import { HELP_PULSE_KEY } from '../help/store';
import { SparkleRegular } from '@fluentui/react-icons';
import { PageHeader } from './PageHeader';
import { EnumEditor } from './settings/EnumEditor';
import { MapSettings } from './settings/MapSettings';
import { NoiseRulesEditor } from './settings/NoiseRulesEditor';
import { StorageSettings } from './settings/StorageSettings';
import { UpdateSettings } from './settings/UpdateSettings';
import { useThemeMode, type ThemeMode } from '../theme';
import { getAppInfo, inTauri, openCommunity, type AppInfo } from '../tauri';
import { WhatsNewDialog } from '../whatsnew/WhatsNew';
import { notesUpTo } from '../whatsnew/notes';
import logoUrl from '../../../../assets/logo/logo.webp';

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
  about: {
    display: 'flex',
    gap: '24px',
    alignItems: 'flex-start',
  },
  logo: {
    width: '120px',
    flexShrink: 0,
    borderRadius: tokens.borderRadiusLarge,
  },
});

/** The first-run pulse on the "?" (Explain this screen) button. */
function HelpPulseSetting() {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(HELP_PULSE_KEY) !== 'off';
    } catch {
      return true;
    }
  });
  return (
    <Switch
      checked={on}
      label="Make the ? (Explain this screen) button pulse until I have opened it once"
      onChange={(_, d) => {
        setOn(d.checked);
        try {
          localStorage.setItem(HELP_PULSE_KEY, d.checked ? 'on' : 'off');
        } catch {
          /* storage off */
        }
      }}
    />
  );
}

export function SettingsPage() {
  const styles = useStyles();
  const { mode, setMode } = useThemeMode();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);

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
      <PageHeader title="Settings" help="page.settings" />

      <section className={styles.section}>
        <Subtitle2 as="h2">Appearance</Subtitle2>
        <Field label="Theme">
          <RadioGroup value={mode} onChange={(_, data) => setMode(data.value as ThemeMode)}>
            <Radio value="system" label="Use Windows setting" />
            <Radio value="light" label="Light" />
            <Radio value="dark" label="Dark" />
          </RadioGroup>
        </Field>
        <HelpPulseSetting />
      </section>

      <section className={styles.section}>
        <Subtitle2 as="h2">Enum names</Subtitle2>
        <EnumEditor />
      </section>

      <section className={styles.section}>
        <Subtitle2 as="h2">Compare noise rules</Subtitle2>
        <NoiseRulesEditor />
      </section>

      <section className={styles.section} data-help="settings-map">
        <Subtitle2 as="h2">Map</Subtitle2>
        <MapSettings />
      </section>

      <section className={styles.section}>
        <Subtitle2 as="h2">Storage</Subtitle2>
        <StorageSettings />
      </section>

      <section className={styles.section}>
        <Subtitle2 as="h2">Updates</Subtitle2>
        <UpdateSettings />
      </section>

      <section className={styles.section}>
        <Subtitle2 as="h2">About</Subtitle2>
        <div className={styles.about}>
          <img src={logoUrl} alt="Horadric Codex logo" className={styles.logo} />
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
        </div>
        <div>
          <Button icon={<SparkleRegular />} onClick={() => setWhatsNewOpen(true)}>
            What's new
          </Button>
        </div>
        <WhatsNewDialog
          open={whatsNewOpen}
          notes={notesUpTo(info?.appVersion)}
          current={info?.appVersion}
          onClose={() => setWhatsNewOpen(false)}
        />
        <Body1 className={styles.muted}>
          Horadric Codex only reads your JSON folders and game install; everything it writes goes to the app data
          folder. Its only network requests are the daily update check and installing an update when you ask (Updates,
          above), and Get or Update d4data.
        </Body1>
        <Body1>
          Thanks to the <strong>D4 - Not Finding A Cow Level</strong> Discord community.{' '}
          <Link onClick={() => void openCommunity().catch(() => undefined)}>Join on Discord</Link>
        </Body1>
        <Caption1 className={styles.muted}>
          Fan-made tool. Not affiliated with, endorsed or sponsored by Blizzard Entertainment. Diablo, Diablo IV and the
          Diablo IV logo are trademarks of Blizzard Entertainment, Inc. Game data is read from your own files and is
          never bundled with the app.
        </Caption1>
      </section>
    </>
  );
}
