// Your pins: reading a pasted or opened table, and turning saved layers into marks on a world map.
import type { PinLayer, PinSpot } from '../api';

export const MAX_PIN_ROWS = 5000;
export const MAX_PIN_COLUMNS = 40;

/** Pin colours: opaque, apart from the global marker colours. */
export const PIN_PALETTE = ['#e8a33d', '#5ab0ff', '#7bd389', '#ff7a8a', '#c792ea', '#f2d45c', '#4fd1c5', '#ff9e64'];

export interface Table {
  columns: string[];
  rows: string[][];
  /** Rows past the limit that were left out. */
  dropped: number;
}

/** The separator a table uses: tab, semicolon or comma, by what its first line holds most of. */
export function separatorOf(text: string): string {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const count = (c: string) => first.split(c).length - 1;
  if (count('\t') > 0) return '\t';
  return count(';') > count(',') ? ';' : ',';
}

/** Reads CSV / TSV text (quoted fields, doubled quotes, line breaks inside quotes). The first row is the header. */
export function parseTable(text: string): Table {
  const sep = separatorOf(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const s = text.replace(/^﻿/, '');
  const endRow = () => {
    row.push(field);
    field = '';
    if (row.some((v) => v.trim() !== '')) rows.push(row.map((v) => v.trim()));
    row = [];
  };
  while (i < s.length) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else field += c;
      i++;
      continue;
    }
    if (c === '"' && field.trim() === '') {
      quoted = true;
      field = '';
    } else if (c === sep) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      endRow();
      if (c === '\r' && s[i + 1] === '\n') i++;
    } else field += c;
    i++;
  }
  if (field !== '' || row.length) endRow();
  const header = rows.shift() ?? [];
  const width = Math.min(Math.max(header.length, ...rows.map((r) => r.length), 0), MAX_PIN_COLUMNS);
  const columns = Array.from({ length: width }, (_, k) => header[k] || `Column ${k + 1}`);
  const body = rows.slice(0, MAX_PIN_ROWS).map((r) => Array.from({ length: width }, (_, k) => r[k] ?? ''));
  return { columns, rows: body, dropped: Math.max(0, rows.length - MAX_PIN_ROWS) };
}

const KEY_NAMES = /^(name|place|location|where|stronghold|waypoint|spot|coord|coords|coordinates|position|file|sno|key)\b/i;

/** The column most likely to hold place names: by its header, else the one with the most text that isn't a number. */
export function guessKeyColumn(t: Table): number {
  const named = t.columns.findIndex((c) => KEY_NAMES.test(c.trim()));
  if (named >= 0) return named;
  let best = 0;
  let bestScore = -1;
  t.columns.forEach((_, k) => {
    const score = t.rows.filter((r) => r[k] && Number.isNaN(Number(r[k]))).length;
    if (score > bestScore) {
      best = k;
      bestScore = score;
    }
  });
  return best;
}

export interface PinMark {
  /** `<layer id>:<row>` */
  key: string;
  layer: string;
  row: number;
  p: [number, number, number];
  colour: string;
  label: string;
}

export interface PinLine {
  colour: string;
  points: [number, number][];
}

export interface PinDrawing {
  marks: PinMark[];
  lines: PinLine[];
}

/** Natural order: numbers by value when every value is one, otherwise text with digits compared as numbers. */
export function orderValues(values: string[]): number[] {
  const idx = values.map((_, i) => i);
  const numeric = values.every((v) => v.trim() !== '' && !Number.isNaN(Number(v)));
  if (numeric) return idx.sort((a, b) => Number(values[a]) - Number(values[b]) || a - b);
  const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return idx.sort((a, b) => coll.compare(values[a], values[b]) || a - b);
}

/** Each distinct value of a column (in the order first seen) → a palette colour. */
export function colourKey(layer: PinLayer): Map<string, string> {
  const out = new Map<string, string>();
  if (layer.colorBy == null) return out;
  for (const p of layer.pins) {
    const v = p.values[layer.colorBy] ?? '';
    if (!out.has(v)) out.set(v, PIN_PALETTE[out.size % PIN_PALETTE.length]);
  }
  return out;
}

/** The marks and connecting lines of the layers that are on, in one world. */
export function pinDrawing(layers: PinLayer[], world: number | undefined): PinDrawing {
  const marks: PinMark[] = [];
  const lines: PinLine[] = [];
  if (world === undefined) return { marks, lines };
  layers.forEach((layer, li) => {
    if (!layer.on) return;
    const base = PIN_PALETTE[li % PIN_PALETTE.length];
    const colours = colourKey(layer);
    const here: number[] = [];
    layer.pins.forEach((pin, row) => {
      const s = pin.spot;
      if (!s || s.world !== world) return;
      here.push(row);
      marks.push({
        key: `${layer.id}:${row}`,
        layer: layer.id,
        row,
        p: s.p,
        colour: layer.colorBy != null ? (colours.get(pin.values[layer.colorBy] ?? '') ?? base) : base,
        label: layer.labelBy != null ? (pin.values[layer.labelBy] ?? '') : '',
      });
    });
    if (layer.connectBy != null && here.length > 1) {
      const order = orderValues(here.map((r) => layer.pins[r].values[layer.connectBy!] ?? ''));
      lines.push({ colour: base, points: order.map((k) => [layer.pins[here[k]].spot!.p[0], layer.pins[here[k]].spot!.p[1]]) });
    }
  });
  return { marks, lines };
}

/** How many of a layer's pins have a spot, and in which worlds. */
export function layerWorlds(layer: PinLayer): { world: number; name: string; count: number }[] {
  const by = new Map<number, { world: number; name: string; count: number }>();
  for (const p of layer.pins) {
    if (!p.spot) continue;
    const e = by.get(p.spot.world) ?? { world: p.spot.world, name: p.spot.worldName, count: 0 };
    e.count++;
    by.set(p.spot.world, e);
  }
  return [...by.values()].sort((a, b) => b.count - a.count);
}

/** A spot in words, for the review table and the pin card. */
export function spotText(s: PinSpot): string {
  return `${s.label} · ${s.worldName} x ${s.p[0].toFixed(0)}, y ${s.p[1].toFixed(0)}`;
}
