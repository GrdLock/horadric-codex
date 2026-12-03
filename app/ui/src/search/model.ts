// The search page's pure logic: categories, merging builds, sorting, export and the recent/saved lists.
import type { FieldFile, FileBrief, Hit, HitKind, SearchScope } from '../api';
import { nameOf } from '../names';
import { plainText } from '../markup';

/** What matched a result: a search scope, or a field query match. */
export type Category = SearchScope | 'fields';

export const CATEGORIES: Category[] = ['names', 'display', 'text', 'ids', 'rows', 'messages', 'missing', 'values', 'fields'];

export const CATEGORY_LABEL: Record<Category, string> = {
  names: 'Internal names',
  display: 'In-game names',
  text: 'Text',
  ids: 'SNO ids',
  rows: 'GBIDs & rows',
  messages: 'Server messages',
  missing: 'Missing SNOs',
  values: 'Hashes & numbers',
  fields: 'Field matches',
};

/** The scopes a search can look through (field queries are their own toggle). */
export const SCOPES: SearchScope[] = ['names', 'display', 'text', 'ids', 'rows', 'messages', 'missing', 'values'];

export function categoryOf(kind: HitKind): SearchScope {
  switch (kind) {
    case 'sno':
      return 'ids';
    case 'name':
    case 'nameContains':
      return 'names';
    case 'display':
      return 'display';
    case 'text':
      return 'text';
    case 'gbid':
    case 'rowName':
      return 'rows';
    case 'message':
      return 'messages';
    case 'missing':
      return 'missing';
    default:
      return 'values';
  }
}

export const KIND_LABEL: Record<HitKind, string> = {
  sno: 'SNO id',
  name: 'Internal name',
  nameContains: 'Internal name',
  display: 'In-game name',
  text: 'Text',
  gbid: 'GBID',
  rowName: 'Row name',
  labelHash: 'Label hash',
  handle: 'Handle',
  number: 'Number',
  float: 'Decimal',
  message: 'Server message',
  missing: 'Missing SNO',
};

/** One row on the page: a search hit or a field match, with the build it came from. */
export interface Row {
  key: string;
  build: string;
  buildLabel: string;
  category: Category;
  /** The badge: "Text · Flavor", "Field match", "Missing SNO". */
  label: string;
  /** The file the row opens (a StringList hit opens its entity). */
  target: FileBrief;
  /** The StringList file a text hit was found in. */
  via: FileBrief | null;
  /** What matched, with \u0002 \u0003 highlight marks. */
  detail: string | null;
  /** Backend order within its build (relevance). */
  rank: number;
  hit?: Hit;
  field?: FieldFile;
}

/** The label a text hit matched ("Flavor: …" → "Flavor"). */
export function matchedLabel(detail: string | null): string | null {
  if (!detail) return null;
  const i = detail.indexOf(': ');
  if (i <= 0 || i > 48) return null;
  const label = detail.slice(0, i);
  return /^[A-Za-z0-9_ ]+$/.test(label) ? label : null;
}

export function hitRow(hit: Hit, build: string, buildLabel: string, rank: number): Row {
  const category = categoryOf(hit.kind);
  let label = KIND_LABEL[hit.kind];
  if (hit.kind === 'text') {
    const l = matchedLabel(hit.detail);
    if (l) label = `Text · ${l}`;
  }
  const missing = hit.kind === 'missing';
  return {
    key: `${build}:${hit.kind}:${hit.file.id}:${hit.file.sno}:${hit.detail ?? ''}:${rank}`,
    build,
    buildLabel,
    category,
    label,
    // a missing SNO opens the file referencing it only from its own link, so the row keeps the SNO
    target: missing ? hit.file : (hit.entity ?? hit.file),
    via: !missing && hit.entity ? hit.file : null,
    detail: hit.detail,
    rank,
    hit,
  };
}

export function fieldRow(f: FieldFile, build: string, buildLabel: string, rank: number): Row {
  const shown = f.matches.map((m) => (m.old !== null ? `${m.path}: ${m.old || '(none)'} → ${m.value || '(removed)'}` : `${m.path} = ${m.value}`));
  if (f.more > 0) shown.push(`+${f.more} more`);
  return {
    key: `${build}:field:${f.file.sno}:${rank}`,
    build,
    buildLabel,
    category: 'fields',
    label: 'Field match',
    target: f.file,
    via: null,
    detail: shown.join(' · '),
    rank,
    field: f,
  };
}

export type SortKey = 'relevance' | 'name' | 'group' | 'sno';

export const SORT_LABEL: Record<SortKey, string> = {
  relevance: 'Relevance',
  name: 'Name',
  group: 'Group',
  sno: 'SNO id',
};

const displayName = (r: Row) => plainText(nameOf(r.target.display, r.target.name, r.target.sno)).toLowerCase();

