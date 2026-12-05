// Cipher bench recipes as the page edits them (the same shape the Rust engine reads), defaults per method,
// "Try all" helpers, presets and the recipe as one plain sentence.

import { formatCount } from '../../../format';

export type Unit = 'page' | 'paragraph' | 'line' | 'sentence' | 'word' | 'letter' | 'ignore';
export type Take = { kind: 'word' } | { kind: 'firstLetter' } | { kind: 'lastLetter' } | { kind: 'nth'; n: number };
export type Split =
  | { kind: 'asWritten' }
  | { kind: 'pairs' }
  | { kind: 'digits' }
  | { kind: 'whole' }
  | { kind: 'widths'; widths: number[] };
export type Reorder =
  | { kind: 'ascending' }
  | { kind: 'descending' }
  | { kind: 'reverse' }
  | { kind: 'columns'; width: number }
  | { kind: 'rows'; width: number }
  | { kind: 'zigzag'; rails: number };
export type Step =
  | { kind: 'reorder'; how: Reorder[] }
  | { kind: 'add'; k: number[] }
  | { kind: 'multiply'; k: number[] }
  | { kind: 'modulo'; m: number[] }
  | { kind: 'digitSum' }
  | { kind: 'reverseDigits' }
  | { kind: 'gaps' }
  | { kind: 'sums' }
  | { kind: 'flatten' }
  | { kind: 'regroup'; n: number[] }
  | { kind: 'reverseParts' };

export interface BookSettings {
  /** Empty = try every coarse-to-fine naming of the parts. */
  meanings: Unit[][];
  take: Take[];
  base: number[];
  fromEnd: boolean[];
  wrap: number[];
  skipTitles: boolean[];
  skipBlank: boolean[];
  skipPunct: boolean[];
  tolerance: number[];
}
export type CodeValue = 'asIs' | 'digitSum';
export type Combine = 'subtract' | 'add' | 'beaufort';
export interface KeySettings {
  value: CodeValue[];
  combine: Combine[];
  base: number[];
  alphabet: string[];
  wrap: boolean[];
  /** null = try every position. */
  start: number | null;
}
export type SwapMap = 'a1' | 'a0' | 'phoneTaps' | 'phonePos' | 'square5' | 'square6';
export interface SwapSettings {
  map: SwapMap[];
  keyword: string[];
  shift: number[];
  atbash: boolean[];
  wrap: boolean[];
}
export type ListSource =
  | { kind: 'pasted'; text: string }
  | { kind: 'texts' }
  | { kind: 'links'; listGroup: string; itemGroup: string };
export interface ListSettings {
  source: ListSource;
  listPart: number[];
  itemPart: number[];
  base: number[];
  take: Take[];
  order: ('asListed' | 'byName')[];
}
export type NumReading =
  | { kind: 'ascii' }
  | { kind: 'hex' }
  | { kind: 'dates' }
  | { kind: 'times' }
  | { kind: 'coordinates' }
  | { kind: 'fileIds' }
  | { kind: 'colours' }
  | { kind: 'gaps' }
  | { kind: 'sums' }
  | { kind: 'remainder'; m: number };
export interface NumberSettings {
  readings: NumReading[];
}
export type DirUnit = 'clock' | 'compass4' | 'compass8' | 'compass16' | 'degrees';
export type North = 'mapUp' | 'plusX' | 'minusX' | 'plusY' | 'minusY';
export interface Place {
  world: number;
  worldName: string;
  x: number;
  y: number;
}
export interface WalkSettings {
  directionPart: number[];
  distancePart: number[];
  unit: DirUnit[];
  north: North[];
  clockwise: boolean[];
  scale: number[];
  chain: boolean[];
  start: Place | null;
}

export type Method =
  | ({ kind: 'book' } & BookSettings)
  | ({ kind: 'runningKey' } & KeySettings)
  | ({ kind: 'letterSwap' } & SwapSettings)
  | ({ kind: 'listLookup' } & ListSettings)
  | ({ kind: 'numbers' } & NumberSettings)
  | ({ kind: 'mapWalk' } & WalkSettings);
export type MethodKind = Method['kind'];

