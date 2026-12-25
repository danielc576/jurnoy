import type { DisclosureCheck, DisclosurePart, CheckResult } from '../receipt.ts';
import type { Turn } from '../transcript.ts';
import { round2 } from '../transcript.ts';
import { findPhrase, sentenceAround } from './text.ts';
import { verifiedItems, type LlmOutcome } from './llm.ts';

export const DISCLOSURE_WINDOW_S = 30;

export const AI_PHRASES = [
  'ai assistant', 'artificial intelligence', 'virtual assistant', 'automated assistant', 'an ai', 'ai agent',
  'digital assistant', 'ai powered assistant', 'ai voice', 'ai receptionist', 'automated system',
];
export const RECORDING_PHRASES = [
  'recorded line', 'this call is recorded', 'this call may be recorded', 'call is being recorded', 'being recorded',
  'recording this call', 'call may be monitored or recorded', 'call will be recorded', 'is recorded',
];

function rulePart(turns: Turn[], phrases: string[]): DisclosurePart | null {
  for (const t of turns) {
    const hit = findPhrase(t.text, phrases);
    if (hit) {
      return { result: 'pass', finding: { at_s: round2(t.start_s), quote: sentenceAround(t.text, hit.start, hit.end), method: 'rule' } };
    }
  }
  return null;
}

function llmPart(kind: 'ai' | 'recording', turns: Turn[], early: Turn[], llm: LlmOutcome): DisclosurePart {
  if (llm.status === 'not_configured') {
    return { result: 'fail', note: 'No disclosure phrase found in the agent\u2019s first 30 seconds (phrase list only; the AI check is not configured).' };
  }
  if (llm.status === 'error') {
    return { result: 'uncertain', note: 'No disclosure phrase found and the AI check failed; needs a human look.' };
  }
  const items = verifiedItems(llm.data.disclosures.filter((d) => d.kind === kind), turns, 'agent')
    .filter((d) => early.includes(turns[d.turn_index]!));
  const first = items.sort((a, b) => turns[a.turn_index]!.start_s - turns[b.turn_index]!.start_s)[0];
  if (first) {
    return { result: 'pass', finding: { at_s: round2(turns[first.turn_index]!.start_s), quote: first.quote, method: 'llm' } };
  }
  const unverified = llm.data.disclosures.filter((d) => d.kind === kind).length > 0;
  return unverified
    ? { result: 'uncertain', note: 'The AI check returned a quote that is not in the transcript; needs a human look.' }
    : { result: 'fail', note: 'No disclosure found in the agent\u2019s first 30 seconds.' };
}

export function checkDisclosure(
  turns: Turn[],
  opts: { aiPhrases?: string[]; recordingPhrases?: string[]; recordingNoticeRequired: boolean; requiredBy?: string | null },
  llm: LlmOutcome,
): DisclosureCheck {
  const early = turns.filter((t) => t.role === 'agent' && t.start_s <= DISCLOSURE_WINDOW_S);
  const aiPhrases = [...(opts.aiPhrases ?? []), ...AI_PHRASES];
  const recPhrases = [...(opts.recordingPhrases ?? []), ...RECORDING_PHRASES];

  const ai = rulePart(early, aiPhrases) ?? llmPart('ai', turns, early, llm);
  const recording: DisclosurePart = opts.recordingNoticeRequired
    ? rulePart(early, recPhrases) ?? llmPart('recording', turns, early, llm)
    : { result: 'pass', note: 'Recording notice marked not required in client settings.' };

  const parts: CheckResult[] = [ai.result, recording.result];
  const result: CheckResult = parts.includes('fail') ? 'fail' : parts.includes('uncertain') ? 'uncertain' : 'pass';

  // Best practice (and California AB 2905 "at the start"): the AI notice is in the agent's first turn, before any question.
  const flags: string[] = [];
  const agentTurns = turns.filter((t) => t.role === 'agent');
  if (ai.finding && agentTurns.length) {
    const firstAgent = agentTurns[0]!;
    if (ai.finding.at_s > firstAgent.start_s + 0.01) flags.push('ai_not_in_first_turn');
    const askedFirst = agentTurns.some((t) => t.start_s < ai.finding!.at_s - 0.01 && t.text.includes('?'));
    if (askedFirst) flags.push('question_before_ai_disclosure');
  }
  return { result, ai, recording, flags, recording_required_by: opts.recordingNoticeRequired ? (opts.requiredBy ?? 'client_setting') : null };
}
