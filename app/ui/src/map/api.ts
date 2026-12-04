// Typed wrappers around the map commands, and readers for their binary responses. Outside the Tauri window
// the read-only calls return empty results so the Map page renders its empty states.
import { invoke } from '@tauri-apps/api/core';
import { inTauri } from '../tauri';

const NOT_IN_APP = 'This only works inside the Horadric Codex window.';

// ---- installs ------------------------------------------------------------------------------------------

export interface InstallInfo {
  path: string;
  version: string | null;
  buildKey: string | null;
  product: string | null;
  branch: string | null;
  /** Why the folder can't be used, if it can't. */
  error: string | null;
}

export interface BuildInstall {
  install: InstallInfo;
  /** chosen: picked in Settings; matched: found with the build's version; other: found, another version. */
  choice: 'chosen' | 'matched' | 'other';
  versionMatch: boolean;
}

export interface MapInstalls {
  buildVersion: string | null;
  current: BuildInstall | null;
  detected: InstallInfo[];
}

export async function mapInstalls(buildId: string): Promise<MapInstalls> {
  if (!inTauri()) return { buildVersion: null, current: null, detected: [] };
  return invoke<MapInstalls>('map_installs', { buildId });
}

/** Remembers an install folder for the build (null: detect it again). Only the choice is saved, in app data. */
export async function mapSetInstall(buildId: string, path: string | null): Promise<MapInstalls> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke<MapInstalls>('map_set_install', { buildId, path });
}

/** Opens the folder picker for a Diablo IV install. Returns null when cancelled. */
export async function pickInstallFolder(): Promise<string | null> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ directory: true, multiple: false, title: 'Choose a Diablo IV install folder' });
  return typeof picked === 'string' ? picked : null;
}

// ---- worlds and areas ----------------------------------------------------------------------------------

export interface WorldInfo {
  sno: number;
  name: string;
  /** Distinct scenes among its tiles. */
  scenes: number;
}

export interface OverviewTile {
  name: string;
  scene: number;
  x: number;
  y: number;
  minimap: number | null;
  /** The tile's first subzone; null outside every zone (sea, edges, cut land). */
  zone?: string | null;
}

export interface OverviewMarker {
  /** Its number in global_markers (#N). */
  index?: number;
  p: [number, number, number];
  actor: number | null;
  name: string | null;
  /** Portal, PortalDest, Waypoint, HiddenCache, … */
  data: string | null;
  markerSet: number | null;
  /** The marker set's name: often a zone set such as "Kehj_Caldeum (UberTristram)". */
  setName?: string | null;
  destWorld: number | null;
  destName?: string | null;
  condition: number | null;
  /** Every condition that gates it. */
  conditions?: MarkerCondition[];
}

export interface MarkerCondition {
  /** enabled (campaign condition), visible or usable (the portal's gizmo condition). */
  role: 'enabled' | 'visible' | 'usable';
  sno: number;
  name: string | null;
}

export interface WorldOverview {
  world: number;
  name: string;
  tileSize: number;
  /** x0, y0, x1, y1. */
  bounds: [number, number, number, number];
  tiles: OverviewTile[];
  markers: OverviewMarker[];
  /** Territory outlines (arRegionBoundaries), in world coordinates. */
  regions?: Region[];
}

export interface Region {
  territory: number | null;
  name: string;
  points: [number, number][];
}

export type AreaSpec =
  | { kind: 'world'; world: number; x0: number; y0: number; nx: number; ny: number }
  | { kind: 'scene'; scene: number };

export interface Section {
  line: number;
  sec: number;
  material: number | null;
}

export interface Tile {
  name: string;
  scene: number;
  p: [number, number, number];
  q: [number, number, number, number];
  size: number;
  terrain: number | null;
  minimap: number | null;
  lines: number;
  sections: Section[];
  subzones: string[];
}

export interface Tag {
  key: string;
  label: string;
  on: boolean;
  instances: number;
  labels: number;
}

export interface Source {
  tag: number;
  chain: number;
  /** 0 for static scenery and tile meshes. */
  actor: number;
  /** 0 for tile meshes. */
  set: number;
}

