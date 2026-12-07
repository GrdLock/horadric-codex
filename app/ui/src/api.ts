// Typed wrappers around the Rust commands. Outside the Tauri window (Vite preview, tests) the read-only
// calls return empty results and the rest throw, so pages render their empty states.
import { invoke } from '@tauri-apps/api/core';
import { inTauri } from './tauri';

export type IndexPhase = 'scanning' | 'parsing' | 'finalizing' | 'done' | 'cancelled';

export interface IndexProgress {
  phase: IndexPhase;
  step: string | null;
  filesTotal: number;
  filesDone: number;
  filesParsed: number;
  filesUnchanged: number;
  filesRemoved: number;
  bytesTotal: number;
  bytesDone: number;
  errors: number;
  elapsedMs: number;
}

export interface IndexSummary {
  state: 'ready' | 'cancelled';
  wipedOldSchema: boolean;
  files: number;
  filesParsed: number;
  filesUnchanged: number;
  filesRemoved: number;
  errors: number;
  elapsedMs: number;
}

export type BuildState = 'indexing' | 'ready' | 'cancelled' | 'outdated';

export interface BuildInfo {
  id: string;
  label: string;
  folder: string;
  root: string;
  version: string | null;
  state: BuildState;
  files: number;
  bytes: number;
  indexBytes: number;
  indexedAt: number | null;
  indexMs: number | null;
  partial: boolean;
  encrypted: number;
  /** The export folder is gone or no longer looks like an export. */
  folderMissing: boolean;
  snapshot: SnapshotInfo | null;
}

export interface BuildRow extends BuildInfo {
  running: boolean;
  progress: IndexProgress | null;
  snapshotRunning: boolean;
  snapshotProgress: SnapshotProgress | null;
}

/** A build's compressed copy in the app data folder. */
export interface SnapshotInfo {
  /** `writing` = unfinished (resume it); `partial` = some files couldn't be read. */
  state: 'ready' | 'partial' | 'writing';
  files: number;
  bytes: number;
  diskBytes: number;
  madeAt: number | null;
  /** Holds exactly what the index was made from, so reads go to it first. */
  current: boolean;
}

export interface SnapshotProgress {
  phase: 'listing' | 'packing' | 'done' | 'cancelled';
  filesTotal: number;
  filesDone: number;
  bytesTotal: number;
  bytesDone: number;
  packBytes: number;
  errors: number;
  elapsedMs: number;
}

export interface SnapshotSummary {
  state: 'ready' | 'partial' | 'writing';
  files: number;
  bytes: number;
  packBytes: number;
  read: number;
  removed: number;
  errors: number;
  changedSinceIndex: number;
  elapsedMs: number;
}

export type SnapshotEvent =
  | { kind: 'progress'; buildId: string; progress: SnapshotProgress }
  | { kind: 'finished'; buildId: string; summary: SnapshotSummary }
  | { kind: 'failed'; buildId: string; error: string };

export interface BuildLayout {
  root: string;
  version: string | null;
  sections: string[];
  groupFolders: number;
  helpers: string[];
}

export interface FolderInfo {
  layout: BuildLayout;
  suggestedLabel: string;
  existing: BuildInfo | null;
}

export type IndexEvent =
  | { kind: 'progress'; buildId: string; progress: IndexProgress }
  | { kind: 'finished'; buildId: string; summary: IndexSummary }
  | { kind: 'failed'; buildId: string; error: string };

export interface LogEntry {
  at: number;
  level: string;
  message: string;
}

export interface FileBrief {
  id: number;
  sno: number;
  group: string;
  name: string;
  display: string | null;
}

export type HitKind =
  | 'sno'
  | 'name'
  | 'nameContains'
  | 'display'
  | 'text'
  | 'gbid'
  | 'labelHash'
  | 'handle'
  | 'number'
  | 'float'
  | 'rowName'
  | 'message'
  | 'missing';

/** What a search looks through (the core's `Scope`). */
export type SearchScope = 'names' | 'display' | 'text' | 'ids' | 'rows' | 'messages' | 'missing' | 'values';

export interface Hit {
  kind: HitKind;
  file: FileBrief;
  detail: string | null;
  entity: FileBrief | null;
}

export interface SearchResults {
  query: string;
  hits: Hit[];
  truncated: HitKind[];
  elapsedMs: number;
  /** The one file the query names exactly (Group/Name, an SNO id with a file, a unique name, a GameBalance row name). */
  exact: FileBrief | null;
}

const NOT_IN_APP = 'This works in the Horadric Codex desktop app only.';

function requireTauri() {
  if (!inTauri()) throw new Error(NOT_IN_APP);
}

export async function listBuilds(): Promise<BuildRow[]> {
  if (!inTauri()) return [];
  return invoke<BuildRow[]>('list_builds');
}

/** Lets the app prepare a build's name links in the background (returns at once). */
export async function warmBuild(buildId: string): Promise<void> {
  if (!inTauri()) return;
  await invoke('warm_build', { buildId });
}

/** Opens the folder picker. Returns null when cancelled. */
export async function pickFolder(): Promise<string | null> {
  requireTauri();
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ directory: true, multiple: false, title: 'Choose a d4data json folder' });
  return typeof picked === 'string' ? picked : null;
}

export async function inspectFolder(path: string): Promise<FolderInfo> {
  requireTauri();
  return invoke<FolderInfo>('inspect_folder', { path });
}

export async function startIndex(folder: string, label: string, floats: boolean, repoint = false): Promise<string> {
  requireTauri();
  return invoke<string>('start_index', { folder, label, floats, repoint });
}

/** Longest build name (registry::LABEL_MAX). */
export const LABEL_MAX = 80;

export type IndexTarget =
  | { kind: 'update'; id: string; label: string }
  | { kind: 'repoint'; id: string; label: string; oldFolder: string }
  | { kind: 'new'; id: string };

export interface NameTaken {
  label: string;
  folder: string;
  folderMissing: boolean;
  suggestion: string;
}

/** What indexing `folder` as `label` would do: update a build, a new build, or why it can't. */
export interface TargetCheck {
  target: IndexTarget | null;
  taken: NameTaken | null;
  error: string | null;
}

export async function indexTarget(folder: string, label: string, repoint: boolean): Promise<TargetCheck> {
  requireTauri();
  return invoke<TargetCheck>('index_target', { folder, label, repoint });
}

export async function reindexBuild(buildId: string): Promise<string> {
  requireTauri();
  return invoke<string>('reindex_build', { buildId });
}

export async function cancelIndex(buildId: string): Promise<void> {
  requireTauri();
  await invoke('cancel_index', { buildId });
}

/** Renames a build; only its name changes. Rejects with a message when the name is empty, too long or another
 * build's. */
export async function renameBuild(buildId: string, label: string): Promise<void> {
  requireTauri();
  await invoke('rename_build', { buildId, label });
}

/** Something the app keeps for a build besides its index (see storage.rs). */
export interface StoredItem {
  kind: 'compare' | 'map' | 'layouts' | 'install';
  /** The builds it belongs to (two for a compare). */
  builds: string[];
  /** File or folder; for an install choice, the install folder. */
  path: string;
  bytes: number;
  /** Saved layouts in a layouts folder. */
  files: number;
}

export interface RemovedData {
  items: number;
  bytes: number;
  keptLayouts: number;
}

/** Removes a build's index and snapshot, and what the app kept for it elsewhere (saved graph layouts only when
 * `keepLayouts` is false). */
export async function removeBuild(buildId: string, keepLayouts = true): Promise<RemovedData> {
  requireTauri();
  return invoke<RemovedData>('remove_build', { buildId, keepLayouts });
}

/** What the app keeps for a build besides its index: compares, map cache, saved layouts, install choice. */
export async function buildData(buildId: string): Promise<StoredItem[]> {
  if (!inTauri()) return [];
  return invoke<StoredItem[]>('build_data', { buildId });
}

/** Data kept for builds that are no longer indexed. */
export async function storageLeftovers(): Promise<StoredItem[]> {
  if (!inTauri()) return [];
  return invoke<StoredItem[]>('storage_leftovers');
}

export async function removeLeftover(item: StoredItem): Promise<number> {
  requireTauri();
  return invoke<number>('storage_remove_leftover', { kind: item.kind, builds: item.builds, path: item.path });
}

