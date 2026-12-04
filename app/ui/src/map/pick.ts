// What the identify panel shows for a picked marker, model instance or ground tile, in either view.
import type { Area, Instances } from './api';
import type { V3 } from './lod';

export interface Picked {
  /** Marker or model name. */
  title: string;
  /** What it belongs to: "Zone set: …", "Tile layer: …", "Ground". */
  subtitle?: string;
  /** Prefab chain, from the layer or zone set down to the marker's own set. */
  chain?: string;
  /** The model drawn, when it differs from the title. */
  model?: string;
  p: V3;
  /** Actor and marker set SNOs to open (0 when there is none). */
  actor: number;
  set: number;
  /** The marker's nID in `set`, when it is a placed marker. */
  nid?: number;
}

export function pickedFromLabel(area: Area, index: number): Picked | null {
  const l = area.labels[index];
  if (!l) return null;
  const src = area.sources[l.source];
  return {
    title: l.name,
    subtitle: src ? area.tags[src.tag]?.label : undefined,
    chain: src ? area.chains[src.chain] || undefined : undefined,
    p: l.p,
    actor: src?.actor ?? 0,
    set: src?.set ?? 0,
    nid: l.nid,
  };
}

/** A model instance: `batch` indexes `area.batches`, `i` counts within the batch. */
export function pickedFromInstance(area: Area, inst: Instances, batch: number, i: number): Picked | null {
  const b = area.batches[batch];
  if (!b || i < 0 || i >= b.count) return null;
  const k = (b.offset + i) * 11;
  const src = area.sources[inst.sources[k + 10]];
  const model = area.models.find((m) => m.sno === b.model)?.name ?? `Appearance ${b.model}`;
  const tag = area.tags[b.tag];
  const chain = src ? area.chains[src.chain] || undefined : undefined;
  // Actors are named after their marker; static scenery and tile meshes only have the model.
  const marker = src && src.actor !== 0 ? area.labels.find((l) => l.source === inst.sources[k + 10] && l.model) : undefined;
  return {
    title: marker?.name ?? model,
    subtitle: tag?.label,
    chain,
    model: marker ? model : undefined,
    p: [inst.floats[k], inst.floats[k + 1], inst.floats[k + 2]],
    actor: src?.actor ?? 0,
    set: src?.set ?? 0,
    nid: marker?.nid,
  };
}

export function pickedGround(area: Area, tile: number, p: V3): Picked | null {
  const t = area.tiles[tile];
  if (!t) return null;
  return { title: t.name, subtitle: 'Ground (collision heightfield)', p, actor: 0, set: 0 };
}
