import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  createDarkTheme,
  createLightTheme,
  type BrandVariants,
  type Theme,
} from '@fluentui/react-components';
import { setWindowTheme } from './tauri';

/** `system`, `light` and `dark` are the plain Fluent look; `grimoire` is the dark, game-flavoured theme. */
export type ThemeMode = 'system' | 'light' | 'dark' | 'grimoire';

/** The theme choices, in the order Settings and the theme button list them. */
export const THEME_CHOICES: { mode: ThemeMode; label: string; hint: string }[] = [
  { mode: 'system', label: 'Use Windows setting', hint: 'Light or dark, following Windows' },
  { mode: 'light', label: 'Light', hint: 'The plain light look' },
  { mode: 'dark', label: 'Dark', hint: 'The plain dark look' },
  { mode: 'grimoire', label: 'Grimoire', hint: 'Charcoal stone, steel and red, a serif throughout' },
];

const STORAGE_KEY = 'hc.themeMode';
const fontFamilyBase = "'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif";

/** Blood red, from near black to pale: the brand ramp of every theme (buttons, checks, selection, focus). */
const GRIMOIRE_BRAND: BrandVariants = {
  10: '#0e0302',
  20: '#1d0605',
  30: '#2e0807',
  40: '#3f0b09',
  50: '#4e0d0a',
  60: '#5c100c',
  70: '#741510',
  80: '#8a1b15',
  90: '#a3221a',
  100: '#bb2c21',
  110: '#cf3a2d',
  120: '#dd5141',
  130: '#e86b5a',
  140: '#f08874',
  150: '#f6a792',
  160: '#fbc7b6',
};

/**
 * Light and Dark: Fluent's plain look on the same red ramp as Grimoire, with gold for links and brand-tinted text and
 * icons (as in Grimoire). Every text and icon colour here reaches 4.5:1 on Fluent's neutral backgrounds 1–3 and the
 * hover fill, and the red marks (selection bars, checks, outlines) 3:1 (theme.test.ts checks it). Status colours and
 * the focus outline are Fluent's own.
 */
export const lightTheme: Theme = {
  ...createLightTheme(GRIMOIRE_BRAND),
  fontFamilyBase,
  colorBrandForeground1: '#80560f',
  colorBrandForeground2: '#6a470c',
  colorBrandForeground2Hover: '#5a3c0a',
  colorBrandForeground2Pressed: '#4a3108',
  colorBrandForegroundLink: '#80560f',
  colorBrandForegroundLinkHover: '#6a470c',
  colorBrandForegroundLinkPressed: '#5a3c0a',
  colorBrandForegroundLinkSelected: '#80560f',
  colorNeutralForeground2BrandHover: '#80560f',
  colorNeutralForeground2BrandPressed: '#6a470c',
  colorNeutralForeground2BrandSelected: '#80560f',
  colorNeutralForeground3BrandHover: '#80560f',
  colorNeutralForeground3BrandPressed: '#6a470c',
  colorNeutralForeground3BrandSelected: '#80560f',
  // a pale tint for selected rows (the ramp's palest step is too strong under body text)
  colorBrandBackground2: '#fdeee9',
  colorBrandBackground2Hover: '#fbe0d6',
  colorBrandBackground2Pressed: '#f5c1af',
};

