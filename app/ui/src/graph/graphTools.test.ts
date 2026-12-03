import { describe, expect, test } from 'vitest';
import { buildSvg, matchNodes, placeChain, readLayout, sameRequest, type LayoutRequest } from './graphTools';

// Invented names (no game content).
const items = [
  { key: '9001', label: 'Test Alpha', name: 'QST_Test_Alpha', sno: 9001 },
  { key: '9002', label: 'Giver', name: 'NPC_Test_Giver', sno: 9002 },
  { key: '19001', label: 'Alpha Row', name: 'GB_Alpha', sno: 19001 },
];

describe('graph tools', () => {
  test('search ranks an exact SNO, then prefixes, then substrings', () => {
    expect(matchNodes(items, '9001').map((i) => i.key)).toEqual(['9001']);
    expect(matchNodes(items, 'alpha').map((i) => i.key)).toEqual(['19001', '9001']);
    expect(matchNodes(items, 'npc_').map((i) => i.key)).toEqual(['9002']);
    expect(matchNodes(items, '   ')).toEqual([]);
    expect(matchNodes(items, 'alpha', 1)).toHaveLength(1);
  });

  test('svg holds what is in view, escaped, with arrows that stop at the node', () => {
    const svg = buildSvg({
      width: 200,
      height: 100,
      background: '#ffffff',
      labelColor: '#111111',
      font: 'Segoe UI',
      title: 'A & B',
      nodes: [
        { x: 10, y: 50, r: 5, color: '#ff0000', label: 'Alpha <one>' },
        { x: 110, y: 50, r: 10, color: '#00ff00', ring: '#e0a526' },
        { x: 900, y: 50, r: 5, color: '#0000ff', label: 'Far away' },
      ],
      edges: [{ x1: 10, y1: 50, x2: 110, y2: 50, color: '#888888', width: 1, targetR: 10 }],
    });
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain('<title>A &amp; B</title>');
    expect(svg).toContain('Alpha &lt;one&gt;');
    expect(svg).not.toContain('Far away');
    expect(svg).toContain('x2="99"'); // 110 - (10 + 1)
    expect(svg).toContain('stroke="#e0a526"');
    expect(svg.match(/<circle/g)).toHaveLength(2);
  });

  test('layouts match on their settings and reject other files', () => {
    const a: LayoutRequest = { depth: 2, direction: 'out', maxNodes: 2000, groups: ['Quest', 'Actor'], hideArt: true, kinds: ['sno', 'gbid'] };
    expect(sameRequest(a, { ...a, groups: ['Actor', 'Quest'], kinds: ['gbid', 'sno'] })).toBe(true);
    expect(sameRequest(a, { ...a, depth: 3 })).toBe(false);
    const saved = { version: 1, savedAt: 1, request: a, graph: { nodes: [], edges: [] }, expansions: [], camera: { x: 0.5, y: 0.5, ratio: 1, angle: 0 } };
    expect(readLayout(saved)).not.toBeNull();
    expect(readLayout({ ...saved, version: 2 })).toBeNull();
    expect(readLayout('nope')).toBeNull();
  });

  test('chain nodes that are not drawn yet go on from their neighbours', () => {
    const known = new Map([
      ['a', { x: 0, y: 0 }],
      ['b', { x: 10, y: 0 }],
    ]);
    const placed = placeChain(['b', 'c', 'd'], known, 8);
    expect([...placed.keys()]).toEqual(['c', 'd']);
    expect(placed.get('c')!.x).toBeCloseTo(18);
    expect(placed.get('d')!.x).toBeCloseTo(26);
    const before = placeChain(['z', 'a'], known, 8);
    expect(before.get('z')!.x).toBeCloseTo(-8);
    expect(placeChain(['p', 'q'], new Map()).size).toBe(2);
  });
});
