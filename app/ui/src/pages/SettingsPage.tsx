import { useEffect, useState } from 'react';
import { Body1, Body1Strong, Button, Caption1, Field, Link, makeStyles, Radio, RadioGroup, Subtitle2, Switch, tokens } from '@fluentui/react-components';
import { SparkleRegular } from '@fluentui/react-icons';
import { PageHeader } from './PageHeader';
import { EnumEditor } from './settings/EnumEditor';
import { MapSettings } from './settings/MapSettings';
import { NoiseRulesEditor } from './settings/NoiseRulesEditor';
import { StorageSettings } from './settings/StorageSettings';
import { UpdateSettings } from './settings/UpdateSettings';
import { D4dataCheckSettings } from './settings/D4dataCheckSettings';
import { THEME_CHOICES, useThemeMode, type ThemeMode } from '../theme';
import { NAV_POSITION_CHOICES, setNavPosition, useNavPosition, type NavPosition } from '../shell/navPosition';
import { getAppInfo, inTauri, openCommunity, type AppInfo } from '../tauri';
import { WhatsNewDialog } from '../whatsnew/WhatsNew';
import { notesUpTo } from '../whatsnew/notes';
import logoUrl from '../../../../assets/logo/logo.webp';
import { COMMUNITY_HEADLINE, CREDIT_LINE } from '../community/community';
import { setShareCredit, useShareCredit } from '../community/credit';
import { CommunityMark } from '../community/mark';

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
  community: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    paddingTop: '12px',
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  communityMark: { flexShrink: 0, color: tokens.colorBrandForeground1 },
  communityText: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '2px' },
  headline: { color: tokens.colorBrandForeground1 },
});

export function SettingsPage() {
  const styles = useStyles();
  const { mode, setMode } = useThemeMode();
  const navPosition = useNavPosition();
  const shareCredit = useShareCredit();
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
        <Field label="Theme" hint="The brush button at the top right switches it too.">
          <RadioGroup value={mode} onChange={(_, data) => setMode(data.value as ThemeMode)}>
            {THEME_CHOICES.map((c) => (
              <Radio
                key={c.mode}
                value={c.mode}
                label={c.mode === 'grimoire' ? `${c.label}: ${c.hint.toLowerCase()}` : c.label}
              />
            ))}
          </RadioGroup>
        </Field>
        <Field label="Menu position" hint="The sections as a column on the left, or as a row across the top.">
          <RadioGroup value={navPosition} onChange={(_, data) => setNavPosition(data.value as NavPosition)}>
            {NAV_POSITION_CHOICES.map((c) => (
              <Radio key={c.position} value={c.position} label={c.label} />
            ))}
          </RadioGroup>
        </Field>
      </section>

      <section className={styles.section}>
        <Subtitle2 as="h2">Sharing</Subtitle2>
        <Switch
          checked={shareCredit}
          onChange={(_, data) => setShareCredit(data.checked)}
          label="Add a credit line to posts and exported images"
        />
        <Caption1 className={styles.muted}>
          “{CREDIT_LINE}” as the last line of a notebook copied as Markdown, saved as .md or split into posts, and small
          in the corner of graph pictures (saved as PNG or SVG, or copied).
        </Caption1>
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
        <D4dataCheckSettings />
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
          folder. Its only network requests are the daily checks for a new version and a new d4data commit (Updates,
          above), installing an update when you ask, and Get or Update d4data.
        </Body1>
        <div className={styles.community} aria-label="Community">
          <CommunityMark size={42} className={styles.communityMark} />
          <div className={styles.communityText}>
            <Body1Strong className={styles.headline}>{COMMUNITY_HEADLINE}</Body1Strong>
            <Link onClick={() => void openCommunity().catch(() => undefined)}>Join on Discord</Link>
          </div>
        </div>
        <Caption1 className={styles.muted}>
          Fan-made tool. Not affiliated with, endorsed or sponsored by Blizzard Entertainment. Diablo, Diablo IV and the
          Diablo IV logo are trademarks of Blizzard Entertainment, Inc. Game data is read from your own files and is
          never bundled with the app.
        </Caption1>
      </section>
    </>
  );
}
