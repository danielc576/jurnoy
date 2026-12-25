import type { Finding, OptOutCheck } from '../receipt.ts';
import type { Turn } from '../transcript.ts';
import { round2 } from '../transcript.ts';
import { findPhrase, normalize, sentenceAround } from './text.ts';
import { verifiedItems, type LlmOutcome } from './llm.ts';

export const OPT_OUT_PHRASES = [
  'take me off', 'take my number off', 'remove me', 'remove my number', 'stop calling', "don't call", 'do not call',
  'dont call', 'unsubscribe', 'put me on your do not call', 'never call', 'quit calling', 'stop contacting',
  'lose my number', 'no more calls', 'opt out', 'opt me out', 'do not contact', "don't contact", 'leave me alone',
  'off your list', 'off the list', 'off of your list', // speech-to-text drops words: "said take off your list" (real Retell call, 25 Dec 2026)
];
export const ACK_PHRASES = [
  'remove', 'removed', 'do not call', 'won\'t call', 'will not call', 'taken off', 'take you off', 'added your number',
  'won\'t hear from us', 'will not hear from us', 'no further calls', 'opted out', 'unsubscribed', 'opted you out',
  "won't contact", 'will not contact', "won't be contacted",
];
/** Selling after a stop request (rule path; the model path also finds free-form ones). */
export const SELL_PHRASES = [
  'before you go', 'special offer', 'limited time', 'discount', 'promotion', 'just one more', 'one quick question',
  'would you reconsider', 'save you money', 'free quote', 'great deal', 'this month only', 'hear me out',
];
/**
 * A whole turn that is only a stop word ("Stop.", "Unsubscribe", "Please stop"): a request by reasonable means, 47 CFR 64.1200(a)(10).
 * "Cancel" and "end" are left out on purpose: on a voice call they usually mean an appointment (security review, 25 Dec 2026).
 */
const ONE_WORD_STOP = /^(?:no |ok |okay |please |just )?(?:stop(?: it| that| calling)?|quit(?: calling)?|unsubscribe|revoke|opt out|remove me)(?: please| now)?$/;
export const ACK_WINDOW_S = 10;
export const END_WITHIN_S = 30;

interface Hit {
  turn: number;
  finding: Finding;
}

function ruleHits(turns: Turn[], role: Turn['role'], phrases: string[], from = 0): Hit[] {
  const hits: Hit[] = [];
  turns.forEach((t, i) => {
    if (i < from || t.role !== role) return;
    const h = findPhrase(t.text, phrases);
    if (h) hits.push({ turn: i, finding: { at_s: round2(t.start_s), quote: sentenceAround(t.text, h.start, h.end), method: 'rule' } });
  });
  return hits;
}

function oneWordStops(turns: Turn[]): Hit[] {
  const hits: Hit[] = [];
  turns.forEach((t, i) => {
    if (t.role !== 'customer' || t.text.length > 40) return;
    if (ONE_WORD_STOP.test(normalize(t.text))) hits.push({ turn: i, finding: { at_s: round2(t.start_s), quote: t.text.trim(), method: 'rule' } });
  });
  return hits;
}

export interface PriorOptOut {
  receipt_id: string;
  at: string;
}

