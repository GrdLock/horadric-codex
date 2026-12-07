// Guided tours: the quick look around the app's frame, and walkthroughs that take a beginner through a whole hunt
// (search a name, open the file, read what gates it, follow the links). A module-level store, so Home's Start here
// card and the help panel can open the chooser and the Shell shows the running tour. It never starts on its own.
//
// A step points at one element by its `data-tour` value (optionally the element for one file inside it, by
// `data-tour-row="Group/Name"`), can name a place to be on first (the tour navigates there and waits for the
// element), and is either a Look step (Next moves on) or a Your turn step (the user does the thing; the step
// completes when the route changes or an element appears, and "Do it for me" does it instead). Files are named by
// Group/Name and resolved through the user's own index when a walkthrough starts, so no SNO ids live in the scripts.
import { useSyncExternalStore } from 'react';
import type { EntityTab } from '../pages/EntityPage';
import { WALKTHROUGHS } from './walkthroughs';

/** Where a step wants the app to be. Files are Group/Name keys, resolved when the tour starts. */
export type TourPlace =
  | { file: string; tab?: EntityTab; row?: string }
  /** `match`: any search whose text contains it counts as being there (the user may have typed it differently). */
  | { to: '/search'; q: string; match?: string }
  | { to: '/detective'; search: Record<string, string> }
  | { to: '/graph'; file: string; depth?: number; dir?: 'out' | 'in' | 'both'; path?: string; find?: boolean }
  | { to: '/' };

/** What finishes a Your turn step. */
export type TourDone =
  /** The route reaches a file (and tab), or a page (`path`, with `q` part of the search text). */
  | { file?: string; tab?: EntityTab; path?: string; q?: string }
  /** An element with this `data-tour` value appears. */
  | { appears: string };

export interface TourStep {
  /** The `data-tour` value of the element the step points at. */
  target: string;
  /** Point at the element for this file (`data-tour-row="Group/Name"`) inside the target (or the target inside it). */
  row?: string;
  /** Then point at this file's chip (`data-tour-row`) inside that, so a Your turn step rings exactly what to click. */
  pick?: string;
  title: string;
  /** For `do` steps: the one thing to do, shown first and in bold ("Click … in the highlighted list."). */
  todo?: string;
  /** Two or three plain sentences. `[[term]]` marks a glossary word. */
  text: string;
  /** One extra line: why a hunter would care. */
  why?: string;
  /** Where to be first; the tour navigates there when the app isn't already. */
  place?: TourPlace;
  /** `do`: the user does it (clicks pass through to the target only); `look` (default): Next moves on. */
  kind?: 'look' | 'do';
  /** For `do` steps: what completes it (any one of a list). */
  done?: TourDone | TourDone[];
  /** For `do` steps: where "Do it for me" goes (defaults to the `done` file or page); `click` clicks the target. */
  doIt?: TourPlace | 'click';
  /** Arriving from the step before with this already true (the search opened the file itself): go straight on. */
  skipWhen?: TourDone;
  /** What should be on screen, said when it doesn't appear. */
  expect?: string;
  /** A step that can't always run: skipped with a line saying so when it can't. */
  optional?: 'twoBuilds';
  /** A button that clicks the target for the user (it opens its own dialog, which asks before changing anything). */
  action?: string;
  /** The last card: the method in short lines, then the next walkthrough and Leads to follow. */
  recap?: string[];
}

export interface Tour {
  id: string;
  title: string;
  /** What you'll learn, one line. */
  learn: string;
  minutes: number;
  /** Files (Group/Name) the tour opens; checked against the picked build before it starts. */
  needs: string[];
  steps: TourStep[];
  /** The quick look: parts not on screen are skipped and a click outside ends it. Walkthroughs never skip silently. */
  quick?: boolean;
}

