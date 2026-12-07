import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  Caption1,
  Dropdown,
  makeStaticStyles,
  makeStyles,
  Menu,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  mergeClasses,
  NavDrawer,
  NavDrawerBody,
  NavDrawerFooter,
  NavItem,
  Option,
  SearchBox,
  Toaster,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import {
  ArrowDownloadRegular,
  ArrowLeftRegular,
  ArrowRightRegular,
  KeyboardRegular,
  PaintBrushRegular,
} from '@fluentui/react-icons';
import {
  Outlet,
  useNavigate,
  useRouter,
  useRouterState,
  type AnyRouter,
  type RouterHistory,
} from '@tanstack/react-router';
import { ALL_NAV, MAIN_NAV, SETTINGS_NAV } from '../nav';
import { THEME_CHOICES, useThemeMode, type ThemeMode } from '../theme';
import { ShortcutsDialog } from './ShortcutsDialog';
import { APP_TOASTER } from './toast';
import { D4dataWatcher } from '../d4data/watch';
import { CaptureOffer } from '../textures/Captures';
import { WhatsNewOnStart } from '../whatsnew/WhatsNew';
import { ThemeHint } from './ThemeHint';
import { TitleBar } from './TitleBar';
import { TopNav } from './TopNav';
import { useNavPosition } from './navPosition';
import { QuitGuard } from './QuitGuard';
import { FromGameWatcher } from '../fromgame/watch';
import { isSearchable, useBuilds } from '../builds';
import { BusyHost, useBusyTask, type BusyTask } from '../busy/Busy';
import { cancelIndex, type IndexProgress } from '../api';
import { formatBytes, formatCount } from '../format';
import { STEP_TEXT } from '../pages/home/BuildCard';
import { openRelease, openUpdateDialog, useUpdateStatus } from '../update/update';
import { UpdateDialog } from '../update/UpdateDialog';
import { HelpPanel } from '../help/HelpPanel';
import { TourHost } from '../tour/TourHost';
import { toggleHelp } from '../help/store';
import { CommunityCrest, CREST_RATIO } from '../community/crest';

/** The nav value of the "Update available" entry: opens the update dialog (or the release page) instead of navigating. */
const UPDATE_NAV = '#update';

// A badge is a one-line pill with a fixed height: its text must never wrap inside it (a narrow table column or card
// header squeezed "Needs re-indexing" onto three lines). Several badges wrap onto new lines instead.
const useGlobalStyles = makeStaticStyles({
  '.fui-Badge': { whiteSpace: 'nowrap', flexShrink: 0 },
  // the crest stays centred over the page when the help panel takes the right side (340 px)
  '.hc-crest-row:has(+ .hc-frame > .hc-help) > .hc-crest': { left: 'calc((100% - 340px) / 2)' },
});

/** The crest's size outside Grimoire, and where its side lines cross it (y 34 of its 74-unit-high view box). */
const CREST_WIDTH = 180;
const CREST_HEIGHT = CREST_WIDTH / CREST_RATIO;
const CREST_LINE = (CREST_HEIGHT * 44) / 74;

