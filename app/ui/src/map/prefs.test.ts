import { afterEach, describe, expect, test } from 'vitest';
import { DEFAULT_PREFS, readMapPrefs, startView, writeMapPrefs } from './prefs';

afterEach(() => localStorage.clear());

describe('map preferences', () => {
  test('start at 2D and survive bad stored values', () => {
    expect(readMapPrefs()).toEqual(DEFAULT_PREFS);
    localStorage.setItem('hc.map', '{"defaultView":"4d","quality":77,"drawDistance":99999}');
    expect(readMapPrefs()).toEqual({ defaultView: '2d', lastView: '2d', quality: 512, drawDistance: 2000 });
    localStorage.setItem('hc.map', 'not json');
    expect(readMapPrefs()).toEqual(DEFAULT_PREFS);
  });

  test('the default view can follow the last one used', () => {
    writeMapPrefs({ lastView: '3d' });
    expect(startView(readMapPrefs())).toBe('2d');
    writeMapPrefs({ defaultView: 'last' });
    expect(startView(readMapPrefs())).toBe('3d');
    writeMapPrefs({ defaultView: '3d', lastView: '2d' });
    expect(startView(readMapPrefs())).toBe('3d');
  });
});
