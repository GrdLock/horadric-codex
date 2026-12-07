// A small one-time note under the brush button in the top bar, saying the theme can be changed there. It appears once,
// after the splash and once no dialog is open (What's new, the first-index prompt, a tour), and only for someone who
// has never picked a theme. Marked as seen as soon as it shows; it goes on a click anywhere, Escape, Got it, or on
// its own after a while. It never takes focus.
import { useEffect, useState } from 'react';
import { Body1, Button, makeStyles, Popover, PopoverSurface } from '@fluentui/react-components';
import { splashGone } from '../splash';
import { storedThemeMode } from '../theme';

export const THEME_HINT_KEY = 'hc.themeHintSeen';
/** How long the window has to be calm (no dialog) before the note appears, and how long it stays. */
export const themeHintTiming = { settleMs: 1500, showMs: 12000 };

const useStyles = makeStyles({
  surface: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '6px 6px 6px 12px',
    maxWidth: '300px',
  },
});

function seen(): boolean {
  try {
    return localStorage.getItem(THEME_HINT_KEY) !== null;
  } catch {
    return true;
  }
}

function markSeen() {
  try {
    localStorage.setItem(THEME_HINT_KEY, '1');
  } catch {
    // Not stored; at worst the note shows once more next time.
  }
}

/** Something modal is up (a dialog or a tour card), so the note waits. */
function busy(): boolean {
  return document.querySelector('.fui-DialogSurface, [data-tour-card]') !== null;
}

export function ThemeHint() {
  const styles = useStyles();
  const [target, setTarget] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (seen()) return;
    // Someone who already picked a theme knows where it is.
    if (storedThemeMode() !== null) {
      markSeen();
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void splashGone().then(() => {
      let calmSince = Date.now();
      const check = () => {
        if (cancelled) return;
        if (busy()) calmSince = Date.now();
        const button = document.querySelector<HTMLElement>('[data-tour="theme"]');
        if (button && Date.now() - calmSince >= themeHintTiming.settleMs) {
          markSeen();
          setTarget(button);
          return;
        }
        timer = setTimeout(check, 250);
      };
      check();
    });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!target) return;
    const t = setTimeout(() => setTarget(null), themeHintTiming.showMs);
    return () => clearTimeout(t);
  }, [target]);

  if (!target) return null;
  return (
    <Popover
      open
      withArrow
      size="small"
      positioning={{ target, position: 'below', align: 'end', offset: 6 }}
      onOpenChange={(_, data) => {
        if (!data.open) setTarget(null);
      }}
    >
      <PopoverSurface className={styles.surface} aria-label="Theme tip">
        <Body1>You can change the theme here: Light, Dark or Grimoire.</Body1>
        <Button size="small" appearance="transparent" onClick={() => setTarget(null)}>
          Got it
        </Button>
      </PopoverSurface>
    </Popover>
  );
}
