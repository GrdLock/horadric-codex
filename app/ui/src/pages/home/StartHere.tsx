// Home's "Start here" card for newcomers: four first steps, each with a button, and the guided tour. Hidden with ×
// (remembered in localStorage); the Start here button in Home's toolbar brings it back, with the leads and the
// community card.
import { useSyncExternalStore } from 'react';
import { Body1, Button, Card, makeStyles, mergeClasses, Subtitle2, Text, tokens } from '@fluentui/react-components';
import {
  ArrowSwapRegular,
  BranchForkRegular,
  DismissRegular,
  MapRegular,
  SearchRegular,
  SparkleRegular,
} from '@fluentui/react-icons';
import { useNavigate } from '@tanstack/react-router';
import { openTourChooser } from '../../tour/tour';

/** The parts of Home a user can hide; each is remembered under `hc.<part>`. */
export type HomePart = 'startHere' | 'leads' | 'community';
const listeners = new Set<() => void>();

function readHidden(part: HomePart): boolean {
  try {
    return localStorage.getItem(`hc.${part}`) === 'hidden';
  } catch {
    return false;
  }
}

export function setHomeHidden(part: HomePart, hidden: boolean) {
  try {
    if (hidden) localStorage.setItem(`hc.${part}`, 'hidden');
    else localStorage.removeItem(`hc.${part}`);
  } catch {
    // storage unavailable: the choice lasts until the page reloads
  }
  for (const l of listeners) l();
}

export function useHomeHidden(part: HomePart): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => readHidden(part),
  );
}

const useStyles = makeStyles({
  card: { padding: '16px 20px', maxWidth: '1200px', boxSizing: 'border-box', marginBottom: '16px' },
  head: { display: 'flex', alignItems: 'center', gap: '8px' },
  title: { flex: '1 1 auto' },
  intro: { color: tokens.colorNeutralForeground2 },
  steps: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
    gap: '12px 20px',
    margin: '4px 0 0',
    padding: 0,
    listStyleType: 'none',
  },
  step: { display: 'flex', flexDirection: 'column', gap: '6px', alignItems: 'flex-start' },
  stepTitle: { display: 'flex', alignItems: 'center', gap: '6px' },
  stepIcon: { fontSize: '18px', color: tokens.colorBrandForeground1 },
  stepText: { color: tokens.colorNeutralForeground2 },
  foot: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginTop: '4px' },
  // in Home's right column: the four ways two by two
  sideSteps: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
});

/** `side`: in Home's narrow right column (two columns on a wide window). */
export function StartHere({ side = false }: { side?: boolean }) {
  const styles = useStyles();
  const navigate = useNavigate();
  const steps = [
    {
      icon: SearchRegular,
      title: 'Look something up',
      text: 'Type a name you know from the game, such as a monster, an item or a place, in the search box at the top.',
      action: 'Open Search',
      go: () => void navigate({ to: '/search' }),
    },
    {
      icon: BranchForkRegular,
      title: 'Follow the links',
      text: 'Every file opens on a summary: what it is, where it’s placed, what gates it and what links to it. The Graph draws those links.',
      action: 'Open Graph',
      go: () => void navigate({ to: '/graph' }),
    },
    {
      icon: ArrowSwapRegular,
      title: 'See what a patch changed',
      text: 'With two builds indexed, Compare lists what was added, removed or changed, with the noise filtered out.',
      action: 'Open Compare',
      go: () => void navigate({ to: '/compare' }),
    },
    {
      icon: MapRegular,
      title: 'Go digging',
      text: 'Detective finds things placed but waiting on a condition, text nothing sends, files nothing uses and more. The leads on this page are a start.',
      action: 'Open Detective',
      go: () => void navigate({ to: '/detective' }),
    },
  ];
  return (
    <Card className={styles.card} aria-label="Start here" data-tour="start-here">
      <div className={styles.head}>
        <SparkleRegular className={styles.stepIcon} aria-hidden />
        <Subtitle2 as="h2" className={styles.title}>
          Start here
        </Subtitle2>
        <Button
          appearance="subtle"
          size="small"
          icon={<DismissRegular />}
          aria-label="Hide Start here"
          title="Hide (the Start here button above brings it back)"
          onClick={() => setHomeHidden('startHere', true)}
        />
      </div>
      <Body1 className={styles.intro}>New here? Four ways in. Every screen also has a ? button that explains it.</Body1>
      <ol className={mergeClasses(styles.steps, side && styles.sideSteps)}>
        {steps.map((s) => (
          <li key={s.title} className={styles.step}>
            <Text weight="semibold" className={styles.stepTitle}>
              <s.icon className={styles.stepIcon} aria-hidden />
              {s.title}
            </Text>
            <Body1 className={styles.stepText}>{s.text}</Body1>
            <Button size="small" onClick={s.go}>
              {s.action}
            </Button>
          </li>
        ))}
      </ol>
      <div className={styles.foot}>
        <Button appearance="primary" size="small" onClick={openTourChooser}>
          Take the tour
        </Button>
      </div>
    </Card>
  );
}
