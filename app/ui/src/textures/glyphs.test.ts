// Symbol tools on invented pixel letters: turning views and reading with a glyph map.
import { describe, expect, test } from 'vitest';
import { adjustPixels, makeGlyph, NO_ADJUST, readImage, shapes, inkMask, greyOf } from './glyphs';

const FONT: Record<string, string[]> = {
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  X: ['#...#', '.#.#.', '..#..', '..#..', '..#..', '.#.#.', '#...#'],
};

/** Light letters on a dark ground, `scale` pixels per font dot, lines of text. */
function draw(lines: string[], scale = 2): { rgba: Uint8ClampedArray; width: number; height: number } {
  const cw = 7 * scale;
  const lh = 10 * scale;
  const width = Math.max(...lines.map((l) => l.length)) * cw + 4;
  const height = lines.length * lh + 4;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba.set([20, 20, 30, 255], i * 4);
  }
  lines.forEach((line, li) => {
    [...line].forEach((ch, ci) => {
      const rows = FONT[ch];
      if (!rows) return;
      rows.forEach((row, ry) =>
        [...row].forEach((c, rx) => {
          if (c !== '#') return;
          for (let dy = 0; dy < scale; dy++)
            for (let dx = 0; dx < scale; dx++) {
              const x = 2 + ci * cw + rx * scale + dx;
              const y = 2 + li * lh + ry * scale + dy;
              rgba.set([230, 220, 200, 255], (y * width + x) * 4);
            }
        }),
      );
    });
  });
  return { rgba, width, height };
}

describe('turning a view', () => {
  // 2 × 1: a red pixel then a green one
  const px = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]);
  test('quarter turns swap the sides, flips mirror', () => {
    const cw = adjustPixels(px, 2, 1, { ...NO_ADJUST, turns: 1 });
    expect([cw.width, cw.height]).toEqual([1, 2]);
    expect([...cw.data.slice(0, 4)]).toEqual([255, 0, 0, 255]); // red on top after a clockwise turn
    const ccw = adjustPixels(px, 2, 1, { ...NO_ADJUST, turns: 3 });
    expect([...ccw.data.slice(0, 4)]).toEqual([0, 255, 0, 255]);
    const flip = adjustPixels(px, 2, 1, { ...NO_ADJUST, flipX: true });
    expect([...flip.data.slice(0, 4)]).toEqual([0, 255, 0, 255]);
    const inv = adjustPixels(px, 2, 1, { ...NO_ADJUST, invert: true });
    expect([...inv.data.slice(0, 4)]).toEqual([0, 255, 255, 255]);
  });
});

describe('glyph maps', () => {
  test('finds separate shapes', () => {
    const img = draw(['TOL']);
    const mask = inkMask(greyOf(img.rgba, img.width, img.height));
    expect(shapes(mask, img.width, img.height)).toHaveLength(3);
  });

  test('reads marked letters back, unknown shapes as ?', () => {
    const key = draw(['TLO'], 2);
    const cw = 14;
    const glyphs = ['T', 'L', 'O'].map((letter, i) =>
      makeGlyph(key.rgba, key.width, key.height, [2 + i * cw, 2, cw, 18], letter),
    );
    // the same letters at another size and order, on two lines, with one letter nobody marked
    const msg = draw(['LOT TOO', 'XL'], 3);
    const r = readImage(msg.rgba, msg.width, msg.height, glyphs);
    expect(r.text).toBe('LOT TOO\n?L');
    expect(r.shapes.filter((s) => s.letter === '?')).toHaveLength(1);
  });
});
