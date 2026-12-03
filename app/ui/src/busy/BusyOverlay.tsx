// The busy overlay: the LoadingLogo animation, what is being done, and a scrolling terminal-style feed of
// the app's activity log underneath, so the wait shows real work rather than a bare spinner.
import { useEffect, useState } from 'react';
import { Button, makeStyles, mergeClasses } from '@fluentui/react-components';
import loadingVideo from '../../../../assets/logo/loading.webm';
import loadingPoster from '../../../../assets/logo/loading-poster.webp';
import { useActivity } from '../activity';
import type { ActivityLine } from '../api';
import type { BusyEntry } from './Busy';

/** Lines kept in the feed; the oldest scroll off the top under a fade. */
const FEED_LINES = 40;

const GOLD = '#c9a86a';
const PARCHMENT = '#ddd3bf';

/** Each source gets its own tag colour (the blue is the splash book's rune glow). */
const SOURCE_COLOURS: Record<string, string> = {
  index: GOLD,
  compare: '#7fb4ff',
  doc: '#8fd19e',
  graph: '#c5a3ff',
  places: '#e7a56b',
  map: '#6fd3c4',
  casc: '#e88fb4',
  snapshot: '#b8c76f',
  app: '#9aa7b8',
};

const useStyles = makeStyles({
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 10,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    overflow: 'hidden',
    // Solid black like the splash: the animation is drawn on black, so its edges disappear. (Blending the
    // video's black away over a translucent layer doesn't work in WebView2 inside the clipped content area.)
    backgroundColor: '#000',
    color: PARCHMENT,
    cursor: 'progress',
    opacity: 0,
    transitionProperty: 'opacity',
    transitionDuration: '220ms',
    transitionTimingFunction: 'ease',
  },
  shown: { opacity: 1 },
  stage: {
    flex: '1 1 auto',
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '6px',
    paddingTop: '16px',
    paddingLeft: '24px',
    paddingRight: '24px',
  },
  art: {
    height: 'clamp(150px, 34vh, 330px)',
    aspectRatio: '562 / 518',
    objectFit: 'contain',
    pointerEvents: 'none',
    flexShrink: 1,
    minHeight: '96px',
  },
  title: {
    marginTop: '4px',
    fontSize: '18px',
    lineHeight: '24px',
    fontWeight: 600,
    letterSpacing: '0.04em',
    color: '#ecdcb8',
    textAlign: 'center',
  },
  detail: {
    fontSize: '13px',
    lineHeight: '18px',
    color: 'rgba(221, 211, 191, 0.72)',
    textAlign: 'center',
    fontVariantNumeric: 'tabular-nums',
  },
  meter: {
    position: 'relative',
    width: 'min(360px, 70vw)',
    height: '3px',
    marginTop: '8px',
    borderRadius: '2px',
    overflow: 'hidden',
    backgroundColor: 'rgba(201, 168, 106, 0.16)',
  },
  bar: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderRadius: '2px',
    backgroundImage: `linear-gradient(90deg, #8a6a32, ${GOLD}, #f3dfae)`,
    transitionProperty: 'width',
    transitionDuration: '300ms',
  },
  sweep: {
    width: '35%',
    animationName: {
      from: { transform: 'translateX(-110%)' },
      to: { transform: 'translateX(300%)' },
    },
    animationDuration: '1.4s',
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
  },
  meta: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    marginTop: '6px',
    minHeight: '32px',
  },
  clock: {
    fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, monospace",
    fontSize: '12px',
    color: 'rgba(201, 168, 106, 0.8)',
    fontVariantNumeric: 'tabular-nums',
  },
  action: {
    color: PARCHMENT,
    cursor: 'pointer',
  },
  terminal: {
    flexShrink: 0,
    width: 'min(920px, calc(100% - 48px))',
    height: '178px',
    marginBottom: '22px',
    paddingTop: '8px',
    paddingBottom: '8px',
    paddingLeft: '14px',
    paddingRight: '14px',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'flex-end',
    overflow: 'hidden',
    borderRadius: '6px',
    borderTopWidth: '1px',
    borderRightWidth: '1px',
    borderBottomWidth: '1px',
    borderLeftWidth: '1px',
    borderTopStyle: 'solid',
    borderRightStyle: 'solid',
    borderBottomStyle: 'solid',
    borderLeftStyle: 'solid',
    borderTopColor: 'rgba(201, 168, 106, 0.22)',
    borderRightColor: 'rgba(201, 168, 106, 0.12)',
    borderBottomColor: 'rgba(201, 168, 106, 0.12)',
    borderLeftColor: 'rgba(201, 168, 106, 0.12)',
    backgroundColor: 'rgba(255, 255, 255, 0.025)',
    // Faint scan lines.
    backgroundImage: 'repeating-linear-gradient(0deg, rgba(255, 255, 255, 0.018) 0 1px, transparent 1px 3px)',
    // Older lines fade out towards the top.
    maskImage: 'linear-gradient(to bottom, transparent 0, rgba(0, 0, 0, 0.55) 30%, #000 60%)',
    fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, monospace",
    fontSize: '12px',
    lineHeight: '18px',
    cursor: 'default',
  },
  line: {
    display: 'flex',
    gap: '12px',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  fresh: {
    animationName: {
      from: { opacity: 0, transform: 'translateY(6px)' },
      to: { opacity: 1, transform: 'none' },
    },
    animationDuration: '260ms',
    animationTimingFunction: 'ease-out',
  },
  before: { opacity: 0.45 },
  time: {
    flexShrink: 0,
    color: 'rgba(201, 168, 106, 0.55)',
    fontVariantNumeric: 'tabular-nums',
  },
  tag: {
    flexShrink: 0,
    width: '7ch',
    fontWeight: 600,
    letterSpacing: '0.06em',
  },
  message: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    color: PARCHMENT,
  },
  warn: { color: '#ffd27f' },
  error: { color: '#ff8f85' },
  prompt: {
    color: GOLD,
  },
  cursor: {
    display: 'inline-block',
    width: '0.6em',
    height: '13px',
    marginLeft: '6px',
    verticalAlign: '-2px',
    backgroundColor: GOLD,
    animationName: {
      '0%': { opacity: 1 },
      '49%': { opacity: 1 },
      '50%': { opacity: 0 },
      '100%': { opacity: 0 },
    },
    animationDuration: '1.05s',
    animationIterationCount: 'infinite',
  },
});

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function stamp(at: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** The feed: the newest activity lines, with the ones from before this task dimmed. */
export function ActivityFeed({ since }: { since: number }) {
  const styles = useStyles();
  const lines = useActivity();
  const shown = lines.slice(-FEED_LINES);
  // Only lines that arrive while the feed is open slide in.
  const [openedAfter] = useState(() => (lines.length > 0 ? lines[lines.length - 1].seq : 0));
  return (
    <div className={styles.terminal} role="log" aria-label="Activity">
      {shown.map((l: ActivityLine) => (
        <div
          key={l.seq}
          className={mergeClasses(
            styles.line,
            l.seq > openedAfter ? styles.fresh : undefined,
            l.at < since - 1500 ? styles.before : undefined,
          )}
        >
          <span className={styles.time}>{stamp(l.at)}</span>
          <span className={styles.tag} style={{ color: SOURCE_COLOURS[l.source] ?? '#9aa7b8' }}>
            {l.source.toUpperCase()}
          </span>
          <span
            className={mergeClasses(
              styles.message,
              l.level === 'warn' ? styles.warn : undefined,
              l.level === 'error' ? styles.error : undefined,
            )}
          >
            {l.message}
          </span>
        </div>
      ))}
      <div className={styles.line}>
        <span className={styles.prompt}>
          ›<span className={styles.cursor} />
        </span>
      </div>
    </div>
  );
}

export function BusyOverlay({ task, visible }: { task: BusyEntry; visible: boolean }) {
  const styles = useStyles();
  const now = useNow(1000);
  const [still] = useState(reducedMotion);
  const pct = task.progress === null || task.progress === undefined ? null : Math.min(1, Math.max(0, task.progress));
  return (
    <div className={mergeClasses(styles.overlay, visible ? styles.shown : undefined)} role="status" aria-busy="true">
      <div className={styles.stage}>
        {still ? (
          <img className={styles.art} src={loadingPoster} alt="" />
        ) : (
          <video className={styles.art} src={loadingVideo} poster={loadingPoster} autoPlay muted loop playsInline aria-hidden />
        )}
        <div className={styles.title}>{task.title}</div>
        {task.detail && <div className={styles.detail}>{task.detail}</div>}
        <div className={styles.meter} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct === null ? undefined : Math.round(pct * 100)}>
          {pct === null ? (
            <div className={mergeClasses(styles.bar, styles.sweep)} />
          ) : (
            <div className={styles.bar} style={{ width: `${pct * 100}%` }} />
          )}
        </div>
        <div className={styles.meta}>
          <span className={styles.clock}>
            {clock(now - task.since)}
            {pct !== null && ` · ${Math.floor(pct * 100)}%`}
          </span>
          {task.onHide && (
            <Button size="small" appearance="transparent" className={styles.action} onClick={task.onHide}>
              Run in background
            </Button>
          )}
          {task.onCancel && (
            <Button size="small" appearance="outline" className={styles.action} onClick={task.onCancel}>
              Cancel
            </Button>
          )}
        </div>
      </div>
      <ActivityFeed since={task.since} />
    </div>
  );
}
