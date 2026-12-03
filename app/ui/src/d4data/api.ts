// Getting and updating a d4data clone with Git for Windows: the app's only network action, run only when the user
// confirms it. Outside the Tauri window nothing here works.
import { invoke } from '@tauri-apps/api/core';
import { inTauri } from '../tauri';

export interface GitInfo {
  path: string;
  version: string;
}

export interface Commit {
  hash: string;
  date: string;
  subject: string;
}

export interface CloneStatus {
  folder: string;
  exists: boolean;
  isRepo: boolean;
  isD4data: boolean;
  madeByApp: boolean;
  remote: string | null;
  head: Commit | null;
  version: string | null;
  localEdits: number | null;
  jsonFolder: string | null;
}

export interface CloneTarget {
  folder: string;
  freeBytes: number | null;
  neededBytes: number;
}

export interface GitProgress {
  phase: string;
  percent: number | null;
  done: number | null;
  total: number | null;
  received: string | null;
  rate: string | null;
}

export interface Outcome {
  status: CloneStatus;
  upToDate: boolean;
  before: string | null;
}

export type JobKind = 'clone' | 'update';

export type D4dataEvent =
  | { type: 'progress'; kind: JobKind; folder: string; progress: GitProgress }
  | { type: 'done'; kind: JobKind; folder: string; outcome: Outcome }
  | { type: 'failed'; kind: JobKind; folder: string; message: string; cancelled: boolean };

export interface JobState {
  kind: JobKind;
  folder: string;
  progress: GitProgress | null;
}

/** The repository the app clones; shown in the confirmation. */
export const D4DATA_REPO = 'github.com/DiabloTools/d4data';

const NOT_IN_APP = 'This works in the Horadric Codex desktop app only.';

function requireTauri() {
  if (!inTauri()) throw new Error(NOT_IN_APP);
}

export async function d4dataGit(): Promise<GitInfo | null> {
  if (!inTauri()) return null;
  return invoke<GitInfo | null>('d4data_git');
}

export async function d4dataStatus(folder: string): Promise<CloneStatus> {
  requireTauri();
  return invoke<CloneStatus>('d4data_status', { folder });
}

export async function d4dataClones(): Promise<CloneStatus[]> {
  if (!inTauri()) return [];
  return invoke<CloneStatus[]>('d4data_clones');
}

export async function d4dataTarget(folder: string): Promise<CloneTarget> {
  requireTauri();
  return invoke<CloneTarget>('d4data_target', { folder });
}

export async function d4dataJob(): Promise<JobState | null> {
  if (!inTauri()) return null;
  return invoke<JobState | null>('d4data_job');
}

/** Starts the clone; returns the folder it goes into. */
export async function d4dataClone(folder: string): Promise<string> {
  requireTauri();
  return invoke<string>('d4data_clone', { folder });
}

export async function d4dataUpdate(folder: string): Promise<void> {
  requireTauri();
  await invoke('d4data_update', { folder });
}

export async function d4dataCancel(): Promise<void> {
  requireTauri();
  await invoke('d4data_cancel');
}

export async function onD4dataEvent(handler: (event: D4dataEvent) => void): Promise<() => void> {
  if (!inTauri()) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');
  return listen<D4dataEvent>('d4data', (e) => handler(e.payload));
}

/** Is a build's export folder inside a clone's folder? */
export function insideClone(root: string, cloneFolder: string): boolean {
  const norm = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  const r = norm(root);
  const c = norm(cloneFolder);
  return r === c || r.startsWith(`${c}\\`);
}

/** "Receiving objects 45% · 1.20 GiB · 10.00 MiB/s". */
export function progressText(p: GitProgress): string {
  const parts = [p.percent !== null ? `${p.phase} ${Math.round(p.percent)}%` : p.phase];
  if (p.received) parts.push(p.received);
  if (p.rate) parts.push(p.rate);
  return parts.join(' · ');
}
