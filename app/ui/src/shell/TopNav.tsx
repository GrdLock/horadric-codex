// The main menu as a row across the top of the window (Settings → Appearance → Menu position → Top), under the title
// bar: the sections in MAIN_NAV order in the middle, Update available (when there is one) and Settings on the right.
// The app's icon and name are in the title bar just above, so the row doesn't repeat them; in Light and Dark the
// community mark sits at its left end instead (its name as the tooltip; Grimoire has the crest on the frame). Same items, labels, icons and destinations as the side drawer; the current section carries
// aria-current="page" (TanStack's Link sets it, matched exactly like the drawer's selectedValue).
//
// It must fit on one line down to the window's 960 px minimum. A hidden copy of the row measures every part, and space
// is given up in this order: the community mark, Settings and Update as icons with tooltips, then the last sections
// move into a More
// menu. Sections in More are listed on the More button
// (`data-tour-also`), so a tour step pointing at one rings the More button instead.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  makeStyles,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  mergeClasses,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import { ArrowDownloadRegular, ChevronDownRegular } from '@fluentui/react-icons';
import { Link as RouterLink, useNavigate, useRouterState } from '@tanstack/react-router';
import { MAIN_NAV, SETTINGS_NAV, type NavEntry } from '../nav';
import { openRelease, openUpdateDialog, useUpdateStatus } from '../update/update';
import { COMMUNITY_NAME } from '../community/community';
import { CommunityMark } from '../community/mark';
import { useThemeMode } from '../theme';