export type TextKind = 'lore' | 'conversations' | 'quests' | 'items' | 'places' | 'other';
export interface GameText {
  kinds: TextKind[];
  newSince: string | null;
  name: string | null;
  file: string | null;
}
export interface PastedText {
  name: string;
  text: string;
}
export interface Code {
  text: string;
  place?: Place | null;
}
export interface Judge {
  english: boolean;
  names: boolean;
  consistent: boolean;
  controls: number;
}
export interface Recipe {
  codes: Code[];
  split: Split[];
  steps: Step[];
  method: Method;
  text: { game: GameText | null; pasted: PastedText[] };
  judge: Judge;
}

// ---- results (from the engine) ----

export interface Setting {
  label: string;
  value: string;
}
export interface TraceLine {
  code: string;
  piece: string;
  from: string;
}
export interface WalkPlot {
  world: number | null;
  worldName: string | null;
  starts: [number, number][];
  ends: [number, number][];
  crossings: [number, number][];
}
export interface ResultRow {
  score: number;
  readable: number | null;
  fit: number | null;
  names: string[];
  consistent: number | null;
  beatsControl: boolean | null;
  text: string;
  pieces: string[];
  words: boolean;
  settings: Setting[];
  item: string | null;
  trace: TraceLine[];
  plot: WalkPlot | null;
}
export interface RunOutcome {
  versions: number;
  done: number;
  finished: boolean;
  elapsedMs: number;
  texts: number;
  rows: ResultRow[];
  control: { shuffles: number; best: number[]; max: number };
}
export interface Estimate {
  versions: number;
  texts: number;
  letters: number;
  ms: number;
  tooBig: boolean;
}
export type Verdict = 'ruledOut' | 'worthALook';
export interface RunRecord {
  id: string;
  created: number;
  sentence: string;
  recipe: Recipe;
  versions: number;
  done: number;
  finished: boolean;
  elapsedMs: number;
  verdict: Verdict;
  best: number;
  controlMax: number;
  rows: ResultRow[];
}
export interface SavedRecipe {
  id: string;
  name: string;
  custom: boolean;
  recipe: Recipe;
  created?: number;
}
export interface CipherProgress {
  done: number;
  total: number;
  best: number;
}

// ---- choices ----

export const UNITS: { value: Unit; label: string }[] = [
  { value: 'page', label: 'page' },
  { value: 'paragraph', label: 'paragraph' },
  { value: 'line', label: 'line' },
  { value: 'sentence', label: 'sentence' },
  { value: 'word', label: 'word' },
  { value: 'letter', label: 'letter' },
  { value: 'ignore', label: 'ignore it' },
];
export const TAKES: { value: Take; label: string }[] = [
  { value: { kind: 'firstLetter' }, label: 'its first letter' },
  { value: { kind: 'word' }, label: 'the whole word' },
  { value: { kind: 'lastLetter' }, label: 'its last letter' },
  { value: { kind: 'nth', n: 2 }, label: 'its 2nd letter' },
  { value: { kind: 'nth', n: 3 }, label: 'its 3rd letter' },
];
export const SPLITS: { value: Split; label: string }[] = [
  { value: { kind: 'asWritten' }, label: 'at the marks between numbers (12-3-4)' },
  { value: { kind: 'pairs' }, label: 'into pairs of digits' },
  { value: { kind: 'digits' }, label: 'into single digits' },
  { value: { kind: 'whole' }, label: 'not at all (one number)' },
];
export const TEXT_KINDS: { value: TextKind; label: string }[] = [
  { value: 'lore', label: 'Books and lore' },
  { value: 'conversations', label: 'Conversations' },
  { value: 'quests', label: 'Quest text' },
  { value: 'items', label: 'Items and powers' },
  { value: 'places', label: 'Signs, actors and places' },
  { value: 'other', label: 'Other lists' },
];
export const NUM_READINGS: { value: NumReading; label: string }[] = [
  { value: { kind: 'ascii' }, label: 'character codes (ASCII)' },
  { value: { kind: 'hex' }, label: 'hex pairs' },
  { value: { kind: 'dates' }, label: 'dates' },
  { value: { kind: 'times' }, label: 'times' },
  { value: { kind: 'coordinates' }, label: 'map coordinates' },
  { value: { kind: 'fileIds' }, label: 'file ids' },
  { value: { kind: 'colours' }, label: 'colours' },
  { value: { kind: 'gaps' }, label: 'gaps between codes' },
  { value: { kind: 'sums' }, label: 'running sums' },
  { value: { kind: 'remainder', m: 26 }, label: 'remainder after 26' },
  { value: { kind: 'remainder', m: 27 }, label: 'remainder after 27 (0 = space)' },
];
export const SWAP_MAPS: { value: SwapMap; label: string }[] = [
  { value: 'a1', label: 'A = 1, B = 2 …' },
  { value: 'a0', label: 'A = 0, B = 1 …' },
  { value: 'phoneTaps', label: 'phone keypad, taps (222 = C)' },
  { value: 'phonePos', label: 'phone keypad, key then place (23 = C)' },
  { value: 'square5', label: '5 × 5 square, row then column' },
  { value: 'square6', label: '6 × 6 square with digits' },
];
export const REORDERS: { value: Reorder; label: string }[] = [
  { value: { kind: 'ascending' }, label: 'sort smallest first' },
  { value: { kind: 'descending' }, label: 'sort largest first' },
  { value: { kind: 'reverse' }, label: 'reverse the order' },
  { value: { kind: 'columns', width: 3 }, label: 'rows of 3, read by columns' },
  { value: { kind: 'columns', width: 4 }, label: 'rows of 4, read by columns' },
  { value: { kind: 'columns', width: 5 }, label: 'rows of 5, read by columns' },
  { value: { kind: 'rows', width: 3 }, label: 'columns of 3, read by rows' },
  { value: { kind: 'zigzag', rails: 2 }, label: 'zigzag over 2 rails' },
  { value: { kind: 'zigzag', rails: 3 }, label: 'zigzag over 3 rails' },
];

