// The app's activity log on the page side: the lines the Rust side reports (indexing steps, compare
// passes, big file reads, graph walks), kept in one small store that any component can read.
import { useSyncExternalStore } from 'react';
import { activityLog, onActivity, type ActivityLine } from './api';

const KEEP = 300;

let lines: ActivityLine[] = [];
let lastSeq = 0;
let started = false;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

/** Adds lines in sequence order, skipping any already seen (the backlog and the live events overlap). */
export function addActivity(batch: ActivityLine[]) {
  const fresh = batch.filter((l) => l.seq > lastSeq).sort((x, y) => x.seq - y.seq);
  if (fresh.length === 0) return;
  lastSeq = fresh[fresh.length - 1].seq;
  lines = [...lines, ...fresh].slice(-KEEP);
  notify();
}

/** Starts listening once: live events first, then the backlog, so nothing falls in between. */
export function startActivity() {
  if (started) return;
  started = true;
  void onActivity(addActivity).then(() => activityLog().then(addActivity).catch(() => undefined));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot() {
  return lines;
}

export function useActivity(): ActivityLine[] {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** For tests: forget every line. */
export function resetActivity() {
  lines = [];
  lastSeq = 0;
  notify();
}
