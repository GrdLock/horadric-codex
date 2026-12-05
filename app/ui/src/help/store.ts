// Which help topic belongs to the screen on show, and whether the panel is open. A module-level store (no provider),
// so pages and tests need no setup: every mounted HelpButton registers its topic, the newest wins, and F1 opens it.
import { useSyncExternalStore } from 'react';

export interface HelpRef {
  key: string;
  /** File pages: the kind of file (quest, condition, world, markerset), for topics that differ by kind. */
  kind?: string;
}

interface State {
  open: boolean;
  topic: HelpRef | null;
  /** Bumped when "Try this" should highlight again. */
  seq: number;
}

let state: State = { open: false, topic: null, seq: 0 };
const registered: { id: number; ref: HelpRef }[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useHelpState(): State {
  return useSyncExternalStore(subscribe, () => state);
}

/** The topic of the newest mounted button (what F1 opens). */
export function currentHelp(): HelpRef | null {
  return registered.length ? registered[registered.length - 1].ref : null;
}

/** Registers a button's topic; returns the unregister function. An open panel follows the new topic. */
export function registerHelp(ref: HelpRef): () => void {
  const id = nextId++;
  registered.push({ id, ref });
  if (state.open) set({ topic: ref });
  return () => {
    const i = registered.findIndex((r) => r.id === id);
    if (i >= 0) registered.splice(i, 1);
    if (state.open) {
      const cur = currentHelp();
      if (cur) set({ topic: cur });
    }
  };
}

export const HELP_OPENED_KEY = 'hc.helpOpened';
export const HELP_TAB_KEY = 'hc.helpTab';

export type HelpTab = 'basics' | 'technical';

/** The tab last picked in the help panel (kept, so dataminers stay on Technical). */
export function helpTab(): HelpTab {
  try {
    return localStorage.getItem(HELP_TAB_KEY) === 'technical' ? 'technical' : 'basics';
  } catch {
    return 'basics';
  }
}

export function setHelpTab(tab: HelpTab) {
  try {
    localStorage.setItem(HELP_TAB_KEY, tab);
  } catch {
    /* storage off */
  }
  set({ seq: state.seq + 1 });
}

export function openHelp(ref?: HelpRef | null) {
  const topic = ref ?? currentHelp();
  if (!topic) return;
  try {
    localStorage.setItem(HELP_OPENED_KEY, '1');
  } catch {
    /* storage off */
  }
  set({ open: true, topic });
}

export function closeHelp() {
  set({ open: false });
}

export function toggleHelp() {
  if (state.open) closeHelp();
  else openHelp();
}

/** Whether the "?" button should pulse: until help has been opened once. */
export function helpPulseWanted(): boolean {
  try {
    return localStorage.getItem(HELP_OPENED_KEY) !== '1';
  } catch {
    return false;
  }
}

/** Test helper. */
export function resetHelpForTests() {
  registered.length = 0;
  state = { open: false, topic: null, seq: 0 };
  for (const l of listeners) l();
}