/** A number range as the list of its values. */
export function range(from: number, to: number, step = 1): number[] {
  const out: number[] = [];
  const s = Math.max(Math.abs(step), 1e-9);
  for (let v = Math.min(from, to); v <= Math.max(from, to) + 1e-9 && out.length < 1000; v += s) out.push(Math.round(v * 1000) / 1000);
  return out;
}

export function same<T>(a: T, b: T): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export const METHOD_CARDS: { id: MethodKind | 'reorder' | 'custom'; title: string; hint: string }[] = [
  { id: 'book', title: 'Book cipher', hint: 'Each code points at a place in a text: page, line, word, letter.' },
  { id: 'runningKey', title: 'Running key', hint: 'Each code is mixed with the next letter of a text.' },
  { id: 'letterSwap', title: 'Letter swap', hint: 'Each number stands for a letter (A = 1, keypads, squares), then a shift.' },
  { id: 'reorder', title: 'Reorder first', hint: 'Sort or lay out the codes in a grid, then read them another way.' },
  { id: 'listLookup', title: 'List lookup', hint: 'One part picks a list, the next an item on it.' },
  { id: 'numbers', title: 'Read as numbers', hint: 'Dates, times, coordinates, file ids, characters, colours, gaps.' },
  { id: 'mapWalk', title: 'Map reading', hint: 'Each code is a direction and a distance from a place on the map.' },
  { id: 'custom', title: 'Build your own', hint: 'Chain small steps, then a method, and save it as your own.' },
];

export function defaultMethod(kind: MethodKind): Method {
  switch (kind) {
    case 'book':
      return {
        kind,
        meanings: [['line', 'word', 'letter']],
        take: [{ kind: 'firstLetter' }],
        base: [1],
        fromEnd: [false],
        wrap: [0],
        skipTitles: [false],
        skipBlank: [true],
        skipPunct: [true],
        tolerance: [0],
      };
    case 'runningKey':
      return { kind, value: ['asIs'], combine: ['subtract'], base: [1], alphabet: ['ABCDEFGHIJKLMNOPQRSTUVWXYZ'], wrap: [true], start: null };
    case 'letterSwap':
      return { kind, map: ['a1'], keyword: [''], shift: [0], atbash: [false], wrap: [true] };
    case 'listLookup':
      return { kind, source: { kind: 'pasted', text: '' }, listPart: [0], itemPart: [1], base: [1], take: [{ kind: 'word' }], order: ['asListed'] };
    case 'numbers':
      return { kind, readings: NUM_READINGS.map((r) => r.value) };
    case 'mapWalk':
      return { kind, directionPart: [0], distancePart: [1], unit: ['clock'], north: ['mapUp'], clockwise: [true], scale: [1], chain: [false], start: null };
  }
}