export const darkTheme: Theme = {
  ...createDarkTheme(GRIMOIRE_BRAND),
  fontFamilyBase,
  // primary buttons a step brighter than the ramp's default, so they read as red on the dark page (white text 7.5:1)
  colorBrandBackground: '#a3221a',
  colorBrandBackgroundHover: '#bb2c21',
  colorBrandBackgroundPressed: '#741510',
  colorBrandBackgroundSelected: '#8a1b15',
  // marks on dark backgrounds need a lighter red to stand out (selection bar, checks, radio dots, outlines)
  colorCompoundBrandForeground1: '#e86b5a',
  colorCompoundBrandForeground1Hover: '#f08874',
  colorCompoundBrandForeground1Pressed: '#dd5141',
  colorCompoundBrandBackground: '#e86b5a',
  colorCompoundBrandBackgroundHover: '#f08874',
  colorCompoundBrandBackgroundPressed: '#dd5141',
  colorCompoundBrandStroke: '#e86b5a',
  colorCompoundBrandStrokeHover: '#f08874',
  colorCompoundBrandStrokePressed: '#dd5141',
  colorBrandStroke1: '#e86b5a',
  colorNeutralStrokeAccessibleSelected: '#e86b5a',
  colorBrandForeground1: '#dbb96d',
  colorBrandForeground2: '#e6ca8c',
  colorBrandForeground2Hover: '#efd9a8',
  colorBrandForeground2Pressed: '#dbb96d',
  colorBrandForegroundLink: '#dbb96d',
  colorBrandForegroundLinkHover: '#e6ca8c',
  colorBrandForegroundLinkPressed: '#c9a65a',
  colorBrandForegroundLinkSelected: '#dbb96d',
  colorNeutralForeground2BrandHover: '#dbb96d',
  colorNeutralForeground2BrandPressed: '#c9a65a',
  colorNeutralForeground2BrandSelected: '#dbb96d',
  colorNeutralForeground3BrandHover: '#dbb96d',
  colorNeutralForeground3BrandPressed: '#c9a65a',
  colorNeutralForeground3BrandSelected: '#dbb96d',
};

/** Spectral (bundled, see main.tsx) for everything; data areas switch back to Segoe in themes/grimoire.css. */
const grimoireSerif = "'Spectral', Georgia, serif";

/** Neutral charcoal with cool steel edges, parchment text, gold accents and square corners on Fluent's dark theme.
 *  Text colours all reach 4.5:1 on the card colour (#191c1c); #a5a197 is the dimmest. */
export const grimoireTheme: Theme = {
  ...createDarkTheme(GRIMOIRE_BRAND),
  fontFamilyBase: grimoireSerif,
  // Spectral reads smaller than Segoe at the same size, so the body sizes are 1 px larger.
  fontSizeBase200: '13px',
  fontSizeBase300: '15px',
  fontSizeBase400: '17px',
  lineHeightBase200: '17px',
  lineHeightBase300: '21px',
  lineHeightBase400: '23px',
  borderRadiusSmall: '1px',
  borderRadiusMedium: '2px',
  borderRadiusLarge: '3px',
  borderRadiusXLarge: '4px',
  colorNeutralForeground1: '#e2ddd2',
  colorNeutralForeground1Hover: '#efe9dd',
  colorNeutralForeground1Pressed: '#e2ddd2',
  colorNeutralForeground1Selected: '#efe9dd',
  colorNeutralForeground2: '#c9c4b8',
  colorNeutralForeground2Hover: '#e2ddd2',
  colorNeutralForeground2Pressed: '#e2ddd2',
  colorNeutralForeground2Selected: '#e2ddd2',
  colorNeutralForeground3: '#b8b3a8',
  colorNeutralForeground3Hover: '#c9c4b8',
  colorNeutralForeground3Pressed: '#c9c4b8',
  colorNeutralForeground3Selected: '#c9c4b8',
  colorNeutralForeground4: '#a5a197',
  colorNeutralForegroundDisabled: '#6b706c',
  colorNeutralBackground1: '#191c1c',
  colorNeutralBackground1Hover: '#212525',
  colorNeutralBackground1Pressed: '#141717',
  colorNeutralBackground1Selected: '#212525',
  colorNeutralBackground2: '#111313',
  colorNeutralBackground2Hover: '#191c1c',
  colorNeutralBackground2Pressed: '#0e1010',
  colorNeutralBackground2Selected: '#191c1c',
  colorNeutralBackground3: '#0e1010',
  colorNeutralBackground3Hover: '#161919',
  colorNeutralBackground3Pressed: '#0b0c0c',
  colorNeutralBackground3Selected: '#141717',
  colorNeutralBackground4: '#0b0c0c',
  colorNeutralBackground5: '#090a0a',
  colorNeutralBackground6: '#272c2c',
  colorNeutralBackgroundDisabled: '#161919',
  colorNeutralCardBackground: '#191c1c',
  colorNeutralCardBackgroundHover: '#212525',
  colorNeutralCardBackgroundPressed: '#141717',
  colorNeutralCardBackgroundSelected: '#212525',
  colorSubtleBackgroundHover: 'rgba(220, 232, 232, 0.06)',
  colorSubtleBackgroundPressed: 'rgba(220, 232, 232, 0.03)',
  colorSubtleBackgroundSelected: 'rgba(220, 232, 232, 0.08)',
  colorNeutralStroke1: '#4a5151',
  colorNeutralStroke1Hover: '#5c6464',
  colorNeutralStroke1Pressed: '#4a5151',
  colorNeutralStroke1Selected: '#5c6464',
  colorNeutralStroke2: '#3f4646',
  colorNeutralStroke3: '#343a3a',
  colorNeutralStrokeSubtle: '#2e3434',
  colorNeutralStrokeAccessible: '#8a9494',
  colorNeutralStrokeAccessibleHover: '#a3acac',
  colorNeutralStrokeAccessiblePressed: '#8a9494',
  colorNeutralStrokeDisabled: '#2e3434',
  colorNeutralForegroundOnBrand: '#f7ecdf',
  colorBrandForeground1: '#d3b06a',
  colorBrandForeground2: '#dcc08a',
  colorBrandForegroundLink: '#c8a45c',
  colorBrandForegroundLinkHover: '#e3c98f',
  colorBrandForegroundLinkPressed: '#b08e4c',
  colorBrandForegroundLinkSelected: '#c8a45c',
  colorNeutralForeground2BrandHover: '#d3b06a',
  colorNeutralForeground2BrandPressed: '#b08e4c',
  colorNeutralForeground2BrandSelected: '#d3b06a',
  colorNeutralForeground3BrandHover: '#d3b06a',
  colorNeutralForeground3BrandPressed: '#b08e4c',
  colorNeutralForeground3BrandSelected: '#d3b06a',
};