export async function buildLog(buildId: string, limit = 200): Promise<LogEntry[]> {
  if (!inTauri()) return [];
  return invoke<LogEntry[]>('build_log', { buildId, limit });
}

export interface SearchOptions {
  /** Hits per kind (default 200). */
  limit?: number;
  /** Kinds to look through; none = all. */
  scopes?: SearchScope[];
  /** Groups to keep; none = all. */
  groups?: string[];
}

export async function search(buildId: string, query: string, options: SearchOptions = {}): Promise<SearchResults> {
  requireTauri();
  const { limit = 200, scopes, groups } = options;
  const args: Record<string, unknown> = { buildId, query, limit };
  if (scopes?.length) args.scopes = scopes;
  if (groups?.length) args.groups = groups;
  return invoke<SearchResults>('search', args);
}

export interface FieldMatch {
  /** The field's path with indexes (`.arSeasons[0]`), or with `[]` for a compare. */
  path: string;
  value: string;
  /** The older build's value (changed-since queries only). */
  old: string | null;
}

export interface FieldFile {
  file: FileBrief;
  matches: FieldMatch[];
  more: number;
}

export interface FieldHits {
  query: string;
  group: string;
  groupFiles: number;
  scanned: number;
  total: number;
  files: FieldFile[];
  narrowedBy: string | null;
  skipped: number;
  /** [older label, newer label] for a changed-since query. */
  changed: [string, string] | null;
  /** Stopped before every file was read: `files` holds what was found so far. */
  cancelled: boolean;
  elapsedMs: number;
}

let fieldRequests = 0;

/**
 * A field query (`Recipe.bRecipeIsHidden = 1`); with `since` (an older build id), only fields that changed. Each call
 * has its own request id, so aborting `signal` stops this query only.
 */
