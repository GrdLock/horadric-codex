import { describe, expect, test } from 'vitest';
import { DataTexture } from 'three';
import { dropPixelsAfterUpload, textureBatch } from './texmem';

describe('3D texture memory', () => {
  test('requests carry fewer textures as they get larger', () => {
    expect(textureBatch(512)).toBe(24);
    expect(textureBatch(1024)).toBe(6);
    expect(textureBatch(256)).toBe(48);
    expect(textureBatch(4096)).toBe(2);
  });

  test("a texture's pixels are dropped once the GPU has them, keeping its size", () => {
    const t = new DataTexture(new Uint8Array(4 * 8 * 4), 8, 4);
    dropPixelsAfterUpload(t);
    expect(t.image.data.length).toBe(128);
    t.onUpdate(); // what three.js calls after the upload
    expect(t.image).toEqual({ data: new Uint8Array(0), width: 8, height: 4 });
    t.onUpdate(); // a later call changes nothing
    expect(t.image.width).toBe(8);
  });
});
