// Thin bridge to the Rust side. Everything here also works in a plain browser
// (Vite preview, tests): Tauri-only calls are skipped there.
import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

export function inTauri(): boolean {
  try {
    return isTauri();
  } catch {
    return false;
  }
}

export interface AppInfo {
  appVersion: string;
  coreVersion: string;
  appDataDir: string | null;
}

export async function getAppInfo(): Promise<AppInfo | null> {
  if (!inTauri()) return null;
  return invoke<AppInfo>('app_info');
}

/** Opens the community Discord invite in the user's browser. */
export function openCommunity(): Promise<void> {
  return invoke('open_community');
}

/** Makes the window frame and Mica follow the chosen theme (`system` follows Windows; `grimoire` is dark with its own
 *  title bar colours). */
export async function setWindowTheme(mode: 'system' | 'light' | 'dark' | 'grimoire'): Promise<void> {
  if (!inTauri()) return;
  await invoke('set_window_theme', { mode });
}

/** Runs a window call; a window that can't be reached (outside Tauri, tests) gives a rejected promise, never a throw. */
function onWindow<T>(call: (w: ReturnType<typeof getCurrentWindow>) => Promise<T>): Promise<T> {
  try {
    return call(getCurrentWindow());
  } catch (e) {
    return Promise.reject(e);
  }
}

/** The window's own controls, for the app's title bar (the native one is turned off). */
export const appWindow = {
  minimize: () => onWindow((w) => w.minimize()),
  toggleMaximize: () => onWindow((w) => w.toggleMaximize()),
  /** Asks to close; the Rust side may hold it (QuitGuard asks first while jobs run). */
  close: () => onWindow((w) => w.close()),
  isMaximized: () => onWindow((w) => w.isMaximized()),
  /** Calls back whenever the window is resized (maximize and restore included); resolves to an unlisten function
   *  (a no-op one when the window can't be reached). */
  onResized: (callback: () => void): Promise<() => void> =>
    onWindow((w) => w.onResized(callback)).catch(() => () => undefined),
};

/** Shows the window, which starts hidden so the splash is the first thing on screen. */
export async function showWindow(): Promise<void> {
  if (!inTauri()) return;
  await invoke('show_window');
}
