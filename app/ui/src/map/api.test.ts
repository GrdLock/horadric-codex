import { describe, expect, test } from 'vitest';
import { readHeightfields, readInstances, readModels, readTextures } from './api';

// Builds a batch the way the Rust side does: [u32 header length][header JSON padded to 4][body].
function batch(items: unknown[], body: ArrayBuffer): ArrayBuffer {
  let header = JSON.stringify(items);
  while (header.length % 4) header += ' ';
  const h = new TextEncoder().encode(header);
  const out = new Uint8Array(4 + h.length + body.byteLength);
  new DataView(out.buffer).setUint32(0, h.length, true);
  out.set(h, 4);
  out.set(new Uint8Array(body), 4 + h.length);
  return out.buffer;
}

describe('map batches', () => {
  test('reads model parts as views into the body', () => {
    // one part: 3 vertices (positions, UVs, then byte normals padded to 12 bytes), 3 indices
    const floats = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1];
    const normals = [0, 0, 127, 0, 0, 127, 0, 0, 127];
    const geo = new ArrayBuffer(floats.length * 4 + 12 + 12);
    new Float32Array(geo, 0, floats.length).set(floats);
    new Int8Array(geo, floats.length * 4, 9).set(normals);
    new Uint32Array(geo, floats.length * 4 + 12, 3).set([0, 1, 2]);
    const empty = { sno: 2, name: 'Gone', payloadSno: 2, model: null, problem: { kind: 'encrypted', detail: 'key x' } };
    const part = { offset: 0, vertices: 3, indices: 3, lod: 0, uv: [1, 1], alpha: false };
    const buf = batch(
      [
        { sno: 1, name: 'Rock', payloadSno: 1, offset: 0, length: geo.byteLength, problem: null,
          model: { parts: [part], radius: 1.5, helper: false, greybox: true } },
        { ...empty, offset: geo.byteLength, length: 0 },
      ],
      geo,
    );
    const [rock, gone] = readModels(buf);
    expect(rock.greybox).toBe(true);
    expect(Array.from(rock.parts[0].positions)).toEqual(floats.slice(0, 9));
    expect(Array.from(rock.parts[0].uvs)).toEqual(floats.slice(9));
    expect(Array.from(rock.parts[0].normals)).toEqual(normals);
    expect(Array.from(rock.parts[0].indices)).toEqual([0, 1, 2]);
    expect(gone.parts).toEqual([]);
    expect(gone.problem?.kind).toBe('encrypted');
  });

  test('reads textures and heightfields', () => {
    const body = new ArrayBuffer(8 + 16);
    new Uint8Array(body, 0, 8).set([1, 2, 3, 4, 5, 6, 7, 8]);
    new Float32Array(body, 8, 4).set([0.5, 1, 1.5, 2]);
    const t = readTextures(
      batch([{ sno: 5, name: 'T', format: 46, width: 2, height: 1, avg: null, avgError: null, problem: null, offset: 0, length: 8 }], body),
    );
    expect(Array.from(t[0].rgba ?? [])).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const h = readHeightfields(
      batch([{ sno: 9, n: 2, cell: 4, problem: null, offset: 8, length: 16 }, { sno: 10, problem: null, offset: 24, length: 0 }], body),
    );
    expect(Array.from(h[0].heights ?? [])).toEqual([0.5, 1, 1.5, 2]);
    expect(h[1]).toMatchObject({ n: 0, heights: null });
  });

  test('reads the instance buffer', () => {
    const buf = new ArrayBuffer(44 * 2);
    const f = new Float32Array(buf);
    const u = new Uint32Array(buf);
    f.set([1, 2, 3, 0, 0, 0, 1, 1, 1, 1], 0);
    u[10] = 7;
    f.set([4, 5, 6, 0, 0, 0, 1, 2, 2, 2], 11);
    u[21] = 9;
    const inst = readInstances(buf);
    expect(inst.count).toBe(2);
    expect(inst.floats[11 + 1]).toBe(5);
    expect([inst.sources[10], inst.sources[21]]).toEqual([7, 9]);
  });
});
