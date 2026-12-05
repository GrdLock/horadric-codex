import { describe, expect, test } from 'vitest';
import { blend, buildSvg, inPill, labelX, matchNodes, placeChain, readLayout, sameRequest, separate, type LayoutRequest } from './graphTools';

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
    // two nodes on screen, one with a ring
    expect(svg.match(/<circle/g)).toHaveLength(3);
    expect(svg).toContain('fill="url(#n0)"');

    // a curved link stops at the target's edge along the curve's direction there
    const curved = buildSvg({
      width: 200,
      height: 100,
      background: '#ffffff',
      labelColor: '#111111',
      font: 'Segoe UI',
      title: 'curve',
      nodes: [],
      edges: [{ x1: 10, y1: 50, x2: 110, y2: 50, cx: 110, cy: 0, color: '#888888', width: 1, targetR: 9, opacity: 0.5 }],
    });
    expect(curved).toContain('<path d="M10,50Q110,0 110,40"');
    expect(curved).toContain('stroke-opacity="0.5"');
  });

  test('pushes overlapping nodes apart, leaving pinned ones', () => {
    const discs = [
      { x: 0, y: 0, r: 10 },
      { x: 5, y: 0, r: 10 },
      { x: 5, y: 0, r: 10 },
      { x: 100, y: 0, r: 10, fixed: true },
      { x: 104, y: 0, r: 10 },
    ];
    for (let i = 0; i < 20 && separate(discs, 1, 4) > 0.01; i++);
    const gap = (a: number, b: number) => Math.hypot(discs[a].x - discs[b].x, discs[a].y - discs[b].y);
    expect(gap(0, 1)).toBeGreaterThanOrEqual(23.9);
    expect(gap(1, 2)).toBeGreaterThanOrEqual(23.9);
    expect(gap(3, 4)).toBeGreaterThanOrEqual(23.9);
    expect(discs[3]).toMatchObject({ x: 100, y: 0 });
    // scale: 2 layout units per pixel
    const far = [
      { x: 0, y: 0, r: 5 },
      { x: 10, y: 0, r: 5 },
    ];
    separate(far, 2, 4);
    expect(far[1].x - far[0].x).toBeCloseTo(28);
  });

  test('blends colours', () => {
    expect(blend('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(blend('#ff0000', '#0000ff', 0)).toBe('#ff0000');
    expect(blend('#abc', '#000000', 1)).toBe('#000000');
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

describe('hover card', () => {
  test('a point is on the card only inside its rect', () => {
    const r = { left: 10, top: 20, right: 110, bottom: 44 };
    expect(inPill(r, 10, 20)).toBe(true);
    expect(inPill(r, 60, 30)).toBe(true);
    expect(inPill(r, 111, 30)).toBe(false);
    expect(inPill(r, 60, 45)).toBe(false);
    expect(inPill(undefined, 60, 30)).toBe(false);
  });
});

describe('labelX', () => {
  test('puts a label right of its node, or left of it near the right edge', () => {
    expect(labelX(100, 6, 80, 800)).toBe(113);
    // 113 + 80 runs past 180: drawn on the left instead
    expect(labelX(150, 6, 80, 180)).toBe(150 - 6 - 7 - 80);
    // too long for either side: stays inside the view
    expect(labelX(40, 6, 300, 320)).toBe(15);
    // no size known yet: right as before
    expect(labelX(150, 6, 80, 0)).toBe(163);
  });
});
