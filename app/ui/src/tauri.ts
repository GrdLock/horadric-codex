// Thin bridge to the Rust side. Everything here also works in a plain browser
// (Vite preview, tests): Tauri-only calls are skipped there.
import { invoke, isTauri } from '@tauri-apps/api/core';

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

/** Shows the window, which starts hidden so the splash is the first thing on screen. */
export async function showWindow(): Promise<void> {
  if (!inTauri()) return;
  await invoke('show_window');
}
