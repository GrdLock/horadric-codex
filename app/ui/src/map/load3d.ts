// Feeds an AreaScene: the instance buffer, then the ground (heightfields tinted by the walkable masks), then
// models nearest the middle first, with their textures loading behind them. Everything comes in batches over
// the binary map commands; a few batches run at once.
import { mapAreaInstances, mapHeightfields, mapModels, mapTextures, type Area, type LoadedModel } from './api';
import type { AreaScene } from './scene3d';
import { textureBatch } from './texmem';

const MODEL_BATCH = 48;
const MODEL_WORKERS = 4;
const TEXTURE_WORKERS = 4;

export interface LoadProgress {
  phase: 'instances' | 'ground' | 'models' | 'done';
  models: number;
  modelsTotal: number;
  textures: number;
  texturesTotal: number;
  /** Models that couldn't be drawn, by reason (encrypted, missing, notLocal, …). */
  problems: Record<string, number>;
}

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Model SNOs ordered by how close their nearest placement is to the middle of the area. */
export function modelOrder(area: Area, floats: Float32Array): { order: number[]; batchesOf: Map<number, number[]> } {
  const [x0, y0, x1, y1] = area.bounds;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const batchesOf = new Map<number, number[]>();
  const dist = new Map<number, number>();
  area.batches.forEach((b, i) => {
    batchesOf.set(b.model, [...(batchesOf.get(b.model) ?? []), i]);
    let best = dist.get(b.model) ?? Infinity;
    // a sample of the batch is enough to rank it
    const step = Math.max(1, Math.floor(b.count / 16));
    for (let j = 0; j < b.count; j += step) {
      const k = (b.offset + j) * 11;
      best = Math.min(best, Math.hypot(floats[k] - cx, floats[k + 1] - cy));
    }
    dist.set(b.model, best);
  });
  const order = [...batchesOf.keys()].sort((a, b) => (dist.get(a) ?? 0) - (dist.get(b) ?? 0));
  return { order, batchesOf };
}

export async function loadArea3D(
  scene: AreaScene,
  buildId: string,
  area: Area,
  quality: number,
  onProgress: (p: LoadProgress) => void,
  alive: () => boolean,
): Promise<void> {
  const progress: LoadProgress = { phase: 'instances', models: 0, modelsTotal: 0, textures: 0, texturesTotal: 0, problems: {} };
  const report = () => {
    if (alive()) onProgress({ ...progress, problems: { ...progress.problems } });
  };
  report();

  const inst = await mapAreaInstances(buildId, area.spec);
  if (!alive()) return;
  scene.setInstances(inst);
  scene.setMarkers();

  // ---- ground ----
  progress.phase = 'ground';
  report();
  const tilesOf = new Map<number, number[]>();
  area.tiles.forEach((t, i) => {
    if (t.terrain !== null) tilesOf.set(t.terrain, [...(tilesOf.get(t.terrain) ?? []), i]);
  });
  const masks = new Map<number, { data: Uint8Array; w: number; h: number }>();
  const minimaps = [...new Set(area.tiles.map((t) => t.minimap).filter((s): s is number => s !== null))];
  for (const part of chunks(minimaps, 48)) {
    try {
      for (const t of await mapTextures(buildId, part, 128)) {
        if (t.rgba && t.width > 0) masks.set(t.sno, { data: t.rgba.slice(), w: t.width, h: t.height });
      }
    } catch {
      // the ground is still drawn, just without the walkable-area shading
    }
    if (!alive()) return;
  }
  for (const part of chunks([...tilesOf.keys()], 64)) {
    const fields = await mapHeightfields(buildId, part);
    if (!alive()) return;
    for (const h of fields) {
      if (!h.heights || h.n < 2) continue;
      for (const ti of tilesOf.get(h.sno) ?? []) {
        const mm = area.tiles[ti].minimap;
        scene.addGround(ti, h.n, h.cell, h.heights, mm !== null ? (masks.get(mm) ?? null) : null);
      }
    }
  }

  // ---- textures, loaded as models ask for them ----
  const queue: number[] = [];
  const seen = new Set<number>();
  const running = new Set<Promise<void>>();
  const textureWorker = async () => {
    while (queue.length > 0 && alive()) {
      const part = queue.splice(0, textureBatch(quality));
      try {
        for (const t of await mapTextures(buildId, part, quality)) {
          if (!alive()) return;
          if (t.rgba && t.width > 0) scene.setTexture(t.sno, t.rgba.slice(), t.width, t.height);
          else scene.dropTexture(t.sno);
        }
      } catch {
        part.forEach((s) => scene.dropTexture(s));
      }
      progress.textures += part.length;
      report();
    }
  };
  const queueTextures = () => {
    for (const s of scene.wantedTextures()) {
      if (seen.has(s)) continue;
      seen.add(s);
      queue.push(s);
      progress.texturesTotal += 1;
    }
    while (running.size < TEXTURE_WORKERS && queue.length > 0) {
      const p: Promise<void> = textureWorker().finally(() => running.delete(p));
      running.add(p);
    }
  };
  queueTextures(); // the ground's

  // ---- models ----
  progress.phase = 'models';
  const { order, batchesOf } = modelOrder(area, inst.floats);
  progress.modelsTotal = order.length;
  report();
  const models = [...order];
  const modelWorker = async () => {
    while (models.length > 0 && alive()) {
      const part = models.splice(0, MODEL_BATCH);
      let got: LoadedModel[] = [];
      try {
        got = await mapModels(buildId, part);
      } catch {
        progress.problems.error = (progress.problems.error ?? 0) + part.length;
      }
      if (!alive()) return;
      for (const m of got) {
        if (m.problem) progress.problems[m.problem.kind] = (progress.problems[m.problem.kind] ?? 0) + 1;
        scene.addModel(m, batchesOf.get(m.sno) ?? []);
      }
      progress.models += part.length;
      queueTextures();
      report();
    }
  };
  await Promise.all(Array.from({ length: MODEL_WORKERS }, modelWorker));
  while (running.size > 0) await Promise.race(running);
  if (!alive()) return;
  progress.phase = 'done';
  report();
}
