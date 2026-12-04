// Symbol tools: turning a texture view (flip, rotate, invert, contrast) and reading symbols with a glyph map.
// A glyph map pairs small samples of marked regions with the letters typed under them; reading a texture finds its
// separate shapes, compares each with the samples and writes the best letter, or "?" when none is close enough.

export interface Adjust {
  flipX: boolean;
  flipY: boolean;
  /** Clockwise quarter turns. */
  turns: 0 | 1 | 2 | 3;
  invert: boolean;
  /** 1 = unchanged. */
  contrast: number;
}

export const NO_ADJUST: Adjust = { flipX: false, flipY: false, turns: 0, invert: false, contrast: 1 };

export function isPlain(a: Adjust): boolean {
  return !a.flipX && !a.flipY && a.turns === 0 && !a.invert && a.contrast === 1;
}

/** RGBA pixels turned, flipped, inverted and with contrast changed (around mid-grey). Alpha is kept. */
export function adjustPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  a: Adjust,
): { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number } {
  const turned = a.turns % 2 === 1;
  const w = turned ? height : width;
  const h = turned ? width : height;
  const out = new Uint8ClampedArray(w * h * 4);
  const tone = (v: number) => {
    let x = (v - 128) * a.contrast + 128;
    if (a.invert) x = 255 - x;
    return x;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // where (x, y) of the output comes from, undoing the flips (applied after turning) then the turns
      let ox = a.flipX ? w - 1 - x : x;
      let oy = a.flipY ? h - 1 - y : y;
      let sx: number;
      let sy: number;
      switch (a.turns) {
        case 1:
          sx = oy;
          sy = height - 1 - ox;
          break;
        case 2:
          sx = width - 1 - ox;
          sy = height - 1 - oy;
          break;
        case 3:
          sx = width - 1 - oy;
          sy = ox;
          break;
        default:
          sx = ox;
          sy = oy;
      }
      [ox, oy] = [sx, sy];
      const i = (oy * width + ox) * 4;
      const o = (y * w + x) * 4;
      out[o] = tone(rgba[i]);
      out[o + 1] = tone(rgba[i + 1]);
      out[o + 2] = tone(rgba[i + 2]);
      out[o + 3] = rgba[i + 3];
    }
  }
  return { data: out, width: w, height: h };
}

/** One sample: a letter and its shape scaled to SIZE × SIZE, as zero-mean unit-length values. */
export interface Glyph {
  letter: string;
  size: number;
  cells: number[];
  /** Where it was marked. */
  source?: { sno: number; name: string; rect: [number, number, number, number] };
}

export interface GlyphMap {
  format?: string;
  /** Empty for a new map (the save gives it one). */
  id: string;
  name: string;
  glyphs: Glyph[];
  created?: number;
}

export const SIZE = 16;
/** How alike a shape and a sample must be (normalised correlation, 1 = the same) to take its letter. */
export const MATCH = 0.6;

/** Grey values (0..1) of an RGBA image; transparent pixels read as dark, so alpha-only symbols still show. */
export function greyOf(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Float32Array {
  const g = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const a = rgba[i * 4 + 3] / 255;
    g[i] = ((0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255) * a;
  }
  return g;
}

/** Otsu's threshold over grey values. */
export function otsu(g: Float32Array): number {
  const hist = new Array<number>(256).fill(0);
  for (const v of g) hist[Math.min(255, Math.max(0, Math.round(v * 255)))]++;
  const total = g.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let at = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      at = t;
    }
  }
  return (at + 0.5) / 255;
}

/** Which pixels are "ink": the side of the threshold that covers less of the image (symbols are the minority). */
export function inkMask(g: Float32Array): Uint8Array {
  const t = otsu(g);
  let bright = 0;
  for (const v of g) if (v > t) bright++;
  const inkBright = bright <= g.length / 2;
  const m = new Uint8Array(g.length);
  for (let i = 0; i < g.length; i++) m[i] = (g[i] > t) === inkBright ? 1 : 0;
  return m;
}

export type Box = [number, number, number, number]; // x0, y0, x1, y1 (end exclusive)

/** Boxes around groups of ink pixels (8-way, with `gap` pixels of slack so dotted letters hold together). */
export function shapes(mask: Uint8Array, width: number, height: number, gap = 1, minArea = 4): Box[] {
  const seen = new Uint8Array(mask.length);
  const out: Box[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    let [x0, y0, x1, y1] = [width, height, 0, 0];
    let area = 0;
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop()!;
      const px = p % width;
      const py = (p - px) / width;
      area++;
      x0 = Math.min(x0, px);
      y0 = Math.min(y0, py);
      x1 = Math.max(x1, px + 1);
      y1 = Math.max(y1, py + 1);
      for (let dy = -1 - gap; dy <= 1 + gap; dy++) {
        for (let dx = -1 - gap; dx <= 1 + gap; dx++) {
          const nx = px + dx;
          const ny = py + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const n = ny * width + nx;
          if (mask[n] && !seen[n]) {
            seen[n] = 1;
            stack.push(n);
          }
        }
      }
    }
    if (area >= minArea) out.push([x0, y0, x1, y1]);
  }
  return out;
}