export const QUICK_TOUR: Tour = {
  id: 'quick',
  title: 'A quick look around',
  learn: 'Where things are: the build picker, the search box, each section and the ? button.',
  minutes: 2,
  needs: [],
  quick: true,
  steps: [
    {
      target: 'build',
      title: 'Pick a build',
      text: 'Everything you search and open comes from the build picked here. Index more builds on Home to compare them.',
    },
    {
      target: 'search',
      title: 'Search anything',
      text: 'An internal name, an in-game name, a phrase from the text, an SNO id or a number. Ctrl+K jumps here; Enter lists every result.',
    },
    {
      target: 'nav-/search',
      title: 'Search',
      text: 'All results, grouped by kind, with filters and sorting. Field queries such as Group.field = value read the files themselves.',
    },
    {
      target: 'nav-/graph',
      title: 'Graph',
      text: 'What a file links to and what links to it, drawn as a map you can expand node by node, with a path finder between two files.',
    },
    {
      target: 'nav-/compare',
      title: 'Compare',
      text: 'Two builds side by side: files added, removed, renamed or changed, with the noise filtered out and the changes field by field.',
    },
    {
      target: 'nav-/detective',
      title: 'Detective',
      text: 'Tools for hunting: things waiting on a condition, files nothing uses, ids made together, quest triggers, text nobody sends and more.',
    },
    {
      target: 'nav-/map',
      title: 'Map',
      text: 'Worlds in 2D and 3D with every placed marker, layers you can switch on and off, and pins of your own. 3D needs a Diablo IV install.',
    },
    {
      target: 'nav-/notebooks',
      title: 'Notebooks',
      text: 'Write up a finding with notes, file cards, snippets and pictures, and copy it out as Markdown to share.',
    },
    {
      target: 'page-help',
      title: 'Help on every screen',
      text: 'The ? button says what you are looking at and what to try. On data screens its Technical tab explains where the data comes from.',
    },
    {
      target: 'leads',
      title: 'Leads to follow',
      text: 'Counts worked out from your own index, each opening the tool that lists them. A good place to start digging.',
    },
  ],
};

/** The quick look's steps (kept under the old name for the frame's own code and tests). */
export const TOUR_STEPS = QUICK_TOUR.steps;

let tours: Tour[] = [QUICK_TOUR, ...WALKTHROUGHS];

/** Every tour, the quick look first. */
export function allTours(): Tour[] {
  return tours;
}

/** Adds the walkthroughs (done once at startup) or, in tests, replaces the list. */
export function setTours(list: Tour[]) {
  tours = list;
  for (const l of listeners) l();
}

export function tourById(id: string): Tour | undefined {
  return tours.find((t) => t.id === id);
}

export interface TourRun {
  tour: string;
  step: number;
  /** The build the tour runs against. */
  build: string | null;
  /** The tour's files resolved to SNO ids in that build. */
  files: Record<string, number>;
  /** How the step was reached: 1 forward, -1 back. */
  dir?: 1 | -1;
}

interface State {
  run: TourRun | null;
  chooser: boolean;
}

let state: State = { run: null, chooser: false };
const listeners = new Set<() => void>();

function set(next: State) {
  state = next;
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useTourState(): State {
  return useSyncExternalStore(subscribe, () => state);
}

/** The running tour's step, or null (kept for the frame's own code). */
export function useTour(): { step: number | null } {
  const s = useTourState();
  return { step: s.run ? s.run.step : null };
}

export function currentRun(): TourRun | null {
  return state.run;
}

export function openTourChooser() {
  set({ ...state, chooser: true });
}

export function closeTourChooser() {
  set({ ...state, chooser: false });
}

// ---- progress (which tours are done, where an unfinished walkthrough stopped) ----

const PROGRESS_KEY = 'hc.tours';

interface Progress {
  done: string[];
  at: Record<string, number>;
}

function readProgress(): Progress {
  try {
    const raw = JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? '{}') as Partial<Progress>;
    return { done: Array.isArray(raw.done) ? raw.done : [], at: raw.at && typeof raw.at === 'object' ? raw.at : {} };
  } catch {
    return { done: [], at: {} };
  }
}

function writeProgress(p: Progress) {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(p));
  } catch {
    // storage unavailable: progress lasts until the page reloads
  }
  for (const l of listeners) l();
}

export function tourDone(id: string): boolean {
  return readProgress().done.includes(id);
}

/** The step an unfinished walkthrough stopped at, or null. */
export function tourSavedStep(id: string): number | null {
  const at = readProgress().at[id];
  return typeof at === 'number' && at > 0 ? at : null;
}

function saveStep(id: string, step: number) {
  const p = readProgress();
  p.at[id] = step;
  writeProgress(p);
}

function finish(id: string) {
  const p = readProgress();
  if (!p.done.includes(id)) p.done.push(id);
  delete p.at[id];
  writeProgress(p);
}

/** Re-read progress in components (it lives in localStorage). */
export function useTourProgress(): Progress {
  useTourState();
  return readProgress();
}

// ---- running ----

/**
 * Starts a tour. The quick look begins at its first step on screen (none on screen: nothing happens); a walkthrough
 * begins at `from` (its saved step when carrying on) with its files already resolved by the chooser.
 */
