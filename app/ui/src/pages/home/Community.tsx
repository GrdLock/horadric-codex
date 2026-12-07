// Home's "Community" section: one card saying whose tool this is, with Join the Discord (the user's browser opens the
// invite) and Share a finding (Notebooks). Hidden with × like Start here and the leads; the Start here button in Home's
// toolbar brings all three back.
import { Body1, Body1Strong, Button, Card, makeStyles, mergeClasses, Subtitle2, tokens, Tooltip } from '@fluentui/react-components';
import { DismissRegular } from '@fluentui/react-icons';
import { useNavigate } from '@tanstack/react-router';
import { COMMUNITY_HEADLINE, COMMUNITY_SUBLINE } from '../../community/community';
import { CommunityMark } from '../../community/mark';
import { openCommunity } from '../../tauri';
import { useThemeMode } from '../../theme';
import { setHomeHidden } from './StartHere';

const useStyles = makeStyles({
  section: { marginTop: '24px', maxWidth: '1200px' },
  head: { display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '8px' },
  spacer: { flex: '1 1 auto' },
  card: {
    display: 'flex',
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '14px 24px',
    padding: '16px 18px',
  },
  mark: { flexShrink: 0, color: tokens.colorNeutralForeground2 },
  markGold: { color: tokens.colorBrandForeground1 },
  text: { flex: '1 1 360px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' },
  headlineGold: { color: tokens.colorBrandForeground1 },
  sub: { color: tokens.colorNeutralForeground2 },
  actions: { display: 'flex', flexWrap: 'wrap', gap: '8px' },
  // in Home's right column: the buttons on their own line under the text
  sideActions: { flexBasis: '100%' },
});

/** `side`: in Home's narrow right column (two columns on a wide window). */
export function Community({ side = false }: { side?: boolean }) {
  const styles = useStyles();
  const navigate = useNavigate();
  const grimoire = useThemeMode().mode === 'grimoire';
  return (
    <section className={styles.section} aria-label="Community">
      <div className={styles.head}>
        <Subtitle2 as="h2">Community</Subtitle2>
        <div className={styles.spacer} />
        <Tooltip content="Hide the community card (the Start here button above brings it back)" relationship="label">
          <Button appearance="subtle" size="small" icon={<DismissRegular />} onClick={() => setHomeHidden('community', true)} />
        </Tooltip>
      </div>
      <Card className={styles.card}>
        <CommunityMark size={42} className={mergeClasses(styles.mark, grimoire && styles.markGold)} />
        <div className={styles.text}>
          <Body1Strong className={grimoire ? styles.headlineGold : undefined}>{COMMUNITY_HEADLINE}</Body1Strong>
          <Body1 className={styles.sub}>{COMMUNITY_SUBLINE}</Body1>
        </div>
        <div className={mergeClasses(styles.actions, side && styles.sideActions)}>
          {/* Grimoire draws every button in steel; Light and Dark lead with the red one */}
          <Button appearance={grimoire ? 'secondary' : 'primary'} onClick={() => void openCommunity().catch(() => undefined)}>
            Join the Discord
          </Button>
          <Button onClick={() => void navigate({ to: '/notebooks' })}>Share a finding</Button>
        </div>
      </Card>
    </section>
  );
}