export function newRecipe(): Recipe {
  return {
    codes: [],
    split: [{ kind: 'asWritten' }],
    steps: [],
    method: defaultMethod('book'),
    text: { game: { kinds: ['lore'], newSince: null, name: null, file: null }, pasted: [] },
    judge: { english: true, names: false, consistent: false, controls: 3 },
  };
}

export function usesText(m: Method): boolean {
  return m.kind === 'book' || m.kind === 'runningKey' || (m.kind === 'listLookup' && m.source.kind === 'texts');
}

/** Every setting back to one choice (its first). */
export function singleChoices(r: Recipe): Recipe {
  const one = <T,>(v: T[]): T[] => v.slice(0, 1);
  const m = r.method;
  let method: Method;
  switch (m.kind) {
    case 'book':
      method = {
        ...m,
        meanings: m.meanings.length ? one(m.meanings) : [['line', 'word', 'letter']],
        take: one(m.take),
        base: one(m.base),
        fromEnd: one(m.fromEnd),
        wrap: one(m.wrap),
        skipTitles: one(m.skipTitles),
        skipBlank: one(m.skipBlank),
        skipPunct: one(m.skipPunct),
        tolerance: one(m.tolerance),
      };
      break;
    case 'runningKey':
      method = { ...m, value: one(m.value), combine: one(m.combine), base: one(m.base), alphabet: one(m.alphabet), wrap: one(m.wrap) };
      break;
    case 'letterSwap':
      method = { ...m, map: one(m.map), keyword: one(m.keyword), shift: one(m.shift), atbash: one(m.atbash), wrap: one(m.wrap) };
      break;
    case 'listLookup':
      method = { ...m, listPart: one(m.listPart), itemPart: one(m.itemPart), base: one(m.base), take: one(m.take), order: one(m.order) };
      break;
    case 'numbers':
      method = { ...m, readings: one(m.readings) };
      break;
    case 'mapWalk':
      method = {
        ...m,
        directionPart: one(m.directionPart),
        distancePart: one(m.distancePart),
        unit: one(m.unit),
        north: one(m.north),
        clockwise: one(m.clockwise),
        scale: one(m.scale),
        chain: one(m.chain),
      };
      break;
  }
  return {
    ...r,
    split: one(r.split),
    steps: r.steps.map((s) => ('how' in s ? { ...s, how: one(s.how) } : 'k' in s ? { ...s, k: one(s.k) } : 'm' in s ? { ...s, m: one(s.m) } : 'n' in s ? { ...s, n: one(s.n) } : s)),
    method,
  };
}

/** Every setting to every choice it has. */
export function tryAllOnEverything(r: Recipe): Recipe {
  const m = r.method;
  let method: Method;
  switch (m.kind) {
    case 'book':
      method = {
        ...m,
        meanings: [],
        take: TAKES.map((t) => t.value),
        base: [0, 1],
        fromEnd: [false, true],
        wrap: [0, ...range(30, 80, 10)],
        skipTitles: [false, true],
        skipBlank: [true, false],
        skipPunct: [true, false],
        tolerance: [0, 1],
      };
      break;
    case 'runningKey':
      method = { ...m, value: ['asIs', 'digitSum'], combine: ['subtract', 'add', 'beaufort'], base: [0, 1], wrap: [true, false], start: null };
      break;
    case 'letterSwap':
      method = { ...m, map: SWAP_MAPS.map((s) => s.value), shift: range(0, 25), atbash: [false, true], wrap: [true, false] };
      break;
    case 'listLookup':
      method = { ...m, listPart: [0, 1], itemPart: [1, 0], base: [0, 1], take: TAKES.map((t) => t.value), order: ['asListed', 'byName'] };
      break;
    case 'numbers':
      method = { ...m, readings: NUM_READINGS.map((x) => x.value) };
      break;
    case 'mapWalk':
      method = {
        ...m,
        directionPart: [0, 1],
        distancePart: [1, 0],
        unit: ['clock', 'compass4', 'compass8', 'compass16', 'degrees'],
        north: ['mapUp', 'plusX', 'minusX', 'plusY', 'minusY'],
        clockwise: [true, false],
        scale: [1, 10, 100],
        chain: [false, true],
      };
      break;
  }
  return { ...r, split: SPLITS.map((s) => s.value), method };
}

