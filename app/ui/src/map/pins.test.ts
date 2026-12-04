// Reading pasted tables and turning pin layers into marks (invented rows only).
import { describe, expect, test } from 'vitest';
import type { PinLayer, PinSpot } from '../api';
import { guessKeyColumn, orderValues, parseTable, pinDrawing, separatorOf } from './pins';

const spot = (world: number, x: number): PinSpot => ({
  kind: 'coordinates',
  label: 'x',
  world,
  worldName: 'Test_World',
  p: [x, x * 2, 0],
  links: [],
});

describe('pin tables', () => {
  test('reads commas, semicolons and tabs, quotes and line breaks in quotes', () => {
    expect(separatorOf('a\tb')).toBe('\t');
    expect(separatorOf('a;b;c,d')).toBe(';');
    const t = parseTable('﻿Place,Note\r\n"Test Keep","said ""hi"", twice"\n\n"Two\nlines",x,extra\n');
    expect(t.columns).toEqual(['Place', 'Note', 'Column 3']);
    expect(t.rows).toEqual([
      ['Test Keep', 'said "hi", twice', ''],
      ['Two\nlines', 'x', 'extra'],
    ]);
    expect(parseTable('A\tB\n1\t2').rows).toEqual([['1', '2']]);
  });

  test('guesses the column with place names', () => {
    expect(guessKeyColumn(parseTable('Step,Location\n1,Test Keep'))).toBe(1);
    expect(guessKeyColumn(parseTable('Step,Where it is\n1,Test Keep\n2,Test Field'))).toBe(1);
  });

  test('orders numbers by value, text naturally', () => {
    expect(orderValues(['10', '2', '1'])).toEqual([2, 1, 0]);
    expect(orderValues(['Step 10', 'Step 2', 'step 1'])).toEqual([2, 1, 0]);
  });
});

describe('pin drawing', () => {
  const layer: PinLayer = {
    id: 'a',
    name: 'A',
    on: true,
    columns: ['Place', 'Kind', 'Step'],
    keyColumn: 0,
    colorBy: 1,
    labelBy: 0,
    connectBy: 2,
    pins: [
      { values: ['P1', 'red', '2'], spot: spot(9001, 1) },
      { values: ['P2', 'blue', '1'], spot: spot(9001, 2) },
      { values: ['P3', 'red', '3'], spot: spot(9002, 3) },
      { values: ['P4', 'red', '0'], spot: null },
    ],
  };

  test('draws only the open world, colours by value, connects in column order', () => {
    const d = pinDrawing([layer], 9001);
    expect(d.marks.map((m) => [m.key, m.label])).toEqual([
      ['a:0', 'P1'],
      ['a:1', 'P2'],
    ]);
    expect(d.marks[0].colour).not.toBe(d.marks[1].colour);
    expect(d.lines[0].points).toEqual([
      [2, 4],
      [1, 2],
    ]);
    expect(pinDrawing([{ ...layer, on: false }], 9001).marks).toEqual([]);
    expect(pinDrawing([layer], undefined).marks).toEqual([]);
  });
});
