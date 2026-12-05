// The guided tour: a few steps over the app's frame (build switcher, search box, sections, help), each pointing at one
// part of the screen. A module-level store, so the Start here card can start it and the Shell shows it. It never
// starts on its own; Esc, the × button, End tour or a click outside the card end it.
import { useSyncExternalStore } from 'react';

export interface TourStep {
  /** The `data-tour` value of the element the step points at. */
  target: string;
  title: string;
  text: string;
}

export const TOUR_STEPS: TourStep[] = [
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
];

interface State {
  /** The step on show, or null when the tour isn't running. */
  step: number | null;
}

let state: State = { step: null };
const listeners = new Set<() => void>();

function set(next: State) {
  state = next;
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useTour(): State {
  return useSyncExternalStore(subscribe, () => state);
}

/** Starts at the first step whose element is on screen (none on screen: nothing happens). */
export function startTour() {
  const first = visibleSteps()[0];
  if (first !== undefined) set({ step: first });
}

export function endTour() {
  set({ step: null });
}

/** Moves to the next (`delta` > 0) or previous step on screen; past the last one the tour ends. */
export function moveTour(delta: number) {
  const cur = state.step;
  if (cur === null) return;
  const shown = visibleSteps();
  const next = delta > 0 ? shown.find((i) => i > cur) : shown.filter((i) => i < cur).pop();
  if (next !== undefined) set({ step: next });
  else if (delta > 0) set({ step: null });
}

/** The element a step points at, when it is on screen. */
export function tourTarget(step: TourStep): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(`[data-tour="${CSS.escape(step.target)}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? el : null;
}

/** The steps whose element is on screen now (others are skipped). */
export function visibleSteps(): number[] {
  return TOUR_STEPS.map((s, i) => (tourTarget(s) ? i : -1)).filter((i) => i >= 0);
}
