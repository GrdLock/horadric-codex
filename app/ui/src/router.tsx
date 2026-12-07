import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from '@tanstack/react-router';
import { Shell } from './shell/Shell';
import { HomePage } from './pages/HomePage';
import { SearchPage, type SearchSearch } from './pages/SearchPage';
import { SettingsPage } from './pages/SettingsPage';
import { ENTITY_TABS, EntityPage, type EntitySearch, type EntityTab } from './pages/EntityPage';
import { GraphPage, type GraphSearch } from './pages/GraphPage';
import { ComparePage, validateCompareSearch } from './pages/ComparePage';
import { MapPage, validateMapSearch } from './pages/MapPage';
import { DetectivePage, validateDetectiveSearch } from './pages/DetectivePage';
import { TexturesPage, validateTexturesSearch } from './pages/TexturesPage';
import { NotebooksPage, validateNotebooksSearch } from './pages/NotebooksPage';

const rootRoute = createRootRoute({ component: Shell });

const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: HomePage });

const searchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/search',
  validateSearch: (search: Record<string, unknown>): SearchSearch => {
    const out: SearchSearch = {};
    // a query of digits arrives as a number when the URL was typed or pasted
    if (typeof search.q === 'number' && Number.isFinite(search.q)) out.q = String(search.q);
    else if (typeof search.q === 'string' && search.q.length > 0) out.q = search.q;
    // set by the top search box: open the file when the query names exactly one
    if (search.open === true || search.open === 'true' || search.open === 1 || search.open === '1') out.open = true;
    return out;
  },
  component: SearchPage,
});

const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings', component: SettingsPage });

const entityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/entity/$build/$sno',
  validateSearch: (search: Record<string, unknown>): EntitySearch => {
    const out: EntitySearch = {};
    if (ENTITY_TABS.includes(search.tab as EntityTab)) out.tab = search.tab as EntityTab;
    // the search that opened this file directly, so the page can offer the other results
    if (typeof search.found === 'string' && search.found) out.found = search.found;
    // a GameBalance row or a MarkerSet marker to open the fields at
    if ((typeof search.row === 'string' || typeof search.row === 'number') && String(search.row)) out.row = String(search.row);
    const marker = Number(search.marker);
    if (search.marker !== undefined && search.marker !== '' && Number.isInteger(marker)) out.marker = marker;
    return out;
  },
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
    const depth = Number(search.depth);
    if ([1, 2, 3].includes(depth)) out.depth = depth;
    if (search.dir === 'out' || search.dir === 'in' || search.dir === 'both') out.dir = search.dir;
    if (search.find === true || search.find === 'true') out.find = true;
    if (typeof search.path === 'string' && search.path.trim()) out.path = search.path.trim();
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

const notebooksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/notebooks',
  validateSearch: validateNotebooksSearch,
  component: NotebooksPage,
});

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
  notebooksRoute,
]);

/** Hash history, because the app is served from Tauri's asset protocol. Tests pass a memory history. */
export function createAppRouter(history: RouterHistory = createHashHistory()) {
  return createRouter({ routeTree, history });
}

export type AppRouter = ReturnType<typeof createAppRouter>;