const useStyles = makeStyles({
  // The app's title bar on top, then (menu across the top) the menu row, then the nav rail (menu on the left side)
  // and the main column side by side.
  root: {
    display: 'flex',
    flexDirection: 'column',
    height: '100vh',
    overflow: 'hidden',
  },
  body: {
    flex: '1 1 auto',
    display: 'flex',
    minHeight: 0,
  },
  nav: {
    width: '232px',
    flexShrink: 0,
    backgroundColor: 'transparent',
  },
  // Fluent's nav items paint an opaque background; on Mica they should be transparent
  // at rest and use the translucent "subtle" fills, like Windows 11 navigation.
  navItem: {
    backgroundColor: tokens.colorSubtleBackground,
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
    ':active': { backgroundColor: tokens.colorSubtleBackgroundPressed },
    '&[aria-current="page"]': { backgroundColor: tokens.colorSubtleBackgroundSelected },
  },
  main: {
    flex: '1 1 auto',
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
  },
  topbar: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    padding: '10px 16px 10px 4px',
  },
  // With the menu across the top nothing sits to the left of the top bar, so it gets the same margin as the right.
  topbarTop: {
    paddingLeft: '12px',
  },
  history: {
    display: 'flex',
    gap: '2px',
    marginRight: '-4px',
  },
  builds: {
    minWidth: '220px',
  },
  version: {
    marginLeft: '8px',
    color: tokens.colorNeutralForeground3,
  },
  search: {
    flex: '1 1 auto',
    maxWidth: '640px',
  },
  spacer: {
    flex: '1 1 auto',
  },
  // Holds the content layer and, over it, the busy overlay.
  // Light and Dark: a strip above the content holding the community crest, whose side lines sit on the content's top
  // edge like Grimoire's crest on its frame. Its own colours: the theme's gold, its card colour as the fill and its
  // stroke grey for the lines.
  crestRow: {
    position: 'relative',
    zIndex: 2,
    flexShrink: 0,
    height: '32px',
    pointerEvents: 'none',
  },
  crest: {
    position: 'absolute',
    left: '50%',
    bottom: `${CREST_LINE - CREST_HEIGHT}px`,
    width: `${CREST_WIDTH}px`,
    height: `${CREST_HEIGHT}px`,
    transform: 'translateX(-50%)',
    color: tokens.colorBrandForeground1,
    '--hc-crest-fill': tokens.colorNeutralBackground1,
    '--hc-crest-line': tokens.colorNeutralStroke1,
    '& svg': { display: 'block', width: '100%', height: '100%' },
  },
  contentWrap: {
    flex: '1 1 auto',
    position: 'relative',
    display: 'flex',
    flexDirection: 'row',
    minHeight: 0,
    borderTopLeftRadius: tokens.borderRadiusXLarge,
    overflow: 'hidden',
  },
  // The content "layer" sits on Mica like Windows 11 apps: a translucent card with a rounded top-left corner.
  content: {
    flex: '1 1 auto',
    minHeight: 0,
    minWidth: 0,
    overflow: 'auto',
    padding: '28px 36px',
    borderTopLeftRadius: tokens.borderRadiusXLarge,
    borderTopWidth: '1px',
    borderLeftWidth: '1px',
    borderTopStyle: 'solid',
    borderLeftStyle: 'solid',
    borderRightStyle: 'none',
    borderBottomStyle: 'none',
  },
  // Full width under the menu row: no rounded corner or left edge where the drawer used to meet it.
  contentWrapTop: {
    borderTopLeftRadius: 0,
  },
  contentTop: {
    borderTopLeftRadius: 0,
    borderLeftStyle: 'none',
  },
  layerLight: {
    backgroundColor: 'rgba(255, 255, 255, 0.5)',
    borderTopColor: 'rgba(0, 0, 0, 0.0578)',
    borderLeftColor: 'rgba(0, 0, 0, 0.0578)',
  },
  layerDark: {
    backgroundColor: 'rgba(58, 58, 58, 0.3)',
    borderTopColor: 'rgba(0, 0, 0, 0.1)',
    borderLeftColor: 'rgba(0, 0, 0, 0.1)',
  },
});

function indexDetail(p: IndexProgress): string {
  switch (p.phase) {
    case 'scanning':
      return 'Scanning the export folders…';
    case 'parsing':
      return `${formatCount(p.filesDone)} of ${formatCount(p.filesTotal)} files · ${formatBytes(p.bytesDone)} of ${formatBytes(p.bytesTotal)}`;
    case 'finalizing':
      return `Finishing: ${STEP_TEXT[p.step ?? ''] ?? p.step ?? ''}…`;
    default:
      return '';
  }
}

/**
 * While the only build is still on its first index, nothing but Settings can be used: cover the content
 * with the busy overlay (it can be cancelled, or put in the background to watch the build card instead).
 */
function FirstIndexGate({ pathname }: { pathname: string }) {
  const { builds, progress } = useBuilds();
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const job = builds.some(isSearchable) ? null : (builds.find((b) => progress[b.id] ?? (b.running ? b.progress : null)) ?? null);
  const p = job ? (progress[job.id] ?? job.progress) : null;
  let task: BusyTask | null = null;
  if (job && p && hiddenFor !== job.id && !pathname.startsWith('/settings')) {
    task = {
      title: `Indexing ${job.label}`,
      detail: indexDetail(p),
      progress: p.phase === 'parsing' && p.bytesTotal > 0 ? p.bytesDone / p.bytesTotal : null,
      onCancel: () => void cancelIndex(job.id),
      onHide: () => setHiddenFor(job.id),
    };
  }
  useBusyTask(task);
  return null;
}

