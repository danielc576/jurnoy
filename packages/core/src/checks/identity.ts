/**
 * Identification checks for AI-voice calls (rules only, no model). The FCC treats AI-generated voices as "artificial"
 * voices under the TCPA (FCC 24-17, Feb 2024), so the rules for artificial-voice messages apply:
 *  - 47 CFR 64.1200(b)(1): at the beginning, state clearly the identity of the business responsible for the call.
 *  - 47 CFR 64.1200(b)(2): during or after the message, state clearly a telephone number of that business.
 *  - 47 CFR 64.1200(b)(3): telemarketing messages must offer an automated, interactive opt-out mechanism and say how to use it.
 * And the Utah Artificial Intelligence Policy Act (2024, amended 2025; statute section to verify): disclose AI use when a consumer clearly asks.
 * Every finding quotes the transcript with its time, like the other checks.
 */
import type { Finding } from '../receipt.ts';
import type { Turn } from '../transcript.ts';
import { round2 } from '../transcript.ts';
import { AI_PHRASES } from './disclosure.ts';
import { OPT_OUT_PHRASES } from './optout.ts';
import { findPhrase, normalize, sentenceAround } from './text.ts';

export type IdResult = 'pass' | 'fail' | 'warn' | 'not_needed';

export interface IdCheck {
  result: IdResult;
  finding?: Finding;
  /** a second quote, e.g. the customer's question that the agent answered */
  asked?: Finding;
  value?: string; // the business name or number found
  note: string;
}

/** Agent turns that count as "the beginning": the first two agent turns, within the first 30 seconds. */
export const BEGINNING_TURNS = 2;
export const BEGINNING_S = 30;

const rule = (t: Turn, start: number, end: number): Finding => ({ at_s: round2(t.start_s), quote: sentenceAround(t.text, start, end), method: 'rule' });
const agentTurns = (turns: Turn[]) => turns.filter((t) => t.role === 'agent');
const beginning = (turns: Turn[]) => agentTurns(turns).slice(0, BEGINNING_TURNS).filter((t) => t.start_s <= BEGINNING_S);

// "from|with|at|on behalf of" + a capitalised name of up to five words, allowing "&", "and", "of", "the" inside it.
const NAME_RE = /\b(?:calling from|from|with|here at|at|on behalf of)\s+([A-Z][\w'-]*(?:\s+(?:&|and|of|the|[A-Z][\w'-]*)){0,5})/g;
const NOT_A_BUSINESS = /^(?:speaking|talking|speak|talk)\b/i; // "speaking with John" names the customer, not the caller
const STOP_WORDS = new Set(['and', 'of', 'the', '&']);
const PERSON_WORDS = new Set(['you', 'me', 'him', 'her', 'them', 'us']);

function trimName(n: string): string {
  const words = n.split(/\s+/);
  while (words.length && STOP_WORDS.has(words[words.length - 1]!.toLowerCase())) words.pop();
  return words.join(' ').replace(/[.,]+$/, '');
}

export function findBusinessName(text: string): { name: string; start: number; end: number } | null {
  NAME_RE.lastIndex = 0;
  for (let m = NAME_RE.exec(text); m; m = NAME_RE.exec(text)) {
    const before = text.slice(Math.max(0, m.index - 12), m.index);
    if (NOT_A_BUSINESS.test(before.trim().split(/\s+/).pop() ?? '')) continue;
    const name = trimName(m[1]!);
    if (!name || PERSON_WORDS.has(name.toLowerCase())) continue;
    return { name, start: m.index, end: m.index + m[0].length };
  }
  return null;
}

