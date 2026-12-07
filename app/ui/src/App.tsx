import { useEffect, useState, type ReactNode } from 'react';
import { FluentProvider, makeStyles, mergeClasses } from '@fluentui/react-components';
import { QueryClient, QueryClientProvider, useIsFetching } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { themeFor, ThemeModeProvider, useThemeMode, type ThemeMode } from './theme';
import { inTauri } from './tauri';
import { BuildsProvider, useBuilds } from './builds';
import { BusyProvider } from './busy/Busy';
import { useActivity } from './activity';
import { setSplashStatus, splashReady } from './splash';
import type { AppRouter } from './router';

/** Lets the opening splash go once the builds are listed and the first page's data has arrived. */
function SplashGate() {
  const { loading } = useBuilds();
  // background work (Home's leads) doesn't hold the splash
  const fetching = useIsFetching({ predicate: (q) => q.meta?.background !== true });
  const lines = useActivity();
  useEffect(() => {
    if (loading || fetching > 0) return;
    // A short settle time, so a query that starts right after another doesn't end the splash early.
    const t = setTimeout(splashReady, 150);
    return () => clearTimeout(t);
  }, [loading, fetching]);
  useEffect(() => {
    setSplashStatus(lines.length > 0 ? lines[lines.length - 1].message : '');
  }, [lines]);
  return null;
}

const useStyles = makeStyles({
  // In the Tauri window the Mica backdrop is the background; in a browser use Fluent's.
  mica: { backgroundColor: 'transparent' },
});

/**
 * The provider fills the window through `style`, not a class: Fluent copies the provider's classes onto every
 * portal (tooltips, menus, toasts, dialogs), and a full-height portal layer sits over the whole app at z-index
 * 1000000 and swallows every click while it exists.
 */
const PROVIDER_STYLE = { height: '100%' } as const;

/**
 * Grimoire styles buttons by appearance (a red primary, bevelled secondary), which Fluent doesn't expose as a class:
 * these hooks run after Fluent's own button styles and tag the root with `hc-btn-<appearance>` (themes/grimoire.css).
 */
function tagButton(state: unknown) {
  const s = state as { appearance?: string; checked?: boolean; root: { className?: string } };
  const tags = `hc-btn-${s.appearance ?? 'secondary'}${s.checked ? ' hc-btn-checked' : ''}`;
  s.root.className = s.root.className ? `${s.root.className} ${tags}` : tags;
}

const GRIMOIRE_HOOKS = {
  useButtonStyles_unstable: tagButton,
  useToggleButtonStyles_unstable: tagButton,
  useMenuButtonStyles_unstable: tagButton,
};

/** The app's FluentProvider (theme, Mica transparency, full height). */
export function AppFluentProvider({ dark, mode, children }: { dark: boolean; mode?: ThemeMode; children: ReactNode }) {
  const styles = useStyles();
  const grimoire = mode === 'grimoire';
  return (
    <FluentProvider
      theme={themeFor(mode ?? 'system', dark)}
      className={mergeClasses((inTauri() || grimoire) && styles.mica)}
      style={PROVIDER_STYLE}
      customStyleHooks_unstable={grimoire ? GRIMOIRE_HOOKS : undefined}
    >
      {children}
    </FluentProvider>
  );
}

function ThemedApp({ router }: { router: AppRouter }) {
  const { dark, mode } = useThemeMode();
  return (
    <AppFluentProvider dark={dark} mode={mode}>
      <BusyProvider>
        <RouterProvider router={router} />
      </BusyProvider>
    </AppFluentProvider>
  );
}

export function App({ router }: { router: AppRouter }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          // Local data: no retries on errors, and results stay fresh until an index run changes them.
          queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false },
        },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeModeProvider>
        <BuildsProvider>
          <SplashGate />
          <ThemedApp router={router} />
        </BuildsProvider>
      </ThemeModeProvider>
    </QueryClientProvider>
  );
}
