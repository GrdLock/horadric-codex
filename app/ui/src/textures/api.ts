// Typed wrappers around the texture viewer's commands. Pixels come back in the map's batch format (see
// `map/api.ts`); outside the Tauri window the read-only calls return empty results.
import { invoke } from '@tauri-apps/api/core';
import { inTauri } from '../tauri';
import { readTextures, type LoadedTexture } from '../map/api';

const NOT_IN_APP = 'This only works inside the Horadric Codex window.';

export interface MipInfo {
  level: number;
  width: number;
  height: number;
  offset: number;
  size: number;
  /** Stored in `paylow` rather than `payload`. */
  low: boolean;
}

export interface FrameInfo {
  index: number;
  handle: number;
  /** u0, v0, u1, v1 (0..1, v down). */
  uv: [number, number, number, number];
  trim: [number, number, number, number];
  /** Files that name this handle. */
  usedBy: number;
}

export interface TextureInfo {
  sno: number;
  name: string;
  format: number;
  /** The decoder for this format; null when the format isn't identified. */
  codec: string | null;
  width: number;
  height: number;
  depth: number;
  faces: number;
  mips: MipInfo[];
  frames: FrameInfo[];
  avg: [number, number, number, number] | null;
  payloadSno: number;
  /** Which payloads the install has; null without an install. */
  stored: { payload: boolean; paylow: boolean } | null;
}

export interface TextureRow {
  sno: number;
  name: string;
  frames: number;
}

export interface TextureList {
  total: number;
  offset: number;
  rows: TextureRow[];
}

export type { IconRef } from '../api';

export async function textureList(
  buildId: string,
  query: string,
  atlases: boolean,
  offset: number,
  limit: number,
): Promise<TextureList> {
  if (!inTauri()) return { total: 0, offset: 0, rows: [] };
  return invoke<TextureList>('texture_list', { buildId, query, atlases, offset, limit });
}

export async function textureInfo(buildId: string, sno: number): Promise<TextureInfo | null> {
  if (!inTauri()) return null;
  return invoke<TextureInfo | null>('texture_info', { buildId, sno });
}

/** One exact mip level (full size), or the largest mip within `max` when `level` is null. */
export async function textureImage(
  buildId: string,
  sno: number,
  level: number | null,
  max?: number,
): Promise<LoadedTexture> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  const [t] = readTextures(await invoke<ArrayBuffer>('texture_image', { buildId, sno, level, max: max ?? null }));
  return t;
}

/** Atlas frames by image handle, each decoded at a mip where it's at least `side` pixels across. */
export async function textureFrames(buildId: string, handles: number[], side: number): Promise<LoadedTexture[]> {
  if (!inTauri()) return [];
  return readTextures(await invoke<ArrayBuffer>('texture_frames', { buildId, handles, side }));
}

/** Mips bigger than this many pixels aren't shown (a 4096² mip is already 64 MB of RGBA). */
export const MAX_PIXELS = 4096 * 4096;

/** Where a mip's bytes are and whether the install has them. */
export function mipStored(info: TextureInfo, mip: MipInfo): boolean | null {
  if (!info.stored) return null;
  return mip.low ? info.stored.paylow : info.stored.payload;
}

/** The mip shown first: the largest no bigger than 2048 on a side that the install has. */
export function defaultLevel(info: TextureInfo): number {
  const fits = info.mips.filter((m) => Math.max(m.width, m.height) <= 2048);
  const stored = fits.find((m) => mipStored(info, m) !== false);
  return (stored ?? fits[0] ?? info.mips[info.mips.length - 1])?.level ?? 0;
}

/** RGBA pixels as one channel view: all, colour without alpha, one channel as grey. */
export type ChannelView = 'rgba' | 'rgb' | 'r' | 'g' | 'b' | 'a';

export function viewChannels(rgba: Uint8Array, view: ChannelView): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(rgba.length);
  if (view === 'rgba') {
    out.set(rgba);
    return out;
  }
  const k = { r: 0, g: 1, b: 2, a: 3 }[view as 'r'] ?? -1;
  for (let i = 0; i < rgba.length; i += 4) {
    if (k < 0) {
      out[i] = rgba[i];
      out[i + 1] = rgba[i + 1];
      out[i + 2] = rgba[i + 2];
    } else {
      out[i] = out[i + 1] = out[i + 2] = rgba[i + k];
    }
    out[i + 3] = 255;
  }
  return out;
}

/** A frame's pixel rectangle in an image of the given size: x, y, width, height (at least 1×1). */
export function frameRect(uv: [number, number, number, number], width: number, height: number): [number, number, number, number] {
  const x0 = Math.max(0, Math.min(width - 1, Math.floor(Math.min(uv[0], uv[2]) * width)));
  const y0 = Math.max(0, Math.min(height - 1, Math.floor(Math.min(uv[1], uv[3]) * height)));
  const x1 = Math.max(x0 + 1, Math.min(width, Math.ceil(Math.max(uv[0], uv[2]) * width)));
  const y1 = Math.max(y0 + 1, Math.min(height, Math.ceil(Math.max(uv[1], uv[3]) * height)));
  return [x0, y0, x1 - x0, y1 - y0];
}