/** Sorts rows; relevance keeps each build's order and interleaves builds by rank. */
export function sortRows(rows: Row[], key: SortKey): Row[] {
  const out = [...rows];
  const byRank = (a: Row, b: Row) => a.rank - b.rank;
  switch (key) {
    case 'name':
      return out.sort((a, b) => displayName(a).localeCompare(displayName(b)) || byRank(a, b));
    case 'group':
      return out.sort((a, b) => a.target.group.localeCompare(b.target.group) || displayName(a).localeCompare(displayName(b)));
    case 'sno':
      return out.sort((a, b) => a.target.sno - b.target.sno || byRank(a, b));
    default:
      return out.sort(byRank);
  }
}

/** Counts per category and per group. */
export function countBy(rows: Row[]): { categories: Record<Category, number>; groups: Map<string, number> } {
  const categories = Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<Category, number>;
  const groups = new Map<string, number>();
  for (const r of rows) {
    categories[r.category] += 1;
    groups.set(r.target.group, (groups.get(r.target.group) ?? 0) + 1);
  }
  return { categories, groups };
}

export interface Filters {
  categories: Set<Category>;
  groups: Set<string>;
}

export function applyFilters(rows: Row[], f: Filters): Row[] {
  return rows.filter(
    (r) => (f.categories.size === 0 || f.categories.has(r.category)) && (f.groups.size === 0 || f.groups.has(r.target.group)),
  );
}

/** Whether a query reads as a field query: `Group.path`, optionally with an operator, for a known group. */
export function looksLikeFieldQuery(q: string, groups: string[]): boolean {
  const m = /^([A-Za-z0-9_]+)\.([A-Za-z_*][\w*[\].]*)(\s*(=|==|!=|<=|>=|<|>|~)\s*\S.*|\s+(contains\s+\S.*|exists))?$/i.exec(q.trim());
  if (!m) return false;
  if (groups.length === 0) return Boolean(m[3]);
  return groups.some((g) => g.toLowerCase() === m[1].toLowerCase());
}

// ---- export ----

const strip = (s: string | null) => (s ?? '').replace(/[\u0002\u0003]/g, '');

function exportColumns(rows: Row[]): { head: string[]; cells: (r: Row) => string[] } {
  const builds = new Set(rows.map((r) => r.build)).size > 1;
  const head = [...(builds ? ['Build'] : []), 'Match', 'Group', 'Name', 'In-game name', 'SNO', 'Detail', 'Found in'];
  return {
    head,
    cells: (r) => [
      ...(builds ? [r.buildLabel] : []),
      r.label,
      r.target.group,
      r.target.name,
      plainText(r.target.display ?? ''),
      String(r.target.sno),
      strip(r.detail),
      r.via ? `${r.via.group}/${r.via.name}` : '',
    ],
  };
}

export function toCsv(rows: Row[]): string {
  const { head, cells } = exportColumns(rows);
  const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [head, ...rows.map(cells)].map((line) => line.map(esc).join(',')).join('\r\n') + '\r\n';
}

export function toMarkdown(rows: Row[], title: string): string {
  const { head, cells } = exportColumns(rows);
  const esc = (v: string) => v.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const lines = [
    `## ${title}`,
    '',
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${cells(r).map(esc).join(' | ')} |`),
  ];
  return lines.join('\n') + '\n';
}

// ---- recent and saved searches (per viewer, in localStorage) ----

export interface SavedSearch {
  q: string;
  at: number;
}

const RECENT_KEY = 'hc.search.recent';
const SAVED_KEY = 'hc.search.saved';
const RECENT_MAX = 15;

function readList(key: string): SavedSearch[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is SavedSearch => typeof x?.q === 'string') : [];
  } catch {
    return [];
  }
}

function writeList(key: string, list: SavedSearch[]) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // storage blocked: the lists just don't persist
  }
}

export const recentSearches = () => readList(RECENT_KEY);
export const savedSearches = () => readList(SAVED_KEY);

export function rememberSearch(q: string): SavedSearch[] {
  const t = q.trim();
  if (!t) return recentSearches();
  const next = [{ q: t, at: Date.now() }, ...recentSearches().filter((s) => s.q !== t)].slice(0, RECENT_MAX);
  writeList(RECENT_KEY, next);
  return next;
}

export function forgetRecent(q: string): SavedSearch[] {
  const next = recentSearches().filter((s) => s.q !== q);
  writeList(RECENT_KEY, next);
  return next;
}

export function toggleSaved(q: string): SavedSearch[] {
  const t = q.trim();
  const list = savedSearches();
  const next = list.some((s) => s.q === t) ? list.filter((s) => s.q !== t) : [{ q: t, at: Date.now() }, ...list];
  writeList(SAVED_KEY, next);
  return next;
}
