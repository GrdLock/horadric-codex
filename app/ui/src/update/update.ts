// Updates (Settings → Updates). Rust makes the one request to GitHub's release list, at most once a day while the
// check is on. When the user clicks to install, Rust downloads the installer and its signature, checks the signature
// and runs the installer; a portable copy or a release without a signed installer opens the release page instead.
import { invoke } from '@tauri-apps/api/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { inTauri } from '../tauri';

export interface Release {
  tag: string;
  version: string;
  name: string;
  prerelease: boolean;
  publishedAt: string | null;
  installer?: { name: string; size: number } | null;
  signature?: { name: string; size: number } | null;
}

export interface UpdateStatus {
  enabled: boolean;
  current: string;
  latest: Release | null;
  /** `latest` is newer than the running version. */
  newer: boolean;
  /** Seconds since 1970 of the last successful check. */
  checkedAt: number | null;
  error: string | null;
  /** The newer version can be downloaded and installed from the app. */
  installable: boolean;
  /** This copy is the portable zip, which can't update itself. */
  portable: boolean;
}

export interface DownloadProgress {
  received: number;
  total: number;
}

/** Downloads the newer version's installer and checks its signature; resolves with the installer's path. */
export function downloadUpdate(): Promise<string> {
  return invoke<string>('update_download');
}

export function cancelUpdateDownload(): Promise<void> {
  return invoke('update_cancel_download');
}

/** Stops running jobs, starts the downloaded installer and closes the app; the installer starts it again. */
export function installUpdate(): Promise<void> {
  return invoke('update_install');
}

export async function onDownloadProgress(handler: (p: DownloadProgress) => void): Promise<() => void> {
  if (!inTauri()) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');
  return listen<DownloadProgress>('update-download', (e) => handler(e.payload));
}

type Listener = () => void;
const openListeners = new Set<Listener>();

/** Opens the update dialog (mounted once in the Shell). */
export function openUpdateDialog() {
  openListeners.forEach((l) => l());
}

export function onOpenUpdateDialog(listener: Listener): () => void {
  openListeners.add(listener);
  return () => openListeners.delete(listener);
}

export const UPDATE_KEY = ['update-status'] as const;

/** The status; checks GitHub when the check is on and a day has passed, or always with `force`. */
export function checkForUpdate(force: boolean): Promise<UpdateStatus> {
  return invoke<UpdateStatus>('update_check', { force });
}

export function setUpdateCheck(enabled: boolean): Promise<UpdateStatus> {
  return invoke<UpdateStatus>('update_set_enabled', { enabled });
}

/** Opens the release's GitHub page in the user's own browser. */
export function openRelease(tag: string): Promise<void> {
  return invoke('update_open_release', { tag });
}

/** The status, checked once per app start (Rust skips the request unless a day has passed). */
export function useUpdateStatus() {
  return useQuery({
    queryKey: UPDATE_KEY,
    queryFn: () => checkForUpdate(false),
    enabled: inTauri(),
    staleTime: Infinity,
    retry: false,
  });
}

/** Stores a fresh status where the nav entry and Settings read it. */
export function useSetUpdateStatus() {
  const client = useQueryClient();
  return (s: UpdateStatus) => client.setQueryData(UPDATE_KEY, s);
}
