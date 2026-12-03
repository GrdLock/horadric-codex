// The guessed dungeon layout, over invented tiles (__synthetic__).
import { describe, expect, test } from 'vitest';
import type { InteriorTile } from './api';
import { assemble, uniqueTiles } from './dungeon';

let next = 9200;
function tile(name: string, exits: string | null, layer: string | null = 'Test_Layer'): InteriorTile {
  return {
    scene: { sno: next++, name },
    layerSet: layer ? { sno: next++, name: `${name} (${layer})` } : null,
    layer,
    confidence: 'exact',
    rule: 'layerName',
    evidence: '',
    exits,
  };
}

describe('assemble', () => {
  test('joins an entrance and an arena through their exits', () => {
    const entrance = tile('Test_Cellar_N_Entrance_01', 'N');
    const arena = tile('Test_Cellar_S_Arena_01', 'S');
    const placed = assemble([arena, entrance])!;
    expect(placed.map((p) => [p.tile.scene.name, p.x, p.y])).toEqual([
      ['Test_Cellar_N_Entrance_01', 0, 0],
      ['Test_Cellar_S_Arena_01', 0, 1],
    ]);
  });

  test('joins a chain of four with a turn', () => {
    const a = tile('Test_A_Entrance', 'E');
    const b = tile('Test_B', 'WN');
    const c = tile('Test_C', 'SE');
    const d = tile('Test_D_End', 'W');
    const placed = assemble([b, d, c, a])!;
    const at = Object.fromEntries(placed.map((p) => [p.tile.scene.name, [p.x, p.y]]));
    expect(at).toEqual({ Test_A_Entrance: [0, 0], Test_B: [1, 0], Test_C: [1, 1], Test_D_End: [2, 1] });
  });

  test("gives up when exits don't meet, or for too few or too many tiles", () => {
    expect(assemble([tile('Test_X_Entrance', 'N'), tile('Test_Y', 'E')])).toBeNull();
    expect(assemble([tile('Test_Solo', 'N')])).toBeNull();
    expect(assemble([tile('Test_Unread', null), tile('Test_Other', 'S')])).toBeNull();
    const five = ['N', 'NS', 'NS', 'NS', 'S'].map((e, i) => tile(`Test_Row_${i}`, e));
    expect(assemble(five)).toBeNull();
  });

  test('one tile per scene, the first link kept', () => {
    const first = tile('Test_Shared', 'N', 'Test_Layer_A');
    const again = { ...tile('Test_Shared', 'N', 'Test_Layer_B'), scene: first.scene };
    expect(uniqueTiles([first, again])).toEqual([first]);
  });
});