// ---- reading the codes ----

/** The codes as typed: separated by spaces, commas, semicolons or new lines. */
export function parseCodes(text: string): Code[] {
  return text
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter((t) => /\d/.test(t))
    .map((t) => ({ text: t }));
}

/** What to take from pasted chat lines. */
export interface ChatOptions {
  /** Keep the number before the colon ("99: 123456" → 99:123456, its first part) instead of dropping it. */
  label: boolean;
  /** Also take nine-digit numbers that stand alone on a line. */
  numbers: boolean;
  /** Also take numbers from lines that are neither codes nor the gem's own lines. */
  other: boolean;
  /** Each code once, in the order first seen (the gem prints the same code again on every trigger). */
  once: boolean;
}
export const CHAT_DEFAULTS: ChatOptions = { label: false, numbers: false, other: false, once: true };

/** What an import of chat lines found. */
export interface ChatImport {
  codes: Code[];
  /** Lines that weren't blank. */
  lines: number;
  /** Lines holding a code in the gem's "number: digits" form. */
  codeLines: number;
  /** Lines that are a nine-digit number alone. */
  numberLines: number;
  /** The gem's own lines without a number (Activated, Deactivated, Moo). */
  gemLines: number;
  /** Other lines holding a digit. */
  otherLines: number;
  /** The numbers seen before the colon of code lines, each once. */
  labels: string[];
  /** Codes left out because they were already taken. */
  repeats: number;
}

// A time at the start of a chat line: [12:34], 12:34:56, (9:05 PM).
const CHAT_TIME = /^\s*[[(]?\d{1,2}:\d{2}(?::\d{2})?\s*(?:[AaPp][Mm])?[\])]?\s*/;
// Bracketed tags at the start: [Whisper] [Party] [Chat Gem].
const CHAT_TAG = /^\s*\[[^\]]{1,40}\]\s*/;
// A speaker before a colon: "Name:", "Name#1234:", "From Name:". Only taken when the rest still has text.
const CHAT_SPEAKER = /^\s*(?:from\s+|to\s+)?[^\s:]{1,32}(?:#\d{3,6})?\s*:\s+/i;
// The gem's code form, "{label}: {value}": a short number, a colon, then four or more digits.
const CHAT_CODE = /(?:^|[^\w:])(\d{1,4})\s*:\s*(\d{4,})(?![\w:])/g;
// A nine-digit number alone on its line.
const CHAT_NUMBER = /^\D*?\b(\d{9})\b\D*$/;
// The gem's lines with no number in them.
const CHAT_GEM_LINE = /chat gem (?:de)?activated|^\W*m(?:o){2,}\W*$/i;

/** The start of a chat line with its time, bracketed tags and speaker removed. */
function chatBody(raw: string): string {
  let line = raw;
  for (let i = 0; i < 4; i++) {
    const next = line.replace(CHAT_TIME, '').replace(CHAT_TAG, '');
    if (next === line) break;
    line = next;
  }
  const who = CHAT_SPEAKER.exec(line);
  // a name, not a code's label ("99: 123456")
  if (who && !/^[\s\d.,/|-]+:\s+$/.test(who[0]) && line.slice(who[0].length).trim()) line = line.slice(who[0].length);
  return line;
}

/**
 * Codes from pasted or saved chat lines, such as what the Chat Gem prints. The gem's codes come as
 * "label: digits"; its other lines are the nine-digit numbers and a few fixed messages. The time, bracketed tags
 * and the speaker's name are dropped from the start of each line first.
 */
export function chatCodes(text: string, options: ChatOptions = CHAT_DEFAULTS): ChatImport {
  const out: Code[] = [];
  const seen = new Set<string>();
  const labels: string[] = [];
  const r: ChatImport = { codes: out, lines: 0, codeLines: 0, numberLines: 0, gemLines: 0, otherLines: 0, labels, repeats: 0 };
  const take = (code: string) => {
    if (options.once && seen.has(code)) {
      r.repeats++;
      return;
    }
    seen.add(code);
    out.push({ text: code });
  };
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    r.lines++;
    const line = chatBody(raw);
    const codes = [...line.matchAll(CHAT_CODE)];
    if (codes.length) {
      r.codeLines++;
      for (const m of codes) {
        if (!labels.includes(m[1])) labels.push(m[1]);
        take(options.label ? `${m[1]}:${m[2]}` : m[2]);
      }
      continue;
    }
    const number = CHAT_NUMBER.exec(line);
    if (number) {
      r.numberLines++;
      if (options.numbers) take(number[1]);
      continue;
    }
    if (CHAT_GEM_LINE.test(line)) {
      r.gemLines++;
      continue;
    }
    const pieces = parseCodes(line.replace(/[^\w\s,;.:/|-]/g, ' ')).map((c) => c.text.replace(/^\W+|\W+$/g, '')).filter(Boolean);
    if (!pieces.length) continue;
    r.otherLines++;
    if (options.other) pieces.forEach(take);
  }
  return r;
}