export interface Batch {
  model: number;
  tag: number;
  offset: number;
  count: number;
}

export interface AreaLabel {
  p: [number, number, number];
  name: string;
  source: number;
  model: boolean;
  /** The marker's nID in its set (`sources[source].set`). */
  nid?: number;
}

export interface MaterialColor {
  name: string;
  texture: number | null;
  uv: [number, number];
  color: [number, number, number] | null;
}

export interface Area {
  spec: AreaSpec;
  title: string;
  interior: boolean;
  bounds: [number, number, number, number];
  tiles: Tile[];
  tags: Tag[];
  chains: string[];
  sources: Source[];
  batches: Batch[];
  models: { sno: number; name: string }[];
  labels: AreaLabel[];
  zoneSets: string[];
  terrainMaterials: Record<string, MaterialColor>;
  instanceCount: number;
  problems: {
    missingFiles: Record<string, number>;
    unreadable: number;
    chunkPayloads: Record<string, number>;
    examples: string[];
  };
  buildMs: number;
}

export async function mapWorlds(buildId: string): Promise<WorldInfo[]> {
  if (!inTauri()) return [];
  return invoke<WorldInfo[]>('map_worlds', { buildId });
}

export async function mapWorldOverview(buildId: string, world: number): Promise<WorldOverview> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke<WorldOverview>('map_world_overview', { buildId, world });
}

// ---- generated worlds (dungeons) --------------------------------------------------------------------------

export interface Named {
  sno: number;
  name: string;
}

/** exact: named after the world; prefix: its name or family starts the layer; inferred: guessed from links. */
export type Confidence = 'exact' | 'prefix' | 'inferred';

export interface InteriorTile {
  scene: Named;
  /** The layer marker set to turn on; null for a tileset's bare tile. */
  layerSet: Named | null;
  layer: string | null;
  confidence: Confidence;
  /** layerName / family / relatedLayer / portalSibling / tileset. */
  rule: string;
  evidence: string;
  /** Exits from eDRLGTileType, e.g. "N" or "NSEW". */
  exits: string | null;
}

export interface ContentSet {
  set: Named;
  confidence: Confidence;
  evidence: string;
}

export interface Entrance {
  kind: 'globalMarker' | 'markerSet';
  /** The global marker's number (#N). */
  index: number | null;
  fromWorld: Named | null;
  set: Named | null;
  actor: Named | null;
  pos: [number, number, number] | null;
  enable: Named | null;
  visibility: Named | null;
  gizmo: Named | null;
  evidence: string;
}

export interface DungeonView {
  world: Named;
  layoutType: number | null;
  chunkScenes: number;
  subzone: Named | null;
  interior: InteriorTile[];
  content: ContentSet[];
  entrances: Entrance[];
}

export interface WorldCoverage {
  world: Named;
  layoutType: number | null;
  chunkScenes: number;
  status: 'drawable' | 'linked' | 'contentOnly' | 'none';
  interior: number;
  best: Confidence | null;
  rules: string[];
  content: number;
  entrances: number;
}

export interface Unreached {
  set: Named | null;
  scene: Named;
  layer: string | null;
  reason: string;
}

export interface Coverage {
  worlds: WorldCoverage[];
  unreachedLayers: Unreached[];
  unreachedScenes: number;
  counts: Record<string, number>;
}

export async function mapDungeon(buildId: string, world: number): Promise<DungeonView> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke<DungeonView>('map_dungeon', { buildId, world });
}

export async function mapCoverage(buildId: string): Promise<Coverage> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke<Coverage>('map_coverage', { buildId });
}

// ---- places --------------------------------------------------------------------------------------------

/** A world, zone, level area or scene found by name. */
export interface PlaceHit {
  sno: number;
  /** World, Subzone, LevelArea or Scene. */
  group: string;
  name: string;
  /** In-game name (StringList markup kept). */
  display: string | null;
}