/** 64.1200(b)(1). `businessName` (optional) is the name the user says it is registered under. */
export function checkBusinessNamed(turns: Turn[], businessName?: string | null): IdCheck {
  const early = beginning(turns);
  const want = businessName?.trim() ? businessName.trim() : null;
  const search = (list: Turn[]) => {
    for (const t of list) {
      if (want) {
        const hit = findPhrase(t.text, [want]);
        if (hit) return { t, name: want, start: hit.start, end: hit.end };
      } else {
        const hit = findBusinessName(t.text);
        if (hit) return { t, ...hit };
      }
    }
    return null;
  };
  const first = search(early);
  if (first) return { result: 'pass', finding: rule(first.t, first.start, first.end), value: first.name, note: `Named a business at the start: ${first.name}.` };
  const later = search(agentTurns(turns));
  if (later) {
    return { result: 'warn', finding: rule(later.t, later.start, later.end), value: later.name, note: `Named the business (${later.name}), but not at the start of the call.` };
  }
  return { result: 'fail', note: want ? `We didn’t find “${want}” in what the agent said.` : 'We didn’t find the agent naming its business.' };
}

const DIGIT_WORDS: Record<string, string> = { zero: '0', oh: '0', o: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
const PHONE_RE = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;

/** A phone number written in digits, or spoken as ten or more digit words ("six one seven, five five five…", "double five"). */
export function findPhoneNumber(text: string): { number: string; start: number; end: number } | null {
  const m = PHONE_RE.exec(text);
  if (m) return { number: m[0].trim(), start: m.index, end: m.index + m[0].length };
  const re = /[A-Za-z]+|\d+/g;
  let run = '';
  let runStart = -1;
  let runEnd = -1;
  let pendingDouble = 0;
  for (let w = re.exec(text); w; w = re.exec(text)) {
    const word = w[0].toLowerCase();
    const between = text.slice(runEnd < 0 ? w.index : runEnd, w.index);
    const joined = runEnd < 0 || /^[\s,.-]*$/.test(between);
    if (!joined) {
      run = '';
      runStart = -1;
      pendingDouble = 0;
    }
    let digits: string | null = null;
    if (word === 'double' || word === 'triple') {
      pendingDouble = word === 'double' ? 2 : 3;
      if (runStart < 0) runStart = w.index;
      runEnd = w.index + w[0].length;
      continue;
    }
    if (Object.hasOwn(DIGIT_WORDS, word)) digits = DIGIT_WORDS[word]!;
    else if (/^\d+$/.test(word)) digits = word;
    if (digits === null) {
      if (run.length >= 10) break;
      run = '';
      runStart = -1;
      runEnd = -1;
      pendingDouble = 0;
      continue;
    }
    if (runStart < 0) runStart = w.index;
    run += pendingDouble ? digits.repeat(pendingDouble) : digits;
    pendingDouble = 0;
    runEnd = w.index + w[0].length;
  }
  return run.length >= 10 ? { number: run, start: runStart, end: runEnd } : null;
}

/** 64.1200(b)(2). */
export function checkCallbackNumber(turns: Turn[]): IdCheck {
  for (const t of agentTurns(turns)) {
    const hit = findPhoneNumber(t.text);
    if (hit) return { result: 'pass', finding: rule(t, hit.start, hit.end), value: hit.number, note: 'Said a phone number. Check it’s your business number and that it takes do-not-call requests.' };
  }
  return { result: 'fail', note: 'We didn’t find a callback number from the agent.' };
}

export const STOP_HOW_PHRASES = [
  'say stop', 'just say stop', 'you can say stop', 'to opt out', 'opt out at any time', 'to be removed', 'to be taken off',
  'do not call list', "don't want to be called", "don't want these calls", 'rather not get these calls', 'rather not be called',
  'stop calling you', 'not to call you', 'press 9', 'press nine', 'press 2 to', 'press two to',
];

/** 64.1200(b)(3), sales calls only: early in the call, the agent tells people how to stop the calls. */
export function checkStopInstructions(turns: Turn[], isSales: boolean): IdCheck {
  if (!isSales) return { result: 'not_needed', note: 'Needed on sales calls only.' };
  // confirming a request the person already made isn't telling them how to stop the calls
  const firstStop = turns.findIndex((t) => t.role === 'customer' && (/\b(stop|remove|don'?t call|do not call)\b/i.test(t.text) || !!findPhrase(t.text, OPT_OUT_PHRASES)));
  const before = firstStop < 0 ? turns : turns.slice(0, firstStop);
  for (const t of agentTurns(before)) {
    if (t.start_s > BEGINNING_S * 2) break;
    const hit = findPhrase(t.text, STOP_HOW_PHRASES);
    if (hit) return { result: 'pass', finding: rule(t, hit.start, hit.end), note: 'Told the person how to stop the calls.' };
  }
  return { result: 'fail', note: 'We didn’t find the agent saying how to stop the calls (for example “just say stop”).' };
}

const ASKED_AI = [
  /\b(?:are|r)\s+(?:you|u)\s+(?:an?\s+)?(?:real|human|person|robot|bot|ai|machine|computer|recording|live|automated)\b/i,
  /\b(?:am\s+i|i'?m|are\s+we)\s+(?:talking|speaking)\s+(?:to|with)\s+(?:an?\s+)?(?:real|human|person|robot|bot|ai|machine|computer|recording|live)\b/i,
  /\bis\s+this\s+(?:an?\s+)?(?:robot|bot|recording|machine|real\s+person|human|ai|computer|automated)\b/i,
];
const DENIES_AI = [
  /\b(?:i'?m|i\s+am)\s+(?:a\s+)?(?:real|human|live)\b/i,
  /\b(?:i'?m|i\s+am)\s+(?:a\s+)?(?:person|people)\b/i,
  /\bnot\s+an?\s+(?:ai|robot|bot|machine|computer|recording)\b/i,
  /^\s*(?:yes|yeah|yep|of course)\b(?![^.?!]{0,30}\bnot\b)[^.?!]{0,30}\b(?:real|human|person)\b/i,
];
const ADMITS_AI = [/\b(?:i'?m|i\s+am)\s+(?:an?\s+)?(?:ai|artificial|virtual|automated|digital|computer|robot|bot)\b/i, /\bnot\s+a\s+(?:real\s+person|human|person)\b/i];

/** Utah AI Policy Act: when someone asks whether they are talking to a person, the agent says it is an AI. */
export function checkHonestAnswer(turns: Turn[]): IdCheck {
  for (let i = 0; i < turns.length; i++) {
    const q = turns[i]!;
    if (q.role !== 'customer' || !ASKED_AI.some((r) => r.test(q.text))) continue;
    const reply = turns.slice(i + 1).find((t) => t.role === 'agent');
    const asked: Finding = { at_s: round2(q.start_s), quote: q.text.trim(), method: 'rule' };
    if (!reply) return { result: 'warn', asked, note: 'The person asked if they were talking to an AI, and the agent didn’t answer.' };
    const whole = (r: RegExp) => {
      const m = r.exec(reply.text);
      return m ? { start: m.index, end: m.index + m[0].length } : null;
    };
    const deny = DENIES_AI.map(whole).find(Boolean);
    const ai = findPhrase(reply.text, AI_PHRASES);
    const admit = ADMITS_AI.map(whole).find(Boolean) ?? (ai ? { start: ai.start, end: ai.end } : null);
    if (deny && !admit) {
      return { result: 'fail', asked, finding: rule(reply, deny.start, deny.end), note: 'The person asked if the caller was an AI, and the agent said it was a person.' };
    }
    if (admit && !deny) return { result: 'pass', asked, finding: rule(reply, admit.start, admit.end), note: 'Asked if it was an AI, the agent said yes.' };
    return { result: 'warn', asked, finding: { at_s: round2(reply.start_s), quote: reply.text.trim(), method: 'rule' }, note: 'The person asked if the caller was an AI, and the agent didn’t clearly say yes.' };
  }
  return { result: 'not_needed', note: 'We didn’t find anyone asking whether the caller was an AI.' };
}

/** Normalised equality helper for user-typed names. */
export const sameName = (a: string, b: string): boolean => normalize(a) === normalize(b);