/** What an import found, in one sentence. */
export function chatSummary(f: ChatImport, o: ChatOptions): string {
  if (f.lines === 0) return 'Nothing pasted yet.';
  const n = (count: number, one: string, many = `${one}s`) => `${formatCount(count)} ${count === 1 ? one : many}`;
  const parts: string[] = [];
  if (f.codeLines) parts.push(`${n(f.codeLines, 'code line')}${f.repeats ? ` (${n(f.repeats, 'repeat')} left out)` : ''}`);
  if (f.numberLines) parts.push(`${n(f.numberLines, 'nine-digit number')}${o.numbers ? '' : ' left out'}`);
  if (f.gemLines) parts.push(n(f.gemLines, 'gem line') + ' with no number');
  if (f.otherLines) parts.push(`${n(f.otherLines, 'other line')} with digits${o.other ? '' : ' left out'}`);
  const head = `${n(f.codes.length, 'code')} from ${n(f.lines, 'line')}`;
  const list = f.codes.length ? `: ${f.codes.slice(0, 8).map((c) => c.text).join(' ')}${f.codes.length > 8 ? ' …' : ''}` : '';
  return `${head}${parts.length ? ` (${parts.join(', ')})` : ''}${list}`;
}

/** The parts of one code under a split (same rules as the engine). */
export function splitCode(text: string, split: Split): number[] {
  const digits = text.replace(/\D/g, '');
  switch (split.kind) {
    case 'asWritten':
      return text.split(/\D+/).filter(Boolean).map(Number);
    case 'pairs':
      return (digits.match(/.{1,2}/g) ?? []).map(Number);
    case 'digits':
      return [...digits].map(Number);
    case 'whole':
      return digits ? [Number(digits.slice(-15))] : [];
    case 'widths': {
      const ws = split.widths.filter((w) => w > 0);
      if (!ws.length) return digits ? [Number(digits)] : [];
      const out: number[] = [];
      let at = 0;
      let k = 0;
      while (at < digits.length) {
        const w = Math.min(ws[k % ws.length], digits.length - at);
        out.push(Number(digits.slice(at, at + w)));
        at += w;
        k++;
      }
      return out;
    }
  }
}

// ---- the recipe as one sentence ----

const takeName = (t: Take) =>
  t.kind === 'word' ? 'the word' : t.kind === 'firstLetter' ? 'the first letter' : t.kind === 'lastLetter' ? 'the last letter' : `letter ${t.n}`;

function choices<T>(v: T[], name: (x: T) => string, all?: number): string {
  if (v.length === 0) return 'every choice';
  if (all !== undefined && v.length >= all && all > 1) return `every choice (${v.length})`;
  if (v.length === 1) return name(v[0]);
  if (v.length <= 3) return `${v.slice(0, -1).map(name).join(', ')} or ${name(v[v.length - 1])}`;
  return `${v.length} choices`;
}

