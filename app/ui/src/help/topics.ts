// All help topics, keyed by screen: `page.<name>`, `compare.<view>`, `detective.<tool>`, `entity.<tab>` (optionally
// `entity.<tab>.<kind>` for one kind of file). English only for now: another language is a second table with the
// same keys. Examples in topics are invented, never taken from game data.
import { CORE_TOPICS } from './topics/core';
import { FEATURE_TOPICS } from './topics/features';
import { TECH_COMPARE } from './topics/technical-compare';
import { TECH_DETECTIVE } from './topics/technical-detective';
import { TECH_MAP } from './topics/technical-map';
import { TECH_SEARCH } from './topics/technical-search';
import { TECH_WORKBENCH } from './topics/technical-workbench';
import type { HelpTopic, TechTopic } from './types';
import type { HelpRef } from './store';

export const HELP_TOPICS: Record<string, HelpTopic> = { ...CORE_TOPICS, ...FEATURE_TOPICS };

/** Technical tabs, keyed like HELP_TOPICS (a `.kind` key falls back to the plain one the same way). */
export const HELP_TECH: Record<string, TechTopic> = { ...TECH_SEARCH, ...TECH_COMPARE, ...TECH_DETECTIVE, ...TECH_WORKBENCH, ...TECH_MAP };

/** The file kinds whose pages can have their own topics. */
export const ENTITY_KINDS: Record<string, string> = {
  Quest: 'quest',
  Condition: 'condition',
  World: 'world',
  MarkerSet: 'markerset',
};

export function entityKind(group: string | null | undefined): string | undefined {
  return group ? ENTITY_KINDS[group] : undefined;
}

export function resolveTopic(ref: HelpRef | null): HelpTopic | null {
  if (!ref) return null;
  if (ref.kind) {
    const k = HELP_TOPICS[`${ref.key}.${ref.kind}`];
    if (k) return k;
  }
  return HELP_TOPICS[ref.key] ?? null;
}

export function resolveTech(ref: HelpRef | null): TechTopic | null {
  if (!ref) return null;
  if (ref.kind) {
    const k = HELP_TECH[`${ref.key}.${ref.kind}`];
    if (k) return k;
  }
  return HELP_TECH[ref.key] ?? null;
}
