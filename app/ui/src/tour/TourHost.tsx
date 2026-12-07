// Shows the running tour over the app: a ring around the part of the screen the step is about (the rest dimmed) and
// a small card with the step's text. The quick look is easy to leave (Esc, ×, End tour or a click outside the card).
// A walkthrough is hard to leave by accident: a click outside does nothing, Esc or × asks first, and its place is
// kept. It moves between pages itself, waits for what it points at, and on a Your turn step lets clicks through to
// the ringed element only. App dialogs and menus (Watch this, Add to notebook) set the tour aside while they're open.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  makeStaticStyles,
  makeStyles,
  Portal,
  Spinner,
  Subtitle2,
  tokens,
} from '@fluentui/react-components';
import { CheckmarkCircleRegular, CursorClickRegular, DismissRegular } from '@fluentui/react-icons';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { useBuilds } from '../builds';
import { TermText } from '../help/Term';
import { launchTour } from './check';
import { TourChooser } from './TourChooser';
import {
  allTours,
  appearsTarget,
  atPlace,
  doItPlace,
  endTour,
  goToStep,
  moveTour,
  onPlacePage,
  placeRoute,
  revealRow,
  routeDone,
  tourById,
  tourDone,
  tourTarget,
  useTourState,
  visibleSteps,
  type Here,
  type Tour,
  type TourPlace,
  type TourRun,
} from './tour';

const CARD_WIDTH = 340;
const GAP = 12;
/** How long a step waits for what it points at before saying so (tests shorten it). */
export const tourTiming = { waitMs: 6000 };
/** The longest a step waits for its part while the page says it is still loading (a first Dormant read, say). */
const LOADING_CAP_MS = 60_000;

/** Does the page (not the tour card) show that it is still loading: a spinner or a busy overlay? */
function pageLoading(card: HTMLElement | null): boolean {
  return [...document.querySelectorAll('.fui-Spinner, [aria-busy="true"]')].some(
    (el) => !card?.contains(el) && el.getClientRects().length > 0,
  );
}
const TICK_MS = 150;
/** App surfaces that pop up over the page (dialogs, menus, dropdown lists); while one is up the tour steps aside.
 *  Not `[role="listbox"]`: Search's results list has that role and is the very thing a step points at. */
const SURFACES = '.fui-DialogSurface, .fui-MenuPopover, .fui-Listbox';

const useStatic = makeStaticStyles({
  '@media (prefers-reduced-motion: reduce)': { '[data-tour-ring]': { transition: 'none !important' } },
});

const useStyles = makeStyles({
  // catches clicks outside the card; see-through, the ring does the dimming
  catcher: { position: 'fixed', zIndex: 1000000 },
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
    maxWidth: `calc(100vw - ${GAP * 2}px)`,
    maxHeight: `calc(100vh - ${GAP * 2}px)`,
    overflowY: 'auto',
    boxSizing: 'border-box',
    padding: '14px 16px 12px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow28,
    ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  head: { display: 'flex', alignItems: 'flex-start', gap: '8px' },
  body: { display: 'flex', flexDirection: 'column', gap: '6px' },
  todo: { display: 'flex', gap: '6px', alignItems: 'flex-start', color: tokens.colorBrandForeground1 },
  todoIcon: { fontSize: '18px', flexShrink: 0, marginTop: '1px' },
  title: { flex: '1 1 auto', minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  why: { color: tokens.colorNeutralForeground2 },
  recap: { margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '2px' },
  actions: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginTop: '4px' },
  spacer: { flex: '1 1 auto' },
});

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