/** Where a place lies in one world. */
export interface PlaceSpot {
  world: number;
  worldName: string;
  /** Lower-left corners of the tiles it covers. */
  tiles: [number, number][];
  /** Global markers in it. */
  points: [number, number, number][];
  /** x0, y0, x1, y1 around the tiles and points (all zero for a whole world). */
  bounds: [number, number, number, number];
}

export interface PlaceLocation {
  place: PlaceHit;
  /** Most tiles first. */
  spots: PlaceSpot[];
  /** A scene no world uses: open it on its own. */
  standaloneScene: boolean;
  /** Worlds linked to the place without a tile or marker of it (generated worlds, a zone's primary world). */
  otherWorlds?: Named[];
}

export async function mapFindPlaces(buildId: string, query: string, limit = 30): Promise<PlaceHit[]> {
  if (!inTauri()) return [];
  return invoke<PlaceHit[]>('map_find_places', { buildId, query, limit });
}

export async function mapLocatePlace(buildId: string, sno: number): Promise<PlaceLocation> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke<PlaceLocation>('map_locate_place', { buildId, sno });
}

export async function mapArea(buildId: string, spec: AreaSpec): Promise<Area> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return invoke<Area>('map_area', { buildId, spec });
}

/** Progress of an area being built: tiles, zone sets, scenery chunks, ground colours, or cached (read back). */
export interface AreaEvent {
  buildId: string;
  spec: AreaSpec;
  stage: string;
  done: number;
  total: number;
}

/** Subscribes to area build progress. Returns an unsubscribe function. */
export async function onMapAreaEvent(handler: (event: AreaEvent) => void): Promise<() => void> {
  if (!inTauri()) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');
  return listen<AreaEvent>('map-area', (e) => handler(e.payload));
}

/** The busy overlay's text for an area event: "Zone sets 4 of 12", and the share done across the steps. */
export function areaStep(e: AreaEvent): { detail: string; progress: number } {
  const steps = ['tiles', 'zone sets', 'scenery chunks', 'ground colours'];
  const i = Math.max(steps.indexOf(e.stage), 0);
  const within = e.total > 0 ? Math.min(e.done / e.total, 1) : 0;
  const label = e.stage.charAt(0).toUpperCase() + e.stage.slice(1);
  return {
    detail: e.total > 1 ? `${label} ${e.done + 1} of ${e.total}` : label,
    progress: e.stage === 'cached' ? 1 : (i + within) / steps.length,
  };
}

/** Bytes per instance: position (3 f32), rotation x y z w (4 f32), scale (3 f32), source index (u32). */
export const INSTANCE_BYTES = 44;

export interface Instances {
  count: number;
  /** 11 values per instance; the last is the source index, read it through `sources`. */
  floats: Float32Array;
  sources: Uint32Array;
}

export function readInstances(buf: ArrayBuffer): Instances {
  const count = Math.floor(buf.byteLength / INSTANCE_BYTES);
  return {
    count,
    floats: new Float32Array(buf, 0, count * 11),
    sources: new Uint32Array(buf, 0, count * 11),
  };
}

export async function mapAreaInstances(buildId: string, spec: AreaSpec): Promise<Instances> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return readInstances(await invoke<ArrayBuffer>('map_area_instances', { buildId, spec }));
}

// ---- batches ---------------------------------------------------------------------------------------------

export interface Problem {
  /** noJson, noInstall, missing, notLocal, encrypted, unsupported, corrupt, io or empty. */
  kind: string;
  detail: string;
}

interface Placed {
  offset: number;
  length: number;
}

/** Splits a batch response: `[u32 header length][header JSON][body]`; the body starts 4-byte aligned. */
export function readBatch<T extends Placed>(buf: ArrayBuffer): { items: T[]; base: number; buffer: ArrayBuffer } {
  const view = new DataView(buf);
  const n = view.getUint32(0, true);
  const header = new TextDecoder().decode(new Uint8Array(buf, 4, n));
  return { items: JSON.parse(header) as T[], base: 4 + n, buffer: buf };
}

export interface ModelPart {
  offset: number;
  vertices: number;
  indices: number;
  lod: number;
  material?: string;
  texture?: number;
  uv: [number, number];
  alpha: boolean;
  color?: [number, number, number];
}

