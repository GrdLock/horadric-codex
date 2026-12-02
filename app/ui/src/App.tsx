import { useEffect, useState } from 'react';
import { FluentProvider, makeStyles, mergeClasses } from '@fluentui/react-components';
import { QueryClient, QueryClientProvider, useIsFetching } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { darkTheme, lightTheme, ThemeModeProvider, useThemeMode } from './theme';
import { inTauri } from './tauri';
import { BuildsProvider, useBuilds } from './builds';
import { BusyProvider } from './busy/Busy';
import { useActivity } from './activity';
import { setSplashStatus, splashReady } from './splash';
import type { AppRouter } from './router';

/** Lets the opening splash go once the builds are listed and the first page's data has arrived. */
function SplashGate() {
  const { loading } = useBuilds();
  const fetching = useIsFetching();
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
  provider: { height: '100%' },
  // In the Tauri window the Mica backdrop is the background; in a browser use Fluent's.
  mica: { backgroundColor: 'transparent' },
});

function ThemedApp({ router }: { router: AppRouter }) {
  const { dark } = useThemeMode();
  const styles = useStyles();
  const className = mergeClasses(styles.provider, inTauri() && styles.mica);
  return (
    <FluentProvider theme={dark ? darkTheme : lightTheme} className={className}>
      <BusyProvider>
        <RouterProvider router={router} />
      </BusyProvider>
    </FluentProvider>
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