function methodSentence(m: Method): string {
  switch (m.kind) {
    case 'book': {
      const parts = m.meanings.length === 0 ? 'every way of naming the parts' : choices(m.meanings, (x) => x.filter((u) => u !== 'ignore').join(' › '));
      return `as a book cipher (${parts}), taking ${choices(m.take, takeName)}, counting from ${choices(m.base, String)} from the ${choices(m.fromEnd, (b) => (b ? 'bottom' : 'top'))}, lines ${choices(m.wrap, (w) => (w === 0 ? 'as stored' : `wrapped at ${w}`))}`;
    }
    case 'runningKey':
      return `as a running key (${choices(m.combine, (c) => (c === 'subtract' ? 'code minus key' : c === 'add' ? 'code plus key' : 'key minus code'))}, A = ${choices(m.base, String)}), the key starting ${m.start === null ? 'at every position' : `at letter ${m.start}`}`;
    case 'letterSwap':
      return `as letters (${choices(m.map, (x) => SWAP_MAPS.find((s) => s.value === x)?.label ?? x)}), shifted by ${choices(m.shift, String, 26)}${m.atbash.includes(true) ? (m.atbash.length > 1 ? ', with and without Atbash' : ', then Atbash') : ''}`;
    case 'listLookup':
      return `by list lookup (part ${choices(m.listPart, (p) => String(p + 1))} picks the list, part ${choices(m.itemPart, (p) => String(p + 1))} the item), taking ${choices(m.take, takeName)}`;
    case 'numbers':
      return `as numbers: ${choices(m.readings, (r) => NUM_READINGS.find((x) => same(x.value, r))?.label ?? r.kind, NUM_READINGS.length)}`;
    case 'mapWalk':
      return `as walks on the map (directions as ${choices(m.unit, (u) => u)}, ${choices(m.scale, (s) => `${s} m`)} a step, ${choices(m.chain, (c) => (c ? 'one after another' : 'each from its own place'))})`;
  }
}

export function sentence(r: Recipe): string {
  const n = r.codes.length;
  const head = `Read ${n} code${n === 1 ? '' : 's'}, split ${choices(r.split, (s) => (s.kind === 'widths' ? `in widths ${s.widths.join(',')}` : (SPLITS.find((x) => same(x.value, s))?.label ?? s.kind)), SPLITS.length)}`;
  const steps = r.steps.length ? `, after ${r.steps.length === 1 ? 'one step' : `${r.steps.length} steps`}` : '';
  let text = '';
  if (usesText(r.method)) {
    const g = r.text.game;
    const kinds = g ? (g.kinds.length ? g.kinds.map((k) => TEXT_KINDS.find((t) => t.value === k)?.label.toLowerCase()).join(', ') : 'all game text') : '';
    const narrowed = g ? [g.newSince ? 'new text only' : '', g.name ? `named like “${g.name}”` : '', g.file ? `only “${g.file}”` : ''].filter(Boolean).join(', ') : '';
    const own = r.text.pasted.length ? `${r.text.pasted.length} text${r.text.pasted.length === 1 ? '' : 's'} of your own` : '';
    text = `, against ${[g ? kinds + (narrowed ? ` (${narrowed})` : '') : '', own].filter(Boolean).join(' and ') || 'no text yet'}`;
  }
  const judges = [r.judge.english && 'reads like English', r.judge.names && 'has names from the build', r.judge.consistent && 'same code, same piece'].filter(Boolean);
  const control = r.judge.controls > 0 ? `, against ${r.judge.controls} shuffled copies` : '';
  return `${head}${steps}, ${methodSentence(r.method)}${text}; judged by ${judges.length ? judges.join(', ') : 'nothing'}${control}.`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return 'under a second';
  const s = Math.round(ms / 1000);
  if (s < 90) return `about ${s} s`;
  const m = Math.round(s / 60);
  if (m < 90) return `about ${m} min`;
  return `about ${Math.round(m / 60)} h`;
}
