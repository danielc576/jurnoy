import type { Turn } from '../transcript.ts';
import { isVerbatim } from './text.ts';

/** What the language model returns: only copied spans, never a verdict (threat model T11, T12). */
export interface Extraction {
  disclosures: { kind: 'ai' | 'recording'; turn_index: number; quote: string }[];
  opt_outs: { turn_index: number; quote: string }[];
  opt_out_acknowledgements: { turn_index: number; quote: string }[];
  pitch_after_opt_out: { turn_index: number; quote: string }[];
}

export type LlmOutcome =
  | { status: 'ok'; data: Extraction; model: string; prompt_sha256: string }
  | { status: 'error'; error: string; model: string; prompt_sha256: string }
  | { status: 'not_configured' };

export interface TranscriptExtractor {
  extract(turns: Turn[]): Promise<LlmOutcome>;
}

/** Keep only items whose quote is verbatim in the cited turn and whose turn has the right role. */
export function verifiedItems<T extends { turn_index: number; quote: string }>(items: T[], turns: Turn[], role: Turn['role']): T[] {
  return items.filter((it) => {
    const t = turns[it.turn_index];
    return !!t && t.role === role && isVerbatim(it.quote, t.text);
  });
}

/** True when the model returned something that failed the verbatim check (we then mark the check uncertain). */
export function hasUnverified<T extends { turn_index: number; quote: string }>(items: T[], turns: Turn[], role: Turn['role']): boolean {
  return verifiedItems(items, turns, role).length !== items.length;
}