/** A region's ink scaled to SIZE × SIZE (keeping its proportions, centred), as zero-mean unit-length values. */
export function sample(mask: Uint8Array, width: number, box: Box): number[] {
  const [x0, y0, x1, y1] = box;
  const bw = x1 - x0;
  const bh = y1 - y0;
  const side = Math.max(bw, bh);
  const ox = x0 - (side - bw) / 2;
  const oy = y0 - (side - bh) / 2;
  const cells = new Array<number>(SIZE * SIZE).fill(0);
  for (let cy = 0; cy < SIZE; cy++) {
    for (let cx = 0; cx < SIZE; cx++) {
      // average the source pixels under this cell
      const sx0 = ox + (cx * side) / SIZE;
      const sx1 = ox + ((cx + 1) * side) / SIZE;
      const sy0 = oy + (cy * side) / SIZE;
      const sy1 = oy + ((cy + 1) * side) / SIZE;
      let sum = 0;
      let n = 0;
      for (let y = Math.floor(sy0); y < Math.max(Math.ceil(sy1), Math.floor(sy0) + 1); y++) {
        for (let x = Math.floor(sx0); x < Math.max(Math.ceil(sx1), Math.floor(sx0) + 1); x++) {
          n++;
          if (x >= x0 && x < x1 && y >= y0 && y < y1) sum += mask[y * width + x];
        }
      }
      cells[cy * SIZE + cx] = n ? sum / n : 0;
    }
  }
  const mean = cells.reduce((a, b) => a + b, 0) / cells.length;
  let norm = 0;
  for (let i = 0; i < cells.length; i++) {
    cells[i] -= mean;
    norm += cells[i] * cells[i];
  }
  norm = Math.sqrt(norm) || 1;
  return cells.map((v) => v / norm);
}

/** Normalised correlation of two samples (-1..1). */
export function likeness(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i];
  return s;
}

/** The ink box inside a marked rectangle (the rectangle itself when it holds no ink). */
export function inkBox(mask: Uint8Array, width: number, rect: [number, number, number, number]): Box {
  const [rx, ry, rw, rh] = rect;
  let [x0, y0, x1, y1] = [rx + rw, ry + rh, rx, ry];
  for (let y = ry; y < ry + rh; y++) {
    for (let x = rx; x < rx + rw; x++) {
      if (mask[y * width + x]) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x + 1);
        y1 = Math.max(y1, y + 1);
      }
    }
  }
  return x1 > x0 ? [x0, y0, x1, y1] : [rx, ry, rx + rw, ry + rh];
}

/** A new glyph from a marked rectangle of an image. */
export function makeGlyph(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  rect: [number, number, number, number],
  letter: string,
  source?: Glyph['source'],
): Glyph {
  const mask = inkMask(greyOf(rgba, width, height));
  return { letter, size: SIZE, cells: sample(mask, width, inkBox(mask, width, rect)), source };
}

export interface ReadShape {
  box: Box;
  letter: string;
  /** How alike it is to the sample it took (or the best one when "?"). */
  score: number;
}

export interface Reading {
  shapes: ReadShape[];
  /** Lines of letters, spaces where shapes stand far apart. */
  text: string;
}

/** Reads an image with a glyph map: shapes in reading order (lines top to bottom, left to right). */
export function readImage(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, glyphs: Glyph[]): Reading {
  const mask = inkMask(greyOf(rgba, width, height));
  const boxes = shapes(mask, width, height);
  const found: ReadShape[] = boxes.map((box) => {
    const s = sample(mask, width, box);
    let best = -1;
    let letter = '?';
    for (const g of glyphs) {
      const k = likeness(s, g.cells);
      if (k > best) {
        best = k;
        letter = g.letter;
      }
    }
    return { box, letter: best >= MATCH ? letter : '?', score: best };
  });
  // lines: shapes whose vertical middles sit within half a typical height of each other
  const heights = found.map((f) => f.box[3] - f.box[1]).sort((a, b) => a - b);
  const typical = heights[Math.floor(heights.length / 2)] ?? 1;
  const sorted = [...found].sort((a, b) => a.box[1] + a.box[3] - (b.box[1] + b.box[3]));
  const lines: ReadShape[][] = [];
  for (const f of sorted) {
    const mid = (f.box[1] + f.box[3]) / 2;
    const line = lines.find((l) => Math.abs((l[0].box[1] + l[0].box[3]) / 2 - mid) <= typical / 2);
    if (line) line.push(f);
    else lines.push([f]);
  }
  const ordered: ReadShape[] = [];
  const text = lines
    .map((l) => {
      l.sort((a, b) => a.box[0] - b.box[0]);
      ordered.push(...l);
      const widths = l.map((f) => f.box[2] - f.box[0]).sort((a, b) => a - b);
      const w = widths[Math.floor(widths.length / 2)] ?? 1;
      return l
        .map((f, i) => (i > 0 && f.box[0] - l[i - 1].box[2] > w * 0.8 ? ' ' : '') + f.letter)
        .join('');
    })
    .join('\n');
  return { shapes: ordered, text };
}