function overlap(a: Box, b: Box): number {
  const w = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const h = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Where the card goes: beside, below or above the target without covering it; for a target too big for that, the
 *  corner that covers least of it. */
export function cardPlace(r: Box | null, cardHeight: number, vw = window.innerWidth, vh = window.innerHeight): { top: number; left: number } {
  const w = Math.min(CARD_WIDTH, vw - GAP * 2);
  const clampX = (x: number) => Math.max(GAP, Math.min(x, vw - w - GAP));
  const clampY = (y: number) => Math.max(GAP, Math.min(y, vh - cardHeight - GAP));
  const corners = [
    { top: vh - cardHeight - GAP, left: vw - w - GAP },
    { top: GAP, left: vw - w - GAP },
    { top: vh - cardHeight - GAP, left: GAP },
    { top: GAP, left: GAP },
  ];
  if (!r) return corners[0];
  const fits = (p: { top: number; left: number }) =>
    p.left >= GAP - 0.5 &&
    p.top >= GAP - 0.5 &&
    p.left + w <= vw - GAP + 0.5 &&
    p.top + cardHeight <= vh - GAP + 0.5 &&
    overlap({ ...p, width: w, height: cardHeight }, r) === 0;
  const candidates = [
    { top: clampY(r.top), left: r.left + r.width + GAP },
    { top: clampY(r.top + r.height + GAP), left: clampX(r.left) },
    { top: clampY(r.top - GAP - cardHeight), left: clampX(r.left) },
    { top: clampY(r.top), left: r.left - GAP - w },
  ];
  const ok = candidates.find(fits);
  if (ok) return ok;
  let best = corners[0];
  let least = Infinity;
  for (const c of corners) {
    const o = overlap({ ...c, width: w, height: cardHeight }, r);
    if (o < least) {
      least = o;
      best = c;
    }
  }
  return best;
}

export function TourHost() {
  const { run, chooser } = useTourState();
  const tour = run ? tourById(run.tour) : undefined;
  return (
    <>
      {chooser && <TourChooser />}
      {run && tour && <TourCard key={`${run.tour}-${run.step}`} run={run} tour={tour} />}
    </>
  );
}

type Status = 'waiting' | 'ready' | 'missing' | 'skipped' | 'unresolved';

function locationKey(here: Here): string {
  return `${here.pathname}?${JSON.stringify(here.search)}`;
}

function TourCard({ run, tour }: { run: TourRun; tour: Tour }) {
  useStatic();
  const styles = useStyles();
  const router = useRouter();
  const location = useRouterState({ select: (s) => s.location });
  const here: Here = useMemo(
    () => ({ pathname: location.pathname, search: (location.search ?? {}) as Record<string, unknown> }),
    [location.pathname, location.search],
  );
  const { builds } = useBuilds();
  const step = tour.steps[run.step];
  const quick = Boolean(tour.quick);
  const isDo = step.kind === 'do';
  const twoBuilds = builds.filter((b) => b.state === 'ready').length >= 2;
  const skipped = step.optional === 'twoBuilds' && !twoBuilds;
  /** A card with nothing to point at (the recap). */
  const free = step.target === '';

  const [status, setStatus] = useState<Status>(skipped ? 'skipped' : free ? 'ready' : 'waiting');
  const [box, setBox] = useState<Box | null>(null);
  const [paused, setPaused] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [arrivedAt, setArrivedAt] = useState<string | null>(null);
  /** A Your turn step that opened a page the next step would leave at once (the map): it stays, says Done, leaves the
   *  page free to look at, and Next moves on. */
  const [doneHere, setDoneHere] = useState(false);
  const [cardHeight, setCardHeight] = useState(180);
  // the window's size: the card is placed again when it changes, so shrinking the window never hides it
  const [viewport, setViewport] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const cardRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const targetRef = useRef<HTMLElement | null>(null);

  const navigateTo = useCallback(
    (place: TourPlace) => {
      const route = placeRoute(place, run);
      if (!route) return false;
      void router.navigate(route as never);
      return true;
    },
    [router, run],
  );

  // arriving from the step before with this step's work already done (the search opened the file itself): go on
  useEffect(() => {
    if (run.dir === 1 && step.skipWhen && routeDone(step.skipWhen, run, here)) goToStep(run.step + 1);
    // only when the step starts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // go to the step's place first (when the app isn't there already)
  useEffect(() => {
    if (skipped || !step.place) return;
    if (run.dir === 1 && step.skipWhen && routeDone(step.skipWhen, run, here)) return;
    if (!atPlace(step.place, run, here) && !navigateTo(step.place)) setStatus('unresolved');
    // only when the step starts or is retried
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  // note where the step began, so a Your turn step completes on a change, not on where it started
  useEffect(() => {
    if (arrivedAt !== null || skipped) return;
    if (!step.place || atPlace(step.place, run, here)) setArrivedAt(locationKey(here));
  }, [here, arrivedAt, skipped, step.place, run]);

  // a Your turn step completes when its route happens; when the next step would take the app straight somewhere else,
  // the page the user just opened stays up until they click Next
  useEffect(() => {
    if (!isDo || !step.done || arrivedAt === null || paused || doneHere) return;
    if (locationKey(here) === arrivedAt || !routeDone(step.done, run, here)) return;
    const next = tour.steps[run.step + 1];
    // (unless the next step skips itself here: the search opened the file it would have opened)
    const skips = next?.skipWhen && routeDone(next.skipWhen, run, here);
    if (next?.place && !skips && !onPlacePage(next.place, run, here)) {
      setDoneHere(true);
      setBox(null);
    } else goToStep(run.step + 1);
  }, [here, arrivedAt, isDo, step.done, run, paused, doneHere, tour]);

  // find what the step points at (waiting for it to load), follow it as the page moves, and step aside for dialogs
  useEffect(() => {
    if (status === 'skipped' || status === 'unresolved' || free || doneHere) return;
    const opened = Date.now();
    let started = opened;
    let found = false;
    let scrolled = false;
    const tick = () => {
      const surface = [...document.querySelectorAll(SURFACES)].some((el) => !cardRef.current?.contains(el));
      setPaused(surface);
      const el = tourTarget(step);
      targetRef.current = el;
      if (el) {
        found = true;
        if (!scrolled) {
          el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
          scrolled = true;
        }
        const r = el.getBoundingClientRect();
        const pad = 4;
        setBox((old) => {
          const next = { top: r.top - pad, left: r.left - pad, width: r.width + pad * 2, height: r.height + pad * 2 };
          return old && old.top === next.top && old.left === next.left && old.width === next.width && old.height === next.height
            ? old
            : next;
        });
        setStatus((s) => (s === 'waiting' || s === 'missing' ? 'ready' : s));
        const appears = isDo ? appearsTarget(step.done) : null;
        if (appears && document.querySelector(`[data-tour="${CSS.escape(appears)}"]`)) goToStep(run.step + 1);
      } else {
        setBox(null);
        // a long list draws only the rows near its scroll position: ask it to scroll to the row
        revealRow(step);
        if (quick) {
          // the quick look skips what isn't on screen
          moveTour(1);
          return;
        }
        if (found) {
          // it went away (the page re-rendered): wait again from now
          found = false;
          started = Date.now();
        }
        // the page is still loading: the wait counts from when it stops (within a minute)
        if (pageLoading(cardRef.current) && Date.now() - opened < LOADING_CAP_MS) started = Date.now();
        setStatus((s) => (s === 'ready' ? 'waiting' : s === 'waiting' && Date.now() - started > tourTiming.waitMs ? 'missing' : s));
      }
    };
    tick();
    const id = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(id);
    // restart on Retry
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, status === 'skipped', status === 'unresolved', doneHere]);

  useLayoutEffect(() => {
    if (cardRef.current) setCardHeight(cardRef.current.offsetHeight);
  });

  const leave = useCallback(() => (quick ? endTour() : setLeaving(true)), [quick]);
  const canStep = (!isDo || doneHere) && !leaving && (status === 'ready' || status === 'skipped');

  // keys: Esc leaves (a walkthrough asks first), arrows step on Look steps; in a walkthrough nothing else reaches the
  // page except inside the card or, on a Your turn step, the ringed element. Captured first, so page shortcuts don't fire.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (paused) return;
      // done here: the page is the user's to look at, keys included (Esc still leaves)
      if (doneHere && e.key !== 'Escape') return;
      const node = e.target instanceof Node ? e.target : null;
      const inCard = Boolean(node && cardRef.current?.contains(node));
      const inTarget = Boolean(node && isDo && targetRef.current?.contains(node));
      if (e.key === 'Escape') {
        if (leaving) setLeaving(false);
        else leave();
      } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && canStep && !inTarget) {
        moveTour(e.key === 'ArrowRight' ? 1 : -1);
      } else if (quick || inCard || inTarget || e.key === 'Tab') {
        return;
      }
      // a walkthrough keeps the page still: nothing else reaches it
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [paused, leaving, leave, canStep, quick, isDo, doneHere]);

  // focus the card while it's up and give focus back afterwards
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => {
      if (!document.querySelector('[data-tour-card]')) before?.focus?.();
    };
  }, []);
  // once per step (and when the leave question opens or closes), not on every reload of the target, so typing in
  // the ringed search box isn't interrupted
  const focused = useRef(false);
  useEffect(() => {
    if (status === 'waiting' && !focused.current) {
      cardRef.current?.focus();
      return;
    }
    if (focused.current && status !== 'missing' && status !== 'unresolved') return;
    focused.current = true;
    (primaryRef.current ?? cardRef.current)?.focus();
  }, [status]);
  // done here: Next is the button now
  useEffect(() => {
    if (doneHere) primaryRef.current?.focus();
  }, [doneHere]);
  const leavingSeen = useRef(false);
  useEffect(() => {
    if (!leavingSeen.current) {
      leavingSeen.current = true;
      return;
    }
    (primaryRef.current ?? cardRef.current)?.focus();
  }, [leaving]);

  const shown = quick ? visibleSteps(tour) : tour.steps.map((_, i) => i);
  const at = Math.max(0, shown.indexOf(run.step));
  const total = quick ? shown.length : tour.steps.length;
  const last = run.step === tour.steps.length - 1 || (quick && at === shown.length - 1);
  const place = free
    ? { top: Math.max(GAP, (viewport.h - cardHeight) / 2), left: Math.max(GAP, (viewport.w - CARD_WIDTH) / 2) }
    : cardPlace(status === 'ready' ? box : null, cardHeight, viewport.w, viewport.h);
  const recap = step.recap;
  const nextTour = allTours().find((t) => !t.quick && t.id !== tour.id && !tourDone(t.id));

  const doIt = () => {
    const p = doItPlace(step);
    if (p === 'click') targetRef.current?.click();
    else if (p) navigateTo(p);
  };
  const retry = () => {
    setStatus('waiting');
    setArrivedAt(null);
    setAttempt((n) => n + 1);
  };

  // pieces of the catcher: everything except the ringed element on a Your turn step; none once it's done here
  const hole = isDo && status === 'ready' && box && !leaving ? box : null;
  const catchers: CSSProperties[] = doneHere && !leaving
    ? []
    : hole
    ? [
        { top: 0, left: 0, right: 0, height: Math.max(0, hole.top) },
        { top: hole.top + hole.height, left: 0, right: 0, bottom: 0 },
        { top: hole.top, left: 0, width: Math.max(0, hole.left), height: hole.height },
        { top: hole.top, left: hole.left + hole.width, right: 0, height: hole.height },
      ]
    : [{ inset: 0 }];

  if (paused) return null;

  let body;
  let actions;
  if (leaving) {
    body = <Body1>Leave the walkthrough? You can carry on from this step later.</Body1>;
    actions = (
      <>
        <div className={styles.spacer} />
        <Button size="small" onClick={() => setLeaving(false)}>
          Stay
        </Button>
        <Button ref={primaryRef} appearance="primary" size="small" onClick={endTour}>
          Leave
        </Button>
      </>
    );
  } else if (status === 'skipped') {
    body = <Body1>This step needs two indexed builds, so it is skipped here. Index another build on Home to try it.</Body1>;
    actions = (
      <>
        <div className={styles.spacer} />
        {run.step > 0 && (
          <Button size="small" onClick={() => moveTour(-1)}>
            Back
          </Button>
        )}
        <Button ref={primaryRef} appearance="primary" size="small" onClick={() => moveTour(1)}>
          Next
        </Button>
      </>
    );
  } else if (status === 'missing' || status === 'unresolved') {
    body = (
      <Body1>
        {status === 'unresolved'
          ? 'A file this step opens isn’t in the picked build.'
          : `This step expected ${step.expect ?? 'a part of the screen'}, but it hasn’t appeared.`}
      </Body1>
    );
    actions = (
      <>
        <Button size="small" appearance="subtle" onClick={endTour}>
          End
        </Button>
        <div className={styles.spacer} />
        <Button size="small" onClick={() => goToStep(run.step + 1)}>
          Skip this step
        </Button>
        <Button ref={primaryRef} appearance="primary" size="small" onClick={retry}>
          Retry
        </Button>
      </>
    );
  } else {
    body = (
      <>
        {doneHere ? (
          <Body1 id="tour-todo" block className={styles.todo}>
            <CheckmarkCircleRegular className={styles.todoIcon} aria-hidden />
            <strong>Done. Look around as long as you like, then click Next.</strong>
          </Body1>
        ) : (
          step.todo && (
            <Body1 id="tour-todo" block className={styles.todo}>
              <CursorClickRegular className={styles.todoIcon} aria-hidden />
              <strong>{step.todo}</strong>
            </Body1>
          )
        )}
        <Body1 id="tour-text" block>
          <TermText text={step.text} />
        </Body1>
        {recap && (
          <ul className={styles.recap}>
            {recap.map((line) => (
              <li key={line}>
                <Body1>{line}</Body1>
              </li>
            ))}
          </ul>
        )}
        {step.why && (
          <Caption1 block className={styles.why}>
            <strong>Why this matters: </strong>
            <TermText text={step.why} />
          </Caption1>
        )}
        {status === 'waiting' && <Spinner size="tiny" label="Loading…" labelPosition="after" />}
      </>
    );
    actions = recap ? (
      <>
        <Button size="small" onClick={() => (goToStep(run.step + 1), void router.navigate({ to: '/' }))}>
          Leads to follow
        </Button>
        <div className={styles.spacer} />
        {nextTour && (
          <Button size="small" onClick={() => (goToStep(run.step + 1), void launchTour(nextTour.id, run.build))}>
            Next: {nextTour.title}
          </Button>
        )}
        <Button ref={primaryRef} appearance="primary" size="small" onClick={() => goToStep(run.step + 1)}>
          Done
        </Button>
      </>
    ) : (
      <>
        <Button size="small" appearance="subtle" onClick={quick ? endTour : leave}>
          {quick ? 'End tour' : 'Leave'}
        </Button>
        <div className={styles.spacer} />
        {at > 0 && (
          <Button size="small" onClick={() => moveTour(-1)}>
            Back
          </Button>
        )}
        {step.action && status === 'ready' && (
          <Button size="small" onClick={() => targetRef.current?.click()}>
            {step.action}
          </Button>
        )}
        {isDo && !doneHere ? (
          <Button ref={primaryRef} appearance="primary" size="small" disabled={doItPlace(step) === null} onClick={doIt}>
            Do it for me
          </Button>
        ) : (
          <Button ref={primaryRef} appearance="primary" size="small" disabled={status !== 'ready'} onClick={() => moveTour(1)}>
            {last ? 'Done' : 'Next'}
          </Button>
        )}
      </>
    );
  }

  return (
    <Portal>
      {catchers.map((style, i) => (
        <div
          key={i}
          className={styles.catcher}
          style={style}
          data-testid={i === 0 ? 'tour-backdrop' : undefined}
          onMouseDown={(e) => {
            e.preventDefault();
            if (quick) endTour();
          }}
        />
      ))}
      {status === 'ready' && box && !leaving && <div className={styles.ring} style={box} data-tour-ring="" aria-hidden />}
      <div
        ref={cardRef}
        className={styles.card}
        style={place}
        role="dialog"
        aria-label={`Tour: ${step.title}`}
        aria-describedby={step.todo ? 'tour-todo tour-text' : 'tour-text'}
        tabIndex={-1}
        data-tour-card=""
      >
        <div className={styles.head}>
          <div className={styles.title}>
            <Caption1 className={styles.muted}>
              {quick ? '' : `${tour.title} · `}Step {at + 1} of {total}
            </Caption1>
            <Subtitle2 as="h2" block>
              {step.title}
            </Subtitle2>
          </div>
          {isDo && !doneHere && !leaving && status === 'ready' && (
            <Badge appearance="tint" color="brand">
              Your turn
            </Badge>
          )}
          <Button
            appearance="subtle"
            size="small"
            icon={<DismissRegular />}
            aria-label={quick ? 'Close the tour' : 'Leave the walkthrough'}
            onClick={leave}
          />
        </div>
        <div aria-live="polite" className={styles.body}>
          {body}
        </div>
        <div className={styles.actions}>{actions}</div>
      </div>
    </Portal>
  );
}
