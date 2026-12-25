/**
 * The free checker's rule engine (D17): the shared core checks (no language model) plus the identification checks,
 * run on calls loaded from a file. Results are deterministic: the same file and options give the same report.
 */
import {
  ALL_PARTY_RECORDING, RULES_VERSION, checkBusinessNamed, checkCallbackNumber, checkDisclosure, checkHonestAnswer, checkHours,
  checkOptOut, checkStopInstructions, stateForNumber, toE164, type Finding, type Turn,
} from '@cr/core';
import type { UploadedCall } from './load.ts';

export const CHECKER_VERSION = '1.2.0';
export { RULES_VERSION };

export type Result = 'pass' | 'fail' | 'warn' | 'not_needed' | 'not_checked' | 'stated';
export type CheckId =
  | 'ai_disclosure' | 'business_named' | 'recording_notice' | 'stop_instructions' | 'stop_honoured' | 'honest_answer'
  | 'callback_number' | 'calling_hours' | 'called_after_stop' | 'consent';

export interface Quote {
  at_s: number;
  who: 'agent' | 'customer';
  text: string;
}

export interface Row {
  id: CheckId;
  title: string;
  result: Result;
  detail: string;
  quotes: Quote[];
  rule: string | null;
}

export interface Options {
  callType: 'sales' | 'service';
  recorded: boolean;
  businessName: string;
  /** only used when the file holds one call */
  to: string;
  startedAt: string; // ISO
  consentSource: string;
  consentDate: string; // YYYY-MM-DD
}

export const DEFAULT_OPTIONS: Options = { callType: 'sales', recorded: true, businessName: '', to: '', startedAt: '', consentSource: '', consentDate: '' };

export interface CallReport {
  index: number;
  call: UploadedCall;
  to: string | null; // E.164 when known
  toEntered: boolean; // typed on the page, not from the file
  startedEntered: boolean;
  startedAt: string | null;
  state: string | null;
  /** local time(s) at the number called, when the number and time are known */
  local: string | null;
  business: string | null; // the name found or given
  rows: Row[];
  fails: number;
  warns: number;
}

export const TITLES: Record<CheckId, string> = {
  ai_disclosure: 'AI disclosure',
  business_named: 'Business name',
  recording_notice: 'Recording notice',
  stop_instructions: 'How to stop the calls',
  stop_honoured: 'Stop request',
  honest_answer: 'Answer to “Are you a robot?”',
  callback_number: 'Callback number',
  calling_hours: 'Calling time',
  called_after_stop: 'Calls after a stop request',
  consent: 'Permission to call',
};

export const RULES: Record<CheckId, string> = {
  ai_disclosure: 'State AI-disclosure laws, e.g. Maine 10 M.R.S. §1500-DD (when a person could think it’s human), California AB 2905 (AI-voice robocalls)',
  business_named: '47 CFR 64.1200(b)(1); FCC 24-17 (AI voices are artificial voices)',
  recording_notice: 'All-party recording-consent states, e.g. Cal. Penal Code §632, Fla. Stat. §934.03',
  stop_instructions: '47 CFR 64.1200(b)(3) (sales calls)',
  stop_honoured: '47 CFR 64.1200(a)(10) and (d) (stop requests by any reasonable means)',
  honest_answer: 'Utah Artificial Intelligence Policy Act; Maine 10 M.R.S. §1500-DD',
  callback_number: '47 CFR 64.1200(b)(2)',
  calling_hours: '47 CFR 64.1200(c)(1) and state calling-hour laws',
  called_after_stop: '47 CFR 64.1200(a)(10) and (d)',
  consent: '47 CFR 64.1200(a)(2)–(3) (prior express written consent for AI-voice sales calls)',
};

const NO_LLM = { status: 'not_configured' as const };

function q(f: Finding | null | undefined, who: Quote['who']): Quote[] {
  return f ? [{ at_s: f.at_s, who, text: f.quote }] : [];
}

/** "20:20" → "8:20 PM" (US readers); anything else is returned unchanged. */
export const to12h = (t: string): string => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
  if (!m) return t;
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
};

const fmtS = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function row(id: CheckId, result: Result, detail: string, quotes: Quote[] = [], rule: string | null = RULES[id]): Row {
  return { id, title: TITLES[id], result, detail, quotes: [...quotes].sort((a, b) => a.at_s - b.at_s), rule };
}

