// "Explain this screen": the shape of a help topic and of a glossary entry.
//
// Topic text can mark glossary terms with [[term-id]] or [[term-id|shown text]]; the panel underlines them through
// <Term>. Nothing else is scanned for terms.

export interface HelpTopic {
  /** The screen's name as the panel heading shows it. */
  title: string;
  /** What you're looking at (1-3 bullets). */
  looking: string[];
  /** What you can do here (1-3 bullets). */
  can: string[];
  /** What it can tell you (1-3 bullets). */
  tells: string[];
  /** Try this: one concrete thing to click. `target` names the control's `data-help` attribute. */
  tryThis: { text: string; target?: string };
}

/**
 * The Technical tab: how a data screen gets what it shows, for dataminers. Text may mark glossary terms like topics do,
 * and put field, file, table and group names in `backticks` (shown as code).
 */
export interface TechTopic {
  /** Where the data comes from: export files and fields, index tables, the install. */
  source: string[];
  /** How the pieces are joined: references, hashes, names, positions. */
  links: string[];
  /** How it decides: the rules behind each verdict, status, count or order. */
  rules: string[];
  /** What it can't see, what is inferred, known gaps. */
  limits: string[];
}

export interface GlossaryEntry {
  /** The word as written. */
  term: string;
  /** One line, shown on hover. */
  short: string;
}

/** The longest a topic may run, in words (all four blocks and the title). */
export const HELP_MAX_WORDS = 140;
/** The most bullets in one block. */
export const HELP_MAX_BULLETS = 3;

/** Words in a piece of topic text, counting a [[term|text]] mark as its shown text. */
export function wordCount(text: string): number {
  const plain = text.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, id: string, shown?: string) => shown ?? id);
  return plain.split(/\s+/).filter(Boolean).length;
}

export function topicWords(t: HelpTopic): number {
  return [t.title, ...t.looking, ...t.can, ...t.tells, t.tryThis.text].reduce((n, s) => n + wordCount(s), 0);
}

/** The longest a technical topic may run, in words (all four blocks). */
export const TECH_MAX_WORDS = 420;
/** The most bullets in one technical block. */
export const TECH_MAX_BULLETS = 6;

export function techWords(t: TechTopic): number {
  return [...t.source, ...t.links, ...t.rules, ...t.limits].reduce((n, s) => n + wordCount(s.replace(/`/g, '')), 0);
}
