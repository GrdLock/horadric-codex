// Shared state for indexed builds: the list (refreshed on index events), live progress, and the build
// currently selected in the top bar.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  listBuilds,
  onIndexEvent,
  warmBuild,
  onSnapshotEvent,
  type BuildRow,
  type IndexEvent,
  type IndexProgress,
  type SnapshotEvent,
  type SnapshotProgress,
} from './api';

const SELECTED_KEY = 'hc.build';

/** Queries that don't read build data, so an index run or a removed build leaves them alone. */
const NOT_BUILD_DATA = new Set(['notebooks', 'notebook', 'notebookImage', 'builds']);

/**
 * After an index run (finished or failed) or a removed build: everything read from builds is fetched again when shown,
 * since most query keys hold only the build id, not when it was indexed. A removed build's cached answers are dropped
 * so a new build that gets the same id starts clean.
 */
export function refreshBuildData(queryClient: QueryClient, removedId?: string) {
  if (removedId) queryClient.removeQueries({ predicate: (q) => q.queryKey.includes(removedId) });
  void queryClient.invalidateQueries({ predicate: (q) => !NOT_BUILD_DATA.has(String(q.queryKey[0])) });
}

interface BuildsState {
  builds: BuildRow[];
  loading: boolean;
  /** Live progress by build id (from events; falls back to the snapshot in the list). */
  progress: Record<string, IndexProgress>;
  /** The last finished/failed event per build, for one-off notices. */
  lastEvent: Record<string, IndexEvent>;
  /** Live snapshot progress by build id. */
  snapProgress: Record<string, SnapshotProgress>;
  lastSnapEvent: Record<string, SnapshotEvent>;
  selected: BuildRow | null;
  select: (id: string) => void;
  refresh: () => void;
}

const BuildsContext = createContext<BuildsState | null>(null);

/** How often the list is re-read while an index runs for a build it doesn't show. */
const MISSING_REFRESH_MS = 2000;

/** A build can be searched once one index run has finished (an update keeps the previous index usable). */
export function isSearchable(build: BuildRow): boolean {
  return build.indexedAt !== null && build.state !== 'outdated';
}

function readSelected(): string | null {
  try {
    return localStorage.getItem(SELECTED_KEY);
  } catch {
    return null;
  }
}

export function BuildsProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['builds'], queryFn: listBuilds });
  const [progress, setProgress] = useState<Record<string, IndexProgress>>({});
  const [lastEvent, setLastEvent] = useState<Record<string, IndexEvent>>({});
  const [snapProgress, setSnapProgress] = useState<Record<string, SnapshotProgress>>({});
  const [lastSnapEvent, setLastSnapEvent] = useState<Record<string, SnapshotEvent>>({});
  const [selectedId, setSelectedId] = useState<string | null>(readSelected);

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['builds'] });
  }, [queryClient]);

  // Ids in the list as last read, and when the list was last re-read for a build missing from it.
  const listedIds = useRef<Set<string>>(new Set());
  const lastMissingRefresh = useRef(0);
  useEffect(() => {
    listedIds.current = new Set((data ?? []).map((b) => b.id));
  }, [data]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void onIndexEvent((event) => {
      if (event.kind === 'progress') {
        setProgress((prev) => ({ ...prev, [event.buildId]: event.progress }));
        // A build being indexed that the list doesn't show (a new build, or one whose outdated index was just
        // deleted to start fresh): read the list again, at most every 2 s, until it's there.
        const now = Date.now();
        if (!listedIds.current.has(event.buildId) && now - lastMissingRefresh.current > MISSING_REFRESH_MS) {
          lastMissingRefresh.current = now;
          refresh();
        }
      } else {
        setProgress((prev) => {
          const next = { ...prev };
          delete next[event.buildId];
          return next;
        });
        setLastEvent((prev) => ({ ...prev, [event.buildId]: event }));
        refreshBuildData(queryClient);
        refresh();
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    let unlistenSnap: (() => void) | undefined;
    void onSnapshotEvent((event) => {
      if (event.kind === 'progress') {
        setSnapProgress((prev) => ({ ...prev, [event.buildId]: event.progress }));
      } else {
        setSnapProgress((prev) => {
          const next = { ...prev };
          delete next[event.buildId];
          return next;
        });
        setLastSnapEvent((prev) => ({ ...prev, [event.buildId]: event }));
        refresh();
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlistenSnap = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
      unlistenSnap?.();
    };
  }, [queryClient, refresh]);

  const builds = useMemo(() => data ?? [], [data]);
  const selected = useMemo(() => {
    const usable = builds.filter(isSearchable);
    return usable.find((b) => b.id === selectedId) ?? usable[0] ?? null;
  }, [builds, selectedId]);

  // the picked build's name links are built in the background, so its first graph opens without that wait
  const selectedKey = selected ? `${selected.id}|${selected.indexedAt}` : null;
  useEffect(() => {
    if (!selectedKey) return;
    void warmBuild(selectedKey.split('|')[0]).catch(() => undefined);
  }, [selectedKey]);

  const select = useCallback((id: string) => {
    setSelectedId(id);
    try {
      localStorage.setItem(SELECTED_KEY, id);
    } catch {
      // Storage can be unavailable; the choice then lasts for this session only.
    }
  }, []);

  const value = useMemo<BuildsState>(
    () => ({
      builds,
      loading: isLoading,
      progress,
      lastEvent,
      snapProgress,
      lastSnapEvent,
      selected,
      select,
      refresh,
    }),
    [builds, isLoading, progress, lastEvent, snapProgress, lastSnapEvent, selected, select, refresh],
  );
  return <BuildsContext.Provider value={value}>{children}</BuildsContext.Provider>;
}

export function useBuilds(): BuildsState {
  const ctx = useContext(BuildsContext);
  if (!ctx) throw new Error('useBuilds must be used inside BuildsProvider');
  return ctx;
}

/** A build's label, or its id when it isn't in the list (any more). */
export function useBuildLabel(id: string): string {
  return useBuilds().builds.find((b) => b.id === id)?.label ?? id;
}

/** Live progress of a build's snapshot job, or null when none runs. */
export function useSnapshotProgress(build: BuildRow): SnapshotProgress | null {
  const { snapProgress } = useBuilds();
  return snapProgress[build.id] ?? (build.snapshotRunning ? build.snapshotProgress : null);
}

/** Live progress for a build: from events if any, else the snapshot in the list. */
export function useBuildProgress(build: BuildRow): IndexProgress | null {
  const { progress } = useBuilds();
  return progress[build.id] ?? (build.running ? build.progress : null);
}
