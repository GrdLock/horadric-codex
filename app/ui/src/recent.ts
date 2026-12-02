// Recently opened and pinned entities, kept in this window's local storage (notebooks in a later
// milestone move pins into the app data folder).
import { useSyncExternalStore } from 'react';

export interface EntityRef {
  build: string;
  sno: number;
  group: string | null;
  name: string | null;
  display: string | null;
}

const RECENT_KEY = 'hc.recent';
const PINNED_KEY = 'hc.pinned';
const RECENT_MAX = 30;

const listeners = new Set<() => void>();
/** Parsed lists keyed by storage key, reused while the stored text is unchanged (stable snapshots). */
const cache = new Map<string, { raw: string | null; list: EntityRef[] }>();
const EMPTY: EntityRef[] = [];

function storedText(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function read(key: string): EntityRef[] {
  const raw = storedText(key);
  const cached = cache.get(key);
  if (cached && cached.raw === raw) return cached.list;
  let list: EntityRef[] = EMPTY;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      list = parsed.filter(
        (e): e is EntityRef =>
          typeof e === 'object' && e !== null && typeof e.build === 'string' && typeof e.sno === 'number',
      );
    }
  } catch {
    // Corrupt storage: start empty.
  }
  cache.set(key, { raw, list });
  return list;
}

function write(key: string, list: EntityRef[]) {
  const raw = JSON.stringify(list);
  try {
    localStorage.setItem(key, raw);
    cache.set(key, { raw, list });
  } catch {
    // Storage is unavailable: keep the list for this session only.
    cache.set(key, { raw: storedText(key), list });
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another window of the app changed the lists.
  const onStorage = (event: StorageEvent) => {
    if (event.key === RECENT_KEY || event.key === PINNED_KEY || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

const same = (a: EntityRef, b: { build: string; sno: number }) => a.build === b.build && a.sno === b.sno;

export function addRecent(entry: EntityRef) {
  const list = read(RECENT_KEY);
  if (list[0] && same(list[0], entry) && list[0].display === entry.display) return;
  write(RECENT_KEY, [entry, ...list.filter((e) => !same(e, entry))].slice(0, RECENT_MAX));
}

export function clearRecent() {
  write(RECENT_KEY, []);
}

/** Pins or unpins an entity. Returns true when it is now pinned. */
export function togglePin(entry: EntityRef): boolean {
  const list = read(PINNED_KEY);
  if (list.some((e) => same(e, entry))) {
    write(
      PINNED_KEY,
      list.filter((e) => !same(e, entry)),
    );
    return false;
  }
  write(PINNED_KEY, [entry, ...list]);
  return true;
}

export function useRecent(): EntityRef[] {
  return useSyncExternalStore(subscribe, () => read(RECENT_KEY));
}

export function usePinned(): EntityRef[] {
  return useSyncExternalStore(subscribe, () => read(PINNED_KEY));
}

export function useIsPinned(build: string, sno: number): boolean {
  return usePinned().some((e) => same(e, { build, sno }));
}