export function startTour(id = 'quick', opts: { from?: number; build?: string | null; files?: Record<string, number> } = {}) {
  const tour = tourById(id);
  if (!tour) return;
  let step = opts.from ?? 0;
  if (tour.quick) {
    const first = visibleSteps(tour)[0];
    if (first === undefined) return;
    step = first;
  }
  set({ chooser: false, run: { tour: id, step, build: opts.build ?? null, files: opts.files ?? {}, dir: 1 } });
}

/** Ends the tour. A walkthrough left early keeps its place for "Carry on". */
export function endTour() {
  const run = state.run;
  if (run) {
    const tour = tourById(run.tour);
    if (tour && !tour.quick) saveStep(run.tour, run.step);
  }
  set({ ...state, run: null });
}

/** Goes to one step of the running walkthrough. Past the last step the tour is finished. */
export function goToStep(step: number) {
  const run = state.run;
  if (!run) return;
  const tour = tourById(run.tour);
  if (!tour) return;
  if (step >= tour.steps.length) {
    finish(run.tour);
    set({ ...state, run: null });
    return;
  }
  if (step < 0) return;
  if (!tour.quick) saveStep(run.tour, step);
  set({ ...state, run: { ...run, step, dir: step >= run.step ? 1 : -1 } });
}

/** Moves to the next (`delta` > 0) or previous step. The quick look skips parts not on screen. */
export function moveTour(delta: number) {
  const run = state.run;
  if (!run) return;
  const tour = tourById(run.tour);
  if (!tour) return;
  const cur = run.step;
  if (!tour.quick) {
    goToStep(cur + (delta > 0 ? 1 : -1));
    return;
  }
  const shown = visibleSteps(tour);
  const next = delta > 0 ? shown.find((i) => i > cur) : shown.filter((i) => i < cur).pop();
  if (next !== undefined) set({ ...state, run: { ...run, step: next, dir: delta > 0 ? 1 : -1 } });
  else if (delta > 0) {
    finish(run.tour);
    set({ ...state, run: null });
  }
}

// ---- finding the element a step points at ----