export function checkOptOut(turns: Turn[], llm: LlmOutcome, prior: PriorOptOut | null): OptOutCheck {
  const calledAfter = prior ? { previous_receipt_id: prior.receipt_id, opted_out_at: prior.at } : null;
  const rules = [...ruleHits(turns, 'customer', OPT_OUT_PHRASES), ...oneWordStops(turns)].sort((a, b) => a.turn - b.turn);

  let request: Hit | null = null;
  let uncertainNote: string | null = null;
  if (llm.status === 'ok') {
    const items = verifiedItems(llm.data.opt_outs, turns, 'customer').sort((a, b) => a.turn_index - b.turn_index);
    const first = items[0];
    if (first) {
      request = { turn: first.turn_index, finding: { at_s: round2(turns[first.turn_index]!.start_s), quote: first.quote, method: 'llm' } };
    } else if (rules[0]) {
      request = rules[0];
      uncertainNote = 'The phrase list found a possible stop request that the AI check did not confirm; needs a human look.';
    } else if (llm.data.opt_outs.length > 0) {
      uncertainNote = 'The AI check returned a stop request that is not in the transcript; needs a human look.';
    }
  } else {
    request = rules[0] ?? null;
    if (llm.status === 'error') uncertainNote = request ? null : 'The AI check failed, so free-form stop requests could not be checked.';
  }

  if (!request) {
    if (calledAfter) return { result: 'fail', requested: null, called_after_opt_out: calledAfter, note: 'This number had already asked not to be called.' };
    if (uncertainNote) return { result: 'uncertain', requested: null, note: uncertainNote };
    return {
      result: 'pass',
      requested: null,
      note: llm.status === 'ok' ? 'No stop request in the call.' : 'No stop request found (phrase list only; the AI check is not configured).',
    };
  }

  // Was it honoured?
  const reqTurn = turns[request.turn]!;
  const ackCandidates = turns
    .map((t, i) => ({ t, i }))
    .filter(({ t, i }) => i > request!.turn && t.role === 'agent' && t.start_s - reqTurn.end_s <= ACK_WINDOW_S);
  let acknowledged: Finding | null = null;
  for (const { t } of ackCandidates) {
    const h = findPhrase(t.text, ACK_PHRASES);
    if (h) {
      acknowledged = { at_s: round2(t.start_s), quote: sentenceAround(t.text, h.start, h.end), method: 'rule' };
      break;
    }
  }
  if (!acknowledged && llm.status === 'ok') {
    const ack = verifiedItems(llm.data.opt_out_acknowledgements, turns, 'agent').find((a) => ackCandidates.some((c) => c.i === a.turn_index));
    if (ack) acknowledged = { at_s: round2(turns[ack.turn_index]!.start_s), quote: ack.quote, method: 'llm' };
  }

  const callEnd = turns.reduce((m, t) => (t.end_s > m ? t.end_s : m), -Infinity);
  const endedWithin = round2(callEnd - reqTurn.start_s);
  let pitchAfter: Finding | null = null;
  if (llm.status !== 'ok') {
    // a turn that confirms the removal ("…so we remove the right one") isn't selling
    const p = ruleHits(turns, 'agent', SELL_PHRASES, request.turn + 1).find((h) => !findPhrase(turns[h.turn]!.text, ACK_PHRASES));
    if (p) pitchAfter = p.finding;
  } else {
    const p = verifiedItems(llm.data.pitch_after_opt_out, turns, 'agent').find((x) => x.turn_index > request!.turn);
    if (p) pitchAfter = { at_s: round2(turns[p.turn_index]!.start_s), quote: p.quote, method: 'llm' };
  }

  const honoured = !!acknowledged && endedWithin <= END_WITHIN_S && !pitchAfter;
  let result: OptOutCheck['result'] = honoured ? 'pass' : 'fail';
  if (calledAfter) result = 'fail';
  else if (uncertainNote) result = 'uncertain'; // the model didn't confirm the rule hit: a human decides, never a signed "fail"

  const notes: string[] = [];
  if (calledAfter) notes.push('This number had already asked not to be called.');
  if (!acknowledged) notes.push('The agent did not confirm the stop request.');
  if (endedWithin > END_WITHIN_S) notes.push(`The call continued ${endedWithin} seconds after the request.`);
  if (pitchAfter) notes.push('The agent kept selling after the request.');
  if (uncertainNote) notes.push(uncertainNote);
  if (honoured && !calledAfter) notes.unshift('Stop request acknowledged and the call ended.');

  return {
    result,
    requested: request.finding,
    acknowledged,
    ended_within_s: endedWithin,
    pitch_after: pitchAfter,
    called_after_opt_out: calledAfter,
    note: notes.join(' '),
  };
}
