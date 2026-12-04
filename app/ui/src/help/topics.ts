// All help topics, keyed by screen: `page.<name>`, `compare.<view>`, `detective.<tool>`, `entity.<tab>` (optionally
// `entity.<tab>.<kind>` for one kind of file). English only for now: another language is a second table with the
// same keys. Examples in topics are invented, never taken from game data.
import { CORE_TOPICS } from './topics/core';
import { FEATURE_TOPICS } from './topics/features';
import type { HelpTopic } from './types';
import type { HelpRef } from './store';

export const HELP_TOPICS: Record<string, HelpTopic> = { ...CORE_TOPICS, ...FEATURE_TOPICS };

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
