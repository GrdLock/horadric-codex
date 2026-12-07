import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  createDarkTheme,
  webDarkTheme,
  webLightTheme,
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
  { mode: 'grimoire', label: 'Grimoire', hint: 'Dark stone, red and gold, serif headings' },
];

const STORAGE_KEY = 'hc.themeMode';
const fontFamilyBase = "'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif";

export const lightTheme: Theme = { ...webLightTheme, fontFamilyBase };
export const darkTheme: Theme = { ...webDarkTheme, fontFamilyBase };

/** Blood red, from near black to pale: Fluent's brand ramp for Grimoire (buttons, checks, focus). */
const GRIMOIRE_BRAND: BrandVariants = {
  10: '#0f0302',
  20: '#1f0604',
  30: '#320907',
  40: '#460c09',
  50: '#5a0f0b',
  60: '#6e130e',
  70: '#831611',
  80: '#981a14',
  90: '#ad2018',
  100: '#c22a1f',
  110: '#d43a2c',
  120: '#e2513f',
  130: '#ec6b57',
  140: '#f38872',
  150: '#f8a691',
  160: '#fcc5b4',
};

/** Warm stone neutrals, parchment text, gold links and square corners on top of Fluent's dark theme. */
export const grimoireTheme: Theme = {
  ...createDarkTheme(GRIMOIRE_BRAND),
  fontFamilyBase,
  borderRadiusSmall: '1px',
  borderRadiusMedium: '2px',
  borderRadiusLarge: '3px',
  borderRadiusXLarge: '4px',
  colorNeutralForeground1: '#e6dccb',
  colorNeutralForeground1Hover: '#f4ecdf',
  colorNeutralForeground1Pressed: '#e6dccb',
  colorNeutralForeground1Selected: '#f4ecdf',
  colorNeutralForeground2: '#c4b8a5',
  colorNeutralForeground2Hover: '#e6dccb',
  colorNeutralForeground2Pressed: '#e6dccb',
  colorNeutralForeground2Selected: '#e6dccb',
  colorNeutralForeground3: '#9a8f80',
  colorNeutralForeground4: '#7d7366',
  colorNeutralForegroundDisabled: '#5f574e',
  colorNeutralBackground1: '#1c1917',
  colorNeutralBackground1Hover: '#26221f',
  colorNeutralBackground1Pressed: '#151311',
  colorNeutralBackground1Selected: '#221e1b',
  colorNeutralBackground2: '#181513',
  colorNeutralBackground2Hover: '#221e1b',
  colorNeutralBackground2Pressed: '#131110',
  colorNeutralBackground2Selected: '#1e1a18',
  colorNeutralBackground3: '#141211',
  colorNeutralBackground3Hover: '#1e1a18',
  colorNeutralBackground3Pressed: '#100e0d',
  colorNeutralBackground3Selected: '#1a1715',
  colorNeutralBackground4: '#110f0e',
  colorNeutralBackground5: '#0d0c0b',
  colorNeutralBackground6: '#2a2522',
  colorNeutralBackgroundDisabled: '#191614',
  colorNeutralCardBackground: '#1c1917',
  colorNeutralCardBackgroundHover: '#24201d',
  colorNeutralCardBackgroundPressed: '#171412',
  colorNeutralCardBackgroundSelected: '#221e1b',
  colorSubtleBackgroundHover: 'rgba(255, 228, 196, 0.06)',
  colorSubtleBackgroundPressed: 'rgba(255, 228, 196, 0.03)',
  colorSubtleBackgroundSelected: 'rgba(255, 228, 196, 0.08)',
  colorNeutralStroke1: '#4a423b',
  colorNeutralStroke1Hover: '#6a6057',
  colorNeutralStroke1Pressed: '#5a514a',
  colorNeutralStroke1Selected: '#6a6057',
  colorNeutralStroke2: '#352f2a',
  colorNeutralStroke3: '#2a2522',
  colorNeutralStrokeAccessible: '#8f8476',
  colorNeutralStrokeAccessibleHover: '#a89c8c',
  colorNeutralStrokeDisabled: '#3a342f',
  colorNeutralForegroundOnBrand: '#f6ecdc',
  colorBrandForeground1: '#dcb877',
  colorBrandForeground2: '#e8c98a',
  colorBrandForegroundLink: '#d6b26e',
  colorBrandForegroundLinkHover: '#ecd096',
  colorBrandForegroundLinkPressed: '#b8944f',
  colorBrandForegroundLinkSelected: '#d6b26e',
  colorNeutralForeground2BrandHover: '#dcb877',
  colorNeutralForeground2BrandPressed: '#b8944f',
  colorNeutralForeground2BrandSelected: '#dcb877',
  colorNeutralForeground3BrandHover: '#dcb877',
  colorNeutralForeground3BrandPressed: '#b8944f',
  colorNeutralForeground3BrandSelected: '#dcb877',
};

/** The Fluent theme for a mode (`dark` says which plain theme `system` resolves to). */
export function themeFor(mode: ThemeMode, dark: boolean): Theme {
  if (mode === 'grimoire') return grimoireTheme;
  return dark ? darkTheme : lightTheme;
}

function readStoredMode(): ThemeMode {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (THEME_CHOICES.some((c) => c.mode === value)) return value as ThemeMode;
  } catch {
    // Storage can be unavailable; fall back to following Windows.
  }
  return 'system';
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

  // Keep the native frame and Mica in step with the chosen mode (Grimoire has a dark frame).
  useEffect(() => {
    void setWindowTheme(mode === 'grimoire' ? 'dark' : mode).catch(() => undefined);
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
