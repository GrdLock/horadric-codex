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

/** Makes the window frame and Mica follow the chosen theme (`system` follows Windows). */
export async function setWindowTheme(mode: 'system' | 'light' | 'dark'): Promise<void> {
  if (!inTauri()) return;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().setTheme(mode === 'system' ? null : mode);
}
