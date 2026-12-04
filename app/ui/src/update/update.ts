// The new-version check (Settings → Updates). Rust makes the one request to GitHub's release list, at most once a
// day while the check is on; the page only asks for the result and opens the release page in the user's browser.
import { invoke } from '@tauri-apps/api/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { inTauri } from '../tauri';

export interface Release {
  tag: string;
  version: string;
  name: string;
  prerelease: boolean;
  publishedAt: string | null;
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