export interface PartGeometry {
  part: ModelPart;
  positions: Float32Array;
  uvs: Float32Array;
  /** Smooth vertex normals from the backend, as bytes (±127 = ±1). */
  normals: Int8Array;
  indices: Uint32Array;
}

export interface LoadedModel {
  sno: number;
  name: string;
  payloadSno: number;
  radius: number;
  helper: boolean;
  greybox: boolean;
  parts: PartGeometry[];
  problem: Problem | null;
}

interface ModelItem extends Placed {
  sno: number;
  name: string;
  payloadSno: number;
  model: { parts: ModelPart[]; radius: number; helper: boolean; greybox: boolean } | null;
  problem: Problem | null;
}

export function readModels(buf: ArrayBuffer): LoadedModel[] {
  const { items, base } = readBatch<ModelItem>(buf);
  return items.map((it) => {
    const start = base + it.offset;
    const parts = (it.model?.parts ?? []).map((part) => {
      const p = start + part.offset;
      const uv = p + part.vertices * 12;
      const nm = uv + part.vertices * 8;
      const ix = nm + Math.ceil((part.vertices * 3) / 4) * 4;
      return {
        part,
        positions: new Float32Array(buf, p, part.vertices * 3),
        uvs: new Float32Array(buf, uv, part.vertices * 2),
        normals: new Int8Array(buf, nm, part.vertices * 3),
        indices: new Uint32Array(buf, ix, part.indices),
      };
    });
    return {
      sno: it.sno,
      name: it.name,
      payloadSno: it.payloadSno,
      radius: it.model?.radius ?? 0,
      helper: it.model?.helper ?? false,
      greybox: it.model?.greybox ?? false,
      parts,
      problem: it.problem,
    };
  });
}

export async function mapModels(buildId: string, snos: number[]): Promise<LoadedModel[]> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return readModels(await invoke<ArrayBuffer>('map_models', { buildId, snos }));
}

export interface LoadedTexture {
  sno: number;
  name: string;
  format: number | null;
  width: number;
  height: number;
  /** The mip level decoded (it may have been scaled down further). */
  level?: number | null;
  avg: [number, number, number] | null;
  avgError: number | null;
  /** RGBA8, `width` × `height`; null when it couldn't be decoded. */
  rgba: Uint8Array | null;
  problem: Problem | null;
}

interface TextureItem extends Placed, Omit<LoadedTexture, 'rgba'> {}

export function readTextures(buf: ArrayBuffer): LoadedTexture[] {
  const { items, base } = readBatch<TextureItem>(buf);
  return items.map(({ offset, length, ...t }) => ({
    ...t,
    rgba: length > 0 ? new Uint8Array(buf, base + offset, length) : null,
  }));
}

export async function mapTextures(buildId: string, snos: number[], max: number): Promise<LoadedTexture[]> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return readTextures(await invoke<ArrayBuffer>('map_textures', { buildId, snos, max }));
}

export interface LoadedHeightfield {
  sno: number;
  /** Samples per side (0 when there is none). */
  n: number;
  cell: number;
  /** World z, `[ix * n + iy]`. */
  heights: Float32Array | null;
  problem: Problem | null;
}

interface HeightfieldItem extends Placed {
  sno: number;
  n?: number;
  cell?: number;
  problem: Problem | null;
}

export function readHeightfields(buf: ArrayBuffer): LoadedHeightfield[] {
  const { items, base } = readBatch<HeightfieldItem>(buf);
  return items.map((h) => ({
    sno: h.sno,
    n: h.n ?? 0,
    cell: h.cell ?? 0,
    heights: h.length > 0 ? new Float32Array(buf, base + h.offset, h.length / 4) : null,
    problem: h.problem,
  }));
}

export async function mapHeightfields(buildId: string, snos: number[]): Promise<LoadedHeightfield[]> {
  if (!inTauri()) throw new Error(NOT_IN_APP);
  return readHeightfields(await invoke<ArrayBuffer>('map_heightfields', { buildId, snos }));
}
