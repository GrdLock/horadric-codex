// Building notebook blocks from what the views show. Pure functions, so the views stay small and these can be
// tested on their own.
import type { DiffRow, LabelChange } from '../api';
import { MAX_DIFF_ROWS, type DiffLine, type NewBlock } from './model';

export interface FileFacts {
  build: string;
  buildLabel: string;
  sno: number;
  group: string | null;
  name: string | null;
  display: string | null;
}

export function fileBlock(f: FileFacts, note = ''): NewBlock {
  return { type: 'file', ...f, note, source: { build: f.build, buildLabel: f.buildLabel, sno: f.sno } };
}

/** A diff block from field rows: the first `MAX_DIFF_ROWS`, plus how many were left out. */
export function fieldDiffBlock(title: string, rows: DiffRow[], leftOut = 0): NewBlock {
  const kept: DiffLine[] = rows.slice(0, MAX_DIFF_ROWS).map((r) => ({ kind: r.kind, path: r.path, old: r.old, new: r.new }));
  return { type: 'diff', title, rows: kept, more: Math.max(0, rows.length - kept.length) + Math.max(0, leftOut) };
}

/** A diff block from StringList label changes (a new label is an add, a removed one a delete). */
export function textDiffBlock(title: string, changes: LabelChange[], plain: (s: string) => string = (s) => s): NewBlock {
  const rows: DiffRow[] = changes.map((c) => ({
    path: c.label,
    kind: c.old === null ? 'add' : c.new === null ? 'del' : 'chg',
    old: c.old === null ? '' : plain(c.old),
    new: c.new === null ? '' : plain(c.new),
    noise: null,
  }));
  return fieldDiffBlock(title, rows);
}

/** Reads a PNG's size from its header (IHDR), or 0×0 when it isn't one. */
export function pngSize(png: Uint8Array): { width: number; height: number } {
  if (png.length < 24 || png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) return { width: 0, height: 0 };
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

export async function imageBlock(png: Blob | Uint8Array, caption: string): Promise<NewBlock> {
  const bytes = png instanceof Uint8Array ? png : new Uint8Array(await png.arrayBuffer());
  return { type: 'image', png: bytes, caption, ...pngSize(bytes) };
}

/** A canvas as PNG bytes (null when it has no pixels). */
export function canvasPng(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
}