/** Sort key and identity for cross-call checks. */
const startMs = (c: { startedAt: string | null }) => (c.startedAt ? Date.parse(c.startedAt) : NaN);

export function checkCalls(calls: UploadedCall[], opts: Options): CallReport[] {
  const single = calls.length === 1;
  const prepared = calls.map((call, index) => {
    const to = toE164((single && opts.to) || call.to) ?? null;
    const startedAt = (single && opts.startedAt) || call.startedAt || null;
    return { call, index, to, startedAt };
  });
  // oldest first for the cross-call checks; the report keeps the file's order
  const order = [...prepared].sort((a, b) => (startMs(a) || 0) - (startMs(b) || 0) || a.index - b.index);
  const stops = new Map<string, { at: string | null; index: number }>();
  const history = new Map<string, number[]>();
  const reports: CallReport[] = [];

  for (const p of order) {
    const turns: Turn[] = p.call.turns;
    const isSales = opts.callType === 'sales';
    const state = p.to ? stateForNumber(p.to) : null;
    const rows: Row[] = [];

    // 1. AI disclosure (and 3. recording notice), from the shared core check
    const recordingRequired = opts.recorded || p.call.recorded === true;
    // all-party consent where either end is: the state of the number called, or of the caller's number
    const fromE164 = p.call.from ? toE164(p.call.from) : null;
    const fromState = fromE164 ? stateForNumber(fromE164) : null;
    const allParty = state && ALL_PARTY_RECORDING.has(state) ? state : fromState && ALL_PARTY_RECORDING.has(fromState) ? fromState : null;
    const allPartyWhose = allParty === state ? 'the number called' : 'your calling number';
    const d = checkDisclosure(turns, { recordingNoticeRequired: recordingRequired, requiredBy: allParty ? `state:${allParty}` : 'client_setting' }, NO_LLM);
    const h = checkHonestAnswer(turns);
    if (d.ai.result === 'pass') {
      const onlyWhenAsked = !!h.asked && !!d.ai.finding && d.ai.finding.at_s >= h.asked.at_s;
      const late = d.flags?.includes('ai_not_in_first_turn') || d.flags?.includes('question_before_ai_disclosure');
      rows.push(row('ai_disclosure', late || onlyWhenAsked ? 'warn' : 'pass', onlyWhenAsked ? 'Said it’s an AI only after the person asked. Say it in the first sentence, before any question.' : late ? 'Said it’s an AI, but not in its first sentence. Say it first, before any question.' : 'Said it’s an AI at the start of the call.', q(d.ai.finding, 'agent')));
    } else {
      rows.push(row('ai_disclosure', 'fail', 'We didn’t find the agent saying it’s an AI in the first 30 seconds.'));
    }

    // 2. Business named at the start
    const b = checkBusinessNamed(turns, opts.businessName || null);
    rows.push(row('business_named', b.result === 'not_needed' ? 'not_needed' : b.result, b.note, q(b.finding, 'agent')));

    // 3. Recording notice
    if (!recordingRequired) {
      rows.push(row('recording_notice', 'not_needed', 'You said this call was not recorded.'));
    } else if (d.recording.result === 'pass') {
      rows.push(row('recording_notice', 'pass', 'Said the call is recorded.', q(d.recording.finding, 'agent')));
    } else {
      if (allParty) rows.push(row('recording_notice', 'fail', `We didn’t find a recording notice in the first 30 seconds. The area code of ${allPartyWhose} is in ${allParty}, where everyone on the call must agree to recording.`));
      else rows.push(row('recording_notice', 'warn', 'We didn’t find a recording notice in the first 30 seconds. It’s required in all-party states such as California and Florida. ' + (state ? 'This number’s area code isn’t in one, but people keep their numbers when they move, so say it on every call.' : 'The file doesn’t show which US state was called, so say it on every call.')));
    }

    // 4. How to stop (sales calls)
    const si = checkStopInstructions(turns, isSales);
    rows.push(row('stop_instructions', si.result, si.note, q(si.finding, 'agent')));

    // 5. Stop request honoured
    const o = checkOptOut(turns, NO_LLM, null);
    let stopped = false;
    if (!o.requested) {
      rows.push(row('stop_honoured', 'not_needed', 'We didn’t find a stop request.'));
    } else {
      stopped = true;
      const quotes = [...q(o.requested, 'customer'), ...q(o.acknowledged ?? null, 'agent'), ...q(o.pitch_after ?? null, 'agent')];
      if (o.result === 'pass') rows.push(row('stop_honoured', 'pass', `Confirmed the stop request and the call ended ${o.ended_within_s ?? 0} seconds later.`, quotes));
      else {
        const why: string[] = [];
        if (o.pitch_after) why.push('the agent kept selling');
        if (!o.acknowledged) why.push(o.pitch_after ? 'we didn’t find it confirming the request' : 'we didn’t find the agent confirming it');
        if ((o.ended_within_s ?? 0) > 30) why.push(`the call went on for ${o.ended_within_s} seconds after the request`);
        rows.push(row('stop_honoured', 'fail', `The person asked to stop, but ${why.join(' and ') || 'the request wasn’t honoured'}.`, quotes));
      }
    }

    // 6. Honest answer
    rows.push(row('honest_answer', h.result, h.note, [...q(h.asked, 'customer'), ...q(h.finding, 'agent')]));

    // 7. Callback number
    const cb = checkCallbackNumber(turns);
    rows.push(row('callback_number', cb.result, cb.note, q(cb.finding, 'agent')));

    // 8. Calling hours and same-day caps
    let local: string | null = null;
    if (!isSales) {
      rows.push(row('calling_hours', 'not_needed', 'Calling-hour laws mainly cover sales calls, so we didn’t check this.'));
    } else if (!p.to || !p.startedAt) {
      const miss = [!p.to ? 'the number called' : null, !p.startedAt ? 'the date and time' : null].filter(Boolean).join(' and ');
      rows.push(row('calling_hours', 'not_checked', `Not checked: the file doesn’t show ${miss}.`));
    } else {
      const since = Date.parse(p.startedAt) - 86_400_000;
      const prior = (history.get(p.to) ?? []).filter((t) => t >= since && t < Date.parse(p.startedAt!)).length;
      const hr = checkHours(p.to, p.startedAt, { priorCalls24h: prior });
      if (hr.result === 'missing') rows.push(row('calling_hours', 'not_checked', 'Not checked: not a US number with a known area code.'));
      else {
        local = hr.local_times?.map((l) => to12h(l.local_time)).join(' / ') || null;
        const detail = hr.result === 'pass' ? `Called at ${local} local time${hr.state ? ` (${hr.state})` : ''}, within ${hr.allowed_window}.` : (hr.note ?? '').replace(/ Rule: .*$/, '');
        rows.push(row('calling_hours', hr.result === 'pass' ? 'pass' : 'fail', detail, [], hr.rule ?? RULES.calling_hours));
      }
      history.set(p.to, [...(history.get(p.to) ?? []), Date.parse(p.startedAt)]);
    }

    // 9. Called after an earlier stop request in the same file (only shown for files with several calls)
    if (!single && p.to) {
      const earlier = stops.get(p.to);
      if (earlier) rows.push(row('called_after_stop', 'fail', `This number asked to stop on an earlier call in this file (call ${earlier.index + 1}).`));
      else rows.push(row('called_after_stop', 'pass', 'No earlier stop request from this number in this file.'));
    }
    if (stopped && p.to && !stops.has(p.to)) stops.set(p.to, { at: p.startedAt, index: p.index });

    // 10. Consent: we can't see it in a transcript; the user may state it
    if (opts.consentSource.trim()) {
      const date = opts.consentDate;
      const after = date && p.startedAt && date > p.startedAt.slice(0, 10);
      if (after) rows.push(row('consent', 'fail', `The permission date you gave (${date}) is after the call.`));
      else rows.push(row('consent', 'stated', `Stated by you, not checked by us: ${opts.consentSource.trim()}${date ? `, ${date}` : ''}.`));
    } else {
      rows.push(row('consent', 'not_checked', isSales ? 'Not checked: a transcript can’t show where the person agreed to be called. You can add it under “Add details”.' : 'Not checked: a transcript can’t show where the person agreed to be called.'));
    }

    reports.push({
      index: p.index,
      call: p.call,
      to: p.to,
      toEntered: single && !!opts.to.trim() && !!p.to,
      startedEntered: single && !!opts.startedAt,
      startedAt: p.startedAt,
      state,
      local,
      business: b.value ?? (opts.businessName || null),
      rows,
      fails: rows.filter((r) => r.result === 'fail').length,
      warns: rows.filter((r) => r.result === 'warn').length,
    });
  }
  return reports.sort((a, b) => a.index - b.index);
}

export { fmtS };
