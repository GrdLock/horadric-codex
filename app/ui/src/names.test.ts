import { describe, expect, test } from 'vitest';
import { hasRealName, isPlaceholderName, nameOf } from './names';

describe('names', () => {
  test('placeholders get the internal name', () => {
    expect(nameOf('???', 'OWCSMP_Horse', 1)).toBe('??? · OWCSMP_Horse');
    expect(nameOf('{c_red}???{/c}', 'OWCSMP_Horse')).toBe('??? · OWCSMP_Horse');
    expect(nameOf('PH: Horse', 'OWCSMP_Horse')).toBe('PH: Horse · OWCSMP_Horse');
    expect(nameOf('2548225', 'Test_Recipe', 2548225)).toBe('2548225 · Test_Recipe');
    expect(nameOf('', 'Test_Name', 5)).toBe('Test_Name');
    expect(nameOf(null, null, 5)).toBe('SNO 5');
  });
  test('real names stay', () => {
    expect(nameOf('Glow Lantern', 'Test_Lantern_01')).toBe('Glow Lantern');
    expect(nameOf('Phase 2', 'Test')).toBe('Phase 2');
    expect(isPlaceholderName('Photo')).toBe(false);
    expect(hasRealName('???')).toBe(false);
    expect(hasRealName('Glow Lantern')).toBe(true);
  });
});
