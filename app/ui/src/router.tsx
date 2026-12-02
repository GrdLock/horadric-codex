import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from '@tanstack/react-router';
import { Shell } from './shell/Shell';
import { HomePage } from './pages/HomePage';
import { SearchPage } from './pages/SearchPage';
import { SettingsPage } from './pages/SettingsPage';
import { PlaceholderPage } from './pages/PlaceholderPage';
import { EntityPage } from './pages/EntityPage';
import { MAIN_NAV } from './nav';

const rootRoute = createRootRoute({ component: Shell });

const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: HomePage });

const searchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/search',
  validateSearch: (search: Record<string, unknown>): { q?: string } =>
    typeof search.q === 'string' && search.q.length > 0 ? { q: search.q } : {},
  component: SearchPage,
});

const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings', component: SettingsPage });

const entityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/entity/$build/$sno',
  component: EntityPage,
});

// Sections that are still placeholders get a generic page describing what's coming.
const placeholderRoutes = MAIN_NAV.filter((entry) => entry.path !== '/' && entry.path !== '/search').map((entry) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path: entry.path,
    component: () => <PlaceholderPage entry={entry} />,
  }),
);

const routeTree = rootRoute.addChildren([homeRoute, searchRoute, settingsRoute, entityRoute, ...placeholderRoutes]);

/** Hash history, because the app is served from Tauri's asset protocol. Tests pass a memory history. */
export function createAppRouter(history: RouterHistory = createHashHistory()) {
  return createRouter({ routeTree, history });
}

export type AppRouter = ReturnType<typeof createAppRouter>;