/**
 * Whether Back and Forward have somewhere to go. The router numbers history entries (`__TSR_index`); a new page
 * (push) drops everything after it, so the furthest entry is tracked to know when Forward is possible.
 */
function useHistorySteps(router: AnyRouter): { canBack: boolean; canForward: boolean } {
  const history: RouterHistory = router.history;
  const indexOf = (state: { __TSR_index?: number } | undefined) => state?.__TSR_index ?? 0;
  const [steps, setSteps] = useState(() => {
    const index = indexOf(history.location.state);
    return { index, furthest: index };
  });
  useEffect(
    () =>
      history.subscribe(({ location, action }) => {
        const index = indexOf(location.state);
        setSteps((s) => ({ index, furthest: action.type === 'PUSH' ? index : Math.max(s.furthest, index) }));
      }),
    [history],
  );
  return { canBack: steps.index > 0, canForward: steps.index < steps.furthest };
}

/** The theme button beside the shortcuts one: the same choices as Settings → Appearance, one click away. */
function ThemePicker() {
  const { mode, setMode } = useThemeMode();
  return (
    <Menu
      checkedValues={{ theme: [mode] }}
      onCheckedValueChange={(_, data) => {
        const next = data.checkedItems[0];
        if (next) setMode(next as ThemeMode);
      }}
    >
      <Tooltip content="Theme" relationship="label" positioning="below">
        <MenuTrigger disableButtonEnhancement>
          <Button appearance="subtle" icon={<PaintBrushRegular />} data-tour="theme" />
        </MenuTrigger>
      </Tooltip>
      <MenuPopover>
        <MenuList>
          {THEME_CHOICES.map((c) => (
            <MenuItemRadio key={c.mode} name="theme" value={c.mode}>
              {c.label}
            </MenuItemRadio>
          ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

export function Shell() {
  useGlobalStyles();
  const styles = useStyles();
  const { dark, mode } = useThemeMode();
  const navigate = useNavigate();
  const router = useRouter();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const onBusyShown = useCallback((shown: boolean) => setBusy(shown), []);
  const { builds, selected, select } = useBuilds();
  const searchable = builds.filter(isSearchable);
  const { canBack, canForward } = useHistorySteps(router);
  const top = useNavPosition() === 'top';

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const ctrl = event.ctrlKey || event.metaKey;
      if (ctrl && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (ctrl && /^[1-9]$/.test(event.key)) {
        const entry = ALL_NAV[Number(event.key) - 1];
        if (entry) {
          event.preventDefault();
          void navigate({ to: entry.path });
        }
      } else if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        router.history.back();
      } else if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault();
        router.history.forward();
      } else if (event.key === 'F1') {
        event.preventDefault();
        toggleHelp();
      } else if (event.key === '?' && !isTypingTarget(event.target)) {
        event.preventDefault();
        setShortcutsOpen(true);
      }
    };
    // Mouse side buttons: back (3) and forward (4). Cancelling the press stops WebView2's own navigation.
    const onMouseDown = (event: MouseEvent) => {
      if (event.button === 3 || event.button === 4) event.preventDefault();
    };
    const onMouseUp = (event: MouseEvent) => {
      if (event.button === 3) {
        event.preventDefault();
        router.history.back();
      } else if (event.button === 4) {
        event.preventDefault();
        router.history.forward();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [navigate, router]);

  const { data: update } = useUpdateStatus();

  const submitSearch = () => {
    const q = query.trim();
    void navigate({ to: '/search', search: q ? { q, open: true } : {} });
  };

  return (
    <div className={mergeClasses('hc-shell', styles.root)}>
      <TitleBar />
      {top && <TopNav />}
      <div className={styles.body}>
        {!top && (
          <NavDrawer
            open
            type="inline"
            className={mergeClasses('hc-nav', styles.nav)}
            selectedValue={pathname}
            onNavItemSelect={(_, data) => {
              if (data.value === UPDATE_NAV) {
                if (update?.newer && update.latest) {
                  if (update.installable) openUpdateDialog();
                  else void openRelease(update.latest.tag);
                }
                return;
              }
              void navigate({ to: String(data.value) });
            }}
          >
            {/* no logo or name here: the title bar just above shows them */}
            <NavDrawerBody>
              {MAIN_NAV.map(({ path, label, icon: Icon }) => (
                <NavItem key={path} value={path} icon={<Icon />} className={styles.navItem} data-tour={`nav-${path}`}>
                  {label}
                </NavItem>
              ))}
            </NavDrawerBody>
            <NavDrawerFooter>
              {update?.newer && update.latest && (
                <Tooltip
                  content={`Version ${update.latest.version} is out (you have ${update.current}). ${update.installable ? 'Download and install it.' : 'Opens the release page on GitHub.'}`}
                  relationship="description"
                  positioning="after"
                >
                  <NavItem value={UPDATE_NAV} icon={<ArrowDownloadRegular />} className={styles.navItem}>
                    Update available
                  </NavItem>
                </Tooltip>
            )}
            <NavItem value={SETTINGS_NAV.path} icon={<SETTINGS_NAV.icon />} className={styles.navItem}>
              {SETTINGS_NAV.label}
            </NavItem>
          </NavDrawerFooter>
        </NavDrawer>
        )}

        <div className={styles.main}>
          <header className={mergeClasses('hc-topbar', styles.topbar, top && styles.topbarTop)}>
            <div className={styles.history}>
              <Tooltip content="Back (Alt+←)" relationship="label" positioning="below">
                <Button
                  appearance="subtle"
                  icon={<ArrowLeftRegular />}
                  disabledFocusable={!canBack}
                  onClick={() => canBack && router.history.back()}
                />
              </Tooltip>
              <Tooltip content="Forward (Alt+→)" relationship="label" positioning="below">
                <Button
                  appearance="subtle"
                  icon={<ArrowRightRegular />}
                  disabledFocusable={!canForward}
                  onClick={() => canForward && router.history.forward()}
                />
              </Tooltip>
            </div>
            <Dropdown
              className={styles.builds}
              aria-label="Build"
              data-tour="build"
              placeholder={searchable.length > 0 ? 'Choose a build' : 'No builds indexed yet'}
              disabled={searchable.length === 0}
              value={selected?.label ?? ''}
              selectedOptions={selected ? [selected.id] : []}
              onOptionSelect={(_, data) => {
                if (data.optionValue) select(data.optionValue);
              }}
            >
              {searchable.map((build) => (
                <Option key={build.id} value={build.id} text={build.label}>
                  {build.label}
                  {build.version && <Caption1 className={styles.version}>{build.version}</Caption1>}
                </Option>
              ))}
            </Dropdown>
            <SearchBox
              ref={searchRef}
              className={styles.search}
              aria-label="Search"
              data-tour="search"
              placeholder="Search names, text, IDs and numbers (Ctrl+K)"
              value={query}
              onChange={(_, data) => setQuery(data.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') submitSearch();
              }}
            />
            <div className={styles.spacer} />
            <ThemePicker />
            <Tooltip content="Keyboard shortcuts (?)" relationship="label" positioning="below">
              <Button appearance="subtle" icon={<KeyboardRegular />} onClick={() => setShortcutsOpen(true)} />
            </Tooltip>
          </header>
          {/* Grimoire draws the crest on its content frame (grimoire.css); the other themes, in this strip */}
          {mode !== 'grimoire' && (
            <div className={mergeClasses('hc-crest-row', styles.crestRow)}>
              <CommunityCrest className={mergeClasses('hc-crest', styles.crest)} />
            </div>
          )}
          <div className={mergeClasses('hc-frame', styles.contentWrap, top && styles.contentWrapTop)}>
            <main
              className={mergeClasses(
                'hc-content',
                styles.content,
                dark ? styles.layerDark : styles.layerLight,
                top && styles.contentTop,
              )}
              inert={busy}
            >
              <Outlet />
            </main>
            <HelpPanel />
            <BusyHost onShownChange={onBusyShown} />
          </div>
        </div>
      </div>

      <FirstIndexGate pathname={pathname} />
      <D4dataWatcher />
      <CaptureOffer />
      <FromGameWatcher />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <WhatsNewOnStart />
      <ThemeHint />
      <QuitGuard />
      <UpdateDialog />
      <Toaster toasterId={APP_TOASTER} position="bottom-end" pauseOnHover />
      <TourHost />
    </div>
  );
}
