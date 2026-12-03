// The background field diff of one pair of builds: whether it runs, its progress, start and cancel.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { cancelCompareFields, compareJobs, onCompareEvent, startCompareFields, type FieldProgress } from '../../api';

const COMPARE_KEYS = new Set([
  'compareSummary',
  'compareChanges',
  'compareFile',
  'comparePatterns',
  'compareMarkers',
  'compareMarkerFile',
  'compareWatch',
]);

/** Refetches everything shown for a pair of builds. */
export function refreshCompare(queryClient: QueryClient, a: string, b: string, keys = COMPARE_KEYS) {
  void queryClient.invalidateQueries({
    predicate: (q) => keys.has(String(q.queryKey[0])) && q.queryKey[1] === a && q.queryKey[2] === b,
  });
}

export interface CompareJobState {
  running: boolean;
  progress: FieldProgress | null;
  error: string | null;
  start: () => void;
  cancel: () => void;
}

export function useCompareJob(a: string | undefined, b: string | undefined): CompareJobState {
  const queryClient = useQueryClient();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<FieldProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastRefresh = useRef(0);

  useEffect(() => {
    setRunning(false);
    setProgress(null);
    setError(null);
    if (!a || !b) return;
    let disposed = false;
    void compareJobs()
      .then((jobs) => {
        const job = jobs.find((j) => j.a === a && j.b === b);
        if (!disposed && job) {
          setRunning(true);
          setProgress(job.progress);
        }
      })
      .catch(() => undefined);
    let unlisten: (() => void) | undefined;
    void onCompareEvent((event) => {
      if (event.a !== a || event.b !== b) return;
      if (event.kind === 'progress') {
        setRunning(true);
        setProgress(event.progress);
        // Let the verdict counts fill in while the pass runs.
        if (Date.now() - lastRefresh.current > 4000) {
          lastRefresh.current = Date.now();
          refreshCompare(queryClient, a, b, new Set(['compareSummary']));
        }
      } else {
        setRunning(false);
        setProgress(null);
        if (event.kind === 'failed') setError(event.error);
        refreshCompare(queryClient, a, b);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [a, b, queryClient]);

  const start = useCallback(() => {
    if (!a || !b) return;
    setError(null);
    setRunning(true);
    startCompareFields(a, b).catch((e: unknown) => {
      setRunning(false);
      setError(String(e));
    });
  }, [a, b]);

  const cancel = useCallback(() => {
    if (a && b) void cancelCompareFields(a, b);
  }, [a, b]);

  return { running, progress, error, start, cancel };
}
