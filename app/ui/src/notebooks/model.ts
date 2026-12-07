// Notebooks: an ordered list of blocks (notes, file cards, snippets, diffs, logic, images) written up as plain
// CommonMark, which reads well on Discord, GitHub and forums alike. Stored by the app in its data folder.

import { nameOf } from '../names';
import { CREDIT_MARKDOWN } from '../community/credit';

export interface BlockSource {
  build: string;
  buildLabel?: string;
  sno?: number;
}

interface BlockBase {
  id: string;
  source?: BlockSource;
}

export interface TextBlock extends BlockBase {
  type: 'text';
  text: string;
}

export interface FileBlock extends BlockBase {
  type: 'file';
  build: string;
  buildLabel: string;
  sno: number;
  group: string | null;
  name: string | null;
  display: string | null;
  note: string;
}

export interface CodeBlock extends BlockBase {
  type: 'code';
  language: string;
  code: string;
  caption: string;
}

export interface DiffLine {
  kind: 'add' | 'del' | 'chg' | 'type';
  path: string;
  old: string;
  new: string;
}

export interface DiffBlock extends BlockBase {
  type: 'diff';
  title: string;
  rows: DiffLine[];
  /** Rows left out when the block was made (only the first ones are kept). */
  more: number;
}

export interface LogicBlock extends BlockBase {
  type: 'logic';
  title: string;
  text: string;
}

export interface ImageBlock extends BlockBase {
  type: 'image';
  /** `img-<n>.png` in the notebook's folder. */
  image: string;
  caption: string;
  width: number;
  height: number;
}

export type Block = TextBlock | FileBlock | CodeBlock | DiffBlock | LogicBlock | ImageBlock;
export type BlockType = Block['type'];

/** A block before it gets an id (and, for images, before its picture is stored). */
export type NewBlock =
  | Omit<TextBlock, 'id'>
  | Omit<FileBlock, 'id'>
  | Omit<CodeBlock, 'id'>
  | Omit<DiffBlock, 'id'>
  | Omit<LogicBlock, 'id'>
  | (Omit<ImageBlock, 'id' | 'image'> & { png: Uint8Array });

export interface Notebook {
  version: 1;
  id: string;
  title: string;
  created: number;
  updated: number;
  blocks: Block[];
}

export interface NotebookInfo {
  id: string;
  title: string;
  updated: number;
  blocks: number;
}

/** Diff blocks keep this many rows (a write-up rarely needs more). */
export const MAX_DIFF_ROWS = 200;

let counter = 0;
export function newId(prefix: string, now = Date.now()): string {
  counter = (counter + 1) % 1296;
  return `${prefix}-${now.toString(36)}-${counter.toString(36).padStart(2, '0')}`;
}

export function emptyNotebook(title: string, now = Date.now()): Notebook {
  return { version: 1, id: newId('nb', now), title, created: now, updated: now, blocks: [] };
}

/** A notebook read back from disk, or null when it isn't one. */
export function readNotebook(value: unknown): Notebook | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<Notebook>;
  if (typeof v.id !== 'string' || typeof v.title !== 'string' || !Array.isArray(v.blocks)) return null;
  return {
    version: 1,
    id: v.id,
    title: v.title,
    created: v.created ?? 0,
    updated: v.updated ?? 0,
    blocks: v.blocks.filter((b): b is Block => !!b && typeof b === 'object' && typeof (b as Block).type === 'string'),
  };
}

export const BLOCK_LABEL: Record<BlockType, string> = {
  text: 'Note',
  file: 'File',
  code: 'Snippet',
  diff: 'Diff',
  logic: 'Logic',
  image: 'Image',
};

/** A code fence longer than any run of backticks inside the text. */
export function fenceFor(text: string): string {
  let longest = 0;
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return '`'.repeat(Math.max(3, longest + 1));
}

function fenced(text: string, language = ''): string {
  const fence = fenceFor(text);
  return `${fence}${language}\n${text.replace(/\n+$/, '')}\n${fence}`;
}

