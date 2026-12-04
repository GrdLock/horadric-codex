// The Detective tools, grouped for the picker. A new tool adds its id to DETECTIVE_TOOLS, a row in TOOL_INFO and its
// id in one section; DetectivePage renders it.

export const DETECTIVE_TOOLS = ['tripwires', 'near', 'values', 'triggers', 'variables', 'servertext', 'calendar', 'emotes', 'dormant', 'dangling', 'orphans', 'coverage', 'cipher'] as const;
export type DetectiveTool = (typeof DETECTIVE_TOOLS)[number];

export interface ToolInfo {
  label: string;
  /** One line under the label in the picker. */
  hint: string;
}

export const TOOL_INFO: Record<DetectiveTool, ToolInfo> = {
  tripwires: { label: 'Tripwires', hint: 'Facts you asked to hear about when they change' },
  near: { label: 'Nearby IDs', hint: 'Files made around the same time as one file' },
  values: { label: 'Values', hint: 'Every file that holds a number' },
  triggers: { label: 'Triggers', hint: 'What quests wait for, by event' },
  variables: { label: 'Variables', hint: 'The notes the game keeps on a character' },
  servertext: { label: 'Server text', hint: 'Lines nothing in the game files sends' },
  calendar: { label: 'Calendar', hint: 'What depends on the date, season or a timer' },
  emotes: { label: 'Emotes', hint: 'Quest steps that wait for an emote' },
  dormant: { label: 'Dormant interactables', hint: 'Placed things waiting on a condition' },
  dangling: { label: 'Dangling references', hint: 'Links that point at no file' },
  orphans: { label: 'Unreferenced files', hint: 'Files nothing else uses' },
  coverage: { label: 'Map coverage', hint: "Worlds the map can't draw" },
  cipher: { label: 'Cipher bench', hint: 'Test ways of reading the Chat Gem’s codes' },
};

export interface ToolSection {
  id: 'watch' | 'find' | 'check' | 'workbench';
  label: string;
  tools: readonly DetectiveTool[];
}

export const TOOL_SECTIONS: readonly ToolSection[] = [
  { id: 'watch', label: 'Keep watch', tools: ['tripwires'] },
  { id: 'find', label: 'Find', tools: ['near', 'values', 'triggers', 'variables', 'servertext', 'calendar', 'emotes', 'dormant'] },
  { id: 'check', label: 'Check', tools: ['dangling', 'orphans', 'coverage'] },
  { id: 'workbench', label: 'Workbench', tools: ['cipher'] },
];
