import generated from './generated.json';
import type { PromptEntry } from './parse';

/** Registry of versioned system prompts (built from prompts/*.md). Nothing is sent anywhere here. */

export const PROMPT_IDS = [
  'leela-system',
  'quick-cell-interpretation',
  'journey-checkpoint',
  'intent-evolution-analysis',
  'full-participant-report',
  'full-facilitator-report',
  'holistic-journey-synthesis',
  'quality-safety-validation',
] as const;
export type PromptId = (typeof PROMPT_IDS)[number];

const entries = (generated as { prompts: PromptEntry[] }).prompts;

export function getPrompt(id: PromptId): PromptEntry {
  const p = entries.find((e) => e.id === id);
  if (!p) throw new Error(`Prompt ${id} not found`);
  return p;
}

export function listPrompts(): readonly PromptEntry[] {
  return entries;
}

/** Version string recorded in reports: "<task-id>@<version>+leela-system@<version>". */
export function promptVersionTag(id: PromptId): string {
  const sys = getPrompt('leela-system');
  return `${id}@${getPrompt(id).version}+${sys.id}@${sys.version}`;
}