/** Text that reads literally inside Markdown emphasis or a table (`*`, `_` and backticks escaped). */
function inline(text: string): string {
  return text.replace(/([\\`*_[\]<>])/g, '\\$1');
}

/** One-line values in diffs: newlines shown as ⏎ so each row stays one line. */
function oneLine(text: string): string {
  return text.replace(/\r?\n/g, ' ⏎ ');
}

export type ImageMode =
  /** Copying to the clipboard: images can't travel, so they're named instead. */
  | 'note'
  /** Saving a .md file: images are linked from the folder written next to it. */
  | 'folder';

export const IMAGES_PLACEHOLDER = '{{images}}/';

export function blockMarkdown(block: Block, images: ImageMode = 'note'): string {
  switch (block.type) {
    case 'text':
      return block.text.trim();
    case 'file': {
      const title = nameOf(block.display, block.name, block.sno);
      const path = `${block.group ?? '?'}/${block.name ?? '?'}`;
      const head = `**${inline(title)}** · \`${path}\` · SNO ${block.sno} · ${inline(block.buildLabel)}`;
      return block.note.trim() ? `${head}\n${block.note.trim()}` : head;
    }
    case 'code': {
      const caption = block.caption.trim() ? `${block.caption.trim()}\n` : '';
      return `${caption}${fenced(block.code, block.language.trim())}`;
    }
    case 'diff': {
      const lines: string[] = [];
      for (const r of block.rows) {
        const path = r.path || '(root)';
        if (r.kind !== 'add') lines.push(`- ${path}: ${oneLine(r.old)}`);
        if (r.kind !== 'del') lines.push(`+ ${path}: ${oneLine(r.new)}`);
      }
      if (block.more > 0) lines.push(`# … and ${block.more} more`);
      const title = block.title.trim() ? `**${inline(block.title.trim())}**\n` : '';
      return `${title}${fenced(lines.join('\n'), 'diff')}`;
    }
    case 'logic': {
      const title = block.title.trim() ? `**${inline(block.title.trim())}**\n` : '';
      return `${title}${fenced(block.text, 'text')}`;
    }
    case 'image': {
      const caption = block.caption.trim() || 'Image';
      if (images === 'folder') return `![${inline(caption)}](${IMAGES_PLACEHOLDER}${block.image})`;
      return `*[Image: ${inline(caption)}. Save the notebook as a .md file to keep its images.]*`;
    }
  }
}

/** The whole notebook: the title as a heading, then each block, then (with `credit`) the credit line in italics. */
export function notebookParts(nb: Notebook, images: ImageMode = 'note', credit = false): string[] {
  return [
    `# ${nb.title.trim() || 'Untitled'}`,
    ...nb.blocks.map((b) => blockMarkdown(b, images)).filter((t) => t.length > 0),
    ...(credit ? [CREDIT_MARKDOWN] : []),
  ];
}

export function notebookMarkdown(nb: Notebook, images: ImageMode = 'note', credit = false): string {
  return `${notebookParts(nb, images, credit).join('\n\n')}\n`;
}

const FENCE = /^(`{3,})(.*)$/;
type OpenFence = { fence: string; head: string } | null;
const NL = '\n';

/** Cuts one part that's too long at line ends; a code fence cut in two is closed and opened again. */
function splitPart(text: string, limit: number): string[] {
  const out: string[] = [];
  let open: OpenFence = null;
  let cur: string[] = [];
  let len = 0;
  const hasContent = () => cur.length > (open ? 1 : 0);
  const push = () => {
    const body = cur.join(NL);
    out.push(open ? `${body}${NL}${open.fence}` : body);
    cur = open ? [open.head] : [];
    len = open ? open.head.length : 0;
  };
  const add = (line: string) => {
    len += (cur.length ? 1 : 0) + line.length;
    cur.push(line);
  };
  for (const raw of text.split(NL)) {
    const m = FENCE.exec(raw);
    const closes: boolean = !!open && !!m && m[1] === open.fence && m[2].trim() === '';
    const after: OpenFence = closes ? null : (open ?? (m ? { fence: m[1], head: raw } : null));
    // room for the closing fence a cut would need
    const reserve = after ? after.fence.length + 1 : 0;
    const cost = (line: string) => len + (cur.length ? 1 : 0) + line.length + reserve;
    if (cost(raw) > limit && hasContent()) push();
    let line = raw;
    // a single line longer than the limit is cut by characters
    while (cost(line) > limit) {
      const room = Math.max(1, limit - len - (cur.length ? 1 : 0) - reserve);
      add(line.slice(0, room));
      line = line.slice(room);
      push();
    }
    add(line);
    open = after;
  }
  if (hasContent() || !open) out.push(cur.join(NL));
  return out.filter((p) => p.trim().length > 0);
}

/**
 * Posts of at most `limit` characters: whole parts (the title, then each block) packed together, and a part that
 * is too long on its own cut at line ends, keeping code fences balanced.
 */
export function splitPosts(parts: string[], limit: number): string[] {
  const max = Math.max(200, Math.floor(limit));
  const posts: string[] = [];
  let current = '';
  for (const part of parts) {
    const pieces = part.length > max ? splitPart(part, max) : [part];
    for (const piece of pieces) {
      const joined = current ? `${current}\n\n${piece}` : piece;
      if (joined.length <= max) current = joined;
      else {
        if (current) posts.push(current);
        current = piece;
      }
    }
  }
  if (current) posts.push(current);
  return posts;
}
