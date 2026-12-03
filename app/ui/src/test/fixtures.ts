// Invented example data for UI tests (no game content).
import { afterAll, beforeAll } from 'vitest';
import type { BuildRow, EntityHeader, JsonNode } from '../api';

export const readyBuild: BuildRow = {
  id: 'test-build',
  label: 'Test build',
  folder: 'X:\\exports',
  root: 'X:\\exports\\json',
  version: '9.9.9.1',
  state: 'ready',
  files: 1234,
  bytes: 5_000_000,
  indexBytes: 2_000_000,
  indexedAt: Math.floor(Date.now() / 1000) - 120,
  indexMs: 61_000,
  partial: false,
  encrypted: 3,
  folderMissing: false,
  snapshot: null,
  running: false,
  progress: null,
  snapshotRunning: false,
  snapshotProgress: null,
};

export const lanternHeader: EntityHeader = {
  sno: 1001,
  file: {
    id: 1,
    sno: 1001,
    group: 'Item',
    name: 'Test_Lantern_01',
    display: 'Glow Lantern',
    typeName: 'ItemDefinition',
    size: 2048,
    relpath: 'base/meta/Item/Test_Lantern_01.itm.json',
    inDeg: 1,
    outDeg: 2,
    parseError: false,
  },
  toc: { groupId: 73, group: 'Item', name: 'Test_Lantern_01', encrypted: false, keyId: null },
  status: 'ok',
  stringLists: [{ id: 2, sno: 1002, group: 'StringList', name: 'Item_Test_Lantern_01', display: null }],
  entity: null,
  logic: null,
  icon: null,
  referencedBy: 1,
};

export const actorHeader: EntityHeader = {
  sno: 1003,
  file: {
    id: 3,
    sno: 1003,
    group: 'Actor',
    name: 'Test_Lantern_Actor',
    display: null,
    typeName: 'ActorDefinition',
    size: 900,
    relpath: 'base/meta/Actor/Test_Lantern_Actor.acr.json',
    inDeg: 1,
    outDeg: 0,
    parseError: false,
  },
  toc: { groupId: 1, group: 'Actor', name: 'Test_Lantern_Actor', encrypted: false, keyId: null },
  status: 'ok',
  stringLists: [],
  entity: null,
  logic: null,
  icon: null,
  referencedBy: 1,
};

export const secretHeader: EntityHeader = {
  sno: 1999,
  file: null,
  toc: { groupId: 46, group: 'Quest', name: 'Test_Secret', encrypted: true, keyId: 'ABCDEF0123456789' },
  status: 'encrypted',
  stringLists: [],
  entity: null,
  logic: null,
  icon: null,
  referencedBy: 1,
};

export const HEADERS: Record<number, EntityHeader> = { 1001: lanternHeader, 1003: actorHeader, 1999: secretHeader };

export const rootNodes: JsonNode[] = [
  {
    key: 'snoActor',
    kind: 'object',
    count: 6,
    link: {
      kind: 'sno',
      sno: 1003,
      group: 'Actor',
      name: 'Test_Lantern_Actor',
      display: null,
      status: 'ok',
      value: null,
      gbType: null,
      detail: null,
    },
  },
  { key: 'arTags', kind: 'array', count: 2 },
  { key: 'flWeight', kind: 'number', text: '1.5' },
];

export const tagNodes: JsonNode[] = [
  { key: '0', kind: 'string', text: 'glow' },
  { key: '1', kind: 'string', text: 'hum' },
];

/** jsdom has no layout; give elements a size so virtualized lists render rows. */
export function useFakeLayout() {
  const sizeProps = ['clientHeight', 'clientWidth'] as const;
  beforeAll(() => {
    for (const prop of sizeProps) {
      Object.defineProperty(HTMLElement.prototype, prop, {
        configurable: true,
        get: () => (prop === 'clientHeight' ? 600 : 800),
      });
    }
  });
  afterAll(() => {
    for (const prop of sizeProps) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop];
  });
}
