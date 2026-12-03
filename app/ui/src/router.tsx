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
import { ENTITY_TABS, EntityPage, type EntityTab } from './pages/EntityPage';
import { GraphPage, type GraphSearch } from './pages/GraphPage';
import { ComparePage, validateCompareSearch } from './pages/ComparePage';
import { MapPage, validateMapSearch } from './pages/MapPage';
import { DetectivePage, validateDetectiveSearch } from './pages/DetectivePage';
import { TexturesPage, validateTexturesSearch } from './pages/TexturesPage';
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
  validateSearch: (search: Record<string, unknown>): { tab?: EntityTab } =>
    ENTITY_TABS.includes(search.tab as EntityTab) ? { tab: search.tab as EntityTab } : {},
  component: EntityPage,
});

const graphRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/graph',
  validateSearch: (search: Record<string, unknown>): GraphSearch => {
    const out: GraphSearch = {};
    if (typeof search.build === 'string' && search.build) out.build = search.build;
    const sno = Number(search.sno);
    if (search.sno !== undefined && search.sno !== '' && Number.isInteger(sno)) out.sno = sno;
    return out;
  },
  component: GraphPage,
});

const compareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/compare',
  validateSearch: validateCompareSearch,
  component: ComparePage,
});

const mapRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/map',
  validateSearch: validateMapSearch,
  component: MapPage,
});

const detectiveRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/detective',
  validateSearch: validateDetectiveSearch,
  component: DetectivePage,
});

const texturesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/textures',
  validateSearch: validateTexturesSearch,
  component: TexturesPage,
});

const BUILT = new Set(['/', '/search', '/graph', '/compare', '/detective', '/map', '/textures']);

// Sections that are still placeholders get a generic page describing what's coming.
const placeholderRoutes = MAIN_NAV.filter((entry) => !BUILT.has(entry.path)).map((entry) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path: entry.path,
    component: () => <PlaceholderPage entry={entry} />,
  }),
);

const routeTree = rootRoute.addChildren([
  homeRoute,
  searchRoute,
  settingsRoute,
  entityRoute,
  graphRoute,
  compareRoute,
  detectiveRoute,
  mapRoute,
  texturesRoute,
  ...placeholderRoutes,
]);

/** Hash history, because the app is served from Tauri's asset protocol. Tests pass a memory history. */
export function createAppRouter(history: RouterHistory = createHashHistory()) {
  return createRouter({ routeTree, history });
}

export type AppRouter = ReturnType<typeof createAppRouter>;
