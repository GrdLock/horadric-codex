// The window's title bar, drawn by the app so every theme can style it (the native one is turned off in
// tauri.conf.json). It looks and works like Windows 11's: drag it to move the window (or to a screen edge to snap),
// double-click it to maximize or restore, and the minimize, maximize/restore and close buttons on the right use the
// system's own icon font. Close goes through the same close request as before, so QuitGuard still asks first while
// something runs. It sits above dialogs and overlays, like the native bar, so the window can always be moved or closed.
// Only shown in the desktop app.
import { useEffect, useState } from 'react';
import { makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { appWindow, inTauri } from '../tauri';
import markUrl from '../../../src-tauri/icons/32x32.png';

/** Height of the bar, like Windows 11's caption. */
export const TITLE_BAR_HEIGHT = 32;

// Segoe Fluent Icons (Windows 11; Segoe MDL2 Assets on Windows 10) glyphs for the caption buttons.
const GLYPH = { minimize: '', maximize: '', restore: '', close: '' };

const useStyles = makeStyles({
  bar: {
    position: 'relative',
    // above Fluent's portal layer (z-index 1000000), so dialogs never cover the window controls
    zIndex: 2000000,
    flexShrink: 0,
    display: 'flex',
    alignItems: 'stretch',
    height: `${TITLE_BAR_HEIGHT}px`,
    userSelect: 'none',
    color: tokens.colorNeutralForeground1,
  },
  inactive: {
    color: tokens.colorNeutralForeground4,
  },
  icon: {
    width: '16px',
    height: '16px',
    alignSelf: 'center',
    marginLeft: '12px',
    marginRight: '10px',
  },
  title: {
    alignSelf: 'center',
    fontFamily: "'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif",
    fontSize: '12px',
    whiteSpace: 'nowrap',
  },
  fill: {
    flex: '1 1 auto',
  },
  button: {
    width: '46px',
    padding: 0,
    border: 'none',
    borderRadius: 0,
    backgroundColor: 'transparent',
    color: 'inherit',
    fontFamily: "'Segoe Fluent Icons', 'Segoe MDL2 Assets'",
    fontSize: '10px',
    lineHeight: `${TITLE_BAR_HEIGHT}px`,
    cursor: 'default',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
    ':active': { backgroundColor: tokens.colorSubtleBackgroundPressed },
  },
  close: {
    ':hover': { backgroundColor: '#c42b1c', color: '#ffffff' },
    ':active': { backgroundColor: 'rgba(196, 43, 28, 0.9)', color: 'rgba(255, 255, 255, 0.7)' },
  },
});

export function TitleBar() {
  return inTauri() ? <TitleBarInner /> : null;
}

/** The bar itself (exported for tests, which run outside Tauri). */
export function TitleBarInner() {
  const styles = useStyles();
  const [maximized, setMaximized] = useState(false);
  const [active, setActive] = useState(() => document.hasFocus());

  useEffect(() => {
    let alive = true;
    const update = () => {
      void appWindow
        .isMaximized()
        .then((m) => alive && setMaximized(m))
        .catch(() => undefined);
    };
    update();
    const unlisten = appWindow.onResized(update);
    return () => {
      alive = false;
      void unlisten.then((stop) => stop()).catch(() => undefined);
    };
  }, []);

  // Like the native bar, the title dims while another window is active.
  useEffect(() => {
    const on = () => setActive(true);
    const off = () => setActive(false);
    window.addEventListener('focus', on);
    window.addEventListener('blur', off);
    return () => {
      window.removeEventListener('focus', on);
      window.removeEventListener('blur', off);
    };
  }, []);

  // Tauri starts a window drag (or, on a double-click, maximize/restore) only from the element that carries the
  // attribute itself, so every non-button part carries it.
  return (
    <div
      className={mergeClasses('hc-titlebar', styles.bar, !active && 'hc-titlebar-inactive', !active && styles.inactive)}
      data-tauri-drag-region
    >
      <img src={markUrl} alt="" className={styles.icon} data-tauri-drag-region />
      <span className={mergeClasses('hc-titlebar-title', styles.title)} data-tauri-drag-region>
        Horadric Codex
      </span>
      <div className={styles.fill} data-tauri-drag-region />
      <button
        type="button"
        tabIndex={-1}
        className={mergeClasses('hc-winbtn', styles.button)}
        aria-label="Minimize"
        title="Minimize"
        onClick={() => void appWindow.minimize().catch(() => undefined)}
      >
        {GLYPH.minimize}
      </button>
      <button
        type="button"
        tabIndex={-1}
        className={mergeClasses('hc-winbtn', styles.button)}
        aria-label={maximized ? 'Restore' : 'Maximize'}
        title={maximized ? 'Restore Down' : 'Maximize'}
        onClick={() => void appWindow.toggleMaximize().catch(() => undefined)}
      >
        {maximized ? GLYPH.restore : GLYPH.maximize}
      </button>
      <button
        type="button"
        tabIndex={-1}
        className={mergeClasses('hc-winbtn', 'hc-winbtn-close', styles.button, styles.close)}
        aria-label="Close window"
        title="Close"
        onClick={() => void appWindow.close().catch(() => undefined)}
      >
        {GLYPH.close}
      </button>
    </div>
  );
}