/** The Fluent theme for a mode (`dark` says which plain theme `system` resolves to). */
export function themeFor(mode: ThemeMode, dark: boolean): Theme {
  if (mode === 'grimoire') return grimoireTheme;
  return dark ? darkTheme : lightTheme;
}

/** The theme the app starts in until the user picks one. */
export const DEFAULT_THEME_MODE: ThemeMode = 'dark';

/** The theme the user picked, or null when they never have. */
export function storedThemeMode(): ThemeMode | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (THEME_CHOICES.some((c) => c.mode === value)) return value as ThemeMode;
  } catch {
    // Storage can be unavailable; the default applies.
  }
  return null;
}

function readStoredMode(): ThemeMode {
  return storedThemeMode() ?? DEFAULT_THEME_MODE;
}

function systemPrefersDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

interface ThemeState {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  /** Whether the page is dark (Grimoire is). */
  dark: boolean;
}

const ThemeContext = createContext<ThemeState | null>(null);

export function ThemeModeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(readStoredMode);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  // Keep the native frame and Mica in step with the chosen mode (Grimoire has a dark frame in its own colours).
  useEffect(() => {
    void setWindowTheme(mode).catch(() => undefined);
  }, [mode]);

  // The Grimoire stylesheet (themes/grimoire.css) is scoped to <html data-theme="grimoire">, which also covers
  // Fluent's portals (dialogs, menus, tooltips) since they live under <body>.
  useEffect(() => {
    const root = document.documentElement;
    if (mode === 'grimoire') root.dataset.theme = 'grimoire';
    else delete root.dataset.theme;
  }, [mode]);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Not persisted; the choice still applies for this session.
    }
  }, []);

  const value = useMemo<ThemeState>(
    () => ({
      mode,
      setMode,
      dark: mode === 'dark' || mode === 'grimoire' || (mode === 'system' && systemDark),
    }),
    [mode, setMode, systemDark],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useThemeMode(): ThemeState {
  const state = useContext(ThemeContext);
  if (!state) throw new Error('useThemeMode must be used inside ThemeModeProvider');
  return state;
}
