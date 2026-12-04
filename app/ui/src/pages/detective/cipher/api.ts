// Typed wrappers around the cipher bench commands. Outside the Tauri window the lists are empty and runs refuse.
import { invoke } from '@tauri-apps/api/core';
import { inTauri } from '../../../tauri';
import type { CipherProgress, Estimate, Recipe, RunOutcome, RunRecord, SavedRecipe, Verdict } from './model';

const NOT_IN_APP = 'This only works inside the Horadric Codex window.';

export async function cipherEstimate(buildId: string, recipe: Recipe): Promise<Estimate> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke<Estimate>('cipher_estimate', { buildId, recipe });
}

export async function cipherRun(
  buildId: string,
  recipe: Recipe,
  sentence: string,
): Promise<{ outcome: RunOutcome; record: RunRecord | null }> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke('cipher_run', { buildId, recipe, sentence });
}

export async function cipherPause(paused: boolean): Promise<void> {
  if (!inTauri()) return;
  return invoke('cipher_pause', { paused });
}

export async function cipherCancel(): Promise<void> {
  if (!inTauri()) return;
  return invoke('cipher_cancel');
}

export async function cipherRecipes(): Promise<SavedRecipe[]> {
  if (!inTauri()) return [];
  return invoke<SavedRecipe[]>('cipher_recipes');
}

export async function cipherSaveRecipe(recipe: SavedRecipe): Promise<SavedRecipe> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke<SavedRecipe>('cipher_save_recipe', { recipe });
}

export async function cipherRemoveRecipe(id: string): Promise<void> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke('cipher_remove_recipe', { id });
}

export async function cipherRuns(): Promise<RunRecord[]> {
  if (!inTauri()) return [];
  return invoke<RunRecord[]>('cipher_runs');
}

export async function cipherSetVerdict(id: string, verdict: Verdict): Promise<RunRecord> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke<RunRecord>('cipher_set_verdict', { id, verdict });
}

export async function cipherRemoveRun(id: string): Promise<void> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke('cipher_remove_run', { id });
}

export async function cipherExport(): Promise<string> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke<string>('cipher_export');
}

export async function cipherImport(text: string): Promise<{ recipes: number; runs: number }> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke('cipher_import', { text });
}

export async function onCipherProgress(handler: (p: CipherProgress) => void): Promise<() => void> {
  if (!inTauri()) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');
  return listen<CipherProgress>('cipher', (e) => handler(e.payload));
}
