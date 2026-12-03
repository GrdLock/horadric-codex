// Building d4data-format JSON from the user's own install. Read-only on the install; encrypted files are skipped, never
// decrypted; the output goes only into a new or empty folder. Outside the Tauri window nothing here works.
import { invoke } from '@tauri-apps/api/core';
import { inTauri } from '../tauri';
import type { CloneTarget } from '../d4data/api';
import type { InstallInfo } from '../map/api';

export type { CloneTarget, InstallInfo };

export interface Progress {
  phase: string;
  done: number;
  total: number;
}

export interface Summary {
  out: string;
  version: string;
  definitionsVersion: string | null;
  files: number;
  parseErrors: number;
  encrypted: number;
  unavailable: number;
  packs: number;
  warnings: string[];
  seconds: number;
}

export interface Check {
  installVersion: string | null;
  installError: string | null;
  defsFolder: string | null;
  defsVersion: string | null;
  defsError: string | null;
  gameRunning: boolean;
}

export type FromGameEvent =
  | { type: 'progress'; folder: string; progress: Progress }
  | { type: 'done'; folder: string; summary: Summary }
  | { type: 'failed'; folder: string; message: string; cancelled: boolean };

export interface JobState {
  folder: string;
  progress: Progress | null;
}

const NOT_IN_APP = 'This works in the Horadric Codex desktop app only.';

function requireTauri() {
  if (!inTauri()) throw new Error(NOT_IN_APP);
}

/** The disclaimer version the user accepted, if any. */
export async function fromgameDisclaimer(): Promise<number | null> {
  if (!inTauri()) return null;
  return invoke<number | null>('fromgame_disclaimer');
}

export async function fromgameAccept(version: number): Promise<void> {
  requireTauri();
  await invoke('fromgame_accept', { version });
}

/** Opens Blizzard's EULA in the user's own browser. */
export async function fromgameOpenEula(): Promise<void> {
  requireTauri();
  await invoke('fromgame_open_eula');
}

export async function fromgameInstalls(): Promise<InstallInfo[]> {
  if (!inTauri()) return [];
  return invoke<InstallInfo[]>('fromgame_installs');
}

export async function fromgameDefsCandidates(): Promise<string[]> {
  if (!inTauri()) return [];
  return invoke<string[]>('fromgame_defs_candidates');
}

export async function fromgameCheck(install: string, defs: string): Promise<Check> {
  requireTauri();
  return invoke<Check>('fromgame_check', { install, defs });
}

export async function fromgameTarget(folder: string, install: string): Promise<CloneTarget> {
  requireTauri();
  return invoke<CloneTarget>('fromgame_target', { folder, install });
}

export async function fromgameJob(): Promise<JobState | null> {
  if (!inTauri()) return null;
  return invoke<JobState | null>('fromgame_job');
}

/** Starts the run; returns the output folder. */
export async function fromgameStart(args: {
  install: string;
  defs: string;
  folder: string;
  disclaimer: number;
}): Promise<string> {
  requireTauri();
  return invoke<string>('fromgame_start', args);
}

export async function fromgameCancel(): Promise<void> {
  requireTauri();
  await invoke('fromgame_cancel');
}

export async function onFromGameEvent(handler: (event: FromGameEvent) => void): Promise<() => void> {
  if (!inTauri()) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');
  return listen<FromGameEvent>('fromgame', (e) => handler(e.payload));
}

/** "Files 12,345 of 880,000". */
export function progressText(p: Progress): string {
  if (p.total <= 0) return p.phase;
  return `${p.phase}: ${p.done.toLocaleString('en-US')} of ${p.total.toLocaleString('en-US')}`;
}

/** The JSON folder inside an output folder (what "Add build" takes). */
export function jsonFolderOf(out: string): string {
  return `${out.replace(/[\\/]+$/, '')}\\json`;
}