export async function fieldQuery(
  buildId: string,
  query: string,
  since?: string,
  limit = 1000,
  signal?: AbortSignal,
): Promise<FieldHits> {
  requireTauri();
  fieldRequests += 1;
  const requestId = `field-${fieldRequests}`;
  const stop = () => void cancelFieldQuery(requestId);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    return await invoke<FieldHits>('field_query', { buildId, query, since: since ?? null, limit, requestId });
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

/** Stops one field query, or every running one when no id is given. */
export async function cancelFieldQuery(requestId?: string): Promise<void> {
  if (!inTauri()) return;
  await invoke('field_query_cancel', { requestId: requestId ?? null });
}

export interface FieldQueryEvent {
  requestId: string;
  buildId: string;
  done: number;
  total: number;
}

/** Files read so far by a running field query. Returns an unsubscribe function. */
export async function onFieldQueryEvent(handler: (e: FieldQueryEvent) => void): Promise<() => void> {
  if (!inTauri()) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');
  return listen<FieldQueryEvent>('field-query', (e) => handler(e.payload));
}

export interface FieldStat {
  /** `tRequirementsToBeActive.arSeasons[]` */
  path: string;
  /** Sampled files holding it. */
  files: number;
  kind: 'number' | 'text' | 'reference' | 'null' | 'mixed';
  examples: string[];
}

export interface GroupFields {
  group: string;
  groupFiles: number;
  sampled: number;
  fields: FieldStat[];
}

/** A group's fields from a sample of its files (for the query builder). */
export async function groupFields(buildId: string, group: string, sample = 400): Promise<GroupFields> {
  requireTauri();
  return invoke<GroupFields>('group_fields', { buildId, group, sample });
}

/** Keeps (or updates, or resumes) a compressed copy of a build's export in the app data folder. */
export async function startSnapshot(buildId: string): Promise<void> {
  requireTauri();
  await invoke('start_snapshot', { buildId });
}

export async function cancelSnapshot(buildId: string): Promise<void> {
  requireTauri();
  await invoke('cancel_snapshot', { buildId });
}

export async function removeSnapshot(buildId: string): Promise<void> {
  requireTauri();
  await invoke('remove_snapshot', { buildId });
}

/** Subscribes to snapshot progress for every build. Returns an unsubscribe function. */
export async function onSnapshotEvent(handler: (event: SnapshotEvent) => void): Promise<() => void> {
  if (!inTauri()) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');
  return listen<SnapshotEvent>('snapshot-event', (e) => handler(e.payload));
}

/** Subscribes to indexing progress for every build. Returns an unsubscribe function. */
export async function onIndexEvent(handler: (event: IndexEvent) => void): Promise<() => void> {
  if (!inTauri()) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');
  return listen<IndexEvent>('index-event', (e) => handler(e.payload));
}

// ---- Entities (M2) ----

export type RefKind = 'sno' | 'gbid' | 'marker' | 'handle' | 'image' | 'label' | 'text';
export type RefStatus = 'ok' | 'encrypted' | 'replaced' | 'notExported' | 'missing' | 'unresolved';

export interface FileInfo {
  id: number;
  sno: number;
  group: string;
  name: string;
  display: string | null;
  typeName: string | null;
  size: number;
  relpath: string;
  inDeg: number;
  outDeg: number;
  parseError: boolean;
}

export interface TocInfo {
  groupId: number | null;
  group: string | null;
  name: string | null;
  encrypted: boolean;
  keyId: string | null;
}

export interface EntityHeader {
  sno: number;
  file: FileInfo | null;
  toc: TocInfo | null;
  status: RefStatus;
  stringLists: FileBrief[];
  entity: FileBrief | null;
  /** Which Logic view the file has, if any. */
  logic: LogicKind | null;
  /** The atlas frame the file shows as its icon. */
  icon: IconRef | null;
  /** Distinct files referencing it by SNO, GameBalance row, image or label (what Referenced by lists). */
  referencedBy: number;
}

/** An atlas frame an entity shows as its icon (found through one of its image handles). */
export interface IconRef {
  handle: number;
  /** The field holding the handle. */
  path: string;
  texture: number;
  frame: number;
  uv: [number, number, number, number];
}

export interface RefTarget {
  sno: number | null;
  group: string | null;
  name: string | null;
  display: string | null;
  status: RefStatus;
}

export interface OutRef {
  kind: RefKind;
  target: RefTarget;
  paths: string[];
  count: number;
  detail: string | null;
  value: number | null;
  /** Marker references: what the marker places. */
  marker?: RefTarget | null;
}

export interface InGroup {
  kind: RefKind;
  group: string;
  files: number;
  refs: number;
}

export interface InRef {
  kind: RefKind;
  source: FileBrief;
  paths: string[];
  count: number;
  detail: string | null;
}

export interface StringRow {
  label: string;
  text: string;
  hash: number;
}

export interface StringTable {
  list: FileBrief;
  rows: StringRow[];
}

export interface GroupCount {
  group: string;
  files: number;
}

export type NodeKind = 'object' | 'array' | 'string' | 'number' | 'bool' | 'null';

export interface JsonLink {
  kind: RefKind;
  sno: number | null;
  group: string | null;
  name: string | null;
  display: string | null;
  status: RefStatus | null;
  value: number | null;
  gbType: number | null;
  detail: string | null;
  /** Marker handles: what the marker places (usually an actor). */
  marker?: RefTarget | null;
}

export interface JsonNode {
  key: string;
  kind: NodeKind;
  text?: string;
  cut?: boolean;
  count?: number;
  typeName?: string;
  summary?: string;
  link?: JsonLink;
  children?: JsonNode[];
}

export interface JsonChildren {
  pointer: string[];
  total: number;
  offset: number;
  nodes: JsonNode[];
  hidden: number;
}

export interface RawLines {
  total: number;
  start: number;
  lines: string[];
}

export type GraphDirection = 'out' | 'in' | 'both';

export interface GraphRequest {
  root: number;
  depth: number;
  direction: GraphDirection;
  maxNodes: number;
  groups: string[];
  hideArt: boolean;
  hubLimit: number;
  kinds: RefKind[];
  /** Also follow implied links (files tied only by matching names). */
  implied: boolean;
}

export interface GraphNode {
  sno: number;
  group: string | null;
  name: string | null;
  display: string | null;
  status: RefStatus;
  depth: number;
  inDeg: number;
  outDeg: number;
  capped: boolean;
}

export interface GraphEdge {
  src: number;
  dst: number;
  kind: RefKind;
  paths: string[];
  count: number;
  /** An implied link: why it was made (no reference field holds it). */
  why?: string;
  rule?: string;
}

export interface GraphSlice {
  root: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
  elapsedMs: number;
}

export interface PathRequest {
  from: number;
  to: number;
  /** out: `from` references its way to `to`; in: the reverse; both: links either way round. */
  direction: GraphDirection;
  hideArt: boolean;
  hubLimit: number;
  kinds: RefKind[];
  /** SNOs the chain must not pass through. */
  avoid: number[];
  maxLinks: number;
  /** Also walk implied links (off unless asked). */
  implied?: boolean;
}

export type PathOutcome = 'found' | 'noPath' | 'limit';

export interface PathResult {
  from: number;
  to: number;
  outcome: PathOutcome;
  /** SNOs from `from` to `to`; empty unless found. */
  path: number[];
  /** The chain's nodes in order (depth = position) and the links between them. */
  slice: GraphSlice;
  visited: number;
  hubsSkipped: number;
  elapsedMs: number;
}

export async function resolveEntity(buildId: string, key: string): Promise<number | null> {
  requireTauri();
  return invoke<number | null>('resolve_entity', { buildId, key });
}

export async function entityHeader(buildId: string, sno: number): Promise<EntityHeader | null> {
  requireTauri();
  return invoke<EntityHeader | null>('entity_header', { buildId, sno });
}

export async function entityOutgoing(buildId: string, sno: number): Promise<OutRef[]> {
  requireTauri();
  return invoke<OutRef[]>('entity_outgoing', { buildId, sno });
}

export async function entityIncomingGroups(buildId: string, sno: number): Promise<InGroup[]> {
  requireTauri();
  return invoke<InGroup[]>('entity_incoming_groups', { buildId, sno });
}

export async function entityIncoming(
  buildId: string,
  sno: number,
  kind: RefKind,
  group: string,
  offset: number,
  limit: number,
): Promise<InRef[]> {
  requireTauri();
  return invoke<InRef[]>('entity_incoming', { buildId, sno, kind, group, offset, limit });
}

export async function entityStrings(buildId: string, sno: number): Promise<StringTable[]> {
  requireTauri();
  return invoke<StringTable[]>('entity_strings', { buildId, sno });
}

export async function filesWithString(buildId: string, value: string, limit = 500): Promise<InRef[]> {
  requireTauri();
  return invoke<InRef[]>('files_with_string', { buildId, value, limit });
}

export async function groupCounts(buildId: string): Promise<GroupCount[]> {
  if (!inTauri()) return [];
  return invoke<GroupCount[]>('group_counts', { buildId });
}

export async function jsonChildren(
  buildId: string,
  sno: number,
  pointer: string[],
  opts: { offset?: number; limit?: number; clean?: boolean; depth?: number } = {},
): Promise<JsonChildren> {
  requireTauri();
  return invoke<JsonChildren>('json_children', { buildId, sno, pointer, ...opts });
}

/** The pointer of a GameBalance row (by name) or a MarkerSet marker (by nID) in a file, or null. */
export async function jsonFind(buildId: string, sno: number, at: { row?: string; marker?: number }): Promise<string[] | null> {
  requireTauri();
  return invoke<string[] | null>('json_find', { buildId, sno, row: at.row ?? null, marker: at.marker ?? null });
}

/** One row of a GameBalance table and how many files read it. */
export interface RowIn {
  name: string;
  gbid: number;
  gbType: number;
  files: number;
  refs: number;
}

export async function entityRows(buildId: string, sno: number): Promise<RowIn[]> {
  requireTauri();
  return invoke<RowIn[]>('entity_rows', { buildId, sno });
}

/** The files that read one row of a GameBalance table. */
export async function rowReaders(buildId: string, sno: number, row: string, limit = 500): Promise<InRef[]> {
  requireTauri();
  return invoke<InRef[]>('row_readers', { buildId, sno, row, limit });
}

export async function jsonLines(buildId: string, sno: number, start: number, count: number): Promise<RawLines> {
  requireTauri();
  return invoke<RawLines>('json_lines', { buildId, sno, start, count });
}

export async function graphSlice(buildId: string, request: GraphRequest): Promise<GraphSlice> {
  requireTauri();
  return invoke<GraphSlice>('graph_slice', { buildId, request });
}

/** A shortest reference chain between two SNOs. */
export async function graphPath(buildId: string, request: PathRequest): Promise<PathResult> {
  requireTauri();
  return invoke<PathResult>('graph_path', { buildId, request });
}

/** Asks where to save a PNG, SVG or Markdown file and writes it there. Returns the path, or null when cancelled. */
export interface UserFile {
  name: string;
  text: string;
}

/** Asks for a file to import and returns its text (null when cancelled). The file is only read. */
export async function openUserFile(kind: 'table' | 'text' | 'json'): Promise<UserFile | null> {
  requireTauri();
  return invoke<UserFile | null>('open_user_file', { kind });
}

export async function saveFile(
  bytes: Uint8Array,
  fileName: string,
  kind: 'png' | 'svg' | 'md' | 'csv' | 'json' | 'txt',
): Promise<string | null> {
  requireTauri();
  return invoke<string | null>('save_file', bytes, {
    headers: { 'x-file-name': encodeURIComponent(fileName), 'x-file-kind': kind },
  });
}

/** The graph layout saved for a starting file (see `graph/graphTools.ts` for its shape), or null. */
export async function graphLayoutLoad(buildId: string, sno: number): Promise<unknown> {
  if (!inTauri()) return null;
  return invoke<unknown>('graph_layout_load', { buildId, sno });
}

export async function graphLayoutSave(buildId: string, sno: number, layout: unknown): Promise<void> {
  requireTauri();
  await invoke('graph_layout_save', { buildId, sno, layout });
}

export async function graphLayoutDelete(buildId: string, sno: number): Promise<void> {
  requireTauri();
  await invoke('graph_layout_delete', { buildId, sno });
}

/** Asks where to save a PNG and writes it there. Returns the path, or null when cancelled. */
export async function savePng(bytes: Uint8Array, fileName: string): Promise<string | null> {
  requireTauri();
  return invoke<string | null>('save_png', bytes, { headers: { 'x-file-name': encodeURIComponent(fileName) } });
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface MarkerPlacement {
  nid: number;
  /** The marker's name hash (`dwHash`). */
  hash: number;
  kind: string | null;
  pos: Vec3;
  /** Its conditions, lock and linked markers, when it has any. */
  gates?: MarkerGates | null;
}

/** A marker's lock: how many of which item it needs. */
export interface LockInfo {
  count: number;
  item: RefTarget | null;
  consumed: boolean;
}

/** A marker of the same set that links to this one, with its own gates. */
export interface LinkedMarker {
  nid: number;
  actor: RefTarget | null;
  conditions: [string, RefTarget][];
  lock: LockInfo | null;
  /** 1 = links straight to the marker, 2 = links to one that does, … */
  depth: number;
}

/** What gates a marker: conditions by role, lock, links, and the set's own condition and layer label. */
export interface MarkerGates {
  conditions: [string, RefTarget][];
  lock: LockInfo | null;
  linksTo: number[];
  linkedFrom: LinkedMarker[];
  setCondition: RefTarget | null;
  layer: string | null;
}

export async function markerGates(buildId: string, sno: number, nid: number): Promise<MarkerGates | null> {
  requireTauri();
  return invoke<MarkerGates | null>('marker_gates', { buildId, sno, nid });
}

export interface SetPlacements {
  markerSet: FileBrief;
  /** True when a Subzone lists the set as authored in world coordinates. */
  worldCoords: boolean;
  /** The world of those coordinates, when known. */
  world: number | null;
  markers: MarkerPlacement[];
  error: string | null;
}

export interface GlobalPlacement {
  index: number;
  roles: string[];
  actor: RefTarget | null;
  markerSet: RefTarget | null;
  world: RefTarget | null;
  levelArea: RefTarget | null;
  condition: RefTarget | null;
  pos: Vec3 | null;
  data: string | null;
  /** Where a portal leads. */
  destWorld: RefTarget | null;
  /** Conditions besides the campaign one: [role (visibility / gizmo), Condition file]. */
  conditions: [string, RefTarget][];
}

export interface Placements {
  setsTotal: number;
  setsOffset: number;
  sets: SetPlacements[];
  globalTotal: number;
  global: GlobalPlacement[];
  globalNote: string | null;
  elapsedMs: number;
}

export async function entityPlacements(buildId: string, sno: number, offset = 0, limit = 50): Promise<Placements> {
  requireTauri();
  return invoke<Placements>('entity_placements', { buildId, sno, offset, limit });
}

// ---- Readable logic (M4) ----

export type LogicKind = 'condition' | 'quest' | 'world' | 'inline';
export type EnumSource = 'seed' | 'export' | 'user';

/** One piece of a sentence. */
export type LogicPart =
  | { t: 'text'; text: string }
  | { t: 'value'; text: string }
  | { t: 'link'; link: JsonLink }
  /** A server message: the files sending or listening for it can be listed. */
  | { t: 'message'; text: string }
  | {
      t: 'enum';
      field: string;
      key: string | null;
      value: number;
      name: string | null;
      /** Inferred with less than high confidence: shown with a "?". */
      uncertain: boolean;
      confidence: string | null;
      note: string | null;
      source: EnumSource | null;
    }
  | { t: 'step'; kind: 'phase' | 'callback'; quest: number | null; uid: number; text: string | null };

export interface CondNode {
  ty: string;
  kind: 'all' | 'any' | 'atLeast' | 'not' | 'leaf' | 'ref';
  negate: boolean;
  /** The sentence already reads negatively, so no NOT tag. */
  negationInText: boolean;
  parts: LogicPart[];
  children: CondNode[];
  /** False when the type has no template and is shown by name with its fields. */
  templated: boolean;
  fields: [string, string][];
}

export interface ConditionView {
  roots: CondNode[];
  unknownTypes: string[];
}

export interface QuestCallback {
  uid: number;
  event: LogicPart;
  needed: number;
  filters: LogicPart[][];
  condition: JsonLink | null;
  world: JsonLink | null;
  objective: string | null;
}

export interface CallbackSet {
  uid: number;
  /** Phases this set moves the quest to (empty: left to the server script). */
  goesTo: number[];
  callbacks: QuestCallback[];
}

export interface QuestPhase {
  uid: number;
  kind: LogicPart;
  kindValue: number;
  text: string | null;
  sets: CallbackSet[];
  linkedFrom: number[];
}

export interface QuestFlow {
  startCondition: JsonLink | null;
  requiredQuests: JsonLink[];
  phases: QuestPhase[];
  unknownTypes: string[];
}

export interface PortalIn {
  index: number;
  fromWorld: RefTarget | null;
  levelArea: RefTarget | null;
  actor: RefTarget | null;
  markerSet: RefTarget | null;
  pos: Vec3 | null;
  archetype: JsonLink | null;
  destLevelArea: RefTarget | null;
  destSubzone: RefTarget | null;
  objectiveQuest: RefTarget | null;
  conditions: [string, RefTarget][];
  entrance: number | null;
  arrivals: number[];
}

export interface Arrival {
  index: number;
  actor: RefTarget | null;
  markerSet: RefTarget | null;
  levelArea: RefTarget | null;
  pos: Vec3 | null;
  entrance: number | null;
}

export interface MarkerPortal {
  markerSet: FileBrief;
  nid: number;
  actor: RefTarget | null;
  kind: string | null;
  pos: Vec3 | null;
  worldCoords: boolean;
  /** The world of those coordinates, when known. */
  world?: number | null;
  /** Its conditions, lock and the markers linking to it. */
  gates?: MarkerGates | null;
}

/** A key / sigil list (KeyedDungeonTypes row) whose arDungeons include the world. */
export interface KeyList {
  row: string;
  table: FileBrief;
  dungeons: number;
  sigil: RefTarget | null;
  /** Conditions reading the row, e.g. DungeonStatus_IsKeyActive_*. */
  conditions: FileBrief[];
}

export interface DungeonBadge {
  label: string;
  /** What it was read from. */
  why: string;
}

/** A world's dungeon type: its DungeonArchetypes row, the key lists naming it, and badges. */
export interface DungeonType {
  archetype: JsonLink | null;
  rowPointer: string[] | null;
  seasonal: boolean | null;
  mapIconCondition: RefTarget | null;
  keyLists: KeyList[];
  enabledBy: RefTarget[];
  badges: DungeonBadge[];
}

export interface Entrances {
  portals: PortalIn[];
  arrivals: Arrival[];
  markerPortals: MarkerPortal[];
  referencedBy: InRef[];
  notes: string[];
  dungeon?: DungeonType | null;
}

export interface InlineCondition {
  path: string;
  nodes: CondNode[];
}

export interface InlineConditions {
  inline: InlineCondition[];
  referenced: OutRef[];
  unknownTypes: string[];
}

export type LogicView =
  | ({ kind: 'condition' } & ConditionView)
  | ({ kind: 'quest' } & QuestFlow)
  | ({ kind: 'world' } & Entrances)
  | ({ kind: 'inline' } & InlineConditions);

export interface ConditionEntry {
  sno: number;
  view: ConditionView | null;
  error: string | null;
}

export interface EnumName {
  name: string;
  confidence: string | null;
  note: string | null;
  source: EnumSource;
}

export interface EnumValue {
  value: number;
  current: EnumName;
  /** The inferred or exported name underneath your own. */
  base: EnumName | null;
}

export interface EnumGroup {
  key: string;
  values: EnumValue[];
}

export async function entityLogic(buildId: string, sno: number): Promise<LogicView | null> {
  requireTauri();
  return invoke<LogicView | null>('entity_logic', { buildId, sno });
}

export async function conditionTrees(buildId: string, snos: number[]): Promise<ConditionEntry[]> {
  requireTauri();
  return invoke<ConditionEntry[]>('condition_trees', { buildId, snos });
}

export async function enumTable(buildId: string | null): Promise<EnumGroup[]> {
  if (!inTauri()) return [];
  return invoke<EnumGroup[]>('enum_table', { buildId });
}

/** Names an enum value; an empty name drops yours so the inferred one shows again. */
export async function setEnumName(key: string, value: number, name: string | null, note: string | null = null): Promise<void> {
  requireTauri();
  await invoke('set_enum_name', { key, value, name, note });
}

// ---- Compare noise rules ----

/** A built-in noise rule; `id` is what its switch is stored by (the key, path pattern or rule name). */
export interface NoiseBuiltIn {
  name: string;
  id: string;
  description: string;
}

export interface NoiseUserPathRule {
  name: string;
  pattern: string;
}

/** The user's changes to the built-in noise rules (kept in noise-rules.json in the app data folder). */
export interface NoiseSettings {
  keysOff: string[];
  pathsOff: string[];
  valuesOff: string[];
  keys: string[];
  paths: NoiseUserPathRule[];
}

export interface NoiseView {
  keys: NoiseBuiltIn[];
  paths: NoiseBuiltIn[];
  values: NoiseBuiltIn[];
  settings: NoiseSettings;
  /** The rules key: the plain rules version for the built-in set. */
  key: string;
}

export async function noiseRules(): Promise<NoiseView | null> {
  if (!inTauri()) return null;
  return invoke<NoiseView>('noise_rules');
}

export async function saveNoiseRules(settings: NoiseSettings): Promise<NoiseView> {
  requireTauri();
  return invoke<NoiseView>('noise_rules_save', { settings });
}

// ---- Compare (M3) ----

export type ChangeStatus = 'modified' | 'added' | 'removed' | 'renamed';
export type Verdict = 'real' | 'noise' | 'same';
export type DiffState = 'pending' | 'done' | 'error' | 'none';

export interface CompareSide {
  id: string;
  label: string;
  version: string | null;
}

export interface CompareCounts {
  identical: number;
  modified: number;
  added: number;
  removed: number;
  renamed: number;
  real: number;
  noise: number;
  same: number;
  pending: number;
  errors: number;
}

export interface GroupDelta extends CompareCounts {
  grp: number;
  group: string;
  art: boolean;
}

export interface CompareSummary {
  a: CompareSide;
  b: CompareSide;
  comparedAt: number | null;
  filePassMs: number | null;
  rulesVersion: number;
  rulesOutdated: boolean;
  /** Modified marker sets whose markers haven't been compared yet. */
  markersPending: number;
  totals: CompareCounts;
  groups: GroupDelta[];
}

export interface Change {
  id: number;
  status: ChangeStatus;
  group: string;
  art: boolean;
  name: string;
  snoA: number | null;
  snoB: number | null;
  relpathA: string | null;
  relpathB: string | null;
  sizeA: number | null;
  sizeB: number | null;
  caseOnly: boolean;
  snoChanged: boolean;
  contentSame: boolean;
  diffState: DiffState;
  verdict: Verdict | null;
  nTotal: number | null;
  nNoise: number | null;
  truncated: boolean;
  error: string | null;
}

export interface ChangePage {
  total: number;
  offset: number;
  rows: Change[];
}

export interface ChangeQuery {
  status?: ChangeStatus;
  verdict?: 'real' | 'noise' | 'pending' | 'error';
  group?: string;
  text?: string;
  art?: boolean;
}

export type DiffKind = 'add' | 'del' | 'chg' | 'type';

export interface DiffRow {
  path: string;
  kind: DiffKind;
  old: string;
  new: string;
  noise: string | null;
}

export interface LabelChange {
  label: string;
  old: string | null;
  new: string | null;
}

export interface StringDiff {
  unchanged: number;
  changes: LabelChange[];
}

export interface FileBadge {
  label: string;
  /** What it was read from. */
  why: string;
}

export interface FileBadges {
  badges: FileBadge[];
  /** A Conversation's sound bank (same name), or a sound bank's Conversation. */
  speech: RefTarget | null;
}

export async function entityBadges(buildId: string, sno: number): Promise<FileBadges> {
  requireTauri();
  return invoke<FileBadges>('entity_badges', { buildId, sno });
}

export type HistoryState = 'file' | 'encrypted' | 'notExported' | 'absent';
export type HistoryStatus =
  | 'added'
  | 'removed'
  | 'changed'
  | 'noise'
  | 'formatOnly'
  | 'same'
  | 'renamed'
  | 'encrypted'
  | 'unlocked'
  | 'none';

export interface HistoryPresence {
  build: string;
  label: string;
  version: string | null;
  state: HistoryState;
  sno: number | null;
  group: string | null;
  name: string | null;
  key: string | null;
  snapshotOnly: boolean;
}

export interface HistoryStep {
  from: string;
  to: string;
  status: HistoryStatus;
  renamedFrom: string | null;
  rows: DiffRow[];
  total: number;
  noise: number;
  truncated: boolean;
  strings: StringDiff | null;
  error: string | null;
}

/** One file across every indexed build, oldest first. */
export interface FileHistory {
  sno: number;
  builds: HistoryPresence[];
  steps: HistoryStep[];
}

export async function entityHistory(sno: number): Promise<FileHistory> {
  requireTauri();
  return invoke<FileHistory>('entity_history', { sno });
}

export interface FileCompare {
  change: Change;
  rows: DiffRow[];
  strings: StringDiff | null;
}

export type FieldPhase = 'diffing' | 'markers' | 'done' | 'cancelled';

export interface FieldProgress {
  phase: FieldPhase;
  filesTotal: number;
  filesDone: number;
  bytesTotal: number;
  bytesDone: number;
  errors: number;
  elapsedMs: number;
}

export type CompareEvent =
  | { kind: 'progress'; a: string; b: string; progress: FieldProgress }
  | { kind: 'finished'; a: string; b: string; progress: FieldProgress }
  | { kind: 'failed'; a: string; b: string; error: string };

export interface CompareJob {
  a: string;
  b: string;
  progress: FieldProgress | null;
}

export async function compareSummary(a: string, b: string): Promise<CompareSummary> {
  requireTauri();
  return invoke<CompareSummary>('compare_summary', { a, b });
}

export async function compareChanges(
  a: string,
  b: string,
  query: ChangeQuery,
  offset = 0,
  limit = 200,
): Promise<ChangePage> {
  requireTauri();
  return invoke<ChangePage>('compare_changes', { a, b, query, offset, limit });
}

export interface PatternPart {
  kind: DiffKind;
  /** The last two segments of the field path. */
  path: string;
  /** Cut to 45 characters; empty when grouping by fields only. */
  old: string;
  /** Cut to 70 characters; empty when grouping by fields only. */
  new: string;
}

export interface Pattern {
  signature: string;
  parts: PatternPart[];
  /** Real rows after the first five. */
  more: number;
  files: { id: number; name: string }[];
}

export interface GroupPatterns {
  group: string;
  files: number;
  patterns: Pattern[];
}

export interface PatternReport {
  files: number;
  patterns: number;
  groups: GroupPatterns[];
}

export interface PatternQuery {
  group?: string;
  text?: string;
  art?: boolean;
  fieldsOnly?: boolean;
}

/** The files with real changes grouped by what changed in them (their first five real rows). */
export async function comparePatterns(a: string, b: string, query: PatternQuery): Promise<PatternReport> {
  requireTauri();
  return invoke<PatternReport>('compare_patterns', { a, b, query });
}

export interface NoiseFile {
  id: number;
  name: string;
  group: string;
}

export interface NoisePattern {
  rule: string;
  /** What the rule checks. */
  why: string;
  /** The last two segments of the field path. */
  field: string;
  /** The most common full path, and how many distinct ones the field covers. */
  path: string;
  paths: number;
  files: number;
  /** Files whose only changes are noise (shown as format-only). */
  noiseOnly: number;
  rows: number;
  values: { old: string; new: string; rows: number }[];
  distinctValues: number;
  groups: [string, number][];
  samples: NoiseFile[];
}

export interface NoiseReport {
  files: number;
  rows: number;
  patterns: NoisePattern[];
  /** Files whose field diff was cut at 1,000 rows (counts are lower bounds there). */
  truncatedFiles: number;
}

/** What the noise rules folded away, grouped by rule and field, with counts and sample files. */
export async function compareNoisePatterns(a: string, b: string, query: PatternQuery): Promise<NoiseReport> {
  requireTauri();
  return invoke<NoiseReport>('compare_noise_patterns', { a, b, query });
}

export interface FieldChange {
  path: string;
  /** Empty when the field is new. */
  old: string;
  /** Empty when the field is gone. */
  new: string;
}

export type V3 = [number, number, number];

/** Markers of one kind added or removed, with their positions. */
export interface Placed {
  /** `Group:Name`, or `typeN` for a marker without a file. */
  name: string;
  at: V3[];
}

export interface MarkerChange {
  name: string;
  at: V3;
  /** Where it is in the newer build when it also moved. */
  to: V3 | null;
  rows: FieldChange[];
}

export interface MarkerDiff {
  markersA: number;
  markersB: number;
  moved: number;
  /** The set's own fields (layer conditions and the like). */
  top: FieldChange[];
  added: Placed[];
  removed: Placed[];
  changed: MarkerChange[];
}

export interface MarkerReport {
  compared: number;
  pending: number;
  errors: number;
  gameplay: boolean;
  sets: { id: number; name: string; diff: MarkerDiff }[];
}

export interface MarkerFile {
  pending: boolean;
  error: string | null;
  diff: MarkerDiff;
  /** Entries the gameplay view hides. */
  hidden: number;
}

export interface GmEntry {
  /** Position in its build's arGlobalMarkerActors (shown as #N). */
  index: number;
  markerSet: string | null;
  pathId: number | null;
  actor: string | null;
  world: string | null;
  worldSno: number | null;
  enable: string | null;
  dest: string | null;
  archetype: string | null;
  visibility: string | null;
  gizmo: string | null;
  objective: string | null;
  flags: string | null;
  hiddenIcon: string | null;
  pos: V3 | null;
}

export type GmKind = 'added' | 'removed' | 'changed' | 'other';

export interface GmChange {
  kind: GmKind;
  /** The newer entry (the older one for a removal). */
  entry: GmEntry;
  fields: { field: string; old: string | null; new: string | null }[];
}

export interface GmReport {
  entriesA: number;
  entriesB: number;
  changes: GmChange[];
}

/** Marker sets whose markers changed; gameplay changes only unless `all`. */
export async function compareMarkers(a: string, b: string, all: boolean, text?: string): Promise<MarkerReport> {
  requireTauri();
  return invoke<MarkerReport>('compare_markers', { a, b, all, text: text ?? null });
}

/** The marker comparison of one changed MarkerSet (null for other files). */
export async function compareMarkerFile(a: string, b: string, id: number): Promise<MarkerFile | null> {
  requireTauri();
  return invoke<MarkerFile | null>('compare_marker_file', { a, b, id });
}

/** Every global marker (entrance, waypoint, cache) added, removed or changed. */
export async function compareGlobalMarkers(a: string, b: string): Promise<GmReport> {
  requireTauri();
  return invoke<GmReport>('compare_global_markers', { a, b });
}

export interface GmBrief {
  index: number;
  actor: string | null;
  markerSet: string | null;
  world: string | null;
  worldSno: number | null;
  dest: string | null;
  pos: V3 | null;
}

export interface GmField {
  field: string;
  old: string | null;
  new: string | null;
}

/** Global markers whose compared fields changed the same way (differing values shown as `prefix*` or a count). */
export interface GmPattern {
  signature: string;
  fields: GmField[];
  entries: GmBrief[];
}

/** A marker that didn't change a field most of its siblings changed. */
export interface OddOne {
  entry: GmBrief;
  field: string;
  old: string;
  new: string;
  siblingKey: 'actor' | 'markerSetFamily' | 'dungeonType' | 'sameChange';
  siblingValue: string;
  changed: number;
  siblings: number;
  others: GmBrief[];
  own: GmField[];
}

export interface GmPatterns {
  changed: number;
  patterns: GmPattern[];
  odd: OddOne[];
}

/** Global marker changes grouped by field, with the odd ones out among siblings. */
export async function compareGmPatterns(a: string, b: string, text?: string): Promise<GmPatterns> {
  requireTauri();
  return invoke<GmPatterns>('compare_gm_patterns', { a, b, text: text ?? null });
}

// ---- Watch lists and reference reports (M5) ----

/** A named regular expression over file names (case-insensitive), kept in the app data folder. */
export interface WatchList {
  name: string;
  pattern: string;
}

/** A file in a report; `change` is its change id when it differs between the two builds. */
export interface ReportFile {
  group: string;
  name: string;
  sno: number;
  change: number | null;
}

export interface WatchReport {
  pattern: string;
  matched: number;
  groups: GroupCount[];
  added: ReportFile[];
  real: ReportFile[];
  renamed: ReportFile[];
  /** Modified, not diffed field by field yet. */
  pending: ReportFile[];
  format: number;
  identical: number;
  removed: ReportFile[];
}

export type RefReportKind = 'unreferenced' | 'newlyReferenced' | 'refsChanged' | 'newDangling' | 'unlocked' | 'newlyEncrypted';

export interface ReportTarget {
  sno: number;
  group: string | null;
  name: string | null;
}

export interface RefFile {
  file: ReportFile;
  referrers: number;
  added: ReportTarget[];
  removed: ReportTarget[];
  addedTotal: number;
  removedTotal: number;
  /** For a StringList: the file it names. */
  owner: ReportTarget | null;
  /** Unlocked / newly encrypted: the encryption key's name, where known. */
  key?: string;
}

export interface DanglingTarget {
  target: ReportTarget;
  status: RefStatus;
  sources: ReportFile[];
  sourcesTotal: number;
}

export interface RefReport {
  kind: RefReportKind;
  total: number;
  groups: GroupCount[];
  files: RefFile[];
  dangling: DanglingTarget[];
}

export async function watchLists(): Promise<WatchList[]> {
  requireTauri();
  return invoke<WatchList[]>('watch_lists');
}

/** Adds or replaces a watch list, or removes it when `pattern` is null. Returns the lists. */
export async function setWatchList(name: string, pattern: string | null): Promise<WatchList[]> {
  requireTauri();
  return invoke<WatchList[]>('set_watch_list', { name, pattern });
}

export async function compareWatch(a: string, b: string, pattern: string, art: boolean): Promise<WatchReport> {
  requireTauri();
  return invoke<WatchReport>('compare_watch', { a, b, pattern, art });
}

/** A reference report; `group` limits it to one group of the newer build (lists are capped at 2,000 entries). */
export async function compareRefReport(
  a: string,
  b: string,
  kind: RefReportKind,
  art: boolean,
  group?: string,
): Promise<RefReport> {
  requireTauri();
  return invoke<RefReport>('compare_ref_report', { a, b, kind, art, group: group ?? null });
}

export async function compareFile(a: string, b: string, id: number): Promise<FileCompare | null> {
  requireTauri();
  return invoke<FileCompare | null>('compare_file', { a, b, id });
}

export async function compareChangeFor(a: string, b: string, sno: number): Promise<Change | null> {
  requireTauri();
  return invoke<Change | null>('compare_change_for', { a, b, sno });
}

export async function compareJobs(): Promise<CompareJob[]> {
  if (!inTauri()) return [];
  return invoke<CompareJob[]>('compare_jobs');
}

export async function startCompareFields(a: string, b: string): Promise<void> {
  requireTauri();
  await invoke('start_compare_fields', { a, b });
}

export async function cancelCompareFields(a: string, b: string): Promise<void> {
  requireTauri();
  await invoke('cancel_compare_fields', { a, b });
}

/** Subscribes to field-diff progress for every pair of builds. Returns an unsubscribe function. */
export interface ActivityLine {
  seq: number;
  /** Milliseconds since the Unix epoch. */
  at: number;
  level: 'info' | 'warn' | 'error';
  /** What wrote it: index, compare, doc, graph, places or app. */
  source: string;
  message: string;
}

/** The activity lines the app still keeps (those after `after`, or all of them). */
export async function activityLog(after?: number): Promise<ActivityLine[]> {
  if (!inTauri()) return [];
  return invoke<ActivityLine[]>('activity_log', { after: after ?? null });
}

/** New activity lines, delivered in small batches. */
export async function onActivity(handler: (lines: ActivityLine[]) => void): Promise<() => void> {
  if (!inTauri()) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');
  return listen<ActivityLine[]>('activity', (e) => handler(e.payload));
}

export async function onCompareEvent(handler: (event: CompareEvent) => void): Promise<() => void> {
  if (!inTauri()) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');
  return listen<CompareEvent>('compare-event', (e) => handler(e.payload));
}

// ---- Detective (M5) ----

export interface NeighbourRow {
  sno: number;
  group: string | null;
  /** Empty for encrypted entries. */
  name: string | null;
  /** The exported file, when there is one. */
  file: FileBrief | null;
  encrypted: boolean;
  keyId: string | null;
  /** Not known to the older build given (null when none was given). */
  new: boolean | null;
}

export interface Neighbours {
  center: number;
  rows: NeighbourRow[];
  /** Rows before the center. */
  before: number;
}

export interface ValueFile {
  file: FileBrief;
  /** Fields holding the value, with array indices. */
  paths: string[];
  more: number;
  note: string | null;
}

export interface ValueHits {
  value: string;
  kind: 'integer' | 'float';
  total: number;
  groups: GroupCount[];
  offset: number;
  files: ValueFile[];
}

export interface StatusCount {
  status: RefStatus;
  targets: number;
  references: number;
}

export interface DanglingRow {
  sno: number;
  group: string | null;
  name: string | null;
  status: RefStatus;
  keyId: string | null;
  sources: number;
  sample: FileBrief[];
}

export interface DanglingReport {
  statuses: StatusCount[];
  groups: GroupCount[];
  total: number;
  offset: number;
  rows: DanglingRow[];
}

export interface OrphanGroup {
  group: string;
  orphans: number;
  files: number;
  /** 90 %+ of the group is unreferenced: most likely loaded by type. */
  byType: boolean;
}

export interface Orphans {
  groups: OrphanGroup[];
  total: number;
  offset: number;
  rows: FileBrief[];
}

/** The SNO ids next to `key` (an id, Group/Name or a name); `vs` marks ids an older build doesn't know. */
export async function detectiveNeighbours(
  buildId: string,
  key: string,
  count: number,
  group?: string,
  vs?: string,
): Promise<Neighbours> {
  requireTauri();
  return invoke<Neighbours>('detective_neighbours', { buildId, key, count, group: group ?? null, vs: vs ?? null });
}

export async function detectiveValues(
  buildId: string,
  value: string,
  group: string | undefined,
  offset: number,
  limit: number,
): Promise<ValueHits> {
  requireTauri();
  return invoke<ValueHits>('detective_values', { buildId, value, group: group ?? null, offset, limit });
}

export interface EventCount {
  value: number;
  name: string | null;
  count: number;
}

export interface TriggerRow {
  quest: RefTarget;
  phase: number;
  phaseText: string | null;
  set: number;
  callback: number;
  event: LogicPart;
  eventValue: number;
  needed: number;
  /** The filters that name something, as plain text. */
  param: string;
  filters: LogicPart[][];
  condition: JsonLink | null;
  world: JsonLink | null;
  objective: string | null;
  /** Against the `vs` build. */
  change?: 'new' | 'changed';
}

export interface TriggerCensus {
  quests: number;
  callbacks: number;
  events: EventCount[];
  total: number;
  rows: TriggerRow[];
  removed?: number;
  unknownTypes: string[];
}

/** Quest callbacks by event type (Detective → Triggers); `vs` lists only those new or changed since that build. */
export async function detectiveTriggers(
  buildId: string,
  events: number[],
  param: string | undefined,
  quest: string | undefined,
  vs: string | undefined,
  offset: number,
  limit: number,
): Promise<TriggerCensus> {
  requireTauri();
  return invoke<TriggerCensus>('detective_triggers', {
    buildId,
    events,
    param: param ?? null,
    quest: quest ?? null,
    vs: vs ?? null,
    offset,
    limit,
  });
}

export async function detectiveDangling(
  buildId: string,
  status: string | undefined,
  group: string | undefined,
  text: string | undefined,
  offset: number,
  limit: number,
): Promise<DanglingReport> {
  requireTauri();
  return invoke<DanglingReport>('detective_dangling', {
    buildId,
    status: status ?? null,
    group: group ?? null,
    text: text ?? null,
    offset,
    limit,
  });
}

export async function detectiveOrphans(
  buildId: string,
  group: string | undefined,
  all: boolean,
  offset: number,
  limit: number,
): Promise<Orphans> {
  requireTauri();
  return invoke<Orphans>('detective_orphans', { buildId, group: group ?? null, all, offset, limit });
}

// ---- Designer variables (Detective → Variables) ----

export interface VarFieldValue {
  field: string;
  value: number;
  name: string | null;
  uncertain: boolean;
}

export type VarFlag =
  | { kind: 'unread' }
  | { kind: 'rareReset'; field: string; value: number; count: number }
  | { kind: 'new' }
  | { kind: 'changed'; fields: [string, string, string][] };

export interface VariableRow {
  name: string;
  gbid: number;
  gbType: number;
  table: FileBrief;
  fields: VarFieldValue[];
  resetRefs: [string, string][];
  readers: number;
  readerFiles: FileBrief[];
  flags: VarFlag[];
}

export interface VariablesReport {
  tables: FileBrief[];
  rows: VariableRow[];
  removed: [string, string][];
  vs: boolean;
  elapsedMs: number;
}

export async function detectiveVariables(buildId: string, vs: string | undefined): Promise<VariablesReport> {
  requireTauri();
  return invoke<VariablesReport>('detective_variables', { buildId, vs: vs ?? null });
}

// ---- Text with no sender (Detective → Server text) ----

export interface TextRow {
  list: FileBrief;
  label: string;
  text: string;
  byName: number;
  byHash: number;
  byMessage: number;
  files: number;
  fileList: FileBrief[];
  hashLists: number;
  template: boolean;
  firstBuild: string | null;
}

export interface ServerTextReport {
  lists: { list: FileBrief; labels: number; noSender: number }[];
  rows: TextRow[];
  total: number;
  labels: number;
  earlier: string[];
  elapsedMs: number;
}

export async function detectiveServerText(
  buildId: string,
  q: { text?: string; list?: string; noSender: boolean; templates: boolean; newSince?: string },
  offset: number,
  limit: number,
): Promise<ServerTextReport> {
  requireTauri();
  return invoke<ServerTextReport>('detective_server_text', {
    buildId,
    text: q.text ?? null,
    list: q.list ?? null,
    noSender: q.noSender,
    templates: q.templates,
    newSince: q.newSince ?? null,
    offset,
    limit,
  });
}

// ---- Clock-dependent entries (Detective → Calendar) ----

export type CalKind = 'season' | 'date' | 'event' | 'timer';

export interface CalRow {
  kind: CalKind;
  file: FileBrief;
  row: string | null;
  what: string;
  foundBy: 'season test' | 'name' | 'reset time';
  word: string | null;
  rare: boolean;
  value: number | null;
  usedBy: number;
  usedByFiles: FileBrief[];
}

export interface CalendarReport {
  rows: CalRow[];
  elapsedMs: number;
}

export interface EmoteInfo {
  file: RefTarget;
  power: RefTarget | null;
  /** Quest callbacks that wait for the power. */
  responders: number;
  /** Other files naming the power (animation sets, effects), by group. */
  otherFiles: { group: string; count: number }[];
  /** Hash fields holding the ×33 hash of the emote's or the power's name. */
  hashRefs: number;
}

export interface EmoteStand {
  marker: JsonLink;
  place: RefTarget | null;
  world: number | null;
  pos: [number, number, number] | null;
}

export interface EmoteResponder {
  emote: string;
  power: RefTarget;
  row: TriggerRow;
  stand: EmoteStand[];
  next: { phase: number; text: string | null; objectives: string[] }[];
}

export interface EmotesReport {
  emotes: EmoteInfo[];
  responders: EmoteResponder[];
  gated: { row: TriggerRow; conditionText: string }[];
  elapsedMs: number;
}

export interface ImpliedRow {
  other: RefTarget;
  /** out: this file is the owner (a world and its layer); in: the other file is. */
  direction: 'out' | 'in';
  rule: string;
  why: string;
  confidence: 'exact' | 'prefix' | 'inferred';
}

export async function entityImplied(buildId: string, sno: number): Promise<ImpliedRow[]> {
  requireTauri();
  return invoke<ImpliedRow[]>('entity_implied', { buildId, sno });
}

export interface AreaBuildState {
  build: string;
  label: string;
  version: string | null;
  present: boolean;
  markers: number;
  kinds: [string, number][];
  error: string | null;
}

export interface AreaMarked {
  name: string;
  at: [number, number, number];
  nids: number[];
}

export interface AreaSetStep {
  set: string;
  status: 'same' | 'changed' | 'added' | 'removed';
  markersBefore: number;
  markersAfter: number;
  added: AreaMarked[];
  removed: AreaMarked[];
  moved: number;
  changed: number;
  top: { path: string; old: string; new: string }[];
}

export interface AreaStep {
  from: string;
  to: string;
  status: 'same' | 'changed' | 'appeared' | 'gone' | 'absent';
  summary: string;
  sets: AreaSetStep[];
}

export interface AreaHistory {
  title: string;
  sets: string[];
  builds: AreaBuildState[];
  steps: AreaStep[];
  elapsedMs: number;
}

export type AreaPlace = { set: string } | { scene: string } | { world: number; bounds: [number, number, number, number] };

export async function areaHistory(buildId: string, place: AreaPlace): Promise<AreaHistory> {
  requireTauri();
  return invoke<AreaHistory>('area_history', { buildId, ...place });
}

export interface NearItem {
  target: RefTarget;
  markerSet: RefTarget;
  nid: number;
  p: [number, number, number];
  /** Metres across (x, y). */
  distance: number;
  /** Metres above (+) or below (-) the spot. */
  dz: number;
  /** Degrees counter-clockwise from +x. */
  facing: number;
  layer: string;
  layerOn: boolean;
  chain: string;
  gates: [string, RefTarget][];
}

export interface AlongItem {
  item: NearItem;
  ahead: boolean;
  off: number;
}

export interface NearSpot {
  world: RefTarget | null;
  scene: RefTarget | null;
  at: [number, number, number];
  radius: number;
  areaTitle: string;
  origin: NearItem | null;
  items: NearItem[];
  more: number;
  along: AlongItem[];
  elapsedMs: number;
}

export interface NearQuery {
  world?: number;
  scene?: number;
  at: [number, number, number];
  radius?: number;
  anchorSet?: number;
  anchorNid?: number;
}

export async function mapNearSpot(buildId: string, q: NearQuery): Promise<NearSpot> {
  requireTauri();
  return invoke<NearSpot>('map_near_spot', { buildId, ...q });
}

export interface UnusualCard {
  kind: 'rareField' | 'rareWord' | 'shape';
  big: string;
  sentence: string;
  links: RefTarget[];
  more: number;
  /** rareField: the field path; rareWord: the word; shape: the list's path. */
  key: string;
}

export interface UnusualReport {
  cards: UnusualCard[];
  group: string;
  groupFiles: number;
  siblings: RefTarget[];
  elapsedMs: number;
}

export async function entityUnusual(buildId: string, sno: number): Promise<UnusualReport> {
  requireTauri();
  return invoke<UnusualReport>('entity_unusual', { buildId, sno });
}

export interface VersionInfo {
  nid: number;
  actor: RefTarget | null;
  gates: { role: string; condition: RefTarget }[];
  /** The rule that picks this version, as one sentence. */
  rule: string;
  /** The actor's string list, "Name" first. */
  text: { label: string; text: string }[];
}

export interface VersionsReport {
  groups: { markerSet: RefTarget; pos: [number, number, number]; title: string | null; versions: VersionInfo[] }[];
  setsRead: number;
  setsSkipped: number;
  elapsedMs: number;
}

export async function entityVersions(buildId: string, sno: number): Promise<VersionsReport> {
  requireTauri();
  return invoke<VersionsReport>('entity_versions', { buildId, sno });
}

export type DormantVerdict = 'open' | 'blocked' | 'season' | 'server';

export interface DormantGate {
  /** gizmo, visibility, enable, usable, layer… */
  role: string;
  condition: RefTarget;
  text: string;
  judged: { verdict: DormantVerdict; evidence: string[] };
}

export interface DormantRow {
  /** marker (in a marker set) or global (a global_markers entry). */
  source: 'marker' | 'global';
  actor: RefTarget | null;
  actorType: string | null;
  markerSet: RefTarget | null;
  nid: number | null;
  /** Position in global_markers (#N). */
  index: number | null;
  data: string | null;
  world: RefTarget | null;
  levelArea: RefTarget | null;
  pos: [number, number, number] | null;
  gates: DormantGate[];
  verdict: DormantVerdict;
  evidence: string[];
  /** The marker set, the actor or a condition isn't in the older build. */
  new: boolean;
}

export interface DormantPage {
  rows: DormantRow[];
  total: number;
  /** Rows per verdict, after every filter but the verdict. */
  counts: Partial<Record<DormantVerdict, number>>;
  setsRead: number;
  setsSkipped: number;
  vs: string | null;
  elapsedMs: number;
}

export interface DormantQuery {
  vs?: string;
  verdict?: DormantVerdict;
  newOnly?: boolean;
  watch?: string;
  text?: string;
  offset?: number;
  limit?: number;
}

export async function detectiveDormant(buildId: string, q: DormantQuery): Promise<DormantPage> {
  requireTauri();
  return invoke<DormantPage>('detective_dormant', {
    buildId,
    vs: q.vs ?? null,
    verdict: q.verdict ?? null,
    newOnly: q.newOnly ?? false,
    watch: q.watch ?? null,
    text: q.text ?? null,
    offset: q.offset ?? null,
    limit: q.limit ?? null,
  });
}

export async function detectiveEmotes(buildId: string): Promise<EmotesReport> {
  requireTauri();
  return invoke<EmotesReport>('detective_emotes', { buildId });
}

export type TripwireRule = { rule: 'zero' } | { rule: 'exactly'; count: number } | { rule: 'within'; files: string[] };

/** One kind of fact a tripwire keeps. Every kind names its file by key (Group/Name, a name or an SNO id). */
export type TripwireCheck =
  | { kind: 'refCount'; file: string; rule: TripwireRule }
  | { kind: 'fieldEquals'; file: string; path: string; value: string }
  | { kind: 'rowList'; file: string; row: string; field: string; entries: string[] }
  | { kind: 'logicText'; file: string; text: string }
  | { kind: 'labelCount'; file: string; pattern: string; count: number }
  | { kind: 'fileExists'; file: string; exists: boolean };

export type TripwireKind = TripwireCheck['kind'];

export interface Tripwire {
  id: string;
  check: TripwireCheck;
  note: string;
  created: number;
  createdOn: string | null;
}

export interface TripwireFound {
  holds: boolean;
  text: string;
  values: string[];
}

export interface TripwireRow {
  tripwire: Tripwire;
  sentence: string;
  status: 'changed' | 'stillTrue' | 'unknown';
  found: TripwireFound | null;
  before: TripwireFound | null;
  error: string | null;
}

export interface TripwireReport {
  build: string;
  before: string | null;
  changed: number;
  rows: TripwireRow[];
  elapsedMs: number;
}

export async function tripwiresCheck(buildId?: string, vs?: string): Promise<TripwireReport> {
  requireTauri();
  return invoke<TripwireReport>('tripwires_check', { buildId: buildId ?? null, vs: vs ?? null });
}

export async function tripwireCapture(buildId: string, check: TripwireCheck): Promise<TripwireCheck> {
  requireTauri();
  return invoke<TripwireCheck>('tripwire_capture', { buildId, check });
}

export async function tripwireEvaluate(buildId: string, check: TripwireCheck): Promise<TripwireFound> {
  requireTauri();
  return invoke<TripwireFound>('tripwire_evaluate', { buildId, check });
}

export async function tripwireSave(tripwire: Tripwire): Promise<Tripwire[]> {
  requireTauri();
  return invoke<Tripwire[]>('tripwire_save', { tripwire });
}

export async function tripwireRemove(id: string): Promise<Tripwire[]> {
  requireTauri();
  return invoke<Tripwire[]>('tripwire_remove', { id });
}

/** After an index of the newest build: how many tripwires changed. Returns an unsubscribe function. */
export async function onTripwiresEvent(
  handler: (e: { buildId: string; changed: number; total: number }) => void,
): Promise<() => void> {
  if (!inTauri()) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');
  return listen<{ buildId: string; changed: number; total: number }>('tripwires', (e) => handler(e.payload));
}

export async function detectiveCalendar(buildId: string): Promise<CalendarReport> {
  requireTauri();
  return invoke<CalendarReport>('detective_calendar', { buildId });
}

// ---- your pins ----

/** A file a pin links to. */
export interface PinRef {
  sno: number;
  group: string;
  name: string;
  display?: string | null;
}

/** Where a pin row landed. */
export interface PinSpot {
  kind: 'coordinates' | 'file' | 'stronghold' | 'waypoint' | 'place' | 'actor';
  label: string;
  world: number;
  worldName: string;
  p: [number, number, number];
  target?: PinRef | null;
  links: PinRef[];
}

export interface Pin {
  values: string[];
  /** null while unmatched (the row is kept). */
  spot?: PinSpot | null;
}

export interface PinLayer {
  format?: string;
  /** Empty for a new layer (the save gives it one). */
  id: string;
  name: string;
  on: boolean;
  columns: string[];
  keyColumn: number;
  pins: Pin[];
  colorBy?: number | null;
  labelBy?: number | null;
  connectBy?: number | null;
  created?: number;
}

export interface PinRowMatch {
  row: number;
  query: string;
  status: 'matched' | 'ambiguous' | 'unmatched';
  candidates: PinSpot[];
}

export async function pinsList(): Promise<PinLayer[]> {
  requireTauri();
  return invoke<PinLayer[]>('pins_list');
}

export async function pinsSave(layer: PinLayer): Promise<PinLayer> {
  requireTauri();
  return invoke<PinLayer>('pins_save', { layer });
}

export async function pinsDelete(id: string): Promise<void> {
  requireTauri();
  return invoke<void>('pins_delete', { id });
}

export async function pinsImport(text: string): Promise<PinLayer> {
  requireTauri();
  return invoke<PinLayer>('pins_import', { text });
}

export async function pinsExport(layer: PinLayer): Promise<string> {
  requireTauri();
  return invoke<string>('pins_export', { layer });
}

/** Matches pin keys to spots; `world` places bare coordinates and orders candidates. */
export async function pinsMatch(buildId: string, keys: string[], world?: number | null): Promise<PinRowMatch[]> {
  requireTauri();
  return invoke<PinRowMatch[]>('pins_match', { buildId, keys, world: world ?? null });
}
