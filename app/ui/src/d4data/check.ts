// The daily d4data new-commit check (Settings → Updates). Rust asks DiabloTools/d4data for its latest commit with
// `git ls-remote` (nothing is downloaded), at most once a day while the check is on and only while the app has made a
// d4data copy, and compares it with those copies. It never updates one: Home offers Update, which asks first.
import { invoke } from '@tauri-apps/api/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { inTauri } from '../tauri';
import type { CloneStatus } from './api';

export interface D4dataCheck {
  enabled: boolean;
  /** Seconds since 1970 of the last successful check (an update counts). */
  checkedAt: number | null;
  /** The latest d4data commit then, short hash. */
  latest: string | null;
  /** d4data copies the app made. */
  clones: number;
  /** Those that aren't on the latest commit. */
  behind: CloneStatus[];
  /** The remote was asked in this call. */
  fresh: boolean;
  error: string | null;
}

export const D4DATA_CHECK_KEY = ['d4dataCheck'] as const;

/** The check's answer; asks the remote when the check is on and a day has passed, or always with `force`. */
export function checkD4data(force: boolean): Promise<D4dataCheck> {
  return invoke<D4dataCheck>('d4data_check', { force });
}

export function setD4dataCheck(enabled: boolean): Promise<void> {
  return invoke('d4data_check_set_enabled', { enabled });
}

/** The answer, asked once per app start (Rust skips the request unless a day has passed). */
export function useD4dataCheck() {
  return useQuery({
    queryKey: D4DATA_CHECK_KEY,
    queryFn: () => checkD4data(false),
    enabled: inTauri(),
    staleTime: Infinity,
    retry: false,
  });
}

/** Stores a fresh answer where Home, the Shell and Settings read it. */
export function useSetD4dataCheck() {
  const client = useQueryClient();
  return (c: D4dataCheck) => client.setQueryData(D4DATA_CHECK_KEY, c);
}

/** "d4data 3.3.0.1 in D:\x" for a copy. */
export function copyName(c: CloneStatus): string {
  return `d4data${c.version ? ` ${c.version}` : ''} in ${c.folder}`;
}
