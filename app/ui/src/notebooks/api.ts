// Typed wrappers around the notebook commands. Notebooks live in the app data folder (`notebooks/<id>.json`, images
// in `notebooks/<id>/`); outside the Tauri window there are none and changes are refused.
import { invoke } from '@tauri-apps/api/core';
import { inTauri } from '../tauri';
import { readNotebook, type Notebook, type NotebookInfo } from './model';

const NOT_IN_APP = 'Notebooks work in the Horadric Codex desktop app only.';

function requireTauri() {
  if (!inTauri()) throw new Error(NOT_IN_APP);
}

/** Notebooks are kept by the desktop app, so outside its window there are none. */
export function notebooksAvailable(): boolean {
  return inTauri();
}

export async function notebookList(): Promise<NotebookInfo[]> {
  if (!inTauri()) return [];
  return invoke<NotebookInfo[]>('notebook_list');
}

export async function notebookLoad(id: string): Promise<Notebook | null> {
  if (!inTauri()) return null;
  return readNotebook(await invoke<unknown>('notebook_load', { id }));
}

export async function notebookSave(notebook: Notebook): Promise<void> {
  requireTauri();
  await invoke('notebook_save', { id: notebook.id, notebook });
}

export async function notebookDelete(id: string): Promise<void> {
  requireTauri();
  await invoke('notebook_delete', { id });
}

/** Stores a PNG for a notebook and returns its image name (`img-<n>.png`). */
export async function notebookImageAdd(id: string, png: Uint8Array): Promise<string> {
  requireTauri();
  return invoke<string>('notebook_image_add', png, { headers: { 'x-notebook-id': id } });
}

export async function notebookImage(id: string, name: string): Promise<Uint8Array<ArrayBuffer>> {
  requireTauri();
  return new Uint8Array(await invoke<ArrayBuffer>('notebook_image', { id, name }));
}

export interface Exported {
  path: string;
  imagesDir: string | null;
  images: number;
  /** Pictures the notebook names that are no longer on disk. */
  missing: string[];
}

/** Asks where to save the notebook's Markdown and writes it there with its images. Null when cancelled. */
export async function notebookExport(id: string, markdown: string, fileName: string): Promise<Exported | null> {
  requireTauri();
  return invoke<Exported | null>('notebook_export', { id, markdown, fileName });
}

/** A file's conditions or quest flow written out as plain text, or null when it has none. */
export async function entityLogicText(buildId: string, sno: number): Promise<string | null> {
  if (!inTauri()) return null;
  return invoke<string | null>('entity_logic_text', { buildId, sno });
}
