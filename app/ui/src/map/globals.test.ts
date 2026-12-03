import { describe, expect, test } from 'vitest';
import type { OverviewMarker } from './api';
import { markersIn, markerTip, zoneKeyOf } from './globals';

const marker: OverviewMarker = {
  index: 12,
  p: [10, 20, 1],
  actor: 9050,
  name: 'Test_Portal',
  data: 'Portal',
  markerSet: 9010,
  setName: 'Test_Zone (Hidden)',
  destWorld: 9002,
  destName: null,
  condition: 9071,
  conditions: [
    { role: 'enabled', sno: 9071, name: 'Test_Enable' },
    { role: 'usable', sno: 9072, name: null },
  ],
};

describe('global markers', () => {
  test('the tooltip names the marker, its set, where it leads and what gates it', () => {
    expect(markerTip(marker)).toBe(
      ['#12  ·  Portal', 'Test_Portal', 'Set: Test_Zone (Hidden)', 'Leads to: 9002', 'Enabled when: Test_Enable', 'Usable when: 9072'].join('\n'),
    );
    expect(markerTip({ ...marker, name: null, actor: null, setName: null, destWorld: null, conditions: [] })).toBe('#12  ·  Portal\nNo actor');
  });

  test('markers in an area, and the zone set tag', () => {
    expect(markersIn([marker], [0, 0, 96, 96])).toHaveLength(1);
    expect(markersIn([marker], [11, 0, 96, 96])).toHaveLength(0);
    expect(zoneKeyOf('Kehj_Caldeum (UberTristram)')).toBe('zone:Kehj_Caldeum (UberTristram)');
    expect(zoneKeyOf(null)).toBeUndefined();
  });
});
