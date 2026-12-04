// Keeping texture memory in check in the 3D view: how many textures one request carries, and dropping each texture's
// pixels from the page once the GPU has them.
import type { DataTexture } from 'three';

/** Pixels per texture request: 24 textures at 512² (24 MB). Larger textures come fewer at a time (6 at 1024²), so
 * the batches in flight stay near 100 MB whatever the quality. */
const BATCH_PIXELS = 24 * 512 * 512;

export function textureBatch(quality: number): number {
  const side = Math.max(1, quality);
  return Math.max(2, Math.min(48, Math.round(BATCH_PIXELS / (side * side))));
}

/** Once uploaded, a texture's pixels live on the GPU; the page's copy (1 MB at 512², 4 MB at 1024², each) is dropped.
 * The scene never asks for a second upload (nothing sets `needsUpdate` again), so the pixels aren't needed. */
export function dropPixelsAfterUpload(texture: DataTexture): void {
  texture.onUpdate = () => {
    const { width, height } = texture.image;
    texture.image = { data: new Uint8Array(0), width, height };
    texture.onUpdate = () => undefined;
  };
}