const useStyles = makeStyles({
  row: {
    position: 'relative',
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    columnGap: '16px',
    padding: '6px 16px',
    minWidth: 0,
  },
  // the two sides share the space left by the sections, so the sections sit in the middle when there's room
  side: {
    flex: '1 1 0',
    display: 'flex',
    alignItems: 'center',
    minWidth: 'max-content',
  },
  end: {
    justifyContent: 'flex-end',
    gap: '4px',
  },
  sections: {
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    gap: '2px',
  },
  // Like the drawer's items on Mica: transparent at rest, Fluent's translucent subtle fills for hover, press and the
  // current section.
  item: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
    padding: '6px 10px',
    border: `1px solid transparent`,
    borderRadius: tokens.borderRadiusMedium,
    color: tokens.colorNeutralForeground2,
    backgroundColor: tokens.colorSubtleBackground,
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    textDecoration: 'none',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover, color: tokens.colorNeutralForeground2Hover },
    ':active': { backgroundColor: tokens.colorSubtleBackgroundPressed, color: tokens.colorNeutralForeground2Pressed },
    '&[aria-current="page"], &[data-current]': {
      backgroundColor: tokens.colorSubtleBackgroundSelected,
      color: tokens.colorNeutralForeground1,
    },
    ':focus-visible': {
      outline: `${tokens.strokeWidthThick} solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: '1px',
    },
  },
  icon: {
    display: 'inline-flex',
    fontSize: '20px',
  },
  mark: {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '0 4px',
    color: tokens.colorNeutralForeground3,
  },
  // a copy of the row's parts, laid out but never seen, to measure what fits
  measure: {
    position: 'absolute',
    top: 0,
    left: 0,
    height: 0,
    overflow: 'hidden',
    visibility: 'hidden',
    pointerEvents: 'none',
    display: 'flex',
    alignItems: 'flex-start',
    gap: '40px',
  },
});

/** How much of the row is shown in full: the first layout that fits wins. */
interface Fit {
  /** The community mark at the left end (Light and Dark only). */
  mark: boolean;
  /** Settings and Update with their labels (else icons with tooltips). */
  endLabels: boolean;
  /** How many of the last sections are in the More menu. */
  more: number;
}

const FULL: Fit = { mark: true, endLabels: true, more: 0 };

const LAYOUTS: Fit[] = [
  FULL,
  { mark: false, endLabels: true, more: 0 },
  ...Array.from({ length: MAIN_NAV.length + 1 }, (_, more) => ({ mark: false, endLabels: false, more })),
];

const width = (el: Element | null | undefined) => el?.getBoundingClientRect().width ?? 0;

/** Picks the layout from the hidden copy's widths and the row's room. */
function measureFit(row: HTMLElement, measure: HTMLElement): Fit {
  const part = (name: string) => measure.querySelector(`[data-measure="${name}"]`);
  const style = getComputedStyle(row);
  const room =
    row.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  const gap = parseFloat(style.columnGap) || 0;
  const sectionGap = parseFloat(getComputedStyle(part('sections') ?? row).columnGap) || 0;
  const sections = [...(part('sections')?.children ?? [])].map(width);
  const more = width(part('more'));
  const mark = width(part('mark'));
  const sectionsWidth = (inMore: number) => {
    const shown = sections.slice(0, sections.length - inMore);
    const items = shown.length + (inMore > 0 ? 1 : 0);
    return shown.reduce((a, b) => a + b, 0) + (inMore > 0 ? more : 0) + Math.max(0, items - 1) * sectionGap;
  };
  for (const fit of LAYOUTS) {
    const end = width(part(fit.endLabels ? 'end-full' : 'end-icons'));
    if (sectionsWidth(fit.more) + end + (fit.mark ? mark : 0) + 2 * gap <= room) return fit;
  }
  return LAYOUTS[LAYOUTS.length - 1];
}

function Icon({ entry, className }: { entry: NavEntry; className: string }) {
  const I = entry.icon;
  return (
    <span className={mergeClasses('hc-topnav-icon', className)} aria-hidden>
      <I />
    </span>
  );
}

export function TopNav() {
  const styles = useStyles();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const { data: update } = useUpdateStatus();
  const rowRef = useRef<HTMLElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<Fit>(FULL);
  const hasUpdate = Boolean(update?.newer && update.latest);
  const plainMark = useThemeMode().mode !== 'grimoire';

  useLayoutEffect(() => {
    const row = rowRef.current;
    const measure = measureRef.current;
    if (!row || !measure) return;
    const refit = () =>
      setFit((old) => {
        const next = measureFit(row, measure);
        return next.mark === old.mark && next.endLabels === old.endLabels && next.more === old.more ? old : next;
      });
    refit();
    if (typeof ResizeObserver === 'undefined') return;
    // the row's width, and the copy's (a theme or its font loading changes how wide the labels are)
    const observer = new ResizeObserver(refit);
    observer.observe(row);
    for (const el of measure.querySelectorAll('[data-measure]')) observer.observe(el);
    return () => observer.disconnect();
  }, [hasUpdate, plainMark]);

  const onUpdate = () => {
    if (!update?.newer || !update.latest) return;
    if (update.installable) openUpdateDialog();
    else void openRelease(update.latest.tag);
  };
  const updateTip = update?.latest
    ? `Version ${update.latest.version} is out (you have ${update.current}). ${update.installable ? 'Download and install it.' : 'Opens the release page on GitHub.'}`
    : '';

  const shown = MAIN_NAV.slice(0, MAIN_NAV.length - fit.more);
  const inMore = MAIN_NAV.slice(MAIN_NAV.length - fit.more);
  const item = mergeClasses('hc-topnav-item', styles.item);
  const iconClass = styles.icon;

  // the same tooltip and action as the drawer's entry; as an icon, its name moves into aria-label
  const updateItem = (labels: boolean): ReactNode => (
    <Tooltip content={updateTip} relationship="description" positioning="below">
      <button
        type="button"
        className={mergeClasses(item, 'hc-topnav-end')}
        aria-label={labels ? undefined : 'Update available'}
        onClick={onUpdate}
      >
        <span className={mergeClasses('hc-topnav-icon', iconClass)} aria-hidden>
          <ArrowDownloadRegular />
        </span>
        {labels && 'Update available'}
      </button>
    </Tooltip>
  );
  const settingsItem = (labels: boolean): ReactNode => {
    const link = (
      <RouterLink
        to={SETTINGS_NAV.path}
        activeOptions={{ exact: true, includeSearch: false }}
        className={mergeClasses(item, 'hc-topnav-end')}
        aria-label={labels ? undefined : SETTINGS_NAV.label}
      >
        <Icon entry={SETTINGS_NAV} className={iconClass} />
        {labels && SETTINGS_NAV.label}
      </RouterLink>
    );
    return labels ? (
      link
    ) : (
      <Tooltip content={SETTINGS_NAV.label} relationship="label" positioning="below">
        {link}
      </Tooltip>
    );
  };

  return (
    <nav ref={rowRef} aria-label="Main menu" className={mergeClasses('hc-topnav', styles.row)}>
      {/* the left side as wide as the right one, so the sections sit in the middle; the mark first gives up its place */}
      <div className={styles.side}>
        {plainMark && fit.mark && (
          <Tooltip content={COMMUNITY_NAME} relationship="label" positioning="below">
            <span className={mergeClasses('hc-topnav-mark', styles.mark)} role="img" aria-label={COMMUNITY_NAME}>
              <CommunityMark size={19} />
            </span>
          </Tooltip>
        )}
      </div>

      <div className={styles.sections}>
        {shown.map((entry) => (
          <RouterLink
            key={entry.path}
            to={entry.path}
            activeOptions={{ exact: true, includeSearch: false }}
            className={item}
            data-tour={`nav-${entry.path}`}
          >
            <Icon entry={entry} className={iconClass} />
            {entry.label}
          </RouterLink>
        ))}
        {inMore.length > 0 && (
          <Menu>
            <MenuTrigger disableButtonEnhancement>
              <button
                type="button"
                className={mergeClasses(item, 'hc-topnav-more')}
                data-current={inMore.some((e) => e.path === pathname) ? '' : undefined}
                data-tour-also={inMore.map((e) => `nav-${e.path}`).join(' ')}
              >
                More
                <span className={mergeClasses('hc-topnav-chevron', iconClass)} aria-hidden>
                  <ChevronDownRegular />
                </span>
              </button>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                {inMore.map((entry) => {
                  const I = entry.icon;
                  return (
                    <MenuItem key={entry.path} icon={<I />} onClick={() => void navigate({ to: entry.path })}>
                      {entry.label}
                    </MenuItem>
                  );
                })}
              </MenuList>
            </MenuPopover>
          </Menu>
        )}
      </div>

      <div className={mergeClasses(styles.side, styles.end)}>
        {hasUpdate && updateItem(fit.endLabels)}
        {settingsItem(fit.endLabels)}
      </div>

      {/* The hidden copy every layout is measured from. */}
      <div ref={measureRef} className={styles.measure} aria-hidden inert>
        <div data-measure="sections" className={styles.sections}>
          {MAIN_NAV.map((entry) => (
            <span key={entry.path} className={item}>
              <Icon entry={entry} className={iconClass} />
              {entry.label}
            </span>
          ))}
        </div>
        {plainMark && (
          <span data-measure="mark" className={styles.mark}>
            <CommunityMark size={19} />
          </span>
        )}
        <span data-measure="more" className={mergeClasses(item, 'hc-topnav-more')}>
          More
          <span className={mergeClasses('hc-topnav-chevron', iconClass)}>
            <ChevronDownRegular />
          </span>
        </span>
        <div data-measure="end-full" className={mergeClasses(styles.side, styles.end)} style={{ flex: 'none' }}>
          {hasUpdate && (
            <span className={mergeClasses(item, 'hc-topnav-end')}>
              <span className={mergeClasses('hc-topnav-icon', iconClass)}>
                <ArrowDownloadRegular />
              </span>
              Update available
            </span>
          )}
          <span className={mergeClasses(item, 'hc-topnav-end')}>
            <Icon entry={SETTINGS_NAV} className={iconClass} />
            {SETTINGS_NAV.label}
          </span>
        </div>
        <div data-measure="end-icons" className={mergeClasses(styles.side, styles.end)} style={{ flex: 'none' }}>
          {hasUpdate && (
            <span className={mergeClasses(item, 'hc-topnav-end')}>
              <span className={mergeClasses('hc-topnav-icon', iconClass)}>
                <ArrowDownloadRegular />
              </span>
            </span>
          )}
          <span className={mergeClasses(item, 'hc-topnav-end')}>
            <Icon entry={SETTINGS_NAV} className={iconClass} />
          </span>
        </div>
      </div>
    </nav>
  );
}