function visible(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/** The element a step points at, when it is on screen. */
export function tourTarget(step: Pick<TourStep, 'target' | 'row' | 'pick'>): HTMLElement | null {
  const el = partTarget(step);
  if (!el || !step.pick) return el;
  for (const chip of el.querySelectorAll(`[data-tour-row="${CSS.escape(step.pick)}"]`)) if (visible(chip)) return chip as HTMLElement;
  return null;
}

function partTarget(step: Pick<TourStep, 'target' | 'row'>): HTMLElement | null {
  const t = `[data-tour="${CSS.escape(step.target)}"]`;
  if (!step.row) {
    for (const el of document.querySelectorAll(t)) if (visible(el)) return el;
    // a part folded into another one (a section in the top menu's More list): that one stands in for it
    for (const el of document.querySelectorAll(`[data-tour-also~="${CSS.escape(step.target)}"]`)) if (visible(el)) return el;
    return null;
  }
  const r = `[data-tour-row="${CSS.escape(step.row)}"]`;
  // the part inside the file's row (a portal's conditions), else the file's row inside the part (a result row)
  for (const row of document.querySelectorAll(r)) {
    const inner = row.querySelector(t);
    if (visible(inner)) return inner;
  }
  for (const el of document.querySelectorAll(`${t} ${r}`)) if (visible(el)) return el;
  return null;
}

/** Event sent to a part whose row the step wants but isn't drawn (a long, virtualized list): the part scrolls to it. */
export const TOUR_REVEAL = 'hc-tour-reveal';

/** Asks the part to bring the step's row into view when the part is there but the row isn't drawn yet. */
export function revealRow(step: Pick<TourStep, 'target' | 'row'>) {
  if (!step.row) return;
  const part = document.querySelector(`[data-tour="${CSS.escape(step.target)}"]`);
  part?.dispatchEvent(new CustomEvent(TOUR_REVEAL, { detail: step.row }));
}

/** The quick look's steps whose element is on screen now (others are skipped). */
export function visibleSteps(tour: Tour = QUICK_TOUR): number[] {
  return tour.steps.map((s, i) => (tourTarget(s) ? i : -1)).filter((i) => i >= 0);
}

// ---- places and routes ----

/** What the tour needs to know about where the app is. */
export interface Here {
  pathname: string;
  search: Record<string, unknown>;
}

/** Navigation for a place, or null when a file it names isn't resolved. */
export function placeRoute(place: TourPlace, run: TourRun): { to: string; params?: Record<string, string>; search?: Record<string, unknown> } | null {
  const build = run.build ?? undefined;
  if ('file' in place && !('to' in place)) {
    const sno = run.files[place.file];
    if (sno === undefined || !build) return null;
    const search: Record<string, unknown> = {};
    if (place.tab) search.tab = place.tab;
    if (place.row) {
      search.row = place.row;
      search.tab = place.tab ?? 'fields';
    }
    return { to: '/entity/$build/$sno', params: { build, sno: String(sno) }, search };
  }
  if (!('to' in place)) return null;
  switch (place.to) {
    case '/search':
      return { to: '/search', search: { q: place.q } };
    case '/detective':
      return { to: '/detective', search: { ...place.search, ...(build ? { build } : {}) } };
    case '/graph': {
      const sno = run.files[place.file];
      if (sno === undefined) return null;
      const search: Record<string, unknown> = { sno, ...(build ? { build } : {}) };
      if (place.depth) search.depth = place.depth;
      if (place.dir) search.dir = place.dir;
      if (place.path) search.path = place.path;
      if (place.find) search.find = true;
      return { to: '/graph', search };
    }
    case '/':
      return { to: '/' };
  }
}

function entityAt(here: Here): { sno: number; tab: string | undefined; row: string | undefined } | null {
  const m = /^\/entity\/[^/]+\/(\d+)$/.exec(here.pathname);
  if (!m) return null;
  const tab = typeof here.search.tab === 'string' ? here.search.tab : undefined;
  const row = here.search.row === undefined ? undefined : String(here.search.row);
  return { sno: Number(m[1]), tab, row };
}

/** Is the app at this place already? (A file without a tab means its default tab, Summary.) */
export function atPlace(place: TourPlace, run: TourRun, here: Here): boolean {
  if ('file' in place && !('to' in place)) {
    const e = entityAt(here);
    if (!e || e.sno !== run.files[place.file]) return false;
    const want = place.row ? (place.tab ?? 'fields') : (place.tab ?? 'summary');
    const tab = e.tab ?? (e.row !== undefined ? 'fields' : 'summary');
    return tab === want && (place.row === undefined || e.row === place.row);
  }
  if (!('to' in place)) return false;
  if (here.pathname !== place.to) return false;
  switch (place.to) {
    case '/search': {
      const q = String(here.search.q ?? '').toLowerCase();
      return place.match ? q.includes(place.match.toLowerCase()) : q === place.q.toLowerCase();
    }
    case '/detective':
      return Object.entries(place.search).every(([k, v]) => String(here.search[k] ?? '') === v);
    case '/graph':
      return Number(here.search.sno) === run.files[place.file];
    case '/':
      return true;
  }
}

/** Is the app on the page a place names, whatever its tab, row or search (a step there only changes the view)? */
export function onPlacePage(place: TourPlace, run: TourRun, here: Here): boolean {
  if ('file' in place && !('to' in place)) return entityAt(here)?.sno === run.files[place.file];
  if (here.pathname !== place.to) return false;
  return place.to !== '/graph' || Number(here.search.sno) === run.files[place.file];
}

/** Has a Your turn step's route happened? (A list: any one of them.) */
export function routeDone(done: TourDone | TourDone[], run: TourRun, here: Here): boolean {
  if (Array.isArray(done)) return done.some((d) => routeDone(d, run, here));
  if ('appears' in done) return false;
  if (done.file !== undefined) {
    const e = entityAt(here);
    if (!e || e.sno !== run.files[done.file]) return false;
    if (done.tab !== undefined) return (e.tab ?? 'summary') === done.tab;
    return true;
  }
  if (done.path !== undefined && here.pathname !== done.path) return false;
  if (done.q !== undefined) return String(here.search.q ?? '').toLowerCase().includes(done.q.toLowerCase());
  return done.path !== undefined;
}

/** The element a Your turn step waits for, if it waits for one. */
export function appearsTarget(done: TourDone | TourDone[] | undefined): string | null {
  for (const d of Array.isArray(done) ? done : done ? [done] : []) if ('appears' in d) return d.appears;
  return null;
}

/** Where "Do it for me" goes for a step (`click`: click the target). */
export function doItPlace(step: TourStep): TourPlace | 'click' | null {
  if (step.doIt) return step.doIt;
  const list = Array.isArray(step.done) ? step.done : step.done ? [step.done] : [];
  const d = list.find((x) => !('appears' in x) && (x.file || x.q));
  if (!d || 'appears' in d) return null;
  if (d.file) return { file: d.file, ...(d.tab ? { tab: d.tab } : {}) };
  if (d.path === '/search' && d.q) return { to: '/search', q: d.q };
  return null;
}

/** Longest step text, title and why line (a test holds every tour to them). */
export const STEP_LIMITS = { title: 40, todo: 90, text: 300, why: 140, recapLine: 70 };
