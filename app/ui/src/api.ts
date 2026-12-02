// Typed wrappers around the Rust commands. Outside the Tauri window (Vite preview, tests) the read-only
// calls return empty results and the rest throw, so pages render their empty states.
import { invoke } from '@tauri-apps/api/core';
import { inTauri } from './tauri';

export type IndexPhase = 'scanning' | 'parsing' | 'finalizing' | 'done' | 'cancelled';

export interface IndexProgress {
  phase: IndexPhase;
  step: string | null;
  filesTotal: number;
  filesDone: number;
  filesParsed: number;
  filesUnchanged: number;
  filesRemoved: number;
  bytesTotal: number;
  bytesDone: number;
  errors: number;
  elapsedMs: number;
}

export interface IndexSummary {
  state: 'ready' | 'cancelled';
  wipedOldSchema: boolean;
  files: number;
  filesParsed: number;
  filesUnchanged: number;
  filesRemoved: number;
  errors: number;
  elapsedMs: number;
}

export type BuildState = 'indexing' | 'ready' | 'cancelled' | 'outdated';

export interface BuildInfo {
  id: string;
  label: string;
  folder: string;
  root: string;
  version: string | null;
  state: BuildState;
  files: number;
  bytes: number;
  indexBytes: number;
  indexedAt: number | null;
  indexMs: number | null;
  partial: boolean;
  encrypted: number;
}

export interface BuildRow extends BuildInfo {
  running: boolean;
  progress: IndexProgress | null;
}

export interface BuildLayout {
  root: string;
  version: string | null;
  sections: string[];
  groupFolders: number;
  helpers: string[];
}

export interface FolderInfo {
  layout: BuildLayout;
  suggestedLabel: string;
  existing: BuildInfo | null;
}

export type IndexEvent =
  | { kind: 'progress'; buildId: string; progress: IndexProgress }
  | { kind: 'finished'; buildId: string; summary: IndexSummary }
  | { kind: 'failed'; buildId: string; error: string };

export interface LogEntry {
  at: number;
  level: string;
  message: string;
}

export interface FileBrief {
  id: number;
  sno: number;
  group: string;
  name: string;
  display: string | null;
}

export type HitKind =
  | 'sno'
  | 'name'
  | 'nameContains'
  | 'display'
  | 'text'
  | 'gbid'
  | 'labelHash'
  | 'handle'
  | 'number'
  | 'float';

export interface Hit {
  kind: HitKind;
  file: FileBrief;
  detail: string | null;
  entity: FileBrief | null;
}

export interface SearchResults {
  query: string;
  hits: Hit[];
  truncated: HitKind[];
  elapsedMs: number;
}

const NOT_IN_APP = 'This works in the Horadric Codex desktop app only.';

function requireTauri() {
  if (!inTauri()) throw new Error(NOT_IN_APP);
}

export async function listBuilds(): Promise<BuildRow[]> {
  if (!inTauri()) return [];
  return invoke<BuildRow[]>('list_builds');
}

/** Opens the folder picker. Returns null when cancelled. */
export async function pickFolder(): Promise<string | null> {
  requireTauri();
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ directory: true, multiple: false, title: 'Choose a d4data json folder' });
  return typeof picked === 'string' ? picked : null;
}

export async function inspectFolder(path: string): Promise<FolderInfo> {
  requireTauri();
  return invoke<FolderInfo>('inspect_folder', { path });
}

export async function startIndex(folder: string, label: string, floats: boolean): Promise<string> {
  requireTauri();
  return invoke<string>('start_index', { folder, label, floats });
}

export async function reindexBuild(buildId: string): Promise<string> {
  requireTauri();
  return invoke<string>('reindex_build', { buildId });
}

export async function cancelIndex(buildId: string): Promise<void> {
  requireTauri();
  await invoke('cancel_index', { buildId });
}

export async function removeBuild(buildId: string): Promise<void> {
  requireTauri();
  await invoke('remove_build', { buildId });
}

export async function buildLog(buildId: string, limit = 200): Promise<LogEntry[]> {
  if (!inTauri()) return [];
  return invoke<LogEntry[]>('build_log', { buildId, limit });
}

export async function search(buildId: string, query: string, limit = 200): Promise<SearchResults> {
  requireTauri();
  return invoke<SearchResults>('search', { buildId, query, limit });
}

/** Subscribes to indexing progress for every build. Returns an unsubscribe function. */
export async function onIndexEvent(handler: (event: IndexEvent) => void): Promise<() => void> {
  if (!inTauri()) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');
  return listen<IndexEvent>('index-event', (e) => handler(e.payload));
}
