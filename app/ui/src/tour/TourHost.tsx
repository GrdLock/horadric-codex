// Shows the guided tour over the app: a ring around the part of the screen the step is about (the rest dimmed) and a
// small card with the step's text. Easy to leave: Esc, the × button, End tour, or a click anywhere outside the card.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Body1, Button, Caption1, makeStyles, Portal, Subtitle2, tokens } from '@fluentui/react-components';
import { DismissRegular } from '@fluentui/react-icons';
import { endTour, moveTour, TOUR_STEPS, tourTarget, useTour, visibleSteps } from './tour';

const CARD_WIDTH = 320;
const GAP = 12;

const useStyles = makeStyles({
  // catches clicks outside the card (they end the tour); see-through, the ring does the dimming
  catcher: { position: 'fixed', inset: 0, zIndex: 1000000 },
  ring: {
    position: 'fixed',
    zIndex: 1000001,
    pointerEvents: 'none',
    borderRadius: tokens.borderRadiusMedium,
    outline: `2px solid ${tokens.colorBrandStroke1}`,
    boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.45)',
    transition: 'top 120ms, left 120ms, width 120ms, height 120ms',
  },
  card: {
    position: 'fixed',
    zIndex: 1000002,
    width: `${CARD_WIDTH}px`,
    boxSizing: 'border-box',
    padding: '14px 16px 12px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow28,
  },
  head: { display: 'flex', alignItems: 'flex-start', gap: '8px' },
  title: { flex: '1 1 auto' },
  step: { color: tokens.colorNeutralForeground3 },
  actions: { display: 'flex', gap: '8px', alignItems: 'center', marginTop: '4px' },
  spacer: { flex: '1 1 auto' },
});

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** Where the card goes: beside a target in the left rail, otherwise below it (above when there's no room). */
function cardPlace(r: Box, cardHeight: number): { top: number; left: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clampX = (x: number) => Math.max(GAP, Math.min(x, vw - CARD_WIDTH - GAP));
  const clampY = (y: number) => Math.max(GAP, Math.min(y, vh - cardHeight - GAP));
  if (r.left + r.width < vw * 0.3 && r.left + r.width + GAP + CARD_WIDTH < vw) {
    return { top: clampY(r.top), left: r.left + r.width + GAP };
  }
  const below = r.top + r.height + GAP;
  const top = below + cardHeight <= vh - GAP ? below : r.top - GAP - cardHeight;
  return { top: clampY(top), left: clampX(r.left) };
}

export function TourHost() {
  const { step } = useTour();
  if (step === null) return null;
  return <TourCard step={step} />;
}

function TourCard({ step }: { step: number }) {
  const styles = useStyles();
  const [box, setBox] = useState<Box | null>(null);
  const [cardHeight, setCardHeight] = useState(160);
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const info = TOUR_STEPS[step];

  // find the step's element (scrolled into view) and follow it when the window or a page scrolls or resizes
  useLayoutEffect(() => {
    const el = tourTarget(info);
    if (!el) {
      // gone since the step was picked (e.g. the page changed): go on to the next one on screen
      moveTour(1);
      return;
    }
    el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    const measure = () => {
      const r = el.getBoundingClientRect();
      const pad = 4;
      setBox({ top: r.top - pad, left: r.left - pad, width: r.width + pad * 2, height: r.height + pad * 2 });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [info]);

  useLayoutEffect(() => {
    if (cardRef.current) setCardHeight(cardRef.current.offsetHeight);
  }, [box, step]);

  // Esc ends the tour; the arrow keys step through it. Captured first, so page shortcuts don't also fire.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') endTour();
      else if (e.key === 'ArrowRight') moveTour(1);
      else if (e.key === 'ArrowLeft') moveTour(-1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // focus the card while it's up and give focus back afterwards
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => before?.focus?.();
  }, []);
  useEffect(() => {
    nextRef.current?.focus();
  }, [step]);

  const shown = visibleSteps();
  const at = shown.indexOf(step);
  const last = at === shown.length - 1;
  const place = box ? cardPlace(box, cardHeight) : { top: GAP, left: GAP };

  return (
    <Portal>
      <div className={styles.catcher} data-testid="tour-backdrop" onMouseDown={() => endTour()} />
      {box && <div className={styles.ring} style={box} aria-hidden />}
      <div
        ref={cardRef}
        className={styles.card}
        style={place}
        role="dialog"
        aria-label={`Tour: ${info.title}`}
        aria-describedby="tour-text"
      >
        <div className={styles.head}>
          <div className={styles.title}>
            <Caption1 className={styles.step}>
              Step {at + 1} of {shown.length}
            </Caption1>
            <Subtitle2 as="h2" block>
              {info.title}
            </Subtitle2>
          </div>
          <Button appearance="subtle" size="small" icon={<DismissRegular />} aria-label="Close the tour" onClick={endTour} />
        </div>
        <Body1 id="tour-text">{info.text}</Body1>
        <div className={styles.actions}>
          <Button appearance="subtle" size="small" onClick={endTour}>
            End tour
          </Button>
          <div className={styles.spacer} />
          {at > 0 && (
            <Button size="small" onClick={() => moveTour(-1)}>
              Back
            </Button>
          )}
          <Button ref={nextRef} appearance="primary" size="small" onClick={() => moveTour(1)}>
            {last ? 'Done' : 'Next'}
          </Button>
        </div>
      </div>
    </Portal>
  );
}
