// Where the main menu sits: the side drawer on the left (the default) or a row across the top (Settings →
// Appearance → Menu position). Kept in localStorage like the theme; a missing or unknown value means the left side.
// Changes apply at once to everything that reads it through useNavPosition.
import { useSyncExternalStore } from 'react';

export type NavPosition = 'left' | 'top';

export const NAV_POSITION_KEY = 'hc.navPosition';
export const DEFAULT_NAV_POSITION: NavPosition = 'left';

export const NAV_POSITION_CHOICES: { position: NavPosition; label: string }[] = [
  { position: 'left', label: 'Left side' },
  { position: 'top', label: 'Top' },
];

const listeners = new Set<() => void>();

/** The stored position, or the default when it is missing or unknown. */
export function readNavPosition(): NavPosition {
  try {
    const value = localStorage.getItem(NAV_POSITION_KEY);
    if (NAV_POSITION_CHOICES.some((c) => c.position === value)) return value as NavPosition;
  } catch {
    // Storage can be unavailable; the default applies.
  }
  return DEFAULT_NAV_POSITION;
}

export function setNavPosition(position: NavPosition) {
  try {
    localStorage.setItem(NAV_POSITION_KEY, position);
  } catch {
    // Not stored; nothing changes.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // another window of the app (or the dev tools) changing it
  const onStorage = (event: StorageEvent) => {
    if (event.key === NAV_POSITION_KEY || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useNavPosition(): NavPosition {
  return useSyncExternalStore(subscribe, readNavPosition, () => DEFAULT_NAV_POSITION);
}
