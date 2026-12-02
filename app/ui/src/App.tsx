import { FluentProvider, makeStyles, mergeClasses } from '@fluentui/react-components';
import { RouterProvider } from '@tanstack/react-router';
import { darkTheme, lightTheme, ThemeModeProvider, useThemeMode } from './theme';
import { inTauri } from './tauri';
import type { AppRouter } from './router';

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
      <RouterProvider router={router} />
    </FluentProvider>
  );
}

export function App({ router }: { router: AppRouter }) {
  return (
    <ThemeModeProvider>
      <ThemedApp router={router} />
    </ThemeModeProvider>
  );
}
